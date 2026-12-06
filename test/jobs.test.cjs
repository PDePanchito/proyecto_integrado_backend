const assert = require('node:assert/strict');
const { test } = require('node:test');
const { randomUUID } = require('node:crypto');
const input = require('../dist/jobs/jobs-input.js');
const { jobRequestHash } = require('../dist/jobs/jobs-idempotency.js');
const { auditEventSchema } = require('../dist/audit/audit-event.js');
const body = { jobCode: 'OBR-001', name: 'Demo', location: 'Lugar', clientId: 1, supervisorId: 2,
  startDate: '0001-01-01', endDate: '9999-12-31' };
const bad = (fn, field, code) => assert.throws(fn, error => error.details?.some(d => d.field === field && d.code === code));

test('D3 strict create normalizes text and keeps civil dates as strings', () => {
  const value = input.createJobInput({ ...body, name: ' Demo ', description: '  ' });
  assert.equal(value.name, 'Demo'); assert.equal(value.description, null); assert.deepEqual(value.technicianIds, []);
  assert.equal(value.startDate, '0001-01-01'); assert.equal(value.endDate, '9999-12-31');
  for (const field of ['status', 'jobId', 'closedAt', 'budget', 'createdAt', 'version']) bad(() => input.createJobInput({ ...body, [field]: 1 }), 'body', 'UNEXPECTED_PARAMETER');
  for (const field of ['name', 'location']) for (const value of [null, '', '  ']) bad(() => input.createJobInput({ ...body, [field]: value }), field, 'REQUIRED');
  bad(() => input.createJobInput({ ...body, name: 'Demo\n' }), 'name', 'INVALID_FORMAT');
  bad(() => input.createJobInput({ ...body, jobCode: 'obr-001' }), 'jobCode', 'INVALID_FORMAT');
});
test('D3 dates validate Gregorian leap days and bounds without time zones', () => {
  for (const value of ['0001-01-01', '9999-12-31', '2000-02-29', '2024-02-29', '0099-12-31']) assert.equal(input.civilDate.parse(value), value);
  for (const value of ['0000-01-01', '10000-01-01', '1900-02-29', '2026-02-29', '2026-04-31', '2026-1-01', '2026-01-01T00:00:00Z']) assert.equal(input.civilDate.safeParse(value).success, false);
  bad(() => input.requireInterval('2026-02-01', '2026-01-01'), 'endDate', 'OUT_OF_RANGE');
});
test('D3 PATCH and PUT require versions and reject immutable or lifecycle fields', () => {
  bad(() => input.patchJobInput({ version: 1 }), 'body', 'REQUIRED');
  for (const version of [0, -1, 1.5, 2147483648]) bad(() => input.patchJobInput({ version, name: 'Demo' }), 'version', 'OUT_OF_RANGE');
  bad(() => input.patchJobInput({ version: '1', name: 'Demo' }), 'version', 'INVALID_TYPE');
  for (const field of ['jobCode', 'status', 'supervisorId', 'technicianIds']) bad(() => input.patchJobInput({ version: 1, [field]: 1 }), 'body', 'UNEXPECTED_PARAMETER');
  bad(() => input.assignmentsInput({ version: 1, supervisorId: 2 }), 'technicianIds', 'REQUIRED');
  bad(() => input.assignmentsInput({ version: 1, supervisorId: 2, technicianIds: [3, 3] }), 'technicianIds.1', 'DUPLICATE');
  bad(() => input.assignmentsInput({ version: 1, supervisorId: 2, technicianIds: Array.from({ length: 101 }, (_, i) => i + 3) }), 'technicianIds', 'OUT_OF_RANGE');
  assert.equal(input.patchJobInput({ version: 2147483647, description: '' }).description, null);
});
test('D3 collection inputs are strict, agenda status required and jobs status optional', () => {
  assert.deepEqual(input.jobsQueryInput({}), { limit: 20, offset: 0 });
  bad(() => input.agendaQueryInput({}), 'query.status', 'REQUIRED');
  for (const fn of [input.jobsQueryInput, input.assignableQueryInput]) for (const q of ['', '  ', 'x'.repeat(101), ['a', 'b'], { x: 'a' }]) {
    assert.throws(() => fn({ role: 'supervisor', q }));
  }
  for (const limit of ['-1', '+1', '1.5', '101', ['1', '2'], { x: '1' }]) assert.throws(() => input.jobsQueryInput({ limit }));
  assert.throws(() => input.jobsQueryInput({ sort: 'id' }));
  assert.equal(input.assignableQueryInput({ role: 'supervisor', q: ' Demo ' }).q, 'Demo');
});
test('D3 receipt hashes canonicalize object keys and preserve raw scalar/array/omission changes', () => {
  assert.equal(jobRequestHash({ a: 1, b: { z: 2, y: 3 } }), jobRequestHash({ b: { y: 3, z: 2 }, a: 1 }));
  for (const other of [{ ...body, technicianIds: [] }, { ...body, description: null }, { ...body, name: ' Demo ' }]) assert.notEqual(jobRequestHash(body), jobRequestHash(other));
  assert.notEqual(jobRequestHash({ ids: [1, 2] }), jobRequestHash({ ids: [2, 1] }));
});
test('D3 audit schemas reject private fields and unsorted or duplicate identifiers', () => {
  const event = { eventId: randomUUID(), occurredAt: new Date(), actor: { kind: 'user', userId: 1 }, module: 'jobs',
    entity: 'job', recordId: 1, outcome: 'success', action: 'job.create', details: { clientId: 1, supervisorId: 2, technicianIds: [3, 4] } };
  assert.equal(auditEventSchema.safeParse(event).success, true);
  for (const technicianIds of [[4, 3], [3, 3]]) assert.equal(auditEventSchema.safeParse({ ...event, details: { ...event.details, technicianIds } }).success, false);
  for (const field of ['name', 'location', 'description', 'password', 'body']) assert.equal(auditEventSchema.safeParse({ ...event, details: { ...event.details, [field]: 'synthetic' } }).success, false);
});
