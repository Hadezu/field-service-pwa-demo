import assert from 'node:assert/strict';
import { once } from 'node:events';
import { after, before, test } from 'node:test';
import { createFieldKitServer } from '../server.mjs';

let server;
let origin;
const sample = '/samples/field-kit/';

before(async () => {
  server = await createFieldKitServer();
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  origin = 'http://127.0.0.1:' + server.address().port;
});

after(async () => {
  if (server?.listening) await new Promise(resolve => server.close(resolve));
});

test('serves the sample under its directory with no-store and document security', async () => {
  const response = await fetch(origin + sample + '?lang=en');
  assert.equal(response.status, 200);
  assert.match(response.headers.get('content-type'), /text\/html/);
  assert.equal(response.headers.get('cache-control'), 'no-store');
  assert.equal(response.headers.get('x-frame-options'), 'DENY');
  assert.equal(response.headers.get('cross-origin-opener-policy'), 'same-origin');
  assert.match(response.headers.get('content-security-policy'), /frame-ancestors 'none'/);
  assert.match(response.headers.get('x-robots-tag'), /noindex/);
  assert.match(await response.text(), /field-kit\.css/);
});

test('uses the directory URL and limits HEAD and service worker scope', async () => {
  const redirect = await fetch(origin + sample.slice(0, -1) + '?lang=en', { redirect: 'manual' });
  assert.equal(redirect.status, 308);
  assert.equal(redirect.headers.get('location'), sample + '?lang=en');
  const worker = await fetch(origin + sample + 'sw.js', { method: 'HEAD' });
  assert.equal(worker.status, 200);
  assert.match(worker.headers.get('content-type'), /javascript/);
  assert.equal(worker.headers.has('service-worker-allowed'), false);
  assert.ok(Number(worker.headers.get('content-length')) > 0);
  assert.equal(await worker.text(), '');
});

test('serves only known sample assets and rejects writes', async () => {
  for (const path of ['/README.md', '/package.json', sample + 'README.md', sample + 'unknown.js']) {
    const response = await fetch(origin + path);
    assert.equal(response.status, 404);
    assert.equal(await response.text(), 'Not found');
  }
  const write = await fetch(origin + sample, { method: 'POST', body: 'sample' });
  assert.equal(write.status, 405);
  assert.equal(write.headers.get('allow'), 'GET, HEAD');
});
