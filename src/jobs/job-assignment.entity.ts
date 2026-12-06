import { Column, Entity, Index, JoinColumn, ManyToOne, PrimaryGeneratedColumn } from 'typeorm';
import { Account } from '../auth/account.entity';
import { Job } from './job.entity';

@Entity({ schema: 'public', name: 'job_assignments' })
@Index('job_assignments_current_account_uq', ['jobId', 'accountId'], { unique: true, where: "unassigned_at IS NULL" })
@Index('job_assignments_current_supervisor_uq', ['jobId'], { unique: true, where: "role='supervisor' AND unassigned_at IS NULL" })
@Index('job_assignments_account_id_idx', ['accountId', 'jobId'])
@Index('job_assignments_current_scope_idx', ['accountId', 'role', 'jobId'], { where: "unassigned_at IS NULL" })
@Index('job_assignments_history_idx', ['jobId', 'assignedAt', 'id'])
export class JobAssignment {
  @PrimaryGeneratedColumn('identity', { type: 'integer', generatedIdentity: 'ALWAYS' })
  id!: number;

  @Column({ name: 'job_id', type: 'integer' })
  jobId!: number;

  @Column({ name: 'account_id', type: 'integer' })
  accountId!: number;

  @Column({ name: 'assigned_by', type: 'integer' })
  assignedBy!: number;

  @Column({ name: 'role', type: 'text' })
  role!: string;

  @Column({ name: 'assigned_at', type: 'timestamptz', default: () => 'clock_timestamp()' })
  assignedAt!: Date;

  @Column({ name: 'unassigned_at', type: 'timestamptz', nullable: true })
  unassignedAt!: Date | null;

  @Column({ name: 'unassigned_by', type: 'integer', nullable: true })
  unassignedBy!: number | null;

  @ManyToOne(() => Job, { nullable: false, onDelete: 'RESTRICT' })
  @JoinColumn({ name: 'job_id', foreignKeyConstraintName: 'job_assignments_job_id_fkey' })
  job!: Job;

  @ManyToOne(() => Account, { nullable: false, onDelete: 'RESTRICT' })
  @JoinColumn({ name: 'account_id', foreignKeyConstraintName: 'job_assignments_account_id_fkey' })
  account!: Account;

  @ManyToOne(() => Account, { nullable: false, onDelete: 'RESTRICT' })
  @JoinColumn({ name: 'assigned_by', foreignKeyConstraintName: 'job_assignments_assigned_by_fkey' })
  assignedByAccount!: Account;

  @ManyToOne(() => Account, { nullable: true, onDelete: 'RESTRICT' })
  @JoinColumn({ name: 'unassigned_by', foreignKeyConstraintName: 'job_assignments_unassigned_by_fkey' })
  unassignedByAccount!: Account | null;
}
