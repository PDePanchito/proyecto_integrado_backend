import { Column, Entity, Index, JoinColumn, ManyToOne, PrimaryGeneratedColumn } from 'typeorm';
import { Account } from '../auth/account.entity';
import { ServiceSheetVersion } from '../service-sheets/service-sheet.entity';
import { Job } from '../jobs/job.entity';

@Entity({ schema: 'public', name: 'files' })
@Index('files_storage_key_key', ['storageKey'], { unique: true })
@Index('files_active_context_idx', { synchronize: false })
@Index('files_active_unattached_author_idx', { synchronize: false })
@Index('files_orphans_created_idx', { synchronize: false })
@Index('files_pending_storage_delete_idx', { synchronize: false })
export class File {
  @PrimaryGeneratedColumn('identity', {
    type: 'integer', generatedIdentity: 'ALWAYS', primaryKeyConstraintName: 'files_pkey',
  })
  id!: number;

  @Column({ name: 'uploaded_by', type: 'integer' })
  uploadedBy!: number;

  @Column({ name: 'created_at', type: 'timestamptz', default: () => 'clock_timestamp()' })
  createdAt!: Date;

  @Column({ type: 'text' })
  kind!: 'photo' | 'signature' | 'document';

  @Column({ type: 'text' })
  slot!: 'before' | 'during' | 'after' | 'signature' | 'document';

  @Column({ name: 'job_id', type: 'integer', nullable: true })
  jobId!: number | null;

  // Concrete service_sheet_versions.id; composite FK also enforces the job.
  @Column({ name: 'sheet_id', type: 'integer', nullable: true })
  sheetId!: number | null;

  @Column({ name: 'content_type', type: 'text' })
  contentType!: 'image/jpeg' | 'image/png' | 'image/webp' | 'application/pdf';

  @Column({ name: 'byte_size', type: 'integer' })
  byteSize!: number;

  @Column({ name: 'checksum_sha256', type: 'text' })
  checksumSha256!: string;

  @Column({ name: 'storage_key', type: 'text' })
  storageKey!: string;

  @Column({ name: 'immutable_at', type: 'timestamptz', nullable: true })
  immutableAt!: Date | null;

  @Column({ name: 'deleted_at', type: 'timestamptz', nullable: true })
  deletedAt!: Date | null;

  @Column({ name: 'deletion_reason', type: 'text', nullable: true })
  deletionReason!: 'author' | 'orphan_expired' | null;

  @Column({ name: 'storage_deleted_at', type: 'timestamptz', nullable: true })
  storageDeletedAt!: Date | null;

  @ManyToOne(() => Account, { nullable: false, onDelete: 'RESTRICT' })
  @JoinColumn({ name: 'uploaded_by', foreignKeyConstraintName: 'files_uploaded_by_fkey' })
  uploader!: Account;

  @ManyToOne(() => ServiceSheetVersion, { nullable: true, onDelete: 'RESTRICT' })
  @JoinColumn([{ name: 'sheet_id', referencedColumnName: 'id', foreignKeyConstraintName: 'files_sheet_version_fkey' },
    { name: 'job_id', referencedColumnName: 'jobId' }])
  sheetVersion!: ServiceSheetVersion | null;

  @ManyToOne(() => Job, { nullable: true, onDelete: 'RESTRICT' })
  @JoinColumn({ name: 'job_id', foreignKeyConstraintName: 'files_job_id_fkey' })
  job!: Job | null;
}
