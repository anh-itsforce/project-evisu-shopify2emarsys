# Local scripts

Scripts here run on your machine. SAM packages only `src/` (`CodeUri: src/`), so this folder is not deployed to Lambda.

## Run the existing Lambda worker

Use Node.js 24 and install the Lambda's locked dependencies:

```bash
npm ci --prefix src --ignore-scripts
npm run local:sync -- --help
```

Set your AWS profile, region and the same SSM parameter paths used by the Lambda. The store argument is a key under `stores` in the SSM configuration, not necessarily the Shopify shop name.

```bash
export AWS_PROFILE=evisu
export AWS_REGION=ap-southeast-1
export SSM_PARAMETER_PATH='/replace-with-stores-parameter-path'
export EMARSYS_PARAMETER_PATH='/replace-with-emarsys-parameter-path'
# Optional: set SHOPIFY_API_VERSION to match the deployed Lambda override.
npm run local:sync -- --store example-store
```

The command performs real writes: subscribed customers are upserted and other consent states cause whole-contact deletion by email. It uses the worker's existing last-24-hours selection. There is no dry-run, checkpoint or automatic retry of the entire run. A failure exits with code 1; earlier successful batches may already have been applied. Avoid running this against the same destination concurrently with scheduled syncs.

AWS credentials are resolved by the existing SDK. The local identity needs `ssm:GetParameter` for both parameters and `kms:Decrypt` when required by their encryption key. No Lambda invocation, Step Functions execution or deployment is performed. Credentials remain in SSM; do not put secrets in this folder.

## Keep future cases in sync

`run-store.mjs` imports `processStoreHandler` directly from `../src/index.mjs`. That is the exact worker entry point used by Lambda, including credential validation and the call to `syncedContacts`. There is no copied mapping, subscription policy, API client, batch loop or dependency manifest here.

Add future case-specific entry points alongside this script. Prefer calling the same worker. If a case needs a different selection (for example a date range or specific customer IDs), add an explicit option in the shared `src/` implementation with the Lambda's current behavior as its default, then pass that option from the local entry point. Keep Emarsys transformations and write behavior in the shared implementation and cover new options with fixture tests.

Local scripts use the current checkout immediately after a source edit. The deployed Lambda changes only after deployment; to match a deployed version exactly, use its source revision and matching environment values. This command reproduces a single worker, not the Step Functions multi-store orchestration.
