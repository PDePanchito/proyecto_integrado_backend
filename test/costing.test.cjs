const assert = require('node:assert/strict');
const test = require('node:test');
const { randomUUID } = require('node:crypto');
const { createLaborRateInput, laborRatesQueryInput } = require('../dist/costing/costing-input');
const { RequestValidationError } = require('../dist/http/request-validation.error');
const { auditEventSchema } = require('../dist/audit/audit-event');
const defaults = require('../dist/costing/default-costing-ports');
const { ApiErrorFilter } = require('../dist/http/api-error.filter');
const { CostingError } = require('../dist/costing/costing.error');
const { approvedLaborSourceInput, approvedBudgetSourceInput, collectedAmountSourceInput } = require('../dist/costing/costing-input');
const { CostingAccessService } = require('../dist/costing/costing-access.service');
const { JobCostsService } = require('../dist/costing/job-costs.service');
const { LaborRatesService } = require('../dist/costing/labor-rates.service');
const { AuthError } = require('../dist/auth/auth.error');
const { inflateSync } = require('node:zlib');
const ExcelJS = require('exceljs');
const { exportJobCostsQueryInput, closeJobInput, sheetClosureFactsSourceInput, closureSnapshotSchema } = require('../dist/costing/costing-input');
const { JobCostsExportService, isWinAnsiRepresentable, toExcelDecimalCell } = require('../dist/costing/job-costs-export.service');
const { JobClosuresService } = require('../dist/costing/job-closures.service');
const { jobCloseConditions } = require('../dist/costing/costing.error');

test('close accepts exactly an empty object; D6 facts require strict nonnegative integer counts', () => {
  assert.deepEqual(closeJobInput({}), {});
  for (const value of [undefined, null, [], '', 1, { status: 'finalizada' }, { idempotencyKey: randomUUID() }]) {
    assert.throws(() => closeJobInput(value), RequestValidationError);
  }
  const data = { approvedSignedCount: 1, pendingCount: 0, observedCount: 0 };
  assert.deepEqual(sheetClosureFactsSourceInput({ status: 'available', data }), { status: 'available', data });
  for (const count of [-1, '1', 1.5, NaN, Infinity, null, undefined]) {
    assert.throws(() => sheetClosureFactsSourceInput({ status: 'available', data: { ...data, pendingCount: count } }));
  }
  assert.throws(() => sheetClosureFactsSourceInput({ status: 'available', data: { ...data, extra: true } }));
});

test('closure snapshots are strict version 1 with exact decimal strings and no private fields', () => {
  const value = { schemaVersion: 1, materials: { amount: '1.00000', movementCount: 0, items: [] },
    labor: { hours: '1.000', amount: '2.00000', contributions: [] }, realCost: '3.00000',
    budget: { status: 'unavailable', reason: 'NOT_INTEGRATED', amount: null },
    sheetFacts: { approvedSignedCount: 1, pendingCount: 0, observedCount: 0 } };
  assert.deepEqual(closureSnapshotSchema.parse(value), value);
  for (const change of [{ schemaVersion: '1' }, { schemaVersion: 2 }, { realCost: 3 }, { realCost: 'NaN' },
    { realCost: '3.00' }, { signature: 'private' }, { materials: { ...value.materials, amount: 1 } },
    { labor: { ...value.labor, displayName: 'private' } }, { budget: { status: 'available', amount: 1 } }]) {
    assert.equal(closureSnapshotSchema.safeParse({ ...value, ...change }).success, false);
  }
});

test('close error filter exposes only allowlisted conditions in fixed order', () => {
  let status, body;
  const response = { locals: {}, status(value) { status = value; return this; }, json(value) { body = value; } };
  const error = new CostingError('JOB_CLOSE_CONDITIONS', [...jobCloseConditions].reverse().concat('private SQL', 'LABOR_UNAVAILABLE'));
  new ApiErrorFilter().catch(error, { switchToHttp: () => ({ getResponse: () => response }) });
  assert.equal(status, 409);
  assert.deepEqual(body, { code: 'JOB_CLOSE_CONDITIONS', conditions: jobCloseConditions });
});

test('job.close audit accepts only status/version metadata', () => {
  const event = { eventId: randomUUID(), occurredAt: new Date(), actor: { kind: 'user', userId: 1 },
    module: 'costing', action: 'job.close', entity: 'job', recordId: 1, outcome: 'success',
    details: { status: 'finalizada', snapshotVersion: 1 } };
  assert.equal(auditEventSchema.safeParse(event).success, true);
  for (const change of [{ actor: { kind: 'system' } }, { recordId: null }, { outcome: 'failure' },
    { details: { status: 'en_proceso', snapshotVersion: 1 } }, { details: { status: 'finalizada', snapshotVersion: 2 } },
    ...['amount', 'hours', 'snapshot', 'displayName', 'signature', 'reason'].map(key => ({ details: { ...event.details, [key]: 'private' } }))]) {
    assert.equal(auditEventSchema.safeParse({ ...event, ...change }).success, false);
  }
});

test('labor rates validate decimal strings, strict bodies, ISO instants and required reasons', () => {
  const valid = { hourlyRate: '18000.00', reason: ' Tarifa autorizada ' };
  assert.deepEqual(createLaborRateInput(valid), { hourlyRate: '18000.00', reason: 'Tarifa autorizada' });
  for (const hourlyRate of ['1', '0.01', '9999999999999999.99', '0001.50']) {
    assert.equal(createLaborRateInput({ ...valid, hourlyRate }).hourlyRate, hourlyRate);
  }
  for (const effectiveFrom of ['2026-11-29T15:00:00Z', '2026-11-29T12:00:00-03:00']) {
    assert.equal(createLaborRateInput({ ...valid, effectiveFrom }).effectiveFrom, effectiveFrom);
  }
  for (const [field, values] of [
    ['hourlyRate', [undefined, null, 18000, '0', '0.00', '-1', '1e3', 'NaN', 'Infinity', ' 1', '.50', '1.', '1.001', '10000000000000000']],
    ['reason', [undefined, null, 1, '', '   ', 'x'.repeat(1001), 'dato\nprivado', 'dato\u007f']],
    ['effectiveFrom', [null, 1, '', '2026-01-01', '2026-02-30T00:00:00Z', 'infinity', '2026-11-29T10:00:00']],
  ]) {
    for (const value of values) assert.throws(() => createLaborRateInput({ ...valid, [field]: value }), RequestValidationError);
  }
  for (const value of [null, [], 'private', { ...valid, unknown: 'private' }]) {
    assert.throws(() => createLaborRateInput(value), RequestValidationError);
  }
});

test('labor rate pagination shares bounded strict pagination rules', () => {
  assert.deepEqual(laborRatesQueryInput({}), { limit: 20, offset: 0 });
  assert.deepEqual(laborRatesQueryInput({ limit: '100', offset: '2147483647' }), { limit: 100, offset: 2147483647 });
  for (const query of [{ limit: '0' }, { limit: '101' }, { limit: ['1', '2'] }, { offset: '-1' },
    { offset: '2147483648' }, { offset: '1.5' }, { unknown: 'private' }]) {
    assert.throws(() => laborRatesQueryInput(query), RequestValidationError);
  }
});

test('default sheet ports use the supplied manager and propagate failures', async () => {
  for (const [port, method, rows, data] of [
    [defaults.defaultApprovedLabor, 'currentApproved', [], []],
    [defaults.defaultSheetClosureFacts, 'facts', [{ approvedSignedCount: 0, pendingCount: 0, observedCount: 0 }],
      { approvedSignedCount: 0, pendingCount: 0, observedCount: 0 }],
  ]) {
    const manager = { async query(sql, params) { assert.deepEqual(params, [17]); assert.match(sql, /service_sheets/); return rows; } };
    assert.deepEqual(await port[method](17, manager), { status: 'available', data });
    const failure = new Error('database failure');
    await assert.rejects(port[method](17, { async query() { throw failure; } }), error => error === failure);
  }
});

test('D12 default budget port queries its caller transaction and only accepts the explicitly linked approved net', async () => {
  const { defaultApprovedBudget } = defaults;
  const data = { budgetKey: '1', versionKey: '2', amount: '900.00' };
  const manager = (rows) => ({ async query(sql, params) {
    assert.deepEqual(params, [17]);
    assert.match(sql, /v.id=b.linked_version_id AND v.status='approved'/);
    assert.match(sql, /v.net_subtotal::text AS amount/);
    return rows;
  } });
  assert.deepEqual(await defaultApprovedBudget.total(17, manager([data])), { status: 'available', data });
  assert.deepEqual(await defaultApprovedBudget.total(17, manager([])), { status: 'unavailable', reason: 'NOT_INTEGRATED' });
});

test('labor rate audit schema only accepts safe user success metadata', () => {
  const event = { eventId: randomUUID(), occurredAt: new Date(), actor: { kind: 'user', userId: 1 },
    module: 'costing', action: 'labor_rate.create', entity: 'labor_rate', recordId: 1, outcome: 'success', details: {} };
  assert.equal(auditEventSchema.safeParse(event).success, true);
  for (const change of [{ actor: { kind: 'system' } }, { recordId: null }, { outcome: 'failure' }, { module: 'inventory' },
    { entity: 'job' }, { body: 'private' }, ...['hourlyRate', 'hours', 'reason', 'token'].map(key => ({ details: { [key]: 'private' } }))]) {
    assert.equal(auditEventSchema.safeParse({ ...event, ...change }).success, false);
  }
});

test('CostingError is filtered to its public code', () => {
  let status, body;
  const response = { locals: {}, status(value) { status = value; return this; }, json(value) { body = value; } };
  new ApiErrorFilter().catch(new CostingError('LABOR_RATE_EFFECTIVE_FROM_CONFLICT'), {
    switchToHttp: () => ({ getResponse: () => response }),
  });
  assert.equal(status, 409);
  assert.deepEqual(body, { code: 'LABOR_RATE_EFFECTIVE_FROM_CONFLICT' });
});

test('D6 contract accepts current versions once and rejects duplicate sheets, invalid dates and coerced hours', () => {
  const contribution = { sheetKey: 'S1', versionKey: 'v2', hours: '999999999999999.999',
    approvedAt: '2190-01-01T00:00:00.123456Z' };
  const source = { status: 'available', data: [contribution] };
  assert.deepEqual(approvedLaborSourceInput(source), source);
  assert.deepEqual(approvedLaborSourceInput({ status: 'available', data: [] }), { status: 'available', data: [] });
  for (const data of [[contribution, { ...contribution, versionKey: 'v1' }], [contribution, contribution],
    ...[null, 2, '-1', '1e3', '1.0001', '1000000000000000'].map(hours => [{ ...contribution, hours }]),
    [{ ...contribution, sheetKey: ' ' }], [{ ...contribution, versionKey: '' }],
    [{ ...contribution, approvedAt: '2026-02-30T00:00:00Z' }], [{ ...contribution, ignored: true }]]) {
    assert.throws(() => approvedLaborSourceInput({ status: 'available', data }), error => !(error instanceof RequestValidationError));
  }
});

test('financial ports distinguish a real zero from missing integration and preserve decimal strings', () => {
  for (const [parse, data, overflow] of [
    [approvedBudgetSourceInput, { budgetKey: 'B1', versionKey: 'v1', amount: '9999999999999999.99' }, '10000000000000000'],
    [collectedAmountSourceInput, { amount: '0' }, '1' + '0'.repeat(26)],
  ]) {
    assert.deepEqual(parse({ status: 'available', data }), { status: 'available', data });
    assert.deepEqual(parse({ status: 'unavailable', reason: 'NOT_INTEGRATED' }), { status: 'unavailable', reason: 'NOT_INTEGRATED' });
    for (const amount of [0, null, 'NaN', '-1', '1.001', overflow]) {
      assert.throws(() => parse({ status: 'available', data: { ...data, amount } }));
    }
    assert.throws(() => parse({ status: 'unavailable', reason: 'NOT_INTEGRATED', data }));
  }
});

test('costing checks session and management role before identifiers, inputs or database lookup', async () => {
  const identity = { id: randomUUID(), accountId: 1 };
  for (const role of ['finance', 'warehouse', 'supervisor', 'technician', 'reader']) {
    const access = new CostingAccessService({ async session(_identity, activity) {
      assert.equal(activity, false);
      return { user: { role } };
    } });
    const database = { async get() { assert.fail('Unauthorized lookup'); } };
    const costs = new JobCostsService(database, access);
    const rates = new LaborRatesService(database, access);
    const closures = new JobClosuresService(database, access);
    for (const operation of [costs.get(identity, 'bad', {}), costs.get(identity, '2147483647', {}),
      rates.list(identity, {}), rates.create(identity, null), closures.close(identity, 'bad', null, {})]) {
      await assert.rejects(operation, { code: 'FORBIDDEN' });
    }
  }
  const access = new CostingAccessService({ async session() { throw new AuthError('SESSION_REQUIRED'); } });
  await assert.rejects(new JobCostsService({}, access).get(null, 'bad', {}), { code: 'SESSION_REQUIRED' });
  await assert.rejects(new JobCostsService({}, access).getForExport(null, 'bad', { format: 'xlsx' }), { code: 'SESSION_REQUIRED' });
  await assert.rejects(new JobClosuresService({}, access).close(null, 'bad', null, {}), { code: 'SESSION_REQUIRED' });
});

test('D14 export query validates strict format without unknown parameters', () => {
  assert.equal(exportJobCostsQueryInput({ format: 'xlsx' }), 'xlsx');
  assert.equal(exportJobCostsQueryInput({ format: 'pdf' }), 'pdf');
  for (const query of [{}, { format: 'csv' }, { format: ['xlsx', 'pdf'] }, { format: 'xlsx', extra: '1' }]) {
    assert.throws(() => exportJobCostsQueryInput(query), RequestValidationError);
  }
});

test('D14 Excel cells preserve exact numeric precision and avoid floating-point loss on large figures', () => {
  assert.deepEqual(toExcelDecimalCell('0.00', 'clp'), { kind: 'number', value: 0, numFmt: '#,##0' });
  assert.deepEqual(toExcelDecimalCell('13000.00000', 'clp'), { kind: 'number', value: 13000, numFmt: '#,##0' });
  assert.deepEqual(toExcelDecimalCell('-15000.50000', 'clp'), { kind: 'number', value: -15000.5, numFmt: '#,##0.0' });
  assert.deepEqual(toExcelDecimalCell('4.000', 'hours'), { kind: 'number', value: 4, numFmt: '0.000' });
  assert.deepEqual(toExcelDecimalCell(null, 'clp'), { kind: 'text', value: 'No disponible' });
  assert.deepEqual(toExcelDecimalCell('999999999999999.00', 'clp'), {
    kind: 'number', value: 999999999999999, numFmt: '#,##0',
  });
  // Above 15 significant digits / MAX_SAFE_INTEGER stays exact text instead of rounding in IEEE-754 float64.
  assert.deepEqual(toExcelDecimalCell('9007199254740993.00', 'clp'), { kind: 'text', value: '9007199254740993' });
  assert.deepEqual(toExcelDecimalCell('123456789012345.67', 'clp'), { kind: 'text', value: '123456789012345.67' });
});

test('D14 renders readable XLSX and PDF covering partial costs, zeroes, negative margins, and missing sources', async () => {
  const exporter = new JobCostsExportService();
  const baseSnapshot = {
    job: { id: 3, jobCode: 'OBR-003', name: 'Cámara frigorífica', status: 'en_proceso' },
    queriedAt: new Date('2026-12-12T22:30:00Z'),
    costs: {
      jobId: 3,
      status: 'en_proceso',
      currency: 'CLP',
      materials: { status: 'available', amount: '13000.00000', movementCount: 1, items: [] },
      labor: { status: 'available', hours: '4.000', amount: '72000.00000', contributions: [] },
      budget: { status: 'available', budgetKey: '10', versionKey: '20', amount: '80000.00' },
      realCost: { amount: '85000.00000', partial: false, knownAmount: '85000.00000' },
      estimatedMargin: { status: 'available', amount: '-5000.00000' },
      collected: { status: 'available', amount: '0.00' },
      closure: null,
    },
  };

  const xlsx = await exporter.render(baseSnapshot, 'xlsx');
  assert.equal(xlsx.filename, 'costos-OBR-003.xlsx');
  const wb = new ExcelJS.Workbook();
  await wb.xlsx.load(xlsx.buffer);
  const sheet = wb.getWorksheet('Costos de obra');
  assert.ok(sheet);
  assert.deepEqual(sheet.getRow(1).values.slice(1), [
    'Código de obra', 'Fecha de consulta', 'Materiales netos', 'Horas aprobadas vigentes', 'Mano de obra',
    'Costo real', 'Indicador de parcialidad', 'Presupuesto', 'Margen estimado', 'Cobrado',
  ]);
  const row = sheet.getRow(2).values.slice(1);
  assert.equal(row[0], 'OBR-003');
  assert.equal(row[2], 13000);
  assert.equal(row[3], 4);
  assert.equal(row[4], 72000);
  assert.equal(row[5], 85000);
  assert.equal(row[6], 'Completo');
  assert.equal(row[7], 80000);
  assert.equal(row[8], -5000);
  assert.equal(row[9], 0);

  const partialPdf = await exporter.render({
    ...baseSnapshot,
    costs: {
      ...baseSnapshot.costs,
      labor: { status: 'unavailable', reason: 'LABOR_RATE_NOT_CONFIGURED', hours: null, amount: null, contributions: null },
      budget: { status: 'unavailable', reason: 'NOT_INTEGRATED', amount: null },
      realCost: { amount: null, partial: true, knownAmount: '13000.00000' },
      estimatedMargin: { status: 'unavailable', amount: null },
      collected: { status: 'unavailable', reason: 'NOT_INTEGRATED', amount: null },
    },
  }, 'pdf');
  assert.equal(partialPdf.filename, 'costos-OBR-003.pdf');
  assert.equal(partialPdf.buffer.subarray(0, 5).toString('ascii'), '%PDF-');

  const partialXlsx = await exporter.render({
    ...baseSnapshot,
    costs: {
      ...baseSnapshot.costs,
      labor: { status: 'unavailable', reason: 'LABOR_RATE_NOT_CONFIGURED', hours: null, amount: null, contributions: null },
      budget: { status: 'unavailable', reason: 'NOT_INTEGRATED', amount: null },
      realCost: { amount: null, partial: true, knownAmount: '13000.00000' },
      estimatedMargin: { status: 'available', amount: '9999.00000' },
      collected: { status: 'unavailable', reason: 'NOT_INTEGRATED', amount: null },
    },
  }, 'xlsx');
  const wbPartial = new ExcelJS.Workbook();
  await wbPartial.xlsx.load(partialXlsx.buffer);
  const partialRow = wbPartial.getWorksheet('Costos de obra').getRow(2).values.slice(1);
  assert.equal(partialRow[3], 'No disponible');
  assert.equal(partialRow[4], 'No disponible');
  assert.equal(partialRow[5], 13000);
  assert.equal(partialRow[6], 'Costo parcial');
  assert.equal(partialRow[7], 'No disponible');
  assert.equal(partialRow[8], 'No disponible');
  assert.equal(partialRow[9], 'No disponible');
});

function decodePdfContent(pdfBuffer) {
  const winAnsi1252 = {
    0x80: '€', 0x82: '‚', 0x83: 'ƒ', 0x84: '„', 0x85: '…', 0x86: '†', 0x87: '‡', 0x88: 'ˆ',
    0x89: '‰', 0x8a: 'Š', 0x8b: '‹', 0x8c: 'Œ', 0x8e: 'Ž', 0x91: '‘', 0x92: '’', 0x93: '“',
    0x94: '”', 0x95: '•', 0x96: '–', 0x97: '—', 0x98: '˜', 0x99: '™', 0x9a: 'š', 0x9b: '›',
    0x9c: 'œ', 0x9e: 'ž', 0x9f: 'Ÿ',
  };
  const decodeWinAnsiBytes = buf => [...buf].map(b => winAnsi1252[b] ?? String.fromCharCode(b)).join('');
  const startMarker = Buffer.from('stream\n');
  const endMarker = Buffer.from('\nendstream');
  let output = '';
  let pos = 0;
  while (true) {
    const markerIdx = pdfBuffer.indexOf(startMarker, pos);
    if (markerIdx === -1) break;
    const dataStart = markerIdx + startMarker.length;
    const dataEnd = pdfBuffer.indexOf(endMarker, dataStart);
    if (dataEnd === -1) break;
    const chunk = pdfBuffer.subarray(dataStart, dataEnd);
    const inflated = inflateSync(chunk).toString('latin1');
    for (const block of inflated.matchAll(/BT[\s\S]*?ET/g)) {
      for (const hex of block[0].matchAll(/<([0-9a-fA-F]+)>/g)) {
        output += decodeWinAnsiBytes(Buffer.from(hex[1], 'hex'));
      }
      output += '\n';
    }
    pos = dataEnd + endMarker.length;
  }
  return output;
}

test('D14 PDF header preserves tildes/ñ for WinAnsi names and omits unrepresentable optional names safely', async () => {
  const exporter = new JobCostsExportService();
  assert.equal(isWinAnsiRepresentable('Cámara Ñandú'), true);
  assert.equal(isWinAnsiRepresentable('Obra Ñandú ⚒ 李 😜'), false);

  const base = {
    job: { id: 3, jobCode: 'OBR-003', name: 'Cámara Ñandú', status: 'en_proceso' },
    queriedAt: new Date('2026-12-12T22:30:00Z'),
    costs: {
      jobId: 3, status: 'en_proceso', currency: 'CLP',
      materials: { status: 'available', amount: '13000.00000', movementCount: 1, items: [] },
      labor: { status: 'available', hours: '4.000', amount: '72000.00000', contributions: [] },
      budget: { status: 'unavailable', reason: 'NOT_INTEGRATED', amount: null },
      realCost: { amount: '85000.00000', partial: false, knownAmount: '85000.00000' },
      estimatedMargin: { status: 'unavailable', amount: null },
      collected: { status: 'available', amount: '0.00' },
      closure: null,
    },
  };

  const validPdf = await exporter.render(base, 'pdf');
  const validText = decodePdfContent(validPdf.buffer);
  assert.match(validText, /Obra: OBR-003 · Cámara Ñandú\s+\|\s+Estado: En proceso/);

  const mixedPdf = await exporter.render({ ...base, job: { ...base.job, name: 'Obra Ñandú ⚒ 李 😜' } }, 'pdf');
  const mixedText = decodePdfContent(mixedPdf.buffer);
  assert.match(mixedText, /Obra: OBR-003\s+\|\s+Estado: En proceso/);
  assert.doesNotMatch(mixedText, /Ñandú/);
});

test('D14 PDF title and footer use business wording without internal milestone codes', async () => {
  const exporter = new JobCostsExportService();
  const pdf = await exporter.render({
    job: { id: 3, jobCode: 'OBR-003', name: 'Cámara frigorífica', status: 'en_proceso' },
    queriedAt: new Date('2026-12-12T22:30:00Z'),
    costs: {
      jobId: 3, status: 'en_proceso', currency: 'CLP',
      materials: { status: 'available', amount: '13000.00000', movementCount: 1, items: [] },
      labor: { status: 'available', hours: '4.000', amount: '72000.00000', contributions: [] },
      budget: { status: 'unavailable', reason: 'NOT_INTEGRATED', amount: null },
      realCost: { amount: '85000.00000', partial: false, knownAmount: '85000.00000' },
      estimatedMargin: { status: 'unavailable', amount: null },
      collected: { status: 'available', amount: '0.00' },
      closure: null,
    },
  }, 'pdf');
  const text = decodePdfContent(pdf.buffer);
  assert.match(text, /Omega FYAG — Reporte de costos por obra\n/);
  assert.match(text, /Fuente: costos actuales de la obra\. "No disponible" indica ausencia de fuente integrada o tarifa aplicable\.\n/);
  assert.doesNotMatch(text, /\bD\d+\b/);
});



