# Validation record — 2026-10-22

## Passed

| Check | Result | Scope |
| --- | --- | --- |
| AWS identity | Account 246057743161; IAM user branch8 | Profile evisu, read-only discovery |
| Deployed source comparison | All five source/package files matched both Lambda archives before edits | Does not compare installed dependency trees |
| `npm test` | 15/15 pass | Fake clients: orchestration input, duplicate event ID, error propagation, credential validation, WSSE digest, HTTP/application errors, sanitized output |
| SAM validate with cfn-lint | Valid template | SAM 1.169.0, cfn-lint 1.53.0; latest 1.58 conflicted with SAM's version constraint |
| SAM build | Both functions built | Node 24, x86_64 target; local macOS build |
| Packaged module import | Worker export loaded | No handler invocation, no AWS or Emarsys calls |
| AWS `ValidateStateMachineDefinition` | OK; no warnings/errors | Deployment placeholder replaced with the observed worker ARN for syntax validation only; no execution |
| cfn-guard via guardpycfn 0.1.0 | 7 project rules PASS, zero violations | Queue encryption, log retention, disabled schedule default, explicit function roles, secret references, no workflow payload logging, starter DLQ |
| npm audit | 0 known vulnerabilities | Resolved application dependency tree at validation time |

The guard rule `scoped_function_roles` checks role presence; it does not formally prove least privilege. `rules/project.guard` is a project-specific baseline, not the full AWS managed rule registry or a regulatory compliance certification. IAM policies were additionally reviewed for actual application actions and resource references.

## Not performed

- No CloudFormation change set, stack, secret, parameter or resource creation/update/deletion.
- No Lambda invocation, Step Functions execution, Shopify query or Emarsys request.
- No SSM decrypted values, Lambda environment values, workflow input/output payloads or customer logs were printed or persisted.
- No deployment-role permission proof, account-aware CloudFormation change-set validation, deployed runtime smoke test, or live authentication test.
- No performance/load proof for 256 MB / 900-second workers; no confirmation of the observed historical failure's cause.
- No full end-to-end contact mapping, pagination or consent regression test against actual stores/accounts. Existing transformation code was preserved apart from logging and client injection.

The application is reconstructed and locally buildable. Production readiness still requires the secret provisioning and authorized integration/cutover steps in `deployment.md`.

## Reproduce

```bash
source .venv/bin/activate
npm ci --prefix src --ignore-scripts
npm test
SAM_CLI_TELEMETRY=0 sam validate --lint --region ap-southeast-1
SAM_CLI_TELEMETRY=0 sam build
python scripts/check-compliance.py
npm audit --prefix src --omit=dev
```

Full local guard results are saved to ignored `.local/compliance.json`. Raw discovery artifacts are under ignored `.local/aws-discovery`; selected non-secret evidence is under `docs/aws`.

## Non-subscriber deletion update — 2026-10-22

25 unit/integration-fixture tests passed, including store-local deletion for every non-SUBSCRIBED status, unchanged subscribed contact mapping, 1,001 deletion batching, missing/duplicate emails, failed pagination and deletion failures. SAM build passed for both functions. No live deletion, sync invocation or deployment was performed. The configured Emarsys user still needs delete permission verified through an authorized test-account integration run.

## Deployment completed later on 2026-10-22

The new production stack reached CREATE_COMPLETE with schedules disabled. The earlier statements that no stack/parameter had been created describe the pre-deployment stage, not the current state. See [deployment-2026-10-22.md](deployment-2026-10-22.md). No real synchronization or deletion was executed.

## Batched all-store deletion — 2026-10-23 (local only)

- 65 tests passed with fake clients / intercepted transport. New coverage includes the collection barrier, candidate deduplication, a subscription in any store, failed checks, partial/ambiguous responses, null versus missing consent fields, pagination caps, time budget exhaustion, configuration changes, expired runs, fresh checks on resume, unknown delete outcomes, failed-batch recovery, continuation cursor preservation and upsert-only local invocation.
- SAM validate/cfn-lint passed. SAM build packages three functions. Packaged exports were imported without invoking a handler.
- Nine project cfn-guard rules passed, including encrypted/retained candidate storage with TTL and the bounded 300-second deletion worker. `git diff --check` passed.
- ASL control flow is covered by local graph assertions. This revision was not sent to AWS `ValidateStateMachineDefinition`; cloud service acceptance and integration remain unverified.
- No deploy/change set, Lambda invocation, Step Functions execution, Shopify request or Emarsys request was performed. No production performance claim is made. The 900-second collection worker is unchanged; only the added verification/deletion work is split into bounded invocations.
- Historical initial behavior (superseded by the automatic retry update below): a completed execution could contain deferred candidates requiring manual resume within seven days. Continuation execution success must be followed through the linked child execution.

## Automatic retry across sync runs — 2026-10-23 (local only)

- 75 tests passed. Added coverage for next-schedule retry without rediscovery, fresh all-store checks, new subscriptions, changed store configuration, repeated failures past audit TTL, partial collection writes, unknown Emarsys outcomes, queue deduplication/pagination, and conditional acknowledgement preserving newer observations.
- SAM build and SAM validate/cfn-lint passed; all nine existing project guard rules passed. Packaged handler imported successfully without invocation. `git diff --check` passed.
- The shared retry queue intentionally has no TTL; resolved entries are removed conditionally after recording the outcome. Run metadata/audit history still expires after seven days. IAM permits `DeleteItem` only for the `retry` partition of the candidate table.
- Unresolved contacts are automatically checked again after all collection workers finish in the next sync. Manual resume is optional, not required for automatic retries. Earlier manual-only retry notes above describe the superseded implementation.
- No deployment, AWS service validation/invocation, Shopify request, Emarsys request or real sync was performed. Cloud integration and throughput remain unverified. The existing no-overlapping-runs constraint remains; revision-checked acknowledgement is not a distributed workflow lock.
