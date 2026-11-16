import type { OnModuleDestroy } from '@nestjs/common';
import { MongoClient, MongoServerError } from 'mongodb';
import { isDeepStrictEqual } from 'node:util';
import { type AuditEvent, auditEventId, auditEventSchema } from './audit-event';
import { AuditError } from './audit.error';

type StoredEvent<T extends AuditEvent = AuditEvent> =
  T extends AuditEvent ? Omit<T, 'eventId'> & { _id: string } : never;

export class AuditService implements OnModuleDestroy {
  private client?: MongoClient;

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
