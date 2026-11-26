import type { EntityManager } from 'typeorm';
import { AuthError } from '../auth/auth.error';
import { Client } from './client.entity';
import { ClientsError } from './clients.error';

// D3 must call this within its reference mutation transaction, keeping the lock through commit.
export async function requireActiveClient(manager: EntityManager, clientId: number): Promise<Client> {
  const client = await manager.findOne(Client, { where: { id: clientId }, lock: { mode: 'pessimistic_write' } });
  if (!client || client.deletedAt) throw new AuthError('NOT_FOUND');
  return client;
}

const quote = (identifier: string) => `"${identifier.replace(/"/g, '""')}"`;
type IncomingForeignKey = { schema_name: string; table_name: string; source_columns: string[]; target_columns: string[] };

export class ClientRelations {
  static async assertUnused(manager: EntityManager, clientId: number) {
    const foreignKeys: IncomingForeignKey[] = await manager.query(`
      SELECT ns.nspname AS schema_name, rel.relname AS table_name,
        array_agg(src.attname::text ORDER BY col.ordinality) AS source_columns,
        array_agg(dst.attname::text ORDER BY col.ordinality) AS target_columns
      FROM pg_catalog.pg_constraint fk
      JOIN pg_catalog.pg_class rel ON rel.oid = fk.conrelid
      JOIN pg_catalog.pg_namespace ns ON ns.oid = rel.relnamespace
      CROSS JOIN LATERAL unnest(fk.conkey, fk.confkey) WITH ORDINALITY col(src_num, dst_num, ordinality)
      JOIN pg_catalog.pg_attribute src ON src.attrelid = fk.conrelid AND src.attnum = col.src_num
      JOIN pg_catalog.pg_attribute dst ON dst.attrelid = fk.confrelid AND dst.attnum = col.dst_num
      WHERE fk.contype = 'f' AND fk.confrelid = 'public.clients'::regclass
      GROUP BY fk.oid, ns.nspname, rel.relname
    `);
    for (const fk of foreignKeys) {
      const mapping = fk.source_columns.map((column, i) => `r.${quote(column)} = c.${quote(fk.target_columns[i])}`).join(' AND ');
      // Identifiers come only from the catalog and are quoted; the client id remains a bound parameter.
      const rows = await manager.query(`SELECT 1 FROM ${quote(fk.schema_name)}.${quote(fk.table_name)} r
        JOIN public.clients c ON ${mapping} WHERE c.id = $1 LIMIT 1`, [clientId]);
      if (rows.length) throw new ClientsError('CLIENT_IN_USE');
    }
  }
}
