import { Column, Entity, PrimaryGeneratedColumn, Unique } from 'typeorm';

@Entity({ schema: 'public', name: 'parties' })
@Unique('parties_rut_key_unique', ['rutKey'])
export class Party {
  @PrimaryGeneratedColumn('identity', {
    type: 'integer', generatedIdentity: 'ALWAYS', primaryKeyConstraintName: 'parties_pkey',
  })
  id!: number;

  @Column({ type: 'text' })
  rut!: string;

  @Column({
    name: 'rut_key', type: 'text', generatedType: 'STORED',
    asExpression: "upper(regexp_replace(rut, '[.[:space:]]', '', 'g'))",
    insert: false, update: false,
  })
  rutKey!: string;

  @Column({ name: 'legal_name', type: 'text' })
  legalName!: string;

  @Column({ name: 'business_line', type: 'text' })
  businessLine!: string;

  @Column({ name: 'created_at', type: 'timestamptz', default: () => 'clock_timestamp()' })
  createdAt!: Date;

  @Column({ name: 'updated_at', type: 'timestamptz', default: () => 'clock_timestamp()' })
  updatedAt!: Date;
}
