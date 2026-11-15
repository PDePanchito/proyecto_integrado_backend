const { after, before, test } = require('node:test');
const assert = require('node:assert/strict');
const { createApp } = require('../dist/app.js');

let app;
let origin;

before(async () => {
  app = await createApp();
  await app.listen(0, '127.0.0.1');
  origin = await app.getUrl();
});

after(async () => { await app?.close(); });

test('the live HTTP process reports its status without caching', async () => {
  const response = await fetch(origin + '/api/health');
  assert.equal(response.status, 200);
  assert.equal(response.headers.get('cache-control'), 'no-store');
  assert.deepEqual(await response.json(), { status: 'ok' });
});

test('unexpected query parameters return safe validation details', async () => {
  const response = await fetch(origin + '/api/health?private-name=private-value');
  assert.equal(response.status, 400);
  assert.deepEqual(await response.json(), {
    code: 'VALIDATION_FAILED',
    details: [{ field: 'query', code: 'UNEXPECTED_PARAMETER' }],
  });
});

test('unknown routes omit the requested path and query', async () => {
  const response = await fetch(origin + '/private-path?token=example');
  assert.equal(response.status, 404);
  assert.deepEqual(await response.json(), { code: 'NOT_FOUND' });
});

for (const [name, headers, body, status, code] of [
  ['malformed JSON', {}, '{"private-value":', 400, 'BAD_REQUEST'],
  ['oversized JSON', {}, JSON.stringify('a'.repeat(102400)), 413, 'PAYLOAD_TOO_LARGE'],
  ['unsupported encoding', { 'content-encoding': 'unknown' }, '{}', 415, 'UNSUPPORTED_MEDIA_TYPE'],
]) {
  test(name + ' returns a safe HTTP parser error', async () => {
    const response = await fetch(origin + '/api/health', {
      method: 'POST',
      headers: { 'content-type': 'application/json', ...headers },
      body,
    });
    assert.equal(response.status, status);
    assert.deepEqual(await response.json(), { code });
  });
}

test('unexpected exceptions omit internal diagnostics', async () => {
  const failingApp = await createApp();
  failingApp.use((_req, _res, next) => next(new Error('private diagnostic')));
  try {
    await failingApp.listen(0, '127.0.0.1');
    const response = await fetch(await failingApp.getUrl() + '/api/health');
    assert.equal(response.status, 500);
    assert.deepEqual(await response.json(), { code: 'INTERNAL_ERROR' });
  } finally {
    await failingApp.close();
  }
});
