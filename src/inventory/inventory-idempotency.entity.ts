import { Column, Entity, JoinColumn, ManyToOne, PrimaryColumn } from 'typeorm';
import { Account } from '../auth/account.entity';
import { InventoryMovement } from './inventory-movement.entity';
import { InventoryReversalRequest } from './inventory-reversal-request.entity';
import { InventoryCount } from './inventory-count.entity';

@Entity({ schema: 'public', name: 'inventory_idempotency' })
export class InventoryIdempotency {
  @PrimaryColumn({ name: 'actor_id', type: 'integer' })
  actorId!: number;

  @PrimaryColumn({ type: 'uuid' })
  key!: string;

  @Column({ type: 'text' })
  operation!: string;

  @Column({ name: 'request_hash', type: 'text' })
  requestHash!: string;

  @Column({ name: 'http_status', type: 'smallint' })
  httpStatus!: 200 | 201;

  @Column({ name: 'response_body', type: 'jsonb' })
  responseBody!: unknown;

  @Column({ type: 'text', nullable: true })
  location!: string | null;

  @Column({ name: 'created_at', type: 'timestamptz', default: () => 'clock_timestamp()' })
  createdAt!: Date;

  @Column({ name: 'movement_id', type: 'integer', nullable: true })
  movementId!: number | null;

  @Column({ name: 'reversal_request_id', type: 'integer', nullable: true })
  reversalRequestId!: number | null;

  @Column({ name: 'count_id', type: 'integer', nullable: true })
  countId!: number | null;

  @ManyToOne(() => Account, { nullable: false, onDelete: 'RESTRICT' })
  @JoinColumn({ name: 'actor_id', foreignKeyConstraintName: 'inventory_idempotency_actor_id_fkey' })
  actor!: Account;

  @ManyToOne(() => InventoryMovement, { nullable: true, onDelete: 'RESTRICT' })
  @JoinColumn({ name: 'movement_id', foreignKeyConstraintName: 'inventory_idempotency_movement_id_fkey' })
  movement!: InventoryMovement | null;

  @ManyToOne(() => InventoryReversalRequest, { nullable: true, onDelete: 'RESTRICT' })
  @JoinColumn({ name: 'reversal_request_id', foreignKeyConstraintName: 'inventory_idempotency_reversal_request_id_fkey' })
  reversalRequest!: InventoryReversalRequest | null;

  @ManyToOne(() => InventoryCount, { nullable: true, onDelete: 'RESTRICT' })
  @JoinColumn({ name: 'count_id', foreignKeyConstraintName: 'inventory_idempotency_count_id_fkey' })
  count!: InventoryCount | null;
}
