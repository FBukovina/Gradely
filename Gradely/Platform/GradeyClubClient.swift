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

/// The signed-in Gradey ID's Club state.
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

    var localizedMessage: String {
        switch self {
        case .invalidCode: AppL10n.string("club.redeem.error.invalidCode")
        case .ownCode: AppL10n.string("club.redeem.error.ownCode")
        case .alreadyJoined: AppL10n.string("club.redeem.error.alreadyJoined")
        case .tooLate: AppL10n.string("club.redeem.error.tooLate")
        case .schoolNotLinked: AppL10n.string("club.redeem.error.schoolNotLinked")
        case .schoolAlreadyUsed: AppL10n.string("club.redeem.error.schoolAlreadyUsed")
        case .noProfile: AppL10n.string("gradey.account.error.requestFailed")
        }
    }

    /// Worth trying again later, unlike a code that's simply wrong.
    var isRetryable: Bool {
        self == .schoolNotLinked || self == .noProfile
    }
}

protocol GradeyClubClient: Sendable {
    func status(gradeySession: GradeyAuthSession) async throws -> GradeyClubStatus
    func redeem(code: String, gradeySession: GradeyAuthSession) async throws -> GradeyClubStatus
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

    private func send(_ body: [String: String], gradeySession: GradeyAuthSession) async throws -> GradeyClubStatus {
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
        return try Self.decoder.decode(GradeyClubStatus.self, from: data)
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
/// `-uiTestingClubPending 2` the friends still in their week (default 1).
final class MockGradeyClubClient: GradeyClubClient, @unchecked Sendable {
    private let lock = NSLock()
    private var current: GradeyClubStatus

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
        current = GradeyClubStatus(
            code: "K7MPQ2",
            inviteURL: URL(string: "https://\(GradeyClub.inviteHost)/i/K7MPQ2"),
            qualifiedInvites: max(qualified, 0),
            pendingInvites: max(pending, 0),
            invites: pendingReferrals + qualifiedReferrals,
            joinedViaInvite: nil,
            canRedeem: true,
            redeemUntil: now.addingTimeInterval(10 * day),
            debugAllowed: ProcessInfo.processInfo.arguments.contains("-uiTestingClubDebug")
        )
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
}
