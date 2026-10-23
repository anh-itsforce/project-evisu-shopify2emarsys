# Deployment and cutover

## Verified existing system (2026-10-22, Asia/Ho_Chi_Minh)

Account `246057743161`, region `ap-southeast-1`, profile `evisu`.

| Component | Observed configuration |
| --- | --- |
| Starter | `shopify2emarsys`, `index.mainHandler`, Node 20, 128 MB, 3 seconds |
| Worker | `shopify2emarsys-processStore`, `index.processStoreHandler`, Node 20, 256 MB, 900 seconds |
| Workflow | `ShopifyToEmarsys-wu12naibm`, STANDARD, Inline Map, direct Lambda task, no Retry/Catch, default concurrency |
| Schedules | `emarsys-sync-1`: `cron(0 2 * * ? *)`; `emarsys-sync-2`: `cron(0 14 * * ? *)`; both DISABLED |
| Store config | `/ShopifyToEmarsys/storesConfigData`, SecureString, `alias/aws/ssm`, version 5; value NOT read |
| Emarsys credentials | Worker environment variable names `API_USERNAME` / `API_PASSWORD`; values NOT read |
| Worker isolation | No VPC, layers, aliases, event source mappings or reserved concurrency found |
| Workflow logging | OFF; tracing disabled; AWS-owned encryption key |
| Ownership | CloudFormation physical-resource lookups found no owning stack for the two functions or workflow |

Five execution metadata records were inspected. One failed execution ran from 2026-10-20 21:00:51 to 21:15:52 Vietnam time. This is consistent with a worker timeout but is NOT a confirmed root cause; execution payloads/history and logs were not read. SUCCEEDED records do not prove every contact synced because the old worker swallowed errors.

Both deployed code archives matched all five local source/package files byte-for-byte before changes. Dependency trees were not compared; the downloaded source had no lockfile. IAM evidence is saved under `docs/aws`. Raw downloaded source is local-only under `.local/aws-discovery`.

## Deliberate differences in the restored project

- Create a separate managed stack with generated physical names. This does NOT adopt or overwrite the existing console resources. Do not attempt to reuse old function names without a separately reviewed CloudFormation import plan.
- Keep both schedules disabled; their UTC expressions match production. No old resource is deleted.
- Preserve the string worker input, parallel Inline Map, contact field IDs, email upsert key, 24-hour rolling lookback, 1,000-contact batches and 1-second inter-batch delay. Explicit `MaxConcurrency: 40` expresses the former Inline Map default ceiling.
- Worker remains 256 MB / 900 seconds. Starter timeout increases to 30 seconds for SSM and workflow startup.
- Node.js 24 and AWS SDK v3 replace Node.js 20 / SDK v2. Dependencies are locked.
- Shopify API version becomes a parameter, default `2026-07`. The original `2024-07` is retired and Shopify falls forward automatically; staging must verify the selected version and protected customer-data access. See [Shopify versioning](https://shopify.dev/docs/api/usage/versioning).
- Emarsys credentials move to a separate existing SSM SecureString, fetched at runtime. No secrets are CloudFormation parameter values. `node-emarsys` / `request` are replaced by native fetch, preserving the v2 contact endpoint and legacy WSSE hex-then-base64 digest. HTTP timeout is 60 seconds, redirects are refused, and failed replies reject.
- Errors reject the Lambda invocation instead of returning an HTTP-like 500 response. No workflow retries were added: replay can repeat batches already written.
- Scheduled EventBridge IDs become execution names for duplicate-delivery suppression. This is NOT a global lock: distinct scheduled/manual events can still overlap, and manually retrying a failed execution needs a new event ID or no ID.
- Decrypted config and contact payload logs are removed. Error-only workflow logging excludes execution data. Log groups are retained for 30 days and retained on stack deletion.
- Starter async failures have an encrypted SQS DLQ. The workflow failure alarm has no notification destination yet; it is visible in CloudWatch only. EventBridge target-delivery DLQ is not configured.
- IAM grants exact parameter ARNs, worker invocation and workflow startup. CloudWatch log-delivery actions require wildcard resources. Customer-managed config KMS keys are optional; their key policy must also allow the roles.

## Prerequisites

1. Keep the existing schedules disabled during validation. Re-check their status at cutover because discovery is a snapshot.
2. In AWS Console, prepare an SSM **SecureString** containing the JSON shape in `config/emarsys.example.json`. Copy credentials through your approved secret-management process; never paste them into chat, command-line arguments or repository files. This parameter has NOT been created by the agent.
3. Existing store configuration shape is documented in `config/stores.example.json`. For staging, use a separate store config and a test Emarsys account. A stack named staging still writes to production if supplied production credentials.
4. If using a customer-managed key, both config parameters must use that key and `ConfigKmsKeyArn` must be provided; otherwise use the AWS-managed SSM key. Parameters must exist in the deployment account/region.
5. Install tool versions from `requirements-tools.txt` in a Python 3.12+ virtual environment, then activate it. Node 24 is required. The machine's system Python 3.9 is too old for this toolchain.
6. Provisioning requires a deployment role with CloudFormation, SAM packaging S3, IAM/pass-role and resource creation permissions. Read-only discovery access does not establish deployment permission.

## Prepare a reviewable change set (NOT performed)

Build and run all checks first. Replace the two example parameter paths with existing TEST parameter paths:

```bash
source .venv/bin/activate
npm ci --prefix src --ignore-scripts
npm test
sam validate --lint --region ap-southeast-1
sam build
sam deploy --config-env staging --no-execute-changeset \
  --parameter-overrides \
  EnvironmentName=staging \
  ScheduleState=DISABLED \
  SSMParameterPath=/REPLACE/test/stores \
  EmarsysParameterPath=/REPLACE/test/emarsys
```

`--no-execute-changeset` still uploads artifacts and creates AWS change-set/packaging resources. It is NOT a read-only dry-run. These commands are for a later authorized deployment, not part of discovery.

Review that the change set creates only the new application resources. It must not modify existing Lambdas, rules, config parameters or workflow. Execute the reviewed change set only after approval.

## Integration verification and production cutover

1. Deploy staging with schedules disabled and test credentials. Verify configured secrets exist, IAM can decrypt them, and imports initialize on Lambda Node 24/x86_64. Local builds on this Mac do not prove the deployed architecture.
2. With explicit authorization for external writes, run one known test store. Check both workflow status and the resulting Emarsys field values, consent flags, partial response errors and contact counts.
3. Test pagination, multiple batches and failures under realistic load. The worker still buffers all customers and has a 15-minute ceiling; checkpoint/page-based processing remains a follow-up if loads exceed that bound.
4. Prepare the production change set with `--config-env prod`, `EnvironmentName=prod`, the production config paths and `ScheduleState=DISABLED`. Review and deploy it separately.
5. Confirm no old/new execution is running before enabling the new schedules through `ScheduleState=ENABLED`. Keep old rules disabled. Connect an alarm notification destination before unattended operation.
6. Check the first scheduled executions and downstream results. A successful execution alone is not proof of per-contact acceptance.

## Rollback and limits

Disable the new schedules first, inspect running executions and allow in-flight writes to settle. Roll back code via the previous reviewed stack artifact. The previous Lambdas/workflow remain available, but the old schedules were disabled at discovery: do not automatically enable them as rollback. Re-enabling them needs a deliberate operational decision.

CloudFormation rollback cannot undo writes already made to Emarsys. The rolling 24-hour window is not a durable checkpoint; outages longer than 24 hours can miss changes. Backfills need a separately reviewed bounded process.

WSSE is preserved for compatibility, not as a long-term authentication design. SAP announces its retirement at the end of 2026; plan OIDC migration and credential provisioning separately before that deadline. [SAP API authentication notice](https://help.sap.com/docs/SAP_EMARSYS/5d44574160f44536b0130abf58cb87cc/fdf6023c74c11014b724bbfdb6028c98.html)

## Contact deletion policy (updated 2026-10-22)

The sync now preserves the original subscription predicate: only `marketingState` normalized to `subscribed` is subscribed. Every other state, including missing consent, is not subscribed.

- Subscribed customers retain the existing contact upsert mapping.
- Non-subscribed customers are never upserted; their entire Emarsys contact is deleted by email using `POST /api/v2/contact/delete`, payload `{ "key_id": "3", "3": ["email"] }`.
- Email is the deletion identifier, not Shopify customer ID. Empty emails are skipped. Deletion keys are trimmed, lowercased and deduplicated. A non-subscribed row wins over a subscribed duplicate email within the same store scan.
- The decision is explicitly per store, even if another store has the same email subscribed. The workflow still runs stores in parallel, so a different store's upsert can recreate a deleted contact; final cross-store state is order-dependent. No cross-store precedence or permanent suppression is implemented.
- The existing updated-in-the-last-24-hours filter is unchanged. This is not a full historical cleanup of every non-subscriber.
- All Shopify pages are fetched before any writes. Upserts run first, followed by deletions, in batches of at most 1,000 with delays between requests. A failure stops subsequent batches and fails the worker; earlier successful writes are not rolled back.
- Nonzero reply codes and per-contact errors in `data.errors` fail deletion. This includes missing-contact errors if Emarsys reports them: no undocumented error code is treated as successful deletion. Logs contain counts, not contact emails.
- Emarsys API credentials must have delete-contacts permission in addition to update/create permission. Nothing was provisioned or deleted during development.

Verification: `npm test` covers all non-subscribed states, unchanged subscribed mappings for seven stores/fallback, 1,001-contact pagination/batching, duplicate and empty emails, scan failure, second deletion-batch failure, the per-store decision and exact deletion request shape. Tests use fake clients only. A real integration check requires separately authorized test-contact writes.
