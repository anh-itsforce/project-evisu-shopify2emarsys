# Local scripts

Scripts here run on your machine. SAM packages only `src/` (`CodeUri: src/`), so this folder is not deployed to Lambda.

## Recover contacts from a CSV

Install the local CSV parser in addition to the shared Lambda dependencies:

```bash
npm ci --prefix src --ignore-scripts
npm ci --prefix local-scripts --ignore-scripts
```

`stores.json` uses the existing `{ "stores": { "evisu-us": { "shopName": "evisu-us", "apiKey": "...", "password": "..." } } }` shape. Fill `local-scripts/emarsys.json` with `API_USERNAME` and `API_PASSWORD` (see `emarsys.json.example`). Both credential files are ignored by Git. This CSV command uses local files and does not require AWS/SSM access. `SHOPIFY_API_VERSION` optionally overrides the same default used by Lambda.

Validate the entire CSV and store configuration offline:

```bash
npm run local:resubscribe -- --csv "/Users/anhn/Downloads/Emarsys_Resubscribe_2026-10-23.csv" --validate-only
```

Read current Shopify customer data and simulate the shared Emarsys writer without sending anything to Emarsys:

```bash
npm run local:resubscribe -- --csv "/Users/anhn/Downloads/Emarsys_Resubscribe_2026-10-23.csv"
```

Run the actual synchronization:

```bash
npm run local:resubscribe -- --csv "/Users/anhn/Downloads/Emarsys_Resubscribe_2026-10-23.csv" --execute
```

- Reads `Email` and either `Subscribed in Shopify stores` (original export) or `Store` (resync export). Files containing both store columns are rejected as ambiguous. Supports semicolon/comma CSV, BOM and quoted cells. Other columns, including `Action`, names, Shopify customer ID/status, consent date, Emarsys ID and Emarsys field, do not determine the payload or selection.
- Expands comma-separated store codes (`AP,EU,HK,JP,SA,TW,US`) and deduplicates email/store pairs. All source record numbers are retained in the report.
- Fetches each email from each listed store with no date cutoff. Uses quoted [Shopify email search](https://shopify.dev/docs/api/admin-graphql/2026-04/queries/customers), paginates and verifies the returned email exactly (ignoring surrounding spaces/case). Missing or ambiguous matches never write to Emarsys.
- Uses `src/shopifyCustomers.mjs` for fields/normalization and `src/contactService.mjs::syncCustomerRecords` for all Emarsys mapping and write policy. The scheduled Lambda now supplies a candidate collector instead of deleting directly. This CSV script retains the legacy per-store policy: Shopify's current consent wins over the CSV and non-subscribed customers can trigger whole-contact deletion. The script never changes Shopify consent.
- A multi-store row runs in the listed order. Shared Emarsys fields such as name, Shopify ID and shop name reflect the last successful store. A deletion from a later store can remove a contact written by an earlier store, under this CSV script's legacy policy. It does not use the new Lambda all-store deletion guard.
- Default reports are written atomically under `.local/resubscribe/` after each pair. `--report` selects a new destination and refuses to overwrite an existing file. Reports include source record numbers, store, consent, status and counts, without emails, credentials or full customer payloads.
- Exit code `0` means every pair completed, `2` means some pairs were missing/failed/pending, and `1` means setup/reporting failed. On `write_failed_or_unknown`, processing stops and remaining pairs stay `pending`. `in_progress` after interruption also means the remote outcome is unknown. Inspect these outcomes before rerunning; there is no automatic checkpoint resume, rollback or whole-run retry. Each rerun refetches current Shopify data. Previous successful writes remain applied.

The dry-run summary's deletion count means intended delete requests, not proof that those contacts exist in Emarsys. The normal worker log messages are emitted by the shared implementation even in dry-run; the report's `mode` and `would_sync` status identify simulated operations.

The resync export uses the same command (omit `--execute` to read Shopify and simulate writes):

```bash
npm run local:resubscribe -- --csv "/Users/anhn/Downloads/resync-26-10-23.csv" --execute
```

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

The command performs real subscribed-contact upserts only. Non-subscribed contacts are not deleted; deletion requires the complete Step Functions workflow. It uses the worker's existing last-24-hours selection. There is no dry-run, checkpoint or automatic retry of the entire run. A failure exits with code 1; earlier successful batches may already have been applied. Avoid running this against the same destination concurrently with scheduled syncs.

AWS credentials are resolved by the existing SDK. The local identity needs `ssm:GetParameter` for both parameters and `kms:Decrypt` when required by their encryption key. No Lambda invocation, Step Functions execution or deployment is performed. Credentials remain in SSM; do not put secrets in this folder.

## Keep future cases in sync

`run-store.mjs` imports `processStoreHandler` directly from `../src/index.mjs`. That is the exact worker entry point used by Lambda, including credential validation and the call to `syncedContacts`. There is no copied mapping, subscription policy, API client, batch loop or dependency manifest here.

Add future case-specific entry points alongside this script. Prefer calling the same worker. If a case needs a different selection (for example a date range or specific customer IDs), add an explicit option in the shared `src/` implementation with the Lambda's current behavior as its default, then pass that option from the local entry point. Keep Emarsys transformations and write behavior in the shared implementation and cover new options with fixture tests.

Local scripts use the current checkout immediately after a source edit. The deployed Lambda changes only after deployment; to match a deployed version exactly, use its source revision and matching environment values. This command reproduces a single worker, not the Step Functions multi-store orchestration.

## Targeted local sync with all-store deletion checks

Use `--all-store-checks` with the CSV command to select the local-only guarded path:

```bash
npm run local:resubscribe -- --csv /path/contacts.csv --all-store-checks
npm run local:resubscribe -- --csv /path/contacts.csv --all-store-checks --execute
```

This mode checks every store in `stores.json` for each distinct CSV email, including stores not listed on that row, with no date cutoff. Any failed/ambiguous/incomplete check defers the email without writing it. Deletion is allowed only after all checks succeed and no store is subscribed; an email absent from every Shopify store is skipped instead of deleted.

When subscribed anywhere, the script preserves the shared mapping for subscribed stores listed in CSV order and merges it into one contact upsert. Shared fields come from the last subscribed listed store; if none of the listed stores is subscribed, it uses the first subscribed configured store. Regional subscription flags are set from the current findings across all configured stores, including false for non-subscribed/absent stores. CSV values are selection hints, never an instruction to change Shopify consent. Per-contact API errors stop further writes as an unknown outcome.

Reports are local JSON, with row numbers linking back to CSV. Retry is manual and always fetches current data again. No DynamoDB/Step Functions calls or Lambda code changes are involved. Without this flag, the legacy CSV mode remains unchanged. Mapping logs can appear during dry-run/in-memory payload construction; only execute mode sends the final payload to Emarsys.
