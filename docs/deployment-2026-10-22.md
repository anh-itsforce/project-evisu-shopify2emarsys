# Production deployment — 2026-10-22

User authorized a new stack deployment, preserving the old installation, and explicitly authorized copying the old worker's Emarsys credentials into a new SSM SecureString.

- Account: `246057743161`; region: `ap-southeast-1`; profile: `evisu`.
- Stack: `evisu-shopify2emarsys-managed`; verified status: `CREATE_COMPLETE`.
- Change set: `arn:aws:cloudformation:ap-southeast-1:246057743161:changeSet/samcli-deploy1792655808/3c5dd8b0-4786-4281-b3fc-8cff347d477b`.
- Change set contained 15 Add operations, no Modify/Remove operations; no validation error events returned.
- SAM also created/used its managed packaging resources to upload artifacts.
- Application checks before deployment: 25 tests passed, SAM lint/build passed, project guard baseline passed.

## New resources

| Resource | Physical name |
| --- | --- |
| Starter Lambda | `evisu-shopify2emarsys-managed-StarterFunction-q3y5zB9GdMxc` |
| Worker Lambda | `evisu-shopify2emarsys-managed-ProcessStoreFunction-6BNlrpNrGKd7` |
| State machine | `SyncStateMachine-nH6uGcBUcthS` |
| Morning rule | `evisu-shopify2emarsys-manage-StarterFunctionMorning-dZSmYvxOaoFb` |
| Evening rule | `evisu-shopify2emarsys-manage-StarterFunctionEvening-8CPG1Vorbxk2` |

Both functions were verified Active on Node 24. Worker: 900 seconds, Shopify API `2026-07`, store config `/ShopifyToEmarsys/storesConfigData`, credential parameter `/ShopifyToEmarsys/emarsysCredentials`. Starter: 30 seconds, points to the new state machine.

## Credentials and schedules

The new SecureString `/ShopifyToEmarsys/emarsysCredentials` version 1 uses `alias/aws/ssm`. Values were copied and compared in memory with the old worker configuration; no values were printed or saved to repository files. Two initial CLI stdin attempts failed JSON parsing before creating the parameter; the SDK operation succeeded. Old credentials were not modified.

Both new EventBridge rules are **DISABLED**. Their UTC expressions remain `cron(0 2 * * ? *)` and `cron(0 14 * * ? *)` (09:00 and 21:00 Vietnam time).

The old rules were verified DISABLED before deployment; no old Lambda, workflow, IAM role, rule or store configuration was modified or deleted.

## Verification limits and next step

No Lambda invocation or workflow execution was started. Listing executions of the new workflow returned an empty list. No Shopify requests or Emarsys contact writes/deletions were made. Therefore provisioning succeeded, but production integration behavior and Emarsys delete permission remain unverified.

The next operational step is an explicitly authorized real-data smoke test, followed by enabling only the new schedules after reviewing the result. Do not clean up the old installation until the new sync is proven stable.

CloudTrail management-event trail was logging without a reported delivery error. Log-file integrity validation was disabled; audit configuration was not changed.
