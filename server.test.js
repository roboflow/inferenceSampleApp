import assert from 'node:assert/strict';
import { EventEmitter, once } from 'node:events';
import test from 'node:test';
import { request } from 'node:http';

test('the local proxy only accepts browser requests from the app', async (t) => {
  process.env.NODE_ENV = 'production';
  process.env.PORT = '0';
  const { server } = await import('./server.js');
  t.after(() => server.close());
  if (!server.listening) await once(server, 'listening');
  const { address, port } = server.address();
  assert.equal(address, '127.0.0.1');
  const base = `http://${address}:${port}`;
  const health = await fetch(base + '/api/health');
  assert.equal(health.status, 200);
  assert.equal(health.headers.get('access-control-allow-origin'), null);
  const offer = (headers) =>
    fetch(base + '/api/init-webrtc', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...headers },
      body: '{}',
    });
  for (const headers of [
    {},
    { Origin: 'null' },
    { Origin: 'https://example.com' },
    { Origin: base + '1' },
    { Origin: base, 'Sec-Fetch-Site': 'cross-site' },
  ]) {
    assert.equal((await offer(headers)).status, 403);
  }
  // Use node:http because fetch may overwrite a custom Host header.
  const wrongHost = request(base + '/api/init-webrtc', {
    method: 'POST',
    headers: { Origin: base, Host: 'example.com:' + port },
  });
  wrongHost.end();
  const [response] = await once(wrongHost, 'response');
  response.resume();
  assert.equal(response.statusCode, 403);
  // Empty offer reaches validation without invoking an Inference Server.
  assert.equal((await offer({ Origin: base })).status, 400);
});

test('the preview route restricts the Workflow, source, owner, actions and returned grants', async (t) => {
  const { installPreviewProxy } = await import('./preview.js');
  const express = (await import('express')).default;
  const app = express();
  app.use(express.json());
  installPreviewProxy(app, {
    ROBOFLOW_API_KEY: 'private-key',
    ROBOFLOW_WORKSPACE: 'demo',
    SOURCE_ID: 'allowed',
    WORKFLOW_SLUG: 'detect',
    IMAGE_OUTPUT: '',
  });
  const server = app.listen(0, '127.0.0.1');
  t.after(() => server.close());
  await once(server, 'listening');
  const send = globalThis.fetch;
  const calls = [];
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    assert.equal(options.headers.Authorization, 'Bearer private-key');
    calls.push(url);
    if (url.endsWith('/jobs')) {
      assert.deepEqual(JSON.parse(options.body), {
        purpose: 'preview',
        workflowUrl: 'detect',
        autoSize: true,
      });
      return Response.json({ job: { id: 'owned', streamKey: 'secret' } });
    }
    if (url.endsWith('/watch'))
      return Response.json({ whepUrl: 'https://example.com/output', processorAccessToken: 'secret' });
    if (url.endsWith('/results/subscribe'))
      return Response.json({ jobId: 'owned', accessToken: 'scoped', streamKey: 'secret' });
    return Response.json({});
  });
  const sessionId = crypto.randomUUID();
  const post = (action, fields = {}) =>
    send(`http://127.0.0.1:${server.address().port}/api/cloud-streaming`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ action, sessionId, workflow: 'detect', sourceId: 'allowed', ...fields }),
    });
  assert.equal((await post('open', { workflow: 'forbidden' })).status, 403);
  assert.equal((await post('open', { sourceId: 'forbidden' })).status, 403);
  const opened = await (await post('open')).json();
  assert.ok(opened.sessionToken);
  assert.equal((await post('start', { ...opened, sessionId: crypto.randomUUID() })).status, 403);
  assert.equal((await post('constructor')).status, 400);
  assert.equal(calls.length, 0);
  const started = await (await post('start', opened)).json();
  assert.equal(started.jobId, 'owned');
  assert.notEqual(started.sessionToken, opened.sessionToken);
  assert.deepEqual(await (await post('watch', started)).json(), { whepUrl: 'https://example.com/output' });
  assert.deepEqual(await (await post('results', started)).json(), { jobId: 'owned', accessToken: 'scoped' });
  assert.equal((await post('close', { ...started, jobId: 'someone-else' })).status, 200);
  assert.equal((await post('close')).status, 200);
  assert.equal(calls.length, 4);
  assert.equal(calls.at(-1), 'https://api.roboflow.com/demo/video-jobs/v1/owned/cancel');
});

async function replica(t, secret = 'x'.repeat(48)) {
  const { installPreviewProxy } = await import('./preview.js');
  const app = { get() {}, post: t.mock.fn() };
  installPreviewProxy(app, {
    ROBOFLOW_API_KEY: 'private-key',
    ROBOFLOW_WORKSPACE: 'demo',
    SOURCE_ID: 'allowed',
    WORKFLOW_SLUG: 'detect',
    SESSION_SECRET: secret,
  });
  const route = app.post.mock.calls[0].arguments[1];
  return async (body, response = new EventEmitter()) => {
    const result = {};
    response.set = (headers) => {
      assert.equal(headers['Cache-Control'], 'no-store');
      return response;
    };
    response.status = (status) => {
      result.status = status;
      return response;
    };
    response.json = (data) => {
      result.body = data;
    };
    await route({ body }, response);
    return result;
  };
}

test('fresh processes sharing a secret can route each step without a global preview lock', async (t) => {
  const calls = [];
  t.mock.method(globalThis, 'fetch', async (url) => {
    calls.push(url);
    if (url.endsWith('/jobs')) return Response.json({ job: { id: 'owned' } });
    return new Response(null, { status: 403 });
  });
  const sessionId = crypto.randomUUID();
  const request = { sessionId, action: 'open', workflow: 'detect', sourceId: 'allowed' };
  const opened = await (await replica(t))(request);
  const start = { sessionId, action: 'start', ...opened.body };
  assert.equal((await (await replica(t, 'y'.repeat(48)))(start)).status, 403);
  const started = await (await replica(t))(start);
  assert.equal(started.body.jobId, 'owned');
  const close = await (await replica(t))({ sessionId, action: 'close', ...started.body });
  assert.equal(close.status, 403);
  assert.equal(calls.length, 2);
  assert.equal((await (await replica(t))({ ...request, sessionId: crypto.randomUUID() })).status, 200);
});

test('disconnect during start cancels the job once without writing to a destroyed response', async (t) => {
  const route = await replica(t);
  const sessionId = crypto.randomUUID();
  const opened = await route({ sessionId, action: 'open', workflow: 'detect', sourceId: 'allowed' });
  const response = new EventEmitter();
  const calls = [];
  t.mock.method(globalThis, 'fetch', async (url) => {
    calls.push(url);
    if (url.endsWith('/jobs')) {
      response.destroyed = true;
      response.emit('close');
      return Response.json({ job: { id: 'owned' } });
    }
    return new Response(null, { status: 204 });
  });
  assert.deepEqual(await route({ sessionId, action: 'start', ...opened.body }, response), {});
  assert.equal(calls.length, 2);
  assert.ok(calls[1].endsWith('/owned/cancel'));
});
