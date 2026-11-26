import { Column, Entity, Index, JoinColumn, ManyToOne, PrimaryGeneratedColumn } from 'typeorm';
import { Warehouse } from '../warehouses/warehouse.entity';
import { Item } from '../items/item.entity';
import { Account } from '../auth/account.entity';

@Entity({ schema: 'public', name: 'inventory_counts' })
@Index('inventory_counts_pending_unique', ['warehouseId', 'itemId'], { unique: true, where: "status = 'pending'" })
export class InventoryCount {
  @PrimaryGeneratedColumn('identity', {
    type: 'integer', generatedIdentity: 'ALWAYS', primaryKeyConstraintName: 'inventory_counts_pkey',
  })
  id!: number;

  @Column({ name: 'warehouse_id', type: 'integer' })
  warehouseId!: number;

  @Column({ name: 'item_id', type: 'integer' })
  itemId!: number;

  @Column({ type: 'text' })
  unit!: 'UN' | 'M';

  @Column({ name: 'expected_quantity', type: 'numeric', precision: 18, scale: 3 })
  expectedQuantity!: string;

  @Column({ name: 'counted_quantity', type: 'numeric', precision: 18, scale: 3 })
  countedQuantity!: string;

  @Column({
    type: 'numeric', precision: 18, scale: 3, generatedType: 'STORED',
    asExpression: "counted_quantity - expected_quantity",
    insert: false, update: false,
  })
  difference!: string;

  @Column({ name: 'expected_version', type: 'bigint' })
  expectedVersion!: string;

  @Column({ name: 'recorded_by', type: 'integer' })
  recordedBy!: number;

  @Column({ name: 'recorded_at', type: 'timestamptz', default: () => 'clock_timestamp()' })
  recordedAt!: Date;

  @Column({ type: 'text' })
  status!: 'pending' | 'closed' | 'authorized' | 'rejected';

  @Column({ name: 'decision_reason', type: 'text', nullable: true })
  decisionReason!: string | null;

  @Column({ name: 'decided_by', type: 'integer', nullable: true })
  decidedBy!: number | null;

  @Column({ name: 'decided_at', type: 'timestamptz', nullable: true })
  decidedAt!: Date | null;

  @ManyToOne(() => Warehouse, { nullable: false, onDelete: 'RESTRICT' })
  @JoinColumn({ name: 'warehouse_id', foreignKeyConstraintName: 'inventory_counts_warehouse_id_fkey' })
  warehouse!: Warehouse;

  @ManyToOne(() => Item, { nullable: false, onDelete: 'RESTRICT' })
  @JoinColumn([
    { name: 'item_id', referencedColumnName: 'id', foreignKeyConstraintName: 'inventory_counts_item_id_unit_fkey' },
    { name: 'unit', referencedColumnName: 'unit', foreignKeyConstraintName: 'inventory_counts_item_id_unit_fkey' },
  ])
  item!: Item;

  @ManyToOne(() => Account, { nullable: false, onDelete: 'RESTRICT' })
  @JoinColumn({ name: 'recorded_by', foreignKeyConstraintName: 'inventory_counts_recorded_by_fkey' })
  recorder!: Account;

  @ManyToOne(() => Account, { nullable: true, onDelete: 'RESTRICT' })
  @JoinColumn({ name: 'decided_by', foreignKeyConstraintName: 'inventory_counts_decided_by_fkey' })
  decider!: Account | null;
}
