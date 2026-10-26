import { DEFAULT_SHOPIFY_API_VERSION } from './runtimeConfig.mjs';

// Injectable boundaries let tests verify orchestration without AWS or customer writes.
export function createHandlers({ readParameter, startExecution, syncContacts, workflow, env = process.env }) {
  async function readJson(name) {
    if (!name) throw new Error('Missing SSM parameter path');
    const result = await readParameter({ Name: name, WithDecryption: true });
    try { return JSON.parse(result.Parameter.Value); }
    catch { throw new Error('Invalid JSON in SSM configuration'); }
  }
  async function readStores() {
    const config = await readJson(env.SSM_PARAMETER_PATH);
    if (!config.stores || typeof config.stores !== 'object' || Array.isArray(config.stores)) {
      throw new Error('Invalid stores configuration');
    }
    return config.stores;
  }
  async function processStore(event, upsertOnly = false) {
    const { storeName, runId } = event || {};
    if (!upsertOnly) {
      if (!runId || !workflow) throw new Error('Expected a workflow run');
      await workflow.assertCollecting(runId);
    }
    if (typeof storeName !== 'string' || !storeName) throw new Error('Expected a store key string');
    const stores = await readStores();
    if (!Object.hasOwn(stores, storeName)) throw new Error('Store configuration not found');
    const { shopName, apiKey, password } = stores[storeName];
    if (![shopName, apiKey, password].every(v => typeof v === 'string' && v.length > 0)) {
      throw new Error('Incomplete Shopify credentials');
    }
    const credentials = await readJson(env.EMARSYS_PARAMETER_PATH);
    if (!credentials.API_USERNAME || !credentials.API_PASSWORD) throw new Error('Incomplete Emarsys credentials');
    try {
      await syncContacts({ shopName, apiKey, password, apiVersion: env.SHOPIFY_API_VERSION || DEFAULT_SHOPIFY_API_VERSION }, credentials, { collectCandidates: upsertOnly ? async () => {} : emails => workflow.collect(runId, emails) });
    } catch {
      // Third-party exception bodies can contain customer records or request credentials.
      throw new Error('Store synchronization failed; inspect sanitized worker logs');
    }
    return { statusCode: 200, body: JSON.stringify({ message: `Processing completed for ${storeName}` }) };
  }
  return {
    async mainHandler(event = {}) {
      if (!env.STATE_MACHINE_ARN) throw new Error('Missing STATE_MACHINE_ARN');
      const stores = Object.keys(await readStores());
      if (!stores.length) throw new Error('No stores configured');
      const params = { stateMachineArn: env.STATE_MACHINE_ARN, input: JSON.stringify({ stores }) };
      // EventBridge redelivery of the same event must not launch a second sync.
      if (typeof event.id === 'string' && /^[A-Za-z0-9_-]{1,80}$/.test(event.id)) params.name = event.id;
      try {
        const result = await startExecution(params);
        return { statusCode: 200, executionArn: result.executionArn };
      } catch (error) {
        if (params.name && error.name === 'ExecutionAlreadyExists') {
          return { statusCode: 200, duplicate: true };
        }
        throw error;
      }
    },
    processStoreHandler: event => processStore(event),
    // Local single-store runs cannot establish cross-store deletion eligibility.
    upsertStoreHandler: storeName => processStore({ storeName }, true),
  };
}
