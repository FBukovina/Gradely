//
//  GradelyApp.swift
//  Gradely
//
//  Created by Filip Bukovina on 01.06.2026.
//

import SwiftUI
import AppIntents
import HugeiconsStrokeRounded

@main
struct GradelyApp: App {
    #if os(iOS)
    @UIApplicationDelegateAdaptor(GradeyAppDelegate.self) private var appDelegate
    #elseif os(macOS)
    @NSApplicationDelegateAdaptor(GradeyMacAppDelegate.self) private var appDelegate
    #endif
    @State private var languageStore: AppLanguageStore
    private let environment: AppEnvironment
    private let siriService: GradeyIntentService
    private let siriDiscovery: GradeySiriDiscoveryCoordinator

    init() {
        _ = HugeiconsStrokeRounded.load()
        GradelyFont.registerIfNeeded()
        #if os(iOS)
        GradelyFont.applyUIKitAppearance()
        #elseif os(macOS)
        ChristmasSeason.applySystemAccent()
        #endif
        GradeyFirebaseConfiguration.configureIfNeeded()
        RevenueCatConfiguration.configureIfNeeded()
        IntercomConfiguration.configureIfNeeded()
        Self.resetLanguageForUITestsIfNeeded()
        Self.attestAgeForUITestsIfNeeded()
        Self.seedPrivacyPolicyConsentForUITestsIfNeeded()
        let store = AppLanguageStore.shared
        store.prepareAtLaunch()
        _languageStore = State(initialValue: store)
        let environment = AppEnvironment.current()
        self.environment = environment
        // Installed here, not in a view: a silent push can launch Gradey in
        // the background, with no window.
        SchoolSignInRearm.shared.install { [environment] in
            await environment.schoolPasskeyRepository.armIfNeeded(
                session: try? environment.repository.currentStoredSession(),
                force: true
            )
        }
        let service = GradeyIntentService(environment: environment)
        self.siriService = service
        self.siriDiscovery = GradeySiriDiscoveryCoordinator(service: service)
        AppDependencyManager.shared.add(dependency: environment)
        AppDependencyManager.shared.add(dependency: service)
        GradeyAppShortcuts.updateAppShortcutParameters()
        siriDiscovery.start()
    }

    var body: some Scene {
        #if os(macOS)
        // One unique window: the Window menu can always bring it back, and
        // ⌘N is free for a new planner item.
        Window(Text(verbatim: "Gradey"), id: "main") {
            ContentView(environment: environment, siriService: siriService)
                .frame(minWidth: 880, minHeight: 600)
                .appLanguage(languageStore)
                .font(.gradely(.body))
                .foregroundStyle(Color.gradelyLabel)
        }
        .defaultSize(width: 1040, height: 720)
        .windowResizability(.contentMinSize)
        // Also open it when macOS launches Gradey without bringing it forward.
        .defaultLaunchBehavior(.presented)
        .commands {
            GradeyMacCommands()
            CommandGroup(replacing: .help) {
                Button("legal.privacyPolicy") {
                    AppLinks.open(AppLinks.privacyPolicyURL)
                }
                Button("legal.termsOfUse") {
                    AppLinks.open(AppLinks.termsOfUseURL)
                }
            }
        }

        // Gradey Recap on the Mac: a window shaped like the phone story, so
        // the main window stays in view. It only opens from a recap.
        Window(Text(verbatim: "Gradey Recap"), id: RecapWindowModel.windowID) {
            RecapWindowContent(store: environment.schoolSnapshotStore.recapStore)
                .appLanguage(languageStore)
                .font(.gradely(.body))
        }
        .windowStyle(.hiddenTitleBar)
        .windowResizability(.contentSize)
        .defaultSize(width: 420, height: 760)
        .defaultLaunchBehavior(.suppressed)
        .restorationBehavior(.disabled)
        .commandsRemoved()

        Settings {
            MacSettingsWindow()
                .appLanguage(languageStore)
                .font(.gradely(.body))
                .foregroundStyle(Color.gradelyLabel)
                .environment(\.gradeySiriService, siriService)
        }
        #else
        WindowGroup {
            ContentView(environment: environment, siriService: siriService)
                .appLanguage(languageStore)
                .font(.gradely(.body))
        }
        #endif
    }
}

private extension View {
    func appLanguage(_ store: AppLanguageStore) -> some View {
        environment(\.locale, store.locale)
            .environment(store)
    }
}

private extension GradelyApp {
    static func resetLanguageForUITestsIfNeeded() {
        let arguments = ProcessInfo.processInfo.arguments
        guard arguments.contains("-uiTestingMockAPI") else { return }
        if !arguments.contains("-settings.appLanguage") {
            UserDefaults.standard.set(
                AppLanguage.system.rawValue,
                forKey: AppLanguageStore.storageKey
            )
        }
    }

    /// UI tests must not meet the policy sheet unless they ask for it —
    /// otherwise every existing signed-in test launches behind it.
    static func seedPrivacyPolicyConsentForUITestsIfNeeded() {
        let arguments = ProcessInfo.processInfo.arguments
        guard arguments.contains("-uiTestingMockAPI") else { return }
        let store = PrivacyPolicyConsentStore.shared
        if arguments.contains(PrivacyPolicyConsentStore.uiTestingShowArgument) {
            store.clear()
            return
        }
        store.accept()
    }

    static func attestAgeForUITestsIfNeeded() {
        let arguments = ProcessInfo.processInfo.arguments
        guard arguments.contains("-uiTestingMockAPI") else { return }
        if arguments.contains(AgeAttestationStore.uiTestingShowArgument) {
            UserDefaults.standard.removeObject(forKey: AgeAttestationStore.storageKey)
            return
        }
        UserDefaults.standard.set(
            AgeAttestationKind.sixteenOrOlder.rawValue,
            forKey: AgeAttestationStore.storageKey
        )
    }
}
