import { CreatePayables1797279200000 } from '../../dist/database/migrations/1797279200000-create-payables.js';
import { CreatePurchaseOrders1797192800000 } from '../../dist/database/migrations/1797192800000-create-purchase-orders.js';
import { CreateReceivables1797106400000 } from '../../dist/database/migrations/1797106400000-create-receivables.js';
import { CreateJobBudgets1797020000000 } from '../../dist/database/migrations/1797020000000-create-job-budgets.js';
import { CreateServiceSheetReceipts1796774400000 } from '../../dist/database/migrations/1796774400000-create-service-sheet-receipts.js';
import { CreateServiceSheets1796688000000 } from '../../dist/database/migrations/1796688000000-create-service-sheets.js';
import { AddItemFicha1796601600000 } from '../../dist/database/migrations/1796601600000-add-item-ficha.js';
import { AddJobsAssignmentsAgenda1796428800000 } from '../../dist/database/migrations/1796428800000-add-jobs-assignments-agenda.js';
import { AddSupplierFicha1796515200000 } from '../../dist/database/migrations/1796515200000-add-supplier-ficha.js';
import { CreateJobCosting1796083200000 } from '../../dist/database/migrations/1796083200000-create-job-costing.js';
import assert from 'node:assert/strict';
import { randomInt, randomUUID } from 'node:crypto';
import test from 'node:test';
import { Client } from '../../dist/clients/client.entity.js';
import { createPostgresDataSource } from '../../dist/database/data-source.js';
import { CreatePartiesAndClients1795651200000 } from '../../dist/database/migrations/1795651200000-create-parties-and-clients.js';
import { CreateInventoryCatalogs1795737600000 } from '../../dist/database/migrations/1795737600000-create-inventory-catalogs.js';
import { CreateInventory1795824000000 } from '../../dist/database/migrations/1795824000000-create-inventory.js';
import { CreateFiles1795910400000 } from '../../dist/database/migrations/1795910400000-create-files.js';
import { Party } from '../../dist/parties/party.entity.js';

const partyFixture = (rut) => ({ rut, legalName: 'Empresa Demo SpA', businessLine: 'Servicios ficticios' });
const clientFixture = (partyId) => ({
  partyId, addressLine: 'Camino Demo 123', addressCommune: 'Chillán', addressRegion: 'Ñuble',
  contactName: 'Contacto Demo', contactEmail: 'contacto@demo.example',
});

function databaseUrl() {
  const url = process.env.TEST_DATABASE_URL;
  assert.ok(url, 'Set TEST_DATABASE_URL to a dedicated PostgreSQL test database.');
  return url;
}

test('the clients migration enforces persistence invariants and supports down/up', async (t) => {
  const db = await createPostgresDataSource(databaseUrl()).initialize();
  const runner = db.createQueryRunner();
  try {
    await db.runMigrations();
    assert.deepEqual(await db.runMigrations(), []);
    await runner.startTransaction();
    await new CreatePayables1797279200000().down(runner);
    await new CreatePurchaseOrders1797192800000().down(runner);
    await new CreateReceivables1797106400000().down(runner);
    await new CreateJobBudgets1797020000000().down(runner);
    await new CreateServiceSheetReceipts1796774400000().down(runner);
    await new CreateServiceSheets1796688000000().down(runner);
    // Roll back all DDL and fixtures, preserving any pre-existing data and migration history.
    // Remove dependent inventory tables before exercising the earlier parties migration.
    await new AddItemFicha1796601600000().down(runner);
    await new AddSupplierFicha1796515200000().down(runner);
    await new AddJobsAssignmentsAgenda1796428800000().down(runner);
    await new CreateJobCosting1796083200000().down(runner);
    await new CreateFiles1795910400000().down(runner);
    await new CreateInventory1795824000000().down(runner);
    await new CreateInventoryCatalogs1795737600000().down(runner);
    const migration = new CreatePartiesAndClients1795651200000();
    await migration.down(runner);
    await migration.up(runner);
    const parties = runner.manager.getRepository(Party);
    const clients = runner.manager.getRepository(Client);
    const party = await parties.save(partyFixture('12.345.678-k'));
    const client = await clients.save(clientFixture(party.id));

    async function rejectsConstraint(operation, code, constraint) {
      await runner.query('SAVEPOINT expected_violation');
      try {
        await assert.rejects(operation, (error) =>
          [code].flat().includes(error.driverError?.code) && (!constraint || error.driverError?.constraint === constraint));
      } finally {
        await runner.query('ROLLBACK TO SAVEPOINT expected_violation');
        await runner.query('RELEASE SAVEPOINT expected_violation');
      }
    }

    t.beforeEach(() => runner.query('SAVEPOINT persistence_subtest'));
    t.afterEach(async () => {
      await runner.query('ROLLBACK TO SAVEPOINT persistence_subtest');
      await runner.query('RELEASE SAVEPOINT persistence_subtest');
    });

    await t.test('RUT keys are generated, canonical and unique across equivalent formats', async () => {
      assert.equal((await parties.findOneByOrFail({ id: party.id })).rutKey, '12345678-K');
      for (const rut of ['12345678-K', '12 345 678-k', '12.\t345.\n678-K']) {
        await rejectsConstraint(() => parties.insert(partyFixture(rut)), '23505', 'parties_rut_key_unique');
      }
      await rejectsConstraint(() => runner.query(
        'UPDATE public.parties SET rut_key=$1 WHERE id=$2', ['99999999-9', party.id]), '428C9');
      await parties.update(party.id, { rut: '23.456.789-k' });
      assert.equal((await parties.findOneByOrFail({ id: party.id })).rutKey, '23456789-K');
      await parties.update(party.id, { rut: party.rut });
      for (const rut of ['012345678-5', '123456789-K', '12345678K', '12345678-X', 'invalid-1']) {
        await rejectsConstraint(() => parties.update(party.id, { rut }), '23514', 'parties_rut_key_format');
      }
      // Check digits are deliberately an application concern, beyond the DB's format check.
      await parties.insert(partyFixture('77777777-8'));
    });

    await t.test('party identity fields are required, trimmed, nonblank and bounded', async () => {
      for (const [field, limit, constraint] of [
        ['rut', 32, 'parties_rut_valid'],
        ['legalName', 200, 'parties_legal_name_valid'],
        ['businessLine', 200, 'parties_business_line_valid'],
      ]) {
        await rejectsConstraint(() => parties.update(party.id, { [field]: null }), '23502');
        // Keep the canonical RUT valid to isolate its raw-text length/trim check.
        const invalid = field === 'rut'
          ? [' 12.345.678-k', '12.345.678-k\t', '12' + '.'.repeat(32) + '345678-k']
          : ['', ' \t\n', ' Demo', 'Demo\n', 'x'.repeat(limit + 1)];
        for (const value of invalid) {
          await rejectsConstraint(() => parties.update(party.id, { [field]: value }), '23514', constraint);
        }
      }
      await rejectsConstraint(() => runner.query(
        'INSERT INTO public.parties (id, rut, legal_name, business_line) VALUES (1, $1, $2, $3)',
        ['11111111-1', 'Demo', 'Servicios']), '428C9');
    });

    await t.test('party links are unique even after soft delete and restrict physical deletion', async () => {
      await rejectsConstraint(() => clients.insert(clientFixture(party.id)), '23505', 'clients_party_id_unique');
      await rejectsConstraint(() => clients.update(client.id, { partyId: null }), '23502');
      await rejectsConstraint(() => clients.update(client.id, { partyId: 2147483647 }), '23503', 'clients_party_id_fkey');
      // PostgreSQL 18 reports RESTRICT violations as 23001; earlier versions use 23503.
      await rejectsConstraint(() => parties.delete(party.id), ['23503', '23001'], 'clients_party_id_fkey');
      await runner.query(`
        UPDATE public.clients SET deleted_at=statement_timestamp(), updated_at=statement_timestamp() WHERE id=$1
      `, [client.id]);
      await rejectsConstraint(() => clients.insert(clientFixture(party.id)), '23505', 'clients_party_id_unique');
      await rejectsConstraint(() => parties.insert(partyFixture('12345678-K')), '23505', 'parties_rut_key_unique');
      await rejectsConstraint(() => parties.delete(party.id), ['23503', '23001'], 'clients_party_id_fkey');
      await clients.update(client.id, { deletedAt: null });
    });

    await t.test('client text fields enforce requiredness, trim and length bounds', async () => {
      for (const [field, limit, required, constraint] of [
        ['addressLine', 250, true, 'clients_address_line_valid'],
        ['addressCommune', 100, true, 'clients_address_commune_valid'],
        ['addressRegion', 100, true, 'clients_address_region_valid'],
        ['addressPostalCode', 20, false, 'clients_address_postal_code_valid'],
        ['contactName', 150, true, 'clients_contact_name_valid'],
        ['contactEmail', 254, false, 'clients_contact_email_valid'],
        ['representativeName', 150, false, 'clients_representative_name_valid'],
        ['paymentTerms', 500, false, 'clients_payment_terms_valid'],
      ]) {
        if (required) await rejectsConstraint(() => clients.update(client.id, { [field]: null }), '23502');
        for (const value of ['', ' \t\n', ' Demo', 'Demo\n', 'x'.repeat(limit + 1)]) {
          await rejectsConstraint(() => clients.update(client.id, { [field]: value }), '23514', constraint);
        }
      }
    });

    await t.test('at least one contact method is required and phone numbers are canonical', async () => {
      await rejectsConstraint(() => clients.update(client.id, { contactEmail: null, contactPhone: null }),
        '23514', 'clients_contact_required');
      for (const contactPhone of ['', '56900000001', '+56 9 0000 0001', '+01234567', '+1234567', '+1234567890123456']) {
        await rejectsConstraint(() => clients.update(client.id, { contactPhone }), '23514', 'clients_contact_phone_format');
      }
      for (const contactPhone of ['+12345678', '+56900000001', '+123456789012345']) {
        await clients.update(client.id, { contactEmail: null, contactPhone });
      }
      await clients.update(client.id, { contactEmail: client.contactEmail, contactPhone: null });
    });

    await t.test('a representative RUT requires a name and canonical format, without uniqueness', async () => {
      await rejectsConstraint(() => clients.update(client.id, { representativeRut: '12345678-K' }),
        '23514', 'clients_representative_name_required');
      await clients.update(client.id, { representativeName: 'Representante Demo' });
      for (const representativeRut of ['12.345.678-k', '12345678-k', '012345678-5', '12345678K', '']) {
        await rejectsConstraint(() => clients.update(client.id, { representativeRut }),
          '23514', 'clients_representative_rut_format');
      }
      await clients.update(client.id, { representativeRut: '12345678-K' });
      const other = await parties.save(partyFixture('11111111-1'));
      await clients.insert({ ...clientFixture(other.id), representativeName: 'Otro Demo', representativeRut: '12345678-K' });
      await clients.update(client.id, { representativeRut: null, representativeName: null });
    });

    await t.test('versions are positive and timestamps are consistent', async () => {
      assert.equal(client.version, 1);
      await rejectsConstraint(() => clients.update(client.id, { version: null }), '23502');
      for (const version of [0, -1]) {
        await rejectsConstraint(() => clients.update(client.id, { version }), '23514', 'clients_version_positive');
      }
      await rejectsConstraint(() => parties.update(party.id, { updatedAt: new Date(0) }),
        '23514', 'parties_timestamps_consistent');
      for (const change of [{ updatedAt: new Date(0) }, { deletedAt: new Date(0) }, { deletedAt: new Date('2100-01-01') }]) {
        await rejectsConstraint(() => clients.update(client.id, change), '23514', 'clients_timestamps_consistent');
      }
    });

    await t.test('outbox payload IDs, retry counts and safe error codes are constrained', async () => {
      const eventId = randomUUID();
      const [event] = await runner.query(`
        INSERT INTO public.audit_outbox (event_id, payload) VALUES ($1, $2) RETURNING *
      `, [eventId, JSON.stringify({ eventId })]);
      assert.equal(event.attempts, 0);
      assert.equal(event.last_error_code, null);
      assert.ok(event.created_at instanceof Date);
      assert.ok(event.next_attempt_at instanceof Date);
      for (const payload of [null, [], 'invalid', {}, { eventId: null }, { eventId: randomUUID() }]) {
        await rejectsConstraint(() => runner.query('UPDATE public.audit_outbox SET payload=$1 WHERE event_id=$2',
          [JSON.stringify(payload), eventId]), '23514', 'audit_outbox_payload_valid');
      }
      await rejectsConstraint(() => runner.query('UPDATE public.audit_outbox SET attempts=-1 WHERE event_id=$1', [eventId]),
        '23514', 'audit_outbox_attempts_nonnegative');
      await rejectsConstraint(() => runner.query('UPDATE public.audit_outbox SET last_error_code=$1 WHERE event_id=$2',
        ['arbitrary storage diagnostic', eventId]), '23514', 'audit_outbox_last_error_code_valid');
      for (const code of ['AUDIT_INVALID_EVENT', 'AUDIT_INVALID_ID', 'AUDIT_ID_CONFLICT',
        'AUDIT_NOT_CONFIGURED', 'AUDIT_STORAGE_UNAVAILABLE', 'INTERNAL_ERROR', null]) {
        await runner.query('UPDATE public.audit_outbox SET last_error_code=$1 WHERE event_id=$2', [code, eventId]);
      }
      await rejectsConstraint(() => runner.query('INSERT INTO public.audit_outbox (event_id, payload) VALUES ($1, $2)',
        [eventId, JSON.stringify({ eventId })]), '23505', 'audit_outbox_pkey');
      assert.deepEqual(await runner.query(`
        SELECT conname FROM pg_constraint WHERE conrelid='public.audit_outbox'::regclass AND contype='f'
      `), []);
    });

    await t.test('indexes support active clients and ordered outbox delivery', async () => {
      const indexes = await runner.query(`
        SELECT indexname, indexdef FROM pg_indexes WHERE schemaname='public'
          AND indexname IN ('clients_active_id_idx', 'audit_outbox_next_attempt_idx')
      `);
      assert.equal(indexes.length, 2);
      assert.match(indexes.find(index => index.indexname === 'clients_active_id_idx').indexdef,
        /\(id\) WHERE \(deleted_at IS NULL\)/);
      assert.match(indexes.find(index => index.indexname === 'audit_outbox_next_attempt_idx').indexdef,
        /\(next_attempt_at, event_id\)/);
    });

    await t.test('down removes all three populated tables and up can run again', async () => {
      const eventId = randomUUID();
      await runner.query('INSERT INTO public.audit_outbox (event_id, payload) VALUES ($1, $2)',
        [eventId, JSON.stringify({ eventId })]);
      await migration.down(runner);
      const [tables] = await runner.query(`
        SELECT to_regclass('public.parties') AS parties, to_regclass('public.clients') AS clients,
          to_regclass('public.audit_outbox') AS outbox
      `);
      assert.deepEqual(tables, { parties: null, clients: null, outbox: null });
      await migration.up(runner);
      assert.equal(await parties.count(), 0);
      assert.equal(await clients.count(), 0);
      assert.deepEqual(await runner.query('SELECT * FROM public.audit_outbox'), []);
    });
  } finally {
    try {
      if (runner.isTransactionActive) await runner.rollbackTransaction();
    } finally {
      await runner.release();
      await db.destroy();
    }
  }
});

test('party and client entities preserve every column and their relation across reconnection', async () => {
  const db = await createPostgresDataSource(databaseUrl()).initialize();
  let partyId;
  try {
    await db.runMigrations();
    const party = await db.getRepository(Party).save(partyFixture(`${randomInt(10000000, 100000000)}-k`));
    partyId = party.id;
    const fields = {
      ...clientFixture(partyId), addressPostalCode: '3780000', contactPhone: '+56900000001',
      representativeName: 'Representante Demo', representativeRut: '12345678-K', paymentTerms: '30 días',
    };
    const saved = await db.getRepository(Client).save(fields);
    assert.ok(Number.isInteger(party.id) && party.id > 0);
    assert.ok(Number.isInteger(saved.id) && saved.id > 0);
    await db.destroy();
    await db.initialize();
    assert.deepEqual(await db.runMigrations(), []);
    const read = await db.getRepository(Client).findOneOrFail({ where: { id: saved.id }, relations: { party: true } });
    for (const [field, value] of Object.entries(fields)) assert.deepEqual(read[field], value);
    assert.equal(read.id, saved.id);
    assert.equal(read.version, 1);
    assert.equal(read.deletedAt, null);
    assert.ok(read.createdAt instanceof Date);
    assert.ok(read.updatedAt >= read.createdAt);
    assert.equal(read.party.id, partyId);
    assert.equal(read.party.rut, party.rut);
    assert.equal(read.party.rutKey, party.rut.toUpperCase());
    assert.equal(read.party.legalName, party.legalName);
    assert.equal(read.party.businessLine, party.businessLine);
    assert.ok(read.party.createdAt instanceof Date);
    assert.ok(read.party.updatedAt >= read.party.createdAt);
  } finally {
    if (!db.isInitialized) await db.initialize();
    try {
      if (partyId !== undefined) {
        await db.getRepository(Client).delete({ partyId });
        await db.getRepository(Party).delete(partyId);
      }
    } finally {
      await db.destroy();
    }
  }
});
