import test from 'node:test';
import assert from 'node:assert/strict';
import { syncCrossStorePlan } from '../local-scripts/cross-store-sync.mjs';
const stores = Object.fromEntries(['hk', 'us'].map(code => [`evisu-${code}`, { shopName: `evisu-${code}`, apiKey: 'fake', password: 'fake' }]));
const plan = { rowCount: 1, tasks: [{ rows: [2], email: 'x@example.invalid', store: 'evisu-hk' }] };
function fixture(lookup) {
  const calls = { checks: [], puts: [], deletes: [] };
  const options = {
    execute: true, log: () => {}, sleep: async () => {},
    createShopify: cred => ({ store: cred.shopName, graphql: async () => ({ shop: { name: cred.shopName } }) }),
    findCustomer: async client => { calls.checks.push(client.store); return lookup(client.store); },
    syncRecords: async (customers, scope, creds, opts) => {
      await (await opts.createEmarsys()).put('', { contacts: [{ '3': 'x@example.invalid', '1': scope.store }] });
    },
    createEmarsys: async () => ({
      put: async (path, payload) => { assert.equal(calls.checks.length, 2); calls.puts.push(payload); return { replyCode: 0, data: { errors: {} } }; },
      deleteContactsByEmail: async emails => { assert.equal(calls.checks.length, 2); calls.deletes.push(emails); },
    }),
  };
  return { calls, options };
}
const customer = state => ({ email_marketing_consent: { state } });
test('local checks unlisted stores too; subscription prevents delete and reconciles flags', async () => {
  const f = fixture(store => customer(store === 'evisu-us' ? 'subscribed' : 'unsubscribed'));
  const report = await syncCrossStorePlan(plan, stores, {}, f.options);
  assert.equal(report.complete, true); assert.equal(f.calls.deletes.length, 0);
  assert.equal(f.calls.puts[0].contacts[0]['18630'], false);
  assert.equal(f.calls.puts[0].contacts[0]['18632'], true);
});
test('local deletes only after all checks succeed with no subscription', async () => {
  const f = fixture(() => customer('unsubscribed'));
  const report = await syncCrossStorePlan(plan, stores, {}, f.options);
  assert.equal(report.complete, true); assert.equal(f.calls.deletes.length, 1); assert.equal(f.calls.puts.length, 0);
});
test('one check failure defers without any writes and still checks other stores', async () => {
  const f = fixture(store => { if (store === 'evisu-hk') throw new Error('429'); return customer('unsubscribed'); });
  const report = await syncCrossStorePlan(plan, stores, {}, f.options);
  assert.equal(report.results[0].status, 'deferred'); assert.equal(f.calls.checks.length, 2);
  assert.equal(f.calls.puts.length + f.calls.deletes.length, 0);
});
test('dry run and absent customers cannot delete', async () => {
  const f = fixture(() => null);
  const report = await syncCrossStorePlan(plan, stores, {}, f.options);
  assert.equal(report.results[0].status, 'not_found'); assert.equal(f.calls.deletes.length, 0);
  f.options.findCustomer = async () => customer('unsubscribed'); f.options.execute = false;
  await syncCrossStorePlan(plan, stores, {}, f.options);
  assert.equal(f.calls.deletes.length, 0);
});
test('partial upsert error is recorded as unknown and stops subsequent contacts', async () => {
  const f = fixture(() => customer('subscribed'));
  f.options.createEmarsys = async () => ({ put: async () => ({ replyCode: 0, data: { errors: { '0': 'rejected' } } }) });
  const report = await syncCrossStorePlan({ rowCount: 2, tasks: [...plan.tasks, { ...plan.tasks[0], email: 'y@example.invalid', rows: [3] }] }, stores, {}, f.options);
  assert.equal(report.results[0].status, 'write_failed_or_unknown'); assert.equal(report.results[1].status, 'pending');
});
