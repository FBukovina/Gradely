import Foundation
#if os(iOS)
import UIKit
#elseif os(macOS)
import AppKit
#endif

/// Puts the right app icon up: the Gradey Club icon a member picked, else
/// the Santa-hat one while `ChristmasSeason` is on, else the green one.
///
/// The bundled icon (the App Store's, Finder's, the Apple Watch's) is one of
/// the two drawings, and the other ships as an alternate, so the app only
/// switches when the season and the bundled icon disagree: with the Christmas
/// icon bundled, nobody sees a switch until the season ends.
///
/// iOS changes an icon only for an app in the foreground and always shows
/// its own "icon changed" alert, so the switch happens the first time Gradey
/// is opened in or after the season. On the Mac only the running app's Dock
/// tile can change; Finder and Launchpad keep the bundled icon.
enum SeasonalAppIcon {
    static let christmasIconName = "AppIconChristmas"
    static let standardIconName = "AppIconStandard"
    static let christmasDockImageName = "ChristmasDockIcon"
    static let standardDockImageName = "StandardDockIcon"

    /// Whether the bundled icon is the Christmas drawing.
    /// `Scripts/make-app-icons.py --primary …` writes the icons and this line.
    static let primaryIsChristmas = true

    private static var isApplying = false

    /// The alternate icon Gradey should show now; nil is the bundled one.
    static var wantedIconName: String? {
        if let club = GradeyClubStore.shared.activeIcon?.iconName { return club }
        let christmas = ChristmasSeason.isActive
        if christmas == primaryIsChristmas { return nil }
        return christmas ? christmasIconName : standardIconName
    }

    /// The Dock tile the running Mac app should show; nil is the bundled icon.
    static var wantedDockImageName: String? {
        if let club = GradeyClubStore.shared.activeIcon?.dockImageName { return club }
        let christmas = ChristmasSeason.isActive
        if christmas == primaryIsChristmas { return nil }
        return christmas ? christmasDockImageName : standardDockImageName
    }

    /// Whether two alternate icon names show the same drawing. The bundled icon
    /// (nil) matches the alternate drawn like it, so someone the older builds
    /// moved to `AppIconChristmas` stays there without another alert.
    static func showSameDrawing(_ first: String?, _ second: String?) -> Bool {
        drawing(first) == drawing(second)
    }

    private static func drawing(_ iconName: String?) -> String {
        iconName ?? (primaryIsChristmas ? christmasIconName : standardIconName)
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
            guard application.applicationState == .active,
                  !showSameDrawing(application.alternateIconName, wanted) else { return }
            do {
                try await application.setAlternateIconName(wanted)
                return
            } catch {
                continue
            }
        }
        #elseif os(macOS)
        NSApplication.shared.applicationIconImage = wantedDockImageName.flatMap { NSImage(named: $0) }
        #endif
    }
}
