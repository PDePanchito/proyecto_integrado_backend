import { CreatePayables1797279200000 } from '../../dist/database/migrations/1797279200000-create-payables.js';
import { CreatePurchaseOrders1797192800000 } from '../../dist/database/migrations/1797192800000-create-purchase-orders.js';
import { CreateReceivables1797106400000 } from '../../dist/database/migrations/1797106400000-create-receivables.js';
import { CreateJobBudgets1797020000000 } from '../../dist/database/migrations/1797020000000-create-job-budgets.js';
import { CreateServiceSheetReceipts1796774400000 } from '../../dist/database/migrations/1796774400000-create-service-sheet-receipts.js';
import { CreateServiceSheets1796688000000 } from '../../dist/database/migrations/1796688000000-create-service-sheets.js';
import { AddItemFicha1796601600000 } from '../../dist/database/migrations/1796601600000-add-item-ficha.js';
import { AddJobsAssignmentsAgenda1796428800000 } from '../../dist/database/migrations/1796428800000-add-jobs-assignments-agenda.js';
import { AddSupplierFicha1796515200000 } from '../../dist/database/migrations/1796515200000-add-supplier-ficha.js';
import { completeJob } from '../helpers/jobs.mjs';
import { CreateJobCosting1796083200000 } from '../../dist/database/migrations/1796083200000-create-job-costing.js';
import assert from 'node:assert/strict';
import { randomInt, randomUUID } from 'node:crypto';
import test from 'node:test';
import { File } from '../../dist/files/file.entity.js';
import { Account } from '../../dist/auth/account.entity.js';
import { createPostgresDataSource } from '../../dist/database/data-source.js';
import { CreateInventoryCatalogs1795737600000 } from '../../dist/database/migrations/1795737600000-create-inventory-catalogs.js';
import { CreateInventory1795824000000 } from '../../dist/database/migrations/1795824000000-create-inventory.js';
import { FileDeletionReason1795996800000 } from '../../dist/database/migrations/1795996800000-file-deletion-reason.js';
import { CreateFiles1795910400000 } from '../../dist/database/migrations/1795910400000-create-files.js';
import { InventoryBalance } from '../../dist/inventory/inventory-balance.entity.js';
import { InventoryCount } from '../../dist/inventory/inventory-count.entity.js';
import { InventoryEvidenceLink } from '../../dist/inventory/inventory-evidence-link.entity.js';
import { InventoryIdempotency } from '../../dist/inventory/inventory-idempotency.entity.js';
import { InventoryJobBalance } from '../../dist/inventory/inventory-job-balance.entity.js';
import { InventoryMovementLine } from '../../dist/inventory/inventory-movement-line.entity.js';
import { InventoryMovement } from '../../dist/inventory/inventory-movement.entity.js';
import { InventoryReversalRequest } from '../../dist/inventory/inventory-reversal-request.entity.js';
import { Item } from '../../dist/items/item.entity.js';
import { Job } from '../../dist/jobs/job.entity.js';
import { Party } from '../../dist/parties/party.entity.js';
import { Supplier } from '../../dist/suppliers/supplier.entity.js';
import { Warehouse } from '../../dist/warehouses/warehouse.entity.js';

const supplierFicha = { contactName: 'Contacto Demo', contactPhone: '+56900000001', paymentDays: 30 };
const inventoryEntities = [Item, Job, Supplier, InventoryBalance, InventoryJobBalance, InventoryCount,
  InventoryMovement, InventoryMovementLine, InventoryReversalRequest, InventoryIdempotency, InventoryEvidenceLink];

test('inventory migrations, entity mappings and persistence invariants', async (t) => {
  assert.ok(process.env.TEST_DATABASE_URL, 'Set TEST_DATABASE_URL to a dedicated PostgreSQL test database.');
  const db = await createPostgresDataSource(process.env.TEST_DATABASE_URL).initialize();
  const runner = db.createQueryRunner();
  const catalogsMigration = new CreateInventoryCatalogs1795737600000();
  const inventoryMigration = new CreateInventory1795824000000();
  const filesMigration = new CreateFiles1795910400000();
  const supplierMigration = new AddSupplierFicha1796515200000();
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
    // All DDL and fictitious fixtures roll back together, preserving existing data/history.
    await new AddItemFicha1796601600000().down(runner);
    await supplierMigration.down(runner);
    await new AddJobsAssignmentsAgenda1796428800000().down(runner);
    await new CreateJobCosting1796083200000().down(runner);
    await filesMigration.down(runner);
    await inventoryMigration.down(runner);
    await catalogsMigration.down(runner);
    await catalogsMigration.up(runner);
    await inventoryMigration.up(runner);
    await filesMigration.up(runner);
    await new FileDeletionReason1795996800000().up(runner);
    await new CreateJobCosting1796083200000().up(runner);
    await new AddJobsAssignmentsAgenda1796428800000().up(runner);
    await supplierMigration.up(runner);
    await new AddItemFicha1796601600000().up(runner);
    const repo = (entity) => runner.manager.getRepository(entity);
    const account = await repo(Account).save({
      username: `inventory-demo-${randomUUID()}`, displayName: 'Inventario Demo', role: 'warehouse',
      // Synthetic hash, used solely as a persistence fixture (never for authentication).
      passwordHash: '$argon2id$v=19$m=19456,t=2,p=1$ZGVtb25vbmNl$ZGVtb3RhZw',
    });
    const warehouse = await repo(Warehouse).save({ name: `BOD-01 Demo ${randomUUID()}` });
    const party = await repo(Party).save({
      rut: `${randomInt(10000000, 100000000)}-K`, legalName: 'Proveedor Ficticio SpA', businessLine: 'Materiales demo',
    });
    const supplier = await repo(Supplier).save({ supplierCode: 'PROV-DEMO', partyId: party.id, ...supplierFicha });
    const job = await completeJob(runner.manager, { jobCode: 'OBR-DEMO', name: 'Obra Ficticia' });
    const unitItem = await repo(Item).save({ itemCode: 'ART-UN', name: 'Artículo Demo', unit: 'UN', currentListPrice: '1500.00' });
    const meterItem = await repo(Item).save({ itemCode: 'ART-M', name: 'Cable Demo', unit: 'M', currentListPrice: '850.50' });
    const headerFields = {
      type: 'ingreso_compra', warehouseId: warehouse.id, supplierId: supplier.id,
      documentNumber: 'FACTURA-DEMO', authorId: account.id, occurredAt: new Date('2026-01-01T12:00:00Z'), lineCount: 1,
    };
    const lineFields = {
      lineNumber: 1, itemId: unitItem.id, unit: 'UN', quantity: '4.000', unitCost: '1500.00', stockSign: 1, deliveredSign: 0,
    };
    const countFields = {
      warehouseId: warehouse.id, itemId: meterItem.id, unit: 'M', expectedQuantity: '10.000',
      countedQuantity: '12.500', expectedVersion: '9007199254740993', recordedBy: account.id, status: 'pending',
    };
    const header = (fields = {}) => repo(InventoryMovement).save({ ...headerFields, ...fields });
    const line = (movementId, fields = {}) => repo(InventoryMovementLine).save({ ...lineFields, movementId, ...fields });
    const count = (fields = {}) => repo(InventoryCount).save({ ...countFields, ...fields });
    const request = (movementId, fields = {}) => repo(InventoryReversalRequest).save({
      movementId, reason: 'Corrección ficticia', requestedBy: account.id, ...fields,
    });
    const decide = async (entity, id, status, fields = {}) => repo(entity).update(id, {
      status, decidedBy: account.id, decisionReason: 'Decisión ficticia', decidedAt: () => 'clock_timestamp()', ...fields,
    });
    const flush = async () => {
      await runner.query('SET CONSTRAINTS ALL IMMEDIATE');
      await runner.query('SET CONSTRAINTS ALL DEFERRED');
    };
    async function rejectsConstraint(operation, codes = '23514', message, constraint) {
      await runner.query('SAVEPOINT expected_violation');
      try {
        await assert.rejects(operation, error => [codes].flat().includes(error.driverError?.code)
          && (!message || message.test(error.driverError.message))
          && (!constraint || error.driverError.constraint === constraint));
      } finally {
        await runner.query('ROLLBACK TO SAVEPOINT expected_violation');
        await runner.query('RELEASE SAVEPOINT expected_violation');
      }
    }
    const original = await header({ type: 'egreso_obra', supplierId: null, documentNumber: null, jobId: job.id, lineCount: 2 });
    const originalLines = [
      await line(original.id, { stockSign: -1, deliveredSign: 1 }),
      await line(original.id, { lineNumber: 2, itemId: meterItem.id, unit: 'M', quantity: '2.500', unitCost: '850.50', stockSign: -1, deliveredSign: 1 }),
    ];
    const reversalHeader = (fields = {}) => header({
      type: 'reversa', supplierId: null, documentNumber: null, jobId: job.id,
      lineCount: 2, reversesId: original.id, ...fields,
    });
    const copyReversalLines = async (movementId, change = {}) => {
      for (const source of originalLines) {
        await line(movementId, {
          lineNumber: source.lineNumber, itemId: source.itemId, unit: source.unit, quantity: source.quantity,
          unitCost: source.unitCost, stockSign: -source.stockSign, deliveredSign: -source.deliveredSign,
          reversesLineId: source.id, ...change,
        });
      }
    };
    const adjustment = async (c, fields = {}, lineChanges = {}) => {
      const m = await header({ type: 'ajuste_conteo', supplierId: null, documentNumber: null, countId: c.id, ...fields });
      const read = await repo(InventoryCount).findOneByOrFail({ id: c.id });
      // Keep decimal arithmetic in PostgreSQL, including the absolute quantity and its sign.
      const [{ quantity, stock_sign }] = await runner.query(
        'SELECT abs(difference)::text AS quantity, sign(difference)::integer AS stock_sign FROM public.inventory_counts WHERE id=$1', [c.id]);
      await line(m.id, { itemId: read.itemId, unit: read.unit, quantity, stockSign: stock_sign, ...lineChanges });
      return m;
    };
    await flush();
    t.beforeEach(() => runner.query('SAVEPOINT inventory_subtest'));
    t.afterEach(async () => {
      await runner.query('ROLLBACK TO SAVEPOINT inventory_subtest');
      await runner.query('RELEASE SAVEPOINT inventory_subtest');
    });

    await t.test('entities cover every persisted column and preserve decimal, bigint and relation values', async () => {
      for (const entity of inventoryEntities) {
        const meta = db.getMetadata(entity);
        const columns = await runner.query(`
          SELECT column_name FROM information_schema.columns WHERE table_schema='public' AND table_name=$1
        `, [meta.tableName]);
        assert.deepEqual(meta.columns.map(c => c.databaseName).sort(), columns.map(c => c.column_name).sort());
        for (const column of meta.columns.filter(c => c.type === 'numeric')) {
          assert.equal(column.precision, 18);
          assert.equal(column.scale, ['current_list_price', 'unit_cost'].includes(column.databaseName) ? 2 : 3);
        }
      }
      const savedSupplier = await repo(Supplier).findOneOrFail({ where: { id: supplier.id }, relations: { party: true } });
      assert.equal(savedSupplier.party.legalName, party.legalName);
      assert.equal(savedSupplier.isActive, true);
      assert.equal((await repo(Job).findOneByOrFail({ id: job.id })).status, 'en_proceso');
      const item = await repo(Item).findOneByOrFail({ id: unitItem.id });
      assert.equal(item.currentListPrice, '1500.00');
      assert.equal(item.minimumStock, '0.000');
      assert.equal(item.criticalStock, '0.000');
      assert.equal(item.isActive, true);
      await repo(InventoryBalance).save({ warehouseId: warehouse.id, itemId: unitItem.id, quantity: '8.000', version: '9007199254740993' });
      const balance = await repo(InventoryBalance).findOneOrFail({
        where: { warehouseId: warehouse.id, itemId: unitItem.id }, relations: { warehouse: true, item: true },
      });
      assert.equal(balance.version, '9007199254740993');
      assert.equal(balance.quantity, '8.000');
      assert.equal(balance.warehouse.id, warehouse.id);
      assert.equal(balance.item.id, unitItem.id);
      await repo(InventoryJobBalance).save({ jobId: job.id, itemId: unitItem.id, quantity: '4.000' });
      const jobBalance = await repo(InventoryJobBalance).findOneOrFail({
        where: { jobId: job.id, itemId: unitItem.id }, relations: { job: true, item: true },
      });
      assert.equal(jobBalance.quantity, '4.000');
      assert.equal(jobBalance.job.id, job.id);
      const readLine = await repo(InventoryMovementLine).findOneOrFail({
        where: { id: originalLines[1].id }, relations: { item: true, movement: { job: true, author: true, warehouse: true } },
      });
      assert.equal(readLine.unitCost, '850.50');
      assert.equal(readLine.quantity, '2.500');
      assert.equal(readLine.item.unit, 'M');
      assert.equal(readLine.movement.job.id, job.id);
      assert.equal(readLine.movement.author.id, account.id);
      assert.equal(readLine.movement.warehouse.id, warehouse.id);
      assert.ok(readLine.movement.createdAt instanceof Date);
      assert.deepEqual(readLine.movement.occurredAt, headerFields.occurredAt);
      for (const field of ['supplierId', 'documentNumber', 'purchaseOrderReference', 'reason', 'reversesId', 'countId']) {
        assert.equal(readLine.movement[field], null);
      }
      const c = await count();
      const readCount = await repo(InventoryCount).findOneOrFail({ where: { id: c.id }, relations: { item: true, recorder: true } });
      assert.equal(readCount.expectedVersion, countFields.expectedVersion);
      assert.equal(readCount.difference, '2.500');
      assert.equal(readCount.recorder.id, account.id);
      const req = await request(original.id);
      const readRequest = await repo(InventoryReversalRequest).findOneOrFail({ where: { id: req.id }, relations: { requester: true, movement: true } });
      assert.equal(readRequest.status, 'pending');
      assert.equal(readRequest.requester.id, account.id);
      assert.ok(readRequest.requestedAt instanceof Date);
      const evidence = await repo(InventoryEvidenceLink).save({ countId: c.id, attachmentId: null });
      assert.equal((await repo(InventoryEvidenceLink).findOneOrFail({ where: { id: evidence.id }, relations: { count: true } })).count.id, c.id);
      const idem = { actorId: account.id, key: randomUUID(), operation: 'POST /api/inventory/counts',
        requestHash: 'a'.repeat(64), httpStatus: 201, responseBody: { id: c.id, quantity: '12.500' },
        location: `/api/inventory/counts/${c.id}`, countId: c.id };
      await repo(InventoryIdempotency).insert(idem);
      const readIdem = await repo(InventoryIdempotency).findOneOrFail({
        where: { actorId: account.id, key: idem.key }, relations: { count: true, actor: true },
      });
      for (const [field, value] of Object.entries(idem)) assert.deepEqual(readIdem[field], value);
      assert.equal(readIdem.count.id, c.id);
      assert.equal(readIdem.actor.id, account.id);
      await flush();
    });

    await t.test('catalog units, canonical codes, nonnegative prices, thresholds, statuses and uniqueness are constrained', async () => {
      for (const unit of ['KG', '', 'un']) await rejectsConstraint(() => repo(Item).update(unitItem.id, { unit }));
      for (const itemCode of ['', '-A', 'a', 'A A', 'A'.repeat(41)]) {
        await rejectsConstraint(() => repo(Item).update(unitItem.id, { itemCode }));
      }
      for (const change of [{ currentListPrice: '-1' }, { currentListPrice: 'NaN' },
        { minimumStock: '-1' }, { minimumStock: 'NaN' }, { criticalStock: '-1' }, { criticalStock: '0.001' }, { criticalStock: 'NaN' }]) {
        await rejectsConstraint(() => repo(Item).update(unitItem.id, change));
      }
      await repo(Item).update(unitItem.id, { currentListPrice: '0' });
      await repo(Item).update(unitItem.id, { minimumStock: '10.125', criticalStock: '10.125' });
      await rejectsConstraint(() => repo(Item).insert({ itemCode: unitItem.itemCode, name: 'Duplicado', unit: 'UN', currentListPrice: '1' }), '23505');
      await rejectsConstraint(() => repo(Job).insert({ ...job, id: undefined, jobCode: job.jobCode, name: 'Duplicada' }), '23505');
      await rejectsConstraint(() => repo(Job).update(job.id, { status: 'closed' }));
      await repo(Job).update(job.id, { status: 'finalizada' });
      await rejectsConstraint(() => repo(Supplier).insert({ supplierCode: 'OTRO', partyId: party.id, ...supplierFicha }), '23505');
      const otherParty = await repo(Party).save({ rut: `${randomInt(10000000, 100000000)}-K`, legalName: 'Otra Demo', businessLine: 'Demo' });
      await rejectsConstraint(() => repo(Supplier).insert({ supplierCode: supplier.supplierCode, partyId: otherParty.id, ...supplierFicha }), '23505');
    });

    await t.test('quantities, costs, unit snapshots and UN integer rules are enforced', async () => {
      const m = await header();
      for (const change of [{ quantity: '0' }, { quantity: '-1' }, { quantity: 'NaN' }, { unitCost: '0' }, { unitCost: '-1' },
        { unitCost: 'NaN' }, { quantity: '1.001' }, { lineNumber: 0 }, { lineNumber: 101 }]) {
        await rejectsConstraint(() => line(m.id, change));
      }
      await rejectsConstraint(() => line(m.id, { unit: 'M' }), '23503');
      await rejectsConstraint(() => line(m.id, { unit: 'KG' }), '23503');
      await line(m.id);
      await flush();
      for (const change of [{ expectedQuantity: '-1' }, { countedQuantity: '-1' }, { countedQuantity: 'NaN' },
        { expectedVersion: '-1' }, { itemId: unitItem.id, unit: 'UN', countedQuantity: '1.500' },
        { itemId: unitItem.id, unit: 'UN', expectedQuantity: '1.500' }]) {
        await rejectsConstraint(() => count(change));
      }
      await rejectsConstraint(() => count({ unit: 'UN', countedQuantity: '12.000' }), '23503');
      await count({ itemId: unitItem.id, unit: 'UN', countedQuantity: '0.000' });
      await flush();
    });

    await t.test('movement metadata matches each type and folio is generated', async () => {
      for (const fields of [
        { type: 'other' }, { supplierId: null }, { documentNumber: null }, { documentNumber: ' \n' }, { jobId: job.id }, { reason: 'Extra' },
        { type: 'egreso_obra', supplierId: null, documentNumber: null },
        { type: 'devolucion_obra', jobId: job.id },
        { type: 'merma', supplierId: null, documentNumber: null },
        { type: 'merma', supplierId: null, documentNumber: null, reason: 'Demo', jobId: job.id },
        { type: 'ajuste_conteo', supplierId: null, documentNumber: null },
        { type: 'reversa', supplierId: null, documentNumber: null },
        { lineCount: 0 }, { lineCount: 101 },
      ]) await rejectsConstraint(() => header(fields));
      const m = await header({ purchaseOrderReference: 'OC-DEMO' });
      await line(m.id);
      await flush();
      const read = await repo(InventoryMovement).findOneByOrFail({ id: m.id });
      assert.equal(read.folio, `MOV-${m.id}`);
      await rejectsConstraint(() => runner.query(`
        INSERT INTO public.inventory_movements (folio, type, warehouse_id, supplier_id, document_number, author_id, occurred_at, line_count)
        VALUES ('FORGED', 'ingreso_compra', $1, $2, 'DEMO', $3, clock_timestamp(), 1)
      `, [warehouse.id, supplier.id, account.id]), '428C9');
    });

    await t.test('type signs are checked at the deferred boundary and deltas are generated exactly', async () => {
      const types = [
        ['ingreso_compra', {}, 1, 0],
        ['egreso_obra', { supplierId: null, documentNumber: null, jobId: job.id }, -1, 1],
        ['devolucion_obra', { supplierId: null, documentNumber: null, jobId: job.id }, 1, -1],
        ['merma', { supplierId: null, documentNumber: null, reason: 'Merma Demo' }, -1, 0],
      ];
      for (const [type, fields, stockSign, deliveredSign] of types) {
        for (const signs of [{ stockSign: -stockSign, deliveredSign }, { stockSign, deliveredSign: deliveredSign === 0 ? 1 : 0 }]) {
          await rejectsConstraint(async () => {
            const m = await header({ type, ...fields });
            await line(m.id, signs);
            await flush();
          }, '23514', /signs/);
        }
        const m = await header({ type, ...fields });
        const l = await line(m.id, { itemId: meterItem.id, unit: 'M', quantity: '1.125', stockSign, deliveredSign });
        await flush();
        const read = await repo(InventoryMovementLine).findOneByOrFail({ id: l.id });
        assert.equal(read.stockDelta, stockSign === 1 ? '1.125' : '-1.125');
        assert.equal(read.deliveredDelta, deliveredSign === 0 ? '0.000' : deliveredSign === 1 ? '1.125' : '-1.125');
      }
      const m = await header();
      for (const change of [{ stockSign: 0 }, { stockSign: 2 }, { deliveredSign: 2 }]) {
        await rejectsConstraint(() => line(m.id, change));
      }
      await rejectsConstraint(() => line(m.id, { reversesLineId: originalLines[0].id }).then(flush), '23514', /signs/);
      await rejectsConstraint(() => runner.query(`
        INSERT INTO public.inventory_movement_lines (movement_id,line_number,item_id,unit,quantity,unit_cost,stock_sign,delivered_sign,stock_delta)
        VALUES ($1,1,$2,'UN',1,1,1,0,99)
      `, [m.id, unitItem.id]), '428C9');
      await line(m.id);
      await flush();
    });

    await t.test('line counts are complete and consecutive at transaction end; duplicate items and numbers are forbidden', async () => {
      await rejectsConstraint(async () => { await header(); await flush(); }, '23514', /complete/);
      await rejectsConstraint(async () => {
        const m = await header({ lineCount: 2 }); await line(m.id); await flush();
      }, '23514', /complete/);
      await rejectsConstraint(async () => {
        const m = await header({ lineCount: 2 });
        await line(m.id); await line(m.id, { itemId: meterItem.id, unit: 'M', lineNumber: 3 }); await flush();
      }, '23514', /consecutive/);
      const m = await header();
      await line(m.id);
      await rejectsConstraint(() => line(m.id, { lineNumber: 2 }), '23505', null, 'inventory_movement_lines_movement_id_item_id_key');
      await rejectsConstraint(() => line(m.id, { itemId: meterItem.id, unit: 'M' }), '23505', null, 'inventory_movement_lines_movement_id_line_number_key');
      await flush();
    });

    await t.test('warehouse and job balances reject negatives, nonfinite values and duplicate keys', async () => {
      for (const [entity, key] of [
        [InventoryBalance, { warehouseId: warehouse.id, itemId: unitItem.id }],
        [InventoryJobBalance, { jobId: job.id, itemId: unitItem.id }],
      ]) {
        for (const quantity of ['-0.001', 'NaN']) await rejectsConstraint(() => repo(entity).insert({ ...key, quantity }));
        await repo(entity).insert({ ...key, quantity: '0.000' });
        assert.equal((await repo(entity).findOneByOrFail(key)).quantity, '0.000');
        await rejectsConstraint(() => repo(entity).update(key, { quantity: '-1' }));
        await rejectsConstraint(() => repo(entity).insert(key), '23505');
      }
      await rejectsConstraint(() => repo(InventoryBalance).update({ warehouseId: warehouse.id, itemId: unitItem.id }, { version: '-1' }));
    });

    await t.test('all inventory FKs use RESTRICT and referenced catalog/account rows cannot be deleted', async () => {
      const constraints = await runner.query(`
        SELECT conname, confdeltype FROM pg_constraint
        WHERE contype='f' AND connamespace='public'::regnamespace
          AND conrelid IN (SELECT oid FROM pg_class WHERE relname LIKE 'inventory_%' OR relname='suppliers')
      `);
      assert.equal(constraints.length, 29);
      for (const fk of constraints) assert.equal(fk.confdeltype, 'r', fk.conname);
      for (const [entity, id] of [[Warehouse, warehouse.id], [Item, unitItem.id], [Job, job.id],
        [Account, account.id], [Party, party.id]]) {
        await rejectsConstraint(() => repo(entity).delete(id), ['23503', '23001']);
      }
      const purchase = await header(); await line(purchase.id); await flush();
      await rejectsConstraint(() => repo(Supplier).delete(supplier.id), ['23503', '23001']);
      await rejectsConstraint(() => repo(Item).update(unitItem.id, { unit: 'M' }), '23503');
      await rejectsConstraint(() => repo(InventoryBalance).insert({ warehouseId: warehouse.id, itemId: 2147483647 }), '23503');
      await rejectsConstraint(() => repo(Supplier).insert({ supplierCode: 'MISSING', partyId: 2147483647, ...supplierFicha }), '23503');
    });

    await t.test('ledger headers and lines forbid all updates and deletes', async () => {
      for (const operation of [
        () => repo(InventoryMovement).update(original.id, { reason: 'Cambio ficticio' }),
        () => runner.query('UPDATE public.inventory_movements SET line_count=line_count WHERE id=$1', [original.id]),
        () => repo(InventoryMovement).delete(original.id),
        () => repo(InventoryMovementLine).update(originalLines[0].id, { unitCost: '1.00' }),
        () => repo(InventoryMovementLine).update(originalLines[0].id, { quantity: '2.000' }),
        () => repo(InventoryMovementLine).delete(originalLines[0].id),
      ]) await rejectsConstraint(operation, '23514', /immutable/);
    });

    await t.test('evidence targets exactly one movement or count, with a nullable real file attachment', async () => {
      const c = await count();
      await rejectsConstraint(() => repo(InventoryEvidenceLink).insert({ attachmentId: null }));
      await rejectsConstraint(() => repo(InventoryEvidenceLink).insert({ movementId: original.id, countId: c.id }));
      await repo(InventoryEvidenceLink).insert({ movementId: original.id, attachmentId: null });
      const file = await repo(File).save({ uploadedBy: account.id, kind: 'photo', slot: 'before',
        contentType: 'image/jpeg', byteSize: 10, checksumSha256: 'a'.repeat(64), storageKey: `b5/${randomUUID().replaceAll('-', '')}` });
      const evidence = await repo(InventoryEvidenceLink).save({ countId: c.id, attachmentId: file.id });
      const read = await repo(InventoryEvidenceLink).findOneOrFail({ where: { id: evidence.id }, relations: { attachment: true } });
      assert.equal(read.attachment.id, file.id);
      await rejectsConstraint(() => repo(InventoryEvidenceLink).insert({ countId: c.id, attachmentId: 2147483647 }),
        '23503', undefined, 'inventory_evidence_links_attachment_id_fkey');
      await rejectsConstraint(() => repo(InventoryEvidenceLink).insert({ movementId: 2147483647 }), '23503');
      await flush();
    });

    await t.test('only one pending request or count exists; rejection allows a new pending record', async () => {
      const indexes = await runner.query(`
        SELECT indexname,indexdef FROM pg_indexes WHERE schemaname='public'
          AND indexname IN ('inventory_counts_pending_unique','inventory_reversal_requests_pending_unique')
      `);
      assert.equal(indexes.length, 2);
      for (const index of indexes) assert.match(index.indexdef, /UNIQUE INDEX.*WHERE.*status = 'pending'/);
      const c = await count(); const req = await request(original.id);
      await rejectsConstraint(() => count(), '23505');
      await rejectsConstraint(() => request(original.id), '23505');
      await decide(InventoryCount, c.id, 'rejected');
      await decide(InventoryReversalRequest, req.id, 'rejected');
      await count(); await request(original.id); await flush();
      for (const [entity, id, changes] of [
        [InventoryCount, c.id, { countedQuantity: '99.000' }],
        [InventoryReversalRequest, req.id, { reason: 'Reescribir' }],
      ]) {
        await rejectsConstraint(() => repo(entity).update(id, changes), '23514', /pending/);
        await rejectsConstraint(() => repo(entity).delete(id), '23514', /immutable/);
        await rejectsConstraint(() => decide(entity, id, 'authorized'), '23514', /pending/);
      }
    });

    await t.test('reversal copies all original lines, exact costs and opposite deltas, and links uniquely', async () => {
      const req = await request(original.id);
      const r = await reversalHeader(); await copyReversalLines(r.id);
      await decide(InventoryReversalRequest, req.id, 'authorized', { reversalMovementId: r.id });
      await flush();
      const read = await repo(InventoryReversalRequest).findOneOrFail({
        where: { id: req.id }, relations: { reversalMovement: { reverses: true }, decider: true },
      });
      assert.equal(read.reversalMovement.reverses.id, original.id);
      assert.equal(read.decider.id, account.id);
      const sums = await runner.query(`
        SELECT item_id, sum(stock_delta)::text AS stock, sum(delivered_delta)::text AS delivered
        FROM public.inventory_movement_lines WHERE movement_id IN ($1,$2) GROUP BY item_id
      `, [original.id, r.id]);
      assert.equal(sums.length, 2);
      for (const sum of sums) assert.deepEqual([sum.stock, sum.delivered], ['0.000', '0.000']);
      await rejectsConstraint(() => reversalHeader(), '23505', null, 'inventory_movements_reverses_id_key');
      await rejectsConstraint(() => request(r.id).then(flush), '23514', /original/);
      const secondRequest = await request(original.id);
      await rejectsConstraint(() => decide(InventoryReversalRequest, secondRequest.id, 'authorized', { reversalMovementId: r.id }),
        '23505', null, 'inventory_reversal_requests_reversal_movement_id_key');
      await rejectsConstraint(async () => {
        const other = await header();
        await line(other.id, { reversesLineId: originalLines[0].id });
      }, '23505', null, 'inventory_movement_lines_reverses_line_id_key');
    });

    await t.test('incomplete or altered reversals fail at the deferred boundary', async () => {
      for (const [changes, lineChanges] of [
        [{ lineCount: 1 }, null], [{ jobId: null }, {}], [{}, { unitCost: '1.00' }],
        [{}, { quantity: '1.000' }], [{}, { deliveredSign: 0 }], [{}, { stockSign: -1 }], [{}, { reversesLineId: null }],
      ]) {
        await rejectsConstraint(async () => {
          const r = await reversalHeader(changes);
          if (lineChanges === null) await line(r.id, { stockSign: 1, deliveredSign: -1, reversesLineId: originalLines[0].id });
          else await copyReversalLines(r.id, lineChanges);
          await flush();
        }, '23514', /Reversal/);
      }
      const r = await reversalHeader(); await copyReversalLines(r.id); await flush();
      const reversedLines = await repo(InventoryMovementLine).findBy({ movementId: r.id });
      await rejectsConstraint(async () => {
        const second = await reversalHeader({ reversesId: r.id });
        for (const l of reversedLines) await line(second.id, {
          lineNumber: l.lineNumber, itemId: l.itemId, unit: l.unit, quantity: l.quantity, unitCost: l.unitCost,
          stockSign: -l.stockSign, deliveredSign: -l.deliveredSign, reversesLineId: l.id,
        });
        await flush();
      }, '23514', /Reversal header/);
      const req = await request(original.id);
      await rejectsConstraint(() => decide(InventoryReversalRequest, req.id, 'authorized'), '23514');
      await rejectsConstraint(async () => {
        await decide(InventoryReversalRequest, req.id, 'authorized', { reversalMovementId: original.id });
        await flush();
      }, '23514', /original movement/);
    });

    await t.test('zero-difference counts close without decisions; pending facts cannot be rewritten', async () => {
      const c = await count({ countedQuantity: '10.000', status: 'closed' });
      assert.equal((await repo(InventoryCount).findOneByOrFail({ id: c.id })).difference, '0.000');
      await rejectsConstraint(() => count({ countedQuantity: '10.000', status: 'pending' }));
      await rejectsConstraint(() => count({ status: 'closed' }));
      await rejectsConstraint(() => count({ status: 'authorized', decidedBy: account.id, decisionReason: 'Demo', decidedAt: new Date() }), '23514', /pending/);
      await rejectsConstraint(() => decide(InventoryCount, c.id, 'authorized'), '23514', /pending/);
      const pending = await count();
      await rejectsConstraint(() => repo(InventoryCount).update(pending.id, { countedQuantity: '99.000' }), '23514', /pending/);
      await rejectsConstraint(() => repo(InventoryCount).update(pending.id, { status: 'rejected' }));
      await rejectsConstraint(() => repo(InventoryCount).delete(pending.id), '23514', /immutable/);
      await rejectsConstraint(() => runner.query(`
        INSERT INTO public.inventory_counts (warehouse_id,item_id,unit,expected_quantity,counted_quantity,difference,expected_version,recorded_by,status)
        VALUES ($1,$2,'M',1,2,99,0,$3,'pending')
      `, [warehouse.id, meterItem.id, account.id]), '428C9');
      await flush();
    });

    await t.test('an authorized count requires exactly one matching adjustment, deferred until all writes finish', async () => {
      const c = await count();
      await flush(); // A pending count needs no movement.
      await rejectsConstraint(async () => { await decide(InventoryCount, c.id, 'authorized'); await flush(); }, '23514', /exactly one/);
      await rejectsConstraint(async () => { await adjustment(c); await flush(); }, '23514', /authorized count/);
      for (const lineChanges of [{ quantity: '1.000' }, { stockSign: -1 }, { deliveredSign: 1 }, { itemId: unitItem.id, unit: 'UN', quantity: '2.000' }]) {
        await rejectsConstraint(async () => {
          await decide(InventoryCount, c.id, 'authorized'); await adjustment(c, {}, lineChanges); await flush();
        }, '23514', /authorized count/);
      }
      // Either insertion order works inside one transaction; the adjustment is not valid in isolation.
      const m = await adjustment(c);
      await decide(InventoryCount, c.id, 'authorized');
      await flush();
      const read = await repo(InventoryMovement).findOneOrFail({ where: { id: m.id }, relations: { count: true } });
      assert.equal(read.count.status, 'authorized');
      const l = await repo(InventoryMovementLine).findOneByOrFail({ movementId: m.id });
      assert.deepEqual([l.quantity, l.stockDelta, l.deliveredDelta], ['2.500', '2.500', '0.000']);
      await rejectsConstraint(() => header({ type: 'ajuste_conteo', supplierId: null, documentNumber: null, countId: c.id }), '23505');
      await rejectsConstraint(() => decide(InventoryCount, c.id, 'authorized'), '23514', /pending/);
      const negative = await count({ countedQuantity: '8.750' });
      await decide(InventoryCount, negative.id, 'authorized');
      const negativeMovement = await adjustment(negative); await flush();
      assert.equal((await repo(InventoryMovementLine).findOneByOrFail({ movementId: negativeMovement.id })).stockDelta, '-1.250');
    });

    await t.test('idempotency keys, successful statuses, SHA-256 hashes and target xor are constrained', async () => {
      const fields = { actorId: account.id, key: randomUUID(), operation: 'POST /api/inventory/movements',
        requestHash: 'b'.repeat(64), httpStatus: 201, responseBody: { id: original.id }, movementId: original.id };
      await repo(InventoryIdempotency).insert(fields);
      await rejectsConstraint(() => repo(InventoryIdempotency).insert(fields), '23505');
      for (const change of [{ httpStatus: 400 }, { requestHash: 'bad' }, { requestHash: 'A'.repeat(64) },
        { operation: 'GET /api/inventory/movements' }, { movementId: null }, { responseBody: null }]) {
        await rejectsConstraint(() => repo(InventoryIdempotency).insert({ ...fields, key: randomUUID(), ...change }), change.responseBody === null ? '23502' : '23514');
      }
      const c = await count();
      await rejectsConstraint(() => repo(InventoryIdempotency).insert({ ...fields, key: randomUUID(), countId: c.id }));
      await repo(InventoryIdempotency).insert({ ...fields, key: randomUUID(), movementId: null, countId: c.id, httpStatus: 200 });
      await flush();
    });

    await t.test('down removes populated inventory tables and trigger functions; both migrations can run again', async () => {
      await count(); await request(original.id); await flush();
      await new AddItemFicha1796601600000().down(runner);
      await supplierMigration.down(runner);
      await new AddJobsAssignmentsAgenda1796428800000().down(runner);
      await new CreateJobCosting1796083200000().down(runner);
      await filesMigration.down(runner);
      await inventoryMigration.down(runner);
      await catalogsMigration.down(runner);
      for (const entity of inventoryEntities) {
        const [{ table_name }] = await runner.query('SELECT to_regclass($1) AS table_name', [`public.${db.getMetadata(entity).tableName}`]);
        assert.equal(table_name, null);
      }
      const functions = await runner.query(`
        SELECT proname FROM pg_proc WHERE pronamespace='public'::regnamespace AND proname LIKE 'inventory_%'
      `);
      assert.deepEqual(functions, []);
      await catalogsMigration.up(runner); await inventoryMigration.up(runner); await filesMigration.up(runner);
      await new FileDeletionReason1795996800000().up(runner);
      await new CreateJobCosting1796083200000().up(runner);
      await new AddJobsAssignmentsAgenda1796428800000().up(runner);
      await supplierMigration.up(runner);
      await new AddItemFicha1796601600000().up(runner);
      for (const entity of inventoryEntities) assert.equal(await repo(entity).count(), 0);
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
