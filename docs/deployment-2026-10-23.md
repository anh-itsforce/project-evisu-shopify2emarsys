# Production update — 2026-10-23 (Asia/Ho_Chi_Minh)

User authorized deployment of the batched all-store deletion workflow with automatic retry on subsequent syncs. No sync execution was requested or started during this deployment.

- Account: `246057743161`; region: `ap-southeast-1`; profile: `evisu`.
- Stack: `evisu-shopify2emarsys-managed`; final verified status: `UPDATE_COMPLETE`.
- Change set: `samcli-deploy1792750188`; reviewed before execution. Three Add operations (candidate table, deletion worker, continuation policy); no Remove operations and no replacement of existing functions/workflow.
- AWS authentication was refreshed with explicit user permission. No credentials were printed or copied into project files.
- Production SAM config now preserves `ScheduleState=ENABLED`. Before deployment both actual EventBridge rules were already enabled even though the old stack parameter said disabled; this deployment reconciled that drift without changing the actual schedule behavior. Staging defaults remain disabled.

## Validation

80 local tests passed. SAM validate/cfn-lint, SAM build and all nine project guard rules passed. AWS Step Functions definition validation returned `OK` with no diagnostics. CloudFormation change-set creation succeeded and `describe-events` reported no validation findings. These checks do not prove live contact synchronization.

CloudTrail management-event logging was active with no delivery error. Log-file integrity validation remained disabled; audit configuration was not changed.

## Verified resources after deployment

| Resource | Physical name | Verification |
| --- | --- | --- |
| Starter | `evisu-shopify2emarsys-managed-StarterFunction-q3y5zB9GdMxc` | Active, update Successful, Node 24, timeout 30s |
| Store worker | `evisu-shopify2emarsys-managed-ProcessStoreFunction-6BNlrpNrGKd7` | Active, update Successful, Node 24, timeout 900s |
| Deletion worker | `evisu-shopify2emarsys-man-DeletionWorkflowFunction-pPHL6qUPUsPa` | Active, update Successful, Node 24, timeout 300s |
| Candidate table | `evisu-shopify2emarsys-managed-CandidateTable-8MTSBLRZY7DX` | ACTIVE, encryption ENABLED, on-demand billing, TTL on expiresAt ENABLED |
| State machine | `SyncStateMachine-nH6uGcBUcthS` | ACTIVE; downloaded definition matches local ASL with deployed Lambda ARNs exactly |

Both workers reference the new table. Run history uses TTL; unresolved queue entries omit expiresAt so they survive for the next sync. Both EventBridge rules remain ENABLED at 09:00 and 21:00 Vietnam time. No running executions were present before or after deployment verification. Existing legacy installation was not modified.

## Limits

No Lambda invocation, workflow execution, Shopify query or Emarsys write was performed as part of this deployment. Earlier local targeted syncs are separate operations and do not verify the deployed orchestration. The next scheduled execution will use this version; end-to-end production behavior remains to be observed.
