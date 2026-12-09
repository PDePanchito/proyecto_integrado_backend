const assert = require('node:assert/strict');
const { randomBytes } = require('node:crypto');
const test = require('node:test');
const { decryptAccountNumber, encryptAccountNumber } = require('../dist/suppliers/supplier-bank-account');

const useKey = value => {
  if (value === undefined) delete process.env.SUPPLIER_BANK_DATA_KEY;
  else process.env.SUPPLIER_BANK_DATA_KEY = value;
};

test('account numbers round trip with a fresh IV and always fit the database format', () => {
  useKey(randomBytes(32).toString('base64url'));
  for (const number of ['1234', 'DEMO-0000-0001', '9'.repeat(30)]) {
    const first = encryptAccountNumber(7, number), second = encryptAccountNumber(7, number);
    assert.notEqual(first, second);
    for (const value of [first, second]) {
      assert.match(value, /^v1:[A-Za-z0-9_-]{43,78}$/);
      assert.equal(value.includes(number), false);
      assert.equal(decryptAccountNumber(7, value), number);
    }
  }
});

test('ciphertext does not decrypt for another party, after tampering, with another key or in another format', () => {
  useKey(randomBytes(32).toString('base64url'));
  const value = encryptAccountNumber(7, 'DEMO-0000-0001');
  assert.throws(() => decryptAccountNumber(8, value));
  const raw = Buffer.from(value.slice(3), 'base64url');
  for (const index of [0, 11, 12, 27, 28, raw.length - 1]) {
    const copy = Buffer.from(raw);
    copy[index] ^= 1;
    assert.throws(() => decryptAccountNumber(7, 'v1:' + copy.toString('base64url')));
  }
  assert.throws(() => decryptAccountNumber(7, 'v1:' + raw.subarray(0, 27).toString('base64url')));
  for (const other of [value.slice(3), 'v2:' + value.slice(3), '']) {
    assert.throws(() => decryptAccountNumber(7, other), { message: 'Unsupported supplier bank data format.' });
  }
  useKey(randomBytes(32).toString('base64url'));
  assert.throws(() => decryptAccountNumber(7, value));
});

test('a missing or malformed key fails closed without exposing the account number', () => {
  const valid = randomBytes(32).toString('base64url');
  useKey(valid);
  const value = encryptAccountNumber(7, 'DEMO-0000-0001');
  for (const key of [undefined, '', 'short', randomBytes(32).toString('base64'), randomBytes(31).toString('base64url'),
    randomBytes(33).toString('base64url'), valid.slice(1) + '+', ` ${valid}`]) {
    useKey(key);
    for (const run of [() => encryptAccountNumber(7, 'DEMO-0000-0001'), () => decryptAccountNumber(7, value)]) {
      assert.throws(run, error => error.message === 'Invalid supplier bank data configuration.' && !String(error.stack).includes('DEMO'));
    }
  }
});
