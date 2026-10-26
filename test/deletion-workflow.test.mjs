import test from 'node:test';
import assert from 'node:assert/strict';
import { createDeletionWorkflow } from '../src/deletionWorkflow.mjs';
import { findCustomerByEmail } from '../src/shopifyCustomers.mjs';
import { syncCustomerRecords } from '../src/contactService.mjs';
import { readFileSync } from 'node:fs';

function fixture(options = {}) {
  const rows = new Map();
  const calls = { checks: [], deletes: [] };
  const stores = Object.fromEntries(['a', 'b', 'c'].map(n => [n, { shopName: n, apiKey: 'fake', password: 'fake' }]));
  let timestamp = 1_800_000_000_000;
  const repository = {
    get: async (run, key) => rows.get(`${run}:${key}`),
    create: async row => { assert.equal(rows.has(`${row.runId}:${row.key}`), false); rows.set(`${row.runId}:${row.key}`, { ...row }); },
    put: async row => rows.set(`${row.runId}:${row.key}`, { ...row }),
    patch: async (run, key, values) => Object.assign(rows.get(`${run}:${key}`), values),
    resolve: async (run, key, revision) => {
      if (rows.get(`${run}:${key}`)?.revision !== revision) return false;
      rows.delete(`${run}:${key}`); return true;
    },
    page: async (run, cursor, limit) => {
      const items = [...rows.values()].filter(r => r.runId === run && r.key.startsWith('candidate#') && (!cursor || r.key > cursor)).sort((a,b) => a.key.localeCompare(b.key));
      return { items: items.slice(0, limit), cursor: items.length > limit ? items[limit - 1].key : null };
    },
  };
  const workflow = createDeletionWorkflow({ repository, now: () => timestamp,
    env: { SSM_PARAMETER_PATH: '/stores', EMARSYS_PARAMETER_PATH: '/emarsys' },
    readParameter: async p => ({ Parameter: { Value: JSON.stringify(p.Name === '/stores' ? { stores } : { API_USERNAME: 'fake', API_PASSWORD: 'fake' }) } }),
    createShopify: creds => { assert.equal(creds.timeout, 10000); assert.equal(creds.maxRetries, 0); return creds; },
    findCustomer: async (shop, email, opts) => { calls.checks.push([shop.shopName, email]); opts.beforePage(); return options.lookup?.(shop.shopName, email) ?? null; },
    createEmarsys: async () => ({ deleteContactsByEmail: async emails => { calls.deletes.push(emails); if (options.deleteError) throw new Error('unknown outcome'); } }),
  });
  const context = { getRemainingTimeInMillis: () => options.remaining ?? 290000 };
  async function prepare(emails = ['x@example.com']) {
    const run = await workflow.initialize({ executionId: 'execution:fixture' });
    await workflow.collect(run.runId, emails);
    return workflow.ready(run);
  }
  return { workflow, repository, rows, stores, calls, context, prepare, advance: ms => { timestamp += ms; } };
}

test('collection deduplicates emails, never deletes, and requires phase barrier', async () => {
  const f = fixture(); const run = await f.workflow.initialize({ executionId: 'x' });
  await f.workflow.collect(run.runId, [' X@EXAMPLE.COM ', 'x@example.com']);
  assert.equal(f.rows.size, 3); assert.equal(f.calls.deletes.length, 0);
  await assert.rejects(f.workflow.batch(run, f.context), /phase/);
  await f.workflow.ready(run);
  await assert.rejects(f.workflow.collect(run.runId, ['y@example.com']), /phase/);
});
test('deletes only after all configured stores were successfully checked', async () => {
  const f = fixture({ lookup: () => ({ email_marketing_consent: { state: 'unsubscribed' } }) });
  const result = await f.workflow.batch(await f.prepare(), f.context);
  assert.deepEqual(f.calls.checks.map(x => x[0]), ['a','b','c']);
  assert.deepEqual(f.calls.deletes, [['x@example.com']]);
  assert.equal(result.counts.deleted, 1);
  assert.doesNotMatch(JSON.stringify(result), /example.com|fake/);
});
test('a subscription in any store prevents deletion, even when another store has no customer', async () => {
  const f = fixture({ lookup: store => store === 'b' ? { email_marketing_consent: { state: 'subscribed' } } : null });
  const result = await f.workflow.batch(await f.prepare(), f.context);
  assert.equal(result.counts.protected, 1); assert.equal(f.calls.checks.length, 3); assert.equal(f.calls.deletes.length, 0);
});
test('one failed store check defers and a later resume rechecks every store', async () => {
  let fail = true;
  const f = fixture({ lookup: store => { if (store === 'b' && fail) throw new Error('Shopify 429'); return null; } });
  const run = await f.prepare();
  assert.equal((await f.workflow.batch(run, f.context)).counts.deferred, 1);
  assert.equal(f.calls.deletes.length, 0);
  fail = false; f.calls.checks.length = 0;
  const resumed = await f.workflow.initialize({ resumeRunId: run.runId });
  assert.equal(resumed.resume, true);
  await f.workflow.batch(resumed, f.context);
  assert.deepEqual(f.calls.checks.map(x => x[0]), ['a','b','c']); assert.equal(f.calls.deletes.length, 1);
});
test('low remaining time and configuration drift defer without deletion', async () => {
  const f = fixture({ remaining: 80000 });
  assert.equal((await f.workflow.batch(await f.prepare(), f.context)).counts.deferred, 1);
  assert.equal(f.calls.deletes.length, 0);
  const g = fixture(); const run = await g.prepare(); delete g.stores.c;
  assert.equal((await g.workflow.batch(run, g.context)).counts.deferred, 1); assert.equal(g.calls.deletes.length, 0);
  await assert.rejects(g.workflow.initialize({ resumeRunId: run.runId }), /configuration changed/);
});
test('ambiguous delete outcome is retained as deferred, not falsely completed', async () => {
  const f = fixture({ deleteError: true });
  assert.equal((await f.workflow.batch(await f.prepare(), f.context)).counts.deferred, 1);
});
test('pagination bounds each invocation and recovery preserves already deleted rows', async () => {
  const f = fixture(); const run = await f.prepare(Array.from({ length: 12 }, (_, i) => `x${i}@example.com`));
  const page = await f.workflow.batch(run, f.context);
  assert.equal(page.counts.deleted, 10); assert.equal(page.hasMore, true);
  await f.workflow.recover(run);
  assert.equal([...f.rows.values()].filter(r => r.status === 'deleted').length, 10);
  const next = await f.workflow.recover(page);
  assert.equal(next.hasMore, false);
  assert.equal([...f.rows.values()].filter(r => r.status === 'deferred').length, 2);
});
test('expired and incomplete runs cannot be resumed', async () => {
  const f = fixture(); const run = await f.workflow.initialize({ executionId: 'x' });
  await assert.rejects(f.workflow.initialize({ resumeRunId: run.runId }), /phase/);
  await f.workflow.ready(run); f.advance(8 * 86400000);
  await assert.rejects(f.workflow.batch(run, f.context), /unavailable/);
});
test('exact-email lookup rejects partial and ambiguous responses; no update-date filter', async () => {
  await assert.rejects(findCustomerByEmail({ graphql: async () => ({ customers: { edges: [], pageInfo: {} } }) }, 'x@example.com'), /Incomplete/);
  let queryText;
  const node = { id: 'gid://shopify/Customer/1', email: 'X@example.com', emailMarketingConsent: { marketingState: 'SUBSCRIBED' } };
  const found = await findCustomerByEmail({ graphql: async query => { queryText = query; return { customers: { edges: [{ node }], pageInfo: { hasNextPage: false } } }; } }, 'x@example.com');
  assert.equal(found.email_marketing_consent.state, 'subscribed'); assert.doesNotMatch(queryText, /updated_at/);
  await assert.rejects(findCustomerByEmail({ graphql: async () => ({ customers: { edges: [{ node }, { node: { ...node, id: 'gid://shopify/Customer/2' } }], pageInfo: { hasNextPage: false } } }) }, 'x@example.com'), /Ambiguous/);
});
test('scheduled collection keeps subscribed mappings and never calls deletion', async () => {
  const customer = { email: 'x@example.com', id: '1', created_at: '2026-01-01', updated_at: '2026-01-01', email_marketing_consent: { state: 'subscribed' } };
  const upserts = []; const candidates = [];
  await syncCustomerRecords([customer, { ...customer, email_marketing_consent: { state: 'unsubscribed' } }], { store: 'evisu-ap', shopName: 'AP' }, {}, {
    createEmarsys: async () => ({ put: async (_, body) => upserts.push(body), deleteContactsByEmail: async () => assert.fail('must not delete') }),
    collectCandidates: async emails => candidates.push(...emails),
  });
  assert.equal(upserts[0].contacts[0]['18629'], true); assert.deepEqual(candidates, ['x@example.com']);
});
test('ASL gates verification behind collection, catches batch failures, and bounds history', () => {
  const { States: s } = JSON.parse(readFileSync(new URL('../statemachine/sync.asl.json', import.meta.url)));
  assert.equal(s['Sync stores'].Next, 'Collection complete');
  assert.equal(s['Collection complete'].Next, 'Check batch');
  assert.equal(s['Check batch'].Catch[0].Next, 'Defer failed batch');
  assert.equal(s['Check batch'].TimeoutSeconds, 310);
  assert.equal(s['More candidates'].Choices[1].NumericGreaterThanEquals, 500);
  assert.equal(s['Continue execution'].Parameters.Input['resumeCursor.$'], '$.cursor');
});

test('explicit null consent follows non-subscription rule but missing consent data is rejected', async () => {
  const node = { id: 'gid://shopify/Customer/1', email: 'x@example.com', emailMarketingConsent: null };
  const client = { graphql: async () => ({ customers: { edges: [{ node }], pageInfo: { hasNextPage: false } } }) };
  assert.equal((await findCustomerByEmail(client, 'x@example.com')).email_marketing_consent.state, 'not_subscribed');
  delete node.emailMarketingConsent;
  await assert.rejects(findCustomerByEmail(client, 'x@example.com'), /Incomplete/);
  node.emailMarketingConsent = {};
  await assert.rejects(findCustomerByEmail(client, 'x@example.com'), /Incomplete/);
});
test('lookup pagination exhaustion defers instead of treating an early empty page as absence', async () => {
  let page = 0;
  const client = { graphql: async () => ({ customers: { edges: [], pageInfo: { hasNextPage: true, endCursor: String(++page) } } }) };
  await assert.rejects(findCustomerByEmail(client, 'x@example.com', { maxPages: 2 }), /page limit/);
  assert.equal(page, 2);
});
test('continuation keeps its cursor and does not run collection again', async () => {
  const f = fixture(); const run = await f.prepare();
  const cursor = 'candidate#' + 'a'.repeat(64);
  const next = await f.workflow.initialize({ input: { resumeRunId: run.runId, resumeCursor: cursor } });
  assert.equal(next.resume, true); assert.equal(next.cursor, cursor); assert.equal(next.batches, 0);
  await assert.rejects(f.workflow.initialize({ resumeRunId: run.runId, resumeCursor: 'invalid' }), /cursor/);
});

async function nextSync(f, executionId) {
  const next = await f.workflow.initialize({ executionId });
  // No recently updated customer needs to be rediscovered for old work to retry.
  await f.workflow.collect(next.runId, []);
  return f.workflow.ready(next);
}
const queued = f => [...f.rows.values()].filter(row => row.runId === 'retry');

test('next scheduled sync automatically retries deferred emails with fresh all-store checks', async () => {
  let failing = true;
  const f = fixture({ lookup: store => { if (store === 'b' && failing) throw new Error('429'); return null; } });
  await f.workflow.batch(await f.prepare(), f.context);
  assert.equal(queued(f).length, 1);
  assert.equal(f.calls.deletes.length, 0);
  failing = false; f.calls.checks.length = 0;
  const result = await f.workflow.batch(await nextSync(f, 'next-schedule'), f.context);
  assert.equal(result.counts.deleted, 1);
  assert.deepEqual(f.calls.checks.map(([store]) => store), ['a', 'b', 'c']);
  assert.equal(queued(f).length, 0);
  f.calls.checks.length = 0;
  await f.workflow.batch(await nextSync(f, 'third-schedule'), f.context);
  assert.equal(f.calls.checks.length, 0); assert.equal(f.calls.deletes.length, 1);
});

test('retry re-reads consent: a newly subscribed store protects contact and clears pending work', async () => {
  let failing = true;
  const f = fixture({ lookup: store => {
    if (failing) throw new Error('unavailable');
    return store === 'c' ? { email_marketing_consent: { state: 'subscribed' } } : null;
  } });
  await f.workflow.batch(await f.prepare(), f.context);
  failing = false; f.calls.checks.length = 0;
  const result = await f.workflow.batch(await nextSync(f, 'next-schedule'), f.context);
  assert.equal(result.counts.protected, 1);
  assert.deepEqual(f.calls.checks.map(([store]) => store), ['a', 'b', 'c']);
  assert.equal(f.calls.deletes.length, 0); assert.equal(queued(f).length, 0);
});

test('repeated failures retain one queue entry even after run history TTL expires', async () => {
  let failing = true;
  const f = fixture({ lookup: () => { if (failing) throw new Error('unavailable'); return null; } });
  const first = await f.prepare();
  await f.workflow.batch(first, f.context);
  await f.workflow.batch(await nextSync(f, 'second'), f.context);
  assert.equal(queued(f).length, 1);
  assert.equal(Object.hasOwn(queued(f)[0], 'expiresAt'), false);
  f.advance(8 * 86400000);
  // Simulate DynamoDB TTL actually removing old run history.
  for (const [key, row] of f.rows) if (row.runId !== 'retry') f.rows.delete(key);
  failing = false; f.calls.checks.length = 0;
  const result = await f.workflow.batch(await nextSync(f, 'after-outage'), f.context);
  assert.equal(result.counts.deleted, 1); assert.equal(f.calls.checks.length, 3);
});

test('next sync checks the current complete store configuration, including newly added stores', async () => {
  let failing = true;
  const f = fixture({ lookup: store => {
    if (failing) throw new Error('unavailable');
    return store === 'd' ? { email_marketing_consent: { state: 'subscribed' } } : null;
  } });
  await f.workflow.batch(await f.prepare(), f.context);
  f.stores.d = { shopName: 'd', apiKey: 'fake', password: 'fake' };
  failing = false; f.calls.checks.length = 0;
  const result = await f.workflow.batch(await nextSync(f, 'new-config'), f.context);
  assert.equal(result.counts.protected, 1);
  assert.deepEqual(f.calls.checks.map(([store]) => store), ['a', 'b', 'c', 'd']);
  assert.equal(f.calls.deletes.length, 0);
});

test('failed collection cannot check queue; later completed sync recovers intent', async () => {
  const f = fixture();
  const first = await f.workflow.initialize({ executionId: 'partial-collection' });
  const put = f.repository.put;
  f.repository.put = async row => {
    if (row.runId !== 'retry') throw new Error('audit write failed');
    return put(row);
  };
  await assert.rejects(f.workflow.collect(first.runId, ['x@example.com']), /audit/);
  await assert.rejects(f.workflow.batch(first, f.context), /phase/);
  assert.equal(queued(f).length, 1); assert.equal(f.calls.deletes.length, 0);
  f.repository.put = put;
  const result = await f.workflow.batch(await nextSync(f, 'recovered-collection'), f.context);
  assert.equal(result.counts.deleted, 1); assert.equal(f.calls.checks.length, 3);
});

test('unknown deletion outcome stays queued for next schedule rather than being acknowledged', async () => {
  const options = { deleteError: true };
  const f = fixture(options);
  await f.workflow.batch(await f.prepare(), f.context);
  assert.equal(queued(f).length, 1);
  options.deleteError = false; f.calls.checks.length = 0;
  await f.workflow.batch(await nextSync(f, 'retry-unknown'), f.context);
  assert.equal(f.calls.checks.length, 3); assert.equal(queued(f).length, 0);
});

test('acknowledgement does not remove a newer queue revision', async () => {
  const f = fixture(); const run = await f.prepare();
  const resolve = f.repository.resolve;
  f.repository.resolve = async (partition, key, revision) => {
    f.rows.get(`${partition}:${key}`).revision = 'new-observation';
    return resolve(partition, key, revision);
  };
  await f.workflow.batch(run, f.context);
  assert.equal(queued(f).length, 1);
  f.repository.resolve = resolve; f.calls.checks.length = 0;
  await f.workflow.batch(await nextSync(f, 'retry-new-observation'), f.context);
  assert.equal(f.calls.checks.length, 3); assert.equal(queued(f).length, 0);
});

test('old backlog and new discoveries share a deduplicated queue and paginate without dropping entries', async () => {
  let failing = true;
  const f = fixture({ lookup: () => { if (failing) throw new Error('unavailable'); return null; } });
  const old = await f.prepare(Array.from({ length: 12 }, (_, i) => `x${i}@example.com`));
  let page = await f.workflow.batch(old, f.context);
  while (page.hasMore) page = await f.workflow.batch(page, f.context);
  assert.equal(queued(f).length, 12);
  const next = await f.workflow.initialize({ executionId: 'new-and-old' });
  await f.workflow.collect(next.runId, [' X0@EXAMPLE.COM ', 'new@example.com']);
  assert.equal(queued(f).length, 13);
  failing = false; f.calls.checks.length = 0;
  page = await f.workflow.batch(await f.workflow.ready(next), f.context);
  assert.equal(page.counts.deleted, 10); assert.equal(page.hasMore, true);
  page = await f.workflow.batch(page, f.context);
  assert.equal(page.counts.deleted, 3); assert.equal(page.hasMore, false);
  assert.equal(queued(f).length, 0); assert.equal(f.calls.deletes.length, 13);
  assert.equal(f.calls.checks.length, 39);
});
