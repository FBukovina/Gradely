import Foundation
#if !os(macOS)
import GradelyWatchShared
#endif
#if canImport(WidgetKit) && (os(iOS) || os(macOS))
import WidgetKit
#endif

struct DashboardData: Equatable {
    let marksResponse: MarksResponse
    let absencesPerSubject: [AbsencePerSubject]
    let user: UserResponse?
}

struct AbsenceData: Equatable {
    let rawResponse: AbsenceResponse
    let rawAbsencesPerSubject: [AbsencePerSubject]
    let scope: SchoolDataScope?
    let overrideScope: SchoolDataScope?
    let sessionGeneration: UUID?
    let overrideMetadata: AbsenceOverrideMetadata
    let overrideError: String?
    let response: AbsenceResponse
    let absencesPerSubject: [AbsencePerSubject]
    let subjectResolutionSource: AbsenceSubjectResolutionSource
    let subjectResolutionWarning: String?
    let subjectStableIDHints: [String]
    let unresolvedPartialDays: [AbsencePartialDayCandidate]
    let user: UserResponse?

    init(
        response: AbsenceResponse,
        absencesPerSubject: [AbsencePerSubject],
        rawResponse: AbsenceResponse? = nil,
        rawAbsencesPerSubject: [AbsencePerSubject]? = nil,
        scope: SchoolDataScope? = nil,
        overrideScope: SchoolDataScope? = nil,
        sessionGeneration: UUID? = nil,
        overrideMetadata: AbsenceOverrideMetadata = .empty,
        overrideError: String? = nil,
        subjectResolutionSource: AbsenceSubjectResolutionSource,
        subjectResolutionWarning: String? = nil,
        subjectStableIDHints: [String] = [],
        unresolvedPartialDays: [AbsencePartialDayCandidate] = [],
        user: UserResponse?
    ) {
        self.rawResponse = rawResponse ?? response
        self.rawAbsencesPerSubject = rawAbsencesPerSubject ?? absencesPerSubject
        self.scope = scope
        self.overrideScope = overrideScope ?? scope
        self.sessionGeneration = sessionGeneration
        self.overrideMetadata = overrideMetadata
        self.overrideError = overrideError
        self.response = response
        self.absencesPerSubject = absencesPerSubject
        self.subjectResolutionSource = subjectResolutionSource
        self.subjectResolutionWarning = subjectResolutionWarning
        self.subjectStableIDHints = subjectStableIDHints
        self.unresolvedPartialDays = unresolvedPartialDays
        self.user = user
    }
}

struct AbsenceOverrideSubjectOption: Identifiable, Equatable {
    let id: String
    let subjectKey: String?
    let subjectName: String
}

struct AbsenceOverrideEditorContext: Equatable {
    let scope: SchoolDataScope
    let overrideScope: SchoolDataScope
    let sessionGeneration: UUID
    let rawDay: AbsenceDay
    let dateKey: String
    let lessons: [AbsenceLessonCandidate]
    let selectedLessonIDs: Set<String>
    let subjects: [AbsenceOverrideSubjectOption]
    let existingOverride: AbsenceDayOverride?
    let data: AbsenceData
}

enum AbsenceSubjectResolutionSource: Equatable {
    case official
    case synthesized
    case partialSynthesized
    case unavailable
}

struct AbsenceSubjectResolutionProgress: Equatable {
    let loadedWeeks: Int
    let completedWeeks: Int
    let totalWeeks: Int
}

enum AppError: LocalizedError, Equatable {
    case notLoggedIn
    case missingFields
    case unknown(String)

        var errorDescription: String? {
            switch self {
            case .notLoggedIn:
                return AppL10n.string("error.notLoggedIn")
            case .missingFields:
                return AppL10n.string("error.missingFields")
            case .unknown(let message):
                return message
            }
        }
}

final class SchoolRepository {
    private let client: any BakalariClient
    private let eduPageClient: any EduPageClient
    private let sessionStore: any SessionStoring
    private let marksCache: any MarksCaching
    private let absenceCache: any AbsenceCaching
    private let timetableCache: any TimetableCaching
    private let homeworkCache: any HomeworkCaching
    private let komensCache: ScopedFileCache<KomensSnapshot>
    private let finalMarksCache: ScopedFileCache<FinalMarksResponse>
    private let recapArchiveCache: ScopedFileCache<RecapArchive>
    private let nextLessonWidgetStore: (any NextLessonWidgetStoring)?
    private let absenceOverrideStore: any AbsenceOverrideStoring
    private var latestAbsenceData: [SchoolDataScope: AbsenceData] = [:]
    var onAbsenceOverridesChange: ((SchoolDataScope, AbsenceData) -> Void)?
    var onAbsenceDataLoaded: ((SchoolDataScope, AbsenceData, Date) -> Void)?
    private let absenceLessonSelectionStore: any AbsenceLessonSelectionStoring
    private let schoolDirectoryProvider: (any SchoolDirectoryProviding)?
    private let watchSyncService: (any WatchSyncing)?
    private let dateProvider: () -> Date
    private let timetableFetchTimeoutNanoseconds: UInt64
    private var pendingEduPageBaseURL: URL?
    /// In-flight Bakaláři token refresh, shared by concurrent callers so the
    /// rotating refresh token is never redeemed twice in parallel.
    private var bakalariRefreshTask: Task<StoredSession, Error>?
    private var bakalariRefreshGeneration: UUID?
    private var markRequests: [String: Task<MarksResponse, Error>] = [:]
    private var absenceRequests: [String: Task<AbsenceResponse, Error>] = [:]
    private var userRequests: [String: Task<UserResponse, Error>] = [:]
    private var timetableRequests: [String: Task<TimetableResponse, Error>] = [:]
    private var homeworkRequests: [String: Task<HomeworkResponse, Error>] = [:]
    private var komensRequests: [String: Task<KomensSnapshot, Error>] = [:]
    private(set) var sessionGeneration = UUID()
    var onSchoolCacheInvalidation: ((SchoolDataScope?) -> Void)?
    /// Set when the school rejected the session's refresh token and this device
    /// holds no password to sign in again (a passkey sign-in, for example).
    private(set) var schoolSignInRequired = false

    private struct RequestContext {
        let generation: UUID
        let identity: String
    }

    /// Token rotation leaves identity unchanged; replacing the user invalidates all work.
    private func identity(of session: StoredSession) -> String {
        [session.provider.rawValue, session.baseURL.absoluteString,
         session.linkedAccountID ?? "", session.bakalari?.username ?? "",
         session.eduPage?.userID ?? "", session.eduPage?.activeStudent?.id ?? ""]
            .joined(separator: "\u{1F}")
    }

    private func context(for session: StoredSession) -> RequestContext {
        RequestContext(generation: sessionGeneration, identity: identity(of: session))
    }

    private func validate(_ context: RequestContext) throws {
        try Task.checkCancellation()
        guard context.generation == sessionGeneration,
              let current = try sessionStore.loadSession(),
              identity(of: current) == context.identity else { throw CancellationError() }
    }

    private func invalidateRequests() {
        sessionGeneration = UUID()
        latestAbsenceData.removeAll()
        bakalariRefreshTask?.cancel()
        bakalariRefreshTask = nil
        bakalariRefreshGeneration = nil
        markRequests.values.forEach { $0.cancel() }
        absenceRequests.values.forEach { $0.cancel() }
        userRequests.values.forEach { $0.cancel() }
        timetableRequests.values.forEach { $0.cancel() }
        homeworkRequests.values.forEach { $0.cancel() }
        komensRequests.values.forEach { $0.cancel() }
        markRequests.removeAll()
        absenceRequests.removeAll()
        userRequests.removeAll()
        timetableRequests.removeAll()
        homeworkRequests.removeAll()
        komensRequests.removeAll()
        try? nextLessonWidgetStore?.clear()
        watchSyncService?.update(user: nil)
        #if !os(macOS)
        watchSyncService?.update(timetable: nil)
        #endif
        #if canImport(WidgetKit) && (os(iOS) || os(macOS))
        WidgetCenter.shared.reloadTimelines(ofKind: NextLessonWidgetConstants.widgetKind)
        #endif
    }

    private func requestKey(session: StoredSession, suffix: String = "") -> String {
        sessionGeneration.uuidString + "\u{1F}" + identity(of: session) + "\u{1F}" + suffix
    }

    init(
        client: any BakalariClient,
        eduPageClient: any EduPageClient = URLSessionEduPageClient(),
        sessionStore: any SessionStoring,
        marksCache: any MarksCaching,
        absenceCache: any AbsenceCaching = InMemoryAbsenceCache(),
        timetableCache: any TimetableCaching = InMemoryTimetableCache(),
        homeworkCache: any HomeworkCaching = InMemoryHomeworkCache(),
        komensCache: ScopedFileCache<KomensSnapshot>? = nil,
        finalMarksCache: ScopedFileCache<FinalMarksResponse>? = nil,
        recapArchiveCache: ScopedFileCache<RecapArchive>? = nil,
        nextLessonWidgetStore: (any NextLessonWidgetStoring)? = nil,
        absenceLessonSelectionStore: any AbsenceLessonSelectionStoring = InMemoryAbsenceLessonSelectionStore(),
        absenceOverrideStore: any AbsenceOverrideStoring = InMemoryAbsenceOverrideStore(),
        schoolDirectoryProvider: (any SchoolDirectoryProviding)? = nil,
        watchSyncService: (any WatchSyncing)? = nil,
        dateProvider: @escaping () -> Date = Date.init,
        timetableFetchTimeoutNanoseconds: UInt64 = 12_000_000_000
    ) {
        self.client = client
        self.eduPageClient = eduPageClient
        self.sessionStore = sessionStore
        self.marksCache = marksCache
        self.absenceCache = absenceCache
        self.timetableCache = timetableCache
        self.homeworkCache = homeworkCache
        self.komensCache = komensCache ?? .inMemory(prefix: KomensSnapshot.cachePrefix)
        self.finalMarksCache = finalMarksCache ?? .inMemory(prefix: FinalMarksResponse.cachePrefix)
        self.recapArchiveCache = recapArchiveCache ?? .inMemory(prefix: RecapArchive.cachePrefix)
        self.nextLessonWidgetStore = nextLessonWidgetStore
        self.absenceLessonSelectionStore = absenceLessonSelectionStore
        self.absenceOverrideStore = absenceOverrideStore
        self.schoolDirectoryProvider = schoolDirectoryProvider
        self.watchSyncService = watchSyncService
        self.dateProvider = dateProvider
        self.timetableFetchTimeoutNanoseconds = timetableFetchTimeoutNanoseconds
    }

    func bootstrapSession() throws -> StoredSession? {
        let session = try sessionStore.loadSession()
        if let session {
            watchSyncService?.update(session: session)
        } else {
            watchSyncService?.publishSignedOut()
        }
        return session
    }

    func currentStoredSession() throws -> StoredSession? {
        try sessionStore.loadSession()
    }

    func login(schoolURL: String, username: String, password: String) async throws -> StoredSession {
        let step = try await beginLogin(
            provider: .bakalari,
            schoolURL: schoolURL,
            username: username,
            password: password
        )
        guard case .signedIn(let session) = step else {
            throw AppError.unknown("Unexpected Bakaláři authentication step.")
        }
        return session
    }

    func beginLogin(
        provider: SchoolProvider,
        schoolURL: String,
        username: String,
        password: String
    ) async throws -> SchoolLoginStep {
        guard !username.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty,
              !password.isEmpty
        else {
            throw AppError.missingFields
        }

        invalidateRequests()
        let loginGeneration = sessionGeneration
        switch provider {
        case .bakalari:
            let baseURL = try SchoolURLNormalizer.normalizedBaseURL(from: schoolURL)
            let trimmedUsername = username.trimmingCharacters(in: .whitespacesAndNewlines)
            let response = try await client.login(
                baseURL: baseURL,
                username: trimmedUsername,
                password: password
            )
            guard loginGeneration == sessionGeneration else { throw CancellationError() }
            try clearSchoolDataCaches()
            // Persist the credentials so refreshes that hit "token already
            // redeemed" can silently re-authenticate (see refreshBakalariSession).
            let session = try persistBakalariSession(
                from: response,
                baseURL: baseURL,
                credentials: BakalariCredentials(username: trimmedUsername, password: password)
            )
            return .signedIn(session)

        case .eduPage:
            let baseURL = try EduPageURLNormalizer.normalizedBaseURL(from: schoolURL)
            pendingEduPageBaseURL = baseURL
            let result = try await eduPageClient.beginLogin(baseURL: baseURL, username: username.trimmingCharacters(in: .whitespacesAndNewlines), password: password)
            guard loginGeneration == sessionGeneration else { throw CancellationError() }
            return try mapEduPageLoginResult(result, baseURL: baseURL)
        }
    }

    func completeEduPageTwoFactor(code: String) async throws -> SchoolLoginStep {
        guard let baseURL = pendingEduPageBaseURL else {
            throw SchoolAuthenticationError.twoFactorRequired
        }
        let generation = sessionGeneration
        let result = try await eduPageClient.completeTwoFactor(code: code)
        guard generation == sessionGeneration else { throw CancellationError() }
        return try mapEduPageLoginResult(result, baseURL: baseURL)
    }

    func completeApprovedEduPageTwoFactor() async throws -> SchoolLoginStep {
        guard let baseURL = pendingEduPageBaseURL else {
            throw SchoolAuthenticationError.twoFactorRequired
        }
        let generation = sessionGeneration
        let result = try await eduPageClient.completeApprovedTwoFactor()
        guard generation == sessionGeneration else { throw CancellationError() }
        return try mapEduPageLoginResult(result, baseURL: baseURL)
    }

    func isEduPageTwoFactorConfirmed() async throws -> Bool {
        try await eduPageClient.isTwoFactorConfirmed()
    }

    func resendEduPageTwoFactorNotification() async throws {
        try await eduPageClient.resendTwoFactorNotification()
    }

    func selectEduPageStudent(_ studentID: String) async throws -> StoredSession {
        guard let baseURL = pendingEduPageBaseURL else {
            throw SchoolAuthenticationError.invalidStudent
        }
        let generation = sessionGeneration
        let data = try await eduPageClient.selectStudent(studentID)
        guard generation == sessionGeneration else { throw CancellationError() }
        invalidateRequests()
        let session = makeEduPageStoredSession(data: data, baseURL: baseURL)
        try clearSchoolDataCaches()
        try sessionStore.save(session: session)
        pendingEduPageBaseURL = nil
        watchSyncService?.update(session: session)
        return session
    }

    var currentProvider: SchoolProvider? {
        (try? sessionStore.loadSession())?.provider
    }

    var availableStudents: [SchoolStudentProfile] {
        (try? sessionStore.loadSession())?.eduPage?.linkedStudents ?? []
    }

    func switchEduPageStudent(_ studentID: String) async throws {
        guard var session = try sessionStore.loadSession(),
              session.provider == .eduPage,
              let eduPage = session.eduPage
        else {
            throw SchoolAuthenticationError.invalidStudent
        }
        let requestContext = context(for: session)
        session.eduPage = try await eduPageClient.switchStudent(studentID, in: eduPage, baseURL: session.baseURL)
        try validate(requestContext)
        invalidateRequests()
        session.accessToken = session.eduPage?.sessionID ?? session.accessToken
        try sessionStore.save(session: session)
        let scope = SchoolDataScope(session: session)
        onSchoolCacheInvalidation?(scope)
        try marksCache.clear(scope: scope)
        try absenceCache.clear(scope: scope)
        try timetableCache.clear(scope: scope)
        recapArchiveCache.clear(scope: scope)
        try? nextLessonWidgetStore?.clear()
        watchSyncService?.update(session: session)
    }

    func activateLinkedSchoolAccount(_ activation: LinkedSchoolAccountActivation) async throws -> StoredSession {
        let incoming = activation.makeStoredSession()

        if let existing = try sessionStore.loadSession(),
           shouldKeepLocalSchoolSession(existing, insteadOf: incoming) {
            var preserved = existing
            preserved.linkedAccountID = incoming.linkedAccountID
            preserved.linkedAccountDisplayName = incoming.linkedAccountDisplayName
            preserved.linkedAccountSchoolName = incoming.linkedAccountSchoolName
            invalidateRequests()
            try sessionStore.save(session: preserved)
            watchSyncService?.update(session: preserved)
            NotificationCenter.default.post(name: .gradelySchoolAccountDidChange, object: nil)
            return preserved
        }

        if incoming.provider == .bakalari {
            // A new device signs in directly to school; it must never adopt the
            // cloud poller's rotating refresh token or download a password.
            throw SchoolAuthenticationError.deviceSignInRequired
        }

        invalidateRequests()
        try sessionStore.save(session: incoming)
        watchSyncService?.update(session: incoming)
        NotificationCenter.default.post(name: .gradelySchoolAccountDidChange, object: nil)
        return incoming
    }

    /// Signs this device in with a Bakaláři token family a school passkey handed
    /// over. There is no password here, so the session can refresh but never
    /// sign in again on its own; see `schoolSignInRequired`.
    @discardableResult
    func restorePasskeySignIn(_ restored: RestoredSchoolSignIn) throws -> StoredSession {
        invalidateRequests()
        try clearSchoolDataCaches()
        let session = StoredSession(
            accessToken: restored.accessToken,
            refreshToken: restored.refreshToken,
            tokenType: restored.tokenType,
            expiresAt: restored.expiresAt,
            baseURL: restored.baseURL,
            provider: .bakalari,
            linkedAccountID: restored.account.id,
            linkedAccountDisplayName: restored.account.displayName,
            linkedAccountSchoolName: restored.account.schoolName
        )
        try sessionStore.save(session: session)
        schoolSignInRequired = false
        watchSyncService?.update(session: session)
        NotificationCenter.default.post(name: .gradelySchoolAccountDidChange, object: nil)
        return session
    }

    /// Keeps a freshly authenticated local provider session associated with its
    /// existing Gradey cloud account after a reconnect.
    func associateCurrentSession(with account: LinkedAccount) throws {
        guard var session = try sessionStore.loadSession(),
              account.provider == LinkedAccountProvider(schoolProvider: session.provider)
        else {
            throw AppError.notLoggedIn
        }

        if session.linkedAccountID != account.id { invalidateRequests() }
        session.linkedAccountID = account.id
        session.linkedAccountDisplayName = account.displayName
        session.linkedAccountSchoolName = account.schoolName
        try sessionStore.save(session: session)
        watchSyncService?.update(session: session)
    }

    /// Prefers the device's own Bakaláři token family over the cloud poller's.
    /// Sharing a rotating refresh token with polling is what marks the school
    /// account as needing a reconnect.
    private func shouldKeepLocalSchoolSession(
        _ existing: StoredSession,
        insteadOf incoming: StoredSession
    ) -> Bool {
        guard existing.provider == incoming.provider else { return false }
        guard existing.baseURL == incoming.baseURL else { return false }
        guard let existingID = existing.linkedAccountID, let incomingID = incoming.linkedAccountID else {
            return false
        }
        return existingID == incomingID
    }

    private func mapEduPageLoginResult(
        _ result: EduPageLoginResult,
        baseURL: URL
    ) throws -> SchoolLoginStep {
        switch result {
        case .twoFactor(let prompt):
            return .twoFactor(prompt)
        case .studentSelection(let students):
            return .studentSelection(students)
        case .authenticated(let data):
            let session = makeEduPageStoredSession(data: data, baseURL: baseURL)
            invalidateRequests()
            try clearSchoolDataCaches()
            try sessionStore.save(session: session)
            pendingEduPageBaseURL = nil
            watchSyncService?.update(session: session)
            return .signedIn(session)
        }
    }

    private func makeEduPageStoredSession(data: EduPageSessionData, baseURL: URL) -> StoredSession {
        StoredSession(
            accessToken: data.sessionID,
            refreshToken: "",
            tokenType: "Cookie",
            expiresAt: .distantFuture,
            baseURL: baseURL,
            provider: .eduPage,
            eduPage: data
        )
    }

    private func clearSchoolDataCaches() throws {
        if let session = try? sessionStore.loadSession() {
            let scope = SchoolDataScope(session: session)
            onSchoolCacheInvalidation?(scope)
            try marksCache.clear(scope: scope)
            try absenceCache.clear(scope: scope)
            try timetableCache.clear(scope: scope)
            try homeworkCache.clear(scope: scope)
            komensCache.clear(scope: scope)
            finalMarksCache.clear(scope: scope)
            recapArchiveCache.clear(scope: scope)
        } else {
            onSchoolCacheInvalidation?(nil)
            try marksCache.clear()
            try absenceCache.clear()
            try timetableCache.clear()
            try homeworkCache.clear()
            komensCache.clear()
            finalMarksCache.clear()
            recapArchiveCache.clear()
        }
        removeDownloadedAttachments()
        try absenceLessonSelectionStore.clearAll()
        try? nextLessonWidgetStore?.clear()
    }

    func clearLocalCaches() throws {
        invalidateRequests()
        onSchoolCacheInvalidation?(nil)
        try marksCache.clear()
        try absenceCache.clear()
        try timetableCache.clear()
        try homeworkCache.clear()
        komensCache.clear()
        finalMarksCache.clear()
        recapArchiveCache.clear()
        removeDownloadedAttachments()
        try? nextLessonWidgetStore?.clear()
        try absenceLessonSelectionStore.clearAll()
        #if canImport(WidgetKit) && (os(iOS) || os(macOS))
        WidgetCenter.shared.reloadTimelines(ofKind: NextLessonWidgetConstants.widgetKind)
        #endif
    }

    func logout() throws {
        invalidateRequests()
        try sessionStore.clearSession()
        try clearLocalCaches()
        watchSyncService?.publishSignedOut()
    }

    func loadCachedMarks() throws -> CachedMarks? {
        guard let session = try sessionStore.loadSession() else {
            return try marksCache.load()
        }
        return try marksCache.load(scope: SchoolDataScope(session: session))
    }

    func loadCachedAbsence() throws -> CachedAbsence? {
        guard let session = try sessionStore.loadSession() else {
            return try absenceCache.load()
        }
        return try absenceCache.load(scope: SchoolDataScope(session: session))
    }

    /// Returns an effective snapshot while leaving the provider cache untouched.
    func loadCachedAbsenceData() throws -> (data: AbsenceData, cachedAt: Date)? {
        guard let session = try sessionStore.loadSession(),
              let cached = try absenceCache.load(scope: SchoolDataScope(session: session)) else { return nil }
        return (projectAbsenceData(rawResponse: cached.response, session: session, user: nil), cached.cachedAt)
    }

    private func mergeOverrideSelections(_ overrides: [AbsenceDayOverride], rawResponse: AbsenceResponse,
                                         scope: SchoolDataScope, into selections: inout AbsenceLessonSelections) {
        let original = AbsenceOverrideProjection.manualSelections(for: overrides, rawResponse: rawResponse, scope: scope)
        selections.selectedLessonIDsByDate.merge(original.selectedLessonIDsByDate) { _, incoming in incoming }
    }

    private func cachedAbsenceBaseline(rawResponse: AbsenceResponse, session: StoredSession,
                                       user: UserResponse?, overrides: [AbsenceDayOverride]) -> AbsenceData {
        let scope = SchoolDataScope(session: session)
        let overrideScope = SchoolDataScope.absenceOverrides(session: session)
        if !rawResponse.absencesPerSubject.isEmpty {
            return AbsenceData(response: rawResponse, absencesPerSubject: rawResponse.absencesPerSubject,
                               subjectResolutionSource: .official, user: user)
        }
        let previous = latestAbsenceData[scope].flatMap { $0.rawResponse == rawResponse && $0.overrideScope == overrideScope ? $0 : nil }
        guard !overrides.isEmpty || previous != nil else {
            return AbsenceData(response: rawResponse, absencesPerSubject: [], subjectResolutionSource: .unavailable, user: user)
        }
        let term = AbsenceSubjectFallback.term(for: rawResponse.absences, now: dateProvider())
        let timetables = term.weekStarts.compactMap { try? timetableCache.load(weekStart: $0, scope: scope)?.response }
        guard !timetables.isEmpty else {
            return AbsenceData(response: rawResponse, absencesPerSubject: [],
                               subjectResolutionSource: .unavailable, user: user)
        }
        let marks = (try? marksCache.load(scope: scope))?.marksResponse.subjects ?? []
        var selections = (try? absenceLessonSelectionStore.load(scope: absenceLessonSelectionScope(session: session, user: user))) ?? .empty
        mergeOverrideSelections(overrides, rawResponse: rawResponse, scope: overrideScope, into: &selections)
        let resolved = AbsenceSubjectFallback.makeAbsenceResult(
            from: rawResponse, timetableResponses: timetables, subjects: marks,
            manualSelections: selections,
            manualAllocationsByDate: AbsenceOverrideProjection.manualAllocations(for: overrides, rawResponse: rawResponse, scope: overrideScope),
            validDateRange: term.start...term.end
        )
        let partial = timetables.count < term.weekStarts.count
        return AbsenceData(response: rawResponse, absencesPerSubject: resolved.absences,
                           subjectResolutionSource: resolved.absences.isEmpty ? .unavailable : (partial ? .partialSynthesized : .synthesized),
                           subjectResolutionWarning: partial ? AppL10n.string("absence.subjects.partial.warning") : nil,
                           subjectStableIDHints: resolved.stableIDHints, unresolvedPartialDays: resolved.unresolvedPartialDays, user: user)
    }

    private func currentOverrideLessons(overrides: [AbsenceDayOverride], session: StoredSession) -> [String: [AbsenceLessonCandidate]] {
        let scope = SchoolDataScope(session: session)
        let marks = (try? marksCache.load(scope: scope))?.marksResponse.subjects ?? []
        var lessons: [String: [AbsenceLessonCandidate]] = [:]
        for item in overrides {
            guard let date = MarkDateFormatter.date(from: item.dateKey),
                  let cached = try? timetableCache.load(weekStart: TimetableDates.monday(of: date), scope: scope) else { continue }
            lessons[item.dateKey] = AbsenceTimetableLessonResolver.candidates(on: date, in: cached.response, subjects: marks)
        }
        return lessons
    }

    private func projectAbsenceData(rawResponse: AbsenceResponse, session: StoredSession, user: UserResponse?,
                                    resolvedBaseline: AbsenceData? = nil) -> AbsenceData {
        do { return try projectedAbsenceData(rawResponse: rawResponse, session: session, user: user, resolvedBaseline: resolvedBaseline) }
        catch {
            let baseline = resolvedBaseline ?? cachedAbsenceBaseline(rawResponse: rawResponse, session: session, user: user, overrides: [])
            return AbsenceData(response: rawResponse, absencesPerSubject: baseline.rawAbsencesPerSubject,
                               scope: SchoolDataScope(session: session), overrideScope: SchoolDataScope.absenceOverrides(session: session),
                               sessionGeneration: sessionGeneration, overrideError: error.localizedDescription,
                               subjectResolutionSource: baseline.subjectResolutionSource,
                               subjectResolutionWarning: baseline.subjectResolutionWarning,
                               subjectStableIDHints: baseline.subjectStableIDHints,
                               unresolvedPartialDays: baseline.unresolvedPartialDays, user: user)
        }
    }

    private func projectedAbsenceData(rawResponse: AbsenceResponse, session: StoredSession, user: UserResponse?,
                                      resolvedBaseline: AbsenceData? = nil,
                                      overrides suppliedOverrides: [AbsenceDayOverride]? = nil,
                                      persistReconciliation: Bool = true) throws -> AbsenceData {
        let scope = SchoolDataScope(session: session)
        let overrideScope = SchoolDataScope.absenceOverrides(session: session)
        let overrides = try suppliedOverrides ?? absenceOverrideStore.load(scope: overrideScope)
        var baseline = resolvedBaseline ?? cachedAbsenceBaseline(rawResponse: rawResponse, session: session, user: user, overrides: overrides)
        var result = AbsenceOverrideProjection.project(rawResponse: rawResponse,
            rawSubjects: baseline.rawAbsencesPerSubject, subjectStableIDHints: baseline.subjectStableIDHints,
            overrides: overrides, scope: overrideScope, currentLessonsByDate: currentOverrideLessons(overrides: overrides, session: session))
        if result.reconciledOverrides != overrides, rawResponse.absencesPerSubject.isEmpty {
            // A paused assignment cannot remain part of the synthesized raw baseline.
            baseline = cachedAbsenceBaseline(rawResponse: rawResponse, session: session, user: user, overrides: result.reconciledOverrides)
            result = AbsenceOverrideProjection.project(rawResponse: rawResponse,
                rawSubjects: baseline.rawAbsencesPerSubject, subjectStableIDHints: baseline.subjectStableIDHints,
                overrides: result.reconciledOverrides, scope: overrideScope,
                currentLessonsByDate: currentOverrideLessons(overrides: result.reconciledOverrides, session: session))
        }
        if persistReconciliation, result.reconciledOverrides != overrides {
            try absenceOverrideStore.save(result.reconciledOverrides, scope: overrideScope)
        }
        let data = AbsenceData(response: result.response, absencesPerSubject: result.absencesPerSubject,
                               rawResponse: rawResponse, rawAbsencesPerSubject: baseline.rawAbsencesPerSubject,
                               scope: scope, overrideScope: overrideScope, sessionGeneration: sessionGeneration, overrideMetadata: result.metadata,
                               subjectResolutionSource: baseline.subjectResolutionSource,
                               subjectResolutionWarning: baseline.subjectResolutionWarning,
                               subjectStableIDHints: baseline.subjectStableIDHints,
                               unresolvedPartialDays: baseline.unresolvedPartialDays, user: user)
        if persistReconciliation { latestAbsenceData[scope] = data }
        return data
    }

    func loadAbsenceOverrideEditorContext(dateKey: String, user: UserResponse?) async throws -> AbsenceOverrideEditorContext {
        guard let session = try sessionStore.loadSession() else { throw AppError.notLoggedIn }
        let requestContext = context(for: session)
        let scope = SchoolDataScope(session: session)
        guard let initialRaw = try absenceCache.load(scope: scope)?.response ?? latestAbsenceData[scope]?.rawResponse,
              initialRaw.absences.contains(where: { Self.absenceDateKey($0.date) == dateKey }) else {
            throw AppError.unknown(AppL10n.string("absence.override.error.unavailable"))
        }
        var lessons: [AbsenceLessonCandidate] = []
        if let date = MarkDateFormatter.date(from: dateKey) {
            let monday = TimetableDates.monday(of: date)
            var timetable = try? timetableCache.load(weekStart: monday, scope: scope)?.response
            if timetable == nil {
                timetable = await loadUncachedRawTimetableWithTimeout(weekStart: monday, session: session).response
                try validate(requestContext)
            }
            if let timetable {
                let marks = (try? marksCache.load(scope: scope))?.marksResponse.subjects ?? []
                lessons = AbsenceTimetableLessonResolver.candidates(on: date, in: timetable, subjects: marks)
            }
        }
        try validate(requestContext)
        guard let raw = try absenceCache.load(scope: scope)?.response ?? latestAbsenceData[scope]?.rawResponse,
              let day = raw.absences.first(where: { Self.absenceDateKey($0.date) == dateKey }) else {
            throw AppError.unknown(AppL10n.string("absence.override.error.unavailable"))
        }
        let data = try projectedAbsenceData(rawResponse: raw, session: session, user: user)
        let existing = (data.overrideMetadata.activeOverrides + data.overrideMetadata.reviewOverrides).first { $0.dateKey == dateKey }
        var selected = ((try? absenceLessonSelectionStore.load(scope: absenceLessonSelectionScope(session: session, user: user))) ?? .empty)
            .selectedLessonIDs(for: dateKey)
        let baseCount = day.ok + day.unsolved + day.missed
        if baseCount == lessons.count { selected = Set(lessons.map(\.id)) }
        if let existing { selected = Set(existing.allocations.filter { $0.category.contributesToBase }.compactMap(\.lessonID)) }
        let normalized = AbsenceTimetableLessonResolver.normalized
        var options: [AbsenceOverrideSubjectOption] = []
        let rawSubjects = data.rawAbsencesPerSubject
        for (index, row) in rawSubjects.enumerated() {
            guard rawSubjects.filter({ normalized($0.subjectName) == normalized(row.subjectName) }).count == 1 else { continue }
            let stableKey = data.subjectStableIDHints.indices.contains(index) ? data.subjectStableIDHints[index] : nil
            options.append(AbsenceOverrideSubjectOption(id: stableKey ?? "official-\(index)", subjectKey: stableKey, subjectName: row.subjectName))
        }
        // Keep original unhidden lesson assignments truthful even when the school
        // omitted their subject aggregate. Only hidden units require an official match.
        for lesson in lessons where !options.contains(where: { $0.subjectKey == lesson.subjectKey || normalized($0.subjectName) == normalized(lesson.subjectName) }) {
            guard rawSubjects.filter({ normalized($0.subjectName) == normalized(lesson.subjectName) }).count <= 1 else { continue }
            options.append(AbsenceOverrideSubjectOption(id: lesson.subjectKey, subjectKey: lesson.subjectKey, subjectName: lesson.subjectName))
        }
        // Without official aggregates, cached mark identities can preserve an unknown denominator.
        if raw.absencesPerSubject.isEmpty {
            let marks = (try? marksCache.load(scope: scope))?.marksResponse.subjects ?? []
            for subject in marks where !options.contains(where: { normalized($0.subjectName) == normalized(subject.trimmedName) }) {
                options.append(AbsenceOverrideSubjectOption(id: subject.id, subjectKey: subject.id, subjectName: subject.trimmedName))
            }
        }
        let editor = AbsenceOverrideEditorContext(scope: scope, overrideScope: SchoolDataScope.absenceOverrides(session: session),
            sessionGeneration: sessionGeneration, rawDay: day,
            dateKey: dateKey, lessons: lessons, selectedLessonIDs: selected, subjects: options, existingOverride: existing, data: data)
        onAbsenceOverridesChange?(scope, data)
        return editor
    }

    /// Resolves the missed lessons behind every raw absence day. Marks and
    /// selections come from local stores only; only missing timetable weeks hit
    /// the network.
    func loadAbsenceDayLessons(for data: AbsenceData, user: UserResponse?) async -> [String: AbsenceDayLessons] {
        // Offline, the stale session still reads the cached weeks.
        guard let session = (try? await validSession()) ?? (try? sessionStore.loadSession()) else { return [:] }
        let requestContext = context(for: session)
        let scope = SchoolDataScope(session: session)

        var weekStarts: [Date] = []
        var seenWeekStarts: Set<Date> = []
        for day in data.rawResponse.absences {
            guard let date = AbsenceOverrideProjection.schoolDate(day.date) else { continue }
            let monday = TimetableDates.monday(of: date)
            if seenWeekStarts.insert(monday).inserted {
                weekStarts.append(monday)
            }
        }
        let timetables = await loadTermTimetableResponses(
            weekStarts: weekStarts,
            session: session,
            progress: nil,
            maxCacheAge: Self.absenceTimetableMaxCacheAge
        )
        do {
            try validate(requestContext)
        } catch {
            return [:]
        }

        let marks = (try? marksCache.load(scope: scope))?.marksResponse.subjects ?? []
        let selections = (try? absenceLessonSelectionStore.load(
            scope: absenceLessonSelectionScope(session: session, user: user)
        )) ?? .empty
        let overridesByDate = Dictionary(
            data.overrideMetadata.activeOverrides.map { ($0.dateKey, $0) },
            uniquingKeysWith: { first, _ in first }
        )

        var result: [String: AbsenceDayLessons] = [:]
        for day in data.rawResponse.absences {
            let dateKey = AbsenceOverrideProjection.dateKey(day.date)
            guard result[dateKey] == nil else { continue }
            let timetable = timetables.responses.first { response in
                response.days.contains { AbsenceOverrideProjection.dateKey($0.date) == dateKey }
            }
            var timetableLessons: [AbsenceLessonCandidate]?
            if let timetable, let date = AbsenceOverrideProjection.schoolDate(day.date) {
                timetableLessons = AbsenceTimetableLessonResolver.candidates(on: date, in: timetable, subjects: marks)
            }
            if let resolved = AbsenceDayLessonResolver.resolve(
                day: day,
                timetableLessons: timetableLessons,
                selectedLessonIDs: selections.selectedLessonIDs(for: dateKey),
                activeOverride: overridesByDate[dateKey]
            ) {
                result[dateKey] = resolved
            }
        }
        return result
    }

    func saveAbsenceOverride(_ edit: AbsenceDayOverride, context editor: AbsenceOverrideEditorContext,
                             user: UserResponse?) async throws -> AbsenceData {
        let session = try overrideSession(scope: editor.scope, overrideScope: editor.overrideScope, generation: editor.sessionGeneration)
        guard edit.scope == editor.overrideScope, edit.dateKey == editor.dateKey,
              edit.baselineDay == editor.rawDay,
              let raw = try absenceCache.load(scope: editor.scope)?.response ?? latestAbsenceData[editor.scope]?.rawResponse else {
            throw AppError.unknown(AppL10n.string("absence.override.error.changed"))
        }
        var overrides = try absenceOverrideStore.load(scope: editor.overrideScope)
        overrides.removeAll { $0.dateKey == edit.dateKey }
        overrides.append(edit)
        let projected = try projectedAbsenceData(rawResponse: raw, session: session, user: user,
                                                 overrides: overrides, persistReconciliation: false)
        guard projected.overrideMetadata.activeOverrides.contains(where: { $0.id == edit.id }) else {
            throw AppError.unknown(AppL10n.string("absence.override.error.changed"))
        }
        try absenceOverrideStore.save((projected.overrideMetadata.activeOverrides + projected.overrideMetadata.reviewOverrides).sorted { $0.dateKey < $1.dateKey }, scope: editor.overrideScope)
        latestAbsenceData[editor.scope] = projected
        onAbsenceOverridesChange?(editor.scope, projected)
        return projected
    }

    /// Remembers which lessons a day's absence covers without removing any, and
    /// drops the day's saved edit. The timetable fallback reads the pick like
    /// one made in the Choose missed lessons sheet.
    func saveAbsenceDayLessonPick(_ lessonIDs: Set<String>, context editor: AbsenceOverrideEditorContext,
                                  user: UserResponse?) async throws -> AbsenceData {
        let session = try overrideSession(scope: editor.scope, overrideScope: editor.overrideScope, generation: editor.sessionGeneration)
        let selectionScope = absenceLessonSelectionScope(session: session, user: user)
        var selections = try absenceLessonSelectionStore.load(scope: selectionScope)
        selections.selectedLessonIDsByDate[editor.dateKey] = lessonIDs.sorted()
        try absenceLessonSelectionStore.save(selections, scope: selectionScope)
        var overrides = try absenceOverrideStore.load(scope: editor.overrideScope)
        overrides.removeAll { $0.dateKey == editor.dateKey }
        return try persistRestoredOverrides(overrides, session: session, user: user)
    }

    func restoreAbsenceOverride(dateKey: String, scope: SchoolDataScope, overrideScope: SchoolDataScope,
                                sessionGeneration generation: UUID,
                                user: UserResponse?) async throws -> AbsenceData {
        let session = try overrideSession(scope: scope, overrideScope: overrideScope, generation: generation)
        var overrides = try absenceOverrideStore.load(scope: overrideScope)
        overrides.removeAll { $0.dateKey == dateKey }
        return try persistRestoredOverrides(overrides, session: session, user: user)
    }

    func resetAbsenceOverrides(scope: SchoolDataScope, overrideScope: SchoolDataScope, sessionGeneration generation: UUID,
                              user: UserResponse?) async throws -> AbsenceData {
        let session = try overrideSession(scope: scope, overrideScope: overrideScope, generation: generation)
        return try persistRestoredOverrides([], session: session, user: user)
    }

    private func persistRestoredOverrides(_ overrides: [AbsenceDayOverride], session: StoredSession, user: UserResponse?) throws -> AbsenceData {
        let scope = SchoolDataScope(session: session)
        let raw = try absenceCache.load(scope: scope)?.response ?? latestAbsenceData[scope]?.rawResponse
            ?? AbsenceResponse(percentageThreshold: nil, absences: [], absencesPerSubject: [])
        let projected = try projectedAbsenceData(rawResponse: raw, session: session, user: user,
                                                 overrides: overrides, persistReconciliation: false)
        try absenceOverrideStore.save((projected.overrideMetadata.activeOverrides + projected.overrideMetadata.reviewOverrides).sorted { $0.dateKey < $1.dateKey }, scope: SchoolDataScope.absenceOverrides(session: session))
        latestAbsenceData[scope] = projected
        onAbsenceOverridesChange?(scope, projected)
        return projected
    }

    private func overrideSession(scope: SchoolDataScope, overrideScope: SchoolDataScope, generation: UUID) throws -> StoredSession {
        guard let session = try sessionStore.loadSession() else { throw AppError.notLoggedIn }
        guard generation == sessionGeneration, SchoolDataScope(session: session) == scope,
              SchoolDataScope.absenceOverrides(session: session) == overrideScope else { throw CancellationError() }
        func hasValue(_ value: String?) -> Bool { value?.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty == false }
        let hasIdentity = hasValue(session.linkedAccountID) || hasValue(session.bakalari?.username)
            || (session.provider == .eduPage && (hasValue(session.eduPage?.activeStudent?.id) || hasValue(session.eduPage?.userID)))
        guard hasIdentity else { throw AppError.unknown(AppL10n.string("absence.override.error.identity")) }
        return session
    }

    private static func absenceDateKey(_ value: String) -> String {
        AbsenceOverrideProjection.dateKey(value)
    }

    var supportsPermanentTimetable: Bool { currentProvider == .bakalari }

    /// Cached week for instant/offline display, if it matches the requested week.
    func loadCachedTimetable(weekContaining date: Date, kind: TimetableKind = .weekly, publishSummaries: Bool = true) -> TimetableWeek? {
        guard kind == .weekly || supportsPermanentTimetable else { return nil }
        let monday = TimetableDates.monday(of: date)
        let scope = (try? sessionStore.loadSession()).map(SchoolDataScope.init(session:))
        let cached: CachedTimetable?
        if let scope {
            cached = try? timetableCache.load(weekStart: monday, scope: scope, kind: kind)
        } else {
            cached = try? timetableCache.load(weekStart: monday, kind: kind)
        }
        guard let cached else { return nil }
        let week = TimetableMapper.makeWeek(from: cached.response, weekStart: monday, kind: kind)
        if kind == .weekly && publishSummaries {
            publishNextLessonWidgetSnapshot(for: week, weekStart: monday, cachedAt: cached.cachedAt)
            publishWatchTimetable(for: week, cachedAt: cached.cachedAt)
        }
        return week
    }

    /// Fetches and denormalizes the timetable for the week containing `date`, caching the raw response.
    func loadTimetable(weekContaining date: Date, kind: TimetableKind = .weekly, publishSummaries: Bool = true) async throws -> TimetableWeek {
        let monday = TimetableDates.monday(of: date)
        let session = try await validSession()
        let requestContext = context(for: session)
        let response = try await fetchTimetable(session: session, weekStart: monday, kind: kind)
        try validate(requestContext)
        try? timetableCache.save(response, weekStart: monday, scope: SchoolDataScope(session: session), kind: kind)
        let week = TimetableMapper.makeWeek(from: response, weekStart: monday, kind: kind)
        if kind == .weekly && publishSummaries {
            publishNextLessonWidgetSnapshot(for: week, weekStart: monday)
            publishWatchTimetable(for: week, cachedAt: dateProvider())
        }
        return week
    }

    func loadAbsencePredictionLessons(
        on date: Date,
        user: UserResponse?
    ) async throws -> [AbsenceLessonCandidate] {
        _ = user
        let weekStart = TimetableDates.monday(of: date)
        let session = try await validSession()
        let scope = SchoolDataScope(session: session)

        let response: TimetableResponse
        if let cached = try? timetableCache.load(weekStart: weekStart, scope: scope) {
            response = cached.response
        } else {
            response = try await fetchTimetable(session: session, weekStart: weekStart)
            try? timetableCache.save(response, weekStart: weekStart, scope: scope)
        }

        let marksResponse = try? await marksResponseForAbsenceFallback(session: session)
        return AbsenceTimetableLessonResolver.candidates(
            on: date,
            in: response,
            subjects: marksResponse?.subjects ?? []
        )
    }

    /// Best-effort current user, used to populate the account menu on tabs other than Marks.
    func loadUser() async -> UserResponse? {
        guard let session = try? await validSession() else { return nil }
        let requestContext = context(for: session)
        guard let user = try? await fetchUser(session: session), (try? validate(requestContext)) != nil else {
            return nil
        }
        let resolved = resolvedUser(user, session: session)
        if let resolved {
            watchSyncService?.update(user: resolved)
        }
        return resolved
    }

    /// Fetch grades independently so a slow optional source cannot delay their display.
    func loadMarks(forceRefresh: Bool = false) async throws -> MarksResponse {
        let session = try await validSession()
        let requestContext = context(for: session)
        let response = try await fetchMarks(session: session)
        try validate(requestContext)
        try marksCache.save(response, scope: SchoolDataScope(session: session))
        archiveForRecap(marks: response, scope: SchoolDataScope(session: session))
        return response
    }

    func cachedTimetableDate(weekContaining date: Date, kind: TimetableKind = .weekly) -> Date? {
        guard let session = try? sessionStore.loadSession() else { return nil }
        return try? timetableCache.load(weekStart: TimetableDates.monday(of: date), scope: SchoolDataScope(session: session), kind: kind)?.cachedAt
    }

    func loadDashboard(forceRefresh: Bool = false) async throws -> DashboardData {
        let session = try await validSession()
        let requestContext = context(for: session)
        let marksResponse = try await loadMarks(forceRefresh: forceRefresh)
        async let absenceResponse = optionalAbsenceResponse(session: session)
        async let user = optionalUser(session: session)
        let absence = await absenceResponse
        let loadedUser = await user
        try validate(requestContext)
        if let absence {
            try? absenceCache.save(absence, scope: SchoolDataScope(session: session))
            archiveForRecap(absence: absence, scope: SchoolDataScope(session: session))
        }
        let resolved = resolvedUser(loadedUser, session: session)
        if let resolved { watchSyncService?.update(user: resolved) }
        let projected = absence.map { projectAbsenceData(rawResponse: $0, session: session, user: resolved) }
        if let projected { onAbsenceDataLoaded?(SchoolDataScope(session: session), projected, dateProvider()) }
        return DashboardData(marksResponse: marksResponse, absencesPerSubject: projected?.absencesPerSubject ?? [], user: resolved)
    }

    func loadAbsence(forceRefresh: Bool = false, includeUser: Bool = true) async throws -> AbsenceData {
        let session = try await validSession()
        let scope = SchoolDataScope(session: session)
        let requestContext = context(for: session)
        async let user: UserResponse? = includeUser ? optionalUser(session: session) : nil

        let response = try await fetchAbsences(session: session)
        try validate(requestContext)
        try? absenceCache.save(response, scope: scope)
        archiveForRecap(absence: response, scope: scope)

        let resolvedAbsenceUser = resolvedUser(await user, session: session)
        try validate(requestContext)
        if let resolvedAbsenceUser {
            watchSyncService?.update(user: resolvedAbsenceUser)
        }

        let projected = projectAbsenceData(rawResponse: response, session: session, user: resolvedAbsenceUser)
        onAbsenceDataLoaded?(scope, projected, dateProvider())
        return projected
    }

    func resolveAbsencesPerSubject(
        from response: AbsenceResponse,
        user: UserResponse? = nil,
        progress: ((AbsenceSubjectResolutionProgress) async -> Void)? = nil
    ) async throws -> AbsenceData {
        let session = try await validSession()
        let requestContext = context(for: session)
        guard response.absencesPerSubject.isEmpty, !response.absences.isEmpty else {
            return projectAbsenceData(rawResponse: response, session: session, user: user)
        }
        let selectionScope = absenceLessonSelectionScope(session: session, user: user)
        var manualSelections = (try? absenceLessonSelectionStore.load(scope: selectionScope)) ?? .empty
        let scope = SchoolDataScope(session: session)
        let overrideScope = SchoolDataScope.absenceOverrides(session: session)
        let overrides = (try? absenceOverrideStore.load(scope: overrideScope)) ?? []
        mergeOverrideSelections(overrides, rawResponse: response, scope: overrideScope, into: &manualSelections)
        let marksResponse = try? await marksResponseForAbsenceFallback(session: session)
        let term = AbsenceSubjectFallback.term(for: response.absences, now: dateProvider())
        let timetables = await loadTermTimetableResponses(
            weekStarts: term.weekStarts,
            session: session,
            progress: progress,
            maxCacheAge: Self.absenceTimetableMaxCacheAge
        )
        try validate(requestContext)
        guard !timetables.responses.isEmpty else { throw AbsenceSubjectResolutionError.noUsableTimetable }
        // Re-read after the network await: local edits may have changed during this request.
        if let latestRaw = try absenceCache.load(scope: scope)?.response, latestRaw != response { throw CancellationError() }
        let currentOverrides = (try? absenceOverrideStore.load(scope: overrideScope)) ?? []
        manualSelections = (try? absenceLessonSelectionStore.load(scope: selectionScope)) ?? .empty
        mergeOverrideSelections(currentOverrides, rawResponse: response, scope: overrideScope, into: &manualSelections)
        let resolved = AbsenceSubjectFallback.makeAbsenceResult(
            from: response, timetableResponses: timetables.responses,
            subjects: marksResponse?.subjects ?? [], manualSelections: manualSelections,
            manualAllocationsByDate: AbsenceOverrideProjection.manualAllocations(for: currentOverrides, rawResponse: response, scope: overrideScope),
            validDateRange: term.start...term.end
        )
        let partial = timetables.failedWeeks > 0
        let baseline = AbsenceData(
            response: response, absencesPerSubject: resolved.absences,
            subjectResolutionSource: resolved.absences.isEmpty ? .unavailable : (partial ? .partialSynthesized : .synthesized),
            subjectResolutionWarning: partial ? AppL10n.string("absence.subjects.partial.warning") : nil,
            subjectStableIDHints: resolved.stableIDHints,
            unresolvedPartialDays: resolved.unresolvedPartialDays, user: user
        )
        let data = projectAbsenceData(rawResponse: response, session: session, user: user, resolvedBaseline: baseline)
        onAbsenceOverridesChange?(scope, data)
        return data
    }

    func saveManualAbsenceLessonSelections(
        selectedLessonIDsByDate: [String: Set<String>],
        user: UserResponse?
    ) async throws {
        guard let session = try sessionStore.loadSession() else { throw AppError.notLoggedIn }
        let requestContext = context(for: session)
        let scope = absenceLessonSelectionScope(session: session, user: user)
        var selections = try absenceLessonSelectionStore.load(scope: scope)

        for (dateKey, lessonIDs) in selectedLessonIDsByDate {
            selections.selectedLessonIDsByDate[dateKey] = Array(lessonIDs).sorted()
        }

        try validate(requestContext)
        try absenceLessonSelectionStore.save(selections, scope: scope)
    }

    func predictSubjectAverage(subject: Subject, markText: String, weight: Int) async throws -> Double? {
        let session = try await validSession()
        let requestContext = context(for: session)
        try validate(requestContext)
        if !session.provider.capabilities.supportsRemoteWhatIf {
            guard let value = GradeMath.parseMarkValue(markText) else { return nil }
            return GradeMath.theoreticalAverage(
                existingMarks: subject.marks,
                subjectAverageText: subject.averageText,
                markValue: value,
                weight: weight
            )
        }
        let predictedSubject = try await withBakalariRetry(session: session) { current in
            try await self.client.predictSubject(
                baseURL: current.baseURL,
                accessToken: current.accessToken,
                subject: subject,
                markText: markText,
                weight: weight
            )
        }
        try validate(requestContext)
        return GradeMath.parseAverageText(predictedSubject.averageText)
    }

    // MARK: - Homework

    /// Homework comes from Bakaláři only.
    var supportsHomework: Bool { currentProvider == .bakalari }

    func loadCachedHomework() -> CachedHomework? {
        guard let session = try? sessionStore.loadSession(), session.provider == .bakalari else { return nil }
        return try? homeworkCache.load(scope: SchoolDataScope(session: session))
    }

    func loadHomework() async throws -> HomeworkResponse {
        let session = try await validSession()
        guard session.provider == .bakalari else { return HomeworkResponse(homeworks: []) }
        let requestContext = context(for: session)
        let response = try await fetchHomework(session: session)
        try validate(requestContext)
        try? homeworkCache.save(response, scope: SchoolDataScope(session: session))
        return response
    }

    /// Ticks homework off in Bakaláři, as the official app does, then in the cache.
    func setHomeworkDone(id: String, isDone: Bool) async throws {
        let session = try await validSession()
        guard session.provider == .bakalari else { return }
        try await withBakalariRetry(session: session) { current in
            try await self.client.setHomeworkDone(
                baseURL: current.baseURL, accessToken: current.accessToken, homeworkID: id, isDone: isDone
            )
        }
        let scope = SchoolDataScope(session: session)
        if var cached = try? homeworkCache.load(scope: scope)?.response,
           let index = cached.homeworks.firstIndex(where: { $0.id == id }) {
            cached.homeworks[index].done = isDone
            try? homeworkCache.save(cached, scope: scope)
        }
    }

    /// Saves a homework or Komens file in a temporary folder of its own and
    /// returns it for preview.
    func downloadAttachment(_ attachment: SchoolAttachment) async throws -> URL {
        let session = try await validSession()
        let data = try await withBakalariRetry(session: session) { current in
            try await self.client.downloadAttachment(
                baseURL: current.baseURL, accessToken: current.accessToken, attachmentID: attachment.id
            )
        }
        let folderName = attachment.id.addingPercentEncoding(withAllowedCharacters: .alphanumerics) ?? UUID().uuidString
        let folder = Self.attachmentsDirectory.appending(path: String(folderName.prefix(80)), directoryHint: .isDirectory)
        try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
        let fileName = attachment.name
            .components(separatedBy: CharacterSet(charactersIn: "/:\\"))
            .joined(separator: "-")
        let fileURL = folder.appending(path: fileName.isEmpty ? "attachment" : fileName)
        try data.write(to: fileURL, options: [.atomic, .completeFileProtection])
        return fileURL
    }

    private static var attachmentsDirectory: URL {
        FileManager.default.temporaryDirectory.appending(path: "SchoolAttachments", directoryHint: .isDirectory)
    }

    private func removeDownloadedAttachments() {
        try? FileManager.default.removeItem(at: Self.attachmentsDirectory)
    }

    private func fetchHomework(session: StoredSession) async throws -> HomeworkResponse {
        let key = requestKey(session: session)
        if let task = homeworkRequests[key] { return try await task.value }
        let task = Task { try await self.performFetchHomework(session: session) }
        homeworkRequests[key] = task
        defer { homeworkRequests[key] = nil }
        return try await task.value
    }

    /// The last month covers the Completed list; three months ahead covers long projects.
    private func performFetchHomework(session: StoredSession) async throws -> HomeworkResponse {
        let calendar = Calendar.current
        let today = calendar.startOfDay(for: dateProvider())
        let from = calendar.date(byAdding: .day, value: -30, to: today) ?? today
        let to = calendar.date(byAdding: .day, value: 90, to: today) ?? today
        return try await withBakalariRetry(session: session) { current in
            try await self.client.fetchHomeworks(baseURL: current.baseURL, accessToken: current.accessToken, from: from, to: to)
        }
    }

    // MARK: - Report cards

    /// Report cards come from Bakaláři only.
    var supportsReportCards: Bool { currentProvider == .bakalari }

    func loadCachedFinalMarks() -> CachedValue<FinalMarksResponse>? {
        guard let session = try? sessionStore.loadSession(), session.provider == .bakalari else { return nil }
        return finalMarksCache.load(scope: SchoolDataScope(session: session))
    }

    func loadFinalMarks() async throws -> FinalMarksResponse {
        let session = try await validSession()
        guard session.provider == .bakalari else { return FinalMarksResponse(terms: []) }
        let requestContext = context(for: session)
        let response = try await withBakalariRetry(session: session) { current in
            try await self.client.fetchFinalMarks(baseURL: current.baseURL, accessToken: current.accessToken)
        }
        try validate(requestContext)
        finalMarksCache.save(response, scope: SchoolDataScope(session: session))
        return response
    }

    // MARK: - Recap

    /// Every semester of marks and absence this device has seen for the account.
    func loadRecapArchive() -> RecapArchive {
        guard let session = try? sessionStore.loadSession() else { return RecapArchive() }
        return recapArchiveCache.load(scope: SchoolDataScope(session: session))?.value ?? RecapArchive()
    }

    private func archiveForRecap(marks response: MarksResponse, scope: SchoolDataScope) {
        // A new semester with no marks yet must not replace the last one.
        guard let semester = RecapArchive.semester(ofMarks: response.subjects) else { return }
        var archive = recapArchiveCache.load(scope: scope)?.value ?? RecapArchive()
        archive.marks[RecapArchive.key(for: semester)] = response
        archive.prune(now: dateProvider())
        recapArchiveCache.save(archive, scope: scope)
    }

    private func archiveForRecap(absence response: AbsenceResponse, scope: SchoolDataScope) {
        guard let semester = RecapArchive.semester(ofAbsence: response) else { return }
        var archive = recapArchiveCache.load(scope: scope)?.value ?? RecapArchive()
        archive.absence[RecapArchive.key(for: semester)] = response
        archive.prune(now: dateProvider())
        recapArchiveCache.save(archive, scope: scope)
    }

    /// The timetable from tomorrow to the end of the current semester, counted
    /// by subject. Nil after the semester's last day or when a week can't be
    /// read, so the Absence rows keep their usual line instead of a low guess.
    func loadAbsenceSemesterOutlook() async -> AbsenceSemesterOutlook? {
        guard let session = (try? await validSession()) ?? (try? sessionStore.loadSession()) else { return nil }
        let requestContext = context(for: session)
        let calendar = TimetableDates.weekCalendar
        let now = dateProvider()
        let termEnd = AbsenceSubjectFallback.termEnd(containing: now, calendar: calendar)
        guard let start = calendar.date(byAdding: .day, value: 1, to: calendar.startOfDay(for: now)),
              start <= termEnd
        else { return nil }

        var weekStarts: [Date] = []
        var monday = TimetableDates.monday(of: start)
        while monday <= termEnd {
            weekStarts.append(monday)
            monday = TimetableDates.addingWeeks(1, to: monday)
        }
        let loaded = await loadTermTimetableResponses(
            weekStarts: weekStarts,
            session: session,
            progress: nil,
            maxCacheAge: 6 * 60 * 60
        )
        guard (try? validate(requestContext)) != nil, loaded.failedWeeks == 0 else { return nil }

        let marks = (try? marksCache.load(scope: SchoolDataScope(session: session)))?.marksResponse.subjects ?? []
        return AbsenceSemesterOutlook.make(
            timetables: loaded.responses,
            markSubjects: marks,
            from: start,
            through: termEnd,
            calendar: calendar
        )
    }

    /// The weeks from `start` up to `end`, cached ones first, the rest four at a time.
    func loadTimetableWeeks(from start: Date, to end: Date) async -> [TimetableWeek] {
        guard let session = (try? await validSession()) ?? (try? sessionStore.loadSession()) else { return [] }
        let requestContext = context(for: session)
        var weekStarts: [Date] = []
        var monday = TimetableDates.monday(of: start)
        while monday < end {
            weekStarts.append(monday)
            monday = TimetableDates.addingWeeks(1, to: monday)
        }
        let loaded = await loadTermTimetableResponses(weekStarts: weekStarts, session: session, progress: nil)
        guard (try? validate(requestContext)) != nil else { return [] }
        return loaded.responses.compactMap { response in
            guard let first = response.days.lazy.compactMap({ MarkDateFormatter.date(from: $0.date) }).first else { return nil }
            return TimetableMapper.makeWeek(from: response, weekStart: TimetableDates.monday(of: first))
        }
    }

    // MARK: - Komens

    /// Komens comes from Bakaláři only.
    var supportsKomens: Bool { currentProvider == .bakalari }

    func loadCachedKomens() -> CachedValue<KomensSnapshot>? {
        guard let session = try? sessionStore.loadSession(), session.provider == .bakalari else { return nil }
        return komensCache.load(scope: SchoolDataScope(session: session))
    }

    func loadKomens() async throws -> KomensSnapshot {
        let session = try await validSession()
        guard session.provider == .bakalari else { return KomensSnapshot(received: [], noticeboard: []) }
        let requestContext = context(for: session)
        let snapshot = try await fetchKomens(session: session)
        try validate(requestContext)
        komensCache.save(snapshot, scope: SchoolDataScope(session: session))
        return snapshot
    }

    /// Marks a message read in Bakaláři, as the official app does when it is opened.
    func markKomensRead(id: String) async throws {
        let session = try await validSession()
        guard session.provider == .bakalari else { return }
        try await withBakalariRetry(session: session) { current in
            try await self.client.markKomensRead(baseURL: current.baseURL, accessToken: current.accessToken, messageID: id)
        }
        let scope = SchoolDataScope(session: session)
        if var cached = komensCache.load(scope: scope)?.value {
            cached.markRead(id: id)
            komensCache.save(cached, scope: scope)
        }
    }

    private func fetchKomens(session: StoredSession) async throws -> KomensSnapshot {
        let key = requestKey(session: session)
        if let task = komensRequests[key] { return try await task.value }
        let task = Task { try await self.performFetchKomens(session: session) }
        komensRequests[key] = task
        defer { komensRequests[key] = nil }
        return try await task.value
    }

    /// Older Bakaláři versions have no noticeboard; the received list still loads then.
    private func performFetchKomens(session: StoredSession) async throws -> KomensSnapshot {
        let received = try await withBakalariRetry(session: session) { current in
            try await self.client.fetchKomens(baseURL: current.baseURL, accessToken: current.accessToken, box: .received)
        }
        let noticeboard: [KomensMessageDTO]
        do {
            noticeboard = try await withBakalariRetry(session: session) { current in
                try await self.client.fetchKomens(baseURL: current.baseURL, accessToken: current.accessToken, box: .noticeboard)
            }.messages
        } catch is CancellationError {
            throw CancellationError()
        } catch {
            noticeboard = komensCache.load(scope: SchoolDataScope(session: session))?.value.noticeboard ?? []
        }
        return KomensSnapshot(received: received.messages, noticeboard: noticeboard)
    }

    func validSession() async throws -> StoredSession {
        guard let session = try sessionStore.loadSession() else {
            throw AppError.notLoggedIn
        }

        guard session.provider == .bakalari, session.isExpired else { return session }

        return try await refreshBakalariSession(force: false)
    }

    /// Single-flight wrapper: concurrent callers share one refresh so the
    /// rotating refresh token is redeemed at most once.
    private func refreshBakalariSession(force: Bool) async throws -> StoredSession {
        let generation = sessionGeneration
        if let task = bakalariRefreshTask, bakalariRefreshGeneration == generation {
            return try await task.value
        }
        let task = Task { try await performBakalariRefresh(force: force) }
        bakalariRefreshTask = task
        bakalariRefreshGeneration = generation
        defer {
            if bakalariRefreshGeneration == generation {
                bakalariRefreshTask = nil
                bakalariRefreshGeneration = nil
            }
        }
        return try await task.value
    }

    private func performBakalariRefresh(force: Bool) async throws -> StoredSession {
        guard let session = try sessionStore.loadSession() else { throw AppError.notLoggedIn }
        guard session.provider == .bakalari, force || session.isExpired else { return session }
        let requestContext = context(for: session)
        do {
            let response = try await client.refreshToken(baseURL: session.baseURL, refreshToken: session.refreshToken)
            try validate(requestContext)
            return try persistBakalariSession(from: response, baseURL: session.baseURL, credentials: session.bakalari, metadataFrom: session)
        } catch {
            try validate(requestContext)
            guard isRefreshTokenRejected(error) else { throw error }
            guard let credentials = session.bakalari,
                  !credentials.username.isEmpty,
                  !credentials.password.isEmpty
            else {
                schoolSignInRequired = true
                throw SchoolAuthenticationError.deviceSignInRequired
            }
            let response = try await client.login(baseURL: session.baseURL, username: credentials.username, password: credentials.password)
            try validate(requestContext)
            return try persistBakalariSession(from: response, baseURL: session.baseURL, credentials: credentials, metadataFrom: session)
        }
    }

    private func makeBakalariSession(
        from response: LoginResponse,
        baseURL: URL,
        credentials: BakalariCredentials?,
        metadataFrom existing: StoredSession? = nil
    ) -> StoredSession {
        StoredSession(
            accessToken: response.accessToken,
            refreshToken: response.refreshToken,
            tokenType: response.tokenType,
            expiresAt: dateProvider().addingTimeInterval(TimeInterval(response.expiresIn)),
            baseURL: baseURL,
            provider: .bakalari,
            bakalari: credentials,
            linkedAccountID: existing?.linkedAccountID,
            linkedAccountDisplayName: existing?.linkedAccountDisplayName,
            linkedAccountSchoolName: existing?.linkedAccountSchoolName
        )
    }

    @discardableResult
    private func persistBakalariSession(
        from response: LoginResponse,
        baseURL: URL,
        credentials: BakalariCredentials?,
        metadataFrom existing: StoredSession? = nil
    ) throws -> StoredSession {
        let session = makeBakalariSession(
            from: response,
            baseURL: baseURL,
            credentials: credentials,
            metadataFrom: existing
        )
        try sessionStore.save(session: session)
        schoolSignInRequired = false
        watchSyncService?.update(session: session)
        return session
    }

    /// Runs a Bakaláři request and, if the access token is rejected (HTTP 401),
    /// forces a refresh/re-login and retries the request once.
    private func withBakalariRetry<Value>(
        session: StoredSession,
        operation: (StoredSession) async throws -> Value
    ) async throws -> Value {
        let requestContext = context(for: session)
        try validate(requestContext)
        do {
            let result = try await operation(session)
            try validate(requestContext)
            return result
        } catch {
            try validate(requestContext)
            guard session.provider == .bakalari, isAccessTokenRejected(error) else { throw error }
            // Another request may already have rotated this token. Reuse its result.
            let latest = try sessionStore.loadSession()
            let refreshed: StoredSession
            if let latest, latest.accessToken != session.accessToken {
                refreshed = latest
            } else {
                refreshed = try await refreshBakalariSession(force: true)
            }
            try validate(requestContext)
            let result = try await operation(refreshed)
            try validate(requestContext)
            return result
        }
    }

    /// A rejected refresh token surfaces as HTTP 400 (`invalid_grant` /
    /// "token already redeemed") or 401 from the token endpoint.
    private func isRefreshTokenRejected(_ error: Error) -> Bool {
        if case BakalariAPIError.httpStatus(let status, _) = error {
            return status == 400 || status == 401
        }
        return false
    }

    /// An access token rejected mid-session surfaces as HTTP 401 on a data call.
    private func isAccessTokenRejected(_ error: Error) -> Bool {
        if case BakalariAPIError.httpStatus(401, _) = error {
            return true
        }
        return false
    }

    private func fetchMarks(session: StoredSession) async throws -> MarksResponse {
        let key = requestKey(session: session)
        if let task = markRequests[key] { return try await task.value }
        let task = Task { try await self.performFetchMarks(session: session) }
        markRequests[key] = task
        defer { markRequests[key] = nil }
        return try await task.value
    }

    private func performFetchMarks(session: StoredSession) async throws -> MarksResponse {
        switch session.provider {
        case .bakalari:
            return try await withBakalariRetry(session: session) { current in
                try await self.client.fetchMarks(baseURL: current.baseURL, accessToken: current.accessToken)
            }
        case .eduPage:
            return try await withEduPageSession(session) { data in
                try await self.eduPageClient.fetchMarks(baseURL: session.baseURL, session: data)
            }
        }
    }

    private func fetchAbsences(session: StoredSession) async throws -> AbsenceResponse {
        let key = requestKey(session: session)
        if let task = absenceRequests[key] { return try await task.value }
        let task = Task { try await self.performFetchAbsences(session: session) }
        absenceRequests[key] = task
        defer { absenceRequests[key] = nil }
        return try await task.value
    }

    private func performFetchAbsences(session: StoredSession) async throws -> AbsenceResponse {
        let response: AbsenceResponse
        switch session.provider {
        case .bakalari:
            response = try await withBakalariRetry(session: session) { current in
                try await self.client.fetchAbsences(baseURL: current.baseURL, accessToken: current.accessToken)
            }
        case .eduPage:
            response = try await withEduPageSession(session) { data in
                try await self.eduPageClient.fetchAbsences(baseURL: session.baseURL, session: data)
            }
        }
        // A day whose every entry a teacher deleted can come back with all
        // zeros; it is no longer an absence day.
        return AbsenceResponse(
            percentageThreshold: response.percentageThreshold,
            absences: response.absences.filter { AbsenceCounts(day: $0).entryCount > 0 },
            absencesPerSubject: response.absencesPerSubject
        )
    }

    private func fetchUser(session: StoredSession) async throws -> UserResponse {
        let key = requestKey(session: session)
        if let task = userRequests[key] { return try await task.value }
        let task = Task { try await self.performFetchUser(session: session) }
        userRequests[key] = task
        defer { userRequests[key] = nil }
        return try await task.value
    }

    private func performFetchUser(session: StoredSession) async throws -> UserResponse {
        switch session.provider {
        case .bakalari:
            return try await withBakalariRetry(session: session) { current in
                try await self.client.fetchUser(baseURL: current.baseURL, accessToken: current.accessToken)
            }
        case .eduPage:
            return try await withEduPageSession(session) { data in
                try await self.eduPageClient.fetchUser(baseURL: session.baseURL, session: data)
            }
        }
    }

    private func fetchTimetable(session: StoredSession, weekStart: Date, kind: TimetableKind = .weekly) async throws -> TimetableResponse {
        let key = requestKey(session: session, suffix: kind.rawValue + "-" + TimetableDates.apiDateString(weekStart))
        if let task = timetableRequests[key] { return try await awaitTimetableRequest(task) }
        let task = Task {
            defer { self.timetableRequests[key] = nil }
            return try await self.performFetchTimetable(session: session, weekStart: weekStart, kind: kind)
        }
        timetableRequests[key] = task
        return try await awaitTimetableRequest(task)
    }

    /// The absence resolver's deadline cancels its waiter, not another screen's shared fetch.
    private func awaitTimetableRequest(_ task: Task<TimetableResponse, Error>) async throws -> TimetableResponse {
        let waiter = TimetableRequestWaiter()
        return try await withTaskCancellationHandler {
            try await withCheckedThrowingContinuation { continuation in
                waiter.continuation = continuation
                if Task.isCancelled { waiter.finish(.failure(CancellationError())) }
                else { Task { waiter.finish(await task.result) } }
            }
        } onCancel: {
            Task { @MainActor in waiter.finish(.failure(CancellationError())) }
        }
    }

    private func performFetchTimetable(session: StoredSession, weekStart: Date, kind: TimetableKind) async throws -> TimetableResponse {
        switch session.provider {
        case .bakalari:
            return try await withBakalariRetry(session: session) { current in
                if kind == .permanent {
                    return try await self.client.fetchPermanentTimetable(
                        baseURL: current.baseURL,
                        accessToken: current.accessToken
                    )
                }
                return try await self.client.fetchTimetable(
                    baseURL: current.baseURL,
                    accessToken: current.accessToken,
                    date: weekStart
                )
            }
        case .eduPage:
            guard kind == .weekly else {
                throw AppError.unknown(AppL10n.string("timetable.permanent.unavailable"))
            }
            return try await withEduPageSession(session) { data in
                try await self.eduPageClient.fetchTimetable(
                    baseURL: session.baseURL,
                    session: data,
                    weekStart: weekStart
                )
            }
        }
    }

    private func withEduPageSession<Value>(
        _ stored: StoredSession,
        operation: (EduPageSessionData) async throws -> Value
    ) async throws -> Value {
        guard let data = stored.eduPage else { throw SchoolAuthenticationError.sessionExpired }
        let requestContext = context(for: stored)
        try validate(requestContext)
        do {
            let result = try await operation(data)
            try validate(requestContext)
            return result
        } catch SchoolAuthenticationError.sessionExpired {
            try validate(requestContext)
            let refreshed = try await eduPageClient.restore(data, baseURL: stored.baseURL)
            try validate(requestContext)
            var updated = stored
            updated.accessToken = refreshed.sessionID
            updated.eduPage = refreshed
            try sessionStore.save(session: updated)
            watchSyncService?.update(session: updated)
            let result = try await operation(refreshed)
            try validate(requestContext)
            return result
        }
    }

    private func optionalAbsenceResponse(session: StoredSession) async -> AbsenceResponse? {
        do {
            return try await fetchAbsences(session: session)
        } catch {
            return nil
        }
    }

    private func optionalUser(session: StoredSession) async -> UserResponse? {
        try? await fetchUser(session: session)
    }

    private func resolvedUser(_ user: UserResponse?, session: StoredSession) -> UserResponse? {
        guard let user else { return nil }

        if let displaySchoolName = user.displaySchoolName {
            return user.schoolName == displaySchoolName ? user : user.replacingSchoolName(displaySchoolName)
        }

        guard let schoolDirectoryProvider,
              let cachedDirectory = try? schoolDirectoryProvider.loadCachedDirectory(),
              let directorySchoolName = SchoolNameResolver.directoryName(for: session.baseURL, in: cachedDirectory.schools)
        else {
            return user.replacingSchoolName(nil)
        }

        return user.replacingSchoolName(directorySchoolName)
    }

    private func marksResponseForAbsenceFallback(session: StoredSession) async throws -> MarksResponse {
        let requestContext = context(for: session)
        try validate(requestContext)
        let scope = SchoolDataScope(session: session)
        if let cached = try? marksCache.load(scope: scope) {
            return cached.marksResponse
        }

        let response = try await fetchMarks(session: session)
        try validate(requestContext)
        try? marksCache.save(response, scope: scope)
        return response
    }

    private func absenceLessonSelectionScope(
        session: StoredSession,
        user: UserResponse?
    ) -> AbsenceLessonSelectionScope {
        let userID = user?.userUID.trimmingCharacters(in: .whitespacesAndNewlines)
        return AbsenceLessonSelectionScope(
            baseURL: session.baseURL.absoluteString,
            userID: userID?.isEmpty == false ? userID! : "unknown-user"
        )
    }

    /// How long the absence fallback trusts a timetable week that isn't settled yet.
    static let absenceTimetableMaxCacheAge: TimeInterval = 6 * 60 * 60

    /// A week's actual timetable stops changing once the class book is filled
    /// in. Schools often enter events, class absences and fixes days after the
    /// lesson, so only a copy saved a week after the week ended is final.
    static func isSettledTimetableWeek(
        weekStart: Date,
        cachedAt: Date,
        calendar: Calendar = TimetableDates.weekCalendar
    ) -> Bool {
        guard let settledAt = calendar.date(byAdding: .day, value: 14, to: TimetableDates.monday(of: weekStart)) else {
            return false
        }
        return cachedAt >= settledAt
    }

    /// `maxCacheAge` refetches cached weeks older than that unless the copy is
    /// settled, falling back to the old copy when the fetch fails. Weeks that
    /// may still change (future ones, or past ones the school is still
    /// editing) are refetched; settled past weeks never are.
    private func loadTermTimetableResponses(
        weekStarts: [Date],
        session: StoredSession,
        progress: ((AbsenceSubjectResolutionProgress) async -> Void)?,
        maxCacheAge: TimeInterval? = nil
    ) async -> TermTimetableLoadResult {
        let totalWeeks = weekStarts.count
        var loaded: [LoadedTimetableWeek] = []
        var missingWeekStarts: [Date] = []
        var staleByWeekStart: [Date: TimetableResponse] = [:]
        var lastPublishedCompletedWeeks: Int?
        let now = dateProvider()

        func publishProgress(force: Bool = false, completedWeeks: Int) async {
            guard let progress else { return }
            let shouldPublish = force
                || lastPublishedCompletedWeeks == nil
                || completedWeeks == totalWeeks
                || completedWeeks - (lastPublishedCompletedWeeks ?? 0) >= 2

            guard shouldPublish else { return }
            lastPublishedCompletedWeeks = completedWeeks
            await progress(
                AbsenceSubjectResolutionProgress(
                    loadedWeeks: loaded.count,
                    completedWeeks: completedWeeks,
                    totalWeeks: totalWeeks
                )
            )
        }

        for weekStart in weekStarts {
            if let cached = try? timetableCache.load(weekStart: weekStart, scope: SchoolDataScope(session: session)) {
                if let maxCacheAge, now.timeIntervalSince(cached.cachedAt) >= maxCacheAge,
                   !Self.isSettledTimetableWeek(weekStart: weekStart, cachedAt: cached.cachedAt) {
                    staleByWeekStart[weekStart] = cached.response
                    missingWeekStarts.append(weekStart)
                } else {
                    loaded.append(LoadedTimetableWeek(weekStart: weekStart, response: cached.response))
                }
            } else {
                missingWeekStarts.append(weekStart)
            }
        }

        var completedWeeks = loaded.count
        await publishProgress(force: true, completedWeeks: completedWeeks)

        let batchSize = 4
        var failedWeeks = 0

        await withTaskGroup(of: TimetableWeekLoadOutcome.self) { group in
            var nextMissingIndex = 0
            let initialCount = min(batchSize, missingWeekStarts.count)

            for _ in 0..<initialCount {
                let weekStart = missingWeekStarts[nextMissingIndex]
                nextMissingIndex += 1
                group.addTask {
                    await self.loadUncachedRawTimetableWithTimeout(
                        weekStart: weekStart,
                        session: session
                    )
                }
            }

            while let outcome = await group.next() {
                completedWeeks += 1

                if let response = outcome.response ?? staleByWeekStart[outcome.weekStart] {
                    loaded.append(LoadedTimetableWeek(weekStart: outcome.weekStart, response: response))
                } else {
                    failedWeeks += 1
                }

                await publishProgress(
                    force: completedWeeks == totalWeeks,
                    completedWeeks: completedWeeks
                )

                if nextMissingIndex < missingWeekStarts.count {
                    let weekStart = missingWeekStarts[nextMissingIndex]
                    nextMissingIndex += 1
                    group.addTask {
                        await self.loadUncachedRawTimetableWithTimeout(
                            weekStart: weekStart,
                            session: session
                        )
                    }
                }
            }
        }

        return TermTimetableLoadResult(
            responses: loaded
                .sorted { $0.weekStart < $1.weekStart }
                .map(\.response),
            loadedWeeks: loaded.count,
            totalWeeks: totalWeeks,
            failedWeeks: failedWeeks
        )
    }

    private func loadUncachedRawTimetableWithTimeout(
        weekStart: Date,
        session: StoredSession
    ) async -> TimetableWeekLoadOutcome {
        let requestContext = context(for: session)
        do {
            let response = try await withThrowingTaskGroup(of: TimetableResponse.self) { group in
                group.addTask {
                    try await self.fetchTimetable(session: session, weekStart: weekStart)
                }
                group.addTask {
                    try await Task.sleep(nanoseconds: self.timetableFetchTimeoutNanoseconds)
                    throw AbsenceSubjectResolutionError.timetableTimeout
                }

                guard let response = try await group.next() else {
                    throw AbsenceSubjectResolutionError.timetableTimeout
                }

                group.cancelAll()
                return response
            }
            try validate(requestContext)
            try? self.timetableCache.save(response, weekStart: weekStart, scope: SchoolDataScope(session: session))
            return TimetableWeekLoadOutcome(weekStart: weekStart, response: response)
        } catch {
            return TimetableWeekLoadOutcome(weekStart: weekStart, response: nil)
        }
    }

    private func publishNextLessonWidgetSnapshot(for week: TimetableWeek, weekStart: Date, cachedAt: Date? = nil) {
        #if canImport(WidgetKit) && (os(iOS) || os(macOS))
        guard let nextLessonWidgetStore else { return }

        let lessons = NextLessonWidgetSnapshotBuilder.lessons(from: week)
        try? nextLessonWidgetStore.updateLessons(lessons, forWeekStarting: weekStart, cachedAt: cachedAt ?? dateProvider())
        WidgetCenter.shared.reloadTimelines(ofKind: NextLessonWidgetConstants.widgetKind)
        #endif
    }

    private func publishWatchTimetable(for week: TimetableWeek, cachedAt: Date) {
        #if !os(macOS)
        watchSyncService?.update(timetable: WatchPayloadBuilder.timetable(from: week, cachedAt: cachedAt))
        #endif
    }
}

@MainActor
private final class TimetableRequestWaiter {
    var continuation: CheckedContinuation<TimetableResponse, Error>?
    func finish(_ result: Result<TimetableResponse, Error>) {
        continuation?.resume(with: result)
        continuation = nil
    }
}

private struct TermTimetableLoadResult {
    let responses: [TimetableResponse]
    let loadedWeeks: Int
    let totalWeeks: Int
    let failedWeeks: Int
}

private struct LoadedTimetableWeek {
    let weekStart: Date
    let response: TimetableResponse
}

private struct TimetableWeekLoadOutcome {
    let weekStart: Date
    let response: TimetableResponse?
}

private enum AbsenceSubjectResolutionError: LocalizedError {
    case noUsableTimetable
    case timetableTimeout

    var errorDescription: String? {
        switch self {
        case .noUsableTimetable:
            return AppL10n.string("absence.subjects.error.noTimetable")
        case .timetableTimeout:
            return AppL10n.string("absence.subjects.error.timeout")
        }
    }
}
