import SwiftUI
import CoreSpotlight

enum AppTab: Hashable, CaseIterable, Identifiable {
    case today
    case subjects
    case absence
    case timetable
    case stravaCZ

    var id: Self { self }
}

/// A menu-bar refresh aimed at one tab (Mac ⌘R).
private struct RefreshCommand {
    let tab: AppTab
    let id = UUID()
}

struct ContentView: View {
    private let repository: SchoolRepository
    private let siriService: GradeyIntentService
    private let schoolSnapshotStore: SchoolSnapshotStore
    private let stravaCZRepository: StravaCZRepository
    private let vavruska: VavruskaViewModel
    private let friends: FriendsViewModel
    private let schoolDirectoryProvider: any SchoolDirectoryProviding
    private let supportTipProvider: any SupportTipProviding
    private let watchSyncService: (any WatchSyncing)?
    private let gradeyAIClient: any GradeyAIClient
    private let gradeyAIContextBuilder: any GradeyAIContextBuilding
    private let gradeyAuthClient: any GradeyAuthClient
    private let linkedAccountRepository: LinkedAccountRepository
    private let linkedWebDeviceRepository: LinkedWebDeviceRepository
    private let schoolPasskeyRepository: SchoolPasskeyRepository
    private let historyRepository: GradeyHistoryRepository
    private let devicePushTokenClient: any DevicePushTokenClient
    private let notificationSettingsStore: MarkNotificationSettingsStore
    private let notificationAuthorizer: any NotificationAuthorizing
    private let onboardingProgressStore: OnboardingProgressStore
    private let skipsOnboarding: Bool
    @AppStorage(OnboardingProgressStore.completionKey) private var hasCompletedOnboardingV2 = false
    @AppStorage("settings.showMealsTab") private var showMealsTab = true
    @Bindable private var languageStore = AppLanguageStore.shared
    @State private var ageAttestationStore = AgeAttestationStore.shared
    @State private var privacyPolicyStore = PrivacyPolicyConsentStore.shared
    @State private var appViewModel: AppViewModel
    @State private var plannerStore: PlannerStore
    @State private var gradeyAIViewModel: GradeyAIViewModel
    @State private var onboardingJourney: OnboardingJourney?
    @State private var plannerTarget: PlannerNavigationTarget?
    @State private var isVavruskaPresented = false
    @State private var recapPeriod: RecapPeriod?
    @AppStorage(ReleaseHighlights.seenKey) private var hasSeenHighlights = false
    @State private var isShowingHighlights = false
    @State private var pendingHighlightsURL: URL?
    @State private var openSettingsAfterHighlights = false
    @State private var highlightsDestination: SettingsDestination?
    @State private var finishedBootstrap = false
    @State private var isAccountHubPresented = false
    @State private var pendingWebPairingPayload: QRPairingPayload?
    /// The Settings page to open with, e.g. Gradey Club from an invite link.
    @State private var pendingSettingsDestination: SettingsDestination?
    @State private var siriSubjectID: String?
    @State private var siriSubjectRequestID: UUID?
    @State private var schoolRouteRequestID = UUID()
    @State private var siriLessonTarget: GradeySiriDestination?
    @State private var siriRouteError: String?
    @State private var notificationRouter = SchoolNotificationRouter.shared
    @AppStorage(PlannerNotificationScheduler.enabledKey) private var plannerRemindersEnabled = false
    @AppStorage(ChristmasSeason.overrideKey) private var christmasOverride = ChristmasSeason.Override.auto.rawValue
    /// Mirrors `ChristmasSeason.isActive`, so the tabs repaint when the
    /// season starts or ends while the app is open.
    @State private var isChristmas = ChristmasSeason.isActive
    private let plannerNotificationScheduler = PlannerNotificationScheduler()
    @State private var isGradeyAIPresented = false
    @State private var waitingForAIDismissal = false
    @State private var waitingForPolicyDismissal = false
    @State private var selectedTab: AppTab = .today
    @State private var schoolAccountRevision = UUID()
    @State private var isOnboardingForced = false
    @State private var refreshCommand: RefreshCommand?
    @State private var isNewPlannerItemPresented = false
    @Environment(\.scenePhase) private var scenePhase
    #if os(macOS)
    @Environment(\.openSettings) private var openSettings
    @State private var macSettingsRegistrationToken = UUID()
    #endif

    init(
        environment: AppEnvironment? = nil,
        siriService: GradeyIntentService? = nil,
        skipsOnboarding: Bool = ProcessInfo.processInfo.arguments.contains("-uiTestingMockAPI")
            && !ProcessInfo.processInfo.arguments.contains("-uiTestingShowOnboarding")
            && !ProcessInfo.processInfo.arguments.contains("-uiTestingShowUpgradeOnboarding"),
        notificationAuthorizer: (any NotificationAuthorizing)? = nil
    ) {
        let arguments = ProcessInfo.processInfo.arguments
        let defaults = UserDefaults.standard
        let progressStore = OnboardingProgressStore(userDefaults: defaults)
        if arguments.contains("-uiTestingResetOnboarding") {
            defaults.removeObject(forKey: OnboardingProgressStore.legacyCompletionKey)
            defaults.removeObject(forKey: OnboardingProgressStore.completionKey)
            progressStore.clear()
        }
        if arguments.contains("-uiTestingShowUpgradeOnboarding") {
            defaults.set(true, forKey: OnboardingProgressStore.legacyCompletionKey)
            defaults.removeObject(forKey: OnboardingProgressStore.completionKey)
            progressStore.clear()
        }
        if arguments.contains("-uiTestingRestoreMealsTab") {
            defaults.set(true, forKey: "settings.showMealsTab")
        }
        if arguments.contains(GradeyDebugModeStore.launchArgument) {
            defaults.set(true, forKey: GradeyDebugModeStore.storageKey)
        }

        let environment = environment ?? AppEnvironment.current()
        repository = environment.repository
        self.siriService = siriService ?? GradeyIntentService(environment: environment)
        schoolSnapshotStore = environment.schoolSnapshotStore
        _plannerStore = State(initialValue: environment.makePlannerStore())
        stravaCZRepository = environment.stravaCZRepository
        vavruska = environment.vavruskaViewModel
        friends = environment.friendsViewModel
        schoolDirectoryProvider = environment.schoolDirectoryProvider
        supportTipProvider = environment.supportTipProvider
        watchSyncService = environment.watchSyncService
        gradeyAIClient = environment.gradeyAIClient
        gradeyAIContextBuilder = environment.gradeyAIContextBuilder
        gradeyAuthClient = environment.gradeyAuthClient
        GradeyClubStore.shared.configure(client: environment.gradeyClubClient, authClient: environment.gradeyAuthClient)
        linkedAccountRepository = environment.linkedAccountRepository
        linkedWebDeviceRepository = environment.linkedWebDeviceRepository
        schoolPasskeyRepository = environment.schoolPasskeyRepository
        historyRepository = environment.historyRepository
        devicePushTokenClient = environment.devicePushTokenClient
        notificationSettingsStore = environment.notificationSettingsStore
        onboardingProgressStore = progressStore
        if let notificationAuthorizer {
            self.notificationAuthorizer = notificationAuthorizer
        } else if arguments.contains("-uiTestingMockAPI") {
            let isDenied = arguments.contains("-uiTestingNotificationsDenied")
            let isAlreadyAuthorized = arguments.contains("-uiTestingNotificationsAuthorized")
            self.notificationAuthorizer = MockNotificationAuthorizer(
                status: isAlreadyAuthorized ? .authorized : .notDetermined,
                requestResult: isDenied ? .denied : .authorized
            )
        } else {
            self.notificationAuthorizer = PushRegistrationService.shared
        }
        environment.vavruskaViewModel.notificationAuthorizer = self.notificationAuthorizer
        self.skipsOnboarding = skipsOnboarding
        let hasLegacySchoolSession = (try? environment.repository.bootstrapSession()) != nil
        let resolvedJourney = skipsOnboarding
            ? nil
            : OnboardingRouteResolver.resolve(
                hasCompletedV2: defaults.bool(forKey: OnboardingProgressStore.completionKey),
                hasCompletedV1: defaults.bool(forKey: OnboardingProgressStore.legacyCompletionKey),
                hasLegacySchoolSession: hasLegacySchoolSession,
                progressStore: progressStore
            )
        if ReleaseHighlights.enabled {
            ReleaseHighlights.prepare(atInstall: resolvedJourney == .newUser, defaults: defaults)
        }
        _onboardingJourney = State(initialValue: resolvedJourney)
        _appViewModel = State(initialValue: AppViewModel(
            repository: environment.repository,
            stravaCZRepository: environment.stravaCZRepository,
            vavruska: environment.vavruskaViewModel,
            friends: environment.friendsViewModel,
            gradeyAuthClient: environment.gradeyAuthClient,
            linkedAccountRepository: environment.linkedAccountRepository,
            accountSettingsClient: environment.devicePushTokenClient,
            notificationSettingsStore: environment.notificationSettingsStore,
            guestModeStore: environment.guestModeStore,
            requiresGradeyID: environment.requiresGradeyID
        ))
        _gradeyAIViewModel = State(initialValue: GradeyAIViewModel(
            client: environment.gradeyAIClient,
            contextBuilder: environment.gradeyAIContextBuilder
        ))
    }

    var body: some View {
        Group {
            if !ageAttestationStore.allowsAppUse {
                AgeAttestationView(store: ageAttestationStore)
            } else if shouldShowOnboarding, let onboardingJourney {
                OnboardingView(
                    journey: onboardingJourney,
                    appViewModel: appViewModel,
                    repository: repository,
                    stravaCZRepository: stravaCZRepository,
                    schoolDirectoryProvider: schoolDirectoryProvider,
                    gradeyAuthClient: gradeyAuthClient,
                    linkedAccountRepository: linkedAccountRepository,
                    schoolPasskeyRepository: schoolPasskeyRepository,
                    devicePushTokenClient: devicePushTokenClient,
                    notificationSettingsStore: notificationSettingsStore,
                    notificationAuthorizer: notificationAuthorizer,
                    supportTipProvider: supportTipProvider,
                    progressStore: onboardingProgressStore
                ) {
                    onboardingProgressStore.clear()
                    hasCompletedOnboardingV2 = true
                    // A brand-new install was shown the policy link during
                    // onboarding, so do not immediately re-prompt it. Upgrading
                    // users are the ones the change actually concerns, so they
                    // still get the summary after their migration finishes.
                    if onboardingJourney == .newUser {
                        privacyPolicyStore.accept()
                    }
                    isOnboardingForced = false
                    self.onboardingJourney = nil
                }
            } else {
                switch appViewModel.phase {
                case .checking:
                    SplashView()
                case .signedOut:
                    signedOutView
                case .signedInNeedsSchool:
                    needsSchoolView
                case .signedIn:
                    Group {
                        TabView(selection: $selectedTab) {
                        Tab("Today", image: "TabToday", value: AppTab.today) {
                            TodayView(
                                repository: repository,
                                stravaCZRepository: stravaCZRepository,
                                linkedAccountRepository: linkedAccountRepository,
                                historyRepository: historyRepository,
                                schoolDirectoryProvider: schoolDirectoryProvider,
                                accountSettingsClient: devicePushTokenClient,
                                gradeyAuthClient: gradeyAuthClient,
                                snapshotStore: schoolSnapshotStore,
                                vavruska: vavruska,
                                onOpenGradeyAI: presentGradeyAI,
                                onOpenTimetable: {
                                    selectedTab = .timetable
                                },
                                onOpenMarks: {
                                    selectedTab = .subjects
                                }
                            )
                            .environment(\.gradelyRefreshCommand, refreshID(for: .today))
                        }

                        Tab("subjects.title", image: "TabSubjects", value: AppTab.subjects) {
                            SubjectsView(
                                repository: repository,
                                historyRepository: historyRepository,
                                snapshotStore: schoolSnapshotStore,
                                onOpenGradeyAI: presentGradeyAI,
                                siriSubjectID: siriSubjectID,
                                siriRequestID: siriSubjectRequestID
                            )
                            .environment(\.gradelyRefreshCommand, refreshID(for: .subjects))
                        }

                        Tab("absence.title", image: "TabAbsence", value: AppTab.absence) {
                            AbsenceView(
                                repository: repository,
                                snapshotStore: schoolSnapshotStore,
                                onOpenGradeyAI: presentGradeyAI
                            )
                            .environment(\.gradelyRefreshCommand, refreshID(for: .absence))
                        }

                        Tab("rozvrh.title", image: "TabTimetable", value: AppTab.timetable) {
                            TimetableView(
                                repository: repository,
                                plannerStore: plannerStore,
                                homeworkStore: schoolSnapshotStore.homeworkStore,
                                vavruska: vavruska,
                                friends: friends,
                                onOpenGradeyAI: presentGradeyAI,
                                siriTarget: siriLessonTarget
                            )
                            .environment(\.gradelyRefreshCommand, refreshID(for: .timetable))
                        }

                        if showMealsTab {
                            Tab("stravacz.title", image: "TabMeals", value: AppTab.stravaCZ) {
                                StravaCZView(
                                    repository: stravaCZRepository,
                                    linkedAccountRepository: linkedAccountRepository,
                                    onOpenGradeyAI: presentGradeyAI
                                )
                                .environment(\.gradelyRefreshCommand, refreshID(for: .stravaCZ))
                            }
                        }
                    }
                    #if os(iOS)
                    // Settings hangs off the tab view, not the toolbar button:
                    // folding or rotating rebuilds the toolbar, and a sheet on
                    // the button would close with it.
                    .sheet(isPresented: $isAccountHubPresented) {
                        accountHub()
                            .presentationSizing(.page)
                    }
                    .environment(\.gradelyOpenAccountHub, OpenAccountHubAction { isAccountHubPresented = true })
                    #endif
                    .environment(\.gradeyOpenRecap, OpenRecapAction { recapPeriod = $0 })
                    .id(schoolAccountRevision)
                    .id(isChristmas)
                    .tint(Brand.primary)
                    .gradelySidebarAdaptable()
                    #if os(macOS)
                    // No hard-edged band under the toolbar: content fades out
                    // under it the way it does on iOS.
                    .toolbarBackgroundVisibility(.hidden, for: .windowToolbar)
                    .windowToolbarFullScreenVisibility(.onHover)
                    .scrollEdgeEffectStyle(.soft, for: .top)
                    .focusedSceneValue(\.macWindowActions, macWindowActions)
                    .sheet(isPresented: $isNewPlannerItemPresented) {
                        PlannerItemEditorView(
                            item: PlannerItem(),
                            store: plannerStore,
                            resolver: PlannerLessonResolver(repository: repository)
                        )
                    }
                    #endif
                    }
                    #if os(macOS)
                    .onAppear {
                        MacSettingsBridge.shared.register(token: macSettingsRegistrationToken) {
                            AnyView(accountHub())
                        }
                    }
                    .onDisappear {
                        MacSettingsBridge.shared.unregister(token: macSettingsRegistrationToken)
                    }
                    #endif
                }
            }
        }
        .task {
            await plannerStore.activate()
            watchSyncService?.start()
            #if !os(macOS)
            watchSyncService?.configureAIRelay(
                client: gradeyAIClient,
                contextBuilder: gradeyAIContextBuilder,
                supportProvider: supportTipProvider
            )
            await publishWatchSupportTier()
            #endif
            PushRegistrationService.shared.configure(
                client: devicePushTokenClient,
                authClient: gradeyAuthClient
            )
            await appViewModel.bootstrap()
            #if DEBUG && os(iOS)
            if ProcessInfo.processInfo.arguments.contains("-uiTestingMockAPI"),
               let page = UserDefaults.standard.string(forKey: "uiTestingSettings") {
                if page == "pairing",
                   let url = URL(string: "gradey://pair?v=1&c=00000000-0000-4000-8000-000000000001&t=mock-pairing-request-for-ui-tests") {
                    receiveURL(url)
                } else {
                    pendingSettingsDestination = SettingsDestination(rawValue: page)
                    isAccountHubPresented = true
                }
            }
            #endif
            await consumeNotificationRoute()
            await reconcilePlannerReminders()
            vavruska.reloadFromStorage()
            await vavruska.reconcileNotifications()
            resumeOnboardingIfSessionIsIncomplete()
            finishedBootstrap = true
            await PushRegistrationService.shared.refreshRegistrationIfAuthorized()
            await preloadGradeyAIIfNeeded()
        }
        .task { await SeasonalAppIcon.apply() }
        .task(id: canPresentHighlights) {
            guard canPresentHighlights else { return }
            // Let launch URLs, policy dismissal and pending notification routes win.
            do { try await Task.sleep(for: .milliseconds(500)) } catch { return }
            guard canPresentHighlights else { return }
            isShowingHighlights = true
        }
        .sheet(isPresented: $isShowingHighlights, onDismiss: highlightsDismissed) {
            ReleaseHighlightsView(
                isGuest: appViewModel.isGuestMode,
                passkeys: schoolPasskeyRepository,
                supportsPasskeys: (try? repository.currentStoredSession())?.provider == .bakalari
            ) { destination in
                highlightsDestination = destination
                openSettingsAfterHighlights = true
                isShowingHighlights = false
            }
            .onAppear { hasSeenHighlights = true }
        }
        .modifier(GradeyClubLifecycle(
            accountID: canRefreshClub ? appViewModel.gradeyAccount?.id : nil,
            isAccountHubPresented: isAccountHubPresented,
            onAccountHubClosed: {
                pendingSettingsDestination = nil
                pendingWebPairingPayload = nil
            }
        ))
        .gradeyClubCelebrations(isActive: canShowClubCelebration)
        .onChange(of: christmasOverride) { refreshChristmasSeason() }
        .onChange(of: scenePhase) { _, phase in
            if phase == .active {
                refreshChristmasSeason()
                Task {
                    schoolSnapshotStore.activateCurrentScope()
                    await plannerStore.activate()
                    await schoolSnapshotStore.refresh()
                    await reconcilePlannerReminders()
                    await vavruska.refreshIfNeeded()
                    await checkInSchoolPasskeys()
                }
            }
            #if !os(macOS)
            if phase == .active {
                Task { await publishWatchSupportTier() }
            }
            #endif
        }
        .onChange(of: appViewModel.phase) {
            resumeOnboardingIfSessionIsIncomplete()
            if appViewModel.phase == .signedIn {
                selectedTab = .today
                Task {
                    await checkInSchoolPasskeys()
                    await consumeNotificationRoute()
                    await reconcilePlannerReminders()
                    vavruska.reloadFromStorage()
                    await vavruska.reconcileNotifications()
                    await preloadGradeyAIIfNeeded()
                }
            } else {
                schoolSnapshotStore.invalidateSession()
                Task {
                    await plannerNotificationScheduler.cancelAll()
                    await vavruska.cancelNotifications()
                }
                isShowingHighlights = false
                isGradeyAIPresented = false
                plannerTarget = nil
                isVavruskaPresented = false
                recapPeriod = nil
                #if os(macOS)
                RecapWindowModel.shared.close()
                #endif
                siriSubjectID = nil
                siriLessonTarget = nil
                gradeyAIViewModel.reset()
            }
        }
        .onChange(of: schoolSnapshotStore.scope) {
            siriSubjectID = nil
            siriLessonTarget = nil
        }
        .onChange(of: plannerStore.items) { Task { await reconcilePlannerReminders() } }
        .onChange(of: schoolSnapshotStore.homeworkStore.items) { Task { await reconcilePlannerReminders() } }
        .onChange(of: plannerRemindersEnabled) { Task { await reconcilePlannerReminders() } }
        .onChange(of: notificationSettingsStore.preferences) { Task { await reconcilePlannerReminders() } }
        .onChange(of: notificationRouter.pendingURL) { Task { await consumeNotificationRoute() } }
        .onChange(of: shouldShowOnboarding) { Task { await consumeNotificationRoute() } }
        .onChange(of: shouldShowPrivacyPolicyUpdate) { Task { await consumeNotificationRoute() } }
        .onChange(of: ageAttestationStore.allowsAppUse) { Task { await consumeNotificationRoute() } }
        .onChange(of: showMealsTab) { _, isVisible in
            if !isVisible, selectedTab == .stravaCZ {
                selectedTab = .today
            }
        }
        .onOpenURL { url in
            receiveURL(url)
        }
        .onContinueUserActivity(CSSearchableItemActionType) { activity in
            guard let value = activity.userInfo?[CSSearchableItemActivityIdentifier] as? String,
                  let identifier = GradeySiriID(value) else { return }
            Task { await handleOpenURL(identifier.url) }
        }
        .onReceive(NotificationCenter.default.publisher(for: .gradelySchoolAccountDidChange)) { _ in
            schoolSnapshotStore.activateCurrentScope()
            isGradeyAIPresented = false
            plannerTarget = nil
            recapPeriod = nil
            #if os(macOS)
            RecapWindowModel.shared.close()
            #endif
            gradeyAIViewModel.reset()
            selectedTab = .today
            schoolAccountRevision = UUID()
            siriSubjectID = nil
            siriLessonTarget = nil
            Task { await reconcilePlannerReminders() }
            Task { await preloadGradeyAIIfNeeded() }
        }
        .sheet(isPresented: $isGradeyAIPresented, onDismiss: {
            gradeyAIViewModel.stop()
            waitingForAIDismissal = false
            Task { await consumeNotificationRoute() }
        }) {
            GradeyAIView(
                viewModel: gradeyAIViewModel,
                supportTipProvider: supportTipProvider,
                isSignedIn: appViewModel.gradeyAccount != nil,
                isGuestMode: appViewModel.isGuestMode,
                authClient: gradeyAuthClient,
                onGuestSignedIn: {
                    await appViewModel.markGradeySignedIn()
                }
            )
        }
        .sheet(item: $plannerTarget) { target in
            NavigationStack {
                PlannerView(store: plannerStore, resolver: PlannerLessonResolver(repository: repository),
                            homework: schoolSnapshotStore.homeworkStore,
                            focusedDay: target.day, initialItemID: target.itemID)
            }
            .gradelyMacSheetSize(minWidth: 520, idealWidth: 600, minHeight: 520, idealHeight: 640)
        }
        .sheet(isPresented: $isVavruskaPresented) {
            NavigationStack {
                VavruskaView(viewModel: vavruska)
                    .gradelyModalDismissButton { isVavruskaPresented = false }
            }
            .gradelyMacSheetSize(minWidth: 520, idealWidth: 600, minHeight: 560, idealHeight: 720)
        }
        .recapStory(item: $recapPeriod, store: schoolSnapshotStore.recapStore)
        .privacyPolicyUpdate(isPresented: shouldShowPrivacyPolicyUpdate, onDismiss: {
            waitingForPolicyDismissal = false
            Task { await consumeNotificationRoute() }
        }) {
            waitingForPolicyDismissal = true
            privacyPolicyStore.accept()
        }
        .environment(\.requestGradeyAIAction) { action, subjectID, eventID in
            guard GradeyAIAvailability.isEnabled else { return }
            Task {
                let expectedGeneration = repository.sessionGeneration
                isGradeyAIPresented = true
                await gradeyAIViewModel.selectAction(action, subjectID: subjectID, eventID: eventID)
                guard repository.sessionGeneration == expectedGeneration else { return }
            }
        }
        .alert(AppL10n.string("error.title"), isPresented: Binding(get: { siriRouteError != nil }, set: { if !$0 { siriRouteError = nil } })) {
            Button("action.done") { siriRouteError = nil }
        } message: { Text(siriRouteError ?? "") }
        .environment(\.gradeySiriService, siriService)
        .environment(\.locale, languageStore.locale)
    }

    /// Never stacks on the age gate or onboarding — both are root branches
    /// rather than overlays, so this waits until the app proper is on screen.
    private var shouldShowPrivacyPolicyUpdate: Bool {
        ageAttestationStore.allowsAppUse
            && !shouldShowOnboarding
            && privacyPolicyStore.needsAcknowledgement
    }

    private var shouldShowOnboarding: Bool {
        (!skipsOnboarding || isOnboardingForced)
            && !hasCompletedOnboardingV2
            && onboardingJourney != nil
    }

    @ViewBuilder
    private var signedOutView: some View {
        if appViewModel.usesGradeyIDGate {
            SplashView()
        } else {
            LoginView(repository: repository, schoolDirectoryProvider: schoolDirectoryProvider) {
                appViewModel.markSignedIn()
            }
        }
    }

    @ViewBuilder
    private var needsSchoolView: some View {
        LoginView(
            repository: repository,
            schoolDirectoryProvider: schoolDirectoryProvider,
            onBackFromSchool: appViewModel.usesGradeyIDGate
                ? {
                    Task {
                        await appViewModel.signOut()
                        resumeOnboardingIfSessionIsIncomplete()
                    }
                }
                : nil
        ) {
            Task { await finishSchoolReconnect() }
        }
    }

    private func accountHub() -> some View {
        GradeyAccountHubView(
            account: appViewModel.gradeyAccount,
            isGuestMode: appViewModel.isGuestMode,
            repository: repository,
            stravaCZRepository: stravaCZRepository,
            vavruska: vavruska,
            friends: friends,
            schoolDirectoryProvider: schoolDirectoryProvider,
            linkedAccountRepository: linkedAccountRepository,
            linkedWebDeviceRepository: linkedWebDeviceRepository,
            schoolPasskeyRepository: schoolPasskeyRepository,
            notificationClient: devicePushTokenClient,
            authClient: gradeyAuthClient,
            preferencesStore: notificationSettingsStore,
            supportTipProvider: supportTipProvider,
            notificationAuthorizer: notificationAuthorizer,
            onSchoolLinked: {
                appViewModel.markSignedIn()
            },
            onSignedOut: {
                Task {
                    if appViewModel.isGuestMode {
                        await appViewModel.signOutOfSchool()
                    } else {
                        await appViewModel.signOut()
                        resumeOnboardingIfSessionIsIncomplete()
                    }
                }
            },
            onLeaveGuestMode: {
                appViewModel.leaveGuestMode()
            },
            onAccountUpdated: { account in
                appViewModel.updateGradeyAccount(account)
            },
            onRestartOnboarding: { journey in
                restartOnboarding(journey)
            },
            onDebugSignOut: {
                Task {
                    await appViewModel.signOut()
                    gradeyAIViewModel.reset()
                }
            },
            onDebugClearCache: {
                appViewModel.clearLocalCaches()
                gradeyAIViewModel.reset()
                schoolAccountRevision = UUID()
            Task { await reconcilePlannerReminders() }
            },
            onDebugResetAsNewUser: {
                Task {
                    await appViewModel.resetAsNewUser()
                    gradeyAIViewModel.reset()
                    schoolAccountRevision = UUID()
            Task { await reconcilePlannerReminders() }
                    restartOnboarding(.newUser)
                }
            },
            recapStore: schoolSnapshotStore.recapStore,
            initialPairingPayload: pendingWebPairingPayload,
            onConsumedPairingPayload: {
                pendingWebPairingPayload = nil
            },
            initialDestination: pendingSettingsDestination
        )
        .id(appViewModel.gradeyAccount?.id)
    }

    private var canPresentHighlights: Bool {
        finishedBootstrap && ReleaseHighlights.enabled && !hasSeenHighlights
            && scenePhase == .active && canShowClubCelebration
            && selectedTab == .today && notificationRouter.pendingURL == nil
            && plannerTarget == nil && !isVavruskaPresented && !isNewPlannerItemPresented
            && pendingWebPairingPayload == nil && siriRouteError == nil
            && GradeyClubStore.shared.pendingCelebration == nil
    }

    private func highlightsDismissed() {
        defer {
            openSettingsAfterHighlights = false
            highlightsDestination = nil
        }
        if let url = pendingHighlightsURL {
            pendingHighlightsURL = nil
            receiveURL(url)
        } else if let url = notificationRouter.pendingURL {
            Task { await handleOpenURL(url) }
        } else if openSettingsAfterHighlights, canHandleSchoolRoutes {
            #if os(iOS)
            pendingSettingsDestination = highlightsDestination
            isAccountHubPresented = true
            #else
            openSettings()
            #endif
        }
    }

    private func receiveURL(_ url: URL) {
        if GradeyClub.isClubURL(url), !GradeyClub.isLaunched { return }
        if isShowingHighlights, QRPairingPayload(url: url) != nil || GradeyClub.isClubURL(url) {
            pendingHighlightsURL = url
            isShowingHighlights = false
            return
        }
        if let pairing = QRPairingPayload(url: url) {
            #if os(iOS)
            pendingSettingsDestination = .linkedDevices
            pendingWebPairingPayload = pairing
            isAccountHubPresented = true
            #elseif os(macOS)
            MacSettingsBridge.shared.requestedDestination = .linkedDevices
            MacSettingsBridge.shared.requestedPairingPayload = pairing
            openSettings()
            #endif
            return
        }
        if GradeyClub.isClubURL(url) {
            openClubInvite(url)
            return
        }
        Task { await handleOpenURL(url) }
    }

    /// `gradey://club/K7MPQ2` from an invite page: keeps the friend's code
    /// and, once Gradey is set up, opens Gradey Club where it's used. Before
    /// that, the last setup step uses it.
    private func openClubInvite(_ url: URL) {
        if let code = GradeyClub.code(from: url) {
            GradeyClubStore.shared.rememberInvite(code: code)
        }
        guard GradeyClubStore.shared.isVisible, canRefreshClub else { return }
        Task { await GradeyClubStore.shared.refresh(force: true) }
        #if os(iOS)
        pendingSettingsDestination = .club
        isAccountHubPresented = true
        #elseif os(macOS)
        MacSettingsBridge.shared.requestedDestination = .club
        openSettings()
        #endif
    }

    private func handleOpenURL(_ url: URL) async {
        guard SchoolNotificationRouting.isSupported(url) else { return }
        let requestID = UUID()
        schoolRouteRequestID = requestID
        notificationRouter.pendingURL = url
        if isShowingHighlights {
            isShowingHighlights = false
            return
        }
        if isGradeyAIPresented {
            waitingForAIDismissal = true
            isGradeyAIPresented = false
            return // Resume after the sheet's dismissal animation completes.
        }
        guard canHandleSchoolRoutes else { return }
        _ = notificationRouter.takePendingURL(ifReady: true)

        // A Club notification opens Gradey Club.
        if GradeyClub.isClubURL(url) {
            openClubInvite(url)
            return
        }

        if let identifier = GradeySiriID.from(url: url) {
            do {
                let destination = try await siriService.resolveDestination(identifier.value)
                try siriService.validateDestination(destination)
                guard canHandleSchoolRoutes, schoolRouteRequestID == requestID else { return }
                if let subjectID = destination.subjectID {
                    siriSubjectID = subjectID
                    siriSubjectRequestID = destination.requestID
                    selectedTab = .subjects
                } else if destination.lesson != nil {
                    siriLessonTarget = destination
                    selectedTab = .timetable
                } else if let itemID = destination.plannerItemID {
                    selectedTab = .today
                    plannerTarget = PlannerNavigationTarget(url: URL(string: "gradey://planner/item/\(itemID.uuidString)")!)
                }
            } catch { if schoolRouteRequestID == requestID { siriRouteError = error.localizedDescription } }
        } else if let target = PlannerNavigationTarget(url: url) {
            selectedTab = .today
            plannerTarget = target
        } else if url.host == "marks"
            || url.host == "subjects"
            || url.path == "/marks"
            || url.path == "/subjects" {
            selectedTab = .subjects
        } else if url.host == "timetable" || url.path == "/timetable" {
            selectedTab = .timetable
        } else if url.host == "vavruska" || url.path == "/vavruska" {
            selectedTab = .today
            isVavruskaPresented = vavruska.isEnabled
        }
    }

    /// Keeps the passkey's waiting school sign-in alive and, on a device with
    /// the school password, parks a new one when the last was used. Throttled inside.
    private func checkInSchoolPasskeys() async {
        guard appViewModel.phase == .signedIn, !appViewModel.isGuestMode else { return }
        await schoolPasskeyRepository.refreshOnOpen(session: try? repository.currentStoredSession())
    }

    private func consumeNotificationRoute() async {
        guard let url = notificationRouter.pendingURL else { return }
        await handleOpenURL(url)
    }

    /// Club celebrations wait for the main screen: not over setup, a policy
    /// update, Settings (where the Club page shows its own), Recap or AI.
    private var canRefreshClub: Bool {
        GradeyClub.isLaunched && appViewModel.phase == .signedIn && !appViewModel.isGuestMode
            && ageAttestationStore.allowsAppUse && !shouldShowOnboarding
            && !shouldShowPrivacyPolicyUpdate && !waitingForPolicyDismissal
    }

    private var canShowClubCelebration: Bool {
        canHandleSchoolRoutes && !isAccountHubPresented && recapPeriod == nil && !isShowingHighlights
            && !GradeyClubStore.shared.isClubPageVisible
    }

    private var canHandleSchoolRoutes: Bool {
        appViewModel.phase == .signedIn && ageAttestationStore.allowsAppUse
            && !shouldShowOnboarding && !shouldShowPrivacyPolicyUpdate
            && !isGradeyAIPresented && !waitingForAIDismissal && !waitingForPolicyDismissal
    }

    private func reconcilePlannerReminders() async {
        guard appViewModel.phase == .signedIn else { await plannerNotificationScheduler.cancelAll(); return }
        schoolSnapshotStore.activateCurrentScope()
        await plannerNotificationScheduler.reconcile(items: plannerStore.items, scope: schoolSnapshotStore.scope,
                                                      homework: schoolSnapshotStore.homeworkStore.upcomingEvents(),
                                                      preferences: notificationSettingsStore.preferences)
    }

    private func presentGradeyAI() {
        guard GradeyAIAvailability.isEnabled else { return }
        isGradeyAIPresented = true
    }

    private func refreshID(for tab: AppTab) -> UUID? {
        refreshCommand?.tab == tab ? refreshCommand?.id : nil
    }

    #if os(macOS)
    private var macWindowActions: MacWindowActions {
        MacWindowActions(
            selectedTab: selectedTab,
            showsMeals: showMealsTab,
            selectTab: { selectedTab = $0 },
            refresh: { refreshCommand = RefreshCommand(tab: selectedTab) },
            newPlannerItem: { isNewPlannerItemPresented = true },
            openGradeyAI: presentGradeyAI,
            openRecap: schoolSnapshotStore.recapStore.periods.first.map { latest in { recapPeriod = latest } }
        )
    }
    #endif

    private func preloadGradeyAIIfNeeded() async {
        guard GradeyAIAvailability.isEnabled, appViewModel.phase == .signedIn, !appViewModel.isGuestMode else { return }
        async let bootstrap: Void = gradeyAIViewModel.bootstrap()
        async let entitlement = supportTipProvider.currentEntitlement()
        _ = await bootstrap
        let tier = await entitlement
        gradeyAIViewModel.applySupportTier(tier.tier, catalogLoaded: false)
    }

    #if !os(macOS)
    private func publishWatchSupportTier() async {
        let entitlement = await supportTipProvider.currentEntitlement()
        watchSyncService?.update(supportTier: WatchPayloadBuilder.supportTier(from: entitlement))
    }
    #endif

    private func finishSchoolReconnect() async {
        if appViewModel.gradeyAccount != nil, let session = try? repository.bootstrapSession() {
            let user = await repository.loadUser()
            if let account = try? await linkedAccountRepository.linkCurrentSchoolAccount(
                session: session,
                user: user
            ) {
                try? repository.associateCurrentSession(with: account)
            }
        }
        appViewModel.markSignedIn()
    }

    /// Checks the Christmas season again (it starts on 29 Nov and ends after
    /// 24 Dec, and the debug panel can force it) and swaps the app icon.
    private func refreshChristmasSeason() {
        ChristmasSeason.refresh()
        isChristmas = ChristmasSeason.isActive
        Task { await SeasonalAppIcon.apply() }
    }

    private func resumeOnboardingIfSessionIsIncomplete() {
        guard appViewModel.usesGradeyIDGate, appViewModel.phase == .signedOut else { return }
        if shouldShowOnboarding {
            return
        }

        restartOnboarding(.newUser, at: .account)
    }

    private func restartOnboarding(_ journey: OnboardingJourney, at step: OnboardingStep? = nil) {
        let controller = OnboardingRestartController(progressStore: onboardingProgressStore)
        hasCompletedOnboardingV2 = false
        isOnboardingForced = true
        onboardingJourney = controller.restart(journey, at: step)
    }
}

private struct SplashView: View {
    var body: some View {
        ZStack {
            AuroraBackground()

            VStack(spacing: Spacing.xl) {
                Image("GradeyLogo")
                    .renderingMode(.template)
                    .resizable()
                    .scaledToFit()
                    .frame(width: 220)
                    .foregroundStyle(.primary)
                    .accessibilityHidden(true)

                ProgressView()
                    .controlSize(.large)
                    .tint(Brand.primary)
                    .accessibilityIdentifier("bootstrapProgress")
            }
            .padding(.horizontal, Spacing.xxl)
        }
    }
}

#Preview("Signed out") {
    ContentView(
        environment: AppEnvironment(
            repository: SchoolRepository(
                client: MockBakalariClient(),
                sessionStore: InMemorySessionStore(),
                marksCache: InMemoryMarksCache()
            ),
            schoolDirectoryProvider: MockSchoolDirectoryProvider(refreshResult: PreviewData.schoolDirectorySchools)
        )
    )
}

#Preview("Signed in") {
    ContentView(
        environment: AppEnvironment(
            repository: SchoolRepository(
                client: MockBakalariClient(),
                sessionStore: InMemorySessionStore(session: PreviewData.expiredSession),
                marksCache: InMemoryMarksCache(cachedMarks: CachedMarks(marksResponse: PreviewData.marksResponse, cachedAt: Date()))
            ),
            schoolDirectoryProvider: MockSchoolDirectoryProvider(refreshResult: PreviewData.schoolDirectorySchools)
        )
    )
}

/// Keeps Gradey Club current: loads it when a Gradey ID signs in (and clears
/// the perks on sign-out), checks again when the app comes back, and forgets
/// the page Settings was opened at once it closes.
private struct GradeyClubLifecycle: ViewModifier {
    let accountID: String?
    let isAccountHubPresented: Bool
    let onAccountHubClosed: () -> Void

    @Environment(\.scenePhase) private var scenePhase

    func body(content: Content) -> some View {
        content
            .task(id: accountID) {
                guard accountID != nil else { return }
                await GradeyClubStore.shared.refresh(force: true)
            }
            .onChange(of: scenePhase) { _, phase in
                guard phase == .active, accountID != nil else { return }
                Task { await GradeyClubStore.shared.refresh() }
            }
            .onChange(of: isAccountHubPresented) { _, isPresented in
                if !isPresented { onAccountHubClosed() }
            }
    }
}
