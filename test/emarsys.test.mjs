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

test('deletion uses POST contact/delete with explicit email keys', async () => {
  let call;
  const client = await getEmarsys(credentials, async (...args) => {
    call = args;
    return { ok: true, json: async () => ({ replyCode: 0, data: { errors: {} } }) };
  });
  await client.deleteContactsByEmail(['fixture@example.invalid']);
  assert.equal(call[0], 'https://api.emarsys.net/api/v2/contact/delete');
  assert.equal(call[1].method, 'POST');
  assert.deepEqual(JSON.parse(call[1].body), { key_id: '3', '3': ['fixture@example.invalid'] });
});

test('deletion rejects empty, oversized, duplicate and invalid key sets before sending', async () => {
  const client = await getEmarsys(credentials, async () => assert.fail('unexpected request'));
  for (const keys of [[], [null], [' '], ['a','a'], Array.from({length:1001}, (_,i)=>`fixture${i}@example.invalid`)]) {
    await assert.rejects(client.deleteContactsByEmail(keys));
  }
});

test('partial deletion errors fail without exposing rejected emails', async () => {
  const client = await getEmarsys(credentials, async () => ({
    ok: true, json: async () => ({ replyCode: 0, data: { errors: { 'private@example.invalid': 'rejected' } } }),
  }));
  await assert.rejects(client.deleteContactsByEmail(['private@example.invalid']), e =>
    e.message === 'Emarsys rejected one or more contact deletions');
});

test('diagnostics retain HTTP and reply codes without upstream text or contact keys', async () => {
  const client = await getEmarsys(credentials, async () => ({
    ok: false, status: 400,
    json: async () => ({ replyCode: 2008, replyText: 'private@example.invalid password' }),
  }));
  await assert.rejects(client.deleteContactsByEmail(['private@example.invalid']), error => {
    assert.deepEqual(error.diagnostics, {
      service: 'emarsys', operation: 'deleteContacts', httpStatus: 400, replyCode: 2008,
      rejectedCount: undefined, rejectionCodes: undefined,
    });
    assert.doesNotMatch(JSON.stringify(error), /private|password/);
    return true;
  });
});

test('partial rejection diagnostics count contacts and expose numeric codes only', async () => {
  const client = await getEmarsys(credentials, async () => ({
    ok: true, json: async () => ({ replyCode: 0, data: { errors: {
      'private@example.invalid': { errorCode: 2008, message: 'private details' },
      'second@example.invalid': 'private details',
    } } }),
  }));
  await assert.rejects(client.deleteContactsByEmail(['private@example.invalid', 'second@example.invalid']), error => {
    assert.equal(error.diagnostics.rejectedCount, 2);
    assert.deepEqual(error.diagnostics.rejectionCodes, [2008]);
    assert.doesNotMatch(JSON.stringify(error), /private|second|details/);
    return true;
  });
});

test('missing contacts are idempotent for code-keyed partial responses and singleton 2008', async () => {
  for (const result of [
    { replyCode: 0, data: { errors: { 'fixture@example.invalid': { 2008: 'No contact found with the external id: 3' } } } },
    { replyCode: 0, data: { errors: { 0: { 2008: 'No contact found with the external id: 3' } } } },
    { replyCode: 2008, replyText: 'No contact found with the external id: 3' },
  ]) {
    const client = await getEmarsys(credentials, async () => ({ ok: true, status: 200, json: async () => result }));
    assert.equal((await client.deleteContactsByEmail(['fixture@example.invalid'])).alreadyAbsent, 1);
  }
});

test('mixed success and absent counts do not count absent contacts as deleted', async () => {
  const client = await getEmarsys(credentials, async () => ({ ok: true, json: async () => ({
    replyCode: 0, data: { errors: { 'missing@example.invalid': { 2008: 'not found' } } },
  }) }));
  const result = await client.deleteContactsByEmail(['existing@example.invalid', 'missing@example.invalid']);
  assert.equal(result.alreadyAbsent, 1);
});

test('unknown, mixed, unmapped errors and ambiguous batch-level 2008 still fail', async () => {
  for (const result of [
    { replyCode: 2008 },
    { replyCode: 0, data: { errors: { 'missing@example.invalid': { 2008: 'not found', 2010: 'ambiguous' } } } },
    { replyCode: 0, data: { errors: { 'unsubmitted@example.invalid': { 2008: 'not found' } } } },
    { replyCode: 0, data: { errors: { 'missing@example.invalid': { 2010: 'private details' } } } },
  ]) {
    const client = await getEmarsys(credentials, async () => ({ ok: true, status: 200, json: async () => result }));
    await assert.rejects(client.deleteContactsByEmail(['missing@example.invalid', 'second@example.invalid']), error => {
      assert.doesNotMatch(JSON.stringify(error), /private|@example/);
      return true;
    });
  }
});

test('code-keyed rejection diagnostics extract numeric object keys', async () => {
  const client = await getEmarsys(credentials, async () => ({ ok: true, json: async () => ({
    replyCode: 0, data: { errors: { 'fixture@example.invalid': { 2008: 'not found', 2010: 'ambiguous' } } },
  }) }));
  await assert.rejects(client.deleteContactsByEmail(['fixture@example.invalid']), error => {
    assert.deepEqual(error.diagnostics.rejectionCodes, [2008, 2010]);
    return true;
  });
});
