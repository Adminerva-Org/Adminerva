# Agency local worker — preflight runbook

This is an owner-operated, one-shot Git preflight for a prepared Agency handoff. It is not an AI runner or a background scheduler. Product status and sequencing remain in the School OS master plan.

## Prerequisites

- The Agency branch and its two Firebase callable exports must be released before real pairing is available.
- Node.js 22, Git, and an inspected, trusted local checkout of the public Adminerva repository.
- A verified Platform Administrator session in Headquarters. No Firebase service-account file, provider key, API credit or GitHub token is required for this check.

## Procedure

1. Create a task and prepare a manual provider handoff. Select **Pair local preflight**.
2. In a terminal at the trusted repository root, run:
   node scripts/agency-worker.mjs
3. Copy the credential from the Headquarters dialog and paste into the hidden terminal prompt. Never paste into a command line, AI prompt, file, screenshot or chat. It is valid for five minutes and one claim.
4. Refresh the Headquarters task. Inspect the reported checkout state. A ready result means a clean observed checkout with a cached origin/main reference; it does not prove current remote main, correctness, permission to change files or successful AI execution.
5. Proceed with the separate manual provider handoff if appropriate, import the actual result, and use the normal executive decision workflow.

## Recovery and boundaries

- Pairing creates a scoped hashed grant. The worker can claim only this preflight and report a bounded, typed receipt. It cannot list tasks or retrieve briefs. Claim expires after at most 60 seconds; no heartbeat or long-running job is supported.
- Pause prevents new claims and pairing. An already claimed read-only preflight can report its result. Revoke the grant if the worker is lost, or refresh after expiry. An expired grant can be replaced. Neither action stops an external provider session.
- A repeated identical completion can acknowledge a lost response without duplicating the receipt. Do not retry provider work automatically.
- In preflight mode no fetch, pull, checkout, commit, push, install, AI invocation or production operation occurs. The worker does not send terminal output, file names, paths, source, secrets or identity information. It refuses configured Git filters and submodules; inspect the repository and local configuration yourself.
- The report is authenticated by the scoped capability, not independently attested. It can be falsified by a credential holder and does not authorize release.
- The public callable has bounded instances and duration but still uses existing Firebase infrastructure. No new paid model or worker service is provisioned. Actual hosting usage and authenticated production acceptance remain separate gates.

## Isolated checkout mode

After a ready preflight for the current handoff, select **Prepare isolated checkout** and run the same CLI with its new credential. The worker creates a separate temporary Git repository using only the pinned cached main commit from the inspected local repository. It has no configured remote, no shared Git refs/index/config, and no linked object store. It refuses symlinks and submodules in the base tree, does not fetch from the network, and prints the local checkout location only to your terminal. Inspect that directory before using it; remove it yourself when no longer needed. Failed preparation removes only the newly created directory where possible. The two-minute workspace lease does not authorize AI execution. A separate checkout is not an OS security sandbox and cached main is not verified current remote main. The result does not complete the assigned task.
