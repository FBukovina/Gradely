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
    /// Club debug's founding member switch, like `debugLevelKey`.
    static let debugFoundingKey = "club.debug.founding"
    /// Club debug: every monthly icon counts as collected.
    static let debugAllDropsKey = "club.debug.allDrops"
    private static let statusKeyPrefix = "club.status."
    /// The level whose celebration this device has shown, per Gradey ID.
    private static let celebratedLevelKeyPrefix = "club.celebratedLevel."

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
    private(set) var customTheme: ClubCustomTheme?
    private(set) var isIssuingGift = false
    private var savedCardDesign: ClubCardDesign

    // A previous account or a debug override may have unlocked another print.
    var cardDesign: ClubCardDesign {
        savedCardDesign.requiredLevel <= level ? savedCardDesign : .orbit
    }

    func selectCardDesign(_ design: ClubCardDesign) {
        guard design.requiredLevel <= level else { return }
        savedCardDesign = design
        defaults.set(design.rawValue, forKey: "club.card.design")
    }
    private(set) var selectedIcon: ClubAppIcon?
    /// Club debug's founding member switch, nil for the server's.
    private(set) var debugFoundingOverride: Bool?
    private(set) var debugAllDrops: Bool
    private(set) var isClaimingDrop = false
    /// Why the last monthly icon couldn't be collected.
    var dropErrorMessage: String?
    private(set) var isSavingNotifications = false
    /// A level-up or a collected icon to celebrate. The app shows it over
    /// whatever is on screen, once.
    private(set) var pendingCelebration: GradeyClubCelebration?
    /// Set while the Club page is on screen, so it shows celebrations itself
    /// and the main window doesn't show the same one too.
    var isClubPageVisible = false

    @ObservationIgnored private var client: (any GradeyClubClient)?
    @ObservationIgnored private var authClient: (any GradeyAuthClient)?
    @ObservationIgnored private var lastRefresh: Date?
    /// The server's clock minus this device's, from the last answer.
    @ObservationIgnored private var clockOffset: TimeInterval = 0
    @ObservationIgnored private let defaults: UserDefaults

    init(defaults: UserDefaults = .standard) {
        self.defaults = defaults
        serverLevel = defaults.integer(forKey: Self.levelKey)
        debugLevelOverride = defaults.object(forKey: Self.debugLevelKey) as? Int
        pendingCode = defaults.string(forKey: Self.pendingCodeKey)
        if let data = defaults.data(forKey: "club.customTheme") {
            customTheme = try? JSONDecoder().decode(ClubCustomTheme.self, from: data)
        }
        selectedAccent = defaults.string(forKey: Self.accentKey).flatMap(ClubTheme.init(rawValue:))
        savedCardDesign = defaults.string(forKey: "club.card.design").flatMap(ClubCardDesign.init(rawValue:)) ?? .orbit
        selectedIcon = defaults.string(forKey: Self.iconKey).flatMap(ClubAppIcon.init(rawValue:))
        debugFoundingOverride = defaults.object(forKey: Self.debugFoundingKey) as? Bool
        debugAllDrops = defaults.bool(forKey: Self.debugAllDropsKey)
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
    var isFifty: Bool { level >= GradeyClub.fiftyLevel }
    var activeCustomTheme: ClubCustomTheme? { isFifty ? customTheme : nil }

    func selectCustomTheme(_ theme: ClubCustomTheme) {
        guard isFifty else { return }
        customTheme = theme
        defaults.set(try? JSONEncoder().encode(theme), forKey: "club.customTheme")
    }

    /// The accent colour in use: the member's pick, if it's unlocked.
    var activeAccent: ClubTheme? {
        selectedAccent.flatMap { isUnlocked($0) ? $0 : nil }
    }

    /// The app icon in use: the member's pick, if it's unlocked.
    var activeIcon: ClubAppIcon? {
        selectedIcon.flatMap { isUnlocked($0) ? $0 : nil }
    }

    func isUnlocked(_ theme: ClubTheme) -> Bool {
        level >= theme.requiredLevel
    }

    /// Gradients come with membership. The other sets use level, founding
    /// status or a monthly claim.
    func isUnlocked(_ icon: ClubAppIcon) -> Bool {
        if let theme = icon.theme { return isUnlocked(theme) }
        guard isMember else { return false }
        if icon.isGradient { return true }
        if icon == .founding { return isFounding }
        if let art = icon.drop { return isCollected(art) }
        return false
    }

    /// The member card, nil before the server has made one (or while Club
    /// debug tries a level the account doesn't have).
    var member: GradeyClubMember? {
        guard isVisible, isMember else { return nil }
        return status?.member
    }

    var isFounding: Bool {
        guard isMember else { return false }
        if debugAllowed, let debugFoundingOverride { return debugFoundingOverride }
        return status?.member?.founding == true
    }

    /// Whether someone who joins now still becomes a founding member.
    var isFoundingOpen: Bool {
        status?.foundingOpen == true
    }

    // MARK: Monthly icons

    /// Now by the server's clock, so a drop's month doesn't depend on how
    /// the device's clock is set.
    var serverNow: Date { Date.now.addingTimeInterval(clockOffset) }

    /// The drops the app has art for, oldest first.
    var drops: [(drop: GradeyClubDrop, art: ClubDropArt)] {
        (status?.drops ?? []).compactMap { drop in
            ClubDropArt(rawValue: drop.id).map { (drop, $0) }
        }
    }

    /// This month's icon, if one is on.
    var currentDrop: (drop: GradeyClubDrop, art: ClubDropArt)? {
        let now = serverNow
        return drops.first { $0.drop.isOn(at: now) }
    }

    func isCollected(_ art: ClubDropArt) -> Bool {
        if debugAllowed, debugAllDrops { return true }
        return drops.first { $0.art == art }?.drop.isClaimed == true
    }

    /// Keeps this month's icon. True when it went through.
    @discardableResult
    func claimCurrentDrop() async -> Bool {
        dropErrorMessage = nil
        guard let current = currentDrop, let client, let authClient, !isClaimingDrop else { return false }
        isClaimingDrop = true
        defer { isClaimingDrop = false }
        do {
            let session = try await authClient.validSession()
            let updated = try await client.claimDrop(id: current.drop.id, gradeySession: session)
            guard session.account.id == currentAccountID else { return false }
            apply(updated)
            save(updated, for: session.account.id)
            pendingCelebration = GradeyClubCelebration(kind: .icon(current.art.icon))
            return true
        } catch let error as GradeyClubRedeemError {
            dropErrorMessage = error.localizedMessage
            return false
        } catch {
            dropErrorMessage = (error as? LocalizedError)?.errorDescription ?? error.localizedDescription
            return false
        }
    }

    // MARK: Notifications

    var notificationSettings: GradeyClubNotificationSettings {
        status?.notifications ?? GradeyClubNotificationSettings(friends: true, drops: false)
    }

    func setNotifications(friends: Bool? = nil, drops: Bool? = nil) async {
        guard let client, let authClient, !isSavingNotifications else { return }
        isSavingNotifications = true
        defer { isSavingNotifications = false }
        if var status {
            var settings = notificationSettings
            if let friends { settings.friends = friends }
            if let drops { settings.drops = drops }
            status.notifications = settings
            self.status = status
        }
        do {
            let session = try await authClient.validSession()
            let updated = try await client.setNotifications(friends: friends, drops: drops, gradeySession: session)
            guard session.account.id == currentAccountID else { return }
            apply(updated)
            save(updated, for: session.account.id)
        } catch {
            await refresh(force: true)
        }
        if friends == true || drops == true {
            await GradeyClubNotificationPermission.requestIfNeeded()
        }
    }

    // MARK: Celebrations

    func dismissCelebration() {
        pendingCelebration = nil
    }

    /// Queues "you're in" or "level up" when the level went past the last
    /// one celebrated on this device for this Gradey ID.
    private func checkForLevelCelebration() {
        guard isVisible, let accountID = currentAccountID else { return }
        let key = Self.celebratedLevelKeyPrefix + accountID
        let celebrated = defaults.object(forKey: key) as? Int ?? 0
        if level > celebrated {
            defaults.set(level, forKey: key)
            pendingCelebration = GradeyClubCelebration(kind: .level(level))
        } else if level < celebrated {
            // Club debug went down a level; going back up celebrates again.
            defaults.set(level, forKey: key)
        }
    }

    func selectAccent(_ theme: ClubTheme?) {
        guard theme.map(isUnlocked) ?? true else { return }
        customTheme = nil
        defaults.removeObject(forKey: "club.customTheme")
        selectedAccent = theme
        defaults.set(theme?.rawValue, forKey: Self.accentKey)
    }

    func selectIcon(_ icon: ClubAppIcon?) {
        guard icon.map(isUnlocked) ?? true else { return }
        selectedIcon = icon
        defaults.set(icon?.rawValue, forKey: Self.iconKey)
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
        checkForLevelCelebration()
    }

    /// Tries founding membership on this device, or the server's with nil.
    func setDebugFounding(_ founding: Bool?) {
        guard debugAllowed else { return }
        let iconBefore = activeIcon
        debugFoundingOverride = founding
        if let founding {
            defaults.set(founding, forKey: Self.debugFoundingKey)
        } else {
            defaults.removeObject(forKey: Self.debugFoundingKey)
        }
        if activeIcon != iconBefore {
            Task { await SeasonalAppIcon.apply() }
        }
    }

    func setDebugAllDrops(_ enabled: Bool) {
        guard debugAllowed else { return }
        let iconBefore = activeIcon
        debugAllDrops = enabled
        defaults.set(enabled, forKey: Self.debugAllDropsKey)
        if activeIcon != iconBefore {
            Task { await SeasonalAppIcon.apply() }
        }
    }

    /// Shows a celebration right away, to check how it looks.
    func showDebugCelebration(_ celebration: GradeyClubCelebration) {
        guard debugAllowed else { return }
        pendingCelebration = celebration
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
            guard session.account.id == currentAccountID, !Task.isCancelled else { return }
            lastRefresh = .now
            if let serverTime = loaded.serverTime {
                clockOffset = serverTime.timeIntervalSinceNow
            }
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

    /// Only the actual server level can unlock a transferable reward.
    func issueGift() async throws -> String {
        guard isFifty, serverLevel >= GradeyClub.fiftyLevel, !isIssuingGift,
              let account = currentAccountID, let client, let authClient else {
            throw GradeyClubRedeemError.giftLocked
        }
        isIssuingGift = true
        defer { isIssuingGift = false }
        let session = try await authClient.validSession()
        guard session.account.id == account else { throw CancellationError() }
        do {
            let code = try await client.issueGift(gradeySession: session)
            guard account == currentAccountID, isFifty else { throw CancellationError() }
            return code
        } catch GradeyClubRedeemError.giftUsed {
            await refresh(force: true)
            throw GradeyClubRedeemError.giftUsed
        }
    }

    func claimGift(_ rawCode: String) async throws {
        guard !isRedeeming, let account = currentAccountID, let client, let authClient else {
            throw GradeyClubRedeemError.noProfile
        }
        // Share sheets can attach the explanatory message to the code.
        let text = rawCode.uppercased()
        guard let range = text.range(of: "(?<![A-Z0-9])G50-[0-9A-F]{32}(?![A-Z0-9])", options: .regularExpression) else {
            throw GradeyClubRedeemError.invalidGift
        }
        let code = String(text[range])
        isRedeeming = true
        defer { isRedeeming = false }
        let session = try await authClient.validSession()
        guard session.account.id == account else { throw CancellationError() }
        let updated = try await client.claimGift(code: code, gradeySession: session)
        guard account == currentAccountID else { throw CancellationError() }
        forgetPendingCode()
        redeemErrorMessage = nil
        lastRefresh = .now
        apply(updated)
        save(updated, for: account)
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
            guard session.account.id == currentAccountID else { return false }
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
        dropErrorMessage = nil
        pendingCelebration = nil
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
        checkForLevelCelebration()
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

/// Something to celebrate full screen: a new level (1 = joined) or an icon
/// that just became yours.
struct GradeyClubCelebration: Identifiable, Equatable, Sendable {
    enum Kind: Equatable, Sendable {
        case level(Int)
        case icon(ClubAppIcon)
    }

    let id = UUID()
    var kind: Kind
}

/// Club notifications need the system's permission and this device's push
/// token on the server; mark notifications usually took care of both.
@MainActor
enum GradeyClubNotificationPermission {
    static func requestIfNeeded() async {
        // The system prompt would get in the way of the demo and UI tests.
        guard !ProcessInfo.processInfo.arguments.contains("-uiTestingMockAPI") else { return }
        let service = PushRegistrationService.shared
        switch await service.authorizationStatus() {
        case .notDetermined:
            await service.requestAuthorization()
        case .authorized:
            await service.refreshRegistrationIfAuthorized()
        default:
            break
        }
    }
}
