import { Inject, Injectable } from '@nestjs/common';
import type { EntityManager } from 'typeorm';
import { AuthError } from '../auth/auth.error';
import type { SessionIdentity } from '../auth/session-token';
import { DatabaseService } from '../database/database.service';
import { emptyQuery } from '../inventory/inventory-input';
import { Job } from '../jobs/job.entity';
import { CostingAccessService } from './costing-access.service';
import {
  approvedLaborSourceInput, approvedBudgetSourceInput, collectedAmountSourceInput, exportJobCostsQueryInput,
} from './costing-input';
import { APPROVED_LABOR_PORT, APPROVED_BUDGET_PORT, COLLECTED_AMOUNT_PORT,
  type ApprovedLaborPort, type ApprovedBudgetPort, type CollectedAmountPort } from './costing-ports';
import type { Materials, Labor, LaborContribution } from './costing-view';
import { jobClosureView } from './job-closure-view';

@Injectable()
export class JobCostsService {
  constructor(private readonly database: DatabaseService, private readonly access: CostingAccessService,
    @Inject(APPROVED_LABOR_PORT) private readonly approvedLabor: ApprovedLaborPort,
    @Inject(APPROVED_BUDGET_PORT) private readonly approvedBudget: ApprovedBudgetPort,
    @Inject(COLLECTED_AMOUNT_PORT) private readonly collectedAmount: CollectedAmountPort) {}

  async get(identity: SessionIdentity | null, rawId: string, query: unknown) {
    await this.access.authorize(identity);
    if (!/^[1-9]\d{0,9}$/.test(rawId) || Number(rawId) > 2147483647) throw new AuthError('NOT_FOUND');
    emptyQuery(query);
    const db = await this.database.get();
    return db.transaction('REPEATABLE READ', async manager => {
      const job = await manager.findOneBy(Job, { id: Number(rawId) });
      if (!job) throw new AuthError('NOT_FOUND');
      return { ...await this.current(manager, job), closure: await jobClosureView(manager, job.id) };
    });
  }

  /** Reads the live D12 costs snapshot together with job metadata for D14 export endpoints. */
  async getForExport(identity: SessionIdentity | null, rawId: string, query: unknown) {
    await this.access.authorize(identity);
    if (!/^[1-9]\d{0,9}$/.test(rawId) || Number(rawId) > 2147483647) throw new AuthError('NOT_FOUND');
    const format = exportJobCostsQueryInput(query);
    const db = await this.database.get();
    return db.transaction('REPEATABLE READ', async manager => {
      const job = await manager.findOneBy(Job, { id: Number(rawId) });
      if (!job) throw new AuthError('NOT_FOUND');
      return {
        format,
        job: { id: job.id, jobCode: job.jobCode, name: job.name, status: job.status },
        costs: await this.current(manager, job),
        queriedAt: new Date(),
      };
    });
  }

  // Shared computation: caller owns the transaction and (for closing) the job lock.
  async current(manager: EntityManager, job: Job) {
    const materials = await this.materials(manager, job.id);
    const labor = await this.labor(manager, job.id);
    const budgetSource = approvedBudgetSourceInput(await this.approvedBudget.total(job.id, manager));
    const collectedSource = collectedAmountSourceInput(await this.collectedAmount.total(job.id, manager));
    const [totals] = await manager.query<{
      known: string; real: string | null; budget: string | null; collected: string | null; margin: string | null;
    }[]>(`WITH totals AS (SELECT $1::numeric + COALESCE($2::numeric, 0) AS known,
        $1::numeric + $2::numeric AS real, $3::numeric(18,2) AS budget, $4::numeric(28,2) AS collected)
      SELECT known::text, real::text, budget::text, collected::text, (budget - real)::text AS margin FROM totals`,
    [materials.amount, labor.amount, budgetSource.status === 'available' ? budgetSource.data.amount : null,
      collectedSource.status === 'available' ? collectedSource.data.amount : null]);
    return {
      jobId: job.id, status: job.status, currency: 'CLP', materials, labor,
      budget: budgetSource.status === 'available' ? { status: 'available', ...budgetSource.data, amount: totals.budget }
        : { ...budgetSource, amount: null },
      realCost: { amount: totals.real, partial: totals.real === null, knownAmount: totals.known },
      estimatedMargin: { status: totals.margin === null ? 'unavailable' : 'available', amount: totals.margin },
      collected: collectedSource.status === 'available' ? { status: 'available', amount: totals.collected }
        : { ...collectedSource, amount: null },
    };
  }

  async materials(manager: EntityManager, jobId: number): Promise<Materials> {
    const [result] = await manager.query<Omit<Materials, 'status'>[]>(`WITH lines AS (
        SELECT l.*, m.type, m.id AS movement, original.type AS original_type
        FROM public.inventory_movements m JOIN public.inventory_movement_lines l ON l.movement_id = m.id
        LEFT JOIN public.inventory_movements original ON original.id = m.reverses_id WHERE m.job_id = $1
      ), items AS (
        SELECT item_id, unit,
          COALESCE(SUM(quantity) FILTER (WHERE type='egreso_obra'), 0.000) AS delivered_quantity,
          COALESCE(SUM(quantity * unit_cost) FILTER (WHERE type='egreso_obra'), 0.00000) AS delivered_amount,
          COALESCE(SUM(quantity) FILTER (WHERE type='devolucion_obra'), 0.000) AS returned_quantity,
          COALESCE(SUM(quantity * unit_cost) FILTER (WHERE type='devolucion_obra'), 0.00000) AS returned_amount,
          COALESCE(SUM(delivered_delta) FILTER (WHERE type='reversa' AND original_type='egreso_obra'), 0.000) AS reversed_delivered_quantity,
          COALESCE(SUM(delivered_delta * unit_cost) FILTER (WHERE type='reversa' AND original_type='egreso_obra'), 0.00000) AS reversed_delivered_amount,
          COALESCE(SUM(delivered_delta) FILTER (WHERE type='reversa' AND original_type='devolucion_obra'), 0.000) AS reversed_returned_quantity,
          COALESCE(SUM(delivered_delta * unit_cost) FILTER (WHERE type='reversa' AND original_type='devolucion_obra'), 0.00000) AS reversed_returned_amount,
          SUM(delivered_delta) AS net_quantity, SUM(delivered_delta * unit_cost) AS net_amount
        FROM lines GROUP BY item_id, unit
      ) SELECT COALESCE((SELECT SUM(net_amount) FROM items), 0.00000)::text AS amount,
        (SELECT COUNT(DISTINCT movement)::integer FROM lines) AS "movementCount",
        COALESCE((SELECT jsonb_agg(jsonb_build_object('itemId', item_id, 'unit', unit,
          'delivered', jsonb_build_object('quantity', delivered_quantity::text, 'amount', delivered_amount::text),
          'returned', jsonb_build_object('quantity', returned_quantity::text, 'amount', returned_amount::text),
          'reversedDeliveries', jsonb_build_object('quantityDelta', reversed_delivered_quantity::text, 'amountDelta', reversed_delivered_amount::text),
          'reversedReturns', jsonb_build_object('quantityDelta', reversed_returned_quantity::text, 'amountDelta', reversed_returned_amount::text),
          'netQuantity', net_quantity::text, 'netAmount', net_amount::text) ORDER BY item_id, unit) FROM items), '[]'::jsonb) AS items`, [jobId]);
    return { status: 'available', ...result };
  }

  async labor(manager: EntityManager, jobId: number): Promise<Labor> {
    const source = approvedLaborSourceInput(await this.approvedLabor.currentApproved(jobId, manager));
    const unavailable = (reason: 'NOT_INTEGRATED' | 'LABOR_RATE_NOT_CONFIGURED'): Labor =>
      ({ status: 'unavailable', reason, hours: null, amount: null, contributions: null });
    if (source.status === 'unavailable') return unavailable(source.reason);
    const [result] = await manager.query<{
      missing: boolean; hours: string; amount: string; contributions: LaborContribution[];
    }[]>(`WITH contributions AS (
        SELECT x.*, x.hours::numeric(18,3) AS h, r.id AS rate_id, r.hourly_rate,
          x.hours::numeric(18,3) * r.hourly_rate AS amount
        FROM jsonb_to_recordset($1::jsonb) AS x("sheetKey" text, "versionKey" text, "approvedAt" text, hours text)
        LEFT JOIN LATERAL (SELECT id, hourly_rate FROM public.labor_rates
          WHERE effective_from <= x."approvedAt"::timestamptz ORDER BY effective_from DESC LIMIT 1) r ON true
      ) SELECT COALESCE(bool_or(rate_id IS NULL), false) AS missing,
        COALESCE(SUM(h), 0.000)::text AS hours, COALESCE(SUM(amount), 0.00000)::text AS amount,
        COALESCE(jsonb_agg(jsonb_build_object('sheetKey', "sheetKey", 'versionKey', "versionKey", 'approvedAt', "approvedAt",
          'hours', h::text, 'rateId', rate_id, 'hourlyRate', hourly_rate::text, 'amount', amount::text)
          ORDER BY "sheetKey"), '[]'::jsonb) AS contributions FROM contributions`, [JSON.stringify(source.data)]);
    if (result.missing) return unavailable('LABOR_RATE_NOT_CONFIGURED');
    return { status: 'available', hours: result.hours, amount: result.amount, contributions: result.contributions };
  }
}
