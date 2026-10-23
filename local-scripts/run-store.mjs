import { parseArgs } from 'node:util';
import { pathToFileURL } from 'node:url';

const usage = `Run the Lambda store worker locally (performs real Emarsys writes).

Usage: npm run local:sync -- --store <SSM-store-key>

Required environment: AWS_REGION, SSM_PARAMETER_PATH, EMARSYS_PARAMETER_PATH
Optional environment: AWS_PROFILE, SHOPIFY_API_VERSION (same default as Lambda)

Uses the current src/index.mjs processStoreHandler directly.
Selection, mapping, batching, upserts and deletions are identical to that worker.
--help shows this message without loading the worker or accessing AWS.`;

// Lazy loading keeps help/argument validation independent of AWS and dependencies.
// The injectable loader is only a test boundary; production calls the actual handler.
export async function run(argv, {
  env = process.env,
  loadWorker = () => import('../src/index.mjs'),
  log = console.log,
} = {}) {
  const { values } = parseArgs({
    args: argv,
    options: { store: { type: 'string' }, help: { type: 'boolean', short: 'h' } },
    strict: true,
    allowPositionals: false,
  });
  if (values.help) { log(usage); return; }
  if (!values.store?.trim()) throw new Error('Provide --store <SSM-store-key>; see --help');
  for (const name of ['AWS_REGION', 'SSM_PARAMETER_PATH', 'EMARSYS_PARAMETER_PATH']) {
    if (!env[name]?.trim()) throw new Error(`Missing ${name}`);
  }
  const { processStoreHandler } = await loadWorker();
  await processStoreHandler(values.store);
  log('Store synchronization completed.');
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    await run(process.argv.slice(2));
  } catch {
    // AWS/third-party exceptions may contain secrets or customer data.
    console.error('Local synchronization failed. Check arguments (--help), environment, AWS access and sanitized worker logs.');
    process.exitCode = 1;
  }
}
