# Initial reconstruction inventory

Historical notes from before AWS access. Discovery and implementation are now recorded in [deployment.md](deployment.md) and [validation.md](validation.md); the missing items below are not the current status.

Inspected downloaded source on 2026-10-22. No AWS account access or deployment performed.

## Confirmed from local files

- `template.yaml` is a generated, incomplete function export.
- Region reference: `ap-southeast-1`.
- Starter function: `shopify2emarsys`, handler `index.mainHandler`.
- Referenced workflow: `ShopifyToEmarsys-wu12naibm`.
- Starter reads `/ShopifyToEmarsys/storesConfigData`, extracts keys of `stores`, and starts the workflow with `{ "stores": ["store-key"] }`.
- Candidate worker handler: `index.processStoreHandler`. It expects a JSON string containing a store key, not an object.
- Worker reads the same parameter; each store needs `shopName`, `apiKey`, and `password`.
- Emarsys client uses `API_USERNAME` and `API_PASSWORD`; neither appears in the exported template.
- Exported schedules are `cron(0 2 * * ? *)` and `cron(0 14 * * ? *)` (09:00 and 21:00 Asia/Ho_Chi_Minh if used as EventBridge UTC rules).
- Sync fetches customers updated in the preceding 24 hours and writes contacts in batches of 1,000, keyed by email.
- Existing customer field IDs and store-specific field mappings must be preserved unless verified otherwise.

## Missing evidence required for faithful reconstruction

1. State machine definition and type, retry/catch rules, concurrency and execution configuration.
2. Referenced Lambda functions, their deployed source, timeout, memory, concurrency, layers, VPC and environment variable names (values redacted).
3. IAM roles and attached/inline policies, including SSM and KMS resource scope.
4. Actual event rules, enabled state, targets, retry policy and dead-letter configuration.
5. Existing CloudFormation ownership, to distinguish a replacement stack from updating managed resources.
6. SSM parameter metadata and credential source, without decrypting or exporting secret values.
7. Execution status/duration metadata, without execution input/output or customer payloads, to assess Lambda duration limits.

Do not assume the locally exported worker is identical to the worker invoked by the live workflow.

## Local issues to address after matching the live contract

- Both handlers catch failures and return HTTP-like 500 responses. Lambda/Step Functions can treat these as successful invocations unless the actual workflow explicitly checks the payload.
- Worker logs decrypted SSM configuration; sync logs customer batches. Remove these logs.
- Exported template only defines the starter and its schedules; no workflow, worker or explicit application IAM permissions.
- Build scripts refer to Vite without build configuration and to an absent local event file / mismatched logical ID.
- Dependencies have no lockfile.
- Runtime and Shopify API version require review before a new deployment.
- Full-store retries may repeat already-written batches. Preserve or explicitly review production retry behavior.
- Deploying duplicate enabled schedules could run two independent synchronizations. Keep new schedules disabled until cutover is explicitly approved.

## Local tooling

`aws` and `sam` were not found on PATH; `~/.aws` does not exist. Node.js and npm are available. This folder is not currently a Git repository.

## Intended deliverables after discovery

- SAM template covering the verified resources, references and least-privilege IAM.
- Versioned ASL workflow definition and sanitized sample events/configuration.
- Reproducible dependency installation and usable build/validation scripts.
- Failure propagation and safe logging fixes with focused tests.
- Deployment parameters, validation instructions and a cutover/rollback runbook.

Local validation does not establish production equivalence. Do not deploy or invoke sync functions as part of discovery.
