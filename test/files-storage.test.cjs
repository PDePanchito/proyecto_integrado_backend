const assert = require('node:assert/strict');
const { test } = require('node:test');
const { FakeFilesStorage } = require('../dist/files/storage/fake-files-storage.js');
const { FilesStorage, FilesStorageError, newFileStorageKey } = require('../dist/files/storage/files-storage.js');
const { createFilesStorage, filesStorageProvider } = require('../dist/files/storage/files-storage.provider.js');
const { R2FilesStorage } = require('../dist/files/storage/r2-files-storage.js');
const { UnconfiguredFilesStorage } = require('../dist/files/storage/unconfigured-files-storage.js');

const key = n => `b5/${n.toString(16).padStart(32, '0')}`;
const storageError = code => error => error instanceof FilesStorageError && error.code === code;

test('fake storage copies bytes and metadata, streams content, and deletes idempotently', async () => {
  const date = new Date('2026-01-01T00:00:00Z');
  const storage = new FakeFilesStorage({ now: () => date });
  const bytes = Buffer.from('synthetic object');
  const expected = Buffer.from(bytes);
  await storage.put(key(1), bytes, 'application/pdf');
  bytes.fill(0);
  date.setUTCFullYear(2030);
  const head = await storage.head(key(1));
  assert.deepEqual(head, { key: key(1), byteSize: expected.length, contentType: 'application/pdf', lastModified: new Date('2026-01-01T00:00:00Z') });
  head.lastModified.setUTCFullYear(2040);
  const object = await storage.get(key(1));
  assert.equal(object.lastModified.toISOString(), '2026-01-01T00:00:00.000Z');
  const chunks = [];
  for await (const chunk of object.body) chunks.push(chunk);
  assert.deepEqual(Buffer.concat(chunks), expected);
  chunks[0].fill(0);
  const again = await storage.get(key(1));
  assert.equal(await again.body.toArray().then(parts => Buffer.concat(parts).toString()), expected.toString());
  await assert.rejects(() => storage.put(key(1), expected, 'image/png'), storageError('STORAGE_UNAVAILABLE'));
  await storage.delete(key(1)); await storage.delete(key(1));
  assert.equal(await storage.head(key(1)), null);
  assert.equal(await storage.get(key(1)), null);
});

test('fake storage lists stable pages, retains timestamps and resumes after a deleted cursor', async () => {
  const storage = new FakeFilesStorage();
  for (const n of [3, 1, 2]) await storage.put(key(n), Buffer.from('demo'), 'image/jpeg');
  const first = await storage.listPrefix({ limit: 1 });
  assert.deepEqual(first.objects.map(o => o.key), [key(1)]);
  assert.equal(first.cursor, key(1));
  assert.equal(first.objects[0].byteSize, 4);
  assert.ok(first.objects[0].lastModified instanceof Date);
  await storage.delete(key(1));
  const rest = await storage.listPrefix({ limit: 2, cursor: first.cursor });
  assert.deepEqual(rest.objects.map(o => o.key), [key(2), key(3)]);
  assert.equal(rest.cursor, undefined);
  assert.deepEqual(await storage.listPrefix({ cursor: key(3) }), { objects: [] });
  for (const limit of [0, 1001, 1.5]) await assert.rejects(() => storage.listPrefix({ limit }), storageError('STORAGE_UNAVAILABLE'));
});

test('fake storage injects recoverable failures without changing objects and supports cancellation', async () => {
  let failedOperation;
  const operations = ['put', 'head', 'get', 'delete', 'listPrefix'];
  const storage = new FakeFilesStorage({ faults: Object.fromEntries(operations.map(operation => [operation, () => {
    if (operation === failedOperation) throw new FilesStorageError('STORAGE_UNAVAILABLE');
  }])) });
  failedOperation = 'put';
  await assert.rejects(() => storage.put(key(1), Buffer.from('demo'), 'image/png'), storageError('STORAGE_UNAVAILABLE'));
  assert.equal(await storage.head(key(1)), null);
  failedOperation = undefined;
  await storage.put(key(1), Buffer.from('demo'), 'image/png');
  for (const operation of operations.slice(1)) {
    failedOperation = operation;
    await assert.rejects(() => operation === 'listPrefix' ? storage.listPrefix() : storage[operation](key(1)), storageError('STORAGE_UNAVAILABLE'));
  }
  failedOperation = undefined;
  assert.ok(await storage.head(key(1)));
  const signal = AbortSignal.abort();
  await assert.rejects(() => storage.put(key(2), Buffer.from('demo'), 'image/png', { signal }), { name: 'AbortError' });
  assert.equal(await storage.head(key(2)), null);
  await assert.rejects(() => storage.listPrefix({ signal }), { name: 'AbortError' });
  const controller = new AbortController();
  const object = await storage.get(key(1), { signal: controller.signal });
  controller.abort();
  await assert.rejects(async () => { for await (const chunk of object.body) void chunk; }, { name: 'AbortError' });
});

test('keys are opaque and adapters reject access outside the managed key namespace', async () => {
  const keys = new Set(Array.from({ length: 100 }, () => newFileStorageKey()));
  assert.equal(keys.size, 100);
  for (const value of keys) assert.match(value, /^b5\/[0-9a-f]{32}$/);
  const storage = new FakeFilesStorage();
  for (const value of ['name.pdf', '../private', 'other/' + 'a'.repeat(32), 'b5/' + 'A'.repeat(32)]) {
    await assert.rejects(() => storage.put(value, Buffer.from('demo'), 'application/pdf'), storageError('STORAGE_UNAVAILABLE'));
    for (const operation of ['head', 'get', 'delete']) await assert.rejects(() => storage[operation](value), storageError('STORAGE_UNAVAILABLE'));
  }
});

test('unconfigured storage boots and consistently reports a typed configuration error', async () => {
  const storage = createFilesStorage({});
  assert.ok(storage instanceof UnconfiguredFilesStorage);
  assert.equal(filesStorageProvider.provide, FilesStorage);
  for (const operation of ['put', 'head', 'get', 'delete', 'listPrefix']) {
    await assert.rejects(() => storage[operation](key(1), Buffer.from('demo'), 'image/png'), storageError('STORAGE_NOT_CONFIGURED'));
  }
});

// Entirely synthetic configuration; never read credentials or make requests to R2.
const complete = () => ({ R2_ACCOUNT_ID: 'a'.repeat(32), R2_ACCESS_KEY_ID: 'synthetic-access',
  R2_SECRET_ACCESS_KEY: 'synthetic-secret', R2_BUCKET: 'synthetic-bucket', R2_ENDPOINT: `https://${'a'.repeat(32)}.r2.cloudflarestorage.com` });

test('complete configuration constructs R2 without I/O; explicit fake is available only outside deployments', () => {
  const storage = createFilesStorage(complete());
  assert.ok(storage instanceof R2FilesStorage);
  storage.onModuleDestroy();
  assert.ok(createFilesStorage({ FILES_STORAGE: 'fake', NODE_ENV: 'test' }) instanceof FakeFilesStorage);
  assert.ok(createFilesStorage({ ...complete(), FILES_STORAGE: 'fake' }) instanceof FakeFilesStorage);
  assert.ok(createFilesStorage({ NODE_ENV: 'production' }) instanceof UnconfiguredFilesStorage);
  for (const env of [{ NODE_ENV: 'production' }, { RENDER: 'true' }, { RENDER_SERVICE_ID: 'synthetic-service' }]) {
    assert.throws(() => createFilesStorage({ ...env, FILES_STORAGE: 'fake' }), { message: 'Invalid files storage configuration: FILES_STORAGE' });
  }
});

test('partial or invalid configuration fails with only variable names in diagnostics', () => {
  for (const name of ['R2_ACCOUNT_ID', 'R2_ACCESS_KEY_ID', 'R2_SECRET_ACCESS_KEY', 'R2_BUCKET', 'R2_ENDPOINT']) {
    const env = complete(); delete env[name];
    assert.throws(() => createFilesStorage(env), error => error.message.includes(name) && !error.message.includes('synthetic'));
  }
  for (const change of [{ R2_ENDPOINT: 'http://private.invalid' }, { R2_ENDPOINT: 'https://user:password@private.invalid/path?secret=example' },
    { R2_ACCOUNT_ID: 'invalid' }, { R2_BUCKET: 'Invalid Bucket' }, { R2_REGION: 'invalid region' },
    { R2_ACCESS_KEY_ID: ' ' }, { FILES_STORAGE: 'disk' }]) {
    assert.throws(() => createFilesStorage({ ...complete(), ...change }), error =>
      /^Invalid files storage configuration: (R2_[A-Z_]+|FILES_STORAGE)(, (R2_[A-Z_]+|FILES_STORAGE))*$/.test(error.message));
  }
  assert.throws(() => createFilesStorage({ R2_REGION: 'auto' }));
  assert.throws(() => createFilesStorage({ R2_BUCKET: 'synthetic-bucket', FILES_STORAGE: 'fake' }));
  assert.throws(() => createFilesStorage({ FILES_STORAGE: 'r2' }));
});
