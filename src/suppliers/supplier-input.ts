import { z } from 'zod';
import { RequestValidationError, type ValidationDetail } from '../http/request-validation.error';
import { contact, parse, queryInteger, text, version } from '../clients/client-input';
import { rutSchema, withoutControls } from '../parties/rut-input';
import { bankAccountTypes } from './supplier-bank-account';

const supplierCode = z.string().refine(withoutControls, 'INVALID_FORMAT').trim().min(1, 'REQUIRED').max(40, 'OUT_OF_RANGE')
  .transform(value => value.toUpperCase()).pipe(z.string().regex(/^[A-Z0-9][A-Z0-9_-]{0,39}$/, 'INVALID_FORMAT'));
const paymentDays = z.number().int().min(0, 'OUT_OF_RANGE').max(365, 'OUT_OF_RANGE');
const accountNumber = z.string().refine(withoutControls, 'INVALID_FORMAT')
  .transform(value => value.replace(/\s/g, '').toUpperCase())
  .pipe(z.string().min(1, { error: 'REQUIRED', abort: true }).max(30, { error: 'OUT_OF_RANGE', abort: true })
    .regex(/^[0-9A-Z][0-9A-Z-]{3,29}$/, 'INVALID_FORMAT'));
const bankAccount = z.strictObject({
  bank: text(100),
  accountType: z.string().refine(value => (bankAccountTypes as readonly string[]).includes(value), 'INVALID_FORMAT')
    .transform(value => value as (typeof bankAccountTypes)[number]),
  accountNumber,
});
const fields = {
  supplierCode, rut: rutSchema, legalName: text(200), businessLine: text(200), contact, paymentDays,
  paymentTerms: text(500).nullable().optional(), bankAccount: bankAccount.nullable().optional(),
};
const create = z.strictObject(fields).superRefine((value, ctx) => {
  if (!value.contact.email && !value.contact.phone) {
    ctx.addIssue({ code: 'custom', path: ['contact'], message: 'REQUIRED' });
  }
});
const patch = z.strictObject({
  rut: fields.rut.optional(), legalName: fields.legalName.optional(), businessLine: fields.businessLine.optional(),
  contact: contact.partial().optional(), paymentDays: paymentDays.optional(), paymentTerms: fields.paymentTerms,
  bankAccount: fields.bankAccount, isActive: z.boolean().optional(), version,
}).superRefine((value, ctx) => {
  if (Object.keys(value).every(key => key === 'version')) {
    ctx.addIssue({ code: 'custom', path: [], message: 'REQUIRED' });
  }
});

export const createSupplierInput = (input: unknown) => parse(create, input);
export const patchSupplierInput = (input: unknown) => parse(patch, input);

export function suppliersQueryInput(input: unknown) {
  return parse(z.strictObject({
    q: text(100).optional(),
    isActive: z.string().refine(value => value === 'true' || value === 'false', 'INVALID_FORMAT')
      .transform(value => value === 'true').optional(),
    limit: queryInteger(1, 100).optional().default(20),
    offset: queryInteger(0, 2147483647).optional().default(0),
  }), input, 'query');
}

export function duplicates(fieldsInUse: ('rut' | 'supplierCode')[]): never {
  throw new RequestValidationError(fieldsInUse.map((field): ValidationDetail => ({ field, code: 'DUPLICATE' })));
}
