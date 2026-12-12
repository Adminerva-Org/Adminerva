# Cross-platform client technical architecture

> Product direction, progress, priorities and release status are exclusively in `docs/adminerva-school-os-master-plan.md`. This document is an engineering contract, not a competing roadmap.

## One product, more than one delivery mechanism

The existing hosted Adminerva frontend, tenant-verified Firebase APIs, identity/roles, school operations, assessment/grade paths, and Studio cloud-save semantics remain canonical. Do not fork the School OS into platform-specific business logic. Platform-specific code may implement **only** native window/chrome, OS-authenticated device access, system-browser sign-in handoffs, secure local storage, notifications, and reviewed native file/capture features.

| Client | Canonical web/API delivery | Platform-specific package |
| --- | --- | --- |
| Web/PWA | Hosted School OS and verified Firebase services | Browser installation when eligible |
| Windows/macOS | Approved HTTPS website in isolated, sandboxed Electron renderer; no duplicate school APIs | Signed publisher-controlled desktop shell and reviewed native privileges |
| Android/iOS | Reviewed shared web assets bundled into Capacitor; same authorized School OS services | Platform-signed mobile package through approved distribution |
 
*All release progress and operational status belongs exclusively in the School OS master plan.*

**Website updates are not universally native updates.** Hosted desktop public pages load current site changes on normal navigation or relaunch; never force refresh a Studio editor during a practical exam. Bundled mobile UI requires an app-store release to update bundled code, unless a narrowly reviewed category of remote content is allowed. Native bridge changes, new OS privileges and security-sensitive flows require signed native updates. All clients share the same live authorized backend changes only when their API contracts remain compatible.

## Client contract

`js/core/app-compatibility.mjs` defines the shared *UI-only* client descriptor: platform kind, release channel, bridge protocol, shell version and enumerated native feature names. The desktop preview exposes no capabilities and cannot masquerade as release. This descriptor is not a security credential. School authorization, enrollment, student identity, teacher assignment, session epoch, OS permissions and storage access are enforced separately by trusted platform and backend components.

## Native system-browser sign-in handoff (in development; disabled)

The new server-only `nativeClientHandoff` callable follows a four-step device-authorization exchange: an unauthenticated native client creates a five-minute pairing challenge with an eight-digit confirmation code (the browser link carries only a random flow ID); an explicitly reauthenticated, verified Firebase user approves in the system browser by entering that code; the original native client proves possession of the 256-bit PKCE verifier; and the backend atomically consumes the pairing before issuing a Firebase custom token for that exact existing UID. All Firestore pairing and throttling records are denied to clients and have TTL. The quota limiter stores HMAC pseudonyms, not raw account UIDs or IP addresses; it requires a deployment secret and a validated raw-request source IP, with an additional Cloud Armor/edge rate limit still required. Neither browser cookies, ID tokens nor private verifier are put in a URL.

**This is not operational:** callable issuance is off unless `ADMINERVA_NATIVE_AUTH_HANDOFF_ENABLED` is deliberately configured; the desktop UI is separately off unless `ADMINERVA_ENABLE_DESKTOP_SIGNIN_UI=true`. The client now has a narrowly scoped one-time token IPC and official-origin `desktop-session.html` Firebase completion page, but production activation still requires edge-level abuse limits and proxy-IP integrity validation in addition to the implemented server-side transactional quotas, real-browser provider verification, existing school/role acceptance, safe sign-out/reauthorization, signed native distribution, and physical-device acceptance. Do not enable or advertise sign-in from this implementation slice. This bridge is not school authority: existing school/role services must independently validate every protected request.


The native process refuses a second pairing while a private school workspace is open, preventing an account switch during unsynchronized Studio work. The browser approval page never signs out the shared Firebase browser session; switching providers or accounts requires a separate browser profile to protect active Studio work. Token IPC is consumable only once, confirmation requires a previously consumed token, and canceled/reloaded bootstrap pages lose their confirmation state. A server-verified school role is required before routing into private Adminerva. This remains a source-level safeguard, not proof of physical-device acceptance.

## Desktop security boundary

Packaged `apps/desktop/` previews intentionally start only in approved public pages on `https://adminerva-org.github.io/Adminerva/`. Authentication and non-public routes open in the system browser; no native credentials are included in the package. The separate, unpackaged development pairing path uses `!app.isPackaged`, an explicit local flag and a developer-only credential preload excluded from public installer metadata. All renderers are sandboxed and isolated, arbitrary window opening and unapproved top-level navigation are blocked, and permission requests are denied. There is no OS bridge beyond a read-only descriptor. The preview is **not ready for classroom/student accounts**. The developer bridge must pass real device, edge-abuse, approved school-role, save and sign-out acceptance before any signed private-use release.

## Mobile security boundary

Use native Android and iOS shells with reviewed bundled web assets and one authorized school backend. Do not ship Capacitor production apps pointing `server.url` at an arbitrary remote website. Native access must be capability-scoped, consented, and subject to OS authorization; do not promise unrestricted iOS app or browser inspection. Native sign-in uses approved system-browser or native provider flows and verified redirect/deep-link bindings. Protect device-only drafts, ownership and source evidence across app updates, OS eviction and account switches.

## Shared-computer session and save boundary

The Electron developer-mode shell selects session-only Firebase credential persistence while retaining per-UID project recovery storage. The backend releases a one-use custom token and the verified existing Firebase UID only after the device's pairing verifier is proven. The native process hashes that UID into a dedicated persistent Chromium partition **before** loading the authenticated bootstrap page. Each returning account gets the same recovery namespace, another account gets a different namespace, and the public guest window has its own partition. No school access is granted by the partition key.

Explicit sign-out or failed role-verification uses a revoke-only, official-origin/main-frame IPC action: it revokes private route state, creates a guest window in the public partition, **hides** the previous learner's window, and requests a normal close that can still honor Studio's pending-save `beforeunload` barrier. A canceled close must not leave the former learner's window visible. This remains a browser-integration safety model, not a demonstrated device-level guarantee.

The canonical Studio project controller captures the exact in-memory editor snapshot before leaving. It intercepts normal sign-out and browser/window unload while cloud pending writes, in-flight writes or in-memory-only drafts remain. Cloud save must confirm before signing out; no native menu can bypass the teacher-controlled exam close or declare a pending save complete. This guard requires browser/real-device testing for crash recovery and for all other sign-out paths; it is not an unconditional guarantee against operating-system termination.

## Exam, offline and release invariants

- Studio exams continue to use canonical class offering, enrollment, teacher-controlled epoch, cloud autosave, final-save grace, immutable close receipt, teacher review and frozen grade evidence. No native shell may bypass them.
- Do not auto-reload active editor sessions when a hosted web release appears; show an update-after-save state where appropriate.
- Device caches and local drafts are NOT cross-device synced until school cloud confirms storage. Preserve older drafts on application update/close.
- Monitoring must be session-bound, visible, permitted, tenant/role scoped, retained for an approved duration and independently authorized; browser/desktop/mobile coverage varies. Do not auto-penalize application switches or start stealth capture.
- Never publish native download/store links without signed/tested official artifacts, platform security review, verified publisher identity and appropriate install/update channel.
- Focused release validation must include login, school isolation, native permissions, 320px layout, Studio execution, lost connection/forced quit, exam close and cloud-save integrity.

## This foundation's scope

The desktop public preview, optional developer pairing, UID-isolated storage and mobile public bundle all share the canonical School OS. There is no production-approved native login, signed desktop auto-update, Companion, app-store/TestFlight release or physical-device exam validation. Android public-preview APKs and iOS Simulator builds remain distinct from signed mobile distribution. The master plan alone records the development/release status.

## Unified native Companion and signed distribution boundary
Companion is an internal examination module of the existing Windows, macOS, Android and iOS/iPadOS applications, with one install and update path per platform. No standalone installer, new native account or always-on service is required. The native login provenance claim is not device attestation or monitoring authority. The connection-only pilot uses the separate school and examination authorization gates in the existing Assessment service. All platform permission denials remain in force. The restricted, main-only signed build workflows now check only the presence of required environment-scoped signing configuration before dependency installation; signing values are not printed or passed to the preflight shell. TestFlight credentials are required only when an internal upload is explicitly selected. Publisher verification, checksums, protected environments and official-release-index publication boundaries remain unchanged. Signed workflows must be run on reviewed main and tested on physical devices before any official distribution.
