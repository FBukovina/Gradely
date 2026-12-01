import Foundation
#if os(iOS)
import UIKit
#elseif os(macOS)
import AppKit
#endif

/// Puts the right app icon up: the Gradey Club icon a member picked, else
/// the red one while `ChristmasSeason` is on, else the regular one.
///
/// iOS changes an icon only for an app in the foreground and always shows
/// its own "icon changed" alert, so the switch happens the first time Gradey
/// is opened in or after the season. On the Mac only the running app's Dock
/// tile can change; Finder and Launchpad keep the bundled icon.
enum SeasonalAppIcon {
    static let christmasIconName = "AppIconChristmas"
    static let christmasDockImageName = "ChristmasDockIcon"

    private static var isApplying = false

    /// The icon Gradey should show now; nil is the regular one.
    static var wantedIconName: String? {
        GradeyClubStore.shared.activeIcon?.iconName
            ?? (ChristmasSeason.isActive ? christmasIconName : nil)
    }

    /// `userInitiated` is a pick in the Club screen, which goes through even
    /// in UI tests.
    static func apply(userInitiated: Bool = false) async {
        #if os(iOS)
        // The system alert would get in the way of UI tests, unless a test
        // moved the season clock on purpose.
        if ProcessInfo.processInfo.arguments.contains("-uiTestingMockAPI"),
           !ChristmasSeason.isDemoClockSet,
           !userInitiated {
            return
        }
        let application = UIApplication.shared
        guard application.supportsAlternateIcons, !isApplying else { return }
        isApplying = true
        defer { isApplying = false }

        // Asking right as the app activates can fail with "resource
        // temporarily unavailable", so wait a moment and try twice.
        for delay in [1.0, 2.0] {
            try? await Task.sleep(for: .seconds(delay))
            let wanted = wantedIconName
            guard application.applicationState == .active, application.alternateIconName != wanted else { return }
            do {
                try await application.setAlternateIconName(wanted)
                return
            } catch {
                continue
            }
        }
        #elseif os(macOS)
        if let club = GradeyClubStore.shared.activeIcon {
            NSApplication.shared.applicationIconImage = NSImage(named: club.dockImageName)
        } else {
            NSApplication.shared.applicationIconImage = ChristmasSeason.isActive
                ? NSImage(named: christmasDockImageName)
                : nil
        }
        #endif
    }
}
