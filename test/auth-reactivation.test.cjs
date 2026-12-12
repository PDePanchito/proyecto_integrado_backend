require('reflect-metadata');
const assert = require('node:assert/strict');
const { test } = require('node:test');
const { AuthController } = require('../dist/auth/auth.controller');
const { configureAuthHttp } = require('../dist/auth/auth-http');
const { reactivateAccount } = require('../dist/auth/reactivate-account');

test('reactivation registers POST/204 and applies auth transport checks before the handler', () => {
  const method = AuthController.prototype.reactivate;
  assert.equal(Reflect.getMetadata('path', method), 'accounts/:id/reactivate');
  assert.equal(Reflect.getMetadata('method', method), 1);
  assert.equal(Reflect.getMetadata('__httpCode__', method), 204);
  const middleware = [];
  const origin = process.env.FRONTEND_ORIGIN || 'https://omega.example.test';
  const previous = process.env.FRONTEND_ORIGIN;
  process.env.FRONTEND_ORIGIN = origin;
  try { configureAuthHttp({ use: (_path, fn) => middleware.push(fn) }); }
  finally {
    if (previous === undefined) delete process.env.FRONTEND_ORIGIN;
    else process.env.FRONTEND_ORIGIN = previous;
  }
  for (const [headers, query, code] of [
    [{ origin, 'x-omega-request': '1' }, {}, undefined],
    [{ origin: origin + '.evil', 'x-omega-request': '1' }, {}, 'REQUEST_ORIGIN_REJECTED'],
    [{ origin }, {}, 'REQUEST_ORIGIN_REJECTED'],
    [{ origin, 'x-omega-request': '1' }, { q: 'private' }, 'VALIDATION_FAILED'],
    [{ origin, 'x-omega-request': '1', 'content-length': '2' }, {}, 'VALIDATION_FAILED'],
  ]) {
    const req = { path: '/accounts/1/reactivate', method: 'POST', query, headers, get: name => headers[name] };
    const res = { locals: {}, set: (name, value) => assert.deepEqual([name, value], ['Cache-Control', 'no-store']) };
    middleware[0](req, res, error => assert.equal(error?.details ? 'VALIDATION_FAILED' : error?.code, code));
  }
});

test('reactivation validates IDs after the session and role, and locks accounts before session verification', async () => {
  for (const role of ['management', 'finance', 'warehouse', 'supervisor', 'technician', 'reader']) {
    for (const rawId of ['0', '-1', '01', '1.0', '1e0', '2147483648', 'bad']) {
      let locked = false;
      const session = { roleAtLogin: role, startedAt: new Date(), lastActivityAt: new Date() };
      const denied = role === 'management' ? 'NOT_FOUND' : 'FORBIDDEN';
      const manager = {
        async findOne(_entity, options) { if (options.lock) assert.ok(locked); return session; },
        async find(_entity, options) {
          assert.deepEqual(options, { where: [{ id: 1 }], order: { id: 'ASC' }, lock: { mode: 'for_no_key_update' } });
          locked = true; return [{ id: 1, isActive: true }];
        },
        async query(sql, args) {
          if (sql.startsWith('SELECT')) return [{ now: new Date() }];
          assert.match(sql, /INSERT INTO public\.account_deactivation_events/);
          assert.deepEqual(args, [1, null, 'denied']);
          return [{ id: 'audit-event', occurred_at: session.startedAt }];
        },
      };
      const outbox = { insert: async (transaction, event) => {
        assert.equal(transaction, manager);
        assert.deepEqual(event, { eventId: 'audit-event', occurredAt: session.startedAt, module: 'auth', entity: 'account',
          actor: { kind: 'user', userId: 1 }, action: 'auth.account_change_denied', recordId: null, outcome: 'failure',
          details: { operation: 'reactivate', reason: denied } });
      } };
      assert.equal(await reactivateAccount(manager, outbox, { accountId: 1, id: 'synthetic' }, rawId), denied);
    }
  }
});
