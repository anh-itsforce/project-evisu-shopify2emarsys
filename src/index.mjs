import { SSMClient, GetParameterCommand } from '@aws-sdk/client-ssm';
import { SFNClient, StartExecutionCommand } from '@aws-sdk/client-sfn';
import { syncedContacts } from './contactService.mjs';
import { createHandlers } from './handlers.mjs';

const ssm = new SSMClient({});
const stepFunctions = new SFNClient({});
const handlers = createHandlers({
  readParameter: params => ssm.send(new GetParameterCommand(params)),
  startExecution: params => stepFunctions.send(new StartExecutionCommand(params)),
  syncContacts: syncedContacts,
});
export const mainHandler = handlers.mainHandler;
export const processStoreHandler = handlers.processStoreHandler;
