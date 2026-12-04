> **Status authority:** This is a technical specification and inactive code foundation. The sole product roadmap and status record is the Adminerva School OS master plan.

# Adminerva Exam Integrity Engine + Adminerva Companion

## Architecture
One monitoring system supports two optional capture methods under the existing teacher-controlled Studio assessment session: browser observation (tab visibility/focus, connection, authorized screen snapshots) and a visible desktop Companion (foreground app names, bounded running-app names and authorized full-screen capture). The existing assessment deployment, offering, enrollment, manually controlled session epoch and final checkpoint remain authoritative.

Teacher monitoring belongs with Deployed Tasks and Class save history, not a new assessment or duplicate roster. Activity events and screenshots are observational records, never automatic cheating verdicts or grades. Student code, autosave, final-save receipts, session closing and grade evidence stay unchanged.

## Status of this branch
- Added a small server-side event normalization contract without any persistence, endpoint or authorization.
- Added a transport-agnostic browser event observer with mandatory opt-in arguments; it is intentionally NOT imported into live Studio.
- Added focused tests for event bounds, discarded sensitive fields, inactive defaults and stop behavior.
- No screenshot uploads, desktop installer, native app telemetry, teacher dashboard, permission settings or monitoring backend are operational.

## Privacy, security and authorization contract
- Default OFF, per-exam deployment policy; provide explicit examination notice, relevant consent/guardian authorization and school-approved retention before any observation or screen capture.
- Browser getDisplayMedia requires a student action and selection. It cannot force entire-monitor sharing or persist that permission. Show unavailable or interrupted states honestly.
- Companion is an internal module of the existing Adminerva native application on Windows, macOS, Android and iOS/iPadOS, not a separate installer; require an obvious recording indicator, Stop control, current school/student/exam and OS screen permissions. No stealth startup, hidden background capture, keylogging, clipboard monitoring, microphone, webcam, raw process paths, window titles, URL/query strings or screen-text extraction.
- Server must bind auth UID to verified school person and active enrollment; validate school, roles, offering, published/open exam, exact session epoch, replay protection and bounded rate. Never trust client identity or timestamps. Separate teacher-only review from platform operations.
- Pair Companion to an authenticated student browser using a short-lived one-session code, a per-device key and audited revocation. Never embed permanent user credentials in the desktop app.
- Keep screenshot blobs in private school-owned object storage (not Firestore or immutable code checkpoints), with restricted grants, server timestamps, digests, access audit, size/retention limits and approved deletion governance.
- On Close stop monitoring authorization immediately, independent of the 60-second final code-save grace. Do not accept uploads from a previous epoch. Monitoring failure cannot lock the editor, rewrite grades or destroy code.
- Mobile/iOS/unsupported browser mode must display limited coverage, not claim full desktop monitoring. Native agents require OS-specific testing and code signing.

## Integration sequence
1. School-approved policy and retention model; tenant-scoped callables for get policy, submit activity, class status, student timeline, and private signed snapshot uploads.
2. Student exam-entry notice and browser observer wired only after server-verification of an open session and appropriate authorization; stop on close, school switch or logout.
3. Teacher per-class monitoring status/timeline integrated into Deployed Tasks and Class save history; activity evidence read lazily.
4. Integrated Companion module with explicit session authorization and visible, platform-appropriate features, followed by signed application release and device validation. No standalone Companion installer. Mobile does not inherit desktop observation or capture permissions.

Never mark the feature live merely because a PR, model contract or website asset exists. Preserve existing practical exam, assessment, Studio and Class Record workflows.

## Client readiness contract
`js/core/exam-client-readiness.mjs` consumes the existing shared app compatibility descriptor and distinguishes browser, preview, incompatible, mobile and unpaired desktop states. Policy and notice presentation snapshots must match school, offering, task, epoch and notice revision; this is presentation only, never an authorization grant. All states remain monitoring-inactive, Companion-unavailable and non-blocking for Studio. No live caller, native IPC, device permission, capture or event endpoint is added. The signed native login/pilot work in PR #295 remains independent and must be reconciled before enabling any Companion pairing.

## Read-only server context
The existing `schoolAssessments` callable accepts `exam_integrity_status` with schoolId, offeringId, taskId and explicit examRole. It re-reads school, membership, offering, assessment and role-specific grants in a read-only transaction. No platform-only override, historical UID fallback or client-supplied epoch/policy grants access. It returns the current canonical epoch and open status plus an always-disabled policy. Closing ends readiness immediately, independently of final save grace. This action is not wired to a live student/teacher page, does not persist anything and does not authorize monitoring. Policy activation, retention and notice/consent governance are not implemented.

## Institutional policy draft
The existing `schoolAssessments` callable exposes `exam_policy_draft_get` and `exam_policy_draft_save` only to verified active school administrators with explicit membership. The server-only `schools/{schoolId}/exam_integrity_config/policy_draft` holds proposed notice (1–2000 characters), proposed retention (1–30 days, not an actual deletion policy), revision and disabled draft status. Save checks the prior revision and creates a minimal directory audit entry atomically. No additional reason field is required. It is not consent or an approved policy and is never consumed by exam readiness to enable observation. No frontend is connected yet. No capture, event collection or storage permissions are granted.

## UI integration (inactive only)
School Profile provides an expandable, lazy policy draft editor. Tenant leases and generation guards prevent stale cross-school responses; conflict errors retain unsaved text. Teacher Deployed Tasks offers a read-only on-demand integrity status check inside More actions. Studio's existing exam indicator clarifies that practical restrictions are not observation and Companion is off. No new student polling, modal, monitor, native permissions, or editor restrictions are added. Restricted pilot client advertisements cannot authorize Companion.

## Exam-specific preparation (teacher-only)
`exam_integrity_status` adds preparation details for authorized teachers only. A closed/waiting active published manual Studio deployment targets the next canonical epoch; an open exam can only read its already-prepared snapshot. `exam_integrity_prepare_notice` validates current school membership, assignment, exact offering, draft revision, assessment revision and next epoch in the same transaction. It creates an immutable disabled draft snapshot and minimal assessment audit entry; no task, roster, student or grade write occurs. Prepared content is not approved policy and is never returned to a student. A new epoch can prepare a new revision; earlier snapshots remain unchanged. The UI exposes this as an on-demand teacher-only review under existing Deployed Tasks readiness. Actual school approval, appropriate student/guardian authorization, student-facing notice and retention enforcement are separate unimplemented release gates.

## Informational notice approval and correction
Explicit active school administrators may approve or withdraw a saved informational notice revision. Approval is not monitoring authorization; every record remains disabled, and no consent is recorded. Immutable approval history lives beneath the school's `approved_notice` document. A teacher can correct preparation only before the target session opens, with expected preparation, assessment, epoch and school draft revisions; superseded preparation records are retained under that session. An enrolled student status response contains notice text only for an open session whose prepared approved notice exactly matches the school's current approved revision and content. Withdrawal or supersession suppresses the old display without replacing an open session's prepared content. All observation and retention operations remain inactive.

Student Studio retrieves the approved informational notice only when its existing exam indicator is opened. The optional view checks the current verified school, project binding, account and session epoch before rendering text; stale responses are ignored and close/account/school changes clear it. A failed read never changes exam controls, save status or execution. Notice withdrawal takes effect on the next read; no new polling process is introduced.

## Companion availability (not connected)
Studio reads the optional native desktop `getCompanionStatus` only after the existing on-demand exam notice response is verified. It passes no identifiers or credentials. Browser, mobile, public preview and incompatible clients never request host status. An absent/invalid/late host response remains unavailable and does not delay the notice or block examination operations. The native IPC in #295 returns a fixed disabled state only to the current authenticated top-level Student Studio frame; logout/navigation invalidates access. Desktop public and restricted-pilot builds explicitly deny display-media requests. These are availability and permission-boundary checks, not pairing or monitoring. The ordinary native account handoff remains distinct from any future exam-specific Companion pairing.

## Unified native product boundary (owner decision, Dec 4)
One Adminerva installation per platform contains the internal Companion module. The same native account, application shell, update channel and canonical exam session are reused. Android/iOS use the same optional read-only Companion status contract as desktop, through their existing confirmed Studio bridge; public previews and engineering fixtures do not receive the feature bridge. Mobile is limited to supported and explicitly authorized in-app functions, not desktop-equivalent process or screen observation. Browser and PWA remain browser-limited. This revision adds status display only; no monitoring, capture, permissions, background agent, pairing or installation requirement is activated.

## Integrated readiness lifecycle
An on-demand native status reply establishes a local 30-second diagnostic readiness lease bound to the already verified school, offering, assessment, epoch, account and project. The lease is not a native device attestation, connection grant, authorization or consent. It expires without renewal or polling; visibility suspension, page exit, stale server contact, account/school/project change and existing exam close paths clear it. No scope IDs are passed to the host. Teacher readiness includes release-boundary facts alongside the current notice preparation, without student connection counts or another roster. The existing Class save history remains the source for confirmed checkpoints. No evidence writes, observation, capture or native permissions are introduced.
