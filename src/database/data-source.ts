import 'reflect-metadata';
import { DataSource } from 'typeorm';
import { Warehouse } from '../warehouses/warehouse.entity';
import { CreateWarehouses1794614400000 } from './migrations/1794614400000-create-warehouses';

export function createPostgresDataSource(url: string): DataSource {
  if (!url.trim()) {
    throw new Error('A PostgreSQL connection URL is required.');
  }

  return new DataSource({
    type: 'postgres',
    url,
    schema: 'public',
    entities: [Warehouse],
    migrations: [CreateWarehouses1794614400000],
    synchronize: false,
    migrationsRun: false,
  });
}
