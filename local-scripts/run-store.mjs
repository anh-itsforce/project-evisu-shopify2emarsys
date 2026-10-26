import { parseArgs } from 'node:util';
import { pathToFileURL } from 'node:url';

const usage = `Run subscribed-contact upserts locally (performs real Emarsys writes; never deletes).

Usage: npm run local:sync -- --store <SSM-store-key>

Required environment: AWS_REGION, SSM_PARAMETER_PATH, EMARSYS_PARAMETER_PATH
Optional environment: AWS_PROFILE, SHOPIFY_API_VERSION (same default as Lambda)

Uses src/index.mjs upsertStoreHandler. Selection and subscribed mapping match Lambda.
Deletion requires the all-store Step Functions workflow.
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
  const { upsertStoreHandler } = await loadWorker();
  await upsertStoreHandler(values.store);
  log('Subscribed contact upserts completed. Deletions require the all-store workflow.');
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
