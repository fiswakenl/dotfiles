// macOS Dynamic Store reports address, route and DNS changes, including wake.
import Foundation
import SystemConfiguration

var pending: DispatchWorkItem?
var lastState: NSDictionary?
func changed(_ store: SCDynamicStore) {
    let patterns = ["State:/Network/Global/IPv4", "State:/Network/Global/IPv6",
                    "State:/Network/Global/DNS", "State:/Network/Interface/.*/IPv4",
                    "State:/Network/Interface/.*/IPv6"] as CFArray
    guard let state = SCDynamicStoreCopyMultiple(store, nil, patterns) as NSDictionary? else { return }
    if let previous = lastState, previous.isEqual(state) { return }
    lastState = state
    pending?.cancel()
    let work = DispatchWorkItem {
        // Let DHCP/DNS settle; reconnect only once for a burst of notifications.
        let ipv4 = SCDynamicStoreCopyValue(store, "State:/Network/Global/IPv4" as CFString)
        let ipv6 = SCDynamicStoreCopyValue(store, "State:/Network/Global/IPv6" as CFString)
        guard ipv4 != nil || ipv6 != nil else { return }
        print("\(Date()): network changed; restarting SSH tunnels")
        fflush(stdout)
        let process = Process()
        process.executableURL = URL(fileURLWithPath: NSHomeDirectory() + "/.local/bin/tunnels")
        process.arguments = ["restart"]
        do { try process.run(); process.waitUntilExit() }
        catch { fputs("tunnel restart failed: \(error)\n", stderr) }
    }
    pending = work
    DispatchQueue.main.asyncAfter(deadline: .now() + 1, execute: work)
}
let callback: SCDynamicStoreCallBack = { store, _, _ in changed(store) }
guard let store = SCDynamicStoreCreate(nil, "SSH tunnel network watcher" as CFString, callback, nil),
      SCDynamicStoreSetNotificationKeys(store, nil, ["State:/Network/Global/IPv4",
        "State:/Network/Global/IPv6", "State:/Network/Global/DNS",
        "State:/Network/Interface/.*/IPv4", "State:/Network/Interface/.*/IPv6"] as CFArray),
      let source = SCDynamicStoreCreateRunLoopSource(nil, store, 0) else {
    fatalError("Cannot subscribe to network changes")
}
CFRunLoopAddSource(CFRunLoopGetMain(), source, .defaultMode)
changed(store)
CFRunLoopRun()
