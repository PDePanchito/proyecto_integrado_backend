import type { OnModuleDestroy } from '@nestjs/common';
import { type Collection, type Filter, MongoClient, MongoServerError } from 'mongodb';
import { isDeepStrictEqual } from 'node:util';
import { type AuditEvent, auditEventId, auditEventSchema } from './audit-event';
import { AuditError } from './audit.error';

type StoredEvent<T extends AuditEvent = AuditEvent> =
  T extends AuditEvent ? Omit<T, 'eventId'> & { _id: string } : never;
export type AuditEventFilter = {
  from?: Date; to?: Date; actor?: 'system' | number; module?: AuditEvent['module'];
  action?: AuditEvent['action']; entity?: AuditEvent['entity']; recordId?: number;
  movementType?: Extract<AuditEvent, { action: 'movement.create' }>['details']['type'];
};

export class AuditService implements OnModuleDestroy {
  private client?: MongoClient;
  private indexes?: Promise<void>;

  constructor(private readonly uri?: string) {}

  private collection() {
    if (!this.client) {
      if (!this.uri || !/^mongodb(?:\+srv)?:\/\/[^/?#]+\/[^/?#]+(?:\?|$)/.test(this.uri)) {
        throw new AuditError('AUDIT_NOT_CONFIGURED');
      }
      try {
        this.client = new MongoClient(this.uri, {
          serverSelectionTimeoutMS: 10000,
          writeConcern: { w: 'majority' },
          readPreference: 'primary',
        });
      } catch {
        throw new AuditError('AUDIT_NOT_CONFIGURED');
      }
    }
    return this.client.db().collection<StoredEvent>('audit_events');
  }

  async append(input: AuditEvent): Promise<void> {
    const parsed = auditEventSchema.safeParse(input);
    if (!parsed.success) throw new AuditError('AUDIT_INVALID_EVENT');
    const { eventId, ...event } = parsed.data;
    const document = { ...event, _id: eventId };
    const collection = this.collection();
    try {
      await collection.insertOne(document);
      return;
    } catch (error) {
      if (!(error instanceof MongoServerError && error.code === 11000)) {
        throw new AuditError('AUDIT_STORAGE_UNAVAILABLE');
      }
    }

    const original = await this.findById(eventId);
    if (!original) throw new AuditError('AUDIT_STORAGE_UNAVAILABLE');
    if (!isDeepStrictEqual(original, parsed.data)) throw new AuditError('AUDIT_ID_CONFLICT');
  }

  async list(filter: AuditEventFilter, page: { limit: number; offset: number }): Promise<{ items: AuditEvent[]; total: number }> {
    const query: Filter<StoredEvent> = {};
    if (filter.from || filter.to) query.occurredAt = { ...(filter.from && { $gte: filter.from }), ...(filter.to && { $lt: filter.to }) };
    if (filter.actor === 'system') query['actor.kind'] = 'system';
    else if (filter.actor !== undefined) Object.assign(query, { 'actor.kind': 'user', 'actor.userId': filter.actor });
    if (filter.module) query.module = filter.module;
    if (filter.action) query.action = filter.action;
    if (filter.entity) query.entity = filter.entity;
    if (filter.recordId !== undefined) query.recordId = filter.recordId;
    if (filter.movementType) query['details.type'] = filter.movementType;
    const collection = this.collection();
    try {
      const [, stored, total] = await Promise.all([
        this.ensureIndexes(collection),
        collection.find(query).sort({ occurredAt: -1, _id: -1 }).skip(page.offset).limit(page.limit).toArray(),
        collection.countDocuments(query),
      ]);
      return { items: stored.map(({ _id, ...event }) => auditEventSchema.parse({ ...event, eventId: _id })), total };
    } catch {
      throw new AuditError('AUDIT_STORAGE_UNAVAILABLE');
    }
  }

  // Index builds are idempotent; a failed build only costs speed, so it is retried on the next read instead of failing it.
  private ensureIndexes(collection: Collection<StoredEvent>) {
    this.indexes ??= collection.createIndexes([
      { key: { occurredAt: -1, _id: -1 }, name: 'occurred_at_desc' },
      { key: { 'actor.kind': 1, 'actor.userId': 1, occurredAt: -1 }, name: 'actor_occurred_at' },
      { key: { module: 1, occurredAt: -1 }, name: 'module_occurred_at' },
      { key: { action: 1, occurredAt: -1 }, name: 'action_occurred_at' },
      { key: { entity: 1, recordId: 1, occurredAt: -1 }, name: 'entity_record_occurred_at' },
    ]).then(() => undefined, () => { this.indexes = undefined; });
    return this.indexes;
  }

  async findById(id: string): Promise<AuditEvent | null> {
    const parsedId = auditEventId.safeParse(id);
    if (!parsedId.success) throw new AuditError('AUDIT_INVALID_ID');
    const collection = this.collection();
    try {
      const stored = await collection.findOne({ _id: parsedId.data });
      if (!stored) return null;
      const { _id, ...event } = stored;
      return auditEventSchema.parse({ ...event, eventId: _id });
    } catch {
      throw new AuditError('AUDIT_STORAGE_UNAVAILABLE');
    }
  }

  async onModuleDestroy(): Promise<void> {
    await this.client?.close();
  }
}
