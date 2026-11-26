import { Column, Entity, PrimaryGeneratedColumn } from 'typeorm';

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

  @Column({ type: 'text', default: 'en_proceso' })
  status!: 'en_proceso' | 'finalizada';
}
