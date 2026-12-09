import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';
import { createPostgresDataSource } from '../../dist/database/data-source.js';
import { AddItemFicha1796601600000 } from '../../dist/database/migrations/1796601600000-add-item-ficha.js';
import { Item } from '../../dist/items/item.entity.js';

test('item migration preserves populated legacy rows and supports down/up with zero prices', async () => {
  const url = process.env.TEST_DATABASE_URL;
  assert.ok(url && ['localhost', '127.0.0.1', '[::1]'].includes(new URL(url).hostname), 'Only disposable local PostgreSQL is permitted.');
  const db = await createPostgresDataSource(url).initialize();
  const runner = db.createQueryRunner();
  const migration = new AddItemFicha1796601600000();
  try {
    await db.runMigrations();
    await runner.startTransaction();
    await migration.down(runner);
    const itemCode = 'LEGACY-' + randomUUID().slice(0, 8).toUpperCase();
    const [legacy] = await runner.query(`INSERT INTO public.items (item_code,name,unit,current_list_price,minimum_stock,critical_stock)
      VALUES ($1,'Legacy Demo','UN',25.50,10,3) RETURNING *`, [itemCode]);
    await migration.up(runner);
    assert.deepEqual({ ...await runner.manager.findOneByOrFail(Item, { id: legacy.id }) }, {
      id: legacy.id, itemCode, name: 'Legacy Demo', unit: 'UN', currentListPrice: '25.50', minimumStock: '10.000',
      criticalStock: '3.000', isActive: true, location: null, description: null, version: 1,
    });
    // The original D4 code/threshold constraints already protect legacy data; no rewrites or new scans are needed.
    async function rejects(sql, values = []) {
      await runner.query('SAVEPOINT invalid_item');
      try { await assert.rejects(() => runner.query(sql, values), error => ['23514', '23505', '22003'].includes(error.driverError?.code)); }
      finally { await runner.query('ROLLBACK TO SAVEPOINT invalid_item'); await runner.query('RELEASE SAVEPOINT invalid_item'); }
    }
    for (const assignment of ["current_list_price=-1", "minimum_stock=-1", 'critical_stock=11',
      "current_list_price='NaN'::numeric", "current_list_price='Infinity'::numeric", 'minimum_stock=1000000000000000',
      "item_code='legacy-lower'", "location=' '", "description=repeat('a',501)", 'version=0']) {
      await rejects(`UPDATE public.items SET ${assignment} WHERE id=$1`, [legacy.id]);
    }
    await rejects(`INSERT INTO public.items (item_code,name,unit,current_list_price) VALUES ($1,'Duplicate Demo','UN',1)`, [itemCode]);
    await runner.query('UPDATE public.items SET current_list_price=0,location=$2,description=$3,version=2 WHERE id=$1',
      [legacy.id, 'A-01', 'Descripción']);
    await migration.down(runner);
    const [preserved] = await runner.query('SELECT * FROM public.items WHERE id=$1', [legacy.id]);
    assert.deepEqual(preserved, { ...legacy, current_list_price: '0.00' });
    // Old writes still obey >0 after down; the legacy zero row itself remains intact.
    await rejects('UPDATE public.items SET name=$2 WHERE id=$1', [legacy.id, 'Changed Demo']);
    await migration.up(runner);
    const restored = await runner.manager.findOneByOrFail(Item, { id: legacy.id });
    assert.equal(restored.currentListPrice, '0.00');
    assert.equal(restored.version, 1);
    assert.equal(restored.location, null);
    await runner.query('UPDATE public.items SET name=$2 WHERE id=$1', [legacy.id, 'Changed Demo']);
  } finally {
    if (runner.isTransactionActive) await runner.rollbackTransaction();
    await runner.release();
    await db.destroy();
  }
});
