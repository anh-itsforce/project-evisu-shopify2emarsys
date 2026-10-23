import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { buildPlan, syncPlan } from '../local-scripts/csv-sync.mjs';
import { findCustomerByEmail, normalizeCustomer } from '../src/shopifyCustomers.mjs';
import { syncedContacts, syncCustomerRecords } from '../src/contactService.mjs';

const config = { stores: Object.fromEntries(['hk', 'us'].map(code => [`evisu-${code}`, {
  shopName: `evisu-${code}`, apiKey: 'fixture', password: 'fixture',
}])) };
const header = 'Email;Subscribed in Shopify stores;Notes\r\n';
const node = (id = 1, state = 'SUBSCRIBED', email = 'person@example.invalid') => ({
  id: `gid://shopify/Customer/${id}`, email, firstName: 'First', lastName: 'Last',
  createdAt: '2018-01-01T00:00:00Z', updatedAt: '2019-01-01T00:00:00Z',
  emailMarketingConsent: { marketingState: state, marketingOptInLevel: 'SINGLE_OPT_IN' },
});
const page = (nodes, next = false, cursor = null) => ({ customers: {
  edges: nodes.map(node => ({ node })), pageInfo: { hasNextPage: next, endCursor: cursor },
} });
const plan = () => buildPlan(header + 'person@example.invalid;HK,US;\n', config);
const deps = {
  createShopify: () => ({ graphql: async () => ({ shop: { name: 'Fixture Shop' } }) }),
  findCustomer: async () => normalizeCustomer(node()),
  sleep: async () => {}, log: () => {},
};

test('CSV handles BOM, semicolons, quoted multiline cells, store lists and duplicates', () => {
  const result = buildPlan('\ufeff' + header + ' PERSON@example.invalid ;HK,US;"a;\n""quote"""\r\nperson@example.invalid;HK;duplicate\r\n', config);
  assert.equal(result.rowCount, 2);
  assert.equal(result.tasks.length, 2);
  assert.deepEqual(result.tasks[0], { rows: [2, 3], email: 'person@example.invalid', store: 'evisu-hk' });
  assert.equal(buildPlan('Email,Subscribed in Shopify stores\nx@example.invalid,"HK,US"\n', config).tasks.length, 2);
});

test('malformed CSV, missing columns, invalid stores/emails/config fail before requests', () => {
  for (const csv of [header, 'Other;Stores\na;HK', header + 'bad;HK;', header + 'x@example.invalid;ZZ;', header + 'x@example.invalid;;', header + 'x@example.invalid;HK;"unclosed', header + 'x@example.invalid;HK;extra;column']) {
    assert.throws(() => buildPlan(csv, config));
  }
  assert.throws(() => buildPlan(header + 'x@example.invalid;HK;', { stores: {} }));
  assert.throws(() => buildPlan(header + 'x@example.invalid;HK;', { stores: { 'evisu-hk': { ...config.stores['evisu-hk'], shopName: 'wrong' } } }));
});

test('resync Store column produces the same plan as the original format', () => {
  const csv = 'Action,Store,Shopify customer ID,Email,Shopify status,Shopify consent date,Emarsys ID,Emarsys field\n'
    + 'Resync - contact missing in Emarsys,HK,123,person@example.invalid,SUBSCRIBED,2020-01-01,,18630\n'
    + 'Resync - store field not set in Emarsys,US,456,person@example.invalid,SUBSCRIBED,2020-01-01,789,18632\n';
  const result = buildPlan(csv, config);
  assert.deepEqual(result, buildPlan(header + 'person@example.invalid;HK;\r\nperson@example.invalid;US;\r\n', config));
});

test('Store supports quoted lists, case normalization and deduplication', () => {
  const result = buildPlan('Email,Store\nperson@example.invalid,"hk, US"\nperson@example.invalid,HK\n', config);
  assert.equal(result.tasks.length, 2);
  assert.deepEqual(result.tasks[0].rows, [2, 3]);
  assert.equal(result.tasks[1].store, 'evisu-us');
});

test('two store columns or an empty/unknown Store fail without widening selection', () => {
  for (const csv of [
    'Email,Store,Subscribed in Shopify stores\nperson@example.invalid,HK,US\n',
    'Email,Store\nperson@example.invalid,\n',
    'Email,Store\nperson@example.invalid,unknown\n',
  ]) assert.throws(() => buildPlan(csv, config));
});

test('email lookup paginates, rejects fuzzy matches and has no date restriction', async () => {
  const calls = [];
  const customer = await findCustomerByEmail({ graphql: async (query, variables) => {
    calls.push({ query, variables });
    return calls.length === 1 ? page([node(2, 'SUBSCRIBED', 'another@example.invalid')], true, 'next') : page([node()]);
  } }, ' PERSON@example.invalid ');
  assert.equal(customer.id, '1');
  assert.equal(customer.created_at, '2018-01-01T00:00:00Z');
  assert.equal(calls[0].variables.search, 'email:"person@example.invalid"');
  assert.equal(calls[1].variables.cursor, 'next');
  assert.doesNotMatch(calls[0].query, /updated_at|person@example/);
  assert.equal(await findCustomerByEmail({ graphql: async () => page([node(2, 'SUBSCRIBED', 'other@example.invalid')]) }, 'person@example.invalid'), null);
});

test('ambiguous matching customers and repeated pagination cursors fail closed', async () => {
  await assert.rejects(findCustomerByEmail({ graphql: async () => page([node(1), node(2)]) }, 'person@example.invalid'), /Ambiguous/);
  await assert.rejects(findCustomerByEmail({ graphql: async () => page([], true, 'same') }, 'person@example.invalid'), /pagination/);
});

test('dry-run uses shared mapping/policy for all stores without Emarsys credentials', async () => {
  let count = 0;
  const report = await syncPlan(plan(), config.stores, undefined, {
    ...deps, findCustomer: async () => normalizeCustomer(node(1, count++ ? 'UNSUBSCRIBED' : 'SUBSCRIBED')),
  });
  assert.equal(report.complete, true);
  assert.deepEqual(report.results.map(r => r.status), ['would_sync', 'would_sync']);
  assert.equal(report.results[0].summary.upserted, 1);
  assert.equal(report.results[1].summary.deletionRequestsAccepted, 1);
  assert.doesNotMatch(JSON.stringify(report), /person@example|password|First/);
});

test('CSV and scheduled Lambda produce identical Emarsys payloads from Shopify data', async () => {
  const lambdaWrites = [], csvWrites = [];
  const client = writes => ({
    put: async (...args) => writes.push(args),
    deleteContactsByEmail: async emails => { writes.push(['delete', emails]); return { alreadyAbsent: 0 }; },
  });
  for (const state of ['SUBSCRIBED', 'UNSUBSCRIBED']) {
    const customer = node(1, state);
    const shopify = { graphql: async query => query.includes('customers(') ? page([customer]) : { shop: { name: 'Fixture Shop' } } };
    await syncedContacts(config.stores['evisu-hk'], {}, {
      createShopify: () => shopify, createEmarsys: async () => client(lambdaWrites), sleep: async () => {},
    });
    await syncPlan(buildPlan(header + 'person@example.invalid;HK;', config), config.stores, {}, {
      ...deps, execute: true, createShopify: () => shopify, findCustomer: findCustomerByEmail,
      syncRecords: (records, context, credentials) => syncCustomerRecords(records, context, credentials, {
        createEmarsys: async () => client(csvWrites), sleep: async () => {},
      }),
    });
  }
  assert.deepEqual(csvWrites, lambdaWrites);
});

test('missing and failed lookups never write or claim complete', async () => {
  let count = 0;
  const report = await syncPlan(plan(), config.stores, {}, {
    ...deps, execute: true,
    findCustomer: async () => { if (count++) throw new Error('private data'); return null; },
    syncRecords: () => assert.fail('must not write'),
  });
  assert.equal(report.complete, false);
  assert.deepEqual(report.results.map(r => r.status), ['not_found', 'fetch_or_prepare_failed']);
  assert.doesNotMatch(JSON.stringify(report), /private data/);
});

test('persist in-flight status before writes, stop on unknown write outcome', async () => {
  const snapshots = [];
  let calls = 0;
  const report = await syncPlan(plan(), config.stores, {}, {
    ...deps, execute: true,
    save: async report => snapshots.push(structuredClone(report)),
    syncRecords: async () => {
      assert.equal(snapshots.at(-1).results[0].status, 'in_progress');
      calls++; throw new Error('private upstream error');
    },
  });
  assert.equal(calls, 1);
  assert.equal(report.complete, false);
  assert.deepEqual(report.results.map(r => r.status), ['write_failed_or_unknown', 'pending']);
  assert.doesNotMatch(JSON.stringify(report), /private upstream/);
});

test('report storage failure before starting prevents network access', async () => {
  await assert.rejects(syncPlan(plan(), config.stores, {}, {
    ...deps, save: async () => { throw new Error('disk full'); },
    createShopify: () => assert.fail('must not access Shopify'),
  }), /disk full/);
});

test('CLI validates offline and refuses placeholder Emarsys credentials before network', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'evisu-csv-test-'));
  try {
    const csv = join(directory, 'input.csv'), stores = join(directory, 'stores.json'), emarsys = join(directory, 'emarsys.json');
    await writeFile(csv, header + 'person@example.invalid;HK;');
    await writeFile(stores, JSON.stringify(config));
    await writeFile(emarsys, JSON.stringify({ API_USERNAME: 'REPLACE_LOCALLY', API_PASSWORD: 'REPLACE_LOCALLY' }));
    const args = ['local-scripts/resubscribe-csv.mjs', '--csv', csv, '--stores', stores];
    const options = { cwd: new URL('../', import.meta.url), encoding: 'utf8', timeout: 5000 };
    const validation = spawnSync(process.execPath, [...args, '--validate-only'], options);
    assert.equal(validation.status, 0);
    assert.equal(JSON.parse(validation.stdout).uniqueEmailStorePairs, 1);
    const execution = spawnSync(process.execPath, [...args, '--execute', '--emarsys', emarsys], options);
    assert.equal(execution.status, 1);
    assert.doesNotMatch(execution.stdout, /Report:/);
    assert.doesNotMatch(execution.stderr, /REPLACE_LOCALLY/);
  } finally { await rm(directory, { recursive: true, force: true }); }
});
