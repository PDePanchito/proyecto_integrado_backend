import { Column, Entity, Index, JoinColumn, ManyToOne, PrimaryGeneratedColumn, Unique } from 'typeorm';
import { Party } from '../parties/party.entity';

@Entity({ schema: 'public', name: 'clients' })
@Unique('clients_party_id_unique', ['partyId'])
@Index('clients_active_id_idx', ['id'], { where: 'deleted_at IS NULL' })
export class Client {
  @PrimaryGeneratedColumn('identity', {
    type: 'integer', generatedIdentity: 'ALWAYS', primaryKeyConstraintName: 'clients_pkey',
  })
  id!: number;

  @Column({ name: 'party_id', type: 'integer' })
  partyId!: number;

  @ManyToOne(() => Party, { nullable: false, onDelete: 'RESTRICT' })
  @JoinColumn({ name: 'party_id', foreignKeyConstraintName: 'clients_party_id_fkey' })
  party!: Party;

  @Column({ name: 'address_line', type: 'text' })
  addressLine!: string;

  @Column({ name: 'address_commune', type: 'text' })
  addressCommune!: string;

  @Column({ name: 'address_region', type: 'text' })
  addressRegion!: string;

  @Column({ name: 'address_postal_code', type: 'text', nullable: true })
  addressPostalCode!: string | null;

  @Column({ name: 'contact_name', type: 'text' })
  contactName!: string;

  @Column({ name: 'contact_email', type: 'text', nullable: true })
  contactEmail!: string | null;

  @Column({ name: 'contact_phone', type: 'text', nullable: true })
  contactPhone!: string | null;

  @Column({ name: 'representative_name', type: 'text', nullable: true })
  representativeName!: string | null;

  @Column({ name: 'representative_rut', type: 'text', nullable: true })
  representativeRut!: string | null;

  @Column({ name: 'payment_terms', type: 'text', nullable: true })
  paymentTerms!: string | null;

  @Column({ type: 'integer', default: 1 })
  version!: number;

  @Column({ name: 'created_at', type: 'timestamptz', default: () => 'clock_timestamp()' })
  createdAt!: Date;

  @Column({ name: 'updated_at', type: 'timestamptz', default: () => 'clock_timestamp()' })
  updatedAt!: Date;

  @Column({ name: 'deleted_at', type: 'timestamptz', nullable: true })
  deletedAt!: Date | null;
}
