# Adminerva TV pilot release sign-off

Use this checklist for a real, restricted production release, not instance setup or a demo. Record evidence and reviewer sign-off in the release ticket before asking to enable the pilot. Keep the main app's deployment and the TV gateway's deployment separate. The [gateway runbook](../apps/adminerva-tv/README.md) describes the setting names and rollback order.

## Gate 1: Verify canonical advisory self-service

- [ ] Verify the teacher account's active canonical advisory appointment, school and academic year. St. Anselm is the owner's intended first classroom test, not a hardcoded restriction.
- [ ] Confirm a current adviser can activate their assigned display without a deployment allowlist; an unrelated teacher, ordinary student and school admin cannot activate it on their behalf.
- [ ] Confirm school admins can discover enabled displays in their own school, and officers can discover only their current authorized appointments.
- [ ] Confirm unconfigured locators do not write pairing quotas and disabled or revoked displays fail closed.
- [ ] Keep PINs, cookies, rosters and private information out of release evidence.

## Gate 2: Deploy disabled, with review and evidence

- [ ] Record the reviewed commit SHA, approving reviewer, and successful quality, packaging and viewport runs for that exact SHA. Distinguish the emulator/browser fixture results from a live sign-off.
- [ ] The production project operator verifies both Firebase secret bindings and the gateway's independent cookie and network-source keys without reading or exporting values. Verify the selected origin and private invoker permission, plus restricted gateway ingress, trusted client-IP replacement, rate limits and no caching. Record that evidence separately from the code review.
- [ ] Confirm the backend release deploys the checked-in Firestore indexes and only the two Class TV functions unless a broader deployment was approved. Verify that both new collection-scope `class_tv_publications` indexes are ready in production before enabling the master switch; check the Ready status in the production console as described in the [Firestore index guide](https://firebase.google.com/docs/firestore/query-data/indexing). Successful emulator queries do not prove the production indexes are built. Confirm both master switches are off before deploying and that management and display are denied while off. Record the previous known-good app and gateway revisions, rollback owner, and the controls available to that owner.
- [ ] On the actual classroom browser, verify that the dedicated host and install do not replace the main Adminerva app or its worker. Confirm that unconfigured and out-of-scope classes remain denied, without issuing access to those classes.

After initial index deployment and review, the existing Firebase backend workflow has a main-only **Redeploy only the two Class TV functions** option. Select it when applying a reviewed flag change or restoring the disabled state; it does not provision the gateway, update indexes, or change flags by itself. Never use a branch or the default full deployment for a TV-only rollback.

## Gate 3: Enable the scoped pilot and verify

- [ ] Enable the global service after Gates 1 and 2 are recorded; individual displays remain off until activated by their current advisers. Start live verification with St. Anselm. Verify the exact live URL and the active adviser, appointed officer and admin screens. Do not use a student's account as an operator. Use an approved account for each role.
- [ ] Use the existing approved timetable and a short, non-sensitive notice: officer drafts, adviser publishes the same reviewed revision, paired TV displays it, and the admin sees the published item without drafts or device credentials. Check that no roster, grades, attendance or private information appears. Record pass/fail, not the screen contents or identifiers of students.
- [ ] Revoke the available test device, verify it stops serving its classroom feed, and confirm the TV drops previously visible content on the next denied refresh or within its freshness limit. Disconnect, reconnect, and verify that a blank or offline display cannot reopen stale content.
- [ ] Demonstrate the emergency stop with the pilot owner: adviser/admin stops the section, verify old screens lose access and the rest of Adminerva continues to work. Re-enable only through the current adviser's activation with a fresh PIN, or leave disabled if any gate fails.
- [ ] Report the live scope, verified URL, workflow tested and anything still unverified. If no step above enabled the pilot, say it is not live.

## Operator handoff

| Gate | Evidence to record in the authorized release ticket |
| --- | --- |
| Scope | Verified canonical advisory assignment, role isolation and self-service activation; St. Anselm first acceptance classroom. |
| Disabled release | Reviewed commit and CI runs; both indexes ready; secret bindings and private gateway verified; disabled revisions and rollback owner. |
| Live acceptance | Time and result of adviser/officer/admin checks, actual display check, and emergency shutdown; release left enabled or disabled. |

Record the time, reviewer or operator, evidence link, result, and any remaining conditions for each gate. A gate without evidence remains open; a scheduled check is not a pass.

## Windows and renewable-session acceptance

- [ ] Verify a paired device survives a Windows sign-out/restart and next-day launch, including a representative long shutdown before its existing lease expires. Confirm renewal extends the same pool slot and cookie, not a new device; inspect only non-sensitive expiry metadata.
- [ ] Verify revocation and PIN rotation deny renewal; expired leases require explicit pairing again. Verify 180-day absolute age in the regression suite.
- [ ] On the actual Windows device, verify automatic sign-in launch, dedicated profile, fullscreen request and fallback, windowed/no-startup options and uninstall; ensure the main Adminerva installation remains unaffected. Verify the official distribution source before publishing.
