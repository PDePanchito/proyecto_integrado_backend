import { Column, Entity, JoinColumn, ManyToOne, OneToOne, PrimaryColumn } from 'typeorm';
import { Account } from '../auth/account.entity';
import { Job } from '../jobs/job.entity';
import type { ClosureSnapshot } from './costing-input';

@Entity({ schema: 'public', name: 'job_closures' })
export class JobClosure {
  @PrimaryColumn({ name: 'job_id', type: 'integer' })
  jobId!: number;

  @Column({ name: 'closed_by', type: 'integer' })
  closedBy!: number;

  @Column({ name: 'closed_at', type: 'timestamptz', default: () => 'clock_timestamp()' })
  closedAt!: Date;

  @Column({ type: 'jsonb' })
  snapshot!: ClosureSnapshot;

  @OneToOne(() => Job, { nullable: false, onDelete: 'RESTRICT' })
  @JoinColumn({ name: 'job_id', foreignKeyConstraintName: 'job_closures_job_id_fkey' })
  job!: Job;

  @ManyToOne(() => Account, { nullable: false, onDelete: 'RESTRICT' })
  @JoinColumn({ name: 'closed_by', foreignKeyConstraintName: 'job_closures_closed_by_fkey' })
  closer!: Account;
}
