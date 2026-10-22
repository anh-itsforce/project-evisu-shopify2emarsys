import test from 'node:test';
import assert from 'node:assert/strict';
import { createWsseHeader, getEmarsys } from '../src/authenticatedService.mjs';

const credentials = { API_USERNAME: 'test', API_PASSWORD: 'password' };
test('WSSE digest matches the legacy Emarsys hex-then-base64 convention', () => {
  // sha1('abc') is a9993e364706816aba3e25717850c26c9cd0d89d.
  assert.equal(createWsseHeader('test', 'c', 'a', 'b'), 'UsernameToken Username="test", PasswordDigest="YTk5OTNlMzY0NzA2ODE2YWJhM2UyNTcxNzg1MGMyNmM5Y2QwZDg5ZA==", Nonce="a", Created="b"');
});
test('contact upsert preserves URL and body; redirects are forbidden', async () => {
  let call;
  const client = await getEmarsys(credentials, async (...args) => { call = args; return { ok: true, json: async () => ({ replyCode: 0 }) }; });
  const payload = { key_id: '3', contacts: [{ 3: 'fixture@example.invalid' }] };
  await client.put('/contact/?create_if_not_exists=1', payload);
  assert.equal(call[0], 'https://api.emarsys.net/api/v2/contact/?create_if_not_exists=1');
  assert.equal(call[1].method, 'PUT'); assert.equal(call[1].redirect, 'error');
  assert.equal(call[1].body, JSON.stringify(payload));
  assert.match(call[1].headers['X-WSSE'], /^UsernameToken /);
});
test('HTTP and application errors reject without response PII', async () => {
  for (const response of [
    { ok: false, status: 429 },
    { ok: true, json: async () => ({ replyCode: 500, replyText: 'private customer data' }) },
    { ok: true, json: async () => { throw new Error('private body'); } },
  ]) {
    const client = await getEmarsys(credentials, async () => response);
    await assert.rejects(client.put('/contact/?create_if_not_exists=1', {}), error => !error.message.includes('private'));
  }
});
test('no credentials or invalid endpoint cannot send a request', async () => {
  await assert.rejects(getEmarsys({}), /Invalid/);
  const client = await getEmarsys(credentials, async () => { assert.fail('unexpected network call'); });
  await assert.rejects(client.put('https://example.invalid', {}), /Unsupported/);
});
