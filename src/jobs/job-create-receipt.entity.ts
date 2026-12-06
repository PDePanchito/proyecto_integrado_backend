import { Column, Entity, Index, JoinColumn, ManyToOne, PrimaryColumn } from 'typeorm';
import { Account } from '../auth/account.entity';
import { Job } from './job.entity';

@Entity({ schema: 'public', name: 'job_create_receipts' })
@Index('job_create_receipts_job_id_idx', ['jobId'])
export class JobCreateReceipt {
  @PrimaryColumn({ name: 'actor_id', type: 'integer' })
  actorId!: number;

  @PrimaryColumn({ name: 'key', type: 'uuid' })
  key!: string;

  @Column({ name: 'job_id', type: 'integer' })
  jobId!: number;

  @Column({ name: 'operation', type: 'text' })
  operation!: 'POST /api/jobs';

  @Column({ name: 'request_hash', type: 'text' })
  requestHash!: string;

  @Column({ name: 'http_status', type: 'smallint' })
  httpStatus!: 201;

  @Column({ name: 'response_body', type: 'jsonb' })
  responseBody!: Record<string, unknown>;

  @Column({ name: 'location', type: 'text' })
  location!: string;

  @Column({ name: 'created_at', type: 'timestamptz', default: () => 'clock_timestamp()' })
  createdAt!: Date;

  @ManyToOne(() => Job, { nullable: false, onDelete: 'RESTRICT' })
  @JoinColumn({ name: 'job_id', foreignKeyConstraintName: 'job_create_receipts_job_id_fkey' })
  job!: Job;

  @ManyToOne(() => Account, { nullable: false, onDelete: 'RESTRICT' })
  @JoinColumn({ name: 'actor_id', foreignKeyConstraintName: 'job_create_receipts_actor_id_fkey' })
  actor!: Account;
}
