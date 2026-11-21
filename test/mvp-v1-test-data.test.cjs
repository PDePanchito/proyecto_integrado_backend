const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { join } = require('node:path');
const test = require('node:test');
const { accountRoles } = require('../dist/auth/account-role');

const data = JSON.parse(readFileSync(join(__dirname, 'fixtures/mvp-v1-dataset.json'), 'utf8'));
const doc = readFileSync(join(__dirname, '../docs/mvp-v1-test-data-and-cases.md'), 'utf8');

const byKey = (list, key) => new Map(list.map(row => [row[key], row]));
const accounts = byKey(data.accounts, 'username');
const parties = byKey(data.parties, 'ref');
const clients = byKey(data.clients, 'ref');
const suppliers = byKey(data.suppliers, 'ref');
const items = byKey(data.items, 'code');
const jobs = byKey(data.jobs, 'code');
const documents = [...data.receivables, ...data.payables];

// Chilean RUT check digit: modulo 11 with factors 2 to 7 from the rightmost digit.
function normalizeRut(value) {
  const match = /^(\d{1,2}(?:\.\d{3}){2}|\d{7,8})-([\dK])$/i.exec(value);
  if (!match) return null;
  const body = match[1].replaceAll('.', '');
  const sum = [...body].reverse().reduce((total, digit, i) => total + Number(digit) * (2 + (i % 6)), 0);
  const check = 11 - (sum % 11);
  const digit = check === 11 ? '0' : check === 10 ? 'K' : String(check);
  return digit === match[2].toUpperCase() ? `${body}-${digit}` : null;
}

function activeAccount(username, role) {
  const account = accounts.get(username);
  assert.ok(account?.isActive, `${username} must be an active account`);
  assert.equal(account.role, role, `${username} must have the ${role} role`);
}

const validThresholds = ({ minimumStock, criticalStock }) => Number.isInteger(criticalStock) && criticalStock >= 0 &&
  Number.isInteger(minimumStock) && criticalStock < minimumStock;

function stockLevel(item, stock, inclusive) {
  const below = threshold => (inclusive ? stock <= threshold : stock < threshold);
  return below(item.criticalStock) ? 'crítico' : below(item.minimumStock) ? 'bajo' : 'normal';
}

const amountText = amount => String(amount).replace(/\B(?=(\d{3})+(?!\d))/g, '.');
const parseAmount = text => Number(text.replaceAll('.', ''));
const dateText = iso => iso.split('-').reverse().join('-');

function table(heading) {
  const lines = doc.split('\n');
  let i = lines.indexOf(heading);
  assert.notEqual(i, -1, `missing heading ${heading}`);
  do {
    i += 1;
    assert.ok(i < lines.length && !lines[i].startsWith('#'), `missing table under ${heading}`);
  } while (!lines[i].startsWith('|'));
  const rows = [];
  for (i += 2; lines[i]?.startsWith('|'); i += 1) {
    rows.push(lines[i].split('|').slice(1, -1).map(cell => cell.trim().replaceAll('`', '')));
  }
  return rows;
}

test('the MVP-V1 data has unique keys and stores no secrets', () => {
  const keys = {
    accounts: account => account.username.trim().toLowerCase(), warehouses: row => row.ref, parties: row => row.ref,
    clients: row => row.ref, suppliers: row => row.ref, items: row => row.code, jobs: row => row.code,
    purchaseOrders: row => row.number, inventoryScenario: row => row.step, serviceSheets: row => row.ref,
    receivables: row => row.ref, payables: row => row.ref,
  };
  for (const [name, key] of Object.entries(keys)) {
    const values = data[name].map(key);
    assert.equal(new Set(values).size, values.length, `${name} has duplicate keys`);
  }
  for (const values of [
    data.parties.map(party => normalizeRut(party.rut)), documents.map(row => row.document),
    documents.flatMap(row => row.payments.map(payment => payment.ref)),
  ]) assert.equal(new Set(values).size, values.length);
  const names = [];
  JSON.stringify(data, (key, value) => { names.push(key); return value; });
  assert.deepEqual(names.filter(name => /password|passphrase|hash|token|secret|cookie/i.test(name)), []);
  for (const supplier of data.suppliers) {
    assert.match(supplier.contact.email, /@[a-z0-9-]+\.example$/);
    assert.match(supplier.bankAccount.accountNumber, /^DEMO-/);
  }
});

test('the accounts use the backend roles and cover every role', () => {
  for (const account of data.accounts) {
    assert.ok(accountRoles.includes(account.role), `${account.username} has an unknown role`);
    assert.equal(account.username, account.username.trim());
    assert.match(account.displayName, /\S/);
    assert.equal(typeof account.isActive, 'boolean');
  }
  for (const role of accountRoles) {
    assert.ok(data.accounts.some(account => account.isActive && account.role === role), `no active ${role} account`);
  }
  const managers = data.accounts.filter(account => account.isActive && account.role === 'management');
  assert.ok(managers.length >= 2, 'CP-07 needs two active management accounts');
  assert.ok(data.accounts.some(account => !account.isActive));
  assert.ok(!accounts.has(data.invalidInputs.unknownUsername));
});

test('parties use valid fictitious RUTs and client and supplier references resolve', () => {
  assert.equal(normalizeRut('12.345.678-5'), '12345678-5');
  assert.equal(normalizeRut('12.345.678-K'), null);
  for (const party of data.parties) assert.ok(normalizeRut(party.rut), `${party.ref} has an invalid RUT`);
  for (const client of data.clients) assert.ok(parties.has(client.partyRef), client.ref);
  for (const supplier of data.suppliers) {
    assert.ok(parties.has(supplier.partyRef), supplier.ref);
    assert.ok(supplier.paymentDays > 0, supplier.ref);
  }
  assert.ok(data.clients.some(client => data.suppliers.some(supplier => supplier.partyRef === client.partyRef)),
    'CP-17 needs a party that is both client and supplier');
  const { invalidRut, equivalentRutOfTER01 } = data.invalidInputs;
  assert.equal(normalizeRut(invalidRut), null);
  assert.notEqual(equivalentRutOfTER01, parties.get('TER-01').rut);
  assert.equal(normalizeRut(equivalentRutOfTER01), normalizeRut(parties.get('TER-01').rut));
});

test('items, invalid inputs and jobs are consistent', () => {
  for (const item of data.items) {
    assert.ok(validThresholds(item), `${item.code} thresholds`);
    assert.ok(item.unitCost > 0, item.code);
  }
  const { duplicateItemCode, unknownItemCode, invalidThresholds, invalidQuantities, invalidAmounts } = data.invalidInputs;
  assert.ok(items.has(duplicateItemCode));
  assert.ok(!items.has(unknownItemCode));
  for (const thresholds of invalidThresholds) assert.ok(!validThresholds(thresholds), JSON.stringify(thresholds));
  for (const value of [...invalidQuantities, ...invalidAmounts]) assert.ok(!(value > 0), String(value));
  for (const job of data.jobs) {
    assert.ok(clients.has(job.clientRef), job.code);
    activeAccount(job.supervisorUsername, 'supervisor');
    assert.ok(job.technicianUsernames.length > 0, job.code);
    for (const username of job.technicianUsernames) activeAccount(username, 'technician');
    assert.ok(['en_proceso', 'finalizada'].includes(job.status), job.code);
    assert.ok(job.startDate <= job.plannedEndDate, job.code);
    assert.equal(job.status === 'finalizada', Boolean(job.closedOn), job.code);
    if (job.closedOn) assert.ok(job.startDate <= job.closedOn, job.code);
  }
  // Access cases need every supervisor and technician to be outside at least one job.
  for (const account of data.accounts.filter(row => row.isActive && ['supervisor', 'technician'].includes(row.role))) {
    const own = data.jobs.filter(job => job.supervisorUsername === account.username ||
      job.technicianUsernames.includes(account.username));
    assert.ok(own.length > 0 && own.length < data.jobs.length, account.username);
  }
});

test('replaying the inventory scenario reproduces every expected stock, balance and alert', () => {
  const stock = new Map(data.items.map(item => [item.code, 0]));
  const delivered = new Map();
  const outcomes = new Map();
  for (const step of data.inventoryScenario) {
    activeAccount(step.actor, 'warehouse');
    const original = step.repeats && outcomes.get(step.repeats);
    if (step.repeats) assert.ok(original, `${step.step} must repeat an earlier step`);
    const move = original ? original.move : step;
    const item = items.get(move.itemCode);
    assert.ok(item, `${step.step} item`);
    const job = move.jobCode && jobs.get(move.jobCode);
    if (move.jobCode) assert.ok(job, `${step.step} job`);
    const deliveredKey = `${move.jobCode}:${move.itemCode}`;
    const sent = delivered.get(deliveredKey) ?? 0;
    const errors = [];
    if (!original) {
      if (!(Number.isInteger(move.quantity) && move.quantity > 0)) errors.push('La cantidad debe ser mayor que cero.');
      if (move.type === 'ingreso_compra') {
        assert.ok(suppliers.has(move.supplierRef) && move.document, `${step.step} supplier document`);
      } else if (move.type === 'egreso_obra') {
        if (job.status === 'finalizada') errors.push('La obra está finalizada.');
        if (move.quantity > stock.get(item.code)) errors.push('La salida supera el stock disponible.');
      } else if (move.type === 'devolucion_obra') {
        if (sent === 0) errors.push('La obra no tiene entregas de este artículo.');
        else if (move.quantity > sent) errors.push('La devolución supera el saldo entregado a la obra.');
      } else if (move.type === 'merma') {
        if (!move.reason?.trim()) errors.push('La merma requiere motivo.');
        if (move.quantity > stock.get(item.code)) errors.push('La merma supera el stock disponible.');
      } else {
        assert.fail(`${step.step} has an unknown type`);
      }
    }
    // With a single broken rule the expected reason does not depend on validation order.
    assert.ok(errors.length <= 1, `${step.step} breaks several rules: ${errors.join(' ')}`);
    const accepted = original ? original.accepted : errors.length === 0;
    assert.equal(accepted, step.expected.accepted, `${step.step} accepted`);
    assert.equal(errors[0], step.expected.rejectedBecause, `${step.step} reason`);
    if (accepted && !original) {
      const sign = { ingreso_compra: 1, egreso_obra: -1, devolucion_obra: 1, merma: -1 }[move.type];
      stock.set(item.code, stock.get(item.code) + sign * move.quantity);
      if (move.jobCode) delivered.set(deliveredKey, sent - sign * move.quantity);
    }
    outcomes.set(step.step, { move, accepted });
    const current = stock.get(item.code);
    assert.equal(current, step.expected.stock, `${step.step} stock`);
    assert.equal(step.expected.deliveredToJob, move.jobCode ? delivered.get(deliveredKey) ?? 0 : undefined,
      `${step.step} delivered to job`);
    assert.ok(current !== item.minimumStock && current !== item.criticalStock, `${step.step} lands on a threshold`);
    for (const inclusive of [false, true]) {
      assert.equal(stockLevel(item, current, inclusive), step.expected.stockLevel ?? 'normal', `${step.step} level`);
    }
  }
  assert.deepEqual(Object.fromEntries(stock), data.expectedFinalStock);
  for (const { jobCode, netMaterialCost } of data.expectedJobMaterialCost) {
    const cost = data.items.reduce((total, item) => total + (delivered.get(`${jobCode}:${item.code}`) ?? 0) * item.unitCost, 0);
    assert.equal(cost, netMaterialCost, jobCode);
  }
});

test('the purchase order and supplier documents match the receipts', () => {
  const receipts = data.inventoryScenario.filter(step => step.type === 'ingreso_compra');
  for (const order of data.purchaseOrders) {
    assert.ok(suppliers.has(order.supplierRef), order.number);
    activeAccount(order.createdBy, 'finance');
    assert.equal(order.lines.reduce((total, line) => total + line.quantity * line.unitPrice, 0), order.expectedTotal);
    for (const line of order.lines) assert.equal(line.unitPrice, items.get(line.itemCode)?.unitCost, line.itemCode);
    assert.deepEqual(
      receipts.filter(receipt => receipt.purchaseOrder === order.number)
        .map(receipt => [receipt.itemCode, receipt.quantity, receipt.supplierRef]),
      order.lines.map(line => [line.itemCode, line.quantity, order.supplierRef]),
    );
  }
  for (const payable of data.payables) {
    const received = receipts.filter(receipt => receipt.document === payable.document);
    assert.ok(received.length > 0, payable.ref);
    for (const receipt of received) {
      assert.equal(receipt.supplierRef, payable.supplierRef, payable.ref);
      assert.equal(receipt.purchaseOrder, payable.purchaseOrder, payable.ref);
    }
    const amount = received.reduce((total, receipt) => total + receipt.quantity * items.get(receipt.itemCode).unitCost, 0);
    assert.equal(amount, payable.amount, payable.ref);
  }
  assert.ok(!receipts.some(receipt => receipt.document === data.invalidInputs.unknownSupplierDocument));
  assert.ok(!documents.some(row => row.document === data.invalidInputs.unknownSupplierDocument));
});

test('balances and overdue flags hold on every day of the date window', () => {
  const { from, through } = data.dueDateWindow;
  assert.ok(from <= through);
  for (const row of documents) {
    for (const payment of row.payments) {
      assert.ok(payment.amount > 0 && payment.reference, payment.ref);
      activeAccount(payment.registeredBy, 'finance');
    }
    const paid = row.payments.reduce((total, payment) => total + payment.amount, 0);
    assert.ok(row.amount > 0 && paid <= row.amount, row.ref);
    assert.equal(row.amount - paid, row.expected.balance, `${row.ref} balance`);
    const pending = row.expected.balance > 0;
    // Avoids depending on whether the due date itself already counts as overdue.
    if (pending) assert.ok(row.dueOn < from || row.dueOn > through, `${row.ref} falls due inside the window`);
    assert.equal(row.expected.overdue, pending && row.dueOn < from, `${row.ref} overdue`);
  }
  for (const receivable of data.receivables) {
    assert.ok(clients.has(receivable.clientRef), receivable.ref);
    if (receivable.jobCode) assert.equal(jobs.get(receivable.jobCode)?.clientRef, receivable.clientRef, receivable.ref);
    assert.ok(receivable.issuedOn <= receivable.dueOn, receivable.ref);
  }
  for (const payable of data.payables) assert.ok(suppliers.has(payable.supplierRef), payable.ref);
  const states = data.receivables.map(row => (row.expected.balance === 0 ? 'paid' : row.expected.overdue ? 'overdue' : 'open'));
  assert.deepEqual([...new Set(states)].sort(), ['open', 'overdue', 'paid']);
});

test('each service sheet breaks at most one submission rule', () => {
  for (const sheet of data.serviceSheets) {
    const job = jobs.get(sheet.jobCode);
    assert.ok(job, sheet.ref);
    activeAccount(sheet.technician, 'technician');
    assert.ok(sheet.hours > 0 && /\S/.test(sheet.description), sheet.ref);
    if (sheet.clientSignature) assert.ok(normalizeRut(sheet.clientSignature.rut), `${sheet.ref} signer RUT`);
    for (const material of sheet.declaredMaterials ?? []) {
      assert.ok(items.has(material.itemCode) && material.quantity > 0, sheet.ref);
    }
    const failures = [
      sheet.photos.length < 3 && 'photos', !sheet.clientSignature && 'signature',
      !job.technicianUsernames.includes(sheet.technician) && 'assignment', job.status === 'finalizada' && 'closed job',
    ].filter(Boolean);
    assert.ok(failures.length <= 1, `${sheet.ref} breaks several rules: ${failures.join(', ')}`);
    assert.equal(sheet.expected.submittable, failures.length === 0, sheet.ref);
  }
});

test('the document tables and totals summarize the dataset', () => {
  assert.deepEqual(table('### Cuentas').map(row => row.slice(0, 4)),
    data.accounts.map(row => [row.username, row.displayName, row.role, row.isActive ? 'Sí' : 'No']));
  const partyRows = table('### Clientes y proveedores');
  assert.deepEqual(partyRows.map(row => row.slice(0, 3)), data.parties.map(row => [row.ref, row.rut, row.legalName]));
  for (const [ref, , , records] of partyRows) {
    const expected = [...data.clients, ...data.suppliers].filter(row => row.partyRef === ref).map(row => row.ref);
    assert.deepEqual(records.match(/\b(?:CLI|PRV)-\d{2}\b/g), expected, ref);
  }
  assert.deepEqual(table('### Bodega y artículos').map(([code, name, unit, minimum, critical, cost]) =>
    [code, name, unit, Number(minimum), Number(critical), parseAmount(cost)]),
  data.items.map(row => [row.code, row.name, row.unit, row.minimumStock, row.criticalStock, row.unitCost]));
  const jobRows = table('### Obras');
  assert.deepEqual(jobRows.map(row => row.slice(0, 5)), data.jobs.map(row =>
    [row.code, row.clientRef, row.status, row.supervisorUsername, row.technicianUsernames.join(', ')]));
  jobRows.forEach(([code, , , , , dates], i) => {
    const job = data.jobs[i];
    assert.ok(dates.startsWith(`${dateText(job.startDate)} a ${dateText(job.plannedEndDate)}`), code);
    if (job.closedOn) assert.ok(dates.includes(dateText(job.closedOn)), code);
  });
  assert.deepEqual(table('### Escenario base de inventario').map(([step, , result, stock]) =>
    [step, !result.startsWith('Rechazado'), Number(stock)]),
  data.inventoryScenario.map(row => [row.step, row.expected.accepted, row.expected.stock]));
  assert.deepEqual(table('### Hojas de servicio').map(([ref, job, technician, photos, signature, result]) =>
    [ref, job, technician, Number.parseInt(photos, 10), signature, result.startsWith('Se aprueba')]),
  data.serviceSheets.map(row => [row.ref, row.jobCode, row.technician, row.photos.length,
    row.clientSignature ? 'Sí' : 'No', row.expected.submittable]));
  const documentRows = table('### Cobros y pagos');
  assert.deepEqual(documentRows.map(([ref, party, amount, due, , balance, overdue]) =>
    [ref.split(' ')[0], party, parseAmount(amount), due.split('-').reverse().join('-'), parseAmount(balance), overdue.startsWith('Sí')]),
  documents.map(row => [row.ref, row.clientRef ?? row.supplierRef, row.amount, row.dueOn, row.expected.balance, row.expected.overdue]));
  documentRows.forEach(([ref, , , , payments], i) => {
    assert.ok(ref.includes(documents[i].document), ref);
    for (const payment of documents[i].payments) assert.ok(payments.includes(`${payment.ref}: ${amountText(payment.amount)}`), ref);
  });

  const finalStock = /^Stock final esperado: (.+?)\. /m.exec(doc)?.[1] ?? '';
  assert.deepEqual(Object.fromEntries([...finalStock.matchAll(/(ART-\d{3}) = (\d+)/g)].map(([, code, value]) => [code, Number(value)])),
    data.expectedFinalStock);
  const cost = /Costo neto de materiales de (OBR-\d{3}): .*?= (\d{1,3}(?:\.\d{3})*)\.\s/.exec(doc);
  assert.deepEqual([cost?.[1], parseAmount(cost?.[2] ?? '')],
    [data.expectedJobMaterialCost[0].jobCode, data.expectedJobMaterialCost[0].netMaterialCost]);
  assert.equal(parseAmount(/Total esperado: (\d{1,3}(?:\.\d{3})*)\./.exec(doc)?.[1] ?? ''), data.purchaseOrders[0].expectedTotal);
  const windows = [...doc.matchAll(/entre el (\d{2}-\d{2}-\d{4}) y el (\d{2}-\d{2}-\d{4})/g)].map(match => match.slice(1));
  assert.ok(windows.length >= 2);
  for (const window of windows) assert.deepEqual(window, [dateText(data.dueDateWindow.from), dateText(data.dueDateWindow.through)]);
});

test('every code, username and RUT in the document exists in the dataset', () => {
  const known = new Set();
  JSON.stringify(data, (key, value) => { if (typeof value === 'string') known.add(value); return value; });
  const references = /\b(?:(?:TER|CLI|PRV|OBR|CXC|CXP|ABO|PAG|BOD)-\d{2,3}|ART-\d{3}|HS-[A-Z]|M\d{2}|(?:FAC|FV|OC)-DEMO-\d{4}|TRANSF-DEMO-\d{2}|DEMO-\d{4}-\d{4})\b|\b[a-z][a-z0-9]*(?:\.[a-z0-9]+)*\.demo\b/g;
  const found = new Set(doc.match(references));
  assert.ok(found.size > 50);
  assert.deepEqual([...found].filter(reference => !known.has(reference)), []);
  const ruts = doc.match(/\b(?:\d{1,2}(?:\.\d{3}){2}|\d{7,8})-[\dkK]\b/g);
  assert.ok(ruts.includes(data.invalidInputs.invalidRut));
  for (const rut of ruts) {
    if (rut !== data.invalidInputs.invalidRut) assert.ok(normalizeRut(rut), `${rut} has an invalid check digit`);
  }
});

test('the case index matches each case and states carry the required evidence', () => {
  const states = ['No ejecutado', 'Aprobado', 'Fallido', 'Bloqueado'];
  const fields = ['Tarea', 'Disponibilidad', 'Precondición', 'Pasos', 'Resultado esperado', 'Resultado real', 'Evidencia', 'Estado'];
  const rows = table('## Casos de prueba');
  const sections = [...doc.matchAll(/^### (CP-\d{2}) · (.+)\n([\s\S]*?)(?=^#{2,3} |(?![\s\S]))/gm)];
  assert.ok(rows.length > 0);
  assert.deepEqual(rows.map(row => row[0]), rows.map((_, i) => `CP-${String(i + 1).padStart(2, '0')}`));
  assert.deepEqual(sections.map(section => section[1]), rows.map(row => row[0]));
  sections.forEach(([, id, title, body], i) => {
    const [, rowTitle, rowTask, rowAvailability, rowState] = rows[i];
    const names = [];
    const values = new Map();
    for (const line of body.split('\n')) {
      const field = /^- \*\*(.+?):\*\*(?: (.*))?$/.exec(line);
      if (field) {
        names.push(field[1]);
        values.set(field[1], field[2] ?? '');
      } else if (line.trim()) {
        assert.ok(names.length > 0, `${id} has text outside its fields`);
        values.set(names.at(-1), `${values.get(names.at(-1))}\n${line}`);
      }
    }
    assert.deepEqual(names, fields, id);
    const steps = values.get('Pasos').split('\n').slice(1).map(line => /^ {2}(\d+)\. \S/.exec(line)?.[1]);
    assert.ok(steps.length > 0, `${id} has no steps`);
    assert.deepEqual(steps, steps.map((_, n) => String(n + 1)), `${id} steps`);
    for (const name of ['Precondición', 'Resultado esperado']) assert.match(values.get(name), /\S/, `${id} ${name}`);
    assert.equal(title, rowTitle, id);
    assert.equal(values.get('Tarea').split(' · ')[0], rowTask, `${id} task`);
    assert.ok(['Ejecutable', 'Bloqueado'].includes(rowAvailability), `${id} availability`);
    assert.ok(values.get('Disponibilidad').startsWith(rowAvailability === 'Bloqueado' ? 'Bloqueado: falta' : 'Ejecutable'),
      `${id} availability`);
    assert.ok(states.includes(rowState), `${id} state`);
    const state = values.get('Estado');
    assert.ok(state === rowState || state.startsWith(`${rowState}:`) || state.startsWith(`${rowState} `), `${id} index state`);
    const pending = name => values.get(name).trim() === '_Pendiente_';
    if (rowState === 'Aprobado' || rowState === 'Fallido') {
      assert.ok(!pending('Resultado real') && !pending('Evidencia'), `${id} needs its result and evidence`);
    }
    if (rowState === 'Fallido') assert.match(state, /\/issues\/\d+/, `${id} must link the failure issue`);
    if (rowState === 'Bloqueado') assert.match(state, /^Bloqueado[:.]? +\S/, `${id} must say what is missing`);
  });
});
