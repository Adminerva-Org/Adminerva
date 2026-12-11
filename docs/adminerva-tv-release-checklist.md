# Adminerva TV pilot release sign-off

Use this checklist for a real, restricted production release, not instance setup or a demo. Record evidence and reviewer sign-off in the release ticket before asking to enable the pilot. Keep the main app's deployment and the TV gateway's deployment separate. The [gateway runbook](../apps/adminerva-tv/README.md) describes the setting names and rollback order.

## Gate 1: Confirm the only eligible sections

- [ ] A school operator verifies the school, active academic year, and canonical section record for St. Anselm. A display label on its own is not evidence of identity.
- [ ] Verify the owner's current active advisory assignment using the school's normal Adminerva admin view. If it identifies the same canonical section and year, record one scope; otherwise record exactly two. If there are multiple assignments or the record is inactive, stop and resolve the ambiguity with the owner.
- [ ] Record only the verified school/section/year scope and the evidence location in authorized deployment records. Do not attach rosters, student screenshots, names, contact data, grades, attendance, PINs or cookies to the repository or logs.
- [ ] Verify the agreed role matrix: current adviser manages officers, devices and publication; appointed enrolled officer can draft but not publish; school admin sees approved content and can shut down; ordinary students and out-of-scope staff see no controls. No new role grants or repurposed attendance access.

## Gate 2: Deploy disabled, with review and evidence

- [ ] Record the reviewed commit SHA, approving reviewer, and successful quality, packaging and viewport runs for that exact SHA. Distinguish the emulator/browser fixture results from a live sign-off.
- [ ] The production project operator verifies both Firebase secret bindings and the gateway's independent cookie and network-source keys without reading or exporting values. Verify the selected origin and private invoker permission, plus restricted gateway ingress, trusted client-IP replacement, rate limits and no caching. Record that evidence separately from the code review.
- [ ] Confirm the backend release deploys the checked-in Firestore indexes and only the two Class TV functions unless a broader deployment was approved. Verify that both new collection-scope `class_tv_publications` indexes are ready in production before enabling the master switch; check the Ready status in the production console as described in the [Firestore index guide](https://firebase.google.com/docs/firestore/query-data/indexing). Successful emulator queries do not prove the production indexes are built. Confirm both master switches are off before deploying and that management and display are denied while off. Record the previous known-good app and gateway revisions, rollback owner, and the controls available to that owner.
- [ ] On the actual classroom browser, verify that the dedicated host and install do not replace the main Adminerva app or its worker. Confirm that unconfigured and out-of-scope classes remain denied, without issuing access to those classes.

After initial index deployment and review, the existing Firebase backend workflow has a main-only **Redeploy only the two Class TV functions** option. Select it when applying a reviewed flag change or restoring the disabled state; it does not provision the gateway, update indexes, change flags by itself, or select the pilot scope. Never use a branch or the default full deployment for a TV-only rollback.

## Gate 3: Enable the scoped pilot and verify

- [ ] Enable only the verified scope after Gates 1 and 2 are recorded. Verify the exact live URL and the active adviser, appointed officer and admin screens. Do not use a student's account as an operator. Use an approved account for each role.
- [ ] Use the existing approved timetable and a short, non-sensitive notice: officer drafts, adviser publishes the same reviewed revision, paired TV displays it, and the admin sees the published item without drafts or device credentials. Check that no roster, grades, attendance or private information appears. Record pass/fail, not the screen contents or identifiers of students.
- [ ] Revoke the available test device, verify it stops serving its classroom feed, and confirm the TV drops previously visible content on the next denied refresh or within its freshness limit. Disconnect, reconnect, and verify that a blank or offline display cannot reopen stale content.
- [ ] Demonstrate the emergency stop with the pilot owner: adviser/admin stops the section, verify old screens lose access and the rest of Adminerva continues to work. Re-enable only through the approved pilot process with a fresh PIN, or leave disabled if any gate fails.
- [ ] Report the live scope, verified URL, workflow tested and anything still unverified. If no step above enabled the pilot, say it is not live.

Record at each gate: **time, reviewer/operator, evidence link, result, remaining condition**. A gate without evidence remains open; a scheduled check is not a pass.
