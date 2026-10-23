# Shopify HTTP 415 after API upgrade

Execution `62ae6294-5d25-46c0-9105-26889d8a1ed6` of `SyncStateMachine-nH6uGcBUcthS` failed at 15:05:30 Vietnam time on 2026-10-22. All seven worker streams reported HTTP 415 while fetching the shop name, before fetching customers or writing to Emarsys.

Root cause: `shopify-api-node` 3.13.4 sends a raw GraphQL body with `Content-Type: application/graphql` when `graphql(query)` receives no variables argument. Modern Shopify Admin API requires `application/json`. The configured version is 2026-07. The customer pagination request already passed variables; only the shop-name request used the unsupported format.

Fix: call `shopify.graphql(shopQuery, {})`. This preserves query semantics while forcing the library's JSON request branch. No contact mapping, deletion policy, schedules or API version were changed.

Reference: https://shopify.dev/changelog/posts/graphql-over-http

Validation:
- 26 tests passed, including an actual Shopify client beforeRequest-hook test that asserts JSON content type and serialized query/variables, then aborts before network I/O.
- SAM build passed.
- CloudFormation change set showed direct changes only to both Lambda code packages (shared CodeUri), plus dependent reference reevaluations; validation returned no error events.
- Stack reached UPDATE_COMPLETE. No sync was retried by the agent; real end-to-end success remains unverified until the next authorized execution.

Change set: `arn:aws:cloudformation:ap-southeast-1:246057743161:changeSet/samcli-deploy1792656560/655ed990-d9fd-4bbd-abc1-86e03ad56bf3`.
