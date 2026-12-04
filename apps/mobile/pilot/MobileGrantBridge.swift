import CoreFoundation

// Origin- and main-frame-scoped one-use grant transport.
// Engineering builds use only synthetic fixtures in a hidden isolated WebView.
@available(iOS 17.0, *)
private final class MobileGrantBridge: NSObject, WKScriptMessageHandlerWithReply {
    private let origin: URL
    private let bootstrap: URL
    private let workspacePrefix: URL
    private let uid: String
    private let deadline: TimeInterval
    private var grant: String?
    var badgeSink: ((Int) -> Bool)?
    private var consumed = false
    private(set) var confirmed = false
    private(set) var closed = false
    weak var view: WKWebView?
    private let onClose: () -> Void

    init(origin: URL, bootstrap: URL, uid: String, grant: String, ttl: TimeInterval, onClose: @escaping () -> Void) {
        self.origin = origin
        self.bootstrap = bootstrap
        self.workspacePrefix = bootstrap.deletingLastPathComponent()
        self.uid = uid
        self.grant = grant
        self.deadline = ProcessInfo.processInfo.systemUptime + ttl
        self.onClose = onClose
    }
    func allowsWorkspace(_ address: URL) -> Bool {
        guard let parts = URLComponents(url: address, resolvingAgainstBaseURL: false),
              parts.scheme == "https", parts.host == origin.host,
              parts.port == nil || parts.port == 443, parts.user == nil, parts.password == nil,
              let parent = URLComponents(url: workspacePrefix, resolvingAgainstBaseURL: false) else { return false }
        let prefix = parent.percentEncodedPath.hasSuffix("/") ? parent.percentEncodedPath : parent.percentEncodedPath + "/"
        guard parts.percentEncodedPath.hasPrefix(prefix) else { return false }
        let route = String(parts.percentEncodedPath.dropFirst(prefix.count))
        return route.range(of: "^[A-Za-z0-9-]{1,100}[.]html$", options: .regularExpression) != nil &&
            !["login.html", "native-connect.html", "desktop-session.html", "mobile-session.html"].contains(route) &&
            address != bootstrap
    }
    func allowsNavigation(_ address: URL) -> Bool {
        return !closed && (confirmed ? allowsWorkspace(address) : address == bootstrap)
    }
    func invalidate() { closed = true; grant = nil; badgeSink = nil }
    func userContentController(_ userContentController: WKUserContentController, didReceive message: WKScriptMessage, replyHandler: @escaping (Any?, String?) -> Void) {
        let frame = message.frameInfo
        guard !closed, let view, message.webView === view, frame.isMainFrame,
              frame.securityOrigin.protocol == "https", frame.securityOrigin.host == origin.host,
              [0, 443].contains(frame.securityOrigin.port),
              let address = frame.request.url, address == view.url,
              let request = message.body as? [String: Any], let action = request["action"] as? String else {
            replyHandler([String: Any](), nil); return
        }
        let atBootstrap = address == bootstrap
        guard atBootstrap || (confirmed && allowsWorkspace(address)),
              atBootstrap || action == "revoke" || action == "badge" || action == "companion-status" else { replyHandler([String: Any](), nil); return }
        if !confirmed && ProcessInfo.processInfo.systemUptime >= deadline {
            invalidate(); replyHandler([String: Any](), nil)
            DispatchQueue.main.async(execute: onClose); return
        }
        var result: [String: Any] = [:]
        switch action {
        case "companion-status":
            // Only the confirmed Studio view receives the fixed disabled status.
            if !atBootstrap, confirmed,
               let parent = URLComponents(url: workspacePrefix, resolvingAgainstBaseURL: false),
               let parts = URLComponents(url: address, resolvingAgainstBaseURL: false) {
                let prefix = parent.percentEncodedPath.hasSuffix("/") ? parent.percentEncodedPath : parent.percentEncodedPath + "/"
                if parts.percentEncodedPath == prefix + "student-playground.html" {
                    result = ["protocol": 1, "connection": "unavailable",
                              "reason": "monitoring-not-released", "monitoringActive": false,
                              "captureActive": false, "permissionsRequested": false]
                }
            }
        case "badge":
            if !atBootstrap, confirmed, request["uid"] as? String == uid,
               let number = request["count"] as? NSNumber, CFGetTypeID(number) != CFBooleanGetTypeID(),
               let count = request["count"] as? Int, (0...99).contains(count), let badgeSink {
                result["accepted"] = badgeSink(count)
            }
        case "describe":
            result["uid"] = uid
        case "consume":
            if !consumed, !confirmed, let grant {
                consumed = true; self.grant = nil
                result = ["uid": uid, "customToken": grant]
            }
        case "confirm":
            if consumed, !confirmed, request["uid"] as? String == uid {
                confirmed = true; result["accepted"] = true
            }
        case "revoke":
            invalidate(); result["accepted"] = true
            DispatchQueue.main.async(execute: onClose)
        default: break
        }
        replyHandler(result, nil)
    }
}
