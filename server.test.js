import assert from 'node:assert/strict';
import { once } from 'node:events';
import test from 'node:test';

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
  assert.equal((await post('open')).status, 200);
  assert.equal((await post('open')).status, 409);
  assert.equal((await post('start', { sessionId: crypto.randomUUID() })).status, 404);
  assert.equal((await post('constructor')).status, 400);
  assert.equal(calls.length, 0);
  assert.deepEqual(await (await post('start')).json(), { jobId: 'owned' });
  assert.deepEqual(await (await post('watch')).json(), { whepUrl: 'https://example.com/output' });
  assert.deepEqual(await (await post('results')).json(), { jobId: 'owned', accessToken: 'scoped' });
  assert.equal((await post('close', { jobId: 'someone-else' })).status, 200);
  assert.equal((await post('close')).status, 200);
  assert.equal(calls.length, 4);
  assert.equal(calls.at(-1), 'https://api.roboflow.com/demo/video-jobs/v1/owned/cancel');
});
