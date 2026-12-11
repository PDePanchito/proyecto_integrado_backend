const assert = require('node:assert/strict');
const { test } = require('node:test');
const { serviceSheetCatalog } = require('../dist/service-sheets/service-sheet-catalog.js');
const { ServiceSheetsRepository } = require('../dist/service-sheets/service-sheets.repository.js');
test('D1 preserves sourced catalog labels and disables the placeholder in production', () => {
  assert.equal(serviceSheetCatalog.catalogVersion, 1);
  const [type] = serviceSheetCatalog.serviceTypes;
  assert.equal(type.id, 'PLACEHOLDER_SERVICE_TYPE_1'); assert.equal(type.enabledInProduction, false);
  assert.equal(type.checklistVersion, 1); assert.ok(Object.isFrozen(type.checklist));
  assert.deepEqual(type.checklist.map(i => [i.id, i.label, i.required]), [
    ['safety', 'Revisé las condiciones de seguridad', true], ['operation', 'Comprobé el funcionamiento del equipo', true],
    ['cleanup', 'Dejé el área de trabajo limpia', true],
  ]);
});
test('D1 creation requires a caller transaction before executing SQL', async () => {
  await assert.rejects(() => new ServiceSheetsRepository().createDraft(1, 1, {}), /caller transaction/);
});
test('D1 TypeORM metadata builds offline and registers version/file composite relations', async () => {
  const { createPostgresDataSource } = require('../dist/database/data-source.js');
  const db = createPostgresDataSource('postgresql://localonly@127.0.0.1:55432/omega_ci');
  await db.buildMetadatas();
  for (const table of ['service_sheets', 'service_sheet_versions', 'service_sheet_materials', 'service_sheet_photos']) {
    assert.ok(db.entityMetadatas.some(m => m.tableName === table));
  }
  const versions = db.entityMetadatas.find(m => m.tableName === 'service_sheet_versions');
  assert.equal(versions.columns.find(c => c.databaseName === 'hours').scale, 3);
  const files = db.entityMetadatas.find(m => m.tableName === 'files');
  assert.deepEqual(files.foreignKeys.find(f => f.referencedTablePath === 'public.service_sheet_versions').columnNames, ['sheet_id', 'job_id']);
});
const { draftInput, sheetsPage } = require('../dist/service-sheets/service-sheets-input.js');
const { RequestValidationError } = require('../dist/http/request-validation.error.js');
test('D2 draft defaults, exact decimals, nullable fields and line breaks', () => {
  const empty = draftInput({});
  assert.deepEqual(empty, { serviceTypeId: null, checklistVersion: null, answers: [], description: null, hours: null,
    materials: [], photoFileIds: [], signatureFileId: null });
  assert.equal(draftInput({ hours: '999999999999999.999' }).hours, '999999999999999.999');
  assert.equal(draftInput({ hours: '000.1', description: '  Revisión\r\nEquipo  ' }).hours, '0.100');
  assert.equal(draftInput({ description: '  \n ' }).description, null);
  assert.equal(draftInput({ materials: [{ itemId: 1, unit: 'M', quantity: '0.001' }] }).materials[0].quantity, '0.001');
});
test('D2 strict nested input rejects server fields, placeholders, controls, malformed decimals and duplicates', () => {
  for (const value of [null, [], 1, { version: 1 }, { status: 'approved' }, { hours: 3 }, ...['-1', '+1', '1e2', '.1', '1.', '1.0000', '1000000000000000'].map(hours => ({ hours })),
    { description: 'demo\ttext' }, { serviceTypeId: 'PLACEHOLDER_SERVICE_TYPE_1', checklistVersion: 1 }, { checklistVersion: 1 },
    { answers: [{ itemId: 'unknown', checked: true }] }, { answers: [{ itemId: 'safety', checked: 'true' }] },
    { materials: [{ itemId: 1, unit: 'M', quantity: '0' }] }, { materials: [{ itemId: 1, unit: 'M', quantity: '1', price: 2 }] }]) {
    assert.throws(() => draftInput(value), RequestValidationError);
  }
  for (const value of [{ photoFileIds: [1, 1] }, { materials: Array(2).fill({ itemId: 1, unit: 'M', quantity: '1' }) }]) {
    assert.throws(() => draftInput(value), e => e.details.some(d => d.code === 'DUPLICATE' && d.field.endsWith('.1')));
  }
  assert.throws(() => draftInput({ materials: [{ itemId: 1, unit: 'M', quantity: '1', price: 2 }] }),
    e => e.details.some(d => d.field === 'materials.0' && d.code === 'UNEXPECTED_PARAMETER'));
});
test('D2 strict pagination accepts defaults/bounds and rejects repeated/nested/unknown keys', () => {
  assert.deepEqual(sheetsPage({}), { limit: 20, offset: 0 });
  assert.deepEqual(sheetsPage({ limit: '100', offset: '2147483647' }), { limit: 100, offset: 2147483647 });
  for (const value of [{ limit: '0' }, { limit: '101' }, { offset: '-1' }, { offset: '2147483648' }, { q: '' }, { limit: ['1', '2'] }, { limit: { x: '1' } }, { limit: '1.0' }]) {
    assert.throws(() => sheetsPage(value), RequestValidationError);
  }
});
const { patchSheetInput, mergeDraft, optionsQuery } = require('../dist/service-sheets/service-sheets-input.js');
test('D3 PATCH preserves omissions, normalizes clearing and requires revision, fields and explicit catalog pair', () => {
  const current = draftInput({ hours: '2', description: 'Texto' });
  assert.deepEqual(patchSheetInput({ expectedVersion: 1, hours: null }), { expectedVersion: 1, hours: null });
  const next = mergeDraft(patchSheetInput({ expectedVersion: 1, description: ' \n ' }), current);
  assert.equal(next.description, null); assert.equal(next.hours, '2.000');
  for (const body of [{}, { hours: '1' }, { expectedVersion: 1 }, { expectedVersion: 0, hours: '1' },
    { expectedVersion: '1', hours: '1' }, { expectedVersion: 2147483648, hours: '1' },
    { expectedVersion: 1, serviceTypeId: null }, { expectedVersion: 1, checklistVersion: null },
    { expectedVersion: 1, materials: null }, { expectedVersion: 1, answers: null }, { expectedVersion: 1, authorId: 1 }]) {
    assert.throws(() => patchSheetInput(body), RequestValidationError);
  }
  const previous = { ...current, serviceTypeId: 'RETIRED', checklistVersion: 1, answers: [{ itemId: 'safety', checked: true }] };
  assert.throws(() => mergeDraft(patchSheetInput({ expectedVersion: 1, serviceTypeId: null, checklistVersion: null }), previous),
    e => e.details.some(d => d.field === 'answers' && d.code === 'REQUIRED'));
  assert.throws(() => mergeDraft(patchSheetInput({ expectedVersion: 1, serviceTypeId: null, checklistVersion: null, answers: previous.answers }), previous), RequestValidationError);
  assert.deepEqual(mergeDraft(patchSheetInput({ expectedVersion: 1, serviceTypeId: null, checklistVersion: null, answers: [] }), previous), current);
});
test('D3 options query keeps literal search, trims text and rejects unknown/repeated/nested inputs', () => {
  assert.deepEqual(optionsQuery({}), { limit: 20, offset: 0 });
  assert.equal(optionsQuery({ q: '  %_\\  ' }).q, '%_\\');
  for (const body of [{ q: '' }, { q: ' ' }, { q: 'x'.repeat(101) }, { q: ['a', 'b'] }, { q: { x: 'a' } }, { price: '1' }, { limit: '101' }]) {
    assert.throws(() => optionsQuery(body), RequestValidationError);
  }
});
