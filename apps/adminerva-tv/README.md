# Adminerva TV classroom display

Deploy the contents of this directory at the root of a dedicated HTTPS display origin, never under the signed-in Adminerva Pages or service-worker scope. The display does not use the personal app's Firebase SDK, cookies, session storage, or navigation. Do not publish the display origin until the pilot and the transport have passed release review.

The same-origin backend receives JSON POST requests. Responses carrying a device credential or feed must be served with `Cache-Control: no-store`. Reject credentialed cross-origin requests; do not redirect an API request or expose submitted credentials in logs.

- `/api/class-tv/pair`: exact `schoolId`, `sectionId`, `yearId`, and `pin`. Returns the pairing service response, including a credential only on success.
- `/api/class-tv/feed`: exact scope, `deviceId`, and `token`. Returns the read-only feed; return 401/403 when authorization is denied. Other upstream failures should remain retryable and must not return stale classroom data.

The PIN is cleared after submission. This increment keeps the credential in memory, so closing or reloading the tab requires pairing again. Local disconnect clears the screen but does not revoke the device lease on the server; use the adviser's device controls for that. Before rollout, finish and test voluntary lease release or the documented re-pairing workflow, review dedicated-origin credential resumption and install/update isolation, and verify both allowed sections on actual classroom displays. The standalone transport, manifest, service worker, and production hosting are not configured by this directory.

## Reverse-proxy trust

The draft server HTTP handler accepts traffic only from a configured, authenticated reverse-proxy hop. The public display edge must remove incoming `x-adminerva-tv-proxy` and `x-adminerva-tv-source`, inject a server-held proxy token and a keyed, opaque network-source identifier derived from platform-verified connection metadata, and rate-limit public traffic before forwarding. Never derive that identifier from arbitrary browser headers or put either secret in the app shell, repo, browser response, or logs. Pairing charges both the section-wide quota and the verified source quota in the same transaction. The edge configuration, exact hostname, secret binding, and deploy wiring must be verified before exposing routes.
