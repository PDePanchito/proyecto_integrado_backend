const assert = require('node:assert/strict');
const { test } = require('node:test');
const { normalizeRutSearch } = require('../dist/parties/rut-input.js');

test('RUT search normalizes only complete dotted seven- and eight-digit forms', () => {
  for (const [value, expected] of [
    ['1.234.567-4', '1234567-4'], ['66.666.666-6', '66666666-6'],
    ['1.234.567-k', '1234567-K'], ['12.345.678-k', '12345678-K'], ['12.345.678-K', '12345678-K'],
  ]) assert.equal(normalizeRutSearch(value), expected);
});

test('RUT search preserves names, undotted and partial values, and similar formats', () => {
  for (const value of [
    'Frío S.A.', '1.000', '66666666-6', '12345678-k', '66.666', '66.666.666',
    'Empresa 66.666.666-6', '66.666.666-6 Empresa', '166.666.666-6', '6.66.666-6',
    '66.666.66-6', '66x666x666-6', '66 666 666-6', '66.666.6666-6',
    '66.666.666-X', '66.666.666-66', '66.666.6666', '66.666.666–6',
    ' 66.666.666-6 ', '%66.666.666-6', '66.666.666-6_', '\\66.666.666-6', '',
  ]) assert.equal(normalizeRutSearch(value), value);
});
