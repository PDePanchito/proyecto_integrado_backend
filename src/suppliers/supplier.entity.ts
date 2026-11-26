import { Column, Entity, JoinColumn, ManyToOne, PrimaryGeneratedColumn } from 'typeorm';
import { Party } from '../parties/party.entity';

@Entity({ schema: 'public', name: 'suppliers' })
export class Supplier {
  @PrimaryGeneratedColumn('identity', {
    type: 'integer', generatedIdentity: 'ALWAYS', primaryKeyConstraintName: 'suppliers_pkey',
  })
  id!: number;

  @Column({ name: 'supplier_code', type: 'text', unique: true })
  supplierCode!: string;

  @Column({ name: 'party_id', type: 'integer', unique: true })
  partyId!: number;

  @Column({ name: 'is_active', type: 'boolean', default: true })
  isActive!: boolean;

  @ManyToOne(() => Party, { nullable: false, onDelete: 'RESTRICT' })
  @JoinColumn({ name: 'party_id', foreignKeyConstraintName: 'suppliers_party_id_fkey' })
  party!: Party;
}
