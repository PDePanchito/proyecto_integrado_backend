import { Column, Entity, JoinColumn, ManyToOne, PrimaryColumn, PrimaryGeneratedColumn } from 'typeorm';
import type { Relation } from 'typeorm';
import { Account } from '../auth/account.entity';
import { Job } from '../jobs/job.entity';
import { Item } from '../items/item.entity';

@Entity({ schema: 'public', name: 'service_sheets' })
export class ServiceSheet {
  @PrimaryGeneratedColumn('identity', { type: 'integer', generatedIdentity: 'ALWAYS' }) id!: number;
  @Column({ name: 'job_id', type: 'integer' }) jobId!: number;
  @Column({ name: 'author_id', type: 'integer' }) authorId!: number;
  @Column({ type: 'integer', default: 1 }) version!: number;
  @Column({ name: 'current_version_id', type: 'integer' }) currentVersionId!: number;
  @Column({ name: 'created_at', type: 'timestamptz' }) createdAt!: Date;
  @Column({ name: 'updated_at', type: 'timestamptz' }) updatedAt!: Date;
  @ManyToOne(() => Job, { onDelete: 'RESTRICT' }) @JoinColumn({ name: 'job_id' }) job!: Relation<Job>;
  @ManyToOne(() => Account, { onDelete: 'RESTRICT' }) @JoinColumn({ name: 'author_id' }) author!: Relation<Account>;
  // Current pointer stays scalar: its deferred circular FK is owned by the migration.
}
@Entity({ schema: 'public', name: 'service_sheet_versions' })
export class ServiceSheetVersion {
  @PrimaryGeneratedColumn('identity', { type: 'integer', generatedIdentity: 'ALWAYS' }) id!: number;
  @Column({ name: 'sheet_id', type: 'integer' }) sheetId!: number;
  @Column({ name: 'job_id', type: 'integer' }) jobId!: number;
  @Column({ type: 'integer' }) number!: number;
  @Column({ name: 'replaces_version_id', type: 'integer', nullable: true }) replacesVersionId!: number | null;
  @Column({ name: 'replaces_number', type: 'integer', asExpression: 'number-1', generatedType: 'STORED' }) replacesNumber!: number;
  @Column({ type: 'text', default: 'draft' }) status!: 'draft' | 'approved';
  @Column({ name: 'catalog_version', type: 'integer', default: 1 }) catalogVersion!: number;
  @Column({ name: 'service_type_id', type: 'text', nullable: true }) serviceTypeId!: string | null;
  @Column({ name: 'checklist_version', type: 'integer', nullable: true }) checklistVersion!: number | null;
  @Column({ type: 'jsonb', default: () => "'[]'::jsonb" }) answers!: { itemId: string; checked: boolean }[];
  @Column({ type: 'text', nullable: true }) description!: string | null;
  @Column({ type: 'numeric', precision: 18, scale: 3, nullable: true }) hours!: string | null;
  @Column({ name: 'signature_file_id', type: 'integer', nullable: true }) signatureFileId!: number | null;
  @Column({ name: 'created_at', type: 'timestamptz' }) createdAt!: Date;
  @Column({ name: 'updated_at', type: 'timestamptz' }) updatedAt!: Date;
  @Column({ name: 'submitted_at', type: 'timestamptz', nullable: true }) submittedAt!: Date | null;
  @Column({ name: 'approved_at', type: 'timestamptz', nullable: true }) approvedAt!: Date | null;
  @Column({ name: 'approval_origin', type: 'text', nullable: true }) approvalOrigin!: 'automatic' | null;
  @ManyToOne(() => ServiceSheet, { nullable: false, onDelete: 'RESTRICT' })
  @JoinColumn([{ name: 'sheet_id', referencedColumnName: 'id' }, { name: 'job_id', referencedColumnName: 'jobId' }])
  sheet!: Relation<ServiceSheet>;
  @ManyToOne(() => ServiceSheetVersion, { nullable: true, onDelete: 'RESTRICT' })
  @JoinColumn([{ name: 'sheet_id', referencedColumnName: 'sheetId' }, { name: 'replaces_version_id', referencedColumnName: 'id' },
    { name: 'replaces_number', referencedColumnName: 'number' }]) predecessor!: Relation<ServiceSheetVersion> | null;
}
@Entity({ schema: 'public', name: 'service_sheet_materials' })
export class ServiceSheetMaterial {
  @PrimaryColumn({ name: 'version_id', type: 'integer' }) versionId!: number;
  @PrimaryColumn({ name: 'item_id', type: 'integer' }) itemId!: number;
  @Column({ type: 'text' }) unit!: 'UN' | 'M';
  @Column({ type: 'numeric', precision: 18, scale: 3 }) quantity!: string;
  @ManyToOne(() => Item, { onDelete: 'RESTRICT' }) @JoinColumn({ name: 'item_id' }) item!: Relation<Item>;
}
@Entity({ schema: 'public', name: 'service_sheet_photos' })
export class ServiceSheetPhoto {
  @PrimaryColumn({ name: 'version_id', type: 'integer' }) versionId!: number;
  @PrimaryColumn({ name: 'file_id', type: 'integer' }) fileId!: number;
  @Column({ name: 'job_id', type: 'integer' }) jobId!: number;
}
