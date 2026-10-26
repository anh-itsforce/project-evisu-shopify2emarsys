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
- Use object worker input `{runId, storeName}` with a parallel Inline Map; preserve contact field IDs, email upsert key, 24-hour rolling lookback, 1,000-contact batches and 1-second inter-batch delay. Explicit `MaxConcurrency: 40` expresses the former Inline Map default ceiling.
- Worker remains 256 MB / 900 seconds. Starter timeout increases to 30 seconds for SSM and workflow startup.
- Node.js 24 and AWS SDK v3 replace Node.js 20 / SDK v2. Dependencies are locked.
- Shopify API version becomes a parameter, default `2026-07`. The original `2024-07` is retired and Shopify falls forward automatically; staging must verify the selected version and protected customer-data access. See [Shopify versioning](https://shopify.dev/docs/api/usage/versioning).
- Emarsys credentials move to a separate existing SSM SecureString, fetched at runtime. No secrets are CloudFormation parameter values. `node-emarsys` / `request` are replaced by native fetch, preserving the v2 contact endpoint and legacy WSSE hex-then-base64 digest. HTTP timeout is 60 seconds, redirects are refused, and failed replies reject.
- Errors reject the Lambda invocation instead of returning an HTTP-like 500 response. No automatic retries of contact writes were added: replay can repeat batches already written.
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

## Batched cross-store deletion (2026-10-23)

Scheduled sync retains the original subscription predicate: only `SUBSCRIBED` is subscribed. Other states and explicitly null consent create a candidate. Missing response fields, incomplete pages, ambiguous exact-email matches or API errors are failures, not proof of no subscription.

1. Initialize from the complete SSM stores configuration (caller-supplied store subsets do not limit checks). Persist a configuration fingerprint and run metadata in DynamoDB.
2. Sync stores in parallel. Preserve subscribed contact mappings and the preceding-24-hour discovery window. Normalize/deduplicate non-subscribed emails into a shared cross-run retry queue before writing run audit records; workers do not delete. A subscribed duplicate can still be upserted. If any worker fails, the workflow stops before the deletion phase.
3. After every worker succeeds, mark collection complete. Query the shared queue consistently in pages of 10, including unresolved emails from previous runs even if Shopify has not updated them in the last 24 hours. A fresh 300-second Lambda invocation handles each page, with a 310-second Step Functions task timeout. Each email is looked up by exact normalized email in **all configured stores**, including customers outside the discovery window. Absence is accepted only after valid, complete pagination. Lookups have a 10-second request timeout, no automatic retries, and a five-page safety limit.
4. Delete the entire Emarsys contact by email only when every store check succeeded and none returned subscribed. A subscribed customer in any store protects the contact. Recheck configuration before deletion; a change to stores/credentials/API version defers deletion. Checks stop starting new requests with less than 90 seconds remaining; delete requests require at least 75 seconds remaining and have a 60-second HTTP timeout.
5. Failed checks/deletes become `deferred`. Hard Lambda failures/timeouts route to a recovery step that marks unfinished page entries deferred and continues to the next page. If recovery itself fails, the execution fails; unresolved rows remain durable. Unknown delete outcomes are never reported as confirmed success; a later retry performs fresh all-store checks.
6. Every 500 pages, start a continuation execution with the same run/cursor, bounding execution history. The parent ends after dispatch; its success means handoff succeeded, not that the continuation has finished. Follow the linked continuation execution. The existing workflow failure alarm applies to all executions.

DynamoDB uses on-demand billing, managed encryption and retained resources. Run metadata/audit records have a seven-day TTL. Unresolved entries in the `retry` partition deliberately omit TTL, so outages longer than seven days do not silently discard pending work. Application code refuses expired runs even before asynchronous TTL cleanup removes rows. Candidate emails stay in DynamoDB, not workflow inputs or outputs; only run IDs, hashed cursors and counts enter execution history. `deleted` includes confirmed already-absent contacts (known Emarsys code 2008). Batch counts describe that batch, not a whole-run total; inspect candidate statuses for run-level outcomes.

### Automatic retry on the next sync

Every new sync processes the shared retry queue **after all store workers complete successfully**. No manual resume, old run ID or recent Shopify update is needed. Each attempt uses the new run's complete current SSM store configuration and performs fresh exact-email lookups in every store. Old check results are audit history only and never authorize a delete.

- Successful delete (including known already-absent responses): remove the queue entry after recording the outcome.
- Successful checks find a subscription: keep the Emarsys contact and remove the queue entry. A later newly discovered non-subscription can enqueue that email again.
- Any check failure, incomplete response, low time budget or unknown deletion outcome: retain the queue entry for a future sync. An unresolved email occupies one queue entry regardless of repeated discovery across stores/runs.
- Queue acknowledgements use a revision condition, so they cannot discard a newer observation written by a collector. If persisting the audit or acknowledging the queue fails, the item remains eligible for fresh checks. The workflow may fail when database persistence fails; this never turns missing evidence into permission to delete.

Run metadata can expire without expiring unresolved work. Queue entries retain email addresses until resolved; only audit history has a seven-day TTL. No new schedule is introduced: retries follow the existing sync schedule. If collection fails, no deletion checks run; the queue remains for the next successful sync. Backlog processing remains bounded to 10 candidates per Lambda invocation with execution continuation every 500 batches.

Optional manual retry remains available, with separate authorization for real writes, by starting the state machine with `{ "resumeRunId": "<runId>" }`. It now scans the shared outstanding queue, not just the original run's emails. The referenced run must have completed collection, remain unexpired and match the current configuration. Continuations pass `resumeCursor`; omit it for a complete manual retry of the outstanding queue. After expiry/config changes, simply start a new normal sync, which establishes fresh metadata and checks the retained queue against current stores.

This queue format is introduced before deployment of the batched workflow. Run-only candidate rows from an independently deployed older version would need an explicit migration; they are not automatically scanned. No deployment or real sync was performed for this change.

### Limits and operational requirements

The phase barrier prevents upserts from this run racing its own deletions. Do not overlap scheduled/manual runs, resumes, local scripts or the old workflow against the same Emarsys account. There is no global distributed lock. Shopify consent can change between the final read and the Emarsys request; the APIs do not provide a cross-system atomic transaction. The guarantee applies to successful observations during the checks, not future consent changes.

The existing store discovery/upsert Lambda still buffers customers and has a 900-second ceiling. This change bounds the added cross-store deletion work, not the discovery worker. API latency/rate limits may defer an entire candidate to the next sync; local tests do not establish production throughput.

`local:sync --store ...` now performs subscribed upserts only, so single-store invocations cannot bypass the deletion gate. The staged CSV recovery scripts retain their explicitly separate legacy per-store write policy and can still delete globally when run with `--execute`; they do not use DynamoDB or this workflow.

AWS references: [Step Functions error handling](https://docs.aws.amazon.com/step-functions/latest/dg/concepts-error-handling.html), [DynamoDB query pagination](https://docs.aws.amazon.com/amazondynamodb/latest/APIReference/API_Query.html), [SDK request-handler configuration](https://docs.aws.amazon.com/sdk-for-javascript/v3/developer-guide/node-configuring-maxsockets.html).
