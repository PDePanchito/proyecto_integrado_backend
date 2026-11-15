import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';
import { createPostgresDataSource } from '../../dist/database/data-source.js';
import { Warehouse } from '../../dist/warehouses/warehouse.entity.js';

test('a warehouse persists across connections and a migration rerun', async (t) => {
  const url = process.env.TEST_DATABASE_URL;
  assert.ok(url, 'Set TEST_DATABASE_URL to a dedicated PostgreSQL test database.');

  const writer = await createPostgresDataSource(url).initialize();
  const name = `Test warehouse ${randomUUID()}`;
  let id;
  try {
    await writer.runMigrations();
    const saved = await writer.getRepository(Warehouse).save({ name });
    id = saved.id;
    assert.ok(Number.isInteger(id));
  } finally {
    await writer.destroy();
  }

  const reader = await createPostgresDataSource(url).initialize();
  const warehouses = reader.getRepository(Warehouse);
  t.after(async () => {
    try {
      await warehouses.delete(id);
    } finally {
      await reader.destroy();
    }
  });

  assert.deepEqual(await reader.runMigrations(), []);
  const saved = await warehouses.findOneByOrFail({ id });
  assert.equal(saved.name, name);

  for (const [invalidName, code] of [[null, '23502'], [' \t\n', '23514']]) {
    await assert.rejects(
      warehouses.insert({ name: invalidName }),
      (error) => error.driverError?.code === code,
    );
  }
});
