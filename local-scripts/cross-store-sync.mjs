import { createShopifyClient, findCustomerByEmail } from '../src/shopifyCustomers.mjs';
import { syncCustomerRecords } from '../src/contactService.mjs';
import { getEmarsys } from '../src/authenticatedService.mjs';
import { DEFAULT_SHOPIFY_API_VERSION } from '../src/runtimeConfig.mjs';

const FLAGS = { 'evisu-ap': '18629', 'evisu-hk': '18630', 'evisu-eu': '18631',
  'evisu-us': '18632', 'evisu-sa': '18633', 'evisu-tw': '18634', 'evisu-jp': '18635' };

// Local-only targeted synchronization. No Lambda changes, AWS calls, or shared retry queue.
export async function syncCrossStorePlan(plan, stores, credentials, {
  execute = false, apiVersion = DEFAULT_SHOPIFY_API_VERSION,
  createShopify = createShopifyClient, findCustomer = findCustomerByEmail,
  createEmarsys = getEmarsys, syncRecords = syncCustomerRecords,
  save = async () => {}, log = console.log,
  sleep = ms => new Promise(resolve => setTimeout(resolve, ms)),
} = {}) {
  const storeNames = Object.keys(stores);
  if (!storeNames.length) throw new Error('No configured stores');
  for (const store of storeNames) {
    if (!FLAGS[store] || stores[store].shopName !== store ||
      !['apiKey', 'password'].every(k => typeof stores[store][k] === 'string' && stores[store][k])) {
      throw new Error('Invalid store configuration for cross-store flags');
    }
  }
  const grouped = new Map();
  for (const task of plan.tasks) {
    if (!grouped.has(task.email)) grouped.set(task.email, []);
    grouped.get(task.email).push(task);
  }
  const groups = [...grouped.entries()];
  const report = { mode: execute ? 'execute' : 'dry-run', policy: 'local-all-store-checks',
    rowCount: plan.rowCount, startedAt: new Date().toISOString(),
    results: groups.map(([, tasks]) => ({ rows: [...new Set(tasks.flatMap(t => t.rows))],
      requestedStores: tasks.map(t => t.store), status: 'pending', checks: [] })) };
  await save(report);
  const clients = new Map();
  const emarsys = execute ? await createEmarsys(credentials) : null;
  for (let i = 0; i < groups.length; i++) {
    const [email, tasks] = groups[i];
    const result = report.results[i];
    const customers = new Map();
    let writing = false;
    try {
      // Complete every configured-store read before any write for this email.
      for (const store of storeNames) {
        try {
          if (!clients.has(store)) {
            const client = createShopify({ ...stores[store], apiVersion, timeout: 10000, maxRetries: 0 });
            const response = await client.graphql('query { shop { name } }', {});
            if (typeof response?.shop?.name !== 'string' || !response.shop.name) throw new Error('Missing shop name');
            clients.set(store, { client, shopName: response.shop.name });
          }
          const customer = await findCustomer(clients.get(store).client, email, { maxPages: 5 });
          customers.set(store, customer);
          result.checks.push({ store, status: customer ? 'found' : 'not_found',
            consent: customer?.email_marketing_consent?.state ?? null });
        } catch { result.checks.push({ store, status: 'check_failed' }); }
      }
      if (result.checks.some(check => check.status === 'check_failed')) {
        result.status = 'deferred';
      } else if (![...customers.values()].some(Boolean)) {
        result.status = 'not_found'; // Never delete an email absent from all Shopify stores.
      } else {
        const subscribedStores = storeNames.filter(store => customers.get(store)?.email_marketing_consent.state === 'subscribed');
        result.subscribedStores = subscribedStores;
        result.flags = Object.fromEntries(storeNames.map(store => [FLAGS[store], subscribedStores.includes(store)]));
        if (subscribedStores.length) {
          // Reuse the existing mapping, but capture it in memory. Merge in CSV order
          // and send one atomic contact payload with all current regional flags.
          const mappedStores = tasks.map(t => t.store).filter(store => subscribedStores.includes(store));
          if (!mappedStores.length) mappedStores.push(subscribedStores[0]);
          const contact = { '3': email };
          for (const store of mappedStores) {
            await syncRecords([customers.get(store)], { store, shopName: clients.get(store).shopName }, credentials, {
              collectCandidates: async () => {}, sleep: async () => {},
              createEmarsys: async () => ({ put: async (_, payload) => Object.assign(contact, payload.contacts[0]) }),
            });
          }
          Object.assign(contact, result.flags, { '3': email, '10385': 1 });
          result.mappedStores = mappedStores;
          result.operation = 'upsert';
          result.status = execute ? 'in_progress' : 'previewing';
          await save(report);
          if (execute) {
            writing = true;
            const response = await emarsys.put('/contact/?create_if_not_exists=1', { key_id: '3', contacts: [contact] });
            if (response?.data?.errors && Object.keys(response.data.errors).length) throw new Error('Partial contact rejection');
          }
        } else {
          result.operation = 'delete';
          result.status = execute ? 'in_progress' : 'previewing';
          await save(report);
          if (execute) { writing = true; await emarsys.deleteContactsByEmail([email]); }
        }
        result.status = execute ? 'synced' : 'would_sync';
      }
    } catch { result.status = writing ? 'write_failed_or_unknown' : 'deferred'; }
    await save(report);
    log(`[${i + 1}/${groups.length}] CSV record(s) ${result.rows.join(',')}: ${result.status}`);
    if (result.status === 'write_failed_or_unknown') break;
    if (i + 1 < groups.length) await sleep(execute ? 1100 : 100);
  }
  report.finishedAt = new Date().toISOString();
  report.complete = report.results.every(r => ['synced', 'would_sync'].includes(r.status));
  await save(report);
  return report;
}
