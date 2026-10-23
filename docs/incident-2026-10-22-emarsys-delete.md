# Emarsys deletion failure — 2026-10-22

Execution `863c37b8-6205-40a1-a29f-1b5df8e395a7` failed after the Shopify JSON transport fix. HK request `2d80a9a8-0502-4b46-968d-05d8bf3f9589` fetched 21 customers and successfully submitted 18 upserts before failing in the deletion phase. Existing logs discarded the upstream error, so the specific rejection reason cannot be recovered from those logs.

Compared against `/Volumes/anh.nguyen/Projects/B8/shopify2emarsys/delete-emarsys-contacts.mjs`: both use POST `/contact/delete`, with `{key_id: '3', '3': emails}` in email mode. The CSV tool records per-contact rejections and continues; the Lambda fails the store on any partial rejection. Do not infer that a contact-not-found response caused this incident without a real error code.

Added safe diagnostics: operation, numeric HTTP status/reply code, partial rejection count and numeric rejection codes only. Upstream text, contact keys, payloads and credentials are never logged. Added deletion-batch start logs. This is a diagnostic update, not a confirmed root-cause fix. No sync or deletion was invoked during investigation.

Validation: 28 tests passed; SAM build, SAM lint and seven cfn-guard rules passed. Change set `samcli-deploy1792657154` has only Lambda code direct modifications and dependent references; service validation returned no failed events. Schedules remain disabled.

## Follow-up at 15:20 Vietnam time

Execution `9a4dc4e1-5a10-4805-9e5a-5aa8193182d3` confirms failures in `deleteContacts`. AP submitted one email and received HTTP 200/replyCode 2008. Other stores returned replyCode 0 with 2, 4, 5, 4, 3 and 34 per-contact errors; their codes were missing because the parser did not recognize code-keyed objects.

The existing sibling repo's deletion fixture uses `{email: {"2008": "No contact found with the external id: 3"}}`. The client now accepts this exact known missing-contact shape as an idempotent deletion outcome, only for submitted emails or valid batch indexes. Singleton batch-level 2008 is also accepted. Other codes, mixed errors, unmapped contacts and ambiguous multi-contact batch-level 2008 still fail. Numeric code-keyed diagnostics are now supported.

Missing contacts are logged as `alreadyAbsent`, excluded from `deletionRequestsAccepted`. Upsert behavior is unchanged. 33 tests passed, including a complete store-sync fixture using the actual Emarsys client with a simulated missing-contact response. SAM build passed. Template and guard checks from the diagnostic deployment remain applicable because the template is unchanged. Change set `samcli-deploy1792657535` updates code only with dependent references; no failed service validation events. No production sync invoked by the agent. Other stores' exact rejection codes and production end-to-end success still require a subsequent execution.
