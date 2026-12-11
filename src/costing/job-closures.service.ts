import { Inject, Injectable } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { AuditOutboxService } from '../audit/audit-outbox.service';
import { AuthError } from '../auth/auth.error';
import type { SessionIdentity } from '../auth/session-token';
import { DatabaseService } from '../database/database.service';
import { emptyQuery } from '../inventory/inventory-input';
import { Job } from '../jobs/job.entity';
import { CostingAccessService } from './costing-access.service';
import { CostingError, type JobCloseCondition } from './costing.error';
import { closeJobInput, closureSnapshotSchema, sheetClosureFactsSourceInput } from './costing-input';
import { SHEET_CLOSURE_FACTS_PORT, type SheetClosureFactsPort } from './costing-ports';
import { JobClosure } from './job-closure.entity';
import { jobClosureView } from './job-closure-view';
import { JobCostsService } from './job-costs.service';

@Injectable()
export class JobClosuresService {
  constructor(private readonly database: DatabaseService, private readonly access: CostingAccessService,
    private readonly costs: JobCostsService, private readonly outbox: AuditOutboxService,
    @Inject(SHEET_CLOSURE_FACTS_PORT) private readonly sheets: SheetClosureFactsPort) {}

  async close(identity: SessionIdentity | null, rawId: string, body: unknown, query: unknown) {
    const actor = await this.access.authorize(identity);
    if (!/^[1-9]\d{0,9}$/.test(rawId) || Number(rawId) > 2147483647) throw new AuthError('NOT_FOUND');
    closeJobInput(body);
    emptyQuery(query);
    const db = await this.database.get();
    return db.transaction(async manager => {
      await this.access.revalidate(manager, actor);
      const job = await manager.findOne(Job, { where: { id: Number(rawId) }, lock: { mode: 'pessimistic_write' } });
      await this.access.revalidate(manager, actor);
      if (!job) throw new AuthError('NOT_FOUND');
      if (job.status === 'finalizada') throw new CostingError('JOB_ALREADY_CLOSED');
      // D6 locks job -> sheet -> version. Read current facts only after this job lock,
      // without locking sheets/files. Inventory takes movement -> request -> job;
      // do not lock movements/requests after the job either.
      const facts = sheetClosureFactsSourceInput(await this.sheets.facts(job.id, manager));
      const costs = await this.costs.current(manager, job);
      const [checks] = await manager.query<{ positiveLabor: boolean; positiveMaterials: boolean; pendingReversals: boolean }[]>(`
        SELECT $1::numeric > 0 AS "positiveLabor", $2::numeric > 0 AS "positiveMaterials",
          EXISTS (SELECT 1 FROM public.inventory_reversal_requests r
            JOIN public.inventory_movements m ON m.id=r.movement_id
            WHERE m.job_id=$3 AND r.status='pending') AS "pendingReversals"`,
      [costs.labor.amount, costs.materials.amount, job.id]);
      const conditions: JobCloseCondition[] = [];
      if (facts.status === 'unavailable') conditions.push('SHEET_FACTS_UNAVAILABLE');
      else {
        if (!facts.data.approvedSignedCount) conditions.push('NO_APPROVED_SIGNED_SHEET');
        if (facts.data.pendingCount) conditions.push('PENDING_SHEETS');
        if (facts.data.observedCount) conditions.push('OBSERVED_SHEETS');
      }
      if (costs.labor.status === 'unavailable') conditions.push('LABOR_UNAVAILABLE');
      else if (!checks.positiveLabor) conditions.push('NON_POSITIVE_LABOR_COST');
      if (!checks.positiveMaterials) conditions.push('NON_POSITIVE_MATERIAL_COST');
      if (checks.pendingReversals) conditions.push('PENDING_INVENTORY_REVERSALS');
      await this.access.revalidate(manager, actor);
      if (conditions.length) throw new CostingError('JOB_CLOSE_CONDITIONS', conditions);
      // The strict persisted version contains totals/detail only; no signatures or personal data.
      const materials = { amount: costs.materials.amount, movementCount: costs.materials.movementCount, items: costs.materials.items };
      const labor = { hours: costs.labor.hours, amount: costs.labor.amount, contributions: costs.labor.contributions };
      const snapshot = closureSnapshotSchema.parse({ schemaVersion: 1, materials, labor,
        budget: costs.budget, realCost: costs.realCost.amount,
        sheetFacts: facts.status === 'available' ? facts.data : null });
      await manager.insert(JobClosure, { jobId: job.id, closedBy: actor.accountId, snapshot });
      await manager.update(Job, job.id, { status: 'finalizada' });
      await this.outbox.insert(manager, {
        eventId: randomUUID(), occurredAt: new Date(), actor: { kind: 'user', userId: actor.accountId },
        module: 'costing', action: 'job.close', entity: 'job', recordId: job.id, outcome: 'success',
        details: { status: 'finalizada', snapshotVersion: 1 },
      });
      return { jobId: job.id, status: 'finalizada', ...await jobClosureView(manager, job.id) };
    });
  }
}
