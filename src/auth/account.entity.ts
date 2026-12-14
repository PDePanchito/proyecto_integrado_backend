import { Column, Entity, PrimaryGeneratedColumn } from 'typeorm';
import { type AccountRole, accountRoles } from './account-role';

@Entity({ schema: 'public', name: 'accounts' })
export class Account {
  @PrimaryGeneratedColumn('identity', { type: 'integer', generatedIdentity: 'ALWAYS' })
  id!: number;

  @Column({ type: 'text' })
  username!: string;

  @Column({
    name: 'username_key', type: 'text', unique: true, generatedType: 'STORED',
    asExpression: "lower(regexp_replace(username, '^[[:space:]]+|[[:space:]]+$', '', 'g'))",
    insert: false, update: false,
  })
  usernameKey!: string;

  @Column({ name: 'display_name', type: 'text' })
  displayName!: string;

  @Column({ name: 'verified_work_phone', type: 'text', nullable: true, select: false })
  verifiedWorkPhone!: string | null;

  @Column({ name: 'password_hash', type: 'text', select: false })
  passwordHash!: string;

  @Column({ type: 'enum', enum: [...accountRoles], enumName: 'account_role' })
  role!: AccountRole;

  @Column({ name: 'is_active', type: 'boolean', default: true })
  isActive!: boolean;

  @Column({ name: 'failed_attempts', type: 'smallint', default: 0 })
  failedAttempts!: number;

  @Column({ name: 'locked_until', type: 'timestamptz', nullable: true })
  lockedUntil!: Date | null;
}
