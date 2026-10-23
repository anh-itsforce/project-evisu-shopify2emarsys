import test from 'node:test';
import assert from 'node:assert/strict';
import Shopify from '../src/node_modules/shopify-api-node/index.js';
import { syncedContacts } from '../src/contactService.mjs';

test('shop-name query uses JSON with real Shopify client, intercepted before network', async () => {
  let request;
  const intercepted = new Error('Intercepted before network');
  await assert.rejects(syncedContacts({shopName:'fixture',apiKey:'fake',password:'fake',apiVersion:'2026-07'}, {}, {
    createShopify: credentials => new Shopify({...credentials, maxRetries:0, hooks:{beforeRequest:[options=>{
      request={contentType:options.headers['content-type'],body:options.body};
      throw intercepted;
    }]}}),
    createEmarsys: async () => assert.fail('Must not contact Emarsys'),
  }));
  assert.ok(request, 'real HTTP client must reach the intercepting hook');
  assert.equal(request.contentType,'application/json');
  const body=JSON.parse(request.body);
  assert.match(body.query,/shop\s*\{\s*name/);
  assert.deepEqual(body.variables,{});
});
