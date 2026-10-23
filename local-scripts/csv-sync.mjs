import { parse } from 'csv-parse/sync';
import { createShopifyClient, findCustomerByEmail } from '../src/shopifyCustomers.mjs';
import { syncCustomerRecords } from '../src/contactService.mjs';
import { DEFAULT_SHOPIFY_API_VERSION } from '../src/runtimeConfig.mjs';

export function buildPlan(csv, config) {
  const storeColumns = ['Subscribed in Shopify stores', 'Store'];
  // Both Excel semicolon exports and standard comma CSV are supported, with
  // quoted separators/newlines, escaped quotes and UTF-8 BOM handled by the parser.
  let records;
  for (const delimiter of [';', ',']) {
    try {
      records = parse(csv, { delimiter, bom: true, skip_empty_lines: true });
      if (records[0]?.includes('Email') && storeColumns.some(column => records[0].includes(column))) break;
      records = undefined;
    } catch { records = undefined; }
  }
  if (!records) throw new Error('Invalid CSV: expected Email and either Store or Subscribed in Shopify stores');
  const [headers, ...rows] = records;
  if (new Set(headers).size !== headers.length) throw new Error('Duplicate CSV headers');
  const matchingStoreColumns = storeColumns.filter(column => headers.includes(column));
  if (matchingStoreColumns.length !== 1) throw new Error('Ambiguous CSV: provide only one store column');
  const storeColumnIndex = headers.indexOf(matchingStoreColumns[0]);
  if (!rows.length) throw new Error('CSV contains no data rows');
  const stores = config?.stores;
  if (!stores || typeof stores !== 'object' || Array.isArray(stores)) throw new Error('Expected stores.json with a stores object');
  const tasks = [];
  const seen = new Map();
  rows.forEach((values, index) => {
    const row = index + 2; // CSV record number, including the header.
    const email = values[headers.indexOf('Email')].trim().toLowerCase();
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) throw new Error(`Invalid email at CSV record ${row}`);
    const codes = values[storeColumnIndex].split(',').map(x => x.trim().toLowerCase());
    if (codes.some(code => !/^(ap|eu|hk|jp|sa|tw|us)$/.test(code))) throw new Error(`Invalid store code at CSV record ${row}`);
    for (const code of new Set(codes)) {
      const store = `evisu-${code}`;
      const credentials = Object.hasOwn(stores, store) && stores[store];
      if (!credentials || !['shopName', 'apiKey', 'password'].every(key => typeof credentials[key] === 'string' && credentials[key].trim())) {
        throw new Error(`Missing Shopify configuration for ${store}`);
      }
      // The shared Lambda mapping selects the store field by shopName.
      if (credentials.shopName !== store) throw new Error(`shopName must be ${store} to use the Lambda field mapping`);
      const key = `${store}\0${email}`;
      if (seen.has(key)) { seen.get(key).rows.push(row); continue; }
      const task = { rows: [row], email, store };
      seen.set(key, task);
      tasks.push(task);
    }
  });
  return { rowCount: rows.length, tasks };
}

export async function syncPlan(plan, stores, emarsysCredentials, {
  execute = false,
  apiVersion = DEFAULT_SHOPIFY_API_VERSION,
  createShopify = createShopifyClient,
  findCustomer = findCustomerByEmail,
  syncRecords = syncCustomerRecords,
  sleep = ms => new Promise(resolve => setTimeout(resolve, ms)),
  save = async () => {},
  log = console.log,
} = {}) {
  const report = {
    mode: execute ? 'execute' : 'dry-run', rowCount: plan.rowCount,
    startedAt: new Date().toISOString(),
    results: plan.tasks.map(({ rows, store }) => ({ rows, store, status: 'pending' })),
  };
  await save(report); // Verify the report destination before accessing services.
  const clients = new Map();
  const previewClient = {
    put: async () => {},
    deleteContactsByEmail: async () => ({ alreadyAbsent: 0 }),
  };
  for (let i = 0; i < plan.tasks.length; i++) {
    const task = plan.tasks[i];
    const result = report.results[i];
    let writing = false;
    try {
      if (!clients.has(task.store)) {
        const { shopName, apiKey, password } = stores[task.store];
        const client = createShopify({ shopName, apiKey, password, apiVersion });
        const response = await client.graphql('query { shop { name } }', {});
        clients.set(task.store, { client, shopName: response.shop.name });
      }
      const { client, shopName } = clients.get(task.store);
      const customer = await findCustomer(client, task.email);
      if (!customer) {
        result.status = 'not_found';
      } else {
        result.consent = customer.email_marketing_consent.state;
        // Persist the in-flight state before writes; a killed process must not
        // make an unknown remote outcome look safely unprocessed.
        result.status = execute ? 'in_progress' : 'previewing';
        await save(report);
        writing = execute;
        result.summary = await syncRecords([customer], { store: task.store, shopName }, emarsysCredentials,
          execute ? {} : { createEmarsys: async () => previewClient, sleep: async () => {} });
        result.status = execute ? 'synced' : 'would_sync';
      }
    } catch {
      result.status = writing ? 'write_failed_or_unknown' : 'fetch_or_prepare_failed';
      // Do not persist upstream errors, credentials or customer payloads.
    }
    await save(report);
    log(`[${i + 1}/${plan.tasks.length}] CSV record(s) ${task.rows.join(',')}, ${task.store}: ${result.status}`);
    if (result.status === 'write_failed_or_unknown') break; // Stop after an uncertain write.
    if (i + 1 < plan.tasks.length) await sleep(execute ? 1100 : 100);
  }
  report.finishedAt = new Date().toISOString();
  report.complete = report.results.every(r => ['synced', 'would_sync'].includes(r.status));
  await save(report);
  return report;
}
