import { Column, Entity, JoinColumn, ManyToOne, PrimaryGeneratedColumn } from 'typeorm';
import { Warehouse } from '../warehouses/warehouse.entity';
import { Supplier } from '../suppliers/supplier.entity';
import { Job } from '../jobs/job.entity';
import { Account } from '../auth/account.entity';
import { InventoryCount } from './inventory-count.entity';

export type InventoryMovementType =
  | 'ingreso_compra' | 'egreso_obra' | 'devolucion_obra' | 'merma' | 'ajuste_conteo' | 'reversa';

@Entity({ schema: 'public', name: 'inventory_movements' })
export class InventoryMovement {
  @PrimaryGeneratedColumn('identity', {
    type: 'integer', generatedIdentity: 'ALWAYS', primaryKeyConstraintName: 'inventory_movements_pkey',
  })
  id!: number;

  @Column({
    type: 'text', unique: true, generatedType: 'STORED',
    asExpression: "'MOV-' || id::text",
    insert: false, update: false,
  })
  folio!: string;

  @Column({ type: 'text' })
  type!: InventoryMovementType;

  @Column({ name: 'warehouse_id', type: 'integer' })
  warehouseId!: number;

  @Column({ name: 'supplier_id', type: 'integer', nullable: true })
  supplierId!: number | null;

  @Column({ name: 'document_number', type: 'text', nullable: true })
  documentNumber!: string | null;

  @Column({ name: 'purchase_order_reference', type: 'text', nullable: true })
  purchaseOrderReference!: string | null;

  @Column({ name: 'job_id', type: 'integer', nullable: true })
  jobId!: number | null;

  @Column({ type: 'text', nullable: true })
  reason!: string | null;

  @Column({ name: 'author_id', type: 'integer' })
  authorId!: number;

  @Column({ name: 'occurred_at', type: 'timestamptz' })
  occurredAt!: Date;

  @Column({ name: 'created_at', type: 'timestamptz', default: () => 'clock_timestamp()' })
  createdAt!: Date;

  @Column({ name: 'line_count', type: 'smallint' })
  lineCount!: number;

  @Column({ name: 'reverses_id', type: 'integer', nullable: true, unique: true })
  reversesId!: number | null;

  @Column({ name: 'count_id', type: 'integer', nullable: true, unique: true })
  countId!: number | null;

  @ManyToOne(() => Warehouse, { nullable: false, onDelete: 'RESTRICT' })
  @JoinColumn({ name: 'warehouse_id', foreignKeyConstraintName: 'inventory_movements_warehouse_id_fkey' })
  warehouse!: Warehouse;

  @ManyToOne(() => Supplier, { nullable: true, onDelete: 'RESTRICT' })
  @JoinColumn({ name: 'supplier_id', foreignKeyConstraintName: 'inventory_movements_supplier_id_fkey' })
  supplier!: Supplier | null;

  @ManyToOne(() => Job, { nullable: true, onDelete: 'RESTRICT' })
  @JoinColumn({ name: 'job_id', foreignKeyConstraintName: 'inventory_movements_job_id_fkey' })
  job!: Job | null;

  @ManyToOne(() => Account, { nullable: false, onDelete: 'RESTRICT' })
  @JoinColumn({ name: 'author_id', foreignKeyConstraintName: 'inventory_movements_author_id_fkey' })
  author!: Account;

  @ManyToOne(() => InventoryMovement, { nullable: true, onDelete: 'RESTRICT' })
  @JoinColumn({ name: 'reverses_id', foreignKeyConstraintName: 'inventory_movements_reverses_id_fkey' })
  reverses!: InventoryMovement | null;

  @ManyToOne(() => InventoryCount, { nullable: true, onDelete: 'RESTRICT' })
  @JoinColumn({ name: 'count_id', foreignKeyConstraintName: 'inventory_movements_count_id_fkey' })
  count!: InventoryCount | null;
}
