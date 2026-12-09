import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';
import type { Supplier } from './supplier.entity';

export const bankAccountTypes = ['corriente', 'vista', 'ahorro'] as const;
export type BankAccount = { bank: string; accountType: (typeof bankAccountTypes)[number]; accountNumber: string };

const prefix = 'v1:';

function key() {
  const value = process.env.SUPPLIER_BANK_DATA_KEY ?? '';
  if (!/^[A-Za-z0-9_-]{43}$/.test(value)) throw new Error('Invalid supplier bank data configuration.');
  return Buffer.from(value, 'base64url');
}

// Binding the ciphertext to its party keeps a value copied into another supplier row from decrypting.
const associatedData = (partyId: number) => Buffer.from(`omega:supplier-bank-account:${partyId}`);

export function encryptAccountNumber(partyId: number, accountNumber: string) {
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', key(), iv, { authTagLength: 16 });
  cipher.setAAD(associatedData(partyId));
  const encrypted = Buffer.concat([cipher.update(accountNumber, 'utf8'), cipher.final()]);
  return prefix + Buffer.concat([iv, cipher.getAuthTag(), encrypted]).toString('base64url');
}

export function decryptAccountNumber(partyId: number, value: string) {
  if (!value.startsWith(prefix)) throw new Error('Unsupported supplier bank data format.');
  const raw = Buffer.from(value.slice(prefix.length), 'base64url');
  const decipher = createDecipheriv('aes-256-gcm', key(), raw.subarray(0, 12), { authTagLength: 16 });
  decipher.setAAD(associatedData(partyId));
  decipher.setAuthTag(raw.subarray(12, 28));
  return Buffer.concat([decipher.update(raw.subarray(28)), decipher.final()]).toString('utf8');
}

export function readBankAccount(supplier: Supplier): BankAccount | null {
  if (supplier.bankName === null || supplier.bankAccountType === null || supplier.bankAccountNumberCiphertext === null) return null;
  return {
    bank: supplier.bankName, accountType: supplier.bankAccountType as BankAccount['accountType'],
    accountNumber: decryptAccountNumber(supplier.partyId, supplier.bankAccountNumberCiphertext),
  };
}

export function bankAccountColumns(partyId: number, account: BankAccount | null) {
  return {
    bankName: account?.bank ?? null, bankAccountType: account?.accountType ?? null,
    bankAccountNumberCiphertext: account ? encryptAccountNumber(partyId, account.accountNumber) : null,
  };
}

export const sameBankAccount = (a: BankAccount | null, b: BankAccount | null) => a === b
  || (a !== null && b !== null && a.bank === b.bank && a.accountType === b.accountType && a.accountNumber === b.accountNumber);
