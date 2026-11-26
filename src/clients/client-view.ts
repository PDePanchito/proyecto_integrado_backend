import { canonicalRut } from '../parties/rut-input';
import type { Client } from './client.entity';
import type { Party } from '../parties/party.entity';

export function clientView(client: Client, party: Party = client.party) {
  return {
    id: client.id, partyId: party.id, rut: canonicalRut(party.rut),
    legalName: party.legalName, businessLine: party.businessLine,
    address: { line: client.addressLine, commune: client.addressCommune,
      region: client.addressRegion, postalCode: client.addressPostalCode },
    contact: { name: client.contactName, email: client.contactEmail, phone: client.contactPhone },
    representative: client.representativeName === null ? null : {
      name: client.representativeName, rut: client.representativeRut,
    },
    paymentTerms: client.paymentTerms, version: client.version,
    createdAt: client.createdAt.toISOString(), updatedAt: client.updatedAt.toISOString(),
  };
}
