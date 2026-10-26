import { readFile, mkdir, writeFile, rename } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';
import { randomUUID } from 'node:crypto';
import { buildPlan, syncPlan } from './csv-sync.mjs';
import { syncCrossStorePlan } from './cross-store-sync.mjs';

const directory = dirname(fileURLToPath(import.meta.url));
const usage = `Usage: npm run local:resubscribe -- --csv /path/input.csv [options]

  --stores <path>    Default: local-scripts/stores.json
  --validate-only    Validate CSV/configuration without network access
  --all-store-checks Check every configured store and reconcile regional flags per email
  --execute          Write to Emarsys (default: Shopify reads + dry-run)
  --emarsys <path>   JSON with API_USERNAME and API_PASSWORD
                    Default: local-scripts/emarsys.json
  --report <path>    JSON report (default: unique file under .local/resubscribe/)
  --help            Show usage

CSV requires Email and either Store or Subscribed in Shopify stores.
Uses current Shopify data without an updated_at cutoff. Non-subscribed
contacts use the legacy per-store policy unless --all-store-checks is supplied.
That mode requires successful checks in ALL configured stores and no subscription
before deletion. Missing matches across all stores are never deleted.
Multi-store rows run in CSV store order. Shared Emarsys fields use the last
successful store's values, just as sequential Lambda workers would.
No automatic resume: inspect the report before rerunning an interrupted write.`;

export async function run(argv) {
  const { values } = parseArgs({ args: argv, strict: true, allowPositionals: false, options: {
    csv: { type: 'string' }, stores: { type: 'string' }, emarsys: { type: 'string' },
    report: { type: 'string' }, execute: { type: 'boolean' },
    'validate-only': { type: 'boolean' }, 'all-store-checks': { type: 'boolean' }, help: { type: 'boolean', short: 'h' },
  } });
  if (values.help) { console.log(usage); return; }
  if (!values.csv) throw new Error('Missing --csv');
  if (values.execute && values['validate-only']) throw new Error('Choose validate-only or execute');
  const storesPath = resolve(values.stores || `${directory}/stores.json`);
  const config = JSON.parse(await readFile(storesPath, 'utf8'));
  const plan = buildPlan(await readFile(values.csv, 'utf8'), config);
  const counts = {};
  for (const task of plan.tasks) counts[task.store] = (counts[task.store] || 0) + 1;
  console.log(JSON.stringify({ rows: plan.rowCount, uniqueEmailStorePairs: plan.tasks.length, stores: counts }));
  if (values['validate-only']) return;

  let credentials;
  if (values.execute) {
    credentials = JSON.parse(await readFile(values.emarsys || `${directory}/emarsys.json`, 'utf8'));
    if (!['API_USERNAME', 'API_PASSWORD'].every(key => typeof credentials[key] === 'string' && credentials[key].trim() && credentials[key] !== 'REPLACE_LOCALLY')) {
      throw new Error('Missing Emarsys credentials');
    }
  }
  const reportPath = resolve(values.report || `${directory}/../.local/resubscribe/${Date.now()}-${randomUUID()}.json`);
  // Never overwrite inputs through an accidentally reused --report path.
  const inputPaths = [values.csv, storesPath, values.emarsys || `${directory}/emarsys.json`].map(p => resolve(p));
  if (inputPaths.includes(reportPath)) throw new Error('Report cannot overwrite an input');
  await mkdir(dirname(reportPath), { recursive: true, mode: 0o700 });
  await writeFile(reportPath, '{}\n', { flag: 'wx', mode: 0o600 });
  console.log(`Report: ${reportPath}`);
  console.log(values.execute ? 'EXECUTE: writing current Shopify data to Emarsys.' : 'DRY RUN: reading Shopify; Emarsys writes are simulated.');
  const synchronize = values['all-store-checks'] ? syncCrossStorePlan : syncPlan;
  const report = await synchronize(plan, config.stores, credentials, {
    execute: Boolean(values.execute),
    apiVersion: process.env.SHOPIFY_API_VERSION || undefined,
    save: async report => {
      const temporary = `${reportPath}.tmp`;
      await writeFile(temporary, JSON.stringify(report, null, 2) + '\n', { mode: 0o600 });
      await rename(temporary, reportPath);
    },
  });
  const statuses = {};
  for (const result of report.results) statuses[result.status] = (statuses[result.status] || 0) + 1;
  console.log(JSON.stringify({ complete: report.complete, statuses, report: reportPath }));
  if (!report.complete) process.exitCode = 2;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try { await run(process.argv.slice(2)); }
  catch {
    console.error('CSV sync failed. Check --help, CSV/configuration files, credentials and the report. Upstream error details are suppressed.');
    process.exitCode = 1;
  }
}
