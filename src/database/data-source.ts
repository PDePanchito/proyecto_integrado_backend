import 'reflect-metadata';
import { DataSource } from 'typeorm';
import { Account } from '../auth/account.entity';
import { AuthSession } from '../auth/session.entity';
import { Warehouse } from '../warehouses/warehouse.entity';
import { CreateWarehouses1794614400000 } from './migrations/1794614400000-create-warehouses';
import { CreateAccountsAndSessions1794787200000 } from './migrations/1794787200000-create-accounts-and-sessions';
import { AuthTransitions1794873600000 } from './migrations/1794873600000-auth-transitions';

export function createPostgresDataSource(url: string): DataSource {
  if (!url.trim()) {
    throw new Error('A PostgreSQL connection URL is required.');
  }

  return new DataSource({
    type: 'postgres',
    url,
    schema: 'public',
    entities: [Warehouse, Account, AuthSession],
    migrations: [CreateWarehouses1794614400000, CreateAccountsAndSessions1794787200000, AuthTransitions1794873600000],
    synchronize: false,
    migrationsRun: false,
  });
}
