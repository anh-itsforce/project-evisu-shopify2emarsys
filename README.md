# Evisu Shopify → Emarsys

Reconstructed from the downloaded Lambda source and read-only AWS discovery on 2026-10-22 (`evisu`, Singapore). No deployment or synchronization was executed.

```text
EventBridge rules (09:00 / 21:00 Vietnam; disabled by default)
  → StarterFunction: read store keys from SSM
  → Standard Step Functions: Inline Map, up to 40 stores
  → ProcessStoreFunction: Shopify customers updated in last 24h → Emarsys batches
```

## Files

- `template.yaml`: two Lambda functions, workflow, scoped IAM, schedules, log groups, starter failure queue and workflow failure alarm.
- `statemachine/sync.asl.json`: deployable definition; receives `{ "stores": ["store-key"] }` and passes each key as a string to the worker.
- `src/`: application code and locked npm dependencies.
- `config/`: sanitized examples; do not put real credentials in this directory.
- `events/`: input examples. Invoking these against real credentials performs writes.
- `local-scripts/`: local-only entry points that reuse the Lambda source directly; see [local execution instructions](local-scripts/README.md).
- `docs/aws/`: observed definition, original incomplete template and sanitized metadata/policies. These are evidence, not deployment templates.
- `docs/deployment.md`: prerequisites, deliberate differences, deploy/cutover/rollback.
- `docs/validation.md`: actual validation results and remaining limits.

## Local checks

Node.js 24 and Python 3.12+ are used for the restored project. SAM CLI and cfn-lint are installed only in `.venv` (activate it before npm build/validate commands).

```bash
source .venv/bin/activate
npm ci --prefix src --ignore-scripts
npm ci --prefix local-scripts --ignore-scripts
npm test
SAM_CLI_TELEMETRY=0 npm run validate
SAM_CLI_TELEMETRY=0 npm run build
npm run compliance
```

Tests use fake AWS and Emarsys clients and do not synchronize customers. Build packages code only; it does not deploy.

See the deployment runbook before using `sam deploy`. A successful build is not a production integration test.

## Current contact policy

Only Shopify `SUBSCRIBED` customers are upserted. All other states (including missing consent) cause deletion of the whole Emarsys contact by email, based on the store currently syncing. The existing 24-hour update window still applies. See [deletion policy and cross-store behavior](docs/deployment.md#contact-deletion-policy-updated-2026-10-22) before enabling schedules.
