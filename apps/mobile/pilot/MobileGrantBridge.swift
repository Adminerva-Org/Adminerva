
// Origin- and main-frame-scoped one-use grant transport.
// Engineering builds use only synthetic fixtures in a hidden isolated WebView.
@available(iOS 17.0, *)
private final class MobileGrantBridge: NSObject, WKScriptMessageHandlerWithReply {
    private let origin: URL
    private let bootstrap: URL
    private let uid: String
    private let deadline: TimeInterval
    private var grant: String?
    private var consumed = false
    private(set) var confirmed = false
    private(set) var closed = false
    weak var view: WKWebView?
    private let onClose: () -> Void

    init(origin: URL, bootstrap: URL, uid: String, grant: String, ttl: TimeInterval, onClose: @escaping () -> Void) {
        self.origin = origin
        self.bootstrap = bootstrap
        self.uid = uid
        self.grant = grant
        self.deadline = ProcessInfo.processInfo.systemUptime + ttl
        self.onClose = onClose
    }
    func invalidate() { closed = true; grant = nil }
    func userContentController(_ userContentController: WKUserContentController, didReceive message: WKScriptMessage, replyHandler: @escaping (Any?, String?) -> Void) {
        let frame = message.frameInfo
        guard !closed, let view, message.webView === view, frame.isMainFrame,
              frame.securityOrigin.protocol == "https", frame.securityOrigin.host == origin.host,
              [0, 443].contains(frame.securityOrigin.port),
              frame.request.url == bootstrap, view.url == bootstrap,
              let request = message.body as? [String: Any], let action = request["action"] as? String else {
            replyHandler([String: Any](), nil); return
        }
        if !confirmed && ProcessInfo.processInfo.systemUptime >= deadline {
            invalidate(); replyHandler([String: Any](), nil)
            DispatchQueue.main.async(execute: onClose); return
        }
        var result: [String: Any] = [:]
        switch action {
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
