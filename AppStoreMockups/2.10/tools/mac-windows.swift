// Lists on-screen windows of a process: windows.swift <pid>
import CoreGraphics
import Foundation
let pid = Int(CommandLine.arguments[1]) ?? 0
let list = CGWindowListCopyWindowInfo([.optionAll], kCGNullWindowID) as? [[String: Any]] ?? []
for w in list where (w[kCGWindowOwnerPID as String] as? Int) == pid && (w[kCGWindowLayer as String] as? Int) == 0 {
    let b = w[kCGWindowBounds as String] as? [String: Double] ?? [:]
    print(w[kCGWindowNumber as String] ?? 0, Int(b["Width"] ?? 0), Int(b["Height"] ?? 0), Int(b["X"] ?? 0), Int(b["Y"] ?? 0),
          (w[kCGWindowIsOnscreen as String] as? Bool) == true ? "onscreen" : "offscreen", w[kCGWindowName as String] ?? "")
}
