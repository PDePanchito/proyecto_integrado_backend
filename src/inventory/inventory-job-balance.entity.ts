import { Column, Entity, JoinColumn, ManyToOne, PrimaryColumn } from 'typeorm';
import { Job } from '../jobs/job.entity';
import { Item } from '../items/item.entity';

@Entity({ schema: 'public', name: 'inventory_job_balances' })
export class InventoryJobBalance {
  @PrimaryColumn({ name: 'job_id', type: 'integer' })
  jobId!: number;

  @PrimaryColumn({ name: 'item_id', type: 'integer' })
  itemId!: number;

  @Column({ type: 'numeric', precision: 18, scale: 3, default: 0 })
  quantity!: string;

  @ManyToOne(() => Job, { nullable: false, onDelete: 'RESTRICT' })
  @JoinColumn({ name: 'job_id', foreignKeyConstraintName: 'inventory_job_balances_job_id_fkey' })
  job!: Job;

  @ManyToOne(() => Item, { nullable: false, onDelete: 'RESTRICT' })
  @JoinColumn({ name: 'item_id', foreignKeyConstraintName: 'inventory_job_balances_item_id_fkey' })
  item!: Item;
}
