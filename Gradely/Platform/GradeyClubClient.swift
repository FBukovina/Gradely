import Foundation

/// One referral as the `club-referrals` function reports it.
struct GradeyClubReferral: Codable, Equatable, Sendable {
    enum Status: String, Codable, Sendable {
        case pending
        case qualified
        case void
    }

    var status: Status
    var joinedAt: Date?
    var rewardsAt: Date?
}

/// A member's card: their number, since when, and whether they joined
/// while Club was new.
struct GradeyClubMember: Codable, Equatable, Sendable {
    var number: Int
    var since: Date?
    var founding: Bool
}

/// One monthly Club icon. The server keeps the dates; the app ships the art
/// and shows only the drops it has art for.
struct GradeyClubDrop: Codable, Equatable, Sendable, Identifiable {
    var id: String
    var startsAt: Date
    var endsAt: Date
    var claimedAt: Date?

    var isClaimed: Bool { claimedAt != nil }

    func isOn(at date: Date) -> Bool {
        startsAt <= date && date < endsAt
    }
}

/// Which Club notifications this Gradey ID gets.
struct GradeyClubNotificationSettings: Codable, Equatable, Sendable {
    var friends: Bool
    var drops: Bool
}

/// The signed-in Gradey ID's Club state.
///
/// The fields after `redeemUntil` came with the Club rewards update, so
/// they're optional: a status saved by an older build still loads.
struct GradeyClubStatus: Codable, Equatable, Sendable {
    var code: String
    var inviteURL: URL?
    var qualifiedInvites: Int
    var pendingInvites: Int
    var invites: [GradeyClubReferral]
    var joinedViaInvite: GradeyClubReferral?
    var canRedeem: Bool
    var redeemUntil: Date?
    /// True only for the Gradey IDs the server lists for Club debug.
    var debugAllowed: Bool? = nil
    var member: GradeyClubMember? = nil
    var drops: [GradeyClubDrop]? = nil
    var notifications: GradeyClubNotificationSettings? = nil
    /// Whether someone who joins now still becomes a founding member.
    var foundingOpen: Bool? = nil
    var foundingUntil: Date? = nil
    /// The server's clock when it answered, so a drop's month doesn't
    /// depend on the device's clock.
    var serverTime: Date? = nil
    /// Never cache a bearer code in the offline Club status.
    var giftUsed: Bool? = nil

    /// Incoming invitations unlock membership but never count as outbound invites.
    var nextRewardDate: Date? {
        var pending = invites.filter { $0.status == .pending }.compactMap(\.rewardsAt)
        if !isMember, let joinedViaInvite, joinedViaInvite.status == .pending,
           let date = joinedViaInvite.rewardsAt {
            pending.append(date)
        }
        return pending.min()
    }

    var hasJoinedViaInvite: Bool {
        joinedViaInvite?.status == .qualified
    }

    var level: Int {
        GradeyClub.level(qualifiedInvites: qualifiedInvites, joinedViaInvite: hasJoinedViaInvite)
    }

    var isMember: Bool { level > 0 }
}

/// Why the server turned a code down. The raw values are the function's
/// `code` field.
enum GradeyClubRedeemError: String, Error, Equatable, Sendable {
    case invalidCode = "invalid_code"
    case ownCode = "own_code"
    case alreadyJoined = "already_joined"
    case tooLate = "too_late"
    case schoolNotLinked = "school_not_linked"
    case schoolAlreadyUsed = "school_already_used"
    case noProfile = "no_profile"
    case notMember = "not_member"
    case dropClosed = "drop_closed"
    case invalidGift = "invalid_gift"
    case giftUsed = "gift_used"
    case giftLocked = "gift_locked"

    var localizedMessage: String {
        switch self {
        case .invalidCode: AppL10n.string("club.redeem.error.invalidCode")
        case .ownCode: AppL10n.string("club.redeem.error.ownCode")
        case .alreadyJoined: AppL10n.string("club.redeem.error.alreadyJoined")
        case .tooLate: AppL10n.string("club.redeem.error.tooLate")
        case .schoolNotLinked: AppL10n.string("club.redeem.error.schoolNotLinked")
        case .schoolAlreadyUsed: AppL10n.string("club.redeem.error.schoolAlreadyUsed")
        case .noProfile: AppL10n.string("gradey.account.error.requestFailed")
        case .notMember: AppL10n.string("club.drop.error.notMember")
        case .invalidGift: AppL10n.string("club.gift.invalid")
        case .giftUsed: AppL10n.string("club.gift.used")
        case .giftLocked: AppL10n.string("club.gift.locked")
        case .dropClosed: AppL10n.string("club.drop.error.closed")
        }
    }

    /// Worth trying again later, unlike a code that's simply wrong.
    var isRetryable: Bool {
        self == .schoolNotLinked || self == .noProfile
    }
}

protocol GradeyClubClient: Sendable {
    func issueGift(gradeySession: GradeyAuthSession) async throws -> String
    func claimGift(code: String, gradeySession: GradeyAuthSession) async throws -> GradeyClubStatus
    func status(gradeySession: GradeyAuthSession) async throws -> GradeyClubStatus
    func redeem(code: String, gradeySession: GradeyAuthSession) async throws -> GradeyClubStatus
    func claimDrop(id: String, gradeySession: GradeyAuthSession) async throws -> GradeyClubStatus
    func setNotifications(friends: Bool?, drops: Bool?, gradeySession: GradeyAuthSession) async throws -> GradeyClubStatus
}

struct SupabaseGradeyClubClient: GradeyClubClient {
    private let configuration: SupabaseConfiguration?
    private let urlSession: URLSession

    init(configuration: SupabaseConfiguration? = .fromBundle(), urlSession: URLSession = .gradeyPrivate) {
        self.configuration = configuration
        self.urlSession = urlSession
    }

    func status(gradeySession: GradeyAuthSession) async throws -> GradeyClubStatus {
        try await send(["action": "status"], gradeySession: gradeySession)
    }

    func redeem(code: String, gradeySession: GradeyAuthSession) async throws -> GradeyClubStatus {
        try await send(["action": "redeem", "code": code], gradeySession: gradeySession)
    }

    func claimDrop(id: String, gradeySession: GradeyAuthSession) async throws -> GradeyClubStatus {
        try await send(["action": "claim_drop", "dropId": id], gradeySession: gradeySession)
    }

    func setNotifications(friends: Bool?, drops: Bool?, gradeySession: GradeyAuthSession) async throws -> GradeyClubStatus {
        var body: [String: ClubRequestValue] = ["action": .text("preferences")]
        if let friends { body["friends"] = .flag(friends) }
        if let drops { body["drops"] = .flag(drops) }
        return try await send(body, gradeySession: gradeySession)
    }

    private struct Gift: Decodable { let giftCode: String }

    func issueGift(gradeySession: GradeyAuthSession) async throws -> String {
        let gift: Gift = try await send(["action": .text("issue_gift")], gradeySession: gradeySession)
        return gift.giftCode
    }

    func claimGift(code: String, gradeySession: GradeyAuthSession) async throws -> GradeyClubStatus {
        try await send(["action": "claim_gift", "code": code], gradeySession: gradeySession)
    }

    private func send(_ body: [String: String], gradeySession: GradeyAuthSession) async throws -> GradeyClubStatus {
        try await send(body.mapValues(ClubRequestValue.text), gradeySession: gradeySession)
    }

    /// A request field: the function takes strings and, for preferences,
    /// true or false.
    private enum ClubRequestValue: Encodable {
        case text(String)
        case flag(Bool)

        func encode(to encoder: Encoder) throws {
            var container = encoder.singleValueContainer()
            switch self {
            case .text(let value): try container.encode(value)
            case .flag(let value): try container.encode(value)
            }
        }
    }

    private func send<Response: Decodable>(_ body: [String: ClubRequestValue], gradeySession: GradeyAuthSession) async throws -> Response {
        guard let configuration else { throw GradeyAuthError.notConfigured }
        var request = URLRequest(url: configuration.url.appending(path: "functions/v1/club-referrals"))
        request.httpMethod = "POST"
        request.setValue(configuration.anonKey, forHTTPHeaderField: "apikey")
        request.setValue(gradeySession.authorizationHeader, forHTTPHeaderField: "Authorization")
        request.setValue("application/json", forHTTPHeaderField: "Accept")
        request.setValue("application/json; charset=utf-8", forHTTPHeaderField: "Content-Type")
        request.httpBody = try JSONEncoder().encode(body)

        let (data, response) = try await urlSession.data(for: request)
        guard let httpResponse = response as? HTTPURLResponse else {
            throw GradeyAuthError.server(AppL10n.string("gradey.account.error.invalidResponse"))
        }
        if httpResponse.statusCode == 409 || httpResponse.statusCode == 500,
           let refusal = try? JSONDecoder().decode(Refusal.self, from: data),
           let error = GradeyClubRedeemError(rawValue: refusal.code) {
            throw error
        }
        guard (200..<300).contains(httpResponse.statusCode) else {
            throw GradeyAuthError.server(AppL10n.string("gradey.account.error.requestFailed"))
        }
        return try Self.decoder.decode(Response.self, from: data)
    }

    private struct Refusal: Decodable {
        var code: String
    }

    static let decoder: JSONDecoder = {
        let decoder = JSONDecoder()
        // Postgres writes fractional seconds and an offset.
        decoder.dateDecodingStrategy = .custom { decoder in
            let container = try decoder.singleValueContainer()
            let value = try container.decode(String.self)
            if let date = clubDate(value) { return date }
            throw DecodingError.dataCorruptedError(in: container, debugDescription: "Unreadable date \(value)")
        }
        return decoder
    }()

    private static func clubDate(_ value: String) -> Date? {
        let fractional = ISO8601DateFormatter()
        fractional.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
        if let date = fractional.date(from: value) { return date }
        return ISO8601DateFormatter().date(from: value)
    }
}

/// Demo Club for UI tests, previews and screenshots.
/// `-uiTestingClubInvites 3` sets the qualified invites (default 1),
/// `-uiTestingClubPending 2` the friends still in their week (default 1),
/// `-uiTestingClubNumber 128` the member number (default 128),
/// `-uiTestingClubFounding NO` makes the member a regular one, and
/// `-uiTestingClubDrop 2` picks which monthly icon is on now (default 2;
/// the ones before it alternate collected and missed).
final class MockGradeyClubClient: GradeyClubClient, @unchecked Sendable {
    private let lock = NSLock()
    private var current: GradeyClubStatus
    private static let demoGift = "G50-1234567890ABCDEF1234567890ABCDEF"

    func issueGift(gradeySession: GradeyAuthSession) async throws -> String {
        try lock.withLock {
            guard current.level >= GradeyClub.fiftyLevel else { throw GradeyClubRedeemError.giftLocked }
            return Self.demoGift
        }
    }

    func claimGift(code: String, gradeySession: GradeyAuthSession) async throws -> GradeyClubStatus {
        try lock.withLock {
            guard code == Self.demoGift else { throw GradeyClubRedeemError.invalidGift }
            guard !current.isMember, current.joinedViaInvite == nil else { throw GradeyClubRedeemError.alreadyJoined }
            current.joinedViaInvite = GradeyClubReferral(status: .qualified, joinedAt: .now, rewardsAt: .now)
            current.member = GradeyClubMember(number: 129, since: .now, founding: false)
            current.canRedeem = false
            current.redeemUntil = nil
            return current
        }
    }

    init(qualifiedInvites: Int? = nil, pendingInvites: Int? = nil, now: Date = .now) {
        let arguments = UserDefaults.standard
        func argument(_ key: String) -> Int? {
            arguments.object(forKey: key) == nil ? nil : arguments.integer(forKey: key)
        }
        let qualified = qualifiedInvites ?? argument("uiTestingClubInvites") ?? 1
        let pending = pendingInvites ?? argument("uiTestingClubPending") ?? 1
        let day: TimeInterval = 86_400
        let pendingReferrals = (0..<max(pending, 0)).map { index in
            let joined = now.addingTimeInterval(-Double(index + 2) * day)
            return GradeyClubReferral(status: .pending, joinedAt: joined, rewardsAt: joined.addingTimeInterval(7 * day))
        }
        let qualifiedReferrals = (0..<max(qualified, 0)).map { index in
            let joined = now.addingTimeInterval(-Double(index + 12) * day)
            return GradeyClubReferral(status: .qualified, joinedAt: joined, rewardsAt: joined.addingTimeInterval(7 * day))
        }
        let member = qualified > 0 ? GradeyClubMember(
            number: argument("uiTestingClubNumber") ?? 128,
            since: now.addingTimeInterval(-Double(qualified + 4) * day),
            founding: arguments.object(forKey: "uiTestingClubFounding") == nil || arguments.bool(forKey: "uiTestingClubFounding")
        ) : nil
        current = GradeyClubStatus(
            code: "K7MPQ2",
            inviteURL: URL(string: "https://\(GradeyClub.inviteHost)/i/K7MPQ2"),
            qualifiedInvites: max(qualified, 0),
            pendingInvites: max(pending, 0),
            invites: pendingReferrals + qualifiedReferrals,
            joinedViaInvite: nil,
            canRedeem: true,
            redeemUntil: now.addingTimeInterval(10 * day),
            debugAllowed: ProcessInfo.processInfo.arguments.contains("-uiTestingClubDebug"),
            member: member,
            drops: Self.demoDrops(current: arguments.bool(forKey: "uiTestingClubBeforeDrops") ? -1 : (argument("uiTestingClubDrop") ?? 2),
                                  isMember: member != nil, now: now),
            notifications: GradeyClubNotificationSettings(friends: true, drops: false),
            foundingOpen: true,
            foundingUntil: now.addingTimeInterval(20 * day),
            serverTime: now
        )
    }

    /// Every drop the app has art for, a month each, with `current` on now.
    private static func demoDrops(current: Int, isMember: Bool, now: Date) -> [GradeyClubDrop] {
        let month: TimeInterval = 30 * 86_400
        let currentStart = now.addingTimeInterval(-6 * 86_400)
        return ClubDropArt.allCases.enumerated().map { index, art in
            let start = currentStart.addingTimeInterval(Double(index - current) * month)
            let isPast = index < current
            return GradeyClubDrop(
                id: art.rawValue,
                startsAt: start,
                endsAt: start.addingTimeInterval(month),
                claimedAt: isMember && isPast && index.isMultiple(of: 2) ? start.addingTimeInterval(86_400) : nil
            )
        }
    }

    func status(gradeySession: GradeyAuthSession) async throws -> GradeyClubStatus {
        lock.withLock { current }
    }

    func redeem(code: String, gradeySession: GradeyAuthSession) async throws -> GradeyClubStatus {
        guard let normalized = GradeyClub.normalizedCode(code) else { throw GradeyClubRedeemError.invalidCode }
        guard normalized != "K7MPQ2" else { throw GradeyClubRedeemError.ownCode }
        return lock.withLock {
            let now = Date.now
            current.joinedViaInvite = GradeyClubReferral(
                status: .pending,
                joinedAt: now,
                rewardsAt: now.addingTimeInterval(7 * 86_400)
            )
            current.canRedeem = false
            current.redeemUntil = nil
            return current
        }
    }

    func claimDrop(id: String, gradeySession: GradeyAuthSession) async throws -> GradeyClubStatus {
        try lock.withLock {
            guard current.member != nil else { throw GradeyClubRedeemError.notMember }
            guard let index = current.drops?.firstIndex(where: { $0.id == id && $0.isOn(at: .now) }) else {
                throw GradeyClubRedeemError.dropClosed
            }
            if current.drops?[index].claimedAt == nil {
                current.drops?[index].claimedAt = .now
            }
            return current
        }
    }

    func setNotifications(friends: Bool?, drops: Bool?, gradeySession: GradeyAuthSession) async throws -> GradeyClubStatus {
        lock.withLock {
            var settings = current.notifications ?? GradeyClubNotificationSettings(friends: true, drops: false)
            if let friends { settings.friends = friends }
            if let drops { settings.drops = drops }
            current.notifications = settings
            return current
        }
    }
}
