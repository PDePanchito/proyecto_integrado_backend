import { Column, Entity, JoinColumn, ManyToOne, PrimaryGeneratedColumn, Unique } from 'typeorm';
import { InventoryMovement } from './inventory-movement.entity';
import { Item } from '../items/item.entity';

@Entity({ schema: 'public', name: 'inventory_movement_lines' })
@Unique('inventory_movement_lines_movement_id_item_id_key', ['movementId', 'itemId'])
@Unique('inventory_movement_lines_movement_id_line_number_key', ['movementId', 'lineNumber'])
export class InventoryMovementLine {
  @PrimaryGeneratedColumn('identity', {
    type: 'integer', generatedIdentity: 'ALWAYS', primaryKeyConstraintName: 'inventory_movement_lines_pkey',
  })
  id!: number;

  @Column({ name: 'movement_id', type: 'integer' })
  movementId!: number;

  @Column({ name: 'line_number', type: 'smallint' })
  lineNumber!: number;

  @Column({ name: 'item_id', type: 'integer' })
  itemId!: number;

  @Column({ type: 'text' })
  unit!: 'UN' | 'M';

  @Column({ type: 'numeric', precision: 18, scale: 3 })
  quantity!: string;

  @Column({ name: 'unit_cost', type: 'numeric', precision: 18, scale: 2 })
  unitCost!: string;

  @Column({ name: 'stock_sign', type: 'smallint' })
  stockSign!: 1 | -1;

  @Column({ name: 'delivered_sign', type: 'smallint' })
  deliveredSign!: -1 | 0 | 1;

  @Column({
    name: 'stock_delta', type: 'numeric', precision: 18, scale: 3, generatedType: 'STORED',
    asExpression: "quantity * stock_sign",
    insert: false, update: false,
  })
  stockDelta!: string;

  @Column({
    name: 'delivered_delta', type: 'numeric', precision: 18, scale: 3, generatedType: 'STORED',
    asExpression: "quantity * delivered_sign",
    insert: false, update: false,
  })
  deliveredDelta!: string;

  @Column({ name: 'reverses_line_id', type: 'integer', nullable: true, unique: true })
  reversesLineId!: number | null;

  @ManyToOne(() => InventoryMovement, { nullable: false, onDelete: 'RESTRICT' })
  @JoinColumn({ name: 'movement_id', foreignKeyConstraintName: 'inventory_movement_lines_movement_id_fkey' })
  movement!: InventoryMovement;

  @ManyToOne(() => Item, { nullable: false, onDelete: 'RESTRICT' })
  @JoinColumn([
    { name: 'item_id', referencedColumnName: 'id', foreignKeyConstraintName: 'inventory_movement_lines_item_id_unit_fkey' },
    { name: 'unit', referencedColumnName: 'unit', foreignKeyConstraintName: 'inventory_movement_lines_item_id_unit_fkey' },
  ])
  item!: Item;

  @ManyToOne(() => InventoryMovementLine, { nullable: true, onDelete: 'RESTRICT' })
  @JoinColumn({ name: 'reverses_line_id', foreignKeyConstraintName: 'inventory_movement_lines_reverses_line_id_fkey' })
  reversesLine!: InventoryMovementLine | null;
}
