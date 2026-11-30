

import WebKit

// Adminerva diagnostic bridge. Synthetic profile test only; no live credentials.
@objc(PilotHostPlugin)
public class PilotHostPlugin: CAPPlugin, CAPBridgedPlugin {
    public let identifier = "PilotHostPlugin"
    public let jsName = "AdminervaPilotHost"
    public let pluginMethods: [CAPPluginMethod] = [
        CAPPluginMethod(name: "capabilities", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "openAuthorization", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "openBrowserTest", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "testIsolation", returnType: CAPPluginReturnPromise)
    ]

    @objc public func capabilities(_ call: CAPPluginCall) {
        DispatchQueue.main.async {
            let supported: Bool
            if #available(iOS 17.0, *) { supported = true } else { supported = false }
            call.resolve(["platform": "ios", "protocol": 1, "profileSupported": supported, "privateSessionReady": false])
        }
    }

    private var isolationProbe: AnyObject?

    @objc public func testIsolation(_ call: CAPPluginCall) {
        DispatchQueue.main.async {
            guard #available(iOS 17.0, *) else {
                call.resolve(["state": "unsupported"])
                return
            }
            guard self.isolationProbe == nil else {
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

    @objc public func openAuthorization(_ call: CAPPluginCall) {
        call.reject("Private session host is not enabled")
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


// The test creates two fixed synthetic stores and loads only a local HTML document.
// No school identity, session, token or remote web page is involved.
@available(iOS 17.0, *)
private final class MobileIsolationProbe: NSObject, WKNavigationDelegate {
    private let origin = URL(string: "https://adminerva-isolation.invalid/")!
    private let profileA = UUID(uuidString: "6D11B1E1-011A-4B70-9C31-0BBA7DAFA001")!
    private let profileB = UUID(uuidString: "6D11B1E1-011A-4B70-9C31-0BBA7DAFA002")!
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
    private func step(_ profile: UUID, _ script: String, next: @escaping () -> Void) {
        guard !done else { return }
        closeView()
        self.script = script
        self.next = next
        let config = WKWebViewConfiguration()
        config.websiteDataStore = WKWebsiteDataStore(forIdentifier: profile)
        let webView = WKWebView(frame: .zero, configuration: config)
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
