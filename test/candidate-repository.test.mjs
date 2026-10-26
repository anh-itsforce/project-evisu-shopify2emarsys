import test from 'node:test';
import assert from 'node:assert/strict';
import { createCandidateRepository } from '../src/candidateRepository.mjs';

test('queue acknowledgement uses a conditional DynamoDB delete', async () => {
  let sent;
  const repo = createCandidateRepository({ send: async command => { sent = command; return {}; } }, 'fixture-table');
  assert.equal(await repo.resolve('retry', 'candidate#hash', 'revision-1'), true);
  assert.equal(sent.constructor.name, 'DeleteCommand');
  assert.deepEqual(sent.input, {
    TableName: 'fixture-table', Key: { runId: 'retry', key: 'candidate#hash' },
    ConditionExpression: '#revision = :revision',
    ExpressionAttributeNames: { '#revision': 'revision' },
    ExpressionAttributeValues: { ':revision': 'revision-1' },
  });
});
test('only revision conflicts are ignored; failed queue writes propagate', async () => {
  let error = Object.assign(new Error('changed'), { name: 'ConditionalCheckFailedException' });
  const repo = createCandidateRepository({ send: async () => { throw error; } }, 'fixture-table');
  assert.equal(await repo.resolve('retry', 'key', 'revision'), false);
  error = new Error('DynamoDB unavailable');
  await assert.rejects(repo.resolve('retry', 'key', 'revision'), /unavailable/);
});
