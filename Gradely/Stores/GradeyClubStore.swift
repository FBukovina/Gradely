import Foundation
import Observation

/// The signed-in Gradey ID's Club state and the perks picked with it.
///
/// One shared instance, because the perks reach places with no view model
/// to pass around: `Brand` reads the accent colour, the Recap palette and
/// logo read membership, and `SeasonalAppIcon` reads the icon. They read it
/// during `body`, so Observation repaints them when it changes.
///
/// The last status is saved per Gradey ID, so the perks work offline and
/// show at launch before the server answers.
@MainActor
@Observable
final class GradeyClubStore {
    static let shared = GradeyClubStore()

    static let pendingCodeKey = "club.pendingCode"
    static let accentKey = "club.accent"
    static let iconKey = "club.appIcon"
    static let levelKey = "club.level"
    /// Club debug's level. Only used while the server allows debug for
    /// this Gradey ID, so setting the key by hand does nothing.
    static let debugLevelKey = "club.debug.level"
    private static let statusKeyPrefix = "club.status."

    private(set) var status: GradeyClubStatus?
    /// The server's level (0 = not a member). Kept on its own so `Brand` has
    /// it at launch, before the saved status is matched to a Gradey ID.
    private(set) var serverLevel: Int
    /// Club debug's level, nil for the server's.
    private(set) var debugLevelOverride: Int?
    private(set) var isLoading = false
    private(set) var isRedeeming = false
    /// Why the last refresh failed, when there's nothing saved to show.
    private(set) var loadErrorMessage: String?
    /// Why the last code was turned down.
    var redeemErrorMessage: String?
    /// A friend's code from an invite link, waiting until this Gradey ID has
    /// a linked school account.
    private(set) var pendingCode: String?
    private(set) var selectedAccent: ClubTheme?
    private(set) var selectedIcon: ClubTheme?

    @ObservationIgnored private var client: (any GradeyClubClient)?
    @ObservationIgnored private var authClient: (any GradeyAuthClient)?
    @ObservationIgnored private var lastRefresh: Date?
    @ObservationIgnored private let defaults: UserDefaults

    init(defaults: UserDefaults = .standard) {
        self.defaults = defaults
        serverLevel = defaults.integer(forKey: Self.levelKey)
        debugLevelOverride = defaults.object(forKey: Self.debugLevelKey) as? Int
        pendingCode = defaults.string(forKey: Self.pendingCodeKey)
        selectedAccent = defaults.string(forKey: Self.accentKey).flatMap(ClubTheme.init(rawValue:))
        selectedIcon = defaults.string(forKey: Self.iconKey).flatMap(ClubTheme.init(rawValue:))
    }

    func configure(client: any GradeyClubClient, authClient: any GradeyAuthClient) {
        self.client = client
        self.authClient = authClient
        if let accountID = currentAccountID, let saved = savedStatus(for: accountID) {
            apply(saved)
        } else if currentAccountID == nil {
            clear()
        }
    }

    // MARK: Perks

    /// Whether Club shows at all: always once it launches, before that only
    /// for the Gradey IDs the server lists for Club debug.
    var isVisible: Bool { GradeyClub.isLaunched || debugAllowed }

    /// Unlocked level (0 = not a member): the server's, or Club debug's while
    /// the server allows debug for this Gradey ID. 0 while Club is hidden.
    var level: Int {
        guard isVisible else { return 0 }
        return debugAllowed ? (debugLevelOverride ?? serverLevel) : serverLevel
    }

    var isMember: Bool { level > 0 }

    /// The accent colour in use: the member's pick, if it's unlocked.
    var activeAccent: ClubTheme? {
        selectedAccent.flatMap { isUnlocked($0) ? $0 : nil }
    }

    /// The app icon in use: the member's pick, if it's unlocked.
    var activeIcon: ClubTheme? {
        selectedIcon.flatMap { isUnlocked($0) ? $0 : nil }
    }

    func isUnlocked(_ theme: ClubTheme) -> Bool {
        level >= theme.requiredLevel
    }

    func selectAccent(_ theme: ClubTheme?) {
        guard theme.map(isUnlocked) ?? true else { return }
        selectedAccent = theme
        defaults.set(theme?.rawValue, forKey: Self.accentKey)
    }

    func selectIcon(_ theme: ClubTheme?) {
        guard theme.map(isUnlocked) ?? true else { return }
        selectedIcon = theme
        defaults.set(theme?.rawValue, forKey: Self.iconKey)
        Task { await SeasonalAppIcon.apply(userInitiated: true) }
    }

    // MARK: Debug

    /// Set by the server for the Gradey IDs in CLUB_DEBUG_ACCOUNT_IDS.
    var debugAllowed: Bool { status?.debugAllowed == true }

    /// Tries a Club level on this device, or goes back to the server's with nil.
    func setDebugLevel(_ newLevel: Int?) {
        guard debugAllowed else { return }
        let iconBefore = activeIcon
        debugLevelOverride = newLevel
        if let newLevel {
            defaults.set(newLevel, forKey: Self.debugLevelKey)
        } else {
            defaults.removeObject(forKey: Self.debugLevelKey)
        }
        if activeIcon != iconBefore {
            Task { await SeasonalAppIcon.apply() }
        }
    }

    // MARK: Server

    var isSignedIn: Bool { currentAccountID != nil }

    /// Loads the Club status. Without `force`, at most once a minute, so
    /// coming back to the app doesn't hit the server every time. Before Club
    /// launches, only with debug mode on (to learn whether debug is allowed).
    func refresh(force: Bool = false) async {
        guard let client, let authClient else { return }
        guard GradeyClub.isLaunched || GradeyDebugModeStore().isEnabled else { return }
        guard currentAccountID != nil else {
            clear()
            return
        }
        if !force, let lastRefresh, Date.now.timeIntervalSince(lastRefresh) < 60 { return }
        guard !isLoading else { return }
        isLoading = true
        defer { isLoading = false }

        do {
            let session = try await authClient.validSession()
            let loaded = try await client.status(gradeySession: session)
            lastRefresh = .now
            loadErrorMessage = nil
            apply(loaded)
            save(loaded, for: session.account.id)
            await redeemPendingCodeIfPossible()
        } catch AppError.notLoggedIn {
            clear()
        } catch {
            loadErrorMessage = (error as? LocalizedError)?.errorDescription ?? error.localizedDescription
        }
    }

    /// Joins the Club through a friend's code. True when it went through.
    @discardableResult
    func redeem(_ rawCode: String) async -> Bool {
        redeemErrorMessage = nil
        guard let code = GradeyClub.extractCode(from: rawCode) else {
            redeemErrorMessage = GradeyClubRedeemError.invalidCode.localizedMessage
            return false
        }
        guard let client, let authClient, !isRedeeming else { return false }
        isRedeeming = true
        defer { isRedeeming = false }

        do {
            let session = try await authClient.validSession()
            let updated = try await client.redeem(code: code, gradeySession: session)
            forgetPendingCode()
            lastRefresh = .now
            apply(updated)
            save(updated, for: session.account.id)
            return true
        } catch let error as GradeyClubRedeemError {
            redeemErrorMessage = error.localizedMessage
            if !error.isRetryable { forgetPendingCode() }
            return false
        } catch {
            redeemErrorMessage = (error as? LocalizedError)?.errorDescription ?? error.localizedDescription
            return false
        }
    }

    /// Keeps a code from an invite link until it can be used: right away
    /// when signed in with a school account, otherwise after setup.
    func rememberInvite(code: String) {
        guard let code = GradeyClub.normalizedCode(code) else { return }
        pendingCode = code
        defaults.set(code, forKey: Self.pendingCodeKey)
    }

    func forgetPendingCode() {
        pendingCode = nil
        defaults.removeObject(forKey: Self.pendingCodeKey)
    }

    private func redeemPendingCodeIfPossible() async {
        guard let pendingCode, let status else { return }
        if status.canRedeem {
            await redeem(pendingCode)
        } else if status.joinedViaInvite != nil {
            forgetPendingCode()
        } else {
            redeemErrorMessage = GradeyClubRedeemError.tooLate.localizedMessage
            forgetPendingCode()
        }
    }

    /// Signing out takes the perks with it. The picks stay for the next
    /// sign-in, hidden until the level is back.
    func clear() {
        status = nil
        lastRefresh = nil
        loadErrorMessage = nil
        redeemErrorMessage = nil
        setLevel(0)
        Task { await SeasonalAppIcon.apply() }
    }

    // MARK: Private

    private var currentAccountID: String? {
        (try? authClient?.bootstrapSession())?.account.id
    }

    private func apply(_ newStatus: GradeyClubStatus) {
        let iconBefore = activeIcon
        status = newStatus
        setLevel(newStatus.level)
        if activeIcon != iconBefore {
            Task { await SeasonalAppIcon.apply() }
        }
    }

    private func setLevel(_ newLevel: Int) {
        guard serverLevel != newLevel else { return }
        serverLevel = newLevel
        defaults.set(newLevel, forKey: Self.levelKey)
    }

    private func savedStatus(for accountID: String) -> GradeyClubStatus? {
        guard let data = defaults.data(forKey: Self.statusKeyPrefix + accountID) else { return nil }
        return try? JSONDecoder().decode(GradeyClubStatus.self, from: data)
    }

    private func save(_ status: GradeyClubStatus, for accountID: String) {
        guard let data = try? JSONEncoder().encode(status) else { return }
        defaults.set(data, forKey: Self.statusKeyPrefix + accountID)
    }
}
