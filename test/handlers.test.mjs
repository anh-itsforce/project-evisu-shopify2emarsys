import test from 'node:test';
import assert from 'node:assert/strict';
import { createHandlers } from '../src/handlers.mjs';

function fixture(overrides = {}) {
  const calls = { reads: [], executions: [], sync: [] };
  const stores = { stores: { demo: { shopName: 'demo', apiKey: 'fake-key', password: 'fake-password' } } };
  const emarsys = { API_USERNAME: 'fake-user', API_PASSWORD: 'fake-password' };
  const env = { SSM_PARAMETER_PATH: '/stores', EMARSYS_PARAMETER_PATH: '/emarsys', STATE_MACHINE_ARN: 'arn:example', SHOPIFY_API_VERSION: '2026-07' };
  const handlers = createHandlers({
    env,
    workflow: { assertCollecting: async () => {}, collect: async () => {} },
    readParameter: async params => { calls.reads.push(params); return { Parameter: { Value: JSON.stringify(params.Name === '/stores' ? stores : emarsys) } }; },
    startExecution: async params => { calls.executions.push(params); return { executionArn: 'execution-1' }; },
    syncContacts: async (...args) => { calls.sync.push(args); },
    ...overrides,
  });
  return { ...handlers, calls, stores, emarsys, env };
}

test('starter sends only store keys; EventBridge event id supplies stable execution name', async () => {
  const f = fixture(); await f.mainHandler({ id: 'event-1' });
  assert.deepEqual(f.calls.executions, [{ stateMachineArn: 'arn:example', input: '{"stores":["demo"]}', name: 'event-1' }]);
  assert.deepEqual(f.calls.reads, [{ Name: '/stores', WithDecryption: true }]);
});
test('manual trigger leaves execution name to AWS', async () => {
  const f = fixture(); await f.mainHandler({}); assert.equal('name' in f.calls.executions[0], false);
});
test('completed duplicate scheduled execution is acknowledged', async () => {
  const f = fixture({ startExecution: async () => { throw Object.assign(new Error('exists'), { name: 'ExecutionAlreadyExists' }); } });
  assert.equal((await f.mainHandler({ id: 'event-1' })).duplicate, true);
});
test('starter failures reject rather than returning a successful Lambda invocation', async () => {
  const f = fixture({ startExecution: async () => { throw new Error('denied'); } });
  await assert.rejects(f.mainHandler(), /denied/);
});
test('empty stores cannot launch a misleading successful workflow', async () => {
  const f = fixture(); f.stores.stores = {}; await assert.rejects(f.mainHandler(), /No stores/); assert.equal(f.calls.executions.length, 0);
});
test('worker accepts the batched workflow contract and reads credentials separately', async () => {
  const f = fixture(); const result = await f.processStoreHandler({ storeName: 'demo', runId: 'test-run' });
  assert.equal(result.statusCode, 200);
  assert.equal(typeof f.calls.sync[0][2].collectCandidates, 'function');
  assert.deepEqual(f.calls.sync.map(args => args.slice(0, 2)), [[{ shopName: 'demo', apiKey: 'fake-key', password: 'fake-password', apiVersion: '2026-07' }, f.emarsys]]);
  assert.deepEqual(f.calls.reads.map(x => x.Name), ['/stores', '/emarsys']);
  assert.doesNotMatch(JSON.stringify(result), /fake-password/);
});
test('worker rejects malformed and inherited store names without synchronizing', async () => {
  const f = fixture();
  for (const value of [{ storeName: 'demo' }, '', null, 'toString', 'missing']) await assert.rejects(f.processStoreHandler(value));
  assert.equal(f.calls.sync.length, 0);
});
test('sync failure propagates to Step Functions', async () => {
  const f = fixture({ syncContacts: async () => { throw new Error('sync failed'); } });
  await assert.rejects(f.processStoreHandler({ storeName: 'demo', runId: 'test-run' }), /Store synchronization failed/);
});
test('missing Emarsys credentials fail before customer writes', async () => {
  const f = fixture(); delete f.emarsys.API_PASSWORD;
  await assert.rejects(f.processStoreHandler({ storeName: 'demo', runId: 'test-run' }), /Incomplete Emarsys/); assert.equal(f.calls.sync.length, 0);
});
test('SSM failure propagates without starting a workflow', async () => {
  const f = fixture({ readParameter: async () => { throw new Error('ssm unavailable'); } });
  await assert.rejects(f.mainHandler(), /ssm unavailable/); assert.equal(f.calls.executions.length, 0);
});

test('malformed SSM JSON is rejected without exposing its value', async () => {
  const f = fixture({ readParameter: async () => ({ Parameter: { Value: 'private-secret-invalid-json' } }) });
  await assert.rejects(f.mainHandler(), e => e.message === 'Invalid JSON in SSM configuration');
});

test('single-store local handler supplies an upsert-only collector without requiring workflow metadata', async () => {
  const f = fixture({ workflow: undefined });
  await f.upsertStoreHandler('demo');
  assert.equal(f.calls.sync.length, 1);
  assert.equal(typeof f.calls.sync[0][2].collectCandidates, 'function');
  await f.calls.sync[0][2].collectCandidates(['fixture@example.com']);
});
