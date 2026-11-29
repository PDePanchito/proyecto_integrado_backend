import { Injectable } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { QueryFailedError } from 'typeorm';
import { AuditOutboxService } from '../audit/audit-outbox.service';
import type { SessionIdentity } from '../auth/session-token';
import { DatabaseService } from '../database/database.service';
import { RequestValidationError } from '../http/request-validation.error';
import { CostingAccessService } from './costing-access.service';
import { CostingError } from './costing.error';
import { createLaborRateInput, laborRatesQueryInput } from './costing-input';
import { LaborRate } from './labor-rate.entity';
import { laborRateColumns, type LaborRateView } from './costing-view';

@Injectable()
export class LaborRatesService {
  constructor(private readonly database: DatabaseService, private readonly access: CostingAccessService,
    private readonly outbox: AuditOutboxService) {}

  async list(identity: SessionIdentity | null, query: unknown) {
    await this.access.authorize(identity);
    const { limit, offset } = laborRatesQueryInput(query);
    const db = await this.database.get();
    return db.transaction('REPEATABLE READ', async manager => {
      const items = await manager.query<LaborRateView[]>(`SELECT ${laborRateColumns} FROM public.labor_rates
        ORDER BY effective_from DESC LIMIT $1 OFFSET $2`, [limit, offset]);
      const total = await manager.count(LaborRate);
      return { items, total, limit, offset };
    });
  }

  async create(identity: SessionIdentity | null, body: unknown) {
    const actor = await this.access.authorize(identity);
    const input = createLaborRateInput(body);
    const db = await this.database.get();
    try {
      return await db.transaction(async manager => {
        // Dedicated transaction lock: sample DB time only after any concurrent rate creation commits.
        await manager.query('SELECT pg_advisory_xact_lock(1796083200, 1)');
        await this.access.revalidate(manager, actor);
        const [existing] = await manager.query<{ conflict: boolean }[]>(`SELECT EXISTS
          (SELECT 1 FROM public.labor_rates WHERE effective_from=$1::timestamptz) AS conflict`, [input.effectiveFrom ?? null]);
        if (existing.conflict) throw new CostingError('LABOR_RATE_EFFECTIVE_FROM_CONFLICT');
        // Use one database instant for immediate effective_from and created_at, preserving microseconds.
        const [row] = await manager.query<{ id: number }[]>(`WITH instant AS MATERIALIZED (SELECT clock_timestamp() AS now)
          INSERT INTO public.labor_rates (hourly_rate, effective_from, created_by, created_at, reason)
          SELECT $1::numeric, COALESCE($2::timestamptz, now), $3, now, $4 FROM instant
          WHERE $2::timestamptz IS NULL OR $2::timestamptz >= now RETURNING id`, [input.hourlyRate, input.effectiveFrom ?? null, actor.accountId, input.reason]);
        if (!row) throw new RequestValidationError([{ field: 'effectiveFrom', code: 'OUT_OF_RANGE' }]);
        const [result] = await manager.query<LaborRateView[]>(`SELECT ${laborRateColumns} FROM public.labor_rates WHERE id=$1`, [row.id]);
        await this.outbox.insert(manager, {
          eventId: randomUUID(), occurredAt: new Date(), actor: { kind: 'user', userId: actor.accountId },
          module: 'costing', action: 'labor_rate.create', entity: 'labor_rate', recordId: row.id, outcome: 'success', details: {},
        });
        return result;
      });
    } catch (error) {
      if (error instanceof QueryFailedError) {
        const driver = error.driverError as { code?: string; constraint?: string };
        if (driver.code === '23505' && driver.constraint === 'labor_rates_effective_from_key') {
          throw new CostingError('LABOR_RATE_EFFECTIVE_FROM_CONFLICT');
        }
      }
      throw error;
    }
  }
}
