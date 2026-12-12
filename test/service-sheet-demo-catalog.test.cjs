require('reflect-metadata');
const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const { tmpdir } = require('node:os');
const { test } = require('node:test');
const fixture = require('./fixtures/service-sheet-trial-catalog.json');

const flag = 'SERVICE_SHEET_DEMO_CATALOG';
process.env[flag] = 'true';
const catalogModule = require.resolve('../dist/service-sheets/service-sheet-catalog.js');
const inputModule = require.resolve('../dist/service-sheets/service-sheets-input.js');
const { serviceSheetCatalog } = require(catalogModule);
const { draftInput, mergeDraft, patchSheetInput, submissionInput } = require(inputModule);
const { ServiceSheetsService } = require('../dist/service-sheets/service-sheets.service.js');

test('the compiled catalog reads the opt-in independently of the working directory', () => {
  for (const mode of [undefined, 'false', '1', 'true']) {
    const env = { ...process.env };
    if (mode === undefined) delete env[flag];
    else env[flag] = mode;
    const output = execFileSync(process.execPath, ['-e', `
      const { serviceSheetCatalog } = require(process.argv[1]);
      const { draftInput } = require(process.argv[2]);
      const [type] = require(process.argv[3]).serviceTypes;
      let canDraft = false;
      try { draftInput({ serviceTypeId: type.id, checklistVersion: type.checklistVersion }); canDraft = true; }
      catch (error) { if (!error.details?.some(issue => issue.field === 'serviceTypeId')) throw error; }
      process.stdout.write(JSON.stringify({ serviceSheetCatalog, canDraft }));
    `, catalogModule, inputModule, require.resolve('./fixtures/service-sheet-trial-catalog.json')], { cwd: tmpdir(), env, encoding: 'utf8' });
    const { serviceSheetCatalog: loaded, canDraft } = JSON.parse(output);
    assert.equal(canDraft, mode === 'true');
    if (mode === 'true') assert.deepEqual(loaded, fixture);
    else assert.deepEqual(loaded.serviceTypes.map(({ id, enabledInProduction }) => [id, enabledInProduction]), [
      ['PLACEHOLDER_SERVICE_TYPE_1', false],
    ]);
  }
});

test('the options service publishes the immutable fixture while leaving the materials projection intact', async () => {
  const identity = { accountId: 1, id: 'test-session' }, user = { id: 1, role: 'technician' };
  const manager = { async query(sql, args) {
    assert.deepEqual(args, sql.includes('count(*)') ? [''] : ['', 20, 0]);
    return sql.includes('count(*)') ? [{ total: 0 }] : [];
  } };
  const connection = { async transaction(isolation, read) {
    assert.equal(isolation, 'REPEATABLE READ');
    return read(manager);
  } };
  const service = new ServiceSheetsService({ get: async () => connection }, { session: async () => ({ user }) },
    { revalidate: async (transaction, session) => {
      assert.equal(transaction, manager);
      assert.equal(session, identity);
      return user;
    } });

  assert.deepEqual(await service.options(identity, {}), {
    ...fixture, units: ['UN', 'M'], materials: { items: [], total: 0, limit: 20, offset: 0 },
  });
  assert.ok(Object.isFrozen(serviceSheetCatalog));
  assert.ok(Object.isFrozen(serviceSheetCatalog.serviceTypes));
  for (const type of serviceSheetCatalog.serviceTypes) {
    assert.ok(Object.isFrozen(type));
    assert.ok(Object.isFrozen(type.checklist));
    assert.ok(type.checklist.every(Object.isFrozen));
  }
});

test('the enabled validators enforce each demo pair and its distinct required answers', () => {
  for (const type of fixture.serviceTypes) {
    const answers = type.checklist.map(item => ({ itemId: item.id, checked: true }));
    const payload = {
      serviceTypeId: type.id, checklistVersion: type.checklistVersion, answers,
      description: 'Demo', hours: '1.000', photoFileIds: [1, 2, 3], signatureFileId: 4,
    };
    const draft = draftInput(payload);
    assert.equal(draft.serviceTypeId, type.id);
    assert.deepEqual(submissionInput(draft), draft);
    assert.throws(() => draftInput({ ...payload, checklistVersion: type.checklistVersion + 1 }),
      error => error.details.some(({ field }) => field === 'checklistVersion'));
    assert.throws(() => submissionInput({ ...draft, answers: answers.slice(1) }),
      error => error.details.some(({ field, code }) => field === 'answers' && code === 'REQUIRED'));
    const foreignItem = fixture.serviceTypes.flatMap(other => other.checklist).find(item => !type.checklist.some(own => own.id === item.id));
    assert.throws(() => mergeDraft(patchSheetInput({ expectedVersion: 1, answers: [{ itemId: foreignItem.id, checked: true }] }), draft),
      error => error.details.some(({ field }) => field === 'answers.0.itemId'));
  }
});
