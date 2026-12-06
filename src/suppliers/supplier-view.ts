import { canonicalRut } from '../parties/rut-input';
import type { Party } from '../parties/party.entity';
import type { BankAccount } from './supplier-bank-account';
import type { Supplier } from './supplier.entity';

// Bank data is included only when the caller passes it, so no serializer path can leak it by default.
export function supplierView(supplier: Supplier, party: Party = supplier.party, bank?: { account: BankAccount | null }) {
  const head = {
    id: supplier.id, partyId: party.id, supplierCode: supplier.supplierCode, rut: canonicalRut(party.rut),
    legalName: party.legalName, businessLine: party.businessLine,
    contact: { name: supplier.contactName, email: supplier.contactEmail, phone: supplier.contactPhone },
    paymentDays: supplier.paymentDays, paymentTerms: supplier.paymentTerms,
  };
  const tail = {
    isActive: supplier.isActive, version: supplier.version,
    createdAt: supplier.createdAt.toISOString(), updatedAt: supplier.updatedAt.toISOString(),
  };
  return bank ? { ...head, bankAccount: bank.account, ...tail } : { ...head, ...tail };
}
