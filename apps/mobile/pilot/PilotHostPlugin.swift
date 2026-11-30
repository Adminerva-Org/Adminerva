

// Adminerva diagnostic bridge. No live account pairing or private credentials.
@objc(PilotHostPlugin)
public class PilotHostPlugin: CAPPlugin, CAPBridgedPlugin {
    public let identifier = "PilotHostPlugin"
    public let jsName = "AdminervaPilotHost"
    public let pluginMethods: [CAPPluginMethod] = [
        CAPPluginMethod(name: "capabilities", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "openAuthorization", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "openBrowserTest", returnType: CAPPluginReturnPromise)
    ]

    @objc public func capabilities(_ call: CAPPluginCall) {
        DispatchQueue.main.async {
            let supported: Bool
            if #available(iOS 17.0, *) { supported = true } else { supported = false }
            call.resolve(["platform": "ios", "protocol": 1, "profileSupported": supported, "privateSessionReady": false])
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
