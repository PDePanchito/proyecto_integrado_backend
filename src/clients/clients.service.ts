import { Injectable } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { type EntityManager, IsNull, QueryFailedError } from 'typeorm';
import { clientAuditFieldLimits, type ClientAuditField } from '../audit/audit-event';
import { AuditOutboxService } from '../audit/audit-outbox.service';
import { Account } from '../auth/account.entity';
import { activeSession } from '../auth/active-session';
import { AuthError } from '../auth/auth.error';
import { AuthService } from '../auth/auth.service';
import type { SessionIdentity } from '../auth/session-token';
import { DatabaseService } from '../database/database.service';
import { literalLike } from '../http/literal-like';
import { Party } from '../parties/party.entity';
import { normalizeRutSearch } from '../parties/rut-input';
import { Client } from './client.entity';
import { createClientInput, patchClientInput, deleteClientInput, clientsQueryInput, duplicateRut, requireContact } from './client-input';
import { ClientRelations } from './client-relations';
import { clientView } from './client-view';
import { ClientsError } from './clients.error';

type Operation = 'read' | 'create' | 'patch' | 'delete';
type View = ReturnType<typeof clientView>;

function permissions(role: string, operation: Operation, body?: unknown) {
  if (role === 'finance') return;
  if (role !== 'management' || operation === 'create' || operation === 'delete') throw new AuthError('FORBIDDEN');
  if (operation === 'patch' && body && typeof body === 'object' && !Array.isArray(body)
    && Object.keys(body).some(key => key !== 'version' && key !== 'contact')) throw new AuthError('FORBIDDEN');
}

function clientId(raw: string) {
  if (!/^[1-9]\d{0,9}$/.test(raw) || Number(raw) > 2147483647) throw new AuthError('NOT_FOUND');
  return Number(raw);
}

function fichaFields(value: Pick<View, 'address' | 'contact' | 'representative' | 'paymentTerms'>) {
  return {
    addressLine: value.address.line, addressCommune: value.address.commune, addressRegion: value.address.region,
    addressPostalCode: value.address.postalCode ?? null,
    contactName: value.contact.name, contactEmail: value.contact.email ?? null, contactPhone: value.contact.phone ?? null,
    representativeName: value.representative?.name ?? null, representativeRut: value.representative?.rut ?? null,
    paymentTerms: value.paymentTerms ?? null,
  };
}

function mapUnique(error: unknown): never {
  if (error instanceof QueryFailedError) {
    const driver = error.driverError as { code?: string; constraint?: string };
    if (driver.code === '23505' && ['parties_rut_key_unique', 'clients_party_id_unique'].includes(driver.constraint ?? '')) {
      duplicateRut();
    }
  }
  throw error;
}

@Injectable()
export class ClientsService {
  constructor(private readonly database: DatabaseService, private readonly auth: AuthService,
    private readonly outbox: AuditOutboxService) {}

  private async authorize(identity: SessionIdentity | null, operation: Operation, body?: unknown) {
    const { user } = await this.auth.session(identity, false);
    permissions(user.role, operation, body);
    // AuthService rejects null; keep the narrowed identity for transactional revalidation.
    if (!identity) throw new AuthError('SESSION_REQUIRED');
    return identity;
  }

  private async revalidate(manager: EntityManager, identity: SessionIdentity, operation: Operation, body?: unknown) {
    const account = await manager.findOne(Account, { where: { id: identity.accountId }, lock: { mode: 'pessimistic_read' } });
    const { user } = await activeSession(manager, identity, account, false);
    permissions(user.role, operation, body);
    return user;
  }

  async list(identity: SessionIdentity | null, query: unknown) {
    await this.authorize(identity, 'read');
    const { limit, offset, q } = clientsQueryInput(query);
    const db = await this.database.get();
    return db.transaction('REPEATABLE READ', async manager => {
      const qb = manager.createQueryBuilder(Client, 'c').innerJoinAndSelect('c.party', 'p').where('c.deleted_at IS NULL');
      if (q) qb.andWhere('(p.legal_name ILIKE :q OR p.rut_key ILIKE :rutQ)', {
        q: literalLike(q), rutQ: literalLike(normalizeRutSearch(q)),
      });
      const [rows, total] = await qb.orderBy('p.legal_name', 'ASC').addOrderBy('c.id', 'ASC').take(limit).skip(offset).getManyAndCount();
      return { items: rows.map(row => clientView(row)), total, limit, offset };
    });
  }

  async get(identity: SessionIdentity | null, rawId: string) {
    await this.authorize(identity, 'read');
    const db = await this.database.get();
    const row = await db.manager.findOne(Client, {
      where: { id: clientId(rawId), deletedAt: IsNull() }, relations: { party: true },
    });
    if (!row) throw new AuthError('NOT_FOUND');
    return clientView(row);
  }

  async create(identity: SessionIdentity | null, body: unknown) {
    const actor = await this.authorize(identity, 'create');
    const input = createClientInput(body);
    const db = await this.database.get();
    try {
      return await db.transaction(async manager => {
        // DO NOTHING handles a concurrent same-RUT insert without aborting this transaction.
        await manager.query(`INSERT INTO public.parties (rut, legal_name, business_line) VALUES ($1, $2, $3)
          ON CONFLICT ON CONSTRAINT parties_rut_key_unique DO NOTHING`, [input.rut, input.legalName, input.businessLine]);
        const party = await manager.findOneOrFail(Party, { where: { rutKey: input.rut }, lock: { mode: 'pessimistic_write' } });
        await this.revalidate(manager, actor, 'create');
        if (await manager.existsBy(Client, { partyId: party.id })) duplicateRut();
        const row = await manager.save(Client, manager.create(Client, {
          partyId: party.id,
          ...fichaFields({ ...input, address: { ...input.address, postalCode: input.address.postalCode ?? null },
            contact: { ...input.contact, email: input.contact.email ?? null, phone: input.contact.phone ?? null },
            representative: input.representative ? { ...input.representative, rut: input.representative.rut ?? null } : null,
            paymentTerms: input.paymentTerms ?? null }),
        }));
        const view = clientView(row, party);
        await this.insertOutboxEvent(manager, actor.accountId, null, view);
        return view;
      });
    } catch (error) { mapUnique(error); }
  }

  private async lock(manager: EntityManager, id: number) {
    const snapshot = await manager.findOneBy(Client, { id });
    if (!snapshot) return null;
    // Shared identity is always locked before its client ficha.
    const party = await manager.findOneOrFail(Party, { where: { id: snapshot.partyId }, lock: { mode: 'pessimistic_write' } });
    const row = await manager.findOneOrFail(Client, { where: { id }, lock: { mode: 'pessimistic_write' } });
    return { row, party };
  }

  async patch(identity: SessionIdentity | null, rawId: string, body: unknown) {
    const actor = await this.authorize(identity, 'patch', body);
    const id = clientId(rawId);
    const input = patchClientInput(body);
    const db = await this.database.get();
    try {
      return await db.transaction(async manager => {
        const locked = await this.lock(manager, id);
        await this.revalidate(manager, actor, 'patch', body);
        if (!locked || locked.row.deletedAt) throw new AuthError('NOT_FOUND');
        const { row, party } = locked;
        if (input.version !== row.version) throw new ClientsError('VERSION_CONFLICT');
        const before = clientView(row, party);
        const next = { ...before, ...input,
          address: { ...before.address, ...input.address }, contact: { ...before.contact, ...input.contact },
          representative: input.representative === undefined ? before.representative
            : input.representative === null ? null : { ...input.representative, rut: input.representative.rut ?? null },
        };
        requireContact(next.contact);
        if (JSON.stringify(before) === JSON.stringify(next)) return before;
        if (next.rut !== before.rut || next.legalName !== before.legalName || next.businessLine !== before.businessLine) {
          await manager.update(Party, party.id, {
            rut: next.rut, legalName: next.legalName, businessLine: next.businessLine, updatedAt: () => 'clock_timestamp()',
          });
          // A stale supplier form must not overwrite an identity change made from the client ficha.
          await manager.query(`UPDATE public.suppliers SET version = version + 1, updated_at = clock_timestamp()
            WHERE party_id = $1`, [party.id]);
        }
        await manager.update(Client, row.id, { ...fichaFields(next), version: row.version + 1, updatedAt: () => 'clock_timestamp()' });
        const after = clientView(await manager.findOneOrFail(Client, { where: { id }, relations: { party: true } }));
        await this.insertOutboxEvent(manager, actor.accountId, before, after);
        return after;
      });
    } catch (error) { mapUnique(error); }
  }

  async delete(identity: SessionIdentity | null, rawId: string, body: unknown) {
    const actor = await this.authorize(identity, 'delete');
    const id = clientId(rawId);
    const { version } = deleteClientInput(body);
    const db = await this.database.get();
    await db.transaction(async manager => {
      const locked = await this.lock(manager, id);
      await this.revalidate(manager, actor, 'delete');
      if (!locked || locked.row.deletedAt) throw new AuthError('NOT_FOUND');
      const { row, party } = locked;
      if (version !== row.version) throw new ClientsError('VERSION_CONFLICT');
      await ClientRelations.assertUnused(manager, id);
      // TypeORM returns [rows, affectedCount] for raw UPDATE queries, including RETURNING.
      const [[deleted]] = await manager.query<[{ deleted_at: Date }[], number]>(`UPDATE public.clients SET version = version + 1,
        deleted_at = statement_timestamp(), updated_at = statement_timestamp() WHERE id = $1 RETURNING deleted_at`, [id]);
      await this.insertOutboxEvent(manager, actor.accountId, clientView(row, party), null, deleted.deleted_at);
    });
  }

  private async insertOutboxEvent(manager: EntityManager, actorId: number,
    before: View | null, after: View | null, deletedAt?: Date): Promise<void> {
    const view = after ?? before!;
    const event = {
      eventId: randomUUID(), occurredAt: new Date(), actor: { kind: 'user' as const, userId: actorId },
      module: 'clients' as const, entity: 'client' as const, recordId: view.id, outcome: 'success' as const,
    };
    if (!before) {
      await this.outbox.insert(manager, { ...event, action: 'client.create', details: { partyId: view.partyId, version: view.version } });
    } else if (!after) {
      await this.outbox.insert(manager, { ...event, action: 'client.delete', details: {
        partyId: view.partyId, versionBefore: view.version, versionAfter: view.version + 1, deletedAt: deletedAt!.toISOString(),
      } });
    } else {
      const leaf = (value: View, field: ClientAuditField): string | null => {
        const [parent, child] = field.split('.');
        return child ? Reflect.get(Reflect.get(value, parent) ?? {}, child) ?? null : Reflect.get(value, parent);
      };
      const changes = (Object.keys(clientAuditFieldLimits) as ClientAuditField[])
        .map(field => ({ field, before: leaf(before, field), after: leaf(after, field) }))
        .filter(change => change.before !== change.after);
      await this.outbox.insert(manager, {
        ...event, action: changes.every(change => change.field.startsWith('contact.')) ? 'client.contact.update' : 'client.update',
        details: { partyId: view.partyId, versionBefore: before.version, versionAfter: after.version, changes },
      });
    }
  }
}
