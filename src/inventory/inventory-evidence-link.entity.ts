import { Column, Entity, Index, JoinColumn, ManyToOne, PrimaryGeneratedColumn } from 'typeorm';
import { File } from '../files/file.entity';
import { InventoryMovement } from './inventory-movement.entity';
import { InventoryCount } from './inventory-count.entity';

@Entity({ schema: 'public', name: 'inventory_evidence_links' })
@Index('inventory_evidence_links_attachment_idx', ['attachmentId'])
export class InventoryEvidenceLink {
  @PrimaryGeneratedColumn('identity', {
    type: 'integer', generatedIdentity: 'ALWAYS', primaryKeyConstraintName: 'inventory_evidence_links_pkey',
  })
  id!: number;

  @Column({ name: 'movement_id', type: 'integer', nullable: true })
  movementId!: number | null;

  @Column({ name: 'count_id', type: 'integer', nullable: true })
  countId!: number | null;

  @Column({ name: 'attachment_id', type: 'integer', nullable: true })
  attachmentId!: number | null;

  @ManyToOne(() => File, { nullable: true, onDelete: 'RESTRICT' })
  @JoinColumn({ name: 'attachment_id', foreignKeyConstraintName: 'inventory_evidence_links_attachment_id_fkey' })
  attachment!: File | null;

  @ManyToOne(() => InventoryMovement, { nullable: true, onDelete: 'RESTRICT' })
  @JoinColumn({ name: 'movement_id', foreignKeyConstraintName: 'inventory_evidence_links_movement_id_fkey' })
  movement!: InventoryMovement | null;

  @ManyToOne(() => InventoryCount, { nullable: true, onDelete: 'RESTRICT' })
  @JoinColumn({ name: 'count_id', foreignKeyConstraintName: 'inventory_evidence_links_count_id_fkey' })
  count!: InventoryCount | null;
}
