import test from 'node:test';
import assert from 'node:assert/strict';
import { getEmarsys } from '../src/authenticatedService.mjs';
import { syncedContacts } from '../src/contactService.mjs';

function customer(id, state = 'SUBSCRIBED', email = `fixture${id}@example.invalid`) {
  return { id: `gid://shopify/Customer/${id}`, email, firstName: 'Fixture', lastName: 'Test',
    createdAt: '2024-01-02T03:04:05Z', updatedAt: '2026-10-22T01:02:03Z',
    emailMarketingConsent: state === null ? null : { marketingState: state, marketingOptInLevel: 'SINGLE_OPT_IN' } };
}
async function run(customers, { store = 'evisu-hk', failDeleteBatch = 0, failPage = 0, emarsysClient } = {}) {
  const calls = { puts: [], deletes: [], delays: [], queries: [] };
  let page = 0;
  const deps = {
    createShopify: () => ({ graphql: async (query, variables) => {
      calls.queries.push({query, variables});
      if (!query.includes('customers(')) return { shop: { name: 'Fixture Shop' } };
      if (++page === failPage) throw new Error('fixture page failed');
      const start = (page-1)*250, nodes = customers.slice(start, start+250);
      return { customers: { edges: nodes.map(node=>({node})), pageInfo: { hasNextPage: start+250 < customers.length, endCursor: `page-${page}` } } };
    } }),
    createEmarsys: async () => ({
      put: async (path, payload) => { calls.puts.push({path,payload}); },
      deleteContactsByEmail: async emails => { calls.deletes.push(emails); if (calls.deletes.length === failDeleteBatch) throw new Error('fixture delete failed'); },
    }),
    sleep: async ms => { calls.delays.push(ms); },
  };
  if (emarsysClient) deps.createEmarsys = async () => emarsysClient;
  try { calls.result = await syncedContacts({shopName:store}, {}, deps); }
  catch (e) { calls.error = e.message; }
  return calls;
}

test('only SUBSCRIBED upserts; all other states including missing consent delete', async () => {
  const states = ['SUBSCRIBED','UNSUBSCRIBED','NOT_SUBSCRIBED','PENDING','INVALID','REDACTED',null];
  const r = await run(states.map((state,i)=>customer(i,state)));
  assert.equal(r.error,undefined);
  assert.deepEqual(r.puts[0].payload.contacts.map(c=>c[3]),['fixture0@example.invalid']);
  assert.deepEqual(r.deletes,[states.slice(1).map((_,i)=>`fixture${i+1}@example.invalid`)]);
  assert.deepEqual(r.result,{upserted:1,deletionRequestsAccepted:6,skippedWithoutEmail:0});
});

test('subscribed contact mapping stays unchanged for all stores', async () => {
  for (const [store,field] of Object.entries({'evisu-ap':18629,'evisu-eu':18631,'evisu-jp':18635,'evisu-sa':18633,'evisu-tw':18634,'evisu-us':18632,'evisu-hk':18630,unknown:18630})) {
    const r = await run([customer(42)],{store});
    assert.deepEqual(r.puts[0],{path:'/contact/?create_if_not_exists=1',payload:{key_id:'3',contacts:[{
      3:'fixture42@example.invalid',18538:'42',18539:'2024-01-02 03:04:05',18540:'2026-10-22 01:02:03',
      31:1,1:'Fixture',2:'Test',10370:'2024-01-02 03:04:05',10385:1,10929:'Fixture Shop',[field]:true,18636:true,
    }]}});
    assert.equal(r.deletes.length,0);
  }
});

test('deletion-only pages batch at 1000 and do not upsert', async () => {
  const r = await run(Array.from({length:1001},(_,i)=>customer(i,'UNSUBSCRIBED')));
  assert.deepEqual(r.deletes.map(b=>b.length),[1000,1]);assert.equal(r.puts.length,0);
  assert.deepEqual(r.delays,[1000]);assert.equal(r.result.deletionRequestsAccepted,1001);
});

test('missing email is skipped; duplicate email is deleted once and never upserted', async () => {
  const r=await run([customer(1,'SUBSCRIBED','Same@Example.invalid'),customer(2,'UNSUBSCRIBED','same@example.invalid'),customer(3,null,' same@example.invalid '),customer(4,null,null),customer(5,'SUBSCRIBED','')]);
  assert.deepEqual(r.deletes,[['same@example.invalid']]);assert.equal(r.puts.length,0);
  assert.equal(r.result.skippedWithoutEmail,2);
});

test('empty scan makes no writes; scan failure prevents partial destructive decisions', async () => {
  const empty=await run([]);assert.equal(empty.puts.length+empty.deletes.length,0);
  const r=await run(Array.from({length:251},(_,i)=>customer(i,'UNSUBSCRIBED')),{failPage:2});
  assert.equal(r.error,'fixture page failed');assert.equal(r.puts.length+r.deletes.length,0);
});

test('failed deletion stops later batches and rejects the store sync', async () => {
  const r=await run(Array.from({length:2001},(_,i)=>customer(i,'UNSUBSCRIBED')),{failDeleteBatch:2});
  assert.equal(r.error,'fixture delete failed');assert.deepEqual(r.deletes.map(b=>b.length),[1000,1000]);
});

test('decision is store-local: another store subscription does not protect a contact', async () => {
  const email='shared@example.invalid';
  const subscribed=await run([customer(1,'SUBSCRIBED',email)],{store:'evisu-ap'});
  const unsubscribed=await run([customer(2,'UNSUBSCRIBED',email)],{store:'evisu-eu'});
  assert.equal(subscribed.puts[0].payload.contacts[0][3],email);
  assert.deepEqual(unsubscribed.deletes,[[email]]);
});


test('full store sync succeeds when delete API reports an already-absent contact', async () => {
  const emarsysClient = await getEmarsys({API_USERNAME: 'fixture', API_PASSWORD: 'fixture'}, async (url) => ({
    ok: true, status: 200, json: async () => url.endsWith('/contact/delete')
      ? { replyCode: 0, data: { errors: { 'fixture2@example.invalid': {2008: 'No contact found with the external id: 3'} } } }
      : { replyCode: 0 },
  }));
  const r = await run([customer(1), customer(2, 'UNSUBSCRIBED')], {emarsysClient});
  assert.equal(r.error, undefined);
  assert.deepEqual(r.result, {upserted: 1, deletionRequestsAccepted: 0, skippedWithoutEmail: 0});
});
