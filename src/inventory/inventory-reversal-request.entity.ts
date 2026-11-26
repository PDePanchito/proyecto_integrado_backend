import { Column, Entity, Index, JoinColumn, ManyToOne, PrimaryGeneratedColumn } from 'typeorm';
import { InventoryMovement } from './inventory-movement.entity';
import { Account } from '../auth/account.entity';

@Entity({ schema: 'public', name: 'inventory_reversal_requests' })
@Index('inventory_reversal_requests_pending_unique', ['movementId'], { unique: true, where: "status = 'pending'" })
export class InventoryReversalRequest {
  @PrimaryGeneratedColumn('identity', {
    type: 'integer', generatedIdentity: 'ALWAYS', primaryKeyConstraintName: 'inventory_reversal_requests_pkey',
  })
  id!: number;

  @Column({ name: 'movement_id', type: 'integer' })
  movementId!: number;

  @Column({ type: 'text' })
  reason!: string;

  @Column({ name: 'requested_by', type: 'integer' })
  requestedBy!: number;

  @Column({ name: 'requested_at', type: 'timestamptz', default: () => 'clock_timestamp()' })
  requestedAt!: Date;

  @Column({ type: 'text', default: 'pending' })
  status!: 'pending' | 'authorized' | 'rejected';

  @Column({ name: 'decision_reason', type: 'text', nullable: true })
  decisionReason!: string | null;

  @Column({ name: 'decided_by', type: 'integer', nullable: true })
  decidedBy!: number | null;

  @Column({ name: 'decided_at', type: 'timestamptz', nullable: true })
  decidedAt!: Date | null;

  @Column({ name: 'reversal_movement_id', type: 'integer', nullable: true, unique: true })
  reversalMovementId!: number | null;

  @ManyToOne(() => InventoryMovement, { nullable: false, onDelete: 'RESTRICT' })
  @JoinColumn({ name: 'movement_id', foreignKeyConstraintName: 'inventory_reversal_requests_movement_id_fkey' })
  movement!: InventoryMovement;

  @ManyToOne(() => Account, { nullable: false, onDelete: 'RESTRICT' })
  @JoinColumn({ name: 'requested_by', foreignKeyConstraintName: 'inventory_reversal_requests_requested_by_fkey' })
  requester!: Account;

  @ManyToOne(() => Account, { nullable: true, onDelete: 'RESTRICT' })
  @JoinColumn({ name: 'decided_by', foreignKeyConstraintName: 'inventory_reversal_requests_decided_by_fkey' })
  decider!: Account | null;

  @ManyToOne(() => InventoryMovement, { nullable: true, onDelete: 'RESTRICT' })
  @JoinColumn({ name: 'reversal_movement_id', foreignKeyConstraintName: 'inventory_reversal_requests_reversal_movement_id_fkey' })
  reversalMovement!: InventoryMovement | null;
}
