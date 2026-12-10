# Adminerva TV classroom display

Deploy the contents of this directory at the root of a dedicated HTTPS display origin, never under the signed-in Adminerva Pages or service-worker scope. The display does not use the personal app's Firebase SDK, cookies, session storage, or navigation. Do not publish the display origin until the pilot and the transport have passed release review.

The same-origin backend receives JSON POST requests. Responses carrying a device credential or feed must be served with `Cache-Control: no-store`. Reject credentialed cross-origin requests; do not redirect an API request or expose submitted credentials in logs.

- `/api/class-tv/pair`: exact `schoolId`, `sectionId`, `yearId`, and `pin`. Returns the pairing service response, including a credential only on success.
- `/api/class-tv/release`: same request as feed. A valid device can release only its own lease. Return 401/403 if it was already unavailable.
- `/api/class-tv/feed`: exact scope, `deviceId`, and `token`. Returns the read-only feed; return 401/403 when authorization is denied. Other upstream failures should remain retryable and must not return stale classroom data.

The PIN is cleared after submission. This increment keeps the credential in memory, so closing or reloading the tab requires pairing again. Use Disconnect before closing this tab to release its device slot. If the connection is unavailable, it clears the screen and the adviser can release the slot. Before rollout, verify release and re-pairing on the actual gateway, review dedicated-origin credential resumption and install/update isolation, and verify both allowed sections on actual classroom displays. The manifest and service worker belong to this separate app. The production gateway and hosting are not configured by this directory.

## Reverse-proxy trust

The draft server HTTP handler accepts traffic only from a configured, authenticated reverse-proxy hop. The public display edge must remove incoming `x-adminerva-tv-proxy` and `x-adminerva-tv-source`, inject a server-held proxy token and a keyed, opaque network-source identifier derived from platform-verified connection metadata, and rate-limit public traffic before forwarding. Never derive that identifier from arbitrary browser headers or put either secret in the app shell, repo, browser response, or logs. Pairing charges both the section-wide quota and the verified source quota in the same transaction. The edge configuration, exact hostname, secret binding, and deploy wiring must be verified before exposing routes.

## Cloud bindings and rollback

`schoolClassTv` is the authenticated management callable; only it and the private `schoolClassTvDisplay` read the PIN pepper. Only the private display function reads the separate proxy token. Provision both independently as random canonical base64url values encoding 32 bytes in Secret Manager before merging, otherwise a production Firebase deployment (including a later full deployment) may fail. Use the platform's secret binding and do not commit the values or put them in Actions output. See [Firebase environment and secret configuration](https://firebase.google.com/docs/functions/config-env).

The display function has a private invoker and no CORS fallback. The deployment owner must verify a dedicated gateway identity, grant that identity only the required invocation permission on the display function, and verify that it supplies the configured proxy proof plus a trusted opaque source key. Do not grant public invoker or proxy the personal management callable. Prove that direct, foreign-origin and spoofed requests all fail before enabling the pilot; test the exact forwarded route including the path, content type and request body without logging it.

Runtime `ADMINERVA_CLASS_TV_ENABLED` defaults off and must be exactly `true` for either function to serve Class TV. Keep it off for the initial deploy. Confirm `ADMINERVA_CLASS_TV_PILOT_SCOPES` contains at most two independently verified canonical `school/section/year` entries for the chosen pilot, and set `ADMINERVA_CLASS_TV_DISPLAY_ORIGIN` to the exact dedicated HTTPS origin without a trailing slash. Neither value contains a PIN, token or person identifier.

Rollback order: (1) use the Class TV emergency shutdown to immediately revoke one active section's display access, or disable the gateway route for every section; then (2) set the master flag off and redeploy both Class TV handlers, keeping the deny rules and sanitized audit records; then (3) verify pairing/feed and management denial, neutral screen after expiry, and normal school operations. If source rollback is needed, revert the reviewed merge via the usual repo process after the feature is disabled. Do not restore old PINs or broaden scope.


## Installation and offline handling

The dedicated gateway must set `X-Adminerva-TV-Origin` to the canonical HTTPS origin on the `HEAD /` response. Without that opt-in neither pairing nor installation is enabled. The PWA refuses to replace an unrelated worker. The TV worker caches exactly one neutral offline document and never intercepts display API requests or caches the live app, PINs, credentials, or classroom records. Serve the versioned software with the app's own manifest and icons; validate that installing it leaves the main Adminerva app unchanged.

### Dedicated gateway candidate

The Dockerfile packages the display files and the zero-dependency gateway in a separate Cloud Run service. It boots disabled unless `ADMINERVA_TV_GATEWAY_ENABLED=true`; set the exact dedicated origin in `ADMINERVA_TV_GATEWAY_ORIGIN` and the private function's verified Cloud Run service origin (no path) in `ADMINERVA_TV_DISPLAY_UPSTREAM`. Provision `ADMINERVA_TV_SOURCE_HMAC_KEY` separately from the proxy token. The server uses the attached service identity to call the private display function; no downloaded service account key is needed. See [Cloud Run service-to-service authentication](https://docs.cloud.google.com/run/docs/authenticating/service-to-service).

Before enabling this candidate, restrict ingress to the approved load balancer, disable the gateway's default and alternate direct URLs, and verify that the balancer replaces rather than appends the `X-Adminerva-TV-Client-IP` header with its connection-derived client IP. Do not accept an X-Forwarded-For chain or allow another backend to forge this header. Apply edge rate limits and disable CDN caching for the display routes. Confirm protected origin, TLS, gateway identity, billing and rollout scope before deploying infrastructure. See [Cloud Run ingress controls](https://docs.cloud.google.com/run/docs/securing/ingress). The code does not provision a balancer, alter an IAM policy, enable billing, or create a public URL.
