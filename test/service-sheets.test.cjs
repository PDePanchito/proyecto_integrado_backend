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
