import { Column, Entity, JoinColumn, ManyToOne, PrimaryColumn } from 'typeorm';
import { Warehouse } from '../warehouses/warehouse.entity';
import { Item } from '../items/item.entity';

@Entity({ schema: 'public', name: 'inventory_balances' })
export class InventoryBalance {
  @PrimaryColumn({ name: 'warehouse_id', type: 'integer' })
  warehouseId!: number;

  @PrimaryColumn({ name: 'item_id', type: 'integer' })
  itemId!: number;

  @Column({ type: 'numeric', precision: 18, scale: 3, default: 0 })
  quantity!: string;

  @Column({ type: 'bigint', default: 0 })
  version!: string;

  @ManyToOne(() => Warehouse, { nullable: false, onDelete: 'RESTRICT' })
  @JoinColumn({ name: 'warehouse_id', foreignKeyConstraintName: 'inventory_balances_warehouse_id_fkey' })
  warehouse!: Warehouse;

  @ManyToOne(() => Item, { nullable: false, onDelete: 'RESTRICT' })
  @JoinColumn({ name: 'item_id', foreignKeyConstraintName: 'inventory_balances_item_id_fkey' })
  item!: Item;
}
