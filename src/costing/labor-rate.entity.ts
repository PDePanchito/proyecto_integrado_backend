import { Column, Entity, JoinColumn, ManyToOne, PrimaryGeneratedColumn } from 'typeorm';
import { Account } from '../auth/account.entity';

@Entity({ schema: 'public', name: 'labor_rates' })
export class LaborRate {
  @PrimaryGeneratedColumn('identity', { type: 'integer', generatedIdentity: 'ALWAYS' })
  id!: number;

  @Column({ name: 'hourly_rate', type: 'numeric', precision: 18, scale: 2 })
  hourlyRate!: string;

  @Column({ name: 'effective_from', type: 'timestamptz', unique: true })
  effectiveFrom!: Date;

  @Column({ name: 'created_by', type: 'integer' })
  createdBy!: number;

  @Column({ name: 'created_at', type: 'timestamptz', default: () => 'clock_timestamp()' })
  createdAt!: Date;

  @Column({ type: 'text' })
  reason!: string;

  @ManyToOne(() => Account, { nullable: false, onDelete: 'RESTRICT' })
  @JoinColumn({ name: 'created_by', foreignKeyConstraintName: 'labor_rates_created_by_fkey' })
  creator!: Account;
}
