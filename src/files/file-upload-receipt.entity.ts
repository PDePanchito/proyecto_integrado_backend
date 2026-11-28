import { Column, Entity, Index, JoinColumn, ManyToOne, PrimaryColumn } from 'typeorm';
import { Account } from '../auth/account.entity';
import { File } from './file.entity';

@Entity({ schema: 'public', name: 'file_upload_receipts' })
@Index('file_upload_receipts_file_id_key', ['fileId'], { unique: true })
export class FileUploadReceipt {
  @PrimaryColumn({ name: 'actor_id', type: 'integer' })
  actorId!: number;

  @PrimaryColumn({ name: 'upload_id', type: 'uuid' })
  uploadId!: string;

  @Column({ name: 'file_id', type: 'integer' })
  fileId!: number;

  @Column({ name: 'input_checksum_sha256', type: 'text' })
  inputChecksumSha256!: string;

  @Column({ name: 'http_status', type: 'smallint' })
  httpStatus!: 201;

  @Column({ name: 'response_body', type: 'jsonb' })
  responseBody!: Record<string, unknown>;

  @Column({ type: 'text' })
  location!: string;

  @Column({ name: 'created_at', type: 'timestamptz', default: () => 'clock_timestamp()' })
  createdAt!: Date;

  @ManyToOne(() => Account, { nullable: false, onDelete: 'RESTRICT' })
  @JoinColumn({ name: 'actor_id', foreignKeyConstraintName: 'file_upload_receipts_actor_id_fkey' })
  actor!: Account;

  @ManyToOne(() => File, { nullable: false, onDelete: 'RESTRICT' })
  @JoinColumn({ name: 'file_id', foreignKeyConstraintName: 'file_upload_receipts_file_id_fkey' })
  file!: File;
}
