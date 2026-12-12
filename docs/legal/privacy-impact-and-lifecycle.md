# Privacy impact assessment, retention, rights and incident procedures — working templates

> WORKING DRAFT — 2026-12-12. Not approved, executed, published as policy, or a representation of legal compliance. Complete bracketed fields privately; obtain qualified legal, institutional and privacy review. Do not commit personal data, contracts, keys, private approvals or completed evidence to this public repository.

## Assessment template
For each deployed or proposed flow document: purpose and necessity; controller/processor; lawful basis including §13 for sensitive data; children and vulnerable subjects; sources; data fields; identity/tenant authorization; recipients/vendors and regions; retention; access/correction/deletion; human review; threat scenario; likelihood/severity; mitigation and residual risk; responsible reviewer; approval and re-review date. Keep populated assessments privately. Assess historical processing, legacy paths, privileged access, school transfers, AI, diagnostics, school exports and native offline caches. High residual risk: do not activate pending review.

## Preliminary source review (not production assurance)
Main baseline c9c30558: firestore.rules contains explicit denied internal collections and role/owner-scoped access; js/core/auth-guard-v4-pilot.js checks verified school membership; functions/index.js contains server-side platform-preview mutation handling. Native draft #295 includes gated verified-account handoff and per-account storage. These support defense-in-depth, not proof of all flows or lawful processing. Legacy rules still contain broad administrator and legacy-access branches; audit their actual reach. Verify actual deployed rules, Admin SDK callables (rules do not constrain privileged server writes), storage paths, object URLs, logs, service IAM, third-party requests, keys, backups, deletion, cross-tenant tests and school-level approval. No live data was accessed in this review.

## Retention schedule template
| Class | Trigger | Required basis / disposition |
|---|---|---|
| Account and membership | Departure / closure | Revoke access; keep only justified identity/history links |
| Official student/grade/evidence records | End of enrollment / statutory schedule | School sets required retention; export, restrict or delete with authority |
| Drafts and local files | Submission, withdrawal, device offboarding | Recovery window then controlled disposal; do not delete unsaved student work |
| Security/diagnostic logs | Event date | Minimum justified duration, redact credentials and content; restricted access |
| Research data | Approved study end | Approved retention; de-identify; destroy linkage separately when lawful |
| Backups | Rotation / legal hold | Bounded expiry, restore authorization and reapply deletion controls |
| Finance/health/guidance | Approved module only | Domain-specific legal and institutional schedule |

Do not assign invented periods. Controller and counsel record exact periods, legal holds, exemptions, deletion method, backup lag and evidence. Test restores and disposition against synthetic data.

## Rights procedure
Receive privately, verify requester/guardian authority, identify responsible PIC, preserve necessary evidence, scope records, redact other persons' information, respond under applicable time limits, correct via audited canonical workflows, document retention exceptions and appeal/escalation. Account deletion is not deletion of another person's official school record. Implement discoverable app/web request paths before relevant store release.

## Incident response
1. Protect people and stop exposure; restrict credentials/routes, preserve logs and evidence, avoid destructive response. 2. Notify responsible school DPO and security lead immediately; investigate scope, time, affected persons, categories and consequences. 3. Controller assesses reportability and documents decision; where required notify NPC and affected subjects within applicable 72 hours from knowledge/reasonable belief; do not wait for certainty where notification is required. 4. Contain, remediate, restore with authorization, communicate accurately, review and record. 5. Test incident drills and maintain private incident registry; assess annual reporting and NPC registration obligations including risk-based trigger, not only count thresholds.

Sources: https://privacy.gov.ph/DATA-PRIVACY-ACT/ ; https://privacy.gov.ph/exercising-breach-reporting-procedures/ ; https://privacy.gov.ph/reminder-on-mandatory-data-protection-officer-and-data-processing-system-registration/
