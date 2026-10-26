import { createHash, randomUUID } from 'node:crypto';
import { createShopifyClient, findCustomerByEmail } from './shopifyCustomers.mjs';
import { getEmarsys } from './authenticatedService.mjs';
import { DEFAULT_SHOPIFY_API_VERSION } from './runtimeConfig.mjs';

const hash = value => createHash('sha256').update(value).digest('hex');
const BATCH_SIZE = 10;
const RETENTION_SECONDS = 7 * 86400;
// Queue entries have no TTL: unresolved work must survive run-history expiry.
const RETRY_PARTITION = 'retry';

// No customer emails or credentials are returned to Step Functions.
export function createDeletionWorkflow({ repository, readParameter, env = process.env,
  createShopify = createShopifyClient, findCustomer = findCustomerByEmail,
  createEmarsys = getEmarsys, now = Date.now }) {
  const seconds = () => Math.floor(now() / 1000);
  async function config() {
    const result = await readParameter({ Name: env.SSM_PARAMETER_PATH, WithDecryption: true });
    const { stores } = JSON.parse(result.Parameter.Value);
    const names = Object.keys(stores || {}).sort();
    if (!names.length || Array.isArray(stores)) throw new Error('Invalid stores configuration');
    for (const name of names) {
      if (!['shopName', 'apiKey', 'password'].every(k => typeof stores[name]?.[k] === 'string' && stores[name][k])) {
        throw new Error('Incomplete store configuration');
      }
    }
    // Changes to credentials, scope, or API version invalidate an in-flight run.
    const version = env.SHOPIFY_API_VERSION || DEFAULT_SHOPIFY_API_VERSION;
    return { stores, names, version, fingerprint: hash(JSON.stringify([version, names.map(n => [n, stores[n]])])) };
  }
  async function metadata(runId, phase) {
    if (typeof runId !== 'string' || !/^[a-f0-9]{64}$/.test(runId)) throw new Error('Invalid run identifier');
    const meta = await repository.get(runId, 'meta');
    if (!meta || meta.expiresAt <= seconds() || (phase && meta.phase !== phase)) throw new Error('Run unavailable or wrong phase');
    return meta;
  }
  async function checkedConfig(meta) {
    const current = await config();
    if (current.fingerprint !== meta.fingerprint) throw new Error('Store configuration changed; fresh sync required');
    return current;
  }
  async function initialize({ executionId, input = {}, resumeRunId = input.resumeRunId, resumeCursor = input.resumeCursor ?? null }) {
    if (resumeRunId) {
      const meta = await metadata(resumeRunId, 'checking');
      await checkedConfig(meta);
      if (resumeCursor !== null && !/^candidate#[a-f0-9]{64}$/.test(resumeCursor)) throw new Error('Invalid continuation cursor');
      return { runId: resumeRunId, stores: [], cursor: resumeCursor, resume: true, batches: 0 };
    }
    if (typeof executionId !== 'string' || !executionId) throw new Error('Missing execution identifier');
    const current = await config();
    const runId = hash(executionId);
    await repository.create({ runId, key: 'meta', phase: 'collecting', fingerprint: current.fingerprint,
      expiresAt: seconds() + RETENTION_SECONDS });
    return { runId, stores: current.names, cursor: null, resume: false, batches: 0 };
  }
  async function assertCollecting(runId) {
    const meta = await metadata(runId, 'collecting');
    await checkedConfig(meta);
  }
  async function collect(runId, emails) {
    const meta = await metadata(runId, 'collecting');
    for (const email of new Set(emails.map(e => e.trim().toLowerCase()))) {
      const key = `candidate#${hash(email)}`;
      // Persist retry intent first, so a timeout before the run audit cannot lose it.
      await repository.put({ runId: RETRY_PARTITION, key, email, revision: randomUUID() });
      await repository.put({ runId, key, email, status: 'pending', expiresAt: meta.expiresAt });
    }
  }
  async function ready({ runId }) {
    const meta = await metadata(runId, 'collecting');
    await checkedConfig(meta);
    await repository.patch(runId, 'meta', { phase: 'checking' });
    return { runId, cursor: null, batches: 0 };
  }
  async function batch(event, context) {
    const { runId, cursor = null, batches = 0 } = event;
    const meta = await metadata(runId, 'checking');
    const page = await repository.page(RETRY_PARTITION, cursor, BATCH_SIZE);
    const counts = { deleted: 0, protected: 0, deferred: 0, skipped: 0 };
    const remaining = () => context?.getRemainingTimeInMillis?.() ?? 0;
    let current;
    try { current = await checkedConfig(meta); } catch { /* fail closed for the entire page */ }
    for (const item of page.items) {
      let status = 'deferred';
      let reason = 'check_failed';
      try {
        if (!current) throw new Error('Configuration unavailable');
        let subscribed = false;
        let checked = 0;
        for (const name of current.names) {
          // Leave time for bounded Emarsys request (60s) and durable status writes.
          const beforePage = () => { if (remaining() < 90000) throw new Error('Time budget exhausted'); };
          beforePage();
          const shopify = createShopify({ ...current.stores[name], apiVersion: current.version, timeout: 10000, maxRetries: 0 });
          const customer = await findCustomer(shopify, item.email, { beforePage, maxPages: 5 });
          if (customer?.email_marketing_consent?.state === 'subscribed') subscribed = true;
          checked++;
        }
        if (checked !== current.names.length) throw new Error('Incomplete store checks');
        if (subscribed) { status = 'protected'; reason = 'subscribed'; }
        else {
          if (remaining() < 75000) throw new Error('Time budget exhausted');
          // Re-read scope before the destructive call; never reuse a stale config snapshot.
          await checkedConfig(meta);
          const response = await readParameter({ Name: env.EMARSYS_PARAMETER_PATH, WithDecryption: true });
          const credentials = JSON.parse(response.Parameter.Value);
          const emarsys = await createEmarsys(credentials);
          if (remaining() < 75000) throw new Error('Time budget exhausted');
          await emarsys.deleteContactsByEmail([item.email]);
          status = 'deleted'; reason = 'all_stores_checked';
        }
      } catch { /* Ambiguous outcome is deferred, never an assumed absence. */ }
      await repository.put({ runId, key: item.key, email: item.email, status, reason,
        checkedAt: seconds(), expiresAt: meta.expiresAt });
      if (status === 'deleted' || status === 'protected') {
        // Do not acknowledge a newer observation from another collector.
        await repository.resolve(RETRY_PARTITION, item.key, item.revision);
      }
      counts[status]++;
    }
    return { runId, cursor: page.cursor, hasMore: page.cursor !== null, batches: batches + 1, counts };
  }
  // Hard timeout / infrastructure failure: leave pending rows intact for a fresh all-store check.
  async function recover(event) {
    const { runId, cursor = null, batches = 0 } = event;
    const meta = await metadata(runId, 'checking');
    const page = await repository.page(RETRY_PARTITION, cursor, BATCH_SIZE);
    for (const item of page.items) {
      await repository.put({ runId, key: item.key, email: item.email, status: 'deferred',
        reason: 'batch_failed', expiresAt: meta.expiresAt });
    }
    return { runId, cursor: page.cursor, hasMore: page.cursor !== null, batches: batches + 1 };
  }
  return { initialize, assertCollecting, collect, ready, batch, recover };
}
