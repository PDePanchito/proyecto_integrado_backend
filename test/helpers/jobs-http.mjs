import assert from 'node:assert/strict';
import { randomBytes, randomUUID, randomInt } from 'node:crypto';
import { hash } from 'argon2';
import { createApp } from '../../dist/app.js';
import { Account } from '../../dist/auth/account.entity.js';
import { AuthService } from '../../dist/auth/auth.service.js';
import { Client } from '../../dist/clients/client.entity.js';
import { Party } from '../../dist/parties/party.entity.js';
import { createPostgresDataSource } from '../../dist/database/data-source.js';
import { FakeFilesStorage } from '../../dist/files/storage/fake-files-storage.js';
import { removeJobs } from './jobs.mjs';

export const roles = ['management', 'finance', 'warehouse', 'reader', 'supervisor', 'technician'];
export async function harness() {
  assert.ok(process.env.TEST_DATABASE_URL);
  assert.ok(['127.0.0.1', 'localhost'].includes(new URL(process.env.TEST_DATABASE_URL).hostname));
  process.env.DATABASE_URL = process.env.TEST_DATABASE_URL;
  delete process.env.MONGODB_URI;
  process.env.FRONTEND_ORIGIN = 'https://jobs.example.test';
  process.env.SESSION_SIGNING_KEY = randomBytes(32).toString('base64url');
  const db = await createPostgresDataSource(process.env.TEST_DATABASE_URL).initialize();
  await db.runMigrations();
  const app = await createApp({ storage: new FakeFilesStorage(), cleanup: { enabled: false } });
  await app.listen(0, '127.0.0.1');
  const base = await app.getUrl() + '/api';
  const accounts = {}, cookies = {}, clientIds = [], partyIds = [];
  const password = randomBytes(24).toString('base64url');
  const passwordHash = await hash(password, { memoryCost: 19456, timeCost: 2, parallelism: 1 });
  for (const key of [...roles, 'management2', 'supervisor2', 'technician2']) {
    accounts[key] = await db.manager.save(Account, { username: randomUUID(), displayName: 'D3 Demo ' + key, role: key.replace('2', ''), passwordHash });
    cookies[key] = '__Host-omega_session=' + (await app.get(AuthService).login(accounts[key].username, password, null)).token;
  }
  async function login(key) { cookies[key] = '__Host-omega_session=' + (await app.get(AuthService).login(accounts[key].username, password, null)).token; }
  async function client(legalName = 'D3 Cliente %_\\ Demo') {
    const party = await db.manager.save(Party, { rut: `${randomInt(10000000, 100000000)}-K`, legalName, businessLine: 'Prueba' });
    const row = await db.manager.save(Client, { partyId: party.id, addressLine: 'Demo', addressCommune: 'Chillán', addressRegion: 'Ñuble', contactName: 'Demo', contactEmail: 'demo@example.test' });
    clientIds.push(row.id); partyIds.push(party.id);
    return { ...row, rut: party.rut, legalName };
  }
  const customer = await client();
  const body = (extra = {}) => ({ jobCode: randomUUID().toUpperCase(), name: 'D3 Obra Demo %_\\', description: 'Descripción demo', location: 'Lugar demo',
    clientId: customer.id, startDate: '2026-12-01', endDate: '2026-12-31', supervisorId: accounts.supervisor.id, technicianIds: [accounts.technician.id], ...extra });
  async function request(method, path, value, options = {}) {
    const response = await fetch(base + path, { method,
      headers: { origin: process.env.FRONTEND_ORIGIN, 'x-omega-request': '1', 'content-type': 'application/json',
        'idempotency-key': options.key ?? randomUUID(), cookie: options.cookie ?? cookies[options.role ?? 'management'], ...options.headers },
      ...(value !== undefined && { body: options.raw ? value : JSON.stringify(value) }) });
    assert.equal(response.headers.get('cache-control'), 'no-store', path);
    return response;
  }
  async function success(response, status = 200) {
    assert.equal(response.status, status, await response.clone().text()); return response.json();
  }
  async function error(response, status, code, field, detail = 'OUT_OF_RANGE') {
    assert.equal(response.status, status, await response.clone().text());
    const result = await response.json(); assert.equal(result.code, code); assert.equal(Object.hasOwn(result, 'message'), false);
    if (field) assert.ok(result.details.some(d => d.field === field && d.code === detail), JSON.stringify(result));
    else assert.deepEqual(result, { code });
    return result;
  }
  async function create(extra, options) { return success(await request('POST', '/jobs', body(extra), options), 201); }
  async function cleanup() {
    await app.close();
    await db.transaction(async manager => {
      const accountIds = Object.values(accounts).map(a => a.id);
      const jobs = await manager.query('SELECT id FROM public.jobs WHERE client_id=ANY($1::int[])', [clientIds]);
      await manager.query("DELETE FROM public.audit_outbox WHERE payload #>> '{actor,userId}'=ANY($1::text[])", [accountIds.map(String)]);
      await manager.query('ALTER TABLE public.files DISABLE TRIGGER USER');
      await manager.query('DELETE FROM public.file_upload_receipts WHERE actor_id=ANY($1::int[])', [accountIds]);
      await manager.query('DELETE FROM public.files WHERE uploaded_by=ANY($1::int[])', [accountIds]);
      await manager.query('ALTER TABLE public.files ENABLE TRIGGER USER');
      await removeJobs(manager, jobs.map(j => j.id));
      await manager.query('DELETE FROM public.clients WHERE id=ANY($1::int[])', [clientIds]);
      await manager.query('DELETE FROM public.parties WHERE id=ANY($1::int[])', [partyIds]);
      for (const [table, column] of [['auth_events', 'account_id'], ['account_deactivation_events', 'actor_id'], ['account_deactivation_events', 'target_id'], ['auth_sessions', 'account_id'], ['accounts', 'id']]) {
        await manager.query(`DELETE FROM public.${table} WHERE ${column}=ANY($1::int[])`, [accountIds]);
      }
    });
    await db.destroy();
  }
  return { app, db, login, accounts, cookies, customer, body, client, clientIds, request, success, error, create, cleanup };
}
