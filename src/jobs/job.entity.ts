import { Column, Entity, Index, JoinColumn, ManyToOne, PrimaryGeneratedColumn } from 'typeorm';

import { Client } from '../clients/client.entity';

@Index('jobs_client_id_idx', ['clientId'])
@Index('jobs_start_id_idx', ['startDate', 'id'])
@Index('jobs_status_start_id_idx', ['status', 'startDate', 'id'])
@Entity({ schema: 'public', name: 'jobs' })
export class Job {
  @PrimaryGeneratedColumn('identity', {
    type: 'integer', generatedIdentity: 'ALWAYS', primaryKeyConstraintName: 'jobs_pkey',
  })
  id!: number;

  @Column({ name: 'job_code', type: 'text', unique: true })
  jobCode!: string;

  @Column({ type: 'text' })
  name!: string;

  @Column({ name: 'client_id', type: 'integer' })
  clientId!: number;

  @ManyToOne(() => Client, { nullable: false, onDelete: 'RESTRICT' })
  @JoinColumn({ name: 'client_id', foreignKeyConstraintName: 'jobs_client_id_fkey' })
  client!: Client;

  @Column({ type: 'text', nullable: true })
  description!: string | null;

  @Column({ type: 'text' })
  location!: string;

  // Civil dates remain strings: never convert them through JS Date/time zones.
  @Column({ name: 'start_date', type: 'date' })
  startDate!: string;

  @Column({ name: 'end_date', type: 'date' })
  endDate!: string;

  // D12 changes status only; these are deliberately ordinary columns.
  @Column({ type: 'integer', default: 1 })
  version!: number;

  @Column({ name: 'created_at', type: 'timestamptz', default: () => 'clock_timestamp()' })
  createdAt!: Date;

  @Column({ name: 'updated_at', type: 'timestamptz', default: () => 'clock_timestamp()' })
  updatedAt!: Date;

  @Column({ type: 'text', default: 'en_proceso' })
  status!: 'en_proceso' | 'finalizada';
}
