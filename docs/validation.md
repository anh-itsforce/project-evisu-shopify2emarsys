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
