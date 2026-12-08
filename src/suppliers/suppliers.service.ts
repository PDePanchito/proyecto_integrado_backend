import { Injectable } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { type EntityManager, QueryFailedError } from 'typeorm';
import { supplierAuditTextFields, type SupplierAuditChange } from '../audit/audit-event';
import { AuditOutboxService } from '../audit/audit-outbox.service';
import { Account } from '../auth/account.entity';
import { activeSession } from '../auth/active-session';
import { AuthError } from '../auth/auth.error';
import { AuthService } from '../auth/auth.service';
import type { SessionIdentity } from '../auth/session-token';
import { requireContact } from '../clients/client-input';
import { DatabaseService } from '../database/database.service';
import { literalLike } from '../http/literal-like';
import { Party } from '../parties/party.entity';
import { normalizeRutSearch } from '../parties/rut-input';
import { bankAccountColumns, type BankAccount, readBankAccount, sameBankAccount } from './supplier-bank-account';
import { createSupplierInput, duplicates, patchSupplierInput, suppliersQueryInput } from './supplier-input';
import { supplierView } from './supplier-view';
import { Supplier } from './supplier.entity';
import { SuppliersError } from './suppliers.error';

type Operation = 'read' | 'create' | 'patch';
type View = ReturnType<typeof supplierView>;

function permissions(role: string, operation: Operation, body?: unknown) {
  if (role === 'finance') return;
  if (operation === 'read' && (role === 'management' || role === 'warehouse')) return;
  if (role !== 'management' || operation !== 'patch') throw new AuthError('FORBIDDEN');
  if (body && typeof body === 'object' && !Array.isArray(body)
    && Object.keys(body).some(key => key !== 'version' && key !== 'contact')) throw new AuthError('FORBIDDEN');
}

const readsBankData = (role: string) => role === 'finance';

function supplierId(raw: string) {
  if (!/^[1-9]\d{0,9}$/.test(raw) || Number(raw) > 2147483647) throw new AuthError('NOT_FOUND');
  return Number(raw);
}

function fichaFields(value: {
  contact: { name: string; email?: string | null; phone?: string | null }; paymentDays: number; paymentTerms?: string | null;
}) {
  return {
    contactName: value.contact.name, contactEmail: value.contact.email ?? null, contactPhone: value.contact.phone ?? null,
    paymentDays: value.paymentDays, paymentTerms: value.paymentTerms ?? null,
  };
}

function mapUnique(error: unknown): never {
  if (error instanceof QueryFailedError) {
    const driver = error.driverError as { code?: string; constraint?: string };
    if (driver.code === '23505') {
      if (['parties_rut_key_unique', 'suppliers_party_id_key'].includes(driver.constraint ?? '')) duplicates(['rut']);
      if (driver.constraint === 'suppliers_supplier_code_key') duplicates(['supplierCode']);
    }
  }
  throw error;
}

@Injectable()
export class SuppliersService {
  constructor(private readonly database: DatabaseService, private readonly auth: AuthService,
    private readonly outbox: AuditOutboxService) {}

  private async authorize(identity: SessionIdentity | null, operation: Operation, body?: unknown) {
    const { user } = await this.auth.session(identity, false);
    permissions(user.role, operation, body);
    // AuthService rejects null; keep the narrowed identity for transactional revalidation.
    if (!identity) throw new AuthError('SESSION_REQUIRED');
    return { identity, role: user.role };
  }

  private async revalidate(manager: EntityManager, identity: SessionIdentity, operation: Operation, body?: unknown) {
    const account = await manager.findOne(Account, { where: { id: identity.accountId }, lock: { mode: 'pessimistic_read' } });
    const { user } = await activeSession(manager, identity, account, false);
    permissions(user.role, operation, body);
    return user;
  }

  async list(identity: SessionIdentity | null, query: unknown) {
    await this.authorize(identity, 'read');
    const { limit, offset, q, isActive } = suppliersQueryInput(query);
    const db = await this.database.get();
    return db.transaction('REPEATABLE READ', async manager => {
      const qb = manager.createQueryBuilder(Supplier, 's').innerJoinAndSelect('s.party', 'p');
      if (q) qb.andWhere('(p.legal_name ILIKE :q OR p.rut_key ILIKE :rutQ OR s.supplier_code ILIKE :q)', {
        q: literalLike(q), rutQ: literalLike(normalizeRutSearch(q)),
      });
      if (isActive !== undefined) qb.andWhere('s.is_active = :isActive', { isActive });
      const [rows, total] = await qb.orderBy('p.legal_name', 'ASC').addOrderBy('s.id', 'ASC').take(limit).skip(offset).getManyAndCount();
      return { items: rows.map(row => supplierView(row)), total, limit, offset };
    });
  }

  async get(identity: SessionIdentity | null, rawId: string) {
    const { role } = await this.authorize(identity, 'read');
    const db = await this.database.get();
    const row = await db.manager.findOne(Supplier, { where: { id: supplierId(rawId) }, relations: { party: true } });
    if (!row) throw new AuthError('NOT_FOUND');
    return supplierView(row, row.party, readsBankData(role) ? { account: readBankAccount(row) } : undefined);
  }

  async create(identity: SessionIdentity | null, body: unknown) {
    const { identity: actor } = await this.authorize(identity, 'create');
    const input = createSupplierInput(body);
    const db = await this.database.get();
    try {
      return await db.transaction(async manager => {
        // DO NOTHING handles a concurrent same-RUT insert without aborting this transaction.
        await manager.query(`INSERT INTO public.parties (rut, legal_name, business_line) VALUES ($1, $2, $3)
          ON CONFLICT ON CONSTRAINT parties_rut_key_unique DO NOTHING`, [input.rut, input.legalName, input.businessLine]);
        const party = await manager.findOneOrFail(Party, { where: { rutKey: input.rut }, lock: { mode: 'pessimistic_write' } });
        await this.revalidate(manager, actor, 'create');
        const inUse: ('rut' | 'supplierCode')[] = [];
        if (await manager.existsBy(Supplier, { partyId: party.id })) inUse.push('rut');
        if (await manager.existsBy(Supplier, { supplierCode: input.supplierCode })) inUse.push('supplierCode');
        if (inUse.length) duplicates(inUse);
        const account = input.bankAccount ?? null;
        const row = await manager.save(Supplier, manager.create(Supplier, {
          partyId: party.id, supplierCode: input.supplierCode,
          ...fichaFields(input),
          ...bankAccountColumns(party.id, account),
        }));
        const view = supplierView(row, party, { account });
        await this.insertOutboxEvent(manager, actor.accountId, null, view, false);
        return view;
      });
    } catch (error) { mapUnique(error); }
  }

  private async lock(manager: EntityManager, id: number) {
    const snapshot = await manager.findOneBy(Supplier, { id });
    if (!snapshot) return null;
    // Shared identity is always locked before its supplier ficha, as in the clients module.
    const party = await manager.findOneOrFail(Party, { where: { id: snapshot.partyId }, lock: { mode: 'pessimistic_write' } });
    const row = await manager.findOneOrFail(Supplier, { where: { id }, lock: { mode: 'pessimistic_write' } });
    return { row, party };
  }

  async patch(identity: SessionIdentity | null, rawId: string, body: unknown) {
    const { identity: actor } = await this.authorize(identity, 'patch', body);
    const id = supplierId(rawId);
    const input = patchSupplierInput(body);
    const db = await this.database.get();
    try {
      return await db.transaction(async manager => {
        const locked = await this.lock(manager, id);
        const user = await this.revalidate(manager, actor, 'patch', body);
        if (!locked) throw new AuthError('NOT_FOUND');
        const { row, party } = locked;
        if (input.version !== row.version) throw new SuppliersError('VERSION_CONFLICT');
        const showBank = readsBankData(user.role);
        const bankBefore = showBank ? readBankAccount(row) : null;
        const bankAfter: BankAccount | null = input.bankAccount === undefined ? bankBefore : input.bankAccount;
        const bankChanged = input.bankAccount !== undefined && !sameBankAccount(bankBefore, bankAfter);
        const before = supplierView(row, party);
        const next = {
          ...before, rut: input.rut ?? before.rut, legalName: input.legalName ?? before.legalName,
          businessLine: input.businessLine ?? before.businessLine, contact: { ...before.contact, ...input.contact },
          paymentDays: input.paymentDays ?? before.paymentDays,
          paymentTerms: input.paymentTerms === undefined ? before.paymentTerms : input.paymentTerms,
          isActive: input.isActive ?? before.isActive,
        };
        requireContact(next.contact);
        if (JSON.stringify(before) === JSON.stringify(next) && !bankChanged) {
          return supplierView(row, party, showBank ? { account: bankBefore } : undefined);
        }
        if (next.rut !== before.rut || next.legalName !== before.legalName || next.businessLine !== before.businessLine) {
          await manager.update(Party, party.id, {
            rut: next.rut, legalName: next.legalName, businessLine: next.businessLine, updatedAt: () => 'clock_timestamp()',
          });
          // A stale client form must not overwrite an identity change made from the supplier ficha.
          await manager.query(`UPDATE public.clients SET version = version + 1, updated_at = clock_timestamp()
            WHERE party_id = $1 AND deleted_at IS NULL`, [party.id]);
        }
        await manager.update(Supplier, row.id, {
          ...fichaFields(next), isActive: next.isActive, ...(bankChanged && bankAccountColumns(party.id, bankAfter)),
          version: row.version + 1, updatedAt: () => 'clock_timestamp()',
        });
        const saved = await manager.findOneOrFail(Supplier, { where: { id }, relations: { party: true } });
        const after = supplierView(saved);
        await this.insertOutboxEvent(manager, actor.accountId, before, after, bankChanged);
        return supplierView(saved, saved.party, showBank ? { account: bankAfter } : undefined);
      });
    } catch (error) { mapUnique(error); }
  }

  private async insertOutboxEvent(manager: EntityManager, actorId: number,
    before: View | null, after: View, bankAccountChanged: boolean): Promise<void> {
    const event = {
      eventId: randomUUID(), occurredAt: new Date(), actor: { kind: 'user' as const, userId: actorId },
      module: 'suppliers' as const, entity: 'supplier' as const, recordId: after.id, outcome: 'success' as const,
    };
    if (!before) {
      await this.outbox.insert(manager, { ...event, action: 'supplier.create', details: { partyId: after.partyId, version: after.version } });
      return;
    }
    const leaf = (value: View, field: string) => {
      const [parent, child] = field.split('.');
      return child ? Reflect.get(Reflect.get(value, parent), child) : Reflect.get(value, parent);
    };
    const changes = [...supplierAuditTextFields, 'paymentDays', 'isActive']
      .map(field => ({ field, before: leaf(before, field), after: leaf(after, field) }) as SupplierAuditChange)
      .filter(change => change.before !== change.after);
    const transition = { partyId: after.partyId, versionBefore: before.version, versionAfter: after.version };
    if (!bankAccountChanged && changes.every(change => change.field.startsWith('contact.'))) {
      await this.outbox.insert(manager, { ...event, action: 'supplier.contact.update', details: { ...transition, changes } });
    } else {
      await this.outbox.insert(manager, { ...event, action: 'supplier.update', details: { ...transition, changes, bankAccountChanged } });
    }
  }
}
