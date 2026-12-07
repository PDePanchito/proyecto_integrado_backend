import { z } from 'zod';

export function canonicalRut(value: string) {
  return value.replace(/[.\s]/g, '').toUpperCase();
}

export function normalizeRutSearch(value: string) {
  return /^\d{1,2}\.\d{3}\.\d{3}-[\dkK]$/.test(value) ? value.replace(/\./g, '').toUpperCase() : value;
}

export function withoutControls(value: string) {
  return [...value].every(character => character.charCodeAt(0) >= 32 && character.charCodeAt(0) !== 127);
}

function validRut(value: string) {
  if (!/^[1-9][0-9]{0,7}-[0-9K]$/.test(value)) return false;
  const [digits, dv] = value.split('-');
  let sum = 0;
  let weight = 2;
  for (const digit of [...digits].reverse()) {
    sum += Number(digit) * weight;
    weight = weight === 7 ? 2 : weight + 1;
  }
  const remainder = 11 - sum % 11;
  return dv === (remainder === 11 ? '0' : remainder === 10 ? 'K' : String(remainder));
}

export const rutSchema = z.string().refine(withoutControls, 'INVALID_FORMAT')
  .trim().min(1, 'REQUIRED').max(32, 'OUT_OF_RANGE')
  .transform(canonicalRut).refine(validRut, 'INVALID_FORMAT');
