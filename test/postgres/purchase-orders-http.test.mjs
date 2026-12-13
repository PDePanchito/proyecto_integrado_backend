import assert from 'node:assert/strict';
import { randomInt, randomUUID } from 'node:crypto';
import { after, before, test } from 'node:test';
import { auditEventSchema } from '../../dist/audit/audit-event.js';
import { Item } from '../../dist/items/item.entity.js';
import { Party } from '../../dist/parties/party.entity.js';
import { Supplier } from '../../dist/suppliers/supplier.entity.js';
import { harness, roles } from '../helpers/jobs-http.mjs';

const base = '/purchase-orders';
const prefix = 'OC' + randomUUID().replaceAll('-', '').slice(0, 10).toUpperCase();
const itemIds = [], supplierIds = [], partyIds = [];
let h, supplier, gas, filter, cable;

async function addSupplier(legalName, extra = {}) {
  const party = await h.db.manager.save(Party, { rut: `${randomInt(10000000, 100000000)}-K`, legalName, businessLine: 'Insumos ficticios' });
  partyIds.push(party.id);
  const row = await h.db.manager.save(Supplier, { supplierCode: prefix + randomUUID().slice(0, 6).toUpperCase(), partyId: party.id,
    contactName: 'Contacto Demo', contactPhone: '+56900000001', paymentDays: 30, ...extra });
  supplierIds.push(row.id);
  return { id: row.id, supplierCode: row.supplierCode, legalName, isActive: row.isActive ?? true };
}
async function addItem(name, unit, extra = {}) {
  const row = await h.db.manager.save(Item, { itemCode: prefix + randomUUID().slice(0, 6).toUpperCase(), name, unit,
    currentListPrice: '1000.00', ...extra });
  itemIds.push(row.id);
  return row;
}

before(async () => {
  h = await harness();
  supplier = await addSupplier('Refrigeración Sur Demo SpA');
  gas = await addItem('Gas refrigerante R-410A, cilindro 11,3 kg', 'UN');
  filter = await addItem('Filtro secador 3/8 pulgada', 'UN');
  cable = await addItem(`Cable demo ${prefix}`, 'M');
});
after(async () => {
  if (!h) return;
  try {
    await h.db.transaction(async m => {
      const accountIds = Object.values(h.accounts).map(a => a.id);
      // Orders are immutable by trigger; only this suite's disposable rows are removed.
      await m.query('ALTER TABLE public.purchase_order_lines DISABLE TRIGGER purchase_order_lines_immutable');
      await m.query('ALTER TABLE public.purchase_orders DISABLE TRIGGER purchase_orders_immutable');
      await m.query(`DELETE FROM public.purchase_order_lines WHERE purchase_order_id IN (
        SELECT id FROM public.purchase_orders WHERE created_by=ANY($1::int[]))`, [accountIds]);
      await m.query('DELETE FROM public.purchase_orders WHERE created_by=ANY($1::int[])', [accountIds]);
      await m.query('ALTER TABLE public.purchase_orders ENABLE TRIGGER purchase_orders_immutable');
      await m.query('ALTER TABLE public.purchase_order_lines ENABLE TRIGGER purchase_order_lines_immutable');
      await m.query('DELETE FROM public.items WHERE id=ANY($1::int[])', [itemIds]);
      await m.query('DELETE FROM public.suppliers WHERE id=ANY($1::int[])', [supplierIds]);
      await m.query('DELETE FROM public.parties WHERE id=ANY($1::int[])', [partyIds]);
    });
  } finally {
    await h.cleanup();
  }
});

const as = role => ({ role });
const omit = (value, ...keys) => Object.fromEntries(Object.entries(value).filter(([key]) => !keys.includes(key)));
const post = (body, role = 'finance', options = {}) => h.request('POST', base, body, { ...as(role), ...options });
const get = (path, role = 'finance') => h.request('GET', base + path, undefined, as(role));
const orderBody = extra => ({ orderNumber: `${prefix}-${randomUUID().slice(0, 8)}`, supplierId: supplier.id, orderDate: '2026-11-20',
  lines: [{ itemId: gas.id, quantity: '24', unitPrice: '85000' }], ...extra });
const create = async extra => h.success(await post(orderBody(extra)), 201);
const stored = number => h.db.query('SELECT id FROM public.purchase_orders WHERE order_number=$1', [number]);
async function invalid(response, expected) {
  assert.equal(response.status, 400, await response.clone().text());
  const body = await response.json();
  assert.equal(body.code, 'VALIDATION_FAILED');
  assert.deepEqual(body.details.map(d => `${d.field}:${d.code}`).sort(), expected.toSorted());
}

test('CP-21: finance creates the order, the API computes the total and stock and list price stay unchanged', async () => {
  const number = `${prefix}-0001`;
  const response = await post({ orderNumber: ` ${number.toLowerCase()} `, supplierId: supplier.id, orderDate: '2026-11-20',
    lines: [{ itemId: gas.id, quantity: '24', unitPrice: '85000' }, { itemId: filter.id, quantity: '6.000', unitPrice: '6500.00' }] });
  const order = await h.success(response, 201);
  assert.equal(response.headers.get('location'), `/api/purchase-orders/${order.id}`);
  const finance = h.accounts.finance;
  assert.deepEqual(order, {
    id: order.id, orderNumber: number, supplier, orderDate: '2026-11-20', notes: null,
    lines: [
      { lineNumber: 1, itemId: gas.id, itemCode: gas.itemCode, itemName: gas.name, unit: 'UN', quantity: '24.000',
        unitPrice: '85000.00', lineAmount: '2040000.00000' },
      { lineNumber: 2, itemId: filter.id, itemCode: filter.itemCode, itemName: filter.name, unit: 'UN', quantity: '6.000',
        unitPrice: '6500.00', lineAmount: '39000.00000' },
    ],
    lineCount: 2, totalAmount: '2079000.00000', createdBy: { id: finance.id, displayName: finance.displayName }, createdAt: order.createdAt,
  });
  assert.match(order.createdAt, /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/);

  // Reloading keeps supplier, lines and total; management reads amounts, warehouse never receives them.
  assert.deepEqual(await h.success(await get(`/${order.id}`)), order);
  assert.deepEqual(await h.success(await get(`/${order.id}`, 'management')), order);
  const blind = { ...omit(order, 'totalAmount'), lines: order.lines.map(line => omit(line, 'unitPrice', 'lineAmount')) };
  assert.deepEqual(await h.success(await get(`/${order.id}`, 'warehouse')), blind);
  assert.deepEqual(await h.success(await get(`?orderNumber=${number}`)), { items: [omit(order, 'lines')], total: 1, limit: 20, offset: 0 });
  assert.deepEqual(await h.success(await get(`?orderNumber=${number}`, 'warehouse')),
    { items: [omit(blind, 'lines')], total: 1, limit: 20, offset: 0 });

  const stock = await h.db.query(`SELECT (SELECT count(*)::int FROM public.inventory_balances WHERE item_id=ANY($1::int[])) AS balances,
    (SELECT count(*)::int FROM public.inventory_movement_lines WHERE item_id=ANY($1::int[])) AS lines,
    (SELECT array_agg(current_list_price::text ORDER BY id) FROM public.items WHERE id=ANY($1::int[])) AS prices`, [[gas.id, filter.id]]);
  assert.deepEqual(stock, [{ balances: 0, lines: 0, prices: ['1000.00', '1000.00'] }]);

  // A repeated confirm saves nothing.
  await invalid(await post({ orderNumber: number, supplierId: supplier.id, orderDate: '2026-11-21',
    lines: [{ itemId: filter.id, quantity: '1', unitPrice: '1' }] }), ['orderNumber:DUPLICATE']);
  assert.equal((await stored(number)).length, 1);

  const events = await h.db.query(`SELECT payload FROM public.audit_outbox
    WHERE payload->>'module'='purchase_orders' AND payload->>'recordId'=$1`, [String(order.id)]);
  assert.equal(events.length, 1);
  const [{ payload }] = events;
  assert.deepEqual(omit(payload, 'eventId', 'occurredAt'), {
    actor: { kind: 'user', userId: finance.id }, module: 'purchase_orders', entity: 'purchase_order', action: 'purchase_order.create',
    recordId: order.id, outcome: 'success', details: { supplierId: supplier.id, lineCount: 2 } });
  assert.equal(auditEventSchema.safeParse({ ...payload, occurredAt: new Date(payload.occurredAt) }).success, true);
  for (const value of [number, '85000', '2079000', '24.000']) assert.equal(JSON.stringify(payload).includes(value), false);
});

test('roles are checked before input: finance creates, management and warehouse read, others are refused', async () => {
  const order = await create();
  const matrix = {
    finance: [200, 200, 400, 200], management: [200, 200, 403, 403], warehouse: [200, 200, 403, 403],
    reader: [403, 403, 403, 403], supervisor: [403, 403, 403, 403], technician: [403, 403, 403, 403],
  };
  for (const role of roles) {
    const statuses = [
      (await get('', role)).status, (await get(`/${order.id}`, role)).status,
      (await post({}, role)).status, (await get('/item-options', role)).status,
    ];
    assert.deepEqual(statuses, matrix[role], role);
  }
  // Invalid input and unknown IDs never reveal anything before authorization.
  for (const role of ['reader', 'technician']) {
    await h.error(await get('?limit=abc', role), 403, 'FORBIDDEN');
    await h.error(await get('/0', role), 403, 'FORBIDDEN');
  }
  await h.error(await post({ lines: 'x' }, 'warehouse'), 403, 'FORBIDDEN');
  await h.error(await get('/item-options?limit=abc', 'management'), 403, 'FORBIDDEN');
  for (const [method, path, body] of [['GET', base], ['GET', `${base}/${order.id}`], ['POST', base, { lines: 'x' }],
    ['GET', `${base}/item-options`], ['GET', `${base}?limit=abc`]]) {
    await h.error(await h.request(method, path, body, { cookie: '' }), 401, 'SESSION_REQUIRED');
  }
});

test('structural errors are reported together, before references and uniqueness', async () => {
  const taken = await create();
  await invalid(await post({ orderNumber: 'OC 1', supplierId: '1', orderDate: '2026-02-30', notes: ' ', createdBy: 1,
    lines: [{ itemId: gas.id, quantity: '0', unitPrice: '-1' }, { itemId: gas.id, quantity: '1e3', unitPrice: '1.001', lineAmount: '1' }] }), [
    'orderNumber:INVALID_FORMAT', 'supplierId:INVALID_TYPE', 'orderDate:INVALID_FORMAT', 'notes:REQUIRED', 'body:UNEXPECTED_PARAMETER',
    'lines.0.quantity:OUT_OF_RANGE', 'lines.0.unitPrice:OUT_OF_RANGE', 'lines.1.quantity:INVALID_FORMAT',
    'lines.1.unitPrice:OUT_OF_RANGE', 'lines.1:UNEXPECTED_PARAMETER', 'lines.1.itemId:DUPLICATE',
  ]);
  await invalid(await post(orderBody({ orderNumber: ' ', lines: [] })), ['orderNumber:REQUIRED', 'lines:REQUIRED']);
  await invalid(await post(orderBody({ orderNumber: 'P'.repeat(41), supplierId: 0 })), ['orderNumber:OUT_OF_RANGE', 'supplierId:OUT_OF_RANGE']);
  const many = Array.from({ length: 101 }, (_, i) => ({ itemId: i + 1, quantity: '1', unitPrice: '1' }));
  await invalid(await post(orderBody({ lines: many })), ['lines:OUT_OF_RANGE']);
  await invalid(await post(orderBody({ lines: [{ itemId: gas.id, quantity: 24, unitPrice: '1,5' }] })),
    ['lines.0.quantity:INVALID_TYPE', 'lines.0.unitPrice:INVALID_FORMAT']);
  await invalid(await post(orderBody({ lines: [{ itemId: gas.id, quantity: '1000000000000000', unitPrice: '10000000000000000' }] })),
    ['lines.0.quantity:OUT_OF_RANGE', 'lines.0.unitPrice:OUT_OF_RANGE']);
  for (const body of [null, [], 'x']) await invalid(await post(body), ['body:INVALID_TYPE']);

  // Structure first: an unknown supplier with a malformed quantity is still a 400.
  await invalid(await post(orderBody({ supplierId: 2147483647, lines: [{ itemId: gas.id, quantity: 'x', unitPrice: '1' }] })),
    ['lines.0.quantity:INVALID_FORMAT']);
  await h.error(await post(orderBody({ supplierId: 2147483647 })), 404, 'NOT_FOUND');
  await h.error(await post(orderBody({ lines: [{ itemId: 2147483647, quantity: '1', unitPrice: '1' }] })), 404, 'NOT_FOUND');

  // References come before uniqueness, and a fractional UN quantity is checked against the item's unit.
  const inactive = await addSupplier('Proveedor inactivo demo', { isActive: false });
  const retired = await addItem('Artículo retirado demo', 'UN', { isActive: false });
  await invalid(await post(orderBody({ orderNumber: taken.orderNumber, supplierId: inactive.id,
    lines: [{ itemId: retired.id, quantity: '1', unitPrice: '1' }, { itemId: filter.id, quantity: '1.500', unitPrice: '1' }] })),
  ['supplierId:OUT_OF_RANGE', 'lines.0.itemId:OUT_OF_RANGE', 'lines.1.quantity:OUT_OF_RANGE']);
  const zero = await create({ notes: '  Entrega en bodega  ', lines: [{ itemId: cable.id, quantity: '2.5', unitPrice: '0' }] });
  assert.deepEqual([zero.notes, zero.lines[0].quantity, zero.lines[0].unitPrice, zero.totalAmount],
    ['Entrega en bodega', '2.500', '0.00', '0.00000']);

  const [{ count }] = await h.db.query('SELECT count(*)::int AS count FROM public.purchase_orders WHERE supplier_id=$1', [inactive.id]);
  assert.equal(count, 0);
});

test('the list orders by date and ID, filters literally and finds an exact order number for recovery', async () => {
  // The supplier name contains the looked-up number too: only the exact lookup tells them apart.
  const other = await addSupplier(`Proveedor ${prefix}-L0001 %_ Demo`);
  const first = await create({ orderNumber: `${prefix}-L00010`, supplierId: other.id, orderDate: '2026-11-01' });
  const second = await create({ orderNumber: `${prefix}-L2`, supplierId: other.id, orderDate: '2026-11-03' });
  const third = await create({ orderNumber: `${prefix}-L3`, supplierId: other.id, orderDate: '2026-11-03' });
  const ids = async query => (await h.success(await get(query))).items.map(item => item.id);
  assert.deepEqual(await ids(`?supplierId=${other.id}`), [third.id, second.id, first.id]);
  const page = await h.success(await get(`?supplierId=${other.id}&limit=1&offset=1`));
  assert.deepEqual([page.items.map(item => item.id), page.total, page.limit, page.offset], [[second.id], 3, 1, 1]);
  assert.deepEqual(await ids(`?q=${encodeURIComponent('%_ demo')}`), [third.id, second.id, first.id]);
  assert.deepEqual(await ids(`?q=${encodeURIComponent(other.supplierCode.toLowerCase())}`), [third.id, second.id, first.id]);
  assert.deepEqual(await ids('?q=' + encodeURIComponent(`${prefix}-L%`)), []);
  assert.deepEqual(await ids('?supplierId=2147483647'), []);

  // Only -L00010 exists: q finds it (and the supplier name) by substring, the exact lookup does not.
  assert.deepEqual(await ids(`?q=${prefix}-L0001`), [third.id, second.id, first.id]);
  assert.deepEqual(await h.success(await get(`?orderNumber=${prefix}-L0001`)), { items: [], total: 0, limit: 20, offset: 0 });
  const exact = await create({ orderNumber: `${prefix}-L0001`, supplierId: other.id, orderDate: '2026-10-01' });
  const found = await h.success(await get(`?orderNumber=${encodeURIComponent(` ${prefix.toLowerCase()}-l0001 `)}&limit=5`));
  assert.deepEqual([found.items.map(item => item.id), found.total, found.limit], [[exact.id], 1, 5]);

  for (const [query, field, code] of [
    ['orderNumber=', 'query.orderNumber', 'INVALID_FORMAT'], ['orderNumber=%20', 'query.orderNumber', 'INVALID_FORMAT'],
    ['orderNumber=OC%201', 'query.orderNumber', 'INVALID_FORMAT'], [`orderNumber=${'P'.repeat(41)}`, 'query.orderNumber', 'INVALID_FORMAT'],
    ['orderNumber=A&orderNumber=B', 'query.orderNumber', 'INVALID_TYPE'], ['orderNumber[a]=A', 'query', 'UNEXPECTED_PARAMETER'],
    ['orderNumber=A&q=x', 'query.q', 'UNEXPECTED_PARAMETER'], [`orderNumber=A&supplierId=${other.id}`, 'query.supplierId', 'UNEXPECTED_PARAMETER'],
    ['orderNumber=A&offset=1', 'query.offset', 'OUT_OF_RANGE'], ['q=', 'query.q', 'REQUIRED'], ['q=' + 'x'.repeat(101), 'query.q', 'OUT_OF_RANGE'],
    ['supplierId=0', 'query.supplierId', 'OUT_OF_RANGE'], ['limit=101', 'query.limit', 'OUT_OF_RANGE'], ['offset=-1', 'query.offset', 'INVALID_FORMAT'],
    ['status=x', 'query', 'UNEXPECTED_PARAMETER'],
  ]) await h.error(await get('?' + query), 400, 'VALIDATION_FAILED', field, code);
  assert.deepEqual(await ids(`?orderNumber=${prefix}-L0001&offset=0`), [exact.id]);
});

test('item options list only active items, ordered by code, without price or stock', async () => {
  const retired = await addItem('Artículo retirado opciones', 'M', { isActive: false });
  const page = await h.success(await get(`/item-options?q=${prefix}&limit=100`));
  const expected = [gas, filter, cable].map(({ id, itemCode, name, unit }) => ({ id, itemCode, name, unit }))
    .sort((a, b) => (a.itemCode < b.itemCode ? -1 : a.itemCode > b.itemCode ? 1 : a.id - b.id));
  assert.deepEqual(page.items.filter(item => item.itemCode.startsWith(prefix)), expected);
  assert.equal(page.items.some(item => item.id === retired.id), false);
  assert.deepEqual(Object.keys(page.items[0]).sort(), ['id', 'itemCode', 'name', 'unit']);
  const byName = await h.success(await get(`/item-options?q=${encodeURIComponent(cable.name.toLowerCase())}`));
  assert.deepEqual([byName.items.map(item => item.id), byName.total], [[cable.id], 1]);
  await h.error(await get('/item-options?supplierId=1'), 400, 'VALIDATION_FAILED', 'query', 'UNEXPECTED_PARAMETER');
  assert.deepEqual((await h.success(await get(`/Item-Options/?q=${encodeURIComponent(cable.name)}`))).items.map(item => item.id), [cable.id]);
});

test('a line keeps its unit snapshot after a catalog unit change, and stored orders are immutable', async () => {
  const roll = await addItem('Cable snapshot demo', 'M');
  const order = await create({ lines: [{ itemId: roll.id, quantity: '2.500', unitPrice: '1000' }] });
  await h.db.query("UPDATE public.items SET unit='UN' WHERE id=$1", [roll.id]);
  const reread = await h.success(await get(`/${order.id}`));
  assert.deepEqual([reread.lines[0].unit, reread.lines[0].quantity, reread.totalAmount], ['M', '2.500', '2500.00000']);
  await invalid(await post(orderBody({ lines: [{ itemId: roll.id, quantity: '2.500', unitPrice: '1000' }] })), ['lines.0.quantity:OUT_OF_RANGE']);

  for (const sql of ["UPDATE public.purchase_orders SET notes='x' WHERE id=$1", 'DELETE FROM public.purchase_orders WHERE id=$1',
    'UPDATE public.purchase_order_lines SET quantity=1 WHERE purchase_order_id=$1', 'DELETE FROM public.purchase_order_lines WHERE purchase_order_id=$1']) {
    await assert.rejects(h.db.query(sql, [order.id]), error => error.driverError?.code === '23514', sql);
  }
  assert.deepEqual(await h.success(await get(`/${order.id}`)), reread);
});

test('two concurrent creates of the same normalized number store one order', async () => {
  const number = `${prefix}-RACE`;
  const responses = await Promise.all([
    post(orderBody({ orderNumber: number.toLowerCase() })),
    post(orderBody({ orderNumber: ` ${number} `, lines: [{ itemId: filter.id, quantity: '2', unitPrice: '10' }] }), 'finance'),
  ]);
  assert.deepEqual(responses.map(r => r.status).sort(), [201, 400]);
  const failed = responses.find(r => r.status === 400);
  await invalid(failed, ['orderNumber:DUPLICATE']);
  assert.equal((await stored(number)).length, 1);
});

test('transport: no write routes besides POST, origin and media checks, no query on details', async () => {
  const order = await create();
  for (const method of ['PATCH', 'PUT', 'DELETE']) {
    const response = await h.request(method, `${base}/${order.id}`, undefined, as('finance'));
    await h.error(response, 404, 'NOT_FOUND');
    assert.equal(response.headers.get('allow'), null);
  }
  for (const raw of ['0', '01', 'abc', '2147483648', '-1']) await h.error(await get(`/${raw}`), 404, 'NOT_FOUND');
  await h.error(await get('/2147483647'), 404, 'NOT_FOUND');
  await h.error(await post(orderBody(), 'finance', { headers: { origin: 'https://foreign.example' } }), 403, 'REQUEST_ORIGIN_REJECTED');
  await h.error(await post(orderBody(), 'finance', { headers: { 'x-omega-request': '0' } }), 403, 'REQUEST_ORIGIN_REJECTED');
  await h.error(await post(orderBody(), 'finance', { headers: { 'content-type': 'text/plain' } }), 415, 'UNSUPPORTED_MEDIA_TYPE');
  await h.error(await h.request('POST', `${base}?x=1`, orderBody(), as('finance')), 400, 'VALIDATION_FAILED', 'query', 'UNEXPECTED_PARAMETER');
  await h.error(await get(`/${order.id}?x=1`), 400, 'VALIDATION_FAILED', 'query', 'UNEXPECTED_PARAMETER');
  await h.error(await h.request('POST', base, '{', { ...as('finance'), raw: true }), 400, 'BAD_REQUEST');
});
