

import WebKit
import CryptoKit
import LocalAuthentication

// Adminerva diagnostic bridge. Synthetic profile test only; no live credentials.
@objc(PilotHostPlugin)
public class PilotHostPlugin: CAPPlugin, CAPBridgedPlugin {
    public let identifier = "PilotHostPlugin"
    public let jsName = "AdminervaPilotHost"
    public let pluginMethods: [CAPPluginMethod] = [
        CAPPluginMethod(name: "capabilities", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "openAuthorization", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "openBrowserTest", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "testIsolation", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "testGrantBridge", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "redeemSchoolSession", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "cancelSchoolAdmission", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "openPilotTestFlight", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "configureUnreadBadge", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "testDeviceBiometrics", returnType: CAPPluginReturnPromise)
    ]

    @objc public func capabilities(_ call: CAPPluginCall) {
        DispatchQueue.main.async {
            let supported: Bool
            if #available(iOS 17.0, *) { supported = true } else { supported = false }
            call.resolve(["platform": "ios", "protocol": 1, "profileSupported": supported, "privateSessionReady": SchoolPilotBuild.enabled && supported, "testFlightEnabled": SchoolPilotBuild.enabled && SchoolPilotBuild.testflight, "nativeBadgeSupported": SchoolPilotBuild.enabled && supported, "biometricTestReady": self.biometricReady(), "biometricResumeSupported": supported && self.biometricReady(), "version": SchoolPilotBuild.version])
            if SchoolPilotBuild.enabled, #available(iOS 17.0, *), self.schoolOwner == nil { _ = MobileUnreadBadge.shared.set(0) }
        }
    }

    private var biometricTest: LAContext?
    private func biometricReady() -> Bool {
        guard SchoolPilotBuild.enabled else { return false }
        var error: NSError?
        return LAContext().canEvaluatePolicy(.deviceOwnerAuthenticationWithBiometrics, error: &error)
    }
    @objc public func testDeviceBiometrics(_ call: CAPPluginCall) {
        DispatchQueue.main.async {
            guard SchoolPilotBuild.enabled, UIApplication.shared.applicationState == .active,
                  self.isolationProbe == nil, !self.schoolBusy, self.biometricTest == nil else {
                call.resolve(["state": "unavailable"]); return
            }
            let context = LAContext()
            var error: NSError?
            guard context.canEvaluatePolicy(.deviceOwnerAuthenticationWithBiometrics, error: &error) else {
                call.resolve(["state": "unavailable"]); return
            }
            context.localizedFallbackTitle = ""
            self.biometricTest = context
            let finish: (String) -> Void = { [weak self] state in
                guard let self, self.biometricTest === context else { return }
                self.biometricTest = nil
                context.invalidate()
                call.resolve(["state": state])
            }
            DispatchQueue.main.asyncAfter(deadline: .now() + 30) { finish("unavailable") }
            context.evaluatePolicy(.deviceOwnerAuthenticationWithBiometrics, localizedReason: "Test device verification only. This does not sign in to Adminerva.") { success, _ in
                DispatchQueue.main.async { finish(success ? "verified" : "unavailable") }
            }
        }
    }

    private var isolationProbe: AnyObject?
    private var schoolOwner: AnyObject?
    @available(iOS 17.0, *)
    private func schoolSession() -> SchoolSessionOwner? {
        if let existing = schoolOwner as? SchoolSessionOwner { return existing }
        guard let host = bridge?.viewController else { return nil }
        let owner = SchoolSessionOwner(host: host) { [weak self] reason in self?.notifyListeners("privateSessionEnded", data: ["reason": reason]) }
        schoolOwner = owner
        return owner
    }
    private var schoolBusy: Bool {
        if #available(iOS 17.0, *) { return (schoolOwner as? SchoolSessionOwner)?.isBusy == true }
        return false
    }

    @objc public func testIsolation(_ call: CAPPluginCall) {
        DispatchQueue.main.async {
            guard #available(iOS 17.0, *) else {
                call.resolve(["state": "unsupported"])
                return
            }
            guard self.isolationProbe == nil, !self.schoolBusy, self.biometricTest == nil else {
                call.reject("Isolation test already running")
                return
            }
            let probe = MobileIsolationProbe { [weak self] state in
                self?.isolationProbe = nil
                call.resolve(["state": state])
            }
            self.isolationProbe = probe
            probe.run()
        }
    }

    @objc public func testGrantBridge(_ call: CAPPluginCall) {
        DispatchQueue.main.async {
            guard #available(iOS 17.0, *) else {
                call.resolve(["state": "unsupported"]); return
            }
            guard self.isolationProbe == nil, !self.schoolBusy, self.biometricTest == nil else {
                call.reject("Another diagnostic is running"); return
            }
            let probe = MobileGrantProbe { [weak self] state in
                self?.isolationProbe = nil
                call.resolve(["state": state])
            }
            self.isolationProbe = probe
            probe.run()
        }
    }

    @objc public func openAuthorization(_ call: CAPPluginCall) {
        DispatchQueue.main.async {
            guard SchoolPilotBuild.enabled, #available(iOS 17.0, *) else {
                call.reject("Private session host is not enabled"); return
            }
            guard let raw = call.getString("url"),
                  raw.range(of: "^https://adminerva-org[.]github[.]io/Adminerva/native-connect[.]html[?]flow=[A-Za-z0-9_-]{43}$", options: .regularExpression) != nil,
                  let url = URL(string: raw) else { call.reject("Invalid authorization URL"); return }
            UIApplication.shared.open(url, options: [:]) { completed in call.resolve(["completed": completed]) }
        }
    }
    @objc public func redeemSchoolSession(_ call: CAPPluginCall) {
        DispatchQueue.main.async {
            guard SchoolPilotBuild.enabled, #available(iOS 17.0, *), self.isolationProbe == nil, self.biometricTest == nil,
                  let owner = self.schoolSession() else { call.reject("Private session host is not enabled"); return }
            owner.redeem(call)
        }
    }
    @objc public func cancelSchoolAdmission(_ call: CAPPluginCall) {
        DispatchQueue.main.async {
            guard SchoolPilotBuild.enabled, #available(iOS 17.0, *), let owner = self.schoolSession() else {
                call.reject("Private session host is not enabled"); return
            }
            owner.cancelAdmission(call)
        }
    }

    @objc public func configureUnreadBadge(_ call: CAPPluginCall) {
        DispatchQueue.main.async {
            guard SchoolPilotBuild.enabled, #available(iOS 17.0, *), !self.schoolBusy, self.isolationProbe == nil, self.biometricTest == nil else {
                call.reject("Finish school activity before changing badge permission"); return
            }
            MobileUnreadBadge.shared.request { granted in
                if granted { call.resolve(["opened": true]); return }
                guard let url = URL(string: UIApplication.openSettingsURLString) else { call.resolve(["opened": false]); return }
                UIApplication.shared.open(url, options: [:]) { opened in call.resolve(["opened": opened]) }
            }
        }
    }

    @objc public func openPilotTestFlight(_ call: CAPPluginCall) {
        DispatchQueue.main.async {
            guard SchoolPilotBuild.enabled, SchoolPilotBuild.testflight, !self.schoolBusy,
                  self.isolationProbe == nil, self.biometricTest == nil,
                  let url = URL(string: "https://apps.apple.com/app/testflight/id899247664") else {
                call.reject("TestFlight access unavailable during school activity"); return
            }
            UIApplication.shared.open(url, options: [:]) { opened in call.resolve(["opened": opened]) }
        }
    }

    @objc public func openBrowserTest(_ call: CAPPluginCall) {
        DispatchQueue.main.async {
            guard let url = URL(string: "https://adminerva-org.github.io/Adminerva/downloads.html") else {
                call.reject("Invalid browser URL")
                return
            }
            UIApplication.shared.open(url, options: [:]) { completed in
                call.resolve(["completed": completed])
            }
        }
    }
}

@objc(PilotViewController)
class PilotViewController: CAPBridgeViewController {
    override func capacitorDidLoad() {
        bridge?.registerPluginInstance(PilotHostPlugin())
    }
}


// Shared UID-bound profile factory; the identifier is not an authorization credential.
@available(iOS 17.0, *)
private enum MobileAccountProfile {
    static func identifier(_ uid: String) throws -> UUID {
        guard !uid.isEmpty, uid.utf16.count <= 128 else {
            throw NSError(domain: "AdminervaProfile", code: 1)
        }
        var bytes = Array(SHA256.hash(data: Data(("adminerva/mobile/profile/v1\u{0000}" + uid).utf8)).prefix(16))
        // Stable RFC-compatible UUID with 122 bits of hash-derived identity.
        bytes[6] = (bytes[6] & 0x0f) | 0x80
        bytes[8] = (bytes[8] & 0x3f) | 0x80
        return UUID(uuid: (bytes[0], bytes[1], bytes[2], bytes[3], bytes[4], bytes[5], bytes[6], bytes[7],
                           bytes[8], bytes[9], bytes[10], bytes[11], bytes[12], bytes[13], bytes[14], bytes[15]))
    }
    static func makeView(_ uid: String) throws -> WKWebView {
        let config = WKWebViewConfiguration()
        config.websiteDataStore = WKWebsiteDataStore(forIdentifier: try identifier(uid))
        return WKWebView(frame: .zero, configuration: config)
    }
}

// The test creates two fixed synthetic stores and loads only a local HTML document.
// No school identity, session, token or remote web page is involved.
@available(iOS 17.0, *)
private final class MobileIsolationProbe: NSObject, WKNavigationDelegate {
    private let origin = URL(string: "https://adminerva-isolation.invalid/")!
    private let profileA = "synthetic-mobile-account-A"
    private let profileB = "synthetic-mobile-account-B"
    private let markerA = UUID().uuidString
    private let markerB = UUID().uuidString
    private let complete: (String) -> Void
    private var view: WKWebView?
    private var script = ""
    private var next: (() -> Void)?
    private var done = false
    private var timeout: DispatchWorkItem?
    private let key = "adminerva-isolation-probe-v1"

    init(complete: @escaping (String) -> Void) { self.complete = complete }
    func run() {
        let deadline = DispatchWorkItem { [weak self] in self?.finish("failed") }
        timeout = deadline
        DispatchQueue.main.asyncAfter(deadline: .now() + 15, execute: deadline)
        step(profileA, "localStorage.setItem('\(key)','\(markerA)'); true") { [weak self] in
            guard let self else { return }
            self.step(self.profileB, "localStorage.getItem('\(self.key)') !== '\(self.markerA)' && (localStorage.setItem('\(self.key)','\(self.markerB)'), true)") { [weak self] in
                guard let self else { return }
                self.step(self.profileA, "localStorage.getItem('\(self.key)') === '\(self.markerA)'") { [weak self] in
                    guard let self else { return }
                    self.step(self.profileB, "localStorage.getItem('\(self.key)') === '\(self.markerB)'") { [weak self] in self?.finish("passed") }
                }
            }
        }
    }
    private func closeView() {
        view?.stopLoading()
        view?.navigationDelegate = nil
        view = nil
    }
    private func step(_ profile: String, _ script: String, next: @escaping () -> Void) {
        guard !done else { return }
        closeView()
        self.script = script
        self.next = next
        guard let webView = try? MobileAccountProfile.makeView(profile) else { finish("failed"); return }
        view = webView
        webView.navigationDelegate = self
        // Local document only; the reserved invalid origin is never fetched.
        let data = Data("<!doctype html><title>Storage test</title>".utf8)
        let response = URLResponse(url: origin, mimeType: "text/html", expectedContentLength: data.count, textEncodingName: "utf-8")
        webView.loadSimulatedRequest(URLRequest(url: origin), response: response, responseData: data)
    }
    func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) {
        guard !done, webView === view, let next else { return }
        self.next = nil
        webView.evaluateJavaScript(script) { [weak self, weak webView] value, error in
            guard let self, !self.done, let webView, webView === self.view else { return }
            guard error == nil, (value as? Bool) == true else { self.finish("failed"); return }
            DispatchQueue.main.async(execute: next)
        }
    }
    func webView(_ webView: WKWebView, didFail navigation: WKNavigation!, withError error: Error) { if webView === view { finish("failed") } }
    func webView(_ webView: WKWebView, didFailProvisionalNavigation navigation: WKNavigation!, withError error: Error) { if webView === view { finish("failed") } }
    func webViewWebContentProcessDidTerminate(_ webView: WKWebView) { if webView === view { finish("failed") } }
    private func finish(_ state: String) {
        guard !done else { return }
        done = true
        timeout?.cancel()
        next = nil
        closeView()
        complete(state)
    }
}


@available(iOS 17.0, *)
private final class MobileGrantProbe: NSObject, WKNavigationDelegate {
    private let origin = URL(string: "https://adminerva-isolation.invalid")!
    private let url = URL(string: "https://adminerva-isolation.invalid/grant.html")!
    private let uid = "synthetic-grant-account"
    private let workspaceURL = URL(string: "https://adminerva-isolation.invalid/workspace.html")!
    private var view: WKWebView?
    private var grantBridge: MobileGrantBridge?
    private var done = false
    private var started = false
    private var timeout: DispatchWorkItem?
    private let complete: (String) -> Void
    init(complete: @escaping (String) -> Void) { self.complete = complete }
    func run() {
        let deadline = DispatchWorkItem { [weak self] in self?.finish("failed") }
        timeout = deadline
        DispatchQueue.main.asyncAfter(deadline: .now() + 15, execute: deadline)
        do {
            let config = WKWebViewConfiguration()
            config.websiteDataStore = WKWebsiteDataStore(forIdentifier: try MobileAccountProfile.identifier(uid))
            let gate = MobileGrantBridge(origin: origin, bootstrap: url, uid: uid, grant: UUID().uuidString, ttl: 15, onClose: {})
            config.userContentController.addScriptMessageHandler(gate, contentWorld: .page, name: "AdminervaGrantTransport")
            let script = try MobileBridgeScript.make(["kind": "ios", "channel": "engineering-test", "version": SchoolPilotBuild.version, "uid": uid, "origin": origin.absoluteString, "prefix": "/", "bootstrap": url.absoluteString])
            config.userContentController.addUserScript(WKUserScript(source: script, injectionTime: .atDocumentStart, forMainFrameOnly: true))
            let webView = WKWebView(frame: .zero, configuration: config)
            gate.view = webView
            grantBridge = gate; view = webView
            webView.navigationDelegate = self
            let data = Data("<!doctype html><title>Grant transport test</title>".utf8)
            let response = URLResponse(url: url, mimeType: "text/html", expectedContentLength: data.count, textEncodingName: "utf-8")
            webView.loadSimulatedRequest(URLRequest(url: url), response: response, responseData: data)
        } catch { finish("failed") }
    }
    func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) {
        guard !done, webView === view else { return }
        if webView.url == workspaceURL {
            Task { @MainActor [weak self] in
                do {
                    let value = try await webView.callAsyncJavaScript("const d=window.adminervaClient; return Boolean(d&&d.accountUid===\'synthetic-grant-account\'&&!d.consumeSignInGrant&&!d.confirmSignIn&&await d.reportSignedOut());", arguments: [:], in: nil, contentWorld: .page)
                    self?.finish((value as? Bool) == true && self?.grantBridge?.closed == true ? "passed" : "failed")
                } catch { self?.finish("failed") }
            }
            return
        }
        guard !started, webView.url == url else { return }
        started = true
        let script = """
        const d=window.adminervaClient;
        const early=await d.confirmSignIn(d.accountUid),g=await d.consumeSignInGrant(),again=await d.consumeSignInGrant(),wrong=await d.confirmSignIn('wrong-account'),yes=await d.confirmSignIn(d.accountUid),replay=await d.confirmSignIn(d.accountUid);
        return Boolean(d.channel==='engineering-test'&&d.accountUid==='synthetic-grant-account'&&g.uid===d.accountUid&&typeof g['custom'+'Token']==='string'&&g['custom'+'Token'].length>=32&&!early&&!again&&!wrong&&yes&&!replay);
        """
        Task { @MainActor [weak self] in
            do {
                let value = try await webView.callAsyncJavaScript(script, arguments: [:], in: nil, contentWorld: .page)
                guard let self, !self.done, (value as? Bool) == true, let gate = self.grantBridge,
                      gate.confirmed, gate.allowsNavigation(self.workspaceURL), !gate.allowsNavigation(self.url) else { self?.finish("failed"); return }
                self.loadWorkspace(webView)
            } catch { self?.finish("failed") }
        }
    }
    private func loadWorkspace(_ webView: WKWebView) {
        let data = Data("<!doctype html><title>Synthetic workspace</title>".utf8)
        let response = URLResponse(url: workspaceURL, mimeType: "text/html", expectedContentLength: data.count, textEncodingName: "utf-8")
        webView.loadSimulatedRequest(URLRequest(url: workspaceURL), response: response, responseData: data)
    }
    func webView(_ webView: WKWebView, didFail navigation: WKNavigation!, withError error: Error) { finish("failed") }
    func webView(_ webView: WKWebView, didFailProvisionalNavigation navigation: WKNavigation!, withError error: Error) { finish("failed") }
    func webViewWebContentProcessDidTerminate(_ webView: WKWebView) { finish("failed") }
    private func finish(_ state: String) {
        guard !done else { return }
        done = true; timeout?.cancel(); grantBridge?.invalidate()
        view?.stopLoading(); view?.navigationDelegate = nil
        view?.configuration.userContentController.removeScriptMessageHandler(forName: "AdminervaGrantTransport", contentWorld: .page)
        view = nil; grantBridge = nil; complete(state)
    }
}
