# Adminerva mobile public-preview staging (not released)

The canonical **Adminerva School OS** remains the hosted website and Firebase services. This directory packages a public-only local copy of existing web assets for future Capacitor Android/iOS shells. It is **not** an authenticated mobile client or production store package. All product direction and status belong in `docs/adminerva-school-os-master-plan.md`.

## Development setup

With Node.js 22 or newer:

```sh
npm install --prefix apps/mobile
npm run prepare --prefix apps/mobile
```

The generated `apps/mobile/www/` is deliberately untracked. It contains approved public preview pages and their shared CSS/JS/images; the native project sources (`android/`, `ios/`) are not created on this branch. Native developers can later run the Capacitor platform-generation commands on approved machines after verifying the final package ID, mobile auth and privacy requirements.

Capacitor is configured with no remote `server.url`: production distribution must not silently load arbitrary remote JavaScript into a privileged native context. Website changes are picked up by regenerating the web bundle for a **reviewed native release**, not automatically installed in already-shipped iOS/Android binaries.

## Limitations

- The preview entry links only to publicly available Adminerva tools. Google/GitHub/Firebase native auth, teacher-controlled exams, cloud-save handoff and native Companion features have not been validated for mobile; no private or graded work should be attempted.
- The existing web pages depend on hosted CDN resources and may require network access; this is not offline exam functionality.
- Before release: implement system-browser/native OAuth, verified deep links and school-scoped session continuity, reliable Studio cloud synchronization, mobile keyboard/safe areas, protected storage, native permission gates and 320px acceptance on physical devices.
- Package ID `io.adminerva.preview` is temporary and must be replaced with the verified publisher's production identifier before creating or signing store builds.
- Do not publish Apple App Store, Google Play or APK links until authorized builds, store review and tested distribution exist.

## Preview update status and production mobile updates

The Android public-only start page now offers **Check for updates**. It reads first-party version metadata and links testers to the official download center, but **cannot self-install an APK**. A CI debug APK can have a different signing certificate from the previous build; installing it over an older one may fail. Do not uninstall a student's device app with unsynced projects as a workaround.

For official Android updates, use stable application identity, Play App Signing, approved Play in-app updates, and keep local project recovery data intact. For iPhone/iPad use Apple-signed TestFlight/App Store updates. The in-app update action should show availability and hand off to the platform store, not download or execute arbitrary app packages. Defer any install prompt/restart while an assessment or cloud-save checkpoint is unfinished.

## Android debug APK for preview testing

The same GitHub Actions workflow creates an Android debug APK from canonical public-only website assets. Open its successful run, download the Android artifact ZIP and extract app-debug.apk (with its SHA256SUMS.txt). The APK is signed with a disposable development debug key, not the school's production publishing key. This is **not** a Play Store release and must not be used for logged-in student work or practical exams.

An iPhone/iPad installation file is not available: shipping a device-installable iOS app requires approved Apple signing and distribution via an authorized testing channel (e.g. TestFlight). The public web app remains available in Safari.

## iOS Simulator and public-device diagnostics

The public-only iOS Simulator CI job runs on GitHub macOS, regenerates a temporary Capacitor 8 Swift Package Manager project, and compiles an **unsigned Simulator-only** `App.app` ZIP. On a Mac with Xcode, extract the nested ZIP and install it in a simulator with `xcrun simctl install booted App.app` (after booting a compatible simulator). This artifact is **not an IPA** and cannot be installed on a physical iPhone/iPad. Apple Developer Program signing, a verified app identity, TestFlight and physical-device acceptance remain separate release gates. The build does not include private accounts or examination monitoring.

Android and iOS public previews also include **Check connection**, which tests only the first-party public version listing with a short timeout. This is not a Firebase login or Studio cloud-save check; it sends no account identifier, project code or monitoring data.

## Restricted mobile pairing foundation (unreleased)

`mobile-pairing.mjs` implements WebCrypto-compatible challenge and callable request handling against the same native handoff service as desktop. It is not staged or imported by the public preview. Android and iOS each have a disabled-by-default server rollout flag (`ADMINERVA_NATIVE_ANDROID_PILOT_ENABLED`, `ADMINERVA_NATIVE_IOS_PILOT_ENABLED`) in addition to the global flag, exact test UID allowlist and rate controls. Platform is checked at begin, approval and redemption; claimed client kind is not device attestation. No provider credential travels in a URL. A reviewed native browser/resume adapter, in-memory pairing lifetime, account-isolated storage and Firebase session/bootstrap, signed builds and physical-device sign-out/Studio recovery tests are prerequisites before either mobile flag can be enabled. Do not enable mobile sign-in from this protocol module alone.

## Mobile sign-in lifecycle and view (unreleased)

`mobile-signin-controller.mjs` manages in-memory pairing, foreground-return checks, manual retry, expiry and cancellation. `mobile-signin-view.mjs` provides the sign-in controls and status component. Neither is staged in the public preview. The host must supply a real system-browser opener, native lifecycle listener, and private-session adapter that isolates storage by verified UID, authenticates against Firebase, verifies canonical school access and reports that same UID. Partial admission must roll back without deleting recovery drafts; failed cleanup blocks further admission. This is an adapter contract tested with simulated hosts, not proof of a functioning device session. Do not enable mobile flags until physical-device lifecycle, storage, restart and account-switch acceptance are complete.

## Native mobile engineering host (diagnostic only)

The separate `pilot/` build stages a small local diagnostic app with ID `io.adminerva.mobilepilot` outside the repository. The existing public preview remains untouched. Native Java/Swift Capacitor bridge code opens a fixed public Adminerva page in the external browser, reports Android WebView multi-profile support or iOS 17+ data-store API availability, and deliberately rejects private authorization. The Capacitor App listener checks the foreground-return lifecycle. No account, verifier, school data or Firebase credential is collected in this diagnostic app. The new PR workflow compiles an Android debug APK and unsigned iOS Simulator target; successful compilation alone does not establish actual device behavior. Profile support does not establish storage isolation: a private UID-bound WebView must be created before loading school content, then verified on-device for cookies, IndexedDB, drafts, close/restart and account switching. Do not enable the backend mobile flags or link engineering artifacts on the student download page.

## Native synthetic storage isolation check

The engineering app's **Test storage isolation** action now creates two dedicated, named Android WebView profiles or iOS 17+ persistent WebKit data stores. It loads a synthetic local document at a reserved invalid origin (Android intercepts the request, iOS uses a simulated response), writes distinct random localStorage markers, destroys/recreates views, and verifies that each marker is retained in the original profile without crossing into the other. The test is bounded, rejects concurrent execution and fails closed on errors, unsupported APIs or timeout. Only a pass/fail/unsupported result is returned. No account identifiers, real records, credentials, remote content or deletion of recovery data is involved. A passed synthetic localStorage probe does **not** establish Firebase session, cookie, IndexedDB, real UID binding or process-restart isolation. Those require separate implementation and on-device validation. Private authorization remains disabled.

## Account-bound storage and canonical mobile admission (unreleased)

The diagnostic probes now exercise the shared native UID-derived profile factories using fixed synthetic accounts. Android binds a SHA-256-derived name before accessing the WebView; iOS derives a stable UUID and binds a dedicated persistent WKWebsiteDataStore before creating the view. Profile names are not authentication credentials. The future host must supply only a UID obtained by successful server redemption, keep the private view hidden, inject a trusted origin- and main-frame-scoped one-use grant bridge on the bootstrap page, provide account identity and revoke-only bridge on subsequent pages, confirm the same UID, and destroy the view on failure without deleting drafts. The hosted mobile-session bootstrap now enforces exact UID equality, clears stale auth, resolves canonical school membership and uses session-only Firebase persistence. The engineering host still rejects private authorization; no real UID or token enters its synthetic test. Runtime native bridge and device acceptance remain mandatory; a passing compilation or mocked admission test is not school sign-in readiness.

## Native one-use grant transport diagnostic

The engineering app adds **Test sign-in bridge**. It constructs a hidden, synthetic account WebView and a transient grant with a 15-second deadline, then exercises Android origin-scoped WebMessageListener or iOS WKScriptMessageHandlerWithReply. Exact bootstrap URL, origin, main frame and view checks are required. The local probe verifies confirmation before consumption is denied, the grant is consumed once, wrong-UID confirmation and confirmation replay are denied, and revocation prevents further access. The probe returns only passed/failed/unsupported. No server handoff, Firebase authentication or real account is involved. Android devices without the WebMessageListener and multiple-profile features fail closed. A production private workspace still needs a trusted native redemption owner, live bootstrap adapter, origin-bound navigation and revoke-only messaging on subsequent workspace pages, lifecycle destruction, account isolation and real device validation. The engineering app continues to reject private authorization. The mobile bootstrap now also mounts the existing shared loader to satisfy the repository's root-page contract.

## Shared document-start bridge and isolated workspace transition

Both engineering hosts now embed the same `mobile-bridge-runtime.js` at native build time. Android uses origin-scoped document-start JavaScript plus correlated request IDs; iOS uses main-frame WKUserScript and reply-capable messages. The native-owned UID and origin scope are supplied before the page initializes Firebase. The exact bootstrap gets one-use consumption/confirmation; subsequent trusted workspace pages get a revoke-only API. The synthetic test now exercises both pages, early/repeated confirmation denial, wrong-account denial and post-bootstrap revocation. The engineering channel does not qualify for school session admission and the test never contacts Firebase. The native grant owner, actual school-pilot app wiring, hosted-page navigation and lifecycle enforcement, real storage recovery and physical-device acceptance are still required before enabling mobile flags.

## Restricted Android school candidate (not released)

The Android school-pilot build uses a separate application ID `io.adminerva.mobile.schoolpilot` and local sign-in UI. The existing pairing controller begins the server challenge; only the native owner redeems it against the fixed HTTPS callable. The native owner passes the returned UID and transient grant directly to the isolated private WebView bootstrap, hides that view until school membership and native confirmation succeed, and returns only admission status to the guest. A failed or canceled attempt destroys the hidden view without deleting the UID recovery profile; failed cleanup locks further admission. Active workspaces cannot be canceled by the guest; sign out through Adminerva's save-aware workflow. The native back button cancels a pending admission or directs an active user to sign out. Process death and actual Studio recovery remain acceptance tests, not guaranteed by this source. The engineering build compiles the owner with the flag false and cannot invoke it. CI additionally compiles the distinct candidate without publishing it. iOS still uses the engineering diagnostics only.

After merge and review, the manually dispatched `native-android-school-pilot.yml` workflow on main requires a protected `android-school-pilot` environment and Android keystore, passwords, alias and independently verified publisher SHA-256. Configure secrets in GitHub, not in this repository or chat. The workflow aligns/signs the APK and verifies the signature and expected publisher before artifact upload; public-repository workflow artifacts are not access control. Keep server pilot gates and exact UID allowlist disabled until controlled device acceptance. No key, account, distribution service or production deployment is created by this change. Do not list this build in official downloads.

## Restricted iOS and iPadOS school candidate (not released)

The `school-ios` staging mode uses the same school sign-in UI and isolated school application ID as Android, with a platform-specific generated build marker. A Swift native session owner redeems the approved challenge directly against the fixed HTTPS callable using an ephemeral URLSession that rejects redirects. It creates a UID-bound WKWebsiteDataStore and keeps the WKWebView hidden until canonical Firebase admission and the first allowed workspace load complete. Cancellation, generation checking, navigation policy, revocation and WebKit process termination close the view without deleting its recovery store. The application-switcher privacy cover is applied when the app resigns active. iOS 17+ is required for separate persistent stores; unsupported devices are refused rather than placed in shared storage. Real-device lifecycle and Studio recovery are not yet verified.

The manual main-only `native-ios-school-pilot.yml` pipeline is for signed device archive verification, not distribution. Configure the protected `ios-school-pilot` environment with the Apple certificate, password, provisioning profile, team and independently verified certificate digest only after approval. It verifies the expected bundle ID, publisher and profile and does not upload a device-linked archive or profile to the public repository. IPA export and TestFlight or controlled registered-device delivery remain separate decisions. Engineering and public preview builds stay separate; backend mobile flags remain disabled.

## Android signed in-app pilot updates (unreleased)

Android 13+ restricted school-pilot builds may embed an independently trusted Ed25519 public key (ANDROID_PILOT_UPDATE_PUBLIC_KEY) and publisher certificate SHA-256 (ANDROID_PILOT_CERT_SHA256) via the manual signing workflow. Builds without both values have no enabled updater; public and engineering packages have no installer permission. The native update owner reads native-android-pilot-update.json and its raw 64-byte .sig from canonical Pages. Signed descriptor fields: schema 1, restricted-pilot channel, appId io.adminerva.mobile.schoolpilot, android/universal, version, versionCode, exact filename Adminerva-School-Pilot-VERSION-android.apk, URL under GitHub Release android-pilot-vVERSION, byte size, SHA-256, issuedAtMs and expiresAtMs (max 30 days). Version code is major*10000+minor*100+patch with minor/patch 0–99. The native owner verifies exact size and SHA-256, APK package/version and installed/candidate signing certificate before submitting to PackageInstaller with explicit system user confirmation. Android may require the user to allow installation from this application in Settings. No uninstall or clearing application data is performed.

Only the local signed school-pilot guest view exposes update controls. Native school admission refuses an in-progress update or persistent installer session; installer result is matched to the stored session ID. A non-exported receiver invokes system confirmation only while the host is foreground; otherwise it attempts to abandon the session. A pending session can be canceled explicitly; school sign-in stays blocked while the OS still reports it. CI compiles a synthetic trust-enabled candidate without signing or publishing. Ed25519 provider compatibility, installer confirmation/cancellation, process death, installed package upgrade and account-specific Studio recovery must be tested on physical devices before rollout. No update feed or trusted production material has been published or activated.
