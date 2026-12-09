import assert from 'node:assert/strict';
import { randomBytes, randomInt, randomUUID } from 'node:crypto';
import { request as httpRequest } from 'node:http';
import { after, before, test } from 'node:test';
import { setTimeout } from 'node:timers/promises';
import { hash } from 'argon2';
import { decodeJwt, SignJWT } from 'jose';
import { createApp } from '../../dist/app.js';
import { Account } from '../../dist/auth/account.entity.js';
import { AuthService } from '../../dist/auth/auth.service.js';
import { AuthSession } from '../../dist/auth/session.entity.js';
import { createPostgresDataSource } from '../../dist/database/data-source.js';
import { Party } from '../../dist/parties/party.entity.js';
import { Supplier } from '../../dist/suppliers/supplier.entity.js';

const roles = ['finance', 'management', 'warehouse', 'supervisor', 'technician', 'reader'];
const readers = ['finance', 'management', 'warehouse'];
const origin = 'https://omega.example.test';
const password = randomBytes(24).toString('base64url');
const namespace = `suppliers-http-${randomUUID()}`;
const accounts = {}, cookies = {}, accountIds = [], partyIds = [];
const bank = { bank: 'Banco Demo', accountType: 'corriente', accountNumber: 'DEMO-0000-0001' };
let app, db, base, clientsBase, passwordHash;

function rut(number = randomInt(10000000, 100000000)) {
  let sum = 0, weight = 2;
  for (const digit of [...String(number)].reverse()) {
    sum += Number(digit) * weight;
    weight = weight === 7 ? 2 : weight + 1;
  }
  const dv = 11 - sum % 11;
  return `${number}-${dv === 11 ? '0' : dv === 10 ? 'K' : dv}`;
}
const code = () => 'T' + randomUUID().replaceAll('-', '').slice(0, 15).toUpperCase();
const fixture = (overrides = {}) => ({
  supplierCode: code(), rut: rut(), legalName: `${namespace} Proveedor Demo`, businessLine: 'Insumos ficticios',
  contact: { name: ' Contacto Compras Demo ', email: 'compras@demo.example', phone: '+56 9 0000 0001' },
  paymentDays: 30, ...overrides,
});
const withoutBank = ({ bankAccount, ...rest }) => (void bankAccount, rest);
async function actor(role) {
  const account = await db.getRepository(Account).save({ username: randomUUID(), displayName: 'QA', passwordHash, role });
  accountIds.push(account.id);
  return account;
}
async function login(account) {
  const { token } = await app.get(AuthService).login(account.username, password, null);
  return '__Host-omega_session=' + token;
}
async function request(method, path = '', body, options = {}) {
  const cookie = Object.hasOwn(options, 'cookie') ? options.cookie : cookies.finance;
  const response = await fetch((options.base ?? base) + path, {
    method, headers: { origin, 'x-omega-request': '1', 'content-type': 'application/json',
      ...(cookie && { cookie }), ...options.headers },
    ...(body !== undefined && { body: options.raw ? body : JSON.stringify(body) }),
  });
  assert.equal(response.headers.get('cache-control'), 'no-store');
  return response;
}
const as = role => ({ cookie: cookies[role] });
async function error(response, status, code, detail) {
  assert.equal(response.status, status);
  const value = await response.json();
  assert.equal(value.code, code, JSON.stringify(value));
  assert.equal(Object.hasOwn(value, 'message'), false);
  assert.deepEqual(Object.keys(value).sort(), detail ? ['code', 'details'] : ['code']);
  if (detail) assert.ok(value.details.some(item => item.field === detail.field && item.code === detail.code), JSON.stringify(value));
  return value;
}
const invalid = (response, field, code) => error(response, 400, 'VALIDATION_FAILED', { field, code });
async function details(response) {
  assert.equal(response.status, 400);
  const value = await response.json();
  assert.deepEqual(Object.keys(value).sort(), ['code', 'details']);
  assert.equal(value.code, 'VALIDATION_FAILED');
  return value.details;
}
async function create(input = fixture(), options) {
  const response = await request('POST', '', input, options);
  assert.equal(response.status, 201, await response.clone().text());
  const value = await response.json();
  partyIds.push(value.partyId);
  assert.equal(response.headers.get('location'), `/api/suppliers/${value.id}`);
  return value;
}
async function ok(response, status = 200) {
  assert.equal(response.status, status, await response.clone().text());
  return response.json();
}
const detail = async (id, role = 'finance') => ok(await request('GET', '/' + id, undefined, as(role)));
const list = async (query, role = 'finance') => ok(await request('GET', '?' + query, undefined, as(role)));
const stored = async id => (await db.query(`SELECT bank_name, bank_account_type, bank_account_number_ciphertext AS ciphertext
  FROM public.suppliers WHERE id=$1`, [id]))[0];
const sessionId = cookie => decodeJwt(cookie.split('=')[1]).jti;

before(async () => {
  const url = process.env.TEST_DATABASE_URL;
  assert.ok(url, 'Use a disposable local TEST_DATABASE_URL.');
  assert.ok(['127.0.0.1', 'localhost', '[::1]'].includes(new URL(url).hostname), 'Only local databases are permitted.');
  process.env.DATABASE_URL = url;
  // Keep outbox assertions deterministic in this PostgreSQL-only suite.
  delete process.env.MONGODB_URI;
  process.env.FRONTEND_ORIGIN = origin;
  process.env.SESSION_SIGNING_KEY = randomBytes(32).toString('base64url');
  process.env.SUPPLIER_BANK_DATA_KEY = randomBytes(32).toString('base64url');
  db = await createPostgresDataSource(url).initialize();
  await db.runMigrations();
  app = await createApp();
  await app.listen(0, '127.0.0.1');
  base = await app.getUrl() + '/api/suppliers';
  clientsBase = await app.getUrl() + '/api/clients';
  passwordHash = await hash(password, { memoryCost: 19456, timeCost: 2, parallelism: 1 });
  for (const role of roles) {
    accounts[role] = await actor(role);
    cookies[role] = await login(accounts[role]);
  }
});

after(async () => {
  await app?.close();
  if (!db?.isInitialized) return;
  try {
    const ownParties = await db.query('SELECT id FROM public.parties WHERE legal_name LIKE $1', [namespace + '%']);
    const ids = [...partyIds, ...ownParties.map(row => row.id)];
    await db.query('DELETE FROM public.suppliers WHERE party_id = ANY($1::int[])', [ids]);
    await db.query('DELETE FROM public.clients WHERE party_id = ANY($1::int[])', [ids]);
    await db.query('DELETE FROM public.parties WHERE id = ANY($1::int[])', [ids]);
    for (const [table, column] of [['auth_events', 'account_id'], ['auth_sessions', 'account_id'], ['accounts', 'id']]) {
      await db.query(`DELETE FROM public.${table} WHERE ${column} = ANY($1::int[])`, [accountIds]);
    }
  } finally { await db.destroy(); }
});

test('create/detail normalize the ficha, encrypt the account number and expose bank data to finance only', async () => {
  const plainRut = rut();
  const input = fixture({
    supplierCode: ` prv-demo-${randomInt(1000000)} `, rut: plainRut.replace(/(\d)(?=(\d{3})+-)/g, '$1.').toLowerCase(),
    paymentTerms: ' 30 días fecha factura ',
    bankAccount: { bank: ' Banco Demo ', accountType: 'corriente', accountNumber: ' demo-0000 0001 ' },
  });
  const value = await create(input);
  assert.deepEqual(value, {
    id: value.id, partyId: value.partyId, supplierCode: input.supplierCode.trim().toUpperCase(), rut: plainRut,
    legalName: input.legalName, businessLine: input.businessLine,
    contact: { name: 'Contacto Compras Demo', email: 'compras@demo.example', phone: '+56900000001' },
    paymentDays: 30, paymentTerms: '30 días fecha factura',
    bankAccount: { bank: 'Banco Demo', accountType: 'corriente', accountNumber: 'DEMO-00000001' },
    isActive: true, version: 1, createdAt: value.createdAt, updatedAt: value.updatedAt,
  });
  assert.equal(new Date(value.createdAt).toISOString(), value.createdAt);
  assert.ok(value.updatedAt >= value.createdAt);
  assert.deepEqual(await detail(value.id), value);
  for (const role of ['management', 'warehouse']) {
    const limited = await detail(value.id, role);
    assert.equal(Object.hasOwn(limited, 'bankAccount'), false);
    assert.deepEqual(limited, withoutBank(value));
  }
  for (const role of readers) {
    const page = await list('q=' + encodeURIComponent(value.supplierCode), role);
    assert.equal(page.total, 1);
    assert.equal(Object.hasOwn(page.items[0], 'bankAccount'), false);
    assert.deepEqual(page.items[0], withoutBank(value));
  }
  const row = await stored(value.id);
  assert.equal(row.bank_name, 'Banco Demo');
  assert.equal(row.bank_account_type, 'corriente');
  assert.match(row.ciphertext, /^v1:[A-Za-z0-9_-]{43,78}$/);
  const [all] = await db.query('SELECT * FROM public.suppliers WHERE id=$1', [value.id]);
  assert.equal(JSON.stringify(all).includes('DEMO-00000001'), false, 'The account number is never stored in plain text');
  assert.notEqual((await create(fixture({ bankAccount: bank }))).bankAccount, null);
  assert.notEqual(row.ciphertext, (await stored((await create(fixture({ bankAccount: value.bankAccount }))).id)).ciphertext,
    'Each encryption uses a fresh IV');

  for (const extra of [{}, { bankAccount: null }]) {
    const plain = await create(fixture(extra));
    assert.equal(plain.bankAccount, null);
    assert.deepEqual(await detail(plain.id), plain);
    assert.deepEqual(await detail(plain.id, 'warehouse'), withoutBank(plain));
    assert.deepEqual(await stored(plain.id), { bank_name: null, bank_account_type: null, ciphertext: null });
  }
});

test('ciphertext is bound to its supplier and a missing or wrong key fails closed only where bank data is used', async () => {
  const a = await create(fixture({ bankAccount: bank }));
  const b = await create(fixture({ bankAccount: { ...bank, accountNumber: '1234-5678' } }));
  const plain = await create(fixture());
  await db.query('UPDATE public.suppliers SET bank_account_number_ciphertext=$1 WHERE id=$2', [(await stored(a.id)).ciphertext, b.id]);
  await error(await request('GET', '/' + b.id), 500, 'INTERNAL_ERROR');
  assert.deepEqual(await detail(b.id, 'management'), withoutBank(b));

  const key = process.env.SUPPLIER_BANK_DATA_KEY;
  try {
    process.env.SUPPLIER_BANK_DATA_KEY = randomBytes(32).toString('base64url');
    await error(await request('GET', '/' + a.id), 500, 'INTERNAL_ERROR');
    for (const value of [undefined, '', 'short', key + '=', key.slice(1) + '+']) {
      if (value === undefined) delete process.env.SUPPLIER_BANK_DATA_KEY;
      else process.env.SUPPLIER_BANK_DATA_KEY = value;
      const input = fixture({ bankAccount: bank });
      await error(await request('POST', '', input), 500, 'INTERNAL_ERROR');
      assert.equal(await db.getRepository(Party).countBy({ rutKey: input.rut }), 0);
      await error(await request('GET', '/' + a.id), 500, 'INTERNAL_ERROR');
      await error(await request('PATCH', '/' + plain.id, { version: 1, bankAccount: bank }), 500, 'INTERNAL_ERROR');
      await error(await request('PATCH', '/' + a.id, { version: 1, paymentDays: 45 }), 500, 'INTERNAL_ERROR');
      assert.deepEqual(await detail(plain.id), plain);
      assert.deepEqual(await detail(a.id, 'management'), withoutBank(a));
      assert.equal((await create(fixture())).bankAccount, null);
    }
    const contact = await ok(await request('PATCH', '/' + a.id, { version: 1, contact: { name: 'Gerencia Demo' } }, as('management')));
    assert.equal(contact.version, 2);
  } finally { process.env.SUPPLIER_BANK_DATA_KEY = key; }
  assert.deepEqual((await detail(a.id)).bankAccount, a.bankAccount);
  assert.equal((await detail(plain.id)).version, 1);
});

test('list orders by legal name then id, paginates with an exact total and filters by q and isActive', async () => {
  const name = namespace + ' Lista';
  const b = await create(fixture({ legalName: name + ' B' }));
  const a1 = await create(fixture({ legalName: name + ' A', bankAccount: bank }));
  const a2 = await create(fixture({ legalName: name + ' A' }));
  const [expected] = await db.query('SELECT count(*)::int AS total FROM public.suppliers');
  const first = await list('');
  assert.equal(first.limit, 20);
  assert.equal(first.offset, 0);
  assert.equal(first.total, expected.total);
  assert.ok(first.items.every(item => !Object.hasOwn(item, 'bankAccount')));
  const ordered = await db.query(`SELECT s.id FROM public.suppliers s JOIN public.parties p ON p.id=s.party_id
    ORDER BY p.legal_name ASC, s.id ASC`);
  const start = ordered.findIndex(row => row.id === a1.id);
  assert.deepEqual(ordered.slice(start, start + 3).map(row => row.id), [a1.id, a2.id, b.id]);
  const page = await list(`limit=2&offset=${start}`);
  assert.deepEqual(page.items.map(row => row.id), [a1.id, a2.id]);
  assert.deepEqual([page.total, page.limit, page.offset], [expected.total, 2, start]);
  assert.deepEqual(await list('limit=100&offset=2147483647'), { items: [], total: expected.total, limit: 100, offset: 2147483647 });

  const ids = async query => (await list(query)).items.map(item => item.id);
  assert.deepEqual(await ids('q=' + encodeURIComponent(` ${name.toUpperCase()} `)), [a1.id, a2.id, b.id]);
  assert.deepEqual(await ids('q=' + a2.supplierCode.toLowerCase()), [a2.id]);
  assert.deepEqual(await ids('q=' + b.rut), [b.id]);
  assert.ok((await ids('q=' + b.rut.slice(1, 6))).includes(b.id));
  assert.deepEqual(await ids('q=' + encodeURIComponent(name + '%')), []);
  assert.deepEqual(await ids('q=' + encodeURIComponent(name.replace('Lista', 'Li_ta'))), []);

  await ok(await request('PATCH', '/' + b.id, { version: 1, isActive: false }));
  const q = 'q=' + encodeURIComponent(name);
  assert.deepEqual(await ids(q + '&isActive=false'), [b.id]);
  assert.deepEqual(await ids(q + '&isActive=true'), [a1.id, a2.id]);
  assert.deepEqual(await ids(q), [a1.id, a2.id, b.id]);
  assert.equal((await list(q + '&isActive=false')).items[0].isActive, false);

  for (const [query, field, code] of [
    ['isActive=yes', 'query.isActive', 'INVALID_FORMAT'], ['isActive=TRUE', 'query.isActive', 'INVALID_FORMAT'],
    ['isActive=', 'query.isActive', 'INVALID_FORMAT'], ['isActive=true&isActive=false', 'query.isActive', 'INVALID_TYPE'],
    ['q=%20', 'query.q', 'REQUIRED'], ['q=' + 'x'.repeat(101), 'query.q', 'OUT_OF_RANGE'], ['q=%00', 'query.q', 'INVALID_FORMAT'],
    ['limit=0', 'query.limit', 'OUT_OF_RANGE'], ['limit=101', 'query.limit', 'OUT_OF_RANGE'],
    ['offset=2147483648', 'query.offset', 'OUT_OF_RANGE'], ['offset=-1', 'query.offset', 'INVALID_FORMAT'],
    ['limit=1&limit=2', 'query.limit', 'INVALID_TYPE'], ['limit[x]=2', 'query', 'UNEXPECTED_PARAMETER'],
    ['other=1', 'query', 'UNEXPECTED_PARAMETER'],
  ]) await invalid(await request('GET', '?' + query), field, code);
});

function dottedRut(value) {
  return value.replace(/(\d)(?=(\d{3})+-)/g, '$1.');
}

test('list normalizes complete dotted RUT queries only for rut_key and preserves filtered totals', async () => {
  const numeric = await create();
  let withK = randomInt(10000000, 100000000);
  while (!rut(withK).endsWith('-K')) withK++;
  const lowerK = await create(fixture({ rut: rut(withK).toLowerCase() }));
  const dottedNumeric = dottedRut(numeric.rut);
  const dottedK = dottedRut(lowerK.rut);
  const dottedName = await create(fixture({ legalName: namespace + ' ' + dottedNumeric }));
  const undottedName = await create(fixture({ legalName: namespace + ' ' + numeric.rut }));
  assert.equal((await db.getRepository(Party).findOneByOrFail({ id: numeric.partyId })).rutKey, numeric.rut);
  assert.equal((await db.getRepository(Party).findOneByOrFail({ id: lowerK.partyId })).rutKey, lowerK.rut);
  for (const [q, expected] of [
    [' ' + dottedNumeric + ' ', [numeric.id, dottedName.id]],
    [dottedK.toLowerCase(), [lowerK.id]], [lowerK.rut.toLowerCase(), [lowerK.id]],
    [numeric.rut, [numeric.id, undottedName.id]],
    [dottedNumeric.split('-')[0].split('.').slice(0, 2).join('.'), [dottedName.id]],
    [dottedNumeric.split('-')[0], [dottedName.id]],
  ]) {
    const path = '?q=' + encodeURIComponent(q);
    const response = await request('GET', path);
    assert.equal(response.status, 200);
    const result = await response.json();
    assert.equal(result.total, expected.length);
    assert.deepEqual(result.items.map(item => item.id).sort((a, b) => a - b), expected.toSorted((a, b) => a - b));
    const empty = await (await request('GET', path + '&offset=100')).json();
    assert.deepEqual(empty, { items: [], total: expected.length, limit: 20, offset: 100 });
  }
});

test('list keeps dotted legal names and SQL wildcard characters literal', async () => {
  const frio = await create(fixture({ legalName: namespace + ' Frío S.A.' }));
  const thousand = await create(fixture({ legalName: namespace + ' 1.000' }));
  const literal = await create(fixture({ legalName: namespace + ' Literal %_\\' }));
  for (const suffix of ['Frío SA', '1000', 'Literal XXX']) await create(fixture({ legalName: namespace + ' ' + suffix }));
  for (const [q, id] of [
    ['Frío S.A.', frio.id], ['1.000', thousand.id],
    ['%', literal.id], ['_', literal.id], ['\\', literal.id], ['%_\\', literal.id],
  ]) {
    const response = await request('GET', '?q=' + encodeURIComponent(q));
    assert.equal(response.status, 200);
    const result = await response.json();
    assert.equal(result.total, 1);
    assert.deepEqual(result.items.map(item => item.id), [id]);
  }
});

test('path IDs and detail queries are validated after authorization', async () => {
  const value = await create();
  await invalid(await request('GET', `/${value.id}?extra=1`), 'query', 'UNEXPECTED_PARAMETER');
  for (const id of ['0', '-1', '01', '1.0', '1e0', '2147483647', '2147483648', 'bad', '%201']) {
    for (const [method, body] of [['GET', undefined], ['PATCH', { version: 1, contact: {} }]]) {
      await error(await request(method, '/' + id, body), 404, 'NOT_FOUND');
      await error(await request(method, '/' + id, body, as('reader')), 403, 'FORBIDDEN');
    }
  }
  await error(await request('DELETE', '/' + value.id, { version: 1 }), 404, 'NOT_FOUND');
  assert.deepEqual(await detail(value.id), value);
});

test('strict create validation covers required fields, types, bounds and formats at every level', async () => {
  for (const [change, field, code] of [
    [{ supplierCode: undefined }, 'supplierCode', 'REQUIRED'], [{ supplierCode: ' ' }, 'supplierCode', 'REQUIRED'],
    [{ supplierCode: 7 }, 'supplierCode', 'INVALID_TYPE'], [{ supplierCode: 'P'.repeat(41) }, 'supplierCode', 'OUT_OF_RANGE'],
    [{ supplierCode: 'PRV 01' }, 'supplierCode', 'INVALID_FORMAT'], [{ supplierCode: '-PRV' }, 'supplierCode', 'INVALID_FORMAT'],
    [{ supplierCode: 'PRV.01' }, 'supplierCode', 'INVALID_FORMAT'], [{ supplierCode: 'PRV\u0000' }, 'supplierCode', 'INVALID_FORMAT'],
    [{ rut: undefined }, 'rut', 'REQUIRED'], [{ rut: '77777777-8' }, 'rut', 'INVALID_FORMAT'],
    [{ legalName: ' ' }, 'legalName', 'REQUIRED'], [{ businessLine: 8 }, 'businessLine', 'INVALID_TYPE'],
    [{ legalName: 'x'.repeat(201) }, 'legalName', 'OUT_OF_RANGE'],
    [{ contact: undefined }, 'contact', 'REQUIRED'], [{ contact: { name: 'Demo' } }, 'contact', 'REQUIRED'],
    [{ contact: { name: 'Demo', email: null, phone: null } }, 'contact', 'REQUIRED'],
    [{ contact: { name: 'Demo', email: 'bad' } }, 'contact.email', 'INVALID_FORMAT'],
    [{ contact: { name: 'Demo', phone: '56900000001' } }, 'contact.phone', 'INVALID_FORMAT'],
    [{ contact: { name: 'Demo', email: 'demo@example.test', extra: 1 } }, 'contact', 'UNEXPECTED_PARAMETER'],
    [{ paymentDays: undefined }, 'paymentDays', 'REQUIRED'], [{ paymentDays: null }, 'paymentDays', 'INVALID_TYPE'],
    [{ paymentDays: '30' }, 'paymentDays', 'INVALID_TYPE'], [{ paymentDays: -1 }, 'paymentDays', 'OUT_OF_RANGE'],
    [{ paymentDays: 366 }, 'paymentDays', 'OUT_OF_RANGE'], [{ paymentDays: 1.5 }, 'paymentDays', 'OUT_OF_RANGE'],
    [{ paymentTerms: '' }, 'paymentTerms', 'REQUIRED'], [{ paymentTerms: 'x'.repeat(501) }, 'paymentTerms', 'OUT_OF_RANGE'],
    [{ bankAccount: 'x' }, 'bankAccount', 'INVALID_TYPE'], [{ bankAccount: {} }, 'bankAccount.bank', 'REQUIRED'],
    [{ bankAccount: { ...bank, extra: 1 } }, 'bankAccount', 'UNEXPECTED_PARAMETER'],
    [{ bankAccount: { ...bank, bank: ' ' } }, 'bankAccount.bank', 'REQUIRED'],
    [{ bankAccount: { ...bank, bank: 'x'.repeat(101) } }, 'bankAccount.bank', 'OUT_OF_RANGE'],
    [{ bankAccount: { ...bank, accountType: undefined } }, 'bankAccount.accountType', 'REQUIRED'],
    [{ bankAccount: { ...bank, accountType: 'cuenta corriente' } }, 'bankAccount.accountType', 'INVALID_FORMAT'],
    [{ bankAccount: { ...bank, accountNumber: ' ' } }, 'bankAccount.accountNumber', 'REQUIRED'],
    [{ bankAccount: { ...bank, accountNumber: 12345 } }, 'bankAccount.accountNumber', 'INVALID_TYPE'],
    [{ bankAccount: { ...bank, accountNumber: '1'.repeat(31) } }, 'bankAccount.accountNumber', 'OUT_OF_RANGE'],
    [{ bankAccount: { ...bank, accountNumber: '123' } }, 'bankAccount.accountNumber', 'INVALID_FORMAT'],
    [{ bankAccount: { ...bank, accountNumber: '-1234' } }, 'bankAccount.accountNumber', 'INVALID_FORMAT'],
    [{ bankAccount: { ...bank, accountNumber: '12.345' } }, 'bankAccount.accountNumber', 'INVALID_FORMAT'],
    [{ isActive: false }, 'body', 'UNEXPECTED_PARAMETER'], [{ version: 1 }, 'body', 'UNEXPECTED_PARAMETER'],
    [{ partyId: 1 }, 'body', 'UNEXPECTED_PARAMETER'], [{ address: null }, 'body', 'UNEXPECTED_PARAMETER'],
  ]) await invalid(await request('POST', '', fixture(change)), field, code);
  for (const body of [null, [], 1, 'text']) await invalid(await request('POST', '', body), 'body', 'INVALID_TYPE');
  assert.deepEqual(await db.query('SELECT id FROM public.parties WHERE legal_name LIKE $1 ORDER BY id', [namespace + '%']),
    await db.query(`SELECT p.id FROM public.parties p JOIN public.suppliers s ON s.party_id=p.id
      WHERE p.legal_name LIKE $1 ORDER BY p.id`, [namespace + '%']),
    'Rejected creates leave no orphan parties');
});

test('PATCH strictly validates version, writable fields and nested shapes', async () => {
  const value = await create(fixture({ bankAccount: bank }));
  for (const [version, code] of [[undefined, 'REQUIRED'], [null, 'INVALID_TYPE'], ['1', 'INVALID_TYPE'],
    [0, 'OUT_OF_RANGE'], [-1, 'OUT_OF_RANGE'], [1.5, 'OUT_OF_RANGE'], [2147483648, 'OUT_OF_RANGE']]) {
    await invalid(await request('PATCH', '/' + value.id, { contact: {}, version }), 'version', code);
  }
  await invalid(await request('PATCH', '/' + value.id, { version: 1 }), 'body', 'REQUIRED');
  for (const [body, field, code] of [
    [{ supplierCode: 'PRV-99' }, 'body', 'UNEXPECTED_PARAMETER'], [{ id: value.id }, 'body', 'UNEXPECTED_PARAMETER'],
    [{ partyId: value.partyId }, 'body', 'UNEXPECTED_PARAMETER'], [{ createdAt: value.createdAt }, 'body', 'UNEXPECTED_PARAMETER'],
    [{ isActive: 'false' }, 'isActive', 'INVALID_TYPE'], [{ isActive: null }, 'isActive', 'INVALID_TYPE'],
    [{ paymentDays: null }, 'paymentDays', 'INVALID_TYPE'], [{ paymentDays: 366 }, 'paymentDays', 'OUT_OF_RANGE'],
    [{ bankAccount: { bank: 'Otro Banco' } }, 'bankAccount.accountType', 'REQUIRED'],
    [{ bankAccount: { ...bank, accountNumber: 'x' } }, 'bankAccount.accountNumber', 'INVALID_FORMAT'],
    [{ contact: null }, 'contact', 'INVALID_TYPE'], [{ contact: { unexpected: 'x' } }, 'contact', 'UNEXPECTED_PARAMETER'],
    [{ contact: { name: null } }, 'contact.name', 'INVALID_TYPE'],
    [{ contact: { email: null, phone: null } }, 'contact', 'REQUIRED'],
    [{ legalName: '' }, 'legalName', 'REQUIRED'], [{ rut: '77777777-8' }, 'rut', 'INVALID_FORMAT'],
  ]) await invalid(await request('PATCH', '/' + value.id, { version: 1, ...body }), field, code);
  assert.deepEqual(await detail(value.id), value);
});

test('equivalent RUTs and codes are duplicates, including concurrent creates, and rejected creates save nothing', async () => {
  const input = fixture();
  const value = await create(input);
  for (const variant of [input.rut.replace(/(\d)(?=(\d{3})+-)/g, '$1.'), ' ' + input.rut + ' ', input.rut.toLowerCase()]) {
    assert.deepEqual(await details(await request('POST', '', fixture({ rut: variant }))), [{ field: 'rut', code: 'DUPLICATE' }]);
  }
  const sameCode = fixture({ supplierCode: ' ' + input.supplierCode.toLowerCase() + ' ' });
  assert.deepEqual(await details(await request('POST', '', sameCode)), [{ field: 'supplierCode', code: 'DUPLICATE' }]);
  assert.equal(await db.getRepository(Party).countBy({ rutKey: sameCode.rut }), 0);
  assert.deepEqual(await details(await request('POST', '', input)),
    [{ field: 'rut', code: 'DUPLICATE' }, { field: 'supplierCode', code: 'DUPLICATE' }]);

  const other = await create();
  await invalid(await request('PATCH', '/' + value.id, { version: 1, rut: other.rut }), 'rut', 'DUPLICATE');
  assert.deepEqual(await detail(value.id), value);

  const race = fixture();
  const pair = await Promise.all([request('POST', '', race), request('POST', '', race)]);
  assert.deepEqual(pair.map(response => response.status).sort(), [201, 400]);
  const created = await pair.find(response => response.status === 201).json();
  partyIds.push(created.partyId);
  await invalid(pair.find(response => response.status === 400), 'rut', 'DUPLICATE');
  assert.equal(await db.getRepository(Party).countBy({ rutKey: race.rut }), 1);
  assert.equal(await db.getRepository(Supplier).countBy({ partyId: created.partyId }), 1);
  const events = await db.query(`SELECT payload FROM public.audit_outbox WHERE payload ->> 'module' = 'suppliers'
    AND payload ->> 'recordId' = $1`, [String(created.id)]);
  assert.deepEqual(events.map(row => row.payload.action), ['supplier.create'], 'The losing create emits no event');

  const shared = code();
  const codes = [fixture({ supplierCode: shared }), fixture({ supplierCode: shared })];
  const results = await Promise.all(codes.map(body => request('POST', '', body)));
  assert.deepEqual(results.map(response => response.status).sort(), [201, 400]);
  const winner = await results.find(response => response.status === 201).json();
  partyIds.push(winner.partyId);
  await invalid(results.find(response => response.status === 400), 'supplierCode', 'DUPLICATE');
  const loser = codes.find(body => body.rut !== winner.rut);
  assert.equal(await db.getRepository(Party).countBy({ rutKey: loser.rut }), 0);
});

test('CP-17 one party can be client and supplier; identity edits advance the other ficha version', async () => {
  const shared = rut();
  const client = await ok(await request('POST', '', {
    rut: shared, legalName: namespace + ' Servicios Térmicos Demo SpA', businessLine: 'Climatización (ficticio)',
    address: { line: 'Camino Demo 5', commune: 'Chillán', region: 'Ñuble' }, contact: { name: 'Contacto Demo', phone: '+56 9 0000 0005' },
  }, { base: clientsBase }), 201);
  partyIds.push(client.partyId);
  const party = await db.getRepository(Party).findOneByOrFail({ id: client.partyId });
  const supplier = await create(fixture({ rut: shared, legalName: namespace + ' Ignored', businessLine: 'Ignored' }));
  assert.equal(supplier.partyId, client.partyId);
  assert.equal(supplier.legalName, client.legalName);
  assert.equal(supplier.businessLine, client.businessLine);
  assert.deepEqual(await db.getRepository(Party).findOneByOrFail({ id: party.id }), party);
  const clientVersion = async () => (await ok(await request('GET', '/' + client.id, undefined, { base: clientsBase }))).version;

  let next = await ok(await request('PATCH', '/' + supplier.id, { version: 1, contact: { name: 'Compras Demo' }, paymentDays: 60 }));
  assert.equal(next.version, 2);
  assert.equal(await clientVersion(), 1, 'Supplier-only fields do not touch the client');
  next = await ok(await request('PATCH', '/' + supplier.id, { version: 2, legalName: namespace + ' Térmicos Nuevo' }));
  assert.equal(next.version, 3);
  const linked = await ok(await request('GET', '/' + client.id, undefined, { base: clientsBase }));
  assert.equal(linked.version, 2);
  assert.equal(linked.legalName, namespace + ' Térmicos Nuevo');
  assert.ok(linked.updatedAt > client.updatedAt);
  await error(await request('PATCH', '/' + client.id, { version: 1, contact: { name: 'Stale' } }, { base: clientsBase }),
    409, 'VERSION_CONFLICT');

  const edited = await ok(await request('PATCH', '/' + client.id, { version: 2, businessLine: 'Climatización y frío (ficticio)' },
    { base: clientsBase }));
  assert.equal(edited.version, 3);
  const after = await detail(supplier.id);
  assert.equal(after.version, 4);
  assert.equal(after.businessLine, 'Climatización y frío (ficticio)');
  await error(await request('PATCH', '/' + supplier.id, { version: 3, paymentDays: 15 }), 409, 'VERSION_CONFLICT');
  await ok(await request('PATCH', '/' + client.id, { version: 3, contact: { name: 'Solo contacto' } }, { base: clientsBase }));
  assert.equal((await detail(supplier.id)).version, 4, 'Client-only fields do not touch the supplier');

  assert.equal((await request('DELETE', '/' + client.id, { version: 4 }, { base: clientsBase })).status, 204);
  await ok(await request('PATCH', '/' + supplier.id, { version: 4, legalName: namespace + ' Térmicos Final' }));
  const [row] = await db.query('SELECT version FROM public.clients WHERE id=$1', [client.id]);
  assert.equal(row.version, 5, 'A deleted client ficha is not advanced');
  await error(await request('POST', '', fixture({ rut: shared })), 400, 'VALIDATION_FAILED', { field: 'rut', code: 'DUPLICATE' });
});

test('PATCH merges leaves, replaces or removes the bank account, deactivates and increments once per effective edit', async () => {
  const value = await create(fixture({ bankAccount: bank }));
  const noop = await request('PATCH', '/' + value.id, {
    version: 1, rut: value.rut, legalName: ' ' + value.legalName + ' ', contact: { phone: '+56 9 0000 0001' },
    paymentTerms: null, bankAccount: { ...bank, accountNumber: ' demo-0000-0001 ' },
  });
  assert.deepEqual(await ok(noop), value);
  const ciphertext = (await stored(value.id)).ciphertext;
  const patch = async body => {
    const next = await ok(await request('PATCH', '/' + value.id, body));
    assert.deepEqual([next.id, next.partyId, next.supplierCode, next.createdAt], [value.id, value.partyId, value.supplierCode, value.createdAt]);
    assert.deepEqual(await detail(value.id), next);
    return next;
  };
  let next = await patch({ version: 1, paymentDays: 0, paymentTerms: 'Contado', contact: { email: null } });
  assert.equal(next.version, 2);
  assert.deepEqual([next.paymentDays, next.paymentTerms, next.contact], [0, 'Contado', { ...value.contact, email: null }]);
  assert.deepEqual(next.bankAccount, value.bankAccount);
  assert.equal((await stored(value.id)).ciphertext, ciphertext, 'Unrelated edits keep the stored ciphertext');
  assert.ok(next.updatedAt > value.updatedAt);

  const replacement = { bank: 'Otro Banco Demo', accountType: 'vista', accountNumber: '9876-5432' };
  next = await patch({ version: 2, bankAccount: replacement });
  assert.equal(next.version, 3);
  assert.deepEqual(next.bankAccount, replacement);
  assert.notEqual((await stored(value.id)).ciphertext, ciphertext);
  next = await patch({ version: 3, bankAccount: null });
  assert.equal(next.version, 4);
  assert.equal(next.bankAccount, null);
  assert.deepEqual(await stored(value.id), { bank_name: null, bank_account_type: null, ciphertext: null });
  assert.deepEqual(await ok(await request('PATCH', '/' + value.id, { version: 4, bankAccount: null })), next);

  next = await patch({ version: 4, isActive: false });
  assert.deepEqual([next.version, next.isActive], [5, false]);
  assert.deepEqual(await detail(value.id, 'warehouse'), withoutBank(next));
  next = await patch({ version: 5, isActive: true, paymentTerms: null });
  assert.deepEqual([next.version, next.isActive, next.paymentTerms], [6, true, null]);
  await error(await request('PATCH', '/' + value.id, { version: 5, contact: {} }), 409, 'VERSION_CONFLICT');

  const updates = await Promise.all([request('PATCH', '/' + value.id, { version: 6, contact: { name: 'A' } }),
    request('PATCH', '/' + value.id, { version: 6, contact: { name: 'B' } })]);
  assert.deepEqual(updates.map(response => response.status).sort(), [200, 409]);
  await error(updates.find(response => response.status === 409), 409, 'VERSION_CONFLICT');
  assert.equal((await detail(value.id)).version, 7);
});

test('all six roles enforce every route; management edits contact only and never sees bank data', async () => {
  for (const role of roles) {
    const value = await create(fixture({ bankAccount: bank }));
    const options = as(role);
    const canRead = readers.includes(role);
    for (const path of ['', '/' + value.id, '/2147483647']) {
      const response = await request('GET', path, undefined, options);
      if (!canRead) await error(response, 403, 'FORBIDDEN');
      else if (path === '/2147483647') await error(response, 404, 'NOT_FOUND');
      else if (path) assert.equal(Object.hasOwn(await ok(response), 'bankAccount'), role === 'finance');
      else assert.ok((await ok(response)).items.every(item => !Object.hasOwn(item, 'bankAccount')));
    }
    const post = await request('POST', '', fixture(), options);
    if (role === 'finance') partyIds.push((await ok(post, 201)).partyId);
    else await error(post, 403, 'FORBIDDEN');
    let version = 1;
    const contact = await request('PATCH', '/' + value.id, { version, contact: { name: 'Contacto ' + role } }, options);
    if (role === 'finance' || role === 'management') {
      const next = await ok(contact);
      version = next.version;
      assert.equal(Object.hasOwn(next, 'bankAccount'), role === 'finance');
    } else await error(contact, 403, 'FORBIDDEN');
    for (const body of [{ paymentDays: 10 }, { bankAccount: null }, { isActive: false }, { legalName: namespace + ' Rol' }]) {
      const response = await request('PATCH', '/' + value.id, { version, ...body }, options);
      if (role === 'finance') version = (await ok(response)).version;
      else await error(response, 403, 'FORBIDDEN');
    }
    if (role !== 'finance') {
      const unchanged = await detail(value.id);
      assert.deepEqual(unchanged.bankAccount, bank);
      assert.equal(unchanged.version, version);
      await error(await request('POST', '', {}, options), 403, 'FORBIDDEN');
    }
  }
  const value = await create(fixture({ bankAccount: bank }));
  for (const [key, data] of [['legalName', value.legalName], ['rut', value.rut], ['paymentDays', 30], ['paymentTerms', null],
    ['bankAccount', null], ['isActive', true], ['supplierCode', value.supplierCode], ['unexpected', 1]]) {
    await error(await request('PATCH', '/' + value.id, { version: 'bad', contact: 7, [key]: data }, as('management')), 403, 'FORBIDDEN');
  }
  await invalid(await request('PATCH', '/' + value.id, { version: 1, contact: { email: 'bad' } }, as('management')),
    'contact.email', 'INVALID_FORMAT');
  assert.deepEqual(await detail(value.id), value);
});

test('mutations require exact Origin, request marker and JSON, with safe parser errors', async () => {
  const value = await create();
  for (const method of ['POST', 'PATCH']) {
    const path = method === 'POST' ? '' : '/' + value.id;
    const body = method === 'POST' ? fixture() : { version: 1, contact: { name: 'Changed' } };
    for (const headers of [{ origin: '' }, { origin: origin + '/' }, { origin: 'https://elsewhere.test' },
      { 'x-omega-request': '' }, { 'x-omega-request': 'true' }]) {
      await error(await request(method, path, body, { headers }), 403, 'REQUEST_ORIGIN_REJECTED');
    }
    for (const headers of [{ 'content-type': 'text/plain' }, { 'content-type': 'application/merge-patch+json' }, { 'content-type': '' }]) {
      await error(await request(method, path, body, { headers }), 415, 'UNSUPPORTED_MEDIA_TYPE');
    }
    await error(await request(method, path, '{"private":', { raw: true }), 400, 'BAD_REQUEST');
    await error(await request(method, path, JSON.stringify('x'.repeat(102400)), { raw: true }), 413, 'PAYLOAD_TOO_LARGE');
    await error(await request(method, path, body, { headers: { 'content-encoding': 'unknown' } }), 415, 'UNSUPPORTED_MEDIA_TYPE');
    await invalid(await request(method, path + '?extra=1', body), 'query', 'UNEXPECTED_PARAMETER');
  }
  assert.deepEqual(await detail(value.id), value);
});

test('list and detail reject request bodies before parsing', async () => {
  const value = await create();
  for (const path of ['', '/' + value.id]) {
    const response = await new Promise((resolve, reject) => {
      const req = httpRequest(base + path, { method: 'GET', headers: {
        cookie: cookies.finance, 'content-type': 'application/json', 'content-length': '2',
      } }, res => {
        const chunks = [];
        res.on('data', chunk => chunks.push(chunk));
        res.on('error', reject);
        res.on('end', () => resolve({ status: res.statusCode, cache: res.headers['cache-control'],
          body: JSON.parse(Buffer.concat(chunks).toString()) }));
      });
      req.on('error', reject);
      req.end('{}');
    });
    assert.equal(response.status, 400);
    assert.equal(response.cache, 'no-store');
    assert.deepEqual(response.body, { code: 'VALIDATION_FAILED', details: [{ field: 'body', code: 'UNEXPECTED_PARAMETER' }] });
  }
});

test('missing, malformed, forged, expired, revoked and deactivated sessions fail on all routes', async () => {
  const value = await create();
  const cookiesToReject = [null, '__Host-omega_session=bad', cookies.finance + '; ' + cookies.finance];
  const claims = decodeJwt(cookies.finance.split('=')[1]);
  const key = Buffer.from(process.env.SESSION_SIGNING_KEY, 'base64url');
  for (const [payload, signingKey] of [[{ ...claims, exp: 0 }, key], [{ ...claims, sub: String(accounts.management.id) }, key],
    [claims, randomBytes(32)]]) {
    cookiesToReject.push('__Host-omega_session=' + await new SignJWT(payload).setProtectedHeader({ alg: 'HS256', typ: 'JWT' }).sign(signingKey));
  }
  for (const change of [{ revokedAt: new Date() }, { lastActivityAt: new Date(Date.now() - 31 * 60000) }]) {
    const cookie = await login(accounts.finance);
    await db.getRepository(AuthSession).update(sessionId(cookie), { startedAt: new Date(Date.now() - 2 * 3600000), ...change });
    cookiesToReject.push(cookie);
  }
  const disabled = await actor('finance');
  cookiesToReject.push(await login(disabled));
  await db.getRepository(Account).update(disabled.id, { isActive: false });
  for (const cookie of cookiesToReject) {
    for (const [method, path, body] of [['GET', '', undefined], ['GET', '/' + value.id, undefined],
      ['POST', '', fixture()], ['PATCH', '/' + value.id, { version: 1, contact: { name: 'Changed' } }]]) {
      await error(await request(method, path, body, { cookie }), 401, 'SESSION_REQUIRED');
    }
  }
  assert.deepEqual(await detail(value.id), value);
});

async function waitsFor(pid) {
  for (let i = 0; i < 100; i++) {
    const [waiting] = await db.query('SELECT pid FROM pg_stat_activity WHERE $1 = ANY(pg_blocking_pids(pid))', [pid]);
    if (waiting) return waiting.pid;
    await setTimeout(20);
  }
}

test('mutations revalidate revocation and deactivation after waiting for the party lock', async () => {
  for (const method of ['POST', 'PATCH']) {
    for (const failure of ['revoked', 'deactivated']) {
      const account = await actor('finance');
      const cookie = await login(account);
      const value = await create();
      const standalone = await db.getRepository(Party).save({ rut: rut(), legalName: namespace + ' Locked party', businessLine: 'Demo' });
      partyIds.push(standalone.id);
      const input = method === 'POST' ? fixture({ rut: standalone.rut }) : { version: 1, contact: { name: 'Blocked change' } };
      const runner = db.createQueryRunner();
      await runner.connect();
      let pending;
      try {
        await runner.startTransaction();
        await runner.manager.findOneOrFail(Party, { where: { id: method === 'POST' ? standalone.id : value.partyId }, lock: { mode: 'pessimistic_write' } });
        const [{ pid }] = await runner.query('SELECT pg_backend_pid() AS pid');
        pending = request(method, method === 'POST' ? '' : '/' + value.id, input, { cookie });
        const blocked = await waitsFor(pid);
        if (failure === 'deactivated') await db.getRepository(Account).update(account.id, { isActive: false });
        else await db.getRepository(AuthSession).update(sessionId(cookie), { revokedAt: new Date() });
        await runner.commitTransaction();
        await error(await pending, 401, 'SESSION_REQUIRED');
        assert.ok(blocked, 'the request must actually wait on the party lock');
        assert.deepEqual(await detail(value.id), value);
        assert.equal(await db.getRepository(Supplier).countBy({ partyId: standalone.id }), 0);
      } finally {
        if (runner.isTransactionActive) await runner.rollbackTransaction();
        await runner.release();
        if (pending) await pending;
      }
    }
  }
});
