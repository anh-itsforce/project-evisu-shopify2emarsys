# Evisu Shopify → Emarsys

Reconstructed from the downloaded Lambda source and read-only AWS discovery on 2026-10-22 (`evisu`, Singapore). No deployment or synchronization was executed.

```text
EventBridge rules (09:00 / 21:00 Vietnam; disabled by default)
  → StarterFunction: read store keys from SSM
  → Standard Step Functions: Inline Map, up to 40 stores
  → ProcessStoreFunction: subscribed upserts + durable deletion candidates
  → Wait for every store to complete
  → DeletionWorkflowFunction: batches of 10 → check every store → delete or defer
```

## Files

- `template.yaml`: three Lambda functions, an encrypted DynamoDB candidate table,, workflow, scoped IAM, schedules, log groups, starter failure queue and workflow failure alarm.
- `statemachine/sync.asl.json`: deployable definition; reads authoritative store configuration at initialization; worker input is `{ "runId": "…", "storeName": "…" }`.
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

Only Shopify `SUBSCRIBED` customers are upserted. Other states (including null consent) create deletion candidates. The workflow deletes by email only after successful checks in **every configured store** find no subscription. API errors, incomplete responses and insufficient time defer deletion. Unresolved emails stay in a durable queue and are automatically retried on the next successful sync, with fresh checks in every current store. Discovery retains the 24-hour update window; cross-store checks have no date cutoff. See [batched deletion and resume](docs/deployment.md#batched-cross-store-deletion-2026-10-23).

This update is local only: no deployment or real sync was run. Local CSV recovery remains a separate legacy write policy; it does not use the new workflow guard.
