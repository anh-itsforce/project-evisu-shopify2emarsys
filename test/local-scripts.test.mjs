import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { run } from '../local-scripts/run-store.mjs';

const env = { AWS_REGION: 'ap-southeast-1', SSM_PARAMETER_PATH: '/stores', EMARSYS_PARAMETER_PATH: '/emarsys' };

test('local CLI forwards the store key to the worker unchanged and awaits completion', async () => {
  const events = [];
  await run(['--store', 'store-key'], {
    env,
    loadWorker: async () => ({ upsertStoreHandler: async key => {
      await Promise.resolve(); events.push(key);
    } }),
    log: message => events.push(message),
  });
  assert.deepEqual(events, ['store-key', 'Subscribed contact upserts completed. Deletions require the all-store workflow.']);
});

test('help and invalid input never load the worker', async () => {
  const options = { env, loadWorker: () => { assert.fail('must not load worker'); }, log: () => {} };
  await run(['--help'], { ...options, env: {} });
  for (const args of [[], ['--store', ' '], ['--all'], ['store-key']]) {
    await assert.rejects(run(args, options));
  }
  for (const key of Object.keys(env)) {
    await assert.rejects(run(['--store', 'demo'], { ...options, env: { ...env, [key]: '' } }), new RegExp(key));
  }
});

test('worker failure propagates without success output or retry', async () => {
  let calls = 0;
  await assert.rejects(run(['--store', 'demo'], {
    env,
    loadWorker: async () => ({ upsertStoreHandler: async () => { calls++; throw new Error('fixture failure'); } }),
    log: () => assert.fail('must not report success'),
  }), /fixture failure/);
  assert.equal(calls, 1);
});

test('executable exits nonzero and does not echo invalid argument contents', () => {
  const result = spawnSync(process.execPath, ['local-scripts/run-store.mjs', '--secret=fixture-secret'], {
    cwd: new URL('../', import.meta.url), encoding: 'utf8',
  });
  assert.equal(result.status, 1);
  assert.match(result.stderr, /Local synchronization failed/);
  assert.doesNotMatch(result.stdout + result.stderr, /fixture-secret/);
});
