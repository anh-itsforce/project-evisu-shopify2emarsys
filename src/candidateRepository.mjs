import { GetCommand, PutCommand, UpdateCommand, QueryCommand, DeleteCommand } from '@aws-sdk/lib-dynamodb';

export function createCandidateRepository(client, tableName) {
  const base = { TableName: tableName };
  return {
    async get(runId, key) {
      return (await client.send(new GetCommand({ ...base, Key: { runId, key }, ConsistentRead: true }))).Item;
    },
    async create(item) {
      await client.send(new PutCommand({ ...base, Item: item, ConditionExpression: 'attribute_not_exists(runId)' }));
    },
    async put(item) { await client.send(new PutCommand({ ...base, Item: item })); },
    async patch(runId, key, values) {
      const entries = Object.entries(values);
      await client.send(new UpdateCommand({ ...base, Key: { runId, key },
        ConditionExpression: 'attribute_exists(runId)',
        UpdateExpression: 'SET ' + entries.map((_, i) => `#k${i} = :v${i}`).join(', '),
        ExpressionAttributeNames: Object.fromEntries(entries.map(([k], i) => [`#k${i}`, k])),
        ExpressionAttributeValues: Object.fromEntries(entries.map(([, v], i) => [`:v${i}`, v])),
      }));
    },
    async resolve(runId, key, revision) {
      try {
        await client.send(new DeleteCommand({ ...base, Key: { runId, key },
          ConditionExpression: '#revision = :revision',
          ExpressionAttributeNames: { '#revision': 'revision' },
          ExpressionAttributeValues: { ':revision': revision },
        }));
        return true;
      } catch (error) {
        if (error.name === 'ConditionalCheckFailedException') return false;
        throw error;
      }
    },
    async page(runId, cursor, limit) {
      const result = await client.send(new QueryCommand({ ...base, ConsistentRead: true, Limit: limit,
        KeyConditionExpression: 'runId = :run AND begins_with(#key, :prefix)',
        ExpressionAttributeNames: { '#key': 'key' },
        ExpressionAttributeValues: { ':run': runId, ':prefix': 'candidate#' },
        ...(cursor ? { ExclusiveStartKey: { runId, key: cursor } } : {}),
      }));
      return { items: result.Items || [], cursor: result.LastEvaluatedKey?.key || null };
    },
  };
}
