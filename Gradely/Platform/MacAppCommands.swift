#if os(macOS)
import SwiftUI

/// What the menu bar can do in the focused main window. The window publishes
/// it with `focusedSceneValue` only while the signed-in tabs are on screen,
/// so the commands grey out during onboarding and sign-in.
struct MacWindowActions {
    var selectedTab: AppTab
    var showsMeals: Bool
    var selectTab: (AppTab) -> Void
    var refresh: () -> Void
    var newPlannerItem: () -> Void
    var openGradeyAI: () -> Void
    /// Nil while no recap is out.
    var openRecap: (() -> Void)?
}

private struct MacWindowActionsKey: FocusedValueKey {
    typealias Value = MacWindowActions
}

extension FocusedValues {
    var macWindowActions: MacWindowActions? {
        get { self[MacWindowActionsKey.self] }
        set { self[MacWindowActionsKey.self] = newValue }
    }
}

/// Hands the signed-in window's Settings content to the Settings scene. The
/// hub needs the main window's view model and callbacks, so the window
/// registers a builder here instead of the App owning a second copy.
@MainActor
@Observable
final class MacSettingsBridge {
    static let shared = MacSettingsBridge()

    private var registrationToken: UUID?
    private(set) var makeContent: (() -> AnyView)?
    /// A page to show when Settings opens, or right away when it's open,
    /// such as Gradey Club from an invite link. The hub clears it.
    var requestedDestination: SettingsDestination?
    /// A QR web-pairing payload opened from a `gradey://` link on macOS.
    var requestedPairingPayload: QRPairingPayload?

    private init() {}

    func register(token: UUID, makeContent: @escaping () -> AnyView) {
        registrationToken = token
        self.makeContent = makeContent
    }

    func unregister(token: UUID) {
        guard registrationToken == token else { return }
        registrationToken = nil
        makeContent = nil
    }
}

/// Root of the Mac Settings window (⌘,).
struct MacSettingsWindow: View {
    @Environment(\.dismiss) private var dismiss
    private let bridge = MacSettingsBridge.shared

    var body: some View {
        if let makeContent = bridge.makeContent {
            makeContent()
                .tint(Brand.primary)
        } else {
            // Signed out or onboarding: there is nothing to configure yet.
            Color.clear
                .frame(width: 1, height: 1)
                .onAppear { dismiss() }
        }
    }
}

struct GradeyMacCommands: Commands {
    @FocusedValue(\.macWindowActions) private var actions
    @Environment(\.openWindow) private var openWindow

    var body: some Commands {
        // SwiftUI doesn't list the app's only window in the Window menu, so
        // once it's closed this is the way back (besides the Dock).
        CommandGroup(before: .windowList) {
            Button {
                openWindow(id: "main")
            } label: {
                Text(verbatim: "Gradey")
            }
            .keyboardShortcut("0")

            Divider()
        }

        CommandGroup(replacing: .newItem) {
            Button(AppL10n.string("planner.add")) { actions?.newPlannerItem() }
                .keyboardShortcut("n")
                .disabled(actions == nil)
        }

        CommandGroup(before: .sidebar) {
            ForEach(AppTab.allCases.filter { $0 != .stravaCZ || actions?.showsMeals != false }) { tab in
                Toggle(AppL10n.string(tab.titleKey), isOn: Binding(
                    get: { actions?.selectedTab == tab },
                    set: { if $0 { actions?.selectTab(tab) } }
                ))
                .keyboardShortcut(tab.shortcut)
                .disabled(actions == nil)
            }

            Divider()

            if GradeyAIAvailability.isEnabled {
                Button(AppL10n.string("gradey.ai.title")) { actions?.openGradeyAI() }
                    .keyboardShortcut("k")
                    .disabled(actions == nil)
            }

            Button {
                actions?.openRecap?()
            } label: {
                Text(verbatim: "Gradey Recap")
            }
            .disabled(actions?.openRecap == nil)

            Button(AppL10n.string("action.refresh")) { actions?.refresh() }
                .keyboardShortcut("r")
                .disabled(actions == nil)

            Divider()
        }
    }
}

private extension AppTab {
    var titleKey: String.LocalizationValue {
        switch self {
        case .today: "Today"
        case .subjects: "subjects.title"
        case .absence: "absence.title"
        case .timetable: "rozvrh.title"
        case .stravaCZ: "stravacz.title"
        }
    }

    var shortcut: KeyEquivalent {
        switch self {
        case .today: "1"
        case .subjects: "2"
        case .absence: "3"
        case .timetable: "4"
        case .stravaCZ: "5"
        }
    }
}
#endif
