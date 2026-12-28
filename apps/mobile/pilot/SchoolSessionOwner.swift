
import UniformTypeIdentifiers
import AVFoundation

// The restricted iOS/iPadOS candidate owns redemption and the private WKWebView.
// This owner is unreachable in engineering builds, and never clears recovery stores.
private final class SchoolNoRedirect: NSObject, URLSessionTaskDelegate {
    func urlSession(_ session: URLSession, task: URLSessionTask, willPerformHTTPRedirection response: HTTPURLResponse,
                    newRequest request: URLRequest, completionHandler: @escaping (URLRequest?) -> Void) {
        completionHandler(nil)
    }
}

@available(iOS 17.0, *)
private final class SchoolSessionOwner: NSObject, WKNavigationDelegate, WKUIDelegate, WKScriptMessageHandlerWithReply, UIDocumentPickerDelegate, UIImagePickerControllerDelegate, UINavigationControllerDelegate {
    private static let origin = URL(string: "https://adminerva-org.github.io")!
    private static let prefix = "/Adminerva/"
    private static let bootstrap = URL(string: "https://adminerva-org.github.io/Adminerva/mobile-session.html")!
    private static let endpoint = URL(string: "https://asia-southeast1-reporeview-e7ca4.cloudfunctions.net/nativeClientHandoff")!
    private weak var host: UIViewController?
    private let onEnded: (String) -> Void
    private var generation: UInt64 = 0
    private var documentEpoch: UInt64 = 0
    private var documentReady = false
    private var fileId: String?
    private var filePhase = ""
    private var fileName = ""
    private var fileFormat = ""
    private var fileReply: ((Any?, String?) -> Void)?
    private var fileExpiry: DispatchWorkItem?
    private var filePicker: UIDocumentPickerViewController?
    private var admissionCamera: UIImagePickerController?
    private var stagedDirectory: URL?
    private var fileCleanupReady = false
    private let fileQueue = DispatchQueue(label: "io.adminerva.school-document-read", qos: .userInitiated)
    private static let maxFileBytes = 3000000
    private static var stagingRoot: URL { FileManager.default.temporaryDirectory.appendingPathComponent("AdminervaNativeExport-v1", isDirectory: true) }
    private var pending: CAPPluginCall?
    private var task: URLSessionDataTask?
    private var session: URLSession?
    private var gate: MobileGrantBridge?
    private var privateView: WKWebView?
    private var overlay: UIView?
    private var spinner: UIActivityIndicatorView?
    private var cover: UIView?
    private var deadline: DispatchWorkItem?
    private var active = false
    private var protectSession = false
    private var sessionLocked = false
    private var backgroundSince: TimeInterval?
    private var resumeContext: LAContext?
    private var resumeVerified = false
    private var lockControls: UIStackView?
    private var lockMessage: UILabel?
    private var verifyButton: UIButton?
    private static let lockAfter: TimeInterval = 60
    private var observers: [NSObjectProtocol] = []
    var isBusy: Bool { pending != nil || privateView != nil }

    init(host: UIViewController, onEnded: @escaping (String) -> Void) {
        self.host = host; self.onEnded = onEnded
        super.init()
        // Only the dedicated temporary export directory belongs to this owner.
        // Recover abandoned staging files after a process termination.
        do {
            if FileManager.default.fileExists(atPath: Self.stagingRoot.path) {
                try FileManager.default.removeItem(at: Self.stagingRoot)
            }
            fileCleanupReady = true
        } catch { fileCleanupReady = false }
        let center = NotificationCenter.default
        observers.append(center.addObserver(forName: UIApplication.willResignActiveNotification, object: nil, queue: .main) { [weak self] _ in
            self?.concealForBackground()
        })
        observers.append(center.addObserver(forName: UIApplication.didEnterBackgroundNotification, object: nil, queue: .main) { [weak self] _ in
            guard let self else { return }
            if self.active && self.protectSession && self.backgroundSince == nil {
                self.backgroundSince = ProcessInfo.processInfo.systemUptime
            }
            self.resumeContext?.invalidate(); self.resumeContext = nil; self.resumeVerified = false
            if self.filePhase == "admission-camera" { self.finishFile("unavailable") }
        })
        observers.append(center.addObserver(forName: UIApplication.didBecomeActiveNotification, object: nil, queue: .main) { [weak self] _ in
            self?.restoreForeground()
        })
    }
    deinit {
        for observer in observers { NotificationCenter.default.removeObserver(observer) }
        task?.cancel()
        session?.invalidateAndCancel()
        deadline?.cancel()
        resumeContext?.invalidate()
    }
    static func biometricAvailable() -> Bool {
        var error: NSError?
        return LAContext().canEvaluatePolicy(.deviceOwnerAuthenticationWithBiometrics, error: &error)
    }
    private func concealForBackground() {
        if active && protectSession && backgroundSince == nil && !sessionLocked {
            backgroundSince = ProcessInfo.processInfo.systemUptime
        }
        guard let overlay, cover == nil else { return }
        let screen = UIView(frame: overlay.bounds)
        screen.autoresizingMask = [.flexibleWidth, .flexibleHeight]
        screen.backgroundColor = UIColor(red: 16/255, green: 38/255, blue: 61/255, alpha: 1)
        screen.accessibilityViewIsModal = true
        overlay.addSubview(screen); cover = screen
        privateView?.accessibilityElementsHidden = true
        if active, gate?.confirmed == true, gate?.closed == false {
            privateView?.evaluateJavaScript("window.dispatchEvent(new Event('adminerva-native-workspace-background'))", completionHandler: nil)
        }
    }
    private func restoreForeground() {
        guard cover != nil, UIApplication.shared.applicationState == .active else { return }
        if active && protectSession, let since = backgroundSince,
           ProcessInfo.processInfo.systemUptime - since >= Self.lockAfter { sessionLocked = true }
        backgroundSince = nil
        if sessionLocked {
            guard let web = privateView, resumeLockCurrent(generation, web) else { return }
            if resumeVerified {
                resumeVerified = false; sessionLocked = false
            } else {
                showResumeLock()
                return
            }
        }
        lockControls = nil; lockMessage = nil; verifyButton = nil
        cover?.removeFromSuperview(); cover = nil
        privateView?.accessibilityElementsHidden = false
        if active, let web = privateView, let address = web.url, let gate,
           gate.confirmed, !gate.closed, gate.allowsWorkspace(address) {
            web.evaluateJavaScript("window.dispatchEvent(new Event('adminerva-native-workspace-foreground'))", completionHandler: nil)
        }
    }
    private func resumeLockCurrent(_ attempt: UInt64, _ web: WKWebView) -> Bool {
        guard generation == attempt, web === privateView, active, sessionLocked,
              let gate, gate.confirmed, !gate.closed, let address = web.url,
              gate.allowsWorkspace(address) else { return false }
        return true
    }
    private func showResumeLock() {
        guard let screen = cover, let web = privateView, resumeLockCurrent(generation, web) else { return }
        if lockControls == nil {
            let label = UILabel()
            label.text = "Workspace locked. Verify your device to return to this open Adminerva session."
            label.textColor = .white; label.textAlignment = .center; label.numberOfLines = 0
            let verify = UIButton(type: .system)
            verify.setTitle("Verify device", for: .normal); verify.tintColor = .white
            verify.addTarget(self, action: #selector(verifyResumeLock), for: .touchUpInside)
            let close = UIButton(type: .system)
            close.setTitle("Return to sign-in", for: .normal); close.tintColor = .white
            close.addTarget(self, action: #selector(confirmCloseLockedSession), for: .touchUpInside)
            let stack = UIStackView(arrangedSubviews: [label, verify, close])
            stack.axis = .vertical; stack.spacing = 16; stack.alignment = .fill
            stack.translatesAutoresizingMaskIntoConstraints = false
            screen.addSubview(stack)
            NSLayoutConstraint.activate([
                stack.centerYAnchor.constraint(equalTo: screen.safeAreaLayoutGuide.centerYAnchor),
                stack.leadingAnchor.constraint(equalTo: screen.safeAreaLayoutGuide.leadingAnchor, constant: 24),
                stack.trailingAnchor.constraint(equalTo: screen.safeAreaLayoutGuide.trailingAnchor, constant: -24),
                verify.heightAnchor.constraint(greaterThanOrEqualToConstant: 48),
                close.heightAnchor.constraint(greaterThanOrEqualToConstant: 48)
            ])
            lockControls = stack; lockMessage = label; verifyButton = verify
        }
        verifyButton?.isEnabled = resumeContext == nil
    }
    @objc private func verifyResumeLock() {
        guard UIApplication.shared.applicationState == .active, let web = privateView,
              resumeLockCurrent(generation, web), resumeContext == nil else { return }
        let context = LAContext()
        var error: NSError?
        guard context.canEvaluatePolicy(.deviceOwnerAuthenticationWithBiometrics, error: &error) else {
            lockMessage?.text = "Device biometrics unavailable. Retry or return to sign-in."; return
        }
        let attempt = generation
        context.localizedFallbackTitle = ""
        resumeContext = context; resumeVerified = false; verifyButton?.isEnabled = false
        let finish: (Bool) -> Void = { [weak self, weak web] success in
            guard let self, let web, self.resumeContext === context else { return }
            self.resumeContext = nil; context.invalidate()
            guard self.resumeLockCurrent(attempt, web) else { return }
            self.verifyButton?.isEnabled = true
            self.resumeVerified = success
            if success { self.restoreForeground() }
            else { self.lockMessage?.text = "Verification was not completed. Retry or return to sign-in." }
        }
        DispatchQueue.main.asyncAfter(deadline: .now() + 30) { finish(false) }
        context.evaluatePolicy(.deviceOwnerAuthenticationWithBiometrics,
                               localizedReason: "Unlock this open Adminerva workspace. School authorization remains separate.") { success, _ in
            DispatchQueue.main.async { finish(success) }
        }
    }
    @objc private func confirmCloseLockedSession() {
        guard let host, host.presentedViewController == nil, let web = privateView,
              resumeLockCurrent(generation, web), resumeContext == nil else { return }
        let attempt = generation
        let alert = UIAlertController(title: "Close open workspace?", message: "Unsaved work may be lost. You will need to sign in again.", preferredStyle: .alert)
        alert.addAction(UIAlertAction(title: "Keep locked", style: .cancel))
        alert.addAction(UIAlertAction(title: "Close workspace", style: .destructive) { [weak self, weak web] _ in
            guard let self, let web, self.resumeLockCurrent(attempt, web) else { return }
            self.close(reason: "recovery-required")
        })
        host.present(alert, animated: true)
    }
    private func resolve(_ call: CAPPluginCall, _ state: String, admitted: Bool = false) {
        if admitted { call.resolve(["state": state, "admitted": true]) }
        else { call.resolve(["state": state]) }
    }
    func redeem(_ call: CAPPluginCall) {
        guard SchoolPilotBuild.enabled, !isBusy, host?.viewIfLoaded?.window != nil else {
            resolve(call, "unavailable"); return
        }
        guard let flow = call.getString("flowId"), let verifier = call.getString("verifier"),
              flow.range(of: "^[A-Za-z0-9_-]{43}$", options: .regularExpression) != nil,
              verifier.range(of: "^[A-Za-z0-9_-]{43}$", options: .regularExpression) != nil else {
            call.reject("Invalid authorization reference"); return
        }
        let data = ["data": ["action": "redeem", "flowId": flow, "verifier": verifier]]
        guard let body = try? JSONSerialization.data(withJSONObject: data) else { call.reject("Invalid request"); return }
        protectSession = call.getBool("protectSession") == true
        if protectSession && !Self.biometricAvailable() { resolve(call, "unavailable"); return }
        generation &+= 1
        let attempt = generation
        pending = call
        let configuration = URLSessionConfiguration.ephemeral
        configuration.httpShouldSetCookies = false
        configuration.urlCache = nil
        configuration.timeoutIntervalForRequest = 12
        configuration.timeoutIntervalForResource = 20
        let transport = URLSession(configuration: configuration, delegate: SchoolNoRedirect(), delegateQueue: nil)
        session = transport
        var request = URLRequest(url: Self.endpoint, cachePolicy: .reloadIgnoringLocalCacheData, timeoutInterval: 12)
        request.httpMethod = "POST"
        request.setValue("application/json", forHTTPHeaderField: "Content-Type")
        request.setValue("no-store", forHTTPHeaderField: "Cache-Control")
        request.httpBody = body
        task = transport.dataTask(with: request) { [weak self] bytes, response, error in
            DispatchQueue.main.async {
                guard let self, self.generation == attempt, let current = self.pending, current === call else { return }
                self.task = nil; self.session?.finishTasksAndInvalidate(); self.session = nil
                guard error == nil, let http = response as? HTTPURLResponse, http.statusCode == 200,
                      http.url == Self.endpoint, let bytes, bytes.count <= 32768,
                      let payload = (try? JSONSerialization.jsonObject(with: bytes)) as? [String: Any],
                      payload["error"] == nil, let result = payload["result"] as? [String: Any],
                      let state = result["state"] as? String else {
                    self.pending = nil; call.reject("Authorization connection unavailable"); return
                }
                if ["waiting", "expired", "unavailable"].contains(state) {
                    self.pending = nil; self.resolve(call, state); return
                }
                guard state == "authorized", let uid = result["uid"] as? String, !uid.isEmpty, uid.utf16.count <= 128,
                      let token = result["customToken"] as? String, token.count >= 32, token.count <= 16384 else {
                    self.close(); return
                }
                do { try self.open(attempt: attempt, uid: uid, token: token) }
                catch { self.close() }
            }
        }
        task?.resume()
    }
    private func open(attempt: UInt64, uid: String, token: String) throws {
        guard let host, let container = host.viewIfLoaded, container.window != nil else {
            throw NSError(domain: "AdminervaSchoolSession", code: 1)
        }
        let config = WKWebViewConfiguration()
        config.websiteDataStore = WKWebsiteDataStore(forIdentifier: try MobileAccountProfile.identifier(uid))
        config.preferences.javaScriptCanOpenWindowsAutomatically = false
        let bridge = MobileGrantBridge(origin: Self.origin, bootstrap: Self.bootstrap, uid: uid, grant: token, ttl: 60) { [weak self] in
            guard let self, self.generation == attempt else { return }
            self.close()
        }
        bridge.badgeSink = { [weak self] count in
            guard let self, self.generation == attempt, self.active else { return false }
            return MobileUnreadBadge.shared.set(count)
        }
        config.userContentController.addScriptMessageHandler(bridge, contentWorld: .page, name: "AdminervaGrantTransport")
        let script = try MobileBridgeScript.make(["kind": "ios", "channel": "restricted-pilot", "version": SchoolPilotBuild.version,
            "badge": "true", "iosFiles": "true", "admissionPicker": "true",
            "admissionCamera": UIImagePickerController.isSourceTypeAvailable(.camera) ? "true" : "false", "zipPicker": "true", "zipSave": "true", "documentSave": "true", "uid": uid, "origin": Self.origin.absoluteString, "prefix": Self.prefix, "bootstrap": Self.bootstrap.absoluteString])
        config.userContentController.addUserScript(WKUserScript(source: script, injectionTime: .atDocumentStart, forMainFrameOnly: true))
        let web = WKWebView(frame: .zero, configuration: config)
        web.isInspectable = false
        web.navigationDelegate = self; web.uiDelegate = self
        web.isHidden = true
        web.translatesAutoresizingMaskIntoConstraints = false
        bridge.view = web
        gate = bridge; privateView = web
        config.userContentController.addScriptMessageHandler(self, contentWorld: .page, name: "AdminervaStudioFileTransport")
        let panel = UIView(frame: .zero)
        panel.translatesAutoresizingMaskIntoConstraints = false
        panel.backgroundColor = UIColor(red: 16/255, green: 38/255, blue: 61/255, alpha: 1)
        container.addSubview(panel)
        NSLayoutConstraint.activate([
            panel.leadingAnchor.constraint(equalTo: container.leadingAnchor), panel.trailingAnchor.constraint(equalTo: container.trailingAnchor),
            panel.topAnchor.constraint(equalTo: container.topAnchor), panel.bottomAnchor.constraint(equalTo: container.bottomAnchor)
        ])
        panel.addSubview(web)
        NSLayoutConstraint.activate([
            web.leadingAnchor.constraint(equalTo: panel.safeAreaLayoutGuide.leadingAnchor), web.trailingAnchor.constraint(equalTo: panel.safeAreaLayoutGuide.trailingAnchor),
            web.topAnchor.constraint(equalTo: panel.safeAreaLayoutGuide.topAnchor), web.bottomAnchor.constraint(equalTo: panel.safeAreaLayoutGuide.bottomAnchor)
        ])
        let loading = UIActivityIndicatorView(style: .large)
        loading.color = .white; loading.translatesAutoresizingMaskIntoConstraints = false
        panel.addSubview(loading)
        NSLayoutConstraint.activate([loading.centerXAnchor.constraint(equalTo: panel.centerXAnchor), loading.centerYAnchor.constraint(equalTo: panel.centerYAnchor)])
        loading.startAnimating(); spinner = loading; overlay = panel
        let cancel = UIButton(type: .system)
        cancel.setTitle("Cancel sign-in", for: .normal); cancel.tintColor = .white
        cancel.translatesAutoresizingMaskIntoConstraints = false
        cancel.addTarget(self, action: #selector(cancelHiddenView), for: .touchUpInside)
        cancel.tag = 7814
        panel.addSubview(cancel)
        NSLayoutConstraint.activate([cancel.centerXAnchor.constraint(equalTo: panel.centerXAnchor), cancel.topAnchor.constraint(equalTo: loading.bottomAnchor, constant: 20), cancel.heightAnchor.constraint(greaterThanOrEqualToConstant: 44)])
        let expiry = DispatchWorkItem { [weak self] in
            guard let self, self.generation == attempt, !self.active else { return }
            self.close()
        }
        deadline = expiry; DispatchQueue.main.asyncAfter(deadline: .now() + 60, execute: expiry)
        if UIApplication.shared.applicationState != .active { concealForBackground() }
        web.load(URLRequest(url: Self.bootstrap))
    }
    @objc private func cancelHiddenView() { if !active { close() } }
    // Only deliberate public repository links leave the isolated account view.
    private func publicRepositoryLink(_ address: URL) -> Bool {
        let raw = address.absoluteString
        return raw.range(of: "^https://(?:www[.])?github[.]com/Adminerva-Org/Adminerva(?:/[A-Za-z0-9_.-]+)*/?$", options: .regularExpression) != nil
            && raw.range(of: "/[.]{1,2}(?:/|$)", options: .regularExpression) == nil
    }
    private func notifyUnavailable(_ message: String) {
        guard UIApplication.shared.applicationState == .active, let host, host.presentedViewController == nil else { return }
        let alert = UIAlertController(title: "Adminerva", message: message, preferredStyle: .alert)
        alert.addAction(UIAlertAction(title: "OK", style: .default))
        host.present(alert, animated: true)
    }
    private func isLogin(_ url: URL) -> Bool {
        guard let parts = URLComponents(url: url, resolvingAgainstBaseURL: false) else { return false }
        return parts.scheme == "https" && parts.host == Self.origin.host && (parts.port == nil || parts.port == 443)
            && parts.user == nil && parts.password == nil && parts.path == Self.prefix + "login.html"
    }
    func webView(_ webView: WKWebView, decidePolicyFor navigationAction: WKNavigationAction, decisionHandler: @escaping (WKNavigationActionPolicy) -> Void) {
        guard webView === privateView, let address = navigationAction.request.url else {
            decisionHandler(.cancel); return
        }
        if let frame = navigationAction.targetFrame, !frame.isMainFrame { decisionHandler(.allow); return }
        if isLogin(address), navigationAction.targetFrame?.isMainFrame == true { decisionHandler(.cancel); close(); return }
        if navigationAction.targetFrame?.isMainFrame == true, gate?.allowsNavigation(address) == true {
            decisionHandler(.allow); return
        }
        decisionHandler(.cancel)
        // New-window links never create an unisolated WKWebView. Do not export
        // redirects, script-initiated requests or subframe-originated links.
        guard active, gate?.confirmed == true, gate?.closed == false,
              UIApplication.shared.applicationState == .active,
              navigationAction.sourceFrame.isMainFrame, navigationAction.navigationType == .linkActivated,
              navigationAction.request.httpMethod == "GET" else { return }
        if publicRepositoryLink(address) {
            UIApplication.shared.open(address, options: [:]) { [weak self] opened in
                if !opened { self?.notifyUnavailable("Could not open the browser. Try again.") }
            }
        } else {
            notifyUnavailable("This link cannot open in the school app. Use Adminerva in your browser for unsupported links.")
        }
    }
    func webView(_ webView: WKWebView, decidePolicyFor navigationResponse: WKNavigationResponse, decisionHandler: @escaping (WKNavigationResponsePolicy) -> Void) {
        guard webView === privateView else { decisionHandler(.cancel); return }
        if !navigationResponse.isForMainFrame { decisionHandler(.allow); return }
        guard let address = navigationResponse.response.url, gate?.allowsNavigation(address) == true,
              (navigationResponse.response as? HTTPURLResponse).map({ $0.statusCode < 400 }) ?? false,
              navigationResponse.canShowMIMEType else {
            decisionHandler(.cancel)
            if !active { close() }
            else if !navigationResponse.canShowMIMEType {
                notifyUnavailable("Native downloads are not available yet. Use the verified web workspace to export files.")
            }
            return
        }
        decisionHandler(.allow)
    }
    func webView(_ webView: WKWebView, didStartProvisionalNavigation navigation: WKNavigation!) {
        guard webView === privateView else { return }
        documentEpoch &+= 1; documentReady = false
        finishFile("unavailable")
    }
    func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) {
        guard webView === privateView, let address = webView.url, let gate else { return }
        if address == Self.bootstrap && !active { return }
        guard gate.confirmed, !gate.closed, gate.allowsWorkspace(address) else { close(); return }
        documentReady = true
        if !active {
            active = true; deadline?.cancel(); deadline = nil
            spinner?.removeFromSuperview(); spinner = nil
            overlay?.viewWithTag(7814)?.removeFromSuperview()
            webView.isHidden = false
            if protectSession && UIApplication.shared.applicationState != .active {
                backgroundSince = ProcessInfo.processInfo.systemUptime
            }
            webView.evaluateJavaScript("window.dispatchEvent(new Event('adminerva-native-workspace-visible'))", completionHandler: nil)
            if let call = pending { pending = nil; resolve(call, "authorized", admitted: true) }
        }
        if sessionLocked && UIApplication.shared.applicationState == .active { restoreForeground() }
    }
    func webView(_ webView: WKWebView, didFail navigation: WKNavigation!, withError error: Error) {
        if webView === privateView && !active { close() }
    }
    func webView(_ webView: WKWebView, didFailProvisionalNavigation navigation: WKNavigation!, withError error: Error) {
        if webView === privateView && !active && (error as NSError).code != NSURLErrorCancelled { close() }
    }
    func webViewWebContentProcessDidTerminate(_ webView: WKWebView) {
        if webView === privateView { close(reason: "recovery-required") }
    }
    func webView(_ webView: WKWebView, requestMediaCapturePermissionFor origin: WKSecurityOrigin, initiatedByFrame frame: WKFrameInfo, type: WKMediaCaptureType, decisionHandler: @escaping (WKPermissionDecision) -> Void) {
        decisionHandler(.deny)
    }
    // Same bounded message protocol as Android. WKWebView uses reply promises,
    // not the Android callback proxy, and never returns a path or a scoped URL.
    private func fileRoute(_ web: WKWebView) -> String? {
        guard SchoolPilotBuild.enabled, active, documentReady, web === privateView,
              let gate, gate.confirmed, !gate.closed, let address = web.url, gate.allowsWorkspace(address),
              let parts = URLComponents(url: address, resolvingAgainstBaseURL: false) else { return nil }
        let routes = ["student-playground.html", "teacher-advisory.html", "class-record.html",
                      "school-student-records.html", "school-enrollment.html"]
        return routes.first { parts.percentEncodedPath == Self.prefix + $0 }
    }
    private func fileContext(_ attempt: UInt64, _ epoch: UInt64, _ id: String) -> Bool {
        guard generation == attempt, documentEpoch == epoch, fileId == id,
              let web = privateView, fileRoute(web) != nil else { return false }
        return true
    }
    private func fileType(_ name: String, route: String) -> String? {
        guard name.range(of: "^[A-Za-z0-9_-][A-Za-z0-9_.-]{0,119}[.](zip|csv|xlsx|pdf|jpg|png)$", options: .regularExpression) != nil,
              let format = name.split(separator: ".").last.map(String.init) else { return nil }
        if route == "student-playground.html" { return format == "zip" && name.utf8.count <= 84 ? format : nil }
        if ["csv", "xlsx"].contains(format) { return format }
        if ["school-student-records.html", "school-enrollment.html"].contains(route),
           ["pdf", "jpg", "png"].contains(format) { return format }
        return nil
    }
    private func beginFile(_ id: String, phase: String, reply: ((Any?, String?) -> Void)? = nil) {
        fileId = id; filePhase = phase; fileReply = reply
        let attempt = generation, epoch = documentEpoch
        let expiry = DispatchWorkItem { [weak self] in
            guard let self, self.fileContext(attempt, epoch, id) else { return }
            self.finishFile("unavailable")
        }
        fileExpiry = expiry; DispatchQueue.main.asyncAfter(deadline: .now() + 120, execute: expiry)
    }
    private func finishFile(_ state: String, data: String? = nil) {
        fileExpiry?.cancel(); fileExpiry = nil
        let reply = fileReply, id = fileId
        fileReply = nil; fileId = nil; filePhase = ""; fileName = ""; fileFormat = ""
        if let picker = filePicker {
            filePicker = nil; picker.delegate = nil
            if picker.presentingViewController != nil { picker.dismiss(animated: false) }
        }
        if let camera = admissionCamera {
            admissionCamera = nil; camera.delegate = nil
            if camera.presentingViewController != nil { camera.dismiss(animated: false) }
        }
        if let directory = stagedDirectory {
            stagedDirectory = nil
            do { try FileManager.default.removeItem(at: directory) }
            catch { fileCleanupReady = false }
        }
        if let reply, let id {
            var result = ["id": id, "state": state]
            if let data { result["base64"] = data }
            reply(result, nil)
        }
    }
    private func presentFilePicker(_ picker: UIDocumentPickerViewController) -> Bool {
        guard UIApplication.shared.applicationState == .active, let host,
              host.viewIfLoaded?.window != nil, host.presentedViewController == nil else { return false }
        picker.delegate = self; picker.allowsMultipleSelection = false
        filePicker = picker; host.present(picker, animated: true)
        return true
    }
    private func presentAdmissionCamera(_ attempt: UInt64, _ epoch: UInt64, _ id: String) {
        guard fileContext(attempt, epoch, id), filePhase == "admission-camera", !sessionLocked,
              UIApplication.shared.applicationState == .active, let host,
              host.viewIfLoaded?.window != nil, host.presentedViewController == nil,
              UIImagePickerController.isSourceTypeAvailable(.camera) else { finishFile("unavailable"); return }
        let picker = UIImagePickerController()
        picker.sourceType = .camera; picker.mediaTypes = [UTType.image.identifier]
        picker.cameraCaptureMode = .photo; picker.allowsEditing = false
        picker.modalPresentationStyle = .fullScreen; picker.delegate = self
        admissionCamera = picker; host.present(picker, animated: true)
    }
    private func beginAdmissionCamera(_ id: String, reply: @escaping (Any?, String?) -> Void) {
        beginFile(id, phase: "admission-camera", reply: reply)
        let attempt = generation, epoch = documentEpoch
        switch AVCaptureDevice.authorizationStatus(for: .video) {
        case .authorized: presentAdmissionCamera(attempt, epoch, id)
        case .notDetermined:
            AVCaptureDevice.requestAccess(for: .video) { [weak self] allowed in
                DispatchQueue.main.async {
                    guard let self, self.fileContext(attempt, epoch, id), self.filePhase == "admission-camera" else { return }
                    if allowed { self.presentAdmissionCamera(attempt, epoch, id) }
                    else { self.finishFile("denied") }
                }
            }
        default: finishFile("denied")
        }
    }
    func imagePickerControllerDidCancel(_ picker: UIImagePickerController) {
        guard picker === admissionCamera else { return }
        finishFile("canceled")
    }
    func imagePickerController(_ picker: UIImagePickerController, didFinishPickingMediaWithInfo info: [UIImagePickerController.InfoKey: Any]) {
        guard picker === admissionCamera, let id = fileId, filePhase == "admission-camera",
              fileContext(generation, documentEpoch, id), !sessionLocked else { return }
        guard let image = info[.originalImage] as? UIImage,
              image.size.width.isFinite, image.size.height.isFinite,
              image.size.width > 0, image.size.height > 0 else { finishFile("invalid"); return }
        // Re-encode a bounded, orientation-normalized image. No photo library
        // access, location metadata, persistent path, or automatic upload.
        let factor = min(1, 1800 / max(image.size.width, image.size.height))
        let size = CGSize(width: max(1, floor(image.size.width * factor)), height: max(1, floor(image.size.height * factor)))
        let format = UIGraphicsImageRendererFormat(); format.scale = 1; format.opaque = true
        let normalized = UIGraphicsImageRenderer(size: size, format: format).image { _ in
            image.draw(in: CGRect(origin: .zero, size: size))
        }
        for quality in [CGFloat(0.85), CGFloat(0.65), CGFloat(0.45)] {
            if let data = normalized.jpegData(compressionQuality: quality),
               !data.isEmpty, data.count <= 2 * 1024 * 1024, Self.validFile(data, format: "jpg") {
                finishFile("selected", data: data.base64EncodedString()); return
            }
        }
        finishFile("invalid")
    }
    func userContentController(_ userContentController: WKUserContentController, didReceive message: WKScriptMessage,
                               replyHandler: @escaping (Any?, String?) -> Void) {
        let frame = message.frameInfo
        guard let web = privateView, message.webView === web, message.name == "AdminervaStudioFileTransport",
              frame.isMainFrame, frame.securityOrigin.protocol == "https", frame.securityOrigin.host == Self.origin.host,
              [0, 443].contains(frame.securityOrigin.port), frame.request.url == web.url,
              let route = fileRoute(web), let raw = message.body as? String, raw.utf8.count <= 4000200 else {
            replyHandler([String: String](), nil); return
        }
        let parts = raw.split(separator: ":", maxSplits: 2, omittingEmptySubsequences: false).map(String.init)
        guard parts.count >= 2, parts[1].range(of: "^[0-9]{1,12}$", options: .regularExpression) != nil else {
            replyHandler([String: String](), nil); return
        }
        let action = parts[0], id = parts[1]
        func reply(_ state: String) { replyHandler(["id": id, "state": state], nil) }
        if sessionLocked && action != "cancel" { reply("unavailable"); return }
        if action == "cancel" {
            if id == fileId, filePhase == "ready" { finishFile("canceled") }
            reply("canceled"); return
        }
        if action == "pick" {
            guard parts.count == 2, route == "student-playground.html", fileId == nil else { reply("unavailable"); return }
            beginFile(id, phase: "pick", reply: replyHandler)
            let picker = UIDocumentPickerViewController(forOpeningContentTypes: [.zip], asCopy: false)
            if !presentFilePicker(picker) { finishFile("unavailable") }
            return
        }
        if action == "pick-admission" {
            guard parts.count == 2, route == "school-enrollment.html", fileId == nil else { reply("unavailable"); return }
            beginFile(id, phase: "admission-pick", reply: replyHandler)
            let picker = UIDocumentPickerViewController(forOpeningContentTypes: [.pdf, .jpeg, .png], asCopy: false)
            if !presentFilePicker(picker) { finishFile("unavailable") }
            return
        }
        if action == "capture-admission" {
            guard parts.count == 2, route == "school-enrollment.html", fileId == nil,
                  UIApplication.shared.applicationState == .active,
                  UIImagePickerController.isSourceTypeAvailable(.camera) else { reply("unavailable"); return }
            beginAdmissionCamera(id, reply: replyHandler); return
        }
        if action == "save" {
            guard parts.count == 3, fileId == nil, fileCleanupReady,
                  UIApplication.shared.applicationState == .active,
                  let format = fileType(parts[2], route: route) else { reply("unavailable"); return }
            // No destination exists yet on iOS. A ready receipt allows the web
            // caller to revalidate before passing bytes to the protected staging area.
            beginFile(id, phase: "ready"); fileName = parts[2]; fileFormat = format
            reply("ready"); return
        }
        guard action == "write", parts.count == 3, id == fileId, filePhase == "ready",
              fileType(fileName, route: route) == fileFormat else { reply("unavailable"); return }
        filePhase = "export"; fileReply = replyHandler
        let encoded = parts[2]
        guard UIApplication.shared.applicationState == .active, fileCleanupReady,
              !encoded.isEmpty, encoded.utf8.count <= 4000000, encoded.utf8.count % 4 == 0,
              let bytes = Data(base64Encoded: encoded), bytes.count <= Self.maxFileBytes,
              bytes.base64EncodedString() == encoded, Self.validFile(bytes, format: fileFormat) else { finishFile("invalid"); return }
        // UIKit exports an app-owned copy using a system-selected destination.
        // No arbitrary paths, bookmark storage, or externally supplied URLs.
        let directory = Self.stagingRoot.appendingPathComponent(UUID().uuidString, isDirectory: true)
        stagedDirectory = directory
        do {
            try FileManager.default.createDirectory(at: directory, withIntermediateDirectories: true,
                                                    attributes: [.protectionKey: FileProtectionType.complete])
            let file = directory.appendingPathComponent(fileName, isDirectory: false)
            try bytes.write(to: file, options: [.atomic, .completeFileProtection])
            let picker = UIDocumentPickerViewController(forExporting: [file], asCopy: true)
            if !presentFilePicker(picker) { finishFile("unavailable") }
        } catch { finishFile("unavailable") }
    }
    private static func validFile(_ bytes: Data, format: String) -> Bool {
        switch format {
        case "zip", "xlsx": return bytes.starts(with: [80, 75, 3, 4]) || bytes.starts(with: [80, 75, 5, 6])
        case "pdf": return bytes.starts(with: [37, 80, 68, 70, 45])
        case "jpg": return bytes.starts(with: [255, 216, 255])
        case "png": return bytes.starts(with: [137, 80, 78, 71, 13, 10, 26, 10])
        case "csv":
            guard !bytes.isEmpty, let text = String(data: bytes, encoding: .utf8) else { return false }
            return text.unicodeScalars.allSatisfy { $0.value >= 32 || [9, 10, 13].contains($0.value) }
        default: return false
        }
    }
    private static func readSelectedZip(_ url: URL, admission: Bool = false) -> String? {
        guard url.isFileURL, url.startAccessingSecurityScopedResource() else { return nil }
        defer { url.stopAccessingSecurityScopedResource() }
        let coordinator = NSFileCoordinator(filePresenter: nil)
        var coordinationError: NSError?
        var result: String?
        coordinator.coordinate(readingItemAt: url, options: [], error: &coordinationError) { selected in
            do {
                let input = try FileHandle(forReadingFrom: selected)
                defer { try? input.close() }
                var bytes = Data()
                while let chunk = try input.read(upToCount: 65536), !chunk.isEmpty {
                    guard bytes.count + chunk.count <= maxFileBytes else { return }
                    if admission && bytes.count + chunk.count > 2 * 1024 * 1024 { return }
                    bytes.append(chunk)
                }
                let formats = admission ? ["pdf", "jpg", "png"] : ["zip"]
                if formats.contains(where: { validFile(bytes, format: $0) }) { result = bytes.base64EncodedString() }
            } catch { result = nil }
        }
        return coordinationError == nil ? result : nil
    }
    func documentPickerWasCancelled(_ controller: UIDocumentPickerViewController) {
        guard controller === filePicker else { return }
        filePicker = nil; finishFile("canceled")
    }
    func documentPicker(_ controller: UIDocumentPickerViewController, didPickDocumentsAt urls: [URL]) {
        guard controller === filePicker, let id = fileId else { return }
        filePicker = nil
        let attempt = generation, epoch = documentEpoch
        guard fileContext(attempt, epoch, id), urls.count == 1, let url = urls.first else { finishFile("unavailable"); return }
        if filePhase == "export" {
            // The provider reports the completed export. Never read or retain its destination.
            finishFile("saved"); return
        }
        let admission = filePhase == "admission-pick"
        guard filePhase == "pick" || admission else { finishFile("unavailable"); return }
        filePhase = "reading"
        fileQueue.async { [weak self] in
            let encoded = Self.readSelectedZip(url, admission: admission)
            DispatchQueue.main.async {
                guard let self, self.fileContext(attempt, epoch, id), self.filePhase == "reading" else { return }
                self.finishFile(encoded == nil ? "invalid" : "selected", data: encoded)
            }
        }
    }

    func cancelAdmission(_ call: CAPPluginCall) {
        guard !active else { call.reject("Sign out of the school workspace first"); return }
        close(); call.resolve(["closed": true])
    }
    private func close(reason: String = "session-ended") {
        generation &+= 1; documentEpoch &+= 1; documentReady = false
        protectSession = false; sessionLocked = false; backgroundSince = nil; resumeVerified = false
        resumeContext?.invalidate(); resumeContext = nil
        lockControls = nil; lockMessage = nil; verifyButton = nil
        finishFile("unavailable")
        _ = MobileUnreadBadge.shared.set(0)
        task?.cancel(); task = nil; session?.invalidateAndCancel(); session = nil
        deadline?.cancel(); deadline = nil
        let wasActive = active; active = false
        gate?.invalidate(); gate = nil
        if let web = privateView {
            web.isHidden = true
            web.stopLoading(); web.navigationDelegate = nil; web.uiDelegate = nil
            web.configuration.userContentController.removeScriptMessageHandler(forName: "AdminervaGrantTransport", contentWorld: .page)
            web.configuration.userContentController.removeScriptMessageHandler(forName: "AdminervaStudioFileTransport", contentWorld: .page)
            web.configuration.userContentController.removeAllUserScripts()
            web.removeFromSuperview()
        }
        privateView = nil
        cover = nil; spinner = nil; overlay?.removeFromSuperview(); overlay = nil
        if let call = pending { pending = nil; resolve(call, "unavailable") }
        if wasActive { onEnded(reason) }
    }
}
