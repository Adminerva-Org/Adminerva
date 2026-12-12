# Adminerva desktop public-preview shell (development only)

This directory is a **public-preview Electron experiment**, not an installable release and not the authenticated Adminerva application. The canonical product status and priorities are maintained in `docs/adminerva-school-os-master-plan.md`.

## Local developer run

From the repository root, with Node.js 22 or newer:

```sh
npm install --prefix apps/desktop
npm run check --prefix apps/desktop
npm start --prefix apps/desktop
```

The dependency is pinned to a current supported Electron release; an immutable lockfile, build signing, verified installers and update distribution are required before any release. Do not add an installer link to `downloads.html` from this preview alone.

## What is implemented

- Opens only the current published public Adminerva pages from the canonical HTTPS origin. Hosted public UI changes load on a normal safe navigation/relaunch; the shell does not force-refresh during student work.
- Routes school sign-in and non-public pages to the **system browser**; the browser session does NOT return to the desktop preview. This is intentional until the approved native OAuth session handoff is implemented.
- Sandboxed renderer, context isolation, no Node integration, no accessible OS/file/IPC APIs, and no native permissions. New windows, custom URL schemes and unapproved sites are blocked.
- Exposes a harmless read-only preview descriptor, not credentials or a native API bridge. The `app-compatibility.mjs` browser model treats such descriptors as UI hints, never school authorization.
- Does not monitor devices, run a companion, capture screens, or have a signed installer.

## Native update status — preview only

The application menu now has **Check for updates…**. It reads a small version listing from the canonical Adminerva HTTPS origin, displays the installed version and optionally opens the official downloads page. It **never downloads or installs an unsigned update**, never refreshes a running examination, and never grants privileged native access. The version listing must be updated when a new versioned artifact is actually verified; rebuilding with the same version is not an app update.

For the eventual **official signed desktop application**, implement publisher-verified update metadata and package signatures (Windows NSIS, macOS signed/notarized app plus ZIP update target), secure staged download, and a safe update/restart confirmation after all Studio cloud saves finish and no teacher-controlled examination is active. A signed update must not silently overwrite student work.

## Native-client release gate

Implement authenticated system-browser OAuth/PKCE handoff and validated return through a short-lived server-verified exchange. Never reuse browser cookies, forward Firebase ID tokens through URL parameters, enable Electron Node integration for remote pages, or automatically allow screen capture. Validate exam epoch, school, saved project, idle/unload and close behavior before admitting authenticated examination work. Then add signed/notarized Windows/macOS packaging, explicit native versioning and safe updates.

Android/iOS should use reviewed Capacitor native projects with bundled reviewed web assets, secure native auth/deep links, and app-store-compliant updates. They must reuse canonical school APIs, not replicate school records or create parallel grading or exam services.

## Installable, unsigned development preview artifacts

The GitHub Actions workflow **Native public-preview installation artifacts** builds a Windows NSIS EXE and Intel/Apple Silicon macOS DMGs. Use **GitHub → Actions → Native public-preview installation artifacts → successful run → Artifacts**, download the corresponding ZIP and unpack the installer. GitHub sign-in may be required. Preview artifacts are retained for seven days and include SHA256SUMS.txt checksums. They are not official Adminerva releases.

These packages are **public-only**, have no native account sign-in, device monitoring, teacher-controlled examinations, or privileged file/screen access. Signed, tested official applications are still pending. Windows SmartScreen and macOS Gatekeeper may warn because these are unsigned. Test only on a disposable or authorized development device, respecting organization endpoint policies; do not install these in a production school laboratory or give them to students for exams.

The authenticated desktop implementation in PR #295 is intentionally excluded from this public preview. This installer exists to evaluate the install/uninstall experience, window/navigation, responsive UI and platform compatibility.

## Restricted native sign-in development only

The optional draft PR #295 desktop pairing is **unpackaged-only** (`!app.isPackaged`) and additionally requires the explicit `ADMINERVA_ENABLE_DESKTOP_SIGNIN_UI=true` developer flag. Public preview installers ship only `preload.cjs` and exclude the development `preload-auth-dev.cjs`, pairing client, and native credential bridge. The development client uses a separate UID-hashed persistent school partitions partition; the public preview's local cache does not grant access. Backend token issuance also remains disabled until a deliberate security review, abuse-edge controls and physical-device acceptance.

## Pending browser-to-device sign-in

`native-auth-protocol.cjs` generates an unpredictable flow ID, 256-bit PKCE verifier/challenge and eight-digit confirmation code. The system browser authorization page is `native-connect.html` and only receives the flow ID. A gated, TTL-backed callable approves the pairing only after a verified recent login and manually entered confirmation code. It releases a one-time Firebase custom token only to the original verifier. The current desktop preview includes **development-only** redeem and one-shot token consumption, gated behind `ADMINERVA_ENABLE_DESKTOP_SIGNIN_UI=true` in the app and a separate disabled-by-default backend flag. The Firebase completion page reuses the existing role resolution and server-verification paths. Pairing cannot begin again while a private school workspace is open; a one-shot token must be consumed before private-route confirmation. The remaining sign-out and cloud-save lifecycle needs real-device acceptance. There is still **no published native application**, production auth approval, or student-exam acceptance.


## Abuse control and reauthorization

The unreleased callable now requires a **minimum 32-byte server-only `ADMINERVA_NATIVE_HANDOFF_RATE_SECRET`** and reads the Firebase/Express raw request IP to count 10-minute server-side quota windows. It refuses sign-in when the secret or source IP is unavailable. It never trusts an IP supplied in JSON and stores only keyed HMAC identifiers; records expire by Firestore TTL. The browser requires explicit fresh Google/GitHub reauthentication even when a previous Adminerva session is still active. The pairing page cannot sign the existing browser account out: doing so could interrupt an examination in another browser tab. Use a separate browser profile to authorize a different account. Verify proxy trust and deploy edge protection before ever enabling the rollout flag; shared school laboratory IPs may require tuning with a documented policy. Do not put secrets in source control.

## Shared computer sign-out and cloud saves

In the development preview, Firebase Auth uses **session-only** persistence inside the desktop shell instead of persistent web-account login. This does not delete per-learner local Studio recovery drafts. A verified Firebase sign-out sends a revoke-only main-frame message to Electron, which clears private navigation and replaces the prior student's window with public Adminerva. Normal Studio sign-out and page unload first preserve an editor snapshot and block departure while cloud confirmation, in-flight writes, or unsaved memory-only drafts remain. This is still subject to real Windows/macOS crash, forced-quit and student switching acceptance; do not enable classroom sign-in from source alone.


## Per-user local recovery partitions (development only)

After a cryptographically verified pairing, the backend returns the existing Firebase UID to the native process. The development Electron app hashes this UID into a dedicated persistent browser partition before running the Firebase session bootstrap. Returning to the same UID selects the same local recovery namespace; different accounts have different localStorage/IndexedDB namespaces and the public guest window uses a separate partition. Student drafts are not copied, deleted or silently migrated across accounts. This behavior still needs physical-device logout/crash/recovery acceptance; unsigned public installers contain no sign-in capability.

## Signed school pilot candidate

The separate `pilot-builder.json` declares a distinct product/app ID and isolated OS user-data directory, signed Windows NSIS and hardened/notarized macOS DMG builds. Build-time package metadata selects the pilot; public packages exclude credential helpers. This is not remote OS signature attestation. No Companion or auto-updater is enabled. The backend is independently disabled by default and requires `ADMINERVA_NATIVE_PILOT_UIDS` (comma-separated exact Firebase UIDs of authorized test accounts), the existing secret and edge throttling. Empty or missing admission configuration denies all approvals and redemptions. Existing school authorization still applies.

After merge and security review, configure GitHub environments `desktop-pilot-windows` and `desktop-pilot-macos` with required reviewers and main-only deployment protection. Supply the signing and notarization secrets named in the manual workflow without committing credentials. The workflow verifies signatures before uploading evaluation artifacts; GitHub Actions artifacts in a public repository are not an access-control boundary. Only allowed test UIDs can complete device pairing. Do not link these artifacts from the student download page. No signed build or device acceptance is established by configuration alone.

## Safe update readiness and release preflight

The pilot now creates its isolated user-data directory before assigning it. Desktop bootstrap confirmation must match the exact UID returned by native redemption, and the update dialog blocks guidance to install a package while a school session, pairing, bootstrap or retained recovery window is present. No unsigned preview or pilot installs an update automatically. For the future official release, `node scripts/verify-native-release-assets.mjs INDEX_JSON SIGNATURE_BINARY TRUSTED_PUBLIC_KEY_PEM ASSET_DIR` verifies a detached Ed25519 signature over the canonical native release index and the exact installer SHA-256 hashes. Use an independently trusted public key; do not derive trust from the release index or downloaded key. This preflight does not verify Authenticode, macOS notarization, Android publisher signatures, or publish/update anything. A release signing key, platform signing material, signed package builds and tested update installer remain required.

## Windows signed in-app pilot update candidate

A Windows-only update controller is available in the restricted signed-pilot build, not in public previews or ordinary development builds. The manual main-only Windows signing job stages pinned electron-updater 6.8.11, generates its own builder configuration and embeds the independently supplied Ed25519 public key and Authenticode certificate SHA-256. The installer version is aligned to the pilot package version. The job requires existing Windows signing material plus DESKTOP_WINDOWS_CERT_SHA256, DESKTOP_WINDOWS_PUBLISHER_NAME and DESKTOP_PILOT_UPDATE_PUBLIC_KEY; never put the private metadata-signing key in the client or repository. No credentials are configured by this change.

The update controller obtains the exact bytes of native-windows-pilot-update.json and its 64-byte detached .sig from the canonical Pages origin. The descriptor must bind schema 1, restricted-pilot, appId io.adminerva.desktop.schoolpilot, windows/x64, exact version, canonical desktop-pilot-vVERSION GitHub Release installer URL/name, bytes, base64 SHA-512, issuedAtMs and expiresAtMs (maximum 30 days). It rejects older/equal versions for installation, untrusted/expired metadata, mismatched electron-updater latest.yml, web installers, changed bytes, and unexpected Authenticode certificate or ProductVersion. There is no publication of this descriptor or feed yet. Only after user approval, independent file and publisher verification, and a final idle-state check does it request the standard NSIS update-and-restart operation. Automatic installation on ordinary app quit is disabled, and a single-instance lock and in-progress sign-in guard prevent a second active school session. Real signed Windows update installation and rollback/recovery acceptance are still required. Certificate renewal needs a deliberate trust-anchor transition. macOS and mobile update installers are not implemented by this pass.

## macOS signed in-app pilot update candidate

Windows and macOS share the signed desktop pilot descriptor verification contract. The Apple candidate deliberately uses one universal ZIP for updates and one universal DMG for initial installation on Intel and Apple Silicon; the public previews retain their existing per-architecture builds. The manual macOS signing job embeds the independently supplied update public key and expected Apple Team ID and verifies the ZIP's extracted signed/notarized app, team, bundle identifier, version and CPU slices. Its ZIP-only latest-mac.yml must accompany a reviewed future release at tag desktop-pilot-vVERSION-mac. The canonical Pages metadata is native-macos-pilot-update.json and its raw 64-byte detached .sig, binding the universal ZIP, size, SHA-512 and validity window. Native Squirrel.Mac checks the installed application's signing requirement. Because it can stage an update natively, the UI asks for update-and-restart approval before downloading, and once staging begins blocks school sign-in for the lifetime of the process even if downloading or verification fails. Do not assume a staged update can be canceled safely. No actual signed macOS build, metadata publication or restart acceptance has occurred; existing recovery data must be tested across updates. The current trust model requires a deliberate Apple signing team or metadata-key transition.

### Select the signed desktop build

After reviewed mainline merge, use **Restricted signed desktop school pilot → Run workflow → platform**. Select `windows` (default), `macos`, or `both`. Each selected job still requires its own protected environment and publisher credentials; choosing Windows does not start the macOS job. A successful signed artifact is a controlled pilot candidate, not automatic public distribution or proof of live login. Do not use unsigned previews for school accounts.

### First-install packages without an updater

The signed desktop workflow defaults to `enable_in_app_updates: false`, producing the same school-pilot identity/version and UID recovery partitions with no updater dependency, update trust or feed. Windows still requires Authenticode publisher credentials and certificate digest; macOS still requires the Apple publisher/team and notarization credentials. The universal macOS DMG is mounted read-only and its actual contained app is checked for signing, notarization, team, bundle ID, version and CPU architectures. Select `enable_in_app_updates: true` only once independently trusted update metadata and release procedures are prepared. No unsigned school installer is produced by this workflow. Do not distribute before physical-device acceptance.

### Microsoft Store distribution boundary

A Store build must use Microsoft-confirmed package identity values only, not the earlier disputed publisher. Store signing and distribution are separate from the direct signed NSIS release. Never publish an unsigned Store upload candidate as a direct-download installer. Keep native sign-in gated, no automatic pilot updater in Store builds, and test account-specific recovery on the Store-installed package before release.

Windows Store MSIX candidate CI uses a synthetic identity and deletes its unsigned output. For actual Store upload only, configure protected `windows-store-submission` with `ADMINERVA_STORE_IDENTITY_APPROVED=true`, `ADMINERVA_STORE_PACKAGE_NAME`, `ADMINERVA_STORE_PUBLISHER`, and `ADMINERVA_STORE_PUBLISHER_DISPLAY_NAME` only after Microsoft corrects and confirms the product identity. The workflow creates a verified unsigned MSIX for manual Partner Center upload; Microsoft signs the distributed package. No direct NSIS signing settings are relaxed. The fixture and submission both reuse the existing school-pilot shell; physical Store-installed profile isolation and recovery must be tested.

### Native pilot activation gate

Deployment alone does not activate native sign-in. The server now refuses pairing unless `ADMINERVA_NATIVE_AUTH_HANDOFF_ENABLED=true`, `ADMINERVA_NATIVE_EDGE_CONTROLS_VERIFIED=true` (only after actual edge throttling and trusted source-IP verification), a server-only rate secret of at least 32 bytes, a non-empty exact UID allowlist, and an explicit platform flag are all configured. For desktop use `ADMINERVA_NATIVE_DESKTOP_PILOT_ENABLED=true`; for mobile use the existing Android/iOS flags. Unselected platforms remain closed, including desktop during mobile-only pilots. Do not enable these flags merely because a package builds. No school membership, monitoring permission or account-wide claim is granted by the gate. Disable the global flag to stop new pairings; existing Firebase sessions still require the ordinary account revocation/sign-out process. Do not place actual UIDs or secrets in repository docs.

### Windows direct installer candidate evidence

Microsoft Store submission is independent of the NSIS EXE pilot. Use the existing **Restricted signed desktop school pilot** workflow on main, platform Windows, initially with in-app updates disabled. Supply the protected Windows publisher configuration, not the Store manifest publisher ID as a signing certificate. The workflow verifies Authenticode and the pinned certificate digest and version for both the installer and unpacked app, then emits SHA256SUMS.txt and CANDIDATE-RECEIPT.json. The receipt binds the restricted installer name, hash, bytes, version, source SHA, Actions run/attempt, publisher certificate fingerprint and updater setting. It is unsigned build evidence, not an official release index or publication approval. Android direct APK builds emit the same receipt after APK signature and package identity checks. Play upload signing remains separate.

Download candidate artifacts from the exact successful protected workflow; compare the receipt and hashes, test installation/relaunch/sign-in/switch/sign-out/recovery on authorized devices and record acceptance in the canonical master plan. Do not relabel these restricted-pilot binaries as official releases, bypass signature checks, publish unsigned previews, or add official website links until an authorized release has separately passed publisher verification and the existing signed release-index preflight. Do not share signing keys or passwords in issues, chat, source, or release artifacts.

After extracting an authorized candidate, verify the downloaded evidence with the existing receipt script:

`node scripts/create-native-candidate-receipt.mjs verify ASSET_DIR windows VERSION EXPECTED_CERT_SHA256 EXPECTED_SOURCE_SHA EXPECTED_RUN_ID EXPECTED_RUN_ATTEMPT false`

Use the expected certificate fingerprint from protected publisher configuration and source/run details from the independently inspected successful Actions run, not values copied from the receipt. For a direct Android APK use `android`; use `true` only for a deliberately updater-enabled build. The command compares all evidence fields and rehashes the installer; it does not verify OS signatures. Independently repeat Authenticode/APK signature checks on delivered bytes. Matching evidence never approves public release.
