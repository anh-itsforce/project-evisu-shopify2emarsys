import { DynamoDBClient } from '@aws-sdk/client-dynamodb';
import { DynamoDBDocumentClient } from '@aws-sdk/lib-dynamodb';
import { createCandidateRepository } from './candidateRepository.mjs';
import { createDeletionWorkflow } from './deletionWorkflow.mjs';
import { SSMClient, GetParameterCommand } from '@aws-sdk/client-ssm';
import { SFNClient, StartExecutionCommand } from '@aws-sdk/client-sfn';
import { syncedContacts } from './contactService.mjs';
import { createHandlers } from './handlers.mjs';

const boundedSdkOptions = { maxAttempts: 2, requestHandler: { connectionTimeout: 3000, requestTimeout: 10000, throwOnRequestTimeout: true } };
const ssm = new SSMClient(boundedSdkOptions);
const stepFunctions = new SFNClient({});
const readParameter = params => ssm.send(new GetParameterCommand(params));
const workflow = createDeletionWorkflow({
  readParameter,
  repository: createCandidateRepository(DynamoDBDocumentClient.from(new DynamoDBClient(boundedSdkOptions)), process.env.CANDIDATE_TABLE),
});
const handlers = createHandlers({
  workflow,
  readParameter,
  startExecution: params => stepFunctions.send(new StartExecutionCommand(params)),
  syncContacts: syncedContacts,
});
export const mainHandler = handlers.mainHandler;
export const processStoreHandler = handlers.processStoreHandler;
export const upsertStoreHandler = handlers.upsertStoreHandler;

export async function deletionWorkflowHandler(event, context) {
  try {
    if (!['initialize', 'ready', 'batch', 'recover'].includes(event.action)) throw new Error('Invalid action');
    return await workflow[event.action](event, context);
  } catch {
    throw new Error('Deletion workflow operation failed; candidates retained for investigation');
  }
}
