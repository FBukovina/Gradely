import Combine
import Foundation
import GradelyWatchShared
import WidgetKit

struct WatchAIChatMessage: Identifiable, Equatable {
    enum Role: Equatable {
        case user
        case assistant
    }

    let id: String
    let role: Role
    var text: String
    var isStreaming: Bool
}

@MainActor
final class WatchAppModel: ObservableObject {
    @Published private(set) var auth: GradelyWatchAuth?
    /// The iPhone is signed in, but its credentials only arrive in a live
    /// message, so the Watch shows the iPhone's timetable until then.
    @Published private(set) var isAwaitingCredentials = false
    @Published private(set) var user: GradelyWatchUser?
    @Published private(set) var timetable: GradelyWatchTimetable?
    @Published private(set) var supportTier: GradelyWatchSupportTier = .none
    @Published private(set) var isSyncing = false
    @Published private(set) var errorMessage: String?
    @Published private(set) var isPhoneReachable = false
    @Published var aiMessages: [WatchAIChatMessage] = []
    @Published var aiDraft = ""
    @Published private(set) var isAIStreaming = false
    @Published private(set) var aiErrorMessage: String?

    private let connectivity: WatchConnectivityClient
    private let sessionStore: WatchSessionStore
    private let timetableCache: WatchTimetableCache
    private let client: WatchBakalariClient
    private let defaults: UserDefaults
    private var hasStarted = false
    private var sessionGeneration: Int64 = 0
    /// Changes whenever the stored credentials stop belonging to the current
    /// session, so work started before that never writes them back.
    private var authEpoch = 0
    private var aiConversationID: String?
    private var aiRequestID: String?
    private var aiTimeoutTask: Task<Void, Never>?

    private static let supportTierDefaultsKey = "gradely.watch.supportTier"
    private static let sessionGenerationDefaultsKey = "gradely.watch.sessionGeneration"
    private static let awaitingCredentialsDefaultsKey = "gradely.watch.awaitingCredentials"

    init(
        connectivity: WatchConnectivityClient = WatchConnectivityClient(),
        sessionStore: WatchSessionStore = WatchSessionStore(),
        timetableCache: WatchTimetableCache = WatchTimetableCache(),
        client: WatchBakalariClient = WatchBakalariClient(),
        defaults: UserDefaults = .standard
    ) {
        self.connectivity = connectivity
        self.sessionStore = sessionStore
        self.timetableCache = timetableCache
        self.client = client
        self.defaults = defaults
        sessionGeneration = (defaults.object(forKey: Self.sessionGenerationDefaultsKey) as? NSNumber)?.int64Value ?? 0
        isAwaitingCredentials = defaults.bool(forKey: Self.awaitingCredentialsDefaultsKey)
    }

    var isSignedIn: Bool {
        auth != nil || isAwaitingCredentials
    }

    var isRecurringSupporter: Bool {
        supportTier.isRecurringSupporter
    }

    var statusTitle: String {
        if !isSignedIn {
            return String(localized: "watch.status.notSignedIn")
        }
        if let errorMessage, !errorMessage.isEmpty {
            return String(localized: "watch.status.needsAttention")
        }
        switch lessonSelection {
        case .lesson:
            return String(localized: "watch.status.timetable")
        case .noTimetable:
            return String(localized: "watch.status.syncing")
        case .noLessons:
            return String(localized: "watch.done.title")
        case .stale:
            return String(localized: "watch.stale.title")
        }
    }

    var lessonSelection: GradelyWatchLessonSelection {
        GradelyWatchSyncCodec.selectLesson(from: timetable)
    }

    var nowAndNext: GradelyWatchNowNext {
        GradelyWatchSyncCodec.nowAndNext(from: timetable)
    }

    func start() async {
        guard !hasStarted else { return }
        hasStarted = true

        if let raw = UserDefaults.standard.string(forKey: Self.supportTierDefaultsKey),
           let stored = GradelyWatchSupportTier(rawValue: raw) {
            supportTier = stored
        }

        connectivity.onPayload = { [weak self] payload in
            Task { @MainActor in
                await self?.apply(payload)
            }
        }
        connectivity.onAIEvent = { [weak self] event in
            self?.handleAIEvent(event)
        }
        connectivity.onReachabilityChange = { [weak self] reachable in
            self?.isPhoneReachable = reachable
        }
        connectivity.start()

        auth = try? sessionStore.load()
        timetable = try? timetableCache.load()
        isPhoneReachable = connectivity.isReachable
        connectivity.requestSync()

        if auth != nil {
            await refreshTimetable()
        }
    }

    func refreshTimetable() async {
        guard var currentAuth = auth ?? (try? sessionStore.load()) else {
            auth = nil
            return
        }

        let epoch = authEpoch
        isSyncing = true
        errorMessage = nil
        defer { isSyncing = false }

        do {
            if currentAuth.expiresSoon() {
                currentAuth = try await client.refresh(auth: currentAuth)
                try ensureCurrentSession(epoch)
                auth = currentAuth
                try sessionStore.save(currentAuth)
            }

            let loaded: GradelyWatchTimetable
            do {
                loaded = try await client.fetchTimetable(auth: currentAuth, weekContaining: Date())
                try ensureCurrentSession(epoch)
            } catch {
                try ensureCurrentSession(epoch)
                guard currentAuth.resolvedProvider == .eduPage || isAuthFailure(error) else { throw error }
                currentAuth = try await client.refresh(auth: currentAuth)
                try ensureCurrentSession(epoch)
                auth = currentAuth
                try sessionStore.save(currentAuth)
                loaded = try await client.fetchTimetable(auth: currentAuth, weekContaining: Date())
                try ensureCurrentSession(epoch)
            }
            timetable = loaded
            try timetableCache.save(loaded)
            WidgetCenter.shared.reloadAllTimelines()
        } catch is StaleSessionError {
            return
        } catch {
            guard epoch == authEpoch else { return }
            errorMessage = userFacingMessage(for: error)
        }
    }

    private struct StaleSessionError: Error {}

    /// A sign-out or a new session can arrive while a request is in flight;
    /// its result belongs to the old session and must be discarded.
    private func ensureCurrentSession(_ epoch: Int) throws {
        guard epoch == authEpoch else { throw StaleSessionError() }
    }

    func sendAIMessage() async {
        let text = aiDraft.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !text.isEmpty, !isAIStreaming, isRecurringSupporter else { return }

        aiDraft = ""
        aiErrorMessage = nil
        let requestID = UUID().uuidString
        let clientMessageID = UUID().uuidString
        aiRequestID = requestID
        aiMessages.append(
            WatchAIChatMessage(id: clientMessageID, role: .user, text: text, isStreaming: false)
        )
        aiMessages.append(
            WatchAIChatMessage(id: UUID().uuidString, role: .assistant, text: "", isStreaming: true)
        )
        isAIStreaming = true
        startAITimeout()

        do {
            let ack = try await connectivity.sendAIRequest(
                GradelyWatchAIStreamRequest(
                    requestID: requestID,
                    conversationID: aiConversationID,
                    clientMessageID: clientMessageID,
                    text: text
                )
            )
            if let conversationID = ack.conversationID {
                aiConversationID = conversationID
            }
            guard ack.accepted else {
                failAI(message: localizedAIErrorMessage(for: ack.errorCode))
                return
            }
        } catch {
            failAI(message: userFacingMessage(for: error))
        }
    }

    func cancelAI() {
        guard let aiRequestID else { return }
        connectivity.sendAICancel(GradelyWatchAICancel(requestID: aiRequestID))
        failAI(message: String(localized: "watch.ai.error.cancelled"))
    }

    private func handleAIEvent(_ event: GradelyWatchAIStreamEvent) {
        guard event.requestID == aiRequestID else { return }
        if let conversationID = event.conversationID {
            aiConversationID = conversationID
        }

        switch event.kind {
        case .started:
            break
        case .delta:
            guard let text = event.text,
                  let index = aiMessages.lastIndex(where: { $0.role == .assistant })
            else { return }
            aiMessages[index].text += text
        case .done:
            finishAIStream()
        case .failed:
            failAI(message: localizedAIErrorMessage(for: event.errorCode))
        }
    }

    private func startAITimeout() {
        aiTimeoutTask?.cancel()
        aiTimeoutTask = Task { [weak self] in
            try? await Task.sleep(for: .seconds(120))
            guard !Task.isCancelled else { return }
            await MainActor.run {
                self?.failAI(message: String(localized: "watch.ai.error.timeout"))
            }
        }
    }

    private func finishAIStream() {
        aiTimeoutTask?.cancel()
        aiTimeoutTask = nil
        isAIStreaming = false
        aiRequestID = nil
        if let index = aiMessages.lastIndex(where: { $0.role == .assistant }) {
            aiMessages[index].isStreaming = false
        }
    }

    private func localizedAIErrorMessage(for code: String?) -> String {
        // Relay and provider messages are diagnostics. Choose display copy on
        // the Watch so the current Watch language also applies to failures.
        switch code?.lowercased().replacingOccurrences(of: "_", with: "-") {
        case "supporter-required":
            return String(localized: "watch.ai.lock.detail")
        case "consent-required":
            return String(localized: "watch.ai.error.consentRequired")
        case "phone-unreachable":
            return String(localized: "watch.ai.error.iphoneNearby")
        case "not-configured", "accounting-blocked", "firebase-14":
            return String(localized: "watch.ai.error.unavailable")
        case "no-school-account", "unauthenticated", "firebase-16":
            return String(localized: "watch.signedOut.detail")
        case "quota-exceeded":
            return String(localized: "watch.ai.error.quotaExceeded")
        case "cancelled", "firebase-1":
            return String(localized: "watch.ai.error.cancelled")
        case "timeout", "firebase-4":
            return String(localized: "watch.ai.error.timeout")
        case "catalog-changed", "price-changed":
            return String(localized: "watch.ai.error.priceChanged")
        case "request-pending":
            return String(localized: "watch.ai.error.pending")
        case "content-filter":
            return String(localized: "watch.ai.error.contentFilter")
        case "provider-rate-limit", "firebase-8":
            return String(localized: "watch.ai.error.busy")
        case "idempotency-conflict":
            return String(localized: "watch.ai.error.changedRequest")
        case "firebase-5":
            return String(localized: "watch.ai.error.chatUnavailable")
        default:
            return String(localized: "watch.ai.error.generic")
        }
    }

    private func failAI(message: String?) {
        finishAIStream()
        if let index = aiMessages.lastIndex(where: { $0.role == .assistant }),
           aiMessages[index].text.isEmpty {
            aiMessages.remove(at: index)
        }
        aiErrorMessage = message ?? String(localized: "watch.ai.error.generic")
    }

    func apply(_ payload: GradelyWatchSyncPayload) async {
        // Live messages, application context and queued user info can arrive
        // out of order; anything older than the last session change is stale.
        guard payload.sessionGeneration >= sessionGeneration else { return }
        let isNewSession = payload.sessionGeneration > sessionGeneration
        if isNewSession {
            sessionGeneration = payload.sessionGeneration
            defaults.set(NSNumber(value: payload.sessionGeneration), forKey: Self.sessionGenerationDefaultsKey)
        }

        persist(supportTier: payload.supportTier)

        guard payload.isSignedIn else {
            discardCredentials()
            user = nil
            timetable = nil
            errorMessage = nil
            try? timetableCache.clear()
            WidgetCenter.shared.reloadAllTimelines()
            return
        }

        if let payloadAuth = payload.auth {
            if isNewSession { authEpoch += 1 }
            auth = payloadAuth
            setAwaitingCredentials(false)
            try? sessionStore.save(payloadAuth)
        } else if isNewSession || auth == nil {
            // A different school session without credentials: the old ones must
            // go, and the new ones only come in a live reply from the iPhone.
            discardCredentials()
            setAwaitingCredentials(true)
            connectivity.requestSync()
        }

        user = payload.user

        if let payloadTimetable = payload.timetable {
            timetable = payloadTimetable
            try? timetableCache.save(payloadTimetable)
            WidgetCenter.shared.reloadAllTimelines()
        }

        if auth != nil {
            await refreshTimetable()
        }
    }

    private func discardCredentials() {
        authEpoch += 1
        auth = nil
        setAwaitingCredentials(false)
        try? sessionStore.clear()
    }

    private func setAwaitingCredentials(_ awaiting: Bool) {
        isAwaitingCredentials = awaiting
        defaults.set(awaiting, forKey: Self.awaitingCredentialsDefaultsKey)
    }

    private func persist(supportTier: GradelyWatchSupportTier) {
        self.supportTier = supportTier
        UserDefaults.standard.set(supportTier.rawValue, forKey: Self.supportTierDefaultsKey)
    }

    private func isAuthFailure(_ error: Error) -> Bool {
        if case WatchBakalariError.httpStatus(401, _) = error {
            return true
        }
        return false
    }

    private func userFacingMessage(for error: Error) -> String {
        if let localizedError = error as? LocalizedError, let description = localizedError.errorDescription {
            return description
        }
        return error.localizedDescription
    }
}
