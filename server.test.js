import assert from 'node:assert/strict';
import { once } from 'node:events';
import test from 'node:test';

test('the local proxy only accepts browser requests from the app', async t => {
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
  const offer = headers => fetch(base + '/api/init-webrtc', {
    method: 'POST', headers: { 'Content-Type': 'application/json', ...headers }, body: '{}'
  });
  for (const headers of [{}, { Origin: 'null' }, { Origin: 'https://example.com' },
    { Origin: base + '1' }, { Origin: base, 'Sec-Fetch-Site': 'cross-site' }]) {
    assert.equal((await offer(headers)).status, 403);
  }
  // Empty offer reaches validation without invoking an Inference Server.
  assert.equal((await offer({ Origin: base })).status, 400);
});
