import 'reflect-metadata';
import { DataSource } from 'typeorm';
import { Account } from '../auth/account.entity';
import { AuthSession } from '../auth/session.entity';
import { Client } from '../clients/client.entity';
import { Party } from '../parties/party.entity';
import { Warehouse } from '../warehouses/warehouse.entity';
import { CreateWarehouses1794614400000 } from './migrations/1794614400000-create-warehouses';
import { CreateAccountsAndSessions1794787200000 } from './migrations/1794787200000-create-accounts-and-sessions';
import { AuthTransitions1794873600000 } from './migrations/1794873600000-auth-transitions';
import { AccountDeactivationEvents1794960000000 } from './migrations/1794960000000-account-deactivation-events';
import { CreatePartiesAndClients1795651200000 } from './migrations/1795651200000-create-parties-and-clients';

export function createPostgresDataSource(url: string): DataSource {
  if (!url.trim()) {
    throw new Error('A PostgreSQL connection URL is required.');
  }

  return new DataSource({
    type: 'postgres',
    url,
    schema: 'public',
    entities: [Warehouse, Account, AuthSession, Party, Client],
    migrations: [
      CreateWarehouses1794614400000, CreateAccountsAndSessions1794787200000,
      AuthTransitions1794873600000, AccountDeactivationEvents1794960000000,
      CreatePartiesAndClients1795651200000,
    ],
    synchronize: false,
    migrationsRun: false,
  });
}
