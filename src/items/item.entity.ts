import { Column, Entity, PrimaryGeneratedColumn, Unique } from 'typeorm';

@Entity({ schema: 'public', name: 'items' })
@Unique('items_id_unit_key', ['id', 'unit'])
export class Item {
  @PrimaryGeneratedColumn('identity', {
    type: 'integer', generatedIdentity: 'ALWAYS', primaryKeyConstraintName: 'items_pkey',
  })
  id!: number;

  @Column({ name: 'item_code', type: 'text', unique: true })
  itemCode!: string;

  @Column({ type: 'text' })
  name!: string;

  @Column({ type: 'text' })
  unit!: 'UN' | 'M';

  @Column({ name: 'current_list_price', type: 'numeric', precision: 18, scale: 2 })
  currentListPrice!: string;

  @Column({ name: 'minimum_stock', type: 'numeric', precision: 18, scale: 3, default: 0 })
  minimumStock!: string;

  @Column({ name: 'critical_stock', type: 'numeric', precision: 18, scale: 3, default: 0 })
  criticalStock!: string;

  @Column({ type: 'text', nullable: true })
  location!: string | null;

  @Column({ type: 'text', nullable: true })
  description!: string | null;

  @Column({ type: 'integer', default: 1 })
  version!: number;

  @Column({ name: 'is_active', type: 'boolean', default: true })
  isActive!: boolean;
}
