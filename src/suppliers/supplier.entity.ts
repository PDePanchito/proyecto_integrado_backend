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

  @Column({ name: 'contact_name', type: 'text' })
  contactName!: string;

  @Column({ name: 'contact_email', type: 'text', nullable: true })
  contactEmail!: string | null;

  @Column({ name: 'contact_phone', type: 'text', nullable: true })
  contactPhone!: string | null;

  @Column({ name: 'payment_days', type: 'integer' })
  paymentDays!: number;

  @Column({ name: 'payment_terms', type: 'text', nullable: true })
  paymentTerms!: string | null;

  @Column({ name: 'bank_name', type: 'text', nullable: true })
  bankName!: string | null;

  @Column({ name: 'bank_account_type', type: 'text', nullable: true })
  bankAccountType!: string | null;

  @Column({ name: 'bank_account_number_ciphertext', type: 'text', nullable: true })
  bankAccountNumberCiphertext!: string | null;

  @Column({ type: 'integer', default: 1 })
  version!: number;

  @Column({ name: 'created_at', type: 'timestamptz', default: () => 'clock_timestamp()' })
  createdAt!: Date;

  @Column({ name: 'updated_at', type: 'timestamptz', default: () => 'clock_timestamp()' })
  updatedAt!: Date;
}
