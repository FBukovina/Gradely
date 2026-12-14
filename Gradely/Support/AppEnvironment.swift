import Foundation

@MainActor final class AppEnvironment {
    let repository: SchoolRepository
    let schoolSnapshotStore: SchoolSnapshotStore
    let stravaCZRepository: StravaCZRepository
    let vavruskaViewModel: VavruskaViewModel
    let friendsViewModel: FriendsViewModel
    let schoolDirectoryProvider: any SchoolDirectoryProviding
    let supportTipProvider: any SupportTipProviding
    let watchSyncService: (any WatchSyncing)?
    let gradeyAuthClient: any GradeyAuthClient
    let gradeyClubClient: any GradeyClubClient
    let linkedAccountRepository: LinkedAccountRepository
    let linkedWebDeviceRepository: LinkedWebDeviceRepository
    let schoolPasskeyRepository: SchoolPasskeyRepository
    let historyRepository: GradeyHistoryRepository
    let gradeyAIClient: any GradeyAIClient
    let gradeyAIContextBuilder: any GradeyAIContextBuilding
    let devicePushTokenClient: any DevicePushTokenClient
    let notificationSettingsStore: MarkNotificationSettingsStore
    let guestModeStore: any GradeyGuestModeStoring
    let requiresGradeyID: Bool
    let makePlannerStore: @MainActor () -> PlannerStore

    init(
        repository: SchoolRepository,
        stravaCZRepository: StravaCZRepository? = nil,
        vavruskaRepository: VavruskaRepository? = nil,
        friendRepository: FriendRepository? = nil,
        schoolDirectoryProvider: any SchoolDirectoryProviding,
        supportTipProvider: (any SupportTipProviding)? = nil,
        watchSyncService: (any WatchSyncing)? = nil,
        gradeyAuthClient: (any GradeyAuthClient)? = nil,
        gradeyClubClient: (any GradeyClubClient)? = nil,
        linkedAccountRepository: LinkedAccountRepository? = nil,
        linkedWebDeviceRepository: LinkedWebDeviceRepository? = nil,
        schoolPasskeyRepository: SchoolPasskeyRepository? = nil,
        historyRepository: GradeyHistoryRepository? = nil,
        gradeyAIClient: (any GradeyAIClient)? = nil,
        gradeyAIContextBuilder: (any GradeyAIContextBuilding)? = nil,
        devicePushTokenClient: (any DevicePushTokenClient)? = nil,
        notificationSettingsStore: MarkNotificationSettingsStore? = nil,
        guestModeStore: (any GradeyGuestModeStoring)? = nil,
        requiresGradeyID: Bool = false,
        makePlannerStore: @escaping @MainActor () -> PlannerStore = {
            PlannerStore(persistence: InMemoryPlannerPersistence(), calendarService: UnavailablePlannerCalendarService())
        }
    ) {
        let resolvedGradeyAuthClient = gradeyAuthClient ?? MockGradeyAuthClient()
        self.repository = repository
        self.stravaCZRepository = stravaCZRepository ?? AppEnvironment.makeMockStravaCZRepository()
        self.vavruskaViewModel = VavruskaViewModel(repository: vavruskaRepository ?? AppEnvironment.makeMockVavruskaRepository())
        self.friendsViewModel = FriendsViewModel(
            repository: friendRepository ?? AppEnvironment.makeMockFriendRepository(),
            schoolDirectoryProvider: schoolDirectoryProvider,
            ownSchoolURL: { [repository] in
                (try? repository.currentStoredSession()).flatMap { $0.provider == .bakalari ? $0.baseURL : nil }
            }
        )
        self.schoolDirectoryProvider = schoolDirectoryProvider
        self.supportTipProvider = supportTipProvider ?? MockSupportTipService()
        self.watchSyncService = watchSyncService
        self.gradeyAuthClient = resolvedGradeyAuthClient
        self.gradeyClubClient = gradeyClubClient ?? MockGradeyClubClient()
        self.devicePushTokenClient = devicePushTokenClient ?? MockDevicePushTokenClient()
        self.notificationSettingsStore = notificationSettingsStore ?? MarkNotificationSettingsStore(userDefaults: .standard)
        self.guestModeStore = guestModeStore ?? GradeyGuestModeStore()
        self.requiresGradeyID = requiresGradeyID
        let planner = makePlannerStore()
        self.makePlannerStore = { planner }
        let resolvedLinkedAccountRepository = linkedAccountRepository ?? LinkedAccountRepository(
            store: LinkedAccountStore(userDefaults: .standard),
            client: MockLinkedAccountClient(),
            authClient: resolvedGradeyAuthClient
        )
        let resolvedLinkedWebDeviceRepository = linkedWebDeviceRepository ?? LinkedWebDeviceRepository(
            client: MockLinkedWebDeviceClient(),
            authClient: resolvedGradeyAuthClient
        )
        let resolvedHistoryRepository = historyRepository ?? GradeyHistoryRepository(
            client: MockGradeyHistoryClient(),
            authClient: resolvedGradeyAuthClient
        )
        self.linkedAccountRepository = resolvedLinkedAccountRepository
        self.linkedWebDeviceRepository = resolvedLinkedWebDeviceRepository
        self.schoolPasskeyRepository = schoolPasskeyRepository ?? SchoolPasskeyRepository(
            client: MockSchoolPasskeyClient(restoreBaseURL: PreviewData.expiredSession.baseURL),
            authenticator: MockPasskeyAuthenticator(),
            authClient: resolvedGradeyAuthClient,
            bakalariClient: MockBakalariClient()
        )
        self.historyRepository = resolvedHistoryRepository
        let appSupportDirectory = FileManager.default.urls(for: .applicationSupportDirectory, in: .userDomainMask).first
            ?? FileManager.default.temporaryDirectory
        let snapshot = SchoolSnapshotStore(repository: repository, historyRepository: resolvedHistoryRepository,
                                           plannerStore: planner,
                                           historyDirectory: appSupportDirectory.appending(path: "Gradely"))
        self.schoolSnapshotStore = snapshot
        repository.onSchoolCacheInvalidation = { [weak snapshot] scope in
            snapshot?.clearDerivedState(scope: scope)
            NotificationCenter.default.post(name: .gradeySiriDataDidInvalidate, object: nil)
        }
        self.gradeyAIClient = gradeyAIClient ?? MockGradeyAIClient()
        self.gradeyAIContextBuilder = gradeyAIContextBuilder ?? GradeyAIContextBuilder(
            repository: repository,
            historyRepository: resolvedHistoryRepository,
            snapshotStore: snapshot
        )
    }

    static func live() -> AppEnvironment {
        let marksCache: any MarksCaching = (try? MarksCache()) ?? InMemoryMarksCache()
        let absenceCache: any AbsenceCaching = (try? AbsenceCache()) ?? InMemoryAbsenceCache()
        let timetableCache: any TimetableCaching = (try? TimetableCache()) ?? InMemoryTimetableCache()
        let homeworkCache: any HomeworkCaching = (try? HomeworkCache()) ?? InMemoryHomeworkCache()
        let absenceLessonSelectionStore: any AbsenceLessonSelectionStoring = (try? AbsenceLessonSelectionStore()) ?? InMemoryAbsenceLessonSelectionStore()
        let absenceOverrideStore: any AbsenceOverrideStoring = (try? AbsenceOverrideStore()) ?? UnavailableAbsenceOverrideStore()
        let schoolDirectoryCache: any SchoolDirectoryCaching = (try? SchoolDirectoryCache()) ?? InMemorySchoolDirectoryCache()
        let schoolDirectoryProvider = URLSessionSchoolDirectoryProvider(cache: schoolDirectoryCache)
        #if os(macOS)
        let watchSyncService: (any WatchSyncing)? = nil
        let nextLessonWidgetStore: (any NextLessonWidgetStoring)? = NextLessonWidgetStore()
        #else
        let watchSyncService: (any WatchSyncing)? = LiveWatchSyncService()
        let nextLessonWidgetStore: (any NextLessonWidgetStoring)? = NextLessonWidgetStore()
        #endif
        let supportTipProvider: any SupportTipProviding = SupportTipServiceFactory.makeLive()
        let gradeyAuthClient = SupabaseGradeyAuthClient()
        let devicePushTokenClient = SupabaseDevicePushTokenClient()
        let notificationSettingsStore = MarkNotificationSettingsStore()
        let linkedAccountRepository = LinkedAccountRepository(
            client: SupabaseLinkedAccountClient(),
            authClient: gradeyAuthClient
        )
        let linkedWebDeviceRepository = LinkedWebDeviceRepository(
            client: GradeyLinkedWebDeviceClient(
                bakalariClient: DemoAwareBakalariClient(liveClient: URLSessionBakalariClient())
            ),
            authClient: gradeyAuthClient
        )
        let historyRepository = GradeyHistoryRepository(
            client: SupabaseGradeyHistoryClient(),
            authClient: gradeyAuthClient
        )
        let schoolPasskeyRepository = SchoolPasskeyRepository(
            client: SupabaseSchoolPasskeyClient(),
            authenticator: PlatformPasskeyAuthenticator(),
            authClient: gradeyAuthClient,
            bakalariClient: DemoAwareBakalariClient(liveClient: URLSessionBakalariClient())
        )
        let repository = SchoolRepository(
            client: DemoAwareBakalariClient(liveClient: URLSessionBakalariClient()),
            sessionStore: SessionStore(),
            marksCache: marksCache,
            absenceCache: absenceCache,
            timetableCache: timetableCache,
            homeworkCache: homeworkCache,
            komensCache: .onDisk(prefix: KomensSnapshot.cachePrefix),
            finalMarksCache: .onDisk(prefix: FinalMarksResponse.cachePrefix),
            recapArchiveCache: .onDisk(prefix: RecapArchive.cachePrefix),
            nextLessonWidgetStore: nextLessonWidgetStore,
            absenceLessonSelectionStore: absenceLessonSelectionStore,
            absenceOverrideStore: absenceOverrideStore,
            schoolDirectoryProvider: schoolDirectoryProvider,
            watchSyncService: watchSyncService
        )

        let scopeValidator = GradeyAIContextBuilder(repository: repository, historyRepository: historyRepository)
        return AppEnvironment(
            repository: repository,
            stravaCZRepository: StravaCZRepository(
                client: URLSessionStravaCZClient(),
                sessionStore: StravaCZSessionStore(),
                menuCache: (try? StravaCZMenuCache()) ?? InMemoryStravaCZMenuCache()
            ),
            vavruskaRepository: VavruskaRepository(
                client: URLSessionVavruskaClient(),
                courseStore: VavruskaCourseStore(),
                cache: (try? VavruskaCache()) ?? InMemoryVavruskaCache()
            ),
            friendRepository: FriendRepository(
                store: (try? FriendStore()) ?? InMemoryFriendStore(),
                client: DemoAwareBakalariClient(liveClient: URLSessionBakalariClient()),
                publicClient: URLSessionBakalariPublicTimetableClient(),
                cache: timetableCache
            ),
            schoolDirectoryProvider: schoolDirectoryProvider,
            supportTipProvider: supportTipProvider,
            watchSyncService: watchSyncService,
            gradeyAuthClient: gradeyAuthClient,
            gradeyClubClient: SupabaseGradeyClubClient(),
            linkedAccountRepository: linkedAccountRepository,
            linkedWebDeviceRepository: linkedWebDeviceRepository,
            schoolPasskeyRepository: schoolPasskeyRepository,
            historyRepository: historyRepository,
            gradeyAIClient: FirebaseGradeyAIClient(
                accountIDProvider: { [gradeyAuthClient] in
                    (try? gradeyAuthClient.bootstrapSession())?.account.id
                },
                accountProofProvider: { [gradeyAuthClient] in
                    guard let expectedAccount = try gradeyAuthClient.bootstrapSession()?.account.id else { return nil }
                    let session = try await gradeyAuthClient.validSession()
                    guard session.account.id == expectedAccount,
                          try gradeyAuthClient.bootstrapSession()?.account.id == expectedAccount else { throw CancellationError() }
                    return session.accessToken
                },
                schoolScopeProvider: { try scopeValidator.currentSchoolScope() }
            ),
            devicePushTokenClient: devicePushTokenClient,
            notificationSettingsStore: notificationSettingsStore,
            requiresGradeyID: true,
            makePlannerStore: { PlannerStore.shared }
        )
    }

    static func current() -> AppEnvironment {
        let arguments = ProcessInfo.processInfo.arguments
        guard arguments.contains("-uiTestingMockAPI") else {
            return live()
        }

        var preloadedSession = arguments.contains("-uiTestingLoggedIn") ? PreviewData.expiredSession : nil
        preloadedSession?.bakalari = BakalariCredentials(username: DemoAccount.username, password: DemoAccount.password)
        let store = InMemorySessionStore(session: preloadedSession)
        let recapFixture = arguments.contains("-uiTestingRecapData")
            ? PreviewData.recapFixture(now: RecapStore.launchNow(arguments: arguments)())
            : nil
        let demoMarks = recapFixture?.marks ?? PreviewData.marksResponse
        let cache = InMemoryMarksCache(
            cachedMarks: arguments.contains("-uiTestingCachedMarks")
                ? CachedMarks(marksResponse: demoMarks, cachedAt: Date())
                : nil
        )
        let testOverrideStore: any AbsenceOverrideStoring
        if arguments.contains("-uiTestingPersistentAbsenceOverrides") {
            let directory = FileManager.default.urls(for: .applicationSupportDirectory, in: .userDomainMask)[0]
                .appending(path: "GradelyUITestAbsenceOverrides", directoryHint: .isDirectory)
            let persistent = (try? AbsenceOverrideStore(directory: directory))
            if arguments.contains("-uiTestingResetAbsenceOverrides") { try? persistent?.clearAll() }
            testOverrideStore = persistent ?? UnavailableAbsenceOverrideStore()
        } else {
            testOverrideStore = InMemoryAbsenceOverrideStore()
        }
        let useLargeSubjectAbsenceMock = arguments.contains("-uiTestingLargeAbsenceSubjects")
        // A full week of lessons for App Store screenshots.
        let useShowcaseTimetable = arguments.contains(PreviewData.showcaseLaunchArgument)
        let useManualSubjectAbsenceMock = arguments.contains("-uiTestingManualSubjectAbsence")
        let useEmptySubjectAbsenceMock = arguments.contains("-uiTestingEmptySubjectAbsence")
        let useGradeyAIQuotaMock = arguments.contains("-uiTestingGradeyAIQuota")
        let useGradeyAIDisabledMock = arguments.contains("-uiTestingGradeyAIDisabled")
        let schoolDirectorySchools = arguments.contains("-uiTestingBroadSchoolSearch")
            ? PreviewData.broadSchoolDirectorySearchFixture
            : PreviewData.schoolDirectorySchools
        let schoolDirectoryProvider = MockSchoolDirectoryProvider(refreshResult: schoolDirectorySchools)
        let eduPageClient = UITestEduPageClient(
            requiresTwoFactor: arguments.contains("-uiTestingEduPageTwoFactor"),
            requiresStudentSelection: arguments.contains("-uiTestingEduPageChildSelection")
        )

        var gradeyUITestSession = arguments.contains("-uiTestingGradeyIDSignedOut")
            ? nil
            : PreviewData.gradeyAuthSession
        if arguments.contains("-uiTestingMissingGradeyName"),
           var namelessSession = gradeyUITestSession {
            namelessSession.account.fullName = nil
            gradeyUITestSession = namelessSession
        }
        let gradeyAuthClient = MockGradeyAuthClient(
            session: gradeyUITestSession,
            updateFullNameError: arguments.contains("-uiTestingGradeyNameUpdateFailure")
                ? GradeyAuthError.server("Mock name update failed")
                : nil
        )
        let linkedAccountRepository = LinkedAccountRepository(
            store: LinkedAccountStore(userDefaults: .standard),
            client: MockLinkedAccountClient(
                schoolLinkError: arguments.contains("-uiTestingSchoolCloudLinkFailure")
                    ? GradeyAuthError.server("Mock school cloud link failed")
                    : nil,
                stravaCZLinkError: arguments.contains("-uiTestingMealsCloudLinkFailure")
                    ? GradeyAuthError.server("Mock meals cloud link failed")
                    : nil
            ),
            authClient: gradeyAuthClient
        )
        linkedAccountRepository.clearLocalAccounts()
        if arguments.contains("-uiTestingLinkedAccounts") {
            var account = PreviewData.linkedSchoolAccount
            if arguments.contains("-uiTestingLinkedAccountActionRequired") {
                account.status = .actionRequired
                account.actionRequiredReason = "Provider credentials expired"
            }
            linkedAccountRepository.replaceLocalAccounts([account])
            if var session = try? store.loadSession() {
                session.bakalari = BakalariCredentials(
                    username: DemoAccount.username,
                    password: DemoAccount.password
                )
                if arguments.contains("-uiTestingSchoolWithoutPassword") { session.bakalari = nil }
                session.linkedAccountID = account.id
                session.linkedAccountDisplayName = account.displayName
                session.linkedAccountSchoolName = account.schoolName
                try? store.save(session: session)
            }
        }
        // -uiTestingSchoolPasskeys: a passkey, with a school sign-in waiting for
        // a new device; add -uiTestingSchoolPasskeyNotReady when none waits.
        var demoPasskeys: [GradeyPasskey] = []
        var demoSignIns: [SchoolSignInSlot] = []
        if arguments.contains("-uiTestingSchoolPasskeys") {
            demoPasskeys = [GradeyPasskey(
                id: "00000000-0000-4000-8000-0000000000a1",
                createdFrom: "app",
                createdAt: Date().addingTimeInterval(-6 * 86_400),
                lastUsedAt: nil
            )]
            demoSignIns = [SchoolSignInSlot(
                linkedAccountID: PreviewData.linkedSchoolAccount.id,
                displayName: PreviewData.linkedSchoolAccount.displayName,
                schoolName: PreviewData.linkedSchoolAccount.schoolName,
                ready: !arguments.contains("-uiTestingSchoolPasskeyNotReady"),
                lastUsedAt: nil
            )]
        }
        let schoolPasskeyRepository = SchoolPasskeyRepository(
            client: MockSchoolPasskeyClient(
                passkeys: demoPasskeys,
                signIns: demoSignIns,
                account: PreviewData.linkedSchoolAccount,
                restoreBaseURL: PreviewData.expiredSession.baseURL
            ),
            authenticator: MockPasskeyAuthenticator(),
            authClient: gradeyAuthClient,
            bakalariClient: MockBakalariClient()
        )
        let notificationSettingsStore = MarkNotificationSettingsStore(userDefaults: .standard)
        var notificationPreferences = NotificationPreferences.default
        if arguments.contains("-uiTestingQuietHoursEnabled") {
            notificationPreferences.quietHoursEnabled = true
        }
        notificationSettingsStore.preferences = notificationPreferences
        let mockAccountSettingsClient = MockDevicePushTokenClient(
            accountSettings: GradeyAccountSettingsSnapshot(
                activeSchoolAccountID: linkedAccountRepository.loadAccounts().first(where: { $0.provider.isSchoolProvider })?.id,
                linkedAccounts: linkedAccountRepository.loadAccounts(),
                notificationPreferences: notificationSettingsStore.preferences
            ),
            fetchError: arguments.contains("-uiTestingAccountSettingsOffline")
                ? URLError(.notConnectedToInternet)
                : nil
        )
        let guestModeStore = GradeyGuestModeStore()
        if arguments.contains("-uiTestingResetGuestMode") {
            guestModeStore.isEnabled = false
        }
        let gradeyAISnapshot = GradeyAIContextSnapshot(
            schoolScope: "school_ui_test",
            generatedAt: Date(),
            isStale: false,
            unavailableSections: [.trends, .timetable],
            subjects: GradeyAIContextBuilder.makeSubjects(from: PreviewData.subjects),
            trends: [],
            timetable: []
        )

        if arguments.contains("-uiTestingVavruskaConnected") {
            // Before the view model below reads it.
            UserDefaults.standard.set(true, forKey: VavruskaSettings.enabledKey)
        }
        let recapArchiveCache = ScopedFileCache<RecapArchive>.inMemory(prefix: RecapArchive.cachePrefix)
        if let recapFixture, let session = try? store.loadSession() {
            recapArchiveCache.save(recapFixture.archive, scope: SchoolDataScope(session: session))
            UserDefaults.standard.removeObject(forKey: RecapStore.hiddenKey)
        }

        return AppEnvironment(
            repository: SchoolRepository(
                client: MockBakalariClient(
                    refreshedResult: LoginResponse(
                        accessToken: "mock-refreshed-access",
                        refreshToken: "mock-refreshed-refresh",
                        tokenType: "Bearer",
                        expiresIn: 3600,
                        apiVersion: nil,
                        appVersion: nil,
                        userID: "mock-user"
                    ),
                    marksResult: demoMarks,
                    absenceResult: recapFixture?.absence ?? (useLargeSubjectAbsenceMock
                        ? PreviewData.largeSubjectAbsenceResponseWithoutSubjectRows
                        : (
                            useManualSubjectAbsenceMock
                                ? PreviewData.manualSubjectAbsenceResponseWithoutSubjectRows
                                : (useEmptySubjectAbsenceMock ? PreviewData.absenceResponseWithoutSubjectRows : PreviewData.absenceResponse)
                        )),
                    timetableResult: useLargeSubjectAbsenceMock
                        ? PreviewData.largeSubjectTimetableResponse
                        : (useManualSubjectAbsenceMock
                            ? PreviewData.manualSubjectTimetableResponse
                            : (useShowcaseTimetable ? PreviewData.showcaseTimetableResponse : PreviewData.timetableResponse))
                ),
                eduPageClient: eduPageClient,
                sessionStore: store,
                marksCache: cache,
                recapArchiveCache: recapArchiveCache,
                absenceOverrideStore: testOverrideStore,
                schoolDirectoryProvider: schoolDirectoryProvider
            ),
            stravaCZRepository: makeMockStravaCZRepository(
                session: arguments.contains("-uiTestingStravaCZLoggedIn") ? PreviewData.stravaCZSession : nil
            ),
            vavruskaRepository: makeMockVavruskaRepository(
                connected: arguments.contains("-uiTestingVavruskaConnected"),
                calendarUnavailable: arguments.contains("-uiTestingVavruskaCalendarGone")
            ),
            friendRepository: makeMockFriendRepository(seeded: arguments.contains("-uiTestingFriends")),
            schoolDirectoryProvider: schoolDirectoryProvider,
            supportTipProvider: MockSupportTipService(),
            gradeyAuthClient: gradeyAuthClient,
            linkedAccountRepository: linkedAccountRepository,
            linkedWebDeviceRepository: LinkedWebDeviceRepository(
                client: MockLinkedWebDeviceClient(
                    devices: arguments.contains("-uiTestingLinkedDevices") ? MockLinkedWebDeviceClient.sampleDevices : []
                ),
                authClient: gradeyAuthClient
            ),
            schoolPasskeyRepository: schoolPasskeyRepository,
            historyRepository: GradeyHistoryRepository(
                client: MockGradeyHistoryClient(response: PreviewData.gradeHistoryResponse),
                authClient: gradeyAuthClient
            ),
            gradeyAIClient: MockGradeyAIClient(
                status: GradeyAIStatus(
                    enabled: !useGradeyAIDisabledMock,
                    consentRequired: arguments.contains("-uiTestingGradeyAIConsentRequired"),
                    termsVersion: GradeyAIConsent.disclosureVersion,
                    dailyLimit: 5,
                    dailyUsed: useGradeyAIQuotaMock ? 2 : 0,
                    remaining: useGradeyAIQuotaMock ? 3 : 5,
                    resetAt: useGradeyAIQuotaMock ? Date().addingTimeInterval(3_600) : nil
                )
            ),
            gradeyAIContextBuilder: MockGradeyAIContextBuilder(
                snapshot: gradeyAISnapshot,
                refreshSnapshot: gradeyAISnapshot
            ),
            devicePushTokenClient: mockAccountSettingsClient,
            notificationSettingsStore: notificationSettingsStore,
            guestModeStore: guestModeStore,
            requiresGradeyID: arguments.contains("-uiTestingRequiresGradeyID")
        )
    }

    static func makeMockStravaCZRepository(session: StravaCZStoredSession? = nil) -> StravaCZRepository {
        let menu = session == nil
            ? nil
            : CachedStravaCZMenu(menu: StravaCZMenu.make(from: PreviewData.stravaCZMenuResponse), cachedAt: Date())

        return StravaCZRepository(
            client: MockStravaCZClient(),
            sessionStore: InMemoryStravaCZSessionStore(session: session),
            menuCache: InMemoryStravaCZMenuCache(cachedMenu: menu)
        )
    }

    static func makeMockFriendRepository(seeded: Bool = false) -> FriendRepository {
        let store = seeded
            ? InMemoryFriendStore(friends: PreviewData.friends, imported: [PreviewData.friendAnnaID: PreviewData.friendDraft.makeResponse()])
            : InMemoryFriendStore()
        return FriendRepository(store: store, client: MockBakalariClient(), publicClient: MockBakalariPublicTimetableClient())
    }

    static func makeMockVavruskaRepository(connected: Bool = false, calendarUnavailable: Bool = false) -> VavruskaRepository {
        VavruskaRepository(
            client: MockVavruskaClient(calendarUnavailable: calendarUnavailable),
            courseStore: InMemoryVavruskaCourseStore(course: connected ? PreviewData.vavruskaCourse : nil),
            cache: InMemoryVavruskaCache()
        )
    }
}

private final class UITestEduPageClient: EduPageClient, @unchecked Sendable {
    private let requiresTwoFactor: Bool
    private let requiresStudentSelection: Bool

    private let students = [
        SchoolStudentProfile(id: "Student1", fullName: "Test Student", classID: "1", className: "1.A"),
        SchoolStudentProfile(id: "Student2", fullName: "Second Student", classID: "2", className: "2.B")
    ]

    init(requiresTwoFactor: Bool, requiresStudentSelection: Bool) {
        self.requiresTwoFactor = requiresTwoFactor
        self.requiresStudentSelection = requiresStudentSelection
    }

    func beginLogin(baseURL: URL, username: String, password: String) async throws -> EduPageLoginResult {
        if requiresTwoFactor {
            return .twoFactor(EduPageTwoFactorPrompt())
        }
        if requiresStudentSelection {
            return .studentSelection(students)
        }
        return .authenticated(sessionData(activeStudent: students[0]))
    }

    func completeTwoFactor(code: String) async throws -> EduPageLoginResult {
        if requiresStudentSelection {
            return .studentSelection(students)
        }
        return .authenticated(sessionData(activeStudent: students[0]))
    }

    func completeApprovedTwoFactor() async throws -> EduPageLoginResult {
        try await completeTwoFactor(code: "approved")
    }

    func isTwoFactorConfirmed() async throws -> Bool { true }

    func resendTwoFactorNotification() async throws {}

    func selectStudent(_ studentID: String) async throws -> EduPageSessionData {
        guard let student = students.first(where: { $0.id == studentID }) else {
            throw SchoolAuthenticationError.invalidStudent
        }
        return sessionData(activeStudent: student)
    }

    func switchStudent(
        _ studentID: String,
        in session: EduPageSessionData,
        baseURL: URL
    ) async throws -> EduPageSessionData {
        guard let student = students.first(where: { $0.id == studentID }) else {
            throw SchoolAuthenticationError.invalidStudent
        }
        var updated = session
        updated.activeStudent = student
        return updated
    }

    func restore(_ stored: EduPageSessionData, baseURL: URL) async throws -> EduPageSessionData {
        stored
    }

    func fetchMarks(baseURL: URL, session: EduPageSessionData) async throws -> MarksResponse {
        MarksResponse(subjects: [])
    }

    func fetchAbsences(baseURL: URL, session: EduPageSessionData) async throws -> AbsenceResponse {
        AbsenceResponse(percentageThreshold: nil, absences: [], absencesPerSubject: [])
    }

    func fetchUser(baseURL: URL, session: EduPageSessionData) async throws -> UserResponse {
        UserResponse(
            userUID: session.activeStudent?.id ?? "Student1",
            fullName: session.activeStudent?.fullName ?? "Test Student",
            userClass: nil,
            schoolName: session.schoolName,
            userType: "student",
            userTypeText: "Student",
            studyYear: 2026
        )
    }

    func fetchTimetable(
        baseURL: URL,
        session: EduPageSessionData,
        weekStart: Date
    ) async throws -> TimetableResponse {
        TimetableResponse()
    }

    private func sessionData(activeStudent: SchoolStudentProfile) -> EduPageSessionData {
        EduPageSessionData(
            sessionID: "ui-test-edupage-session",
            username: "parent",
            password: "secret",
            gsecHash: "ui-test-gsec",
            userID: activeStudent.id,
            schoolName: "EduPage School",
            activeStudent: activeStudent,
            linkedStudents: students,
            subjects: []
        )
    }
}
