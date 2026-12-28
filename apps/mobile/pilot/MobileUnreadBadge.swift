
import UserNotifications
// All calls originate on the main queue. Coalesce writes so logout's zero
// cannot be overwritten by a previous in-flight asynchronous badge update.
@available(iOS 17.0, *)
private final class MobileUnreadBadge {
    static let shared = MobileUnreadBadge()
    private var desired = 0
    private var running = false
    private var revision: UInt64 = 0
    func set(_ count: Int) -> Bool {
        guard SchoolPilotBuild.enabled, (0...99).contains(count) else { return false }
        desired = count; revision &+= 1; flush(); return true
    }
    private func flush() {
        guard !running else { return }
        running = true
        let value = desired, sent = revision
        UNUserNotificationCenter.current().setBadgeCount(value) { [weak self] _ in
            DispatchQueue.main.async {
                guard let self else { return }
                self.running = false
                if self.revision != sent { self.flush() }
            }
        }
    }
    func request(_ completion: @escaping (Bool) -> Void) {
        UNUserNotificationCenter.current().requestAuthorization(options: [.badge]) { granted, _ in
            DispatchQueue.main.async { completion(granted) }
        }
    }
}
