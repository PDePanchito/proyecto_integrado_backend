const { test } = require('node:test');
const assert = require('node:assert/strict');
const sharp = require('sharp');
const { processFile, MAX_FILE_BYTES } = require('../dist/files/file-processing.js');
const { defaultWorkAccess } = require('../dist/jobs/default-work-access.js');
const { uploadInput, linkInput, filesQueryInput } = require('../dist/files/files-input.js');

const image = (format, width = 20, height = 10) => sharp({ create: {
  width, height, channels: 4, background: { r: 30, g: 100, b: 140, alpha: 0.5 },
} })[format]().toBuffer();
const failure = (code, status) => error => error.code === code && (!status || error.getStatus() === status);

// The PDF is fictitious; its byte offsets form a real, minimal cross-reference table.
function pdf() {
  let text = '%PDF-1.4\n';
  const objects = ['<< /Type /Catalog /Pages 2 0 R >>', '<< /Type /Pages /Count 0 /Kids [] >>'];
  const offsets = objects.map((object, i) => {
    const offset = Buffer.byteLength(text); text += `${i + 1} 0 obj\n${object}\nendobj\n`; return offset;
  });
  const start = Buffer.byteLength(text);
  text += 'xref\n0 3\n0000000000 65535 f \n';
  text += offsets.map(offset => `${String(offset).padStart(10, '0')} 00000 n \n`).join('');
  return Buffer.from(text + `trailer\n<< /Size 3 /Root 1 0 R >>\nstartxref\n${start}\n%%EOF\n`);
}

test('photos normalize size, orientation, metadata and transparency; compliant JPEG is unchanged', async () => {
  for (const format of ['png', 'webp', 'jpeg']) {
    const bytes = await image(format, 1200, 600);
    const processed = await processFile(bytes, 'before');
    const metadata = await sharp(processed.bytes).metadata();
    assert.equal(processed.contentType, 'image/jpeg');
    assert.deepEqual([metadata.width, metadata.height, metadata.hasAlpha], [900, 450, false]);
    assert.ok(processed.bytes.length <= 2 * 1024 * 1024);
    await sharp(processed.bytes).stats();
  }
  const jpeg = await image('jpeg');
  assert.deepEqual((await processFile(jpeg, 'after')).bytes, jpeg);
  const exif = await sharp(jpeg).withMetadata({ orientation: 6 }).toBuffer();
  const processed = await processFile(exif, 'during');
  const metadata = await sharp(processed.bytes).metadata();
  assert.equal(metadata.exif, undefined);
  assert.equal(metadata.orientation, undefined);
  assert.deepEqual([metadata.width, metadata.height], [10, 20]);
  const transparent = await sharp({ create: { width: 5, height: 5, channels: 4, background: '#00000000' } }).png().toBuffer();
  const { data } = await sharp((await processFile(transparent, 'before')).bytes).raw().toBuffer({ resolveWithObject: true });
  assert.ok(data.every(value => value >= 250));
});

test('signatures and structurally coherent PDF retain every byte', async () => {
  for (const format of ['png', 'webp']) {
    const bytes = await image(format, 1000);
    assert.deepEqual((await processFile(bytes, 'signature')).bytes, bytes);
  }
  const bytes = pdf();
  assert.deepEqual((await processFile(bytes, 'document')).bytes, bytes);
});

test('CP-47: format detection, corruption, animation, pixel and byte limits', async () => {
  for (const bytes of [Buffer.from('text renamed .jpg'), Buffer.from('GIF89a'), Buffer.from('BMdemo')]) {
    await assert.rejects(processFile(bytes, 'before'), failure('UNSUPPORTED_MEDIA_TYPE', 415));
  }
  for (const format of ['jpeg', 'png', 'webp']) {
    const bytes = await image(format);
    await assert.rejects(processFile(bytes.subarray(0, bytes.length - 5), 'before'), error => error.details?.[0].code === 'INVALID_FORMAT');
  }
  await assert.rejects(processFile(Buffer.from('%PDF-1.4\ninvalid\n%%EOF'), 'document'), error => error.details?.[0].code === 'INVALID_FORMAT');
  await assert.rejects(processFile(await image('jpeg'), 'signature'), failure('UNSUPPORTED_MEDIA_TYPE'));
  await assert.rejects(processFile(pdf(), 'before'), failure('UNSUPPORTED_MEDIA_TYPE'));
  const enormous = await image('png', 6400, 6400);
  await assert.rejects(processFile(enormous, 'before'), error => error.details?.[0].code === 'INVALID_FORMAT');
  const animated = await sharp(Buffer.concat([Buffer.alloc(12, 0), Buffer.alloc(12, 255)]), { raw: { width: 2, height: 4, channels: 3, pageHeight: 2 } })
    .webp({ loop: 0, delay: [100, 100] }).toBuffer();
  await assert.rejects(processFile(animated, 'before'), error => error.details?.[0].code === 'INVALID_FORMAT');
  await assert.rejects(processFile(Buffer.alloc(MAX_FILE_BYTES + 1), 'before'), failure('PAYLOAD_TOO_LARGE', 413));
  const padded = Buffer.concat([pdf().subarray(0, -1), Buffer.alloc(MAX_FILE_BYTES - pdf().length, 32), Buffer.from('\n')]);
  assert.equal(padded.length, MAX_FILE_BYTES);
  assert.deepEqual((await processFile(padded, 'document')).bytes, padded);
});

test('processing saturation fails promptly and releases its capacity', async () => {
  const bytes = await image('png', 2000, 1000);
  const results = await Promise.allSettled(Array.from({ length: 4 }, () => processFile(bytes, 'before')));
  assert.equal(results.filter(result => result.status === 'fulfilled').length, 2);
  for (const rejected of results.filter(result => result.status === 'rejected')) assert.equal(rejected.reason.code, 'FILE_PROCESSING_BUSY');
  await processFile(bytes, 'before');
});

test('strict file inputs and work access use only the supplied transaction', async () => {
  for (const role of ['finance', 'warehouse', 'reader']) {
    assert.equal(await defaultWorkAccess.canAccessWork({ id: 1, role }, 1, { query() { throw Error('unexpected lookup'); } }), false);
  }
  for (const role of ['management', 'supervisor', 'technician']) for (const allowed of [true, false]) {
    const manager = { async query(sql, parameters) {
      assert.match(sql, /job_assignments/);
      assert.deepEqual(parameters, [7, role, 3]);
      return [{ allowed }];
    } };
    assert.equal(await defaultWorkAccess.canAccessWork({ id: 3, role }, 7, manager), allowed);
  }
  assert.throws(() => uploadInput({ uploadId: ['a', 'b'], slot: 'before' }), error => error.details.some(detail => detail.code === 'DUPLICATE'));
  assert.throws(() => linkInput({ jobId: 1, sheetId: 2 }), error => error.details.some(detail => detail.code === 'UNEXPECTED_PARAMETER'));
  assert.deepEqual(filesQueryInput({ jobId: '3' }), { jobId: 3, limit: 20, offset: 0 });
});

test('multipart middleware accepts only the upload root, preserves bytes and authenticates before reading', async () => {
  const { EventEmitter } = require('node:events');
  const { Readable } = require('node:stream');
  const { configureFilesHttp } = require('../dist/files/files-http.js');
  const { AuthError } = require('../dist/auth/auth.error.js');
  const previousOrigin = process.env.FRONTEND_ORIGIN;
  process.env.FRONTEND_ORIGIN = 'https://omega.example.test';
  let middleware, denied = false;
  configureFilesHttp({ use(_path, handler) { middleware = handler; }, get() { return {
    async authorize() { if (denied) throw new AuthError('NOT_FOUND'); },
  }; } });
  async function invoke(bytes, type, path = '', method = 'POST', headers = {}) {
    const req = Object.assign(Readable.from([bytes]), { method, path, query: {},
      headers: { 'content-type': type, 'content-length': String(bytes.length), origin: process.env.FRONTEND_ORIGIN,
        'x-omega-request': '1', ...headers },
      get(name) { return this.headers[name.toLowerCase()]; },
    });
    const res = Object.assign(new EventEmitter(), { set() {} });
    const error = await new Promise(resolve => middleware(req, res, error => resolve(error)));
    res.emit('finish');
    return { error, req };
  }
  try {
    const bytes = await image('jpeg');
    const form = new FormData(); form.append('uploadId', '025419b0-7818-4a2b-97ae-6c5e594b5dd2'); form.append('slot', 'before');
    form.append('file', new Blob([bytes]), 'demo.jpg');
    const request = new Request('https://omega.example.test', { method: 'POST', body: form });
    const body = Buffer.from(await request.arrayBuffer());
    const type = request.headers.get('content-type');
    const parsed = await invoke(body, type);
    assert.equal(parsed.error, undefined);
    assert.deepEqual(parsed.req.file.buffer, bytes);
    assert.equal(parsed.req.body.slot, 'before');
    denied = true;
    const refused = await invoke(body, type);
    assert.equal(refused.error.code, 'NOT_FOUND');
    assert.equal(refused.req.readableFlowing, null, 'No parser should start reading an excluded role');
    denied = false;
    assert.equal((await invoke(body, type, '/1/links')).error.code, 'UNSUPPORTED_MEDIA_TYPE');
    assert.equal((await invoke(body, type, '', 'POST', { origin: 'https://other.example' })).error.code, 'REQUEST_ORIGIN_REJECTED');
    assert.equal((await invoke(Buffer.from('--broken'), 'multipart/form-data; boundary=demo')).error.code, 'BAD_REQUEST');
    assert.equal((await invoke(Buffer.from('missing boundary'), 'multipart/form-data')).error.code, 'BAD_REQUEST');
  } finally {
    if (previousOrigin === undefined) delete process.env.FRONTEND_ORIGIN;
    else process.env.FRONTEND_ORIGIN = previousOrigin;
  }
});
