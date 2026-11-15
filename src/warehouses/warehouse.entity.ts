import { Check, Column, Entity, PrimaryGeneratedColumn } from 'typeorm';

@Entity({ schema: 'public', name: 'warehouses' })
@Check('warehouses_name_nonblank', "name ~ '[^[:space:]]'")
export class Warehouse {
  @PrimaryGeneratedColumn('identity', {
    type: 'integer',
    generatedIdentity: 'ALWAYS',
    primaryKeyConstraintName: 'warehouses_pkey',
  })
  id!: number;

  @Column({ type: 'text' })
  name!: string;
}
