import AuthenticationServices
import Foundation
#if os(iOS)
import UIKit
#elseif os(macOS)
import AppKit
#endif

// Passkey sign-in to the school on a new device.
//
// A device that holds the Bakaláři password signs in to the school on its own
// and parks that separate token family on the server, encrypted and tied to a
// passkey. A new device signed in to the same Gradey ID proves the passkey with
// Face ID or Touch ID and takes the family over; the server then forgets it.
// The school password never leaves the device that has it.

// MARK: - Models

struct SchoolPasskey: Codable, Equatable, Identifiable {
    let id: String
    let linkedAccountID: String
    let displayName: String?
    let schoolName: String?
    let ready: Bool
    let createdAt: Date
    let lastUsedAt: Date?

    enum CodingKeys: String, CodingKey {
        case id
        case linkedAccountID = "linkedAccountId"
        case displayName
        case schoolName
        case ready
        case createdAt
        case lastUsedAt
    }
}

struct SchoolPasskeyStatus: Codable, Equatable {
    let available: Bool
    let passkeys: [SchoolPasskey]

    static let unavailable = SchoolPasskeyStatus(available: false, passkeys: [])

    var hasReadyPasskey: Bool {
        available && passkeys.contains(where: \.ready)
    }

    func passkey(for linkedAccountID: String?) -> SchoolPasskey? {
        guard let linkedAccountID else { return nil }
        return passkeys.first { $0.linkedAccountID == linkedAccountID }
    }
}

/// A Bakaláři token family handed over by a school passkey.
struct RestoredSchoolSignIn: Equatable {
    let accessToken: String
    let refreshToken: String
    let tokenType: String
    let expiresAt: Date
    let baseURL: URL
    let account: LinkedAccount
}

enum SchoolPasskeyError: LocalizedError, Equatable {
    case unavailable
    case cancelled
    case noReadyPasskey
    case notReady
    case busy
    case expired
    case invalid
    case alreadyExists
    case passwordRequired
    case schoolNotLinked
    case unsupportedSchool
    case server(String)

    init(code: String?, message: String?) {
        switch code {
        case "passkeys_unavailable", "update_required": self = .unavailable
        case "no_ready_passkey": self = .noReadyPasskey
        case "passkey_not_ready": self = .notReady
        case "passkey_busy": self = .busy
        case "passkey_challenge_expired": self = .expired
        case "passkey_invalid", "passkey_unknown": self = .invalid
        case "passkey_exists": self = .alreadyExists
        case "school_account_unknown": self = .schoolNotLinked
        case "unsupported_school": self = .unsupportedSchool
        default:
            let trimmed = message?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
            self = .server(trimmed.isEmpty ? AppL10n.string("gradey.account.error.requestFailed") : trimmed)
        }
    }

    var errorDescription: String? {
        switch self {
        case .unavailable: AppL10n.string("schoolPasskey.error.unavailable")
        case .cancelled: nil
        case .noReadyPasskey: AppL10n.string("schoolPasskey.error.noReadyPasskey")
        case .notReady: AppL10n.string("schoolPasskey.error.notReady")
        case .busy: AppL10n.string("schoolPasskey.error.busy")
        case .expired: AppL10n.string("schoolPasskey.error.expired")
        case .invalid: AppL10n.string("schoolPasskey.error.invalid")
        case .alreadyExists: AppL10n.string("schoolPasskey.error.alreadyExists")
        case .passwordRequired: AppL10n.string("schoolPasskey.error.passwordRequired")
        case .schoolNotLinked: AppL10n.string("settings.schoolPasskey.needsLink")
        case .unsupportedSchool: AppL10n.string("schoolPasskey.error.unsupportedSchool")
        case .server(let message): message
        }
    }
}

// MARK: - WebAuthn JSON

struct PasskeyCredentialDescriptor: Codable, Equatable {
    let id: String
    var type: String? = "public-key"
    var transports: [String]? = nil
}

/// `PublicKeyCredentialCreationOptionsJSON`, the parts Apple's API takes.
struct PasskeyCreationOptions: Codable, Equatable {
    struct RelyingParty: Codable, Equatable {
        let id: String?
        let name: String?
    }

    struct User: Codable, Equatable {
        let id: String
        let name: String
        let displayName: String?
    }

    let challenge: String
    let rp: RelyingParty
    let user: User
    var excludeCredentials: [PasskeyCredentialDescriptor]? = nil
}

/// `PublicKeyCredentialRequestOptionsJSON`, the parts Apple's API takes.
struct PasskeyRequestOptions: Codable, Equatable {
    let challenge: String
    let rpId: String?
    var allowCredentials: [PasskeyCredentialDescriptor]? = nil
}

struct PasskeyCeremony<Options: Codable & Equatable>: Codable, Equatable {
    let challengeId: String
    let options: Options
}

/// `RegistrationResponseJSON`
struct PasskeyRegistrationCredential: Codable, Equatable {
    struct Response: Codable, Equatable {
        let clientDataJSON: String
        let attestationObject: String
        let transports: [String]
    }

    let id: String
    let rawId: String
    var type = "public-key"
    let response: Response
    var clientExtensionResults: [String: String] = [:]
    let authenticatorAttachment: String?
}

/// `AuthenticationResponseJSON`
struct PasskeyAssertionCredential: Codable, Equatable {
    struct Response: Codable, Equatable {
        let clientDataJSON: String
        let authenticatorData: String
        let signature: String
        let userHandle: String?
    }

    let id: String
    let rawId: String
    var type = "public-key"
    let response: Response
    var clientExtensionResults: [String: String] = [:]
    let authenticatorAttachment: String?
}

enum Base64URL {
    static func encode(_ data: Data) -> String {
        data.base64EncodedString()
            .replacingOccurrences(of: "+", with: "-")
            .replacingOccurrences(of: "/", with: "_")
            .replacingOccurrences(of: "=", with: "")
    }

    static func decode(_ string: String) -> Data? {
        var base64 = string
            .replacingOccurrences(of: "-", with: "+")
            .replacingOccurrences(of: "_", with: "/")
        let remainder = base64.count % 4
        if remainder > 0 {
            base64 += String(repeating: "=", count: 4 - remainder)
        }
        return Data(base64Encoded: base64)
    }
}

// MARK: - Server

protocol SchoolPasskeyClient {
    func status(gradeySession: GradeyAuthSession) async throws -> SchoolPasskeyStatus
    func registrationOptions(
        linkedAccountID: String,
        gradeySession: GradeyAuthSession
    ) async throws -> PasskeyCeremony<PasskeyCreationOptions>
    func finishRegistration(
        challengeID: String,
        credential: PasskeyRegistrationCredential,
        tokenPayload: ProviderSecretSanitizer.SchoolPayload,
        gradeySession: GradeyAuthSession
    ) async throws -> SchoolPasskey
    func rearm(
        passkeyID: String,
        tokenPayload: ProviderSecretSanitizer.SchoolPayload,
        gradeySession: GradeyAuthSession
    ) async throws -> Bool
    func restoreOptions(gradeySession: GradeyAuthSession) async throws -> PasskeyCeremony<PasskeyRequestOptions>
    func finishRestore(
        challengeID: String,
        credential: PasskeyAssertionCredential,
        gradeySession: GradeyAuthSession
    ) async throws -> RestoredSchoolSignIn
    /// Returns the removed credential's ID (base64url), so the device can drop it too.
    func deletePasskey(id: String, gradeySession: GradeyAuthSession) async throws -> String?
}

final class SupabaseSchoolPasskeyClient: SchoolPasskeyClient {
    private let configuration: SupabaseConfiguration?
    private let urlSession: URLSession
    private let encoder = JSONEncoder.sessionEncoder
    private let decoder = JSONDecoder.gradeyAPIDecoder

    init(
        configuration: SupabaseConfiguration? = .fromBundle(),
        urlSession: URLSession = .gradeyPrivate
    ) {
        self.configuration = configuration
        self.urlSession = urlSession
    }

    func status(gradeySession: GradeyAuthSession) async throws -> SchoolPasskeyStatus {
        try await send(ActionBody(action: "status"), gradeySession: gradeySession)
    }

    func registrationOptions(
        linkedAccountID: String,
        gradeySession: GradeyAuthSession
    ) async throws -> PasskeyCeremony<PasskeyCreationOptions> {
        try await send(
            RegisterOptionsBody(linkedAccountId: linkedAccountID),
            gradeySession: gradeySession
        )
    }

    func finishRegistration(
        challengeID: String,
        credential: PasskeyRegistrationCredential,
        tokenPayload: ProviderSecretSanitizer.SchoolPayload,
        gradeySession: GradeyAuthSession
    ) async throws -> SchoolPasskey {
        let response: RegisteredResponse = try await send(
            RegisterVerifyBody(challengeId: challengeID, response: credential, tokenPayload: tokenPayload),
            gradeySession: gradeySession
        )
        return response.passkey
    }

    func rearm(
        passkeyID: String,
        tokenPayload: ProviderSecretSanitizer.SchoolPayload,
        gradeySession: GradeyAuthSession
    ) async throws -> Bool {
        let response: RearmResponse = try await send(
            RearmBody(passkeyId: passkeyID, tokenPayload: tokenPayload),
            gradeySession: gradeySession
        )
        return response.armed
    }

    func restoreOptions(gradeySession: GradeyAuthSession) async throws -> PasskeyCeremony<PasskeyRequestOptions> {
        try await send(ActionBody(action: "restore-options"), gradeySession: gradeySession)
    }

    func finishRestore(
        challengeID: String,
        credential: PasskeyAssertionCredential,
        gradeySession: GradeyAuthSession
    ) async throws -> RestoredSchoolSignIn {
        let response: RestoredResponse = try await send(
            RestoreVerifyBody(challengeId: challengeID, response: credential),
            gradeySession: gradeySession
        )
        let school = response.school
        guard school.provider == "bakalari",
              !school.accessToken.isEmpty,
              !school.refreshToken.isEmpty
        else {
            throw SchoolPasskeyError.notReady
        }
        return RestoredSchoolSignIn(
            accessToken: school.accessToken,
            refreshToken: school.refreshToken,
            tokenType: school.tokenType?.isEmpty == false ? school.tokenType! : "Bearer",
            // Unknown expiry: treat it as expired so the first request refreshes.
            expiresAt: school.expiresAt.flatMap(Self.parseDate) ?? Date(),
            baseURL: school.baseURL,
            account: response.linkedAccount
        )
    }

    func deletePasskey(id: String, gradeySession: GradeyAuthSession) async throws -> String? {
        let response: DeletedResponse = try await send(
            DeleteBody(passkeyId: id),
            gradeySession: gradeySession
        )
        return response.credentialId
    }

    private func send<Body: Encodable, Response: Decodable>(
        _ body: Body,
        gradeySession: GradeyAuthSession
    ) async throws -> Response {
        guard let configuration, configuration.isConfigured else {
            throw SchoolPasskeyError.unavailable
        }
        let data = try encoder.encode(body)
        // Belt and braces: the bodies are typed and carry no password field,
        // but nothing that looks like one may ever leave the device.
        guard !Self.containsPasswordField(data) else {
            assertionFailure("A school passkey request carried a password field")
            throw SchoolPasskeyError.passwordRequired
        }

        var request = URLRequest(url: configuration.url.appending(path: "functions/v1/school-passkeys"))
        request.httpMethod = "POST"
        request.setValue(configuration.anonKey, forHTTPHeaderField: "apikey")
        request.setValue(gradeySession.authorizationHeader, forHTTPHeaderField: "Authorization")
        request.setValue("application/json", forHTTPHeaderField: "Accept")
        request.setValue("application/json; charset=utf-8", forHTTPHeaderField: "Content-Type")
        request.setValue("tokens-only-v1", forHTTPHeaderField: "x-gradey-provider-session")
        request.httpBody = data

        let (responseData, response) = try await urlSession.data(for: request)
        guard let httpResponse = response as? HTTPURLResponse else {
            throw SchoolPasskeyError.server(AppL10n.string("gradey.account.error.invalidResponse"))
        }
        guard (200..<300).contains(httpResponse.statusCode) else {
            let envelope = try? decoder.decode(ErrorEnvelope.self, from: responseData)
            throw SchoolPasskeyError(code: envelope?.code, message: envelope?.error)
        }
        return try decoder.decode(Response.self, from: responseData)
    }

    /// True when any key in the JSON names a password.
    static func containsPasswordField(_ data: Data) -> Bool {
        guard let object = try? JSONSerialization.jsonObject(with: data) else { return false }
        return containsPasswordField(object)
    }

    private static func containsPasswordField(_ value: Any) -> Bool {
        if let dictionary = value as? [String: Any] {
            return dictionary.contains { key, nested in
                let lowered = key.lowercased()
                return lowered.contains("password") || lowered == "passwd" || lowered == "pwd"
                    || lowered.contains("heslo") || containsPasswordField(nested)
            }
        }
        if let array = value as? [Any] {
            return array.contains { containsPasswordField($0) }
        }
        return false
    }

    private static func parseDate(_ value: String) -> Date? {
        let fractional = ISO8601DateFormatter()
        fractional.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
        return fractional.date(from: value) ?? ISO8601DateFormatter().date(from: value)
    }

    private struct ActionBody: Encodable {
        let action: String
    }

    private struct RegisterOptionsBody: Encodable {
        let action = "register-options"
        let linkedAccountId: String
    }

    private struct RegisterVerifyBody: Encodable {
        let action = "register-verify"
        let challengeId: String
        let response: PasskeyRegistrationCredential
        let tokenPayload: ProviderSecretSanitizer.SchoolPayload
    }

    private struct RearmBody: Encodable {
        let action = "rearm"
        let passkeyId: String
        let tokenPayload: ProviderSecretSanitizer.SchoolPayload
    }

    private struct RestoreVerifyBody: Encodable {
        let action = "restore-verify"
        let challengeId: String
        let response: PasskeyAssertionCredential
    }

    private struct DeleteBody: Encodable {
        let action = "delete"
        let passkeyId: String
    }

    private struct RegisteredResponse: Decodable {
        let passkey: SchoolPasskey
    }

    private struct RearmResponse: Decodable {
        let armed: Bool
    }

    private struct RestoredResponse: Decodable {
        struct School: Decodable {
            let provider: String
            let baseURL: URL
            let accessToken: String
            let refreshToken: String
            let tokenType: String?
            let expiresAt: String?
        }

        let school: School
        let linkedAccount: LinkedAccount
    }

    private struct DeletedResponse: Decodable {
        let deleted: Bool
        let credentialId: String?
    }

    private struct ErrorEnvelope: Decodable {
        let error: String?
        let code: String?
    }
}

// MARK: - Face ID / Touch ID

protocol PasskeyAuthenticating {
    func register(_ options: PasskeyCreationOptions) async throws -> PasskeyRegistrationCredential
    func assert(_ options: PasskeyRequestOptions) async throws -> PasskeyAssertionCredential
    /// Asks the password manager to drop a passkey the server no longer knows.
    func forget(credentialID: String) async
}

@MainActor
final class PlatformPasskeyAuthenticator: PasskeyAuthenticating {
    static let defaultRelyingParty = "gradey.openside.tech"

    private let relyingParty: String

    init(relyingParty: String = PlatformPasskeyAuthenticator.defaultRelyingParty) {
        self.relyingParty = relyingParty
    }

    func register(_ options: PasskeyCreationOptions) async throws -> PasskeyRegistrationCredential {
        guard let challenge = Base64URL.decode(options.challenge),
              let userID = Base64URL.decode(options.user.id)
        else {
            throw SchoolPasskeyError.invalid
        }
        let provider = ASAuthorizationPlatformPublicKeyCredentialProvider(
            relyingPartyIdentifier: options.rp.id ?? relyingParty
        )
        let request = provider.createCredentialRegistrationRequest(
            challenge: challenge,
            name: options.user.name,
            userID: userID
        )
        request.displayName = options.user.displayName ?? options.user.name
        request.userVerificationPreference = .required
        request.attestationPreference = .none
        request.excludedCredentials = (options.excludeCredentials ?? []).compactMap { descriptor in
            Base64URL.decode(descriptor.id).map(ASAuthorizationPlatformPublicKeyCredentialDescriptor.init(credentialID:))
        }

        let authorization = try await AuthorizationRun().perform(request)
        guard let credential = authorization.credential as? ASAuthorizationPlatformPublicKeyCredentialRegistration,
              let attestationObject = credential.rawAttestationObject
        else {
            throw SchoolPasskeyError.invalid
        }
        let credentialID = Base64URL.encode(credential.credentialID)
        return PasskeyRegistrationCredential(
            id: credentialID,
            rawId: credentialID,
            response: .init(
                clientDataJSON: Base64URL.encode(credential.rawClientDataJSON),
                attestationObject: Base64URL.encode(attestationObject),
                transports: ["internal", "hybrid"]
            ),
            authenticatorAttachment: Self.attachmentName(credential.attachment)
        )
    }

    func assert(_ options: PasskeyRequestOptions) async throws -> PasskeyAssertionCredential {
        guard let challenge = Base64URL.decode(options.challenge) else {
            throw SchoolPasskeyError.invalid
        }
        let provider = ASAuthorizationPlatformPublicKeyCredentialProvider(
            relyingPartyIdentifier: options.rpId ?? relyingParty
        )
        let request = provider.createCredentialAssertionRequest(challenge: challenge)
        request.userVerificationPreference = .required
        // Only this Gradey ID's school passkeys, never a browser's web passkey.
        request.allowedCredentials = (options.allowCredentials ?? []).compactMap { descriptor in
            Base64URL.decode(descriptor.id).map(ASAuthorizationPlatformPublicKeyCredentialDescriptor.init(credentialID:))
        }

        let authorization = try await AuthorizationRun().perform(request)
        guard let credential = authorization.credential as? ASAuthorizationPlatformPublicKeyCredentialAssertion else {
            throw SchoolPasskeyError.invalid
        }
        let credentialID = Base64URL.encode(credential.credentialID)
        return PasskeyAssertionCredential(
            id: credentialID,
            rawId: credentialID,
            response: .init(
                clientDataJSON: Base64URL.encode(credential.rawClientDataJSON),
                authenticatorData: Base64URL.encode(credential.rawAuthenticatorData),
                signature: Base64URL.encode(credential.signature),
                userHandle: credential.userID.isEmpty ? nil : Base64URL.encode(credential.userID)
            ),
            authenticatorAttachment: Self.attachmentName(credential.attachment)
        )
    }

    func forget(credentialID: String) async {
        guard let data = Base64URL.decode(credentialID) else { return }
        #if os(macOS)
        try? await ASCredentialDataManager().reportUnknownPublicKeyCredential(
            relyingPartyIdentifier: relyingParty,
            credentialID: data
        )
        #else
        if #available(iOS 26.2, *) {
            try? await ASCredentialDataManager().reportUnknownPublicKeyCredential(
                relyingPartyIdentifier: relyingParty,
                credentialID: data
            )
        } else {
            try? await ASCredentialUpdater().reportUnknownPublicKeyCredential(
                relyingPartyIdentifier: relyingParty,
                credentialID: data
            )
        }
        #endif
    }

    private static func attachmentName(_ attachment: ASAuthorizationPublicKeyCredentialAttachment) -> String {
        attachment == .crossPlatform ? "cross-platform" : "platform"
    }
}

/// One `ASAuthorizationController` run as an async call.
@MainActor
private final class AuthorizationRun: NSObject, ASAuthorizationControllerDelegate,
    ASAuthorizationControllerPresentationContextProviding {
    private var continuation: CheckedContinuation<ASAuthorization, Error>?
    private var controller: ASAuthorizationController?

    func perform(_ request: ASAuthorizationRequest) async throws -> ASAuthorization {
        try await withCheckedThrowingContinuation { continuation in
            self.continuation = continuation
            let controller = ASAuthorizationController(authorizationRequests: [request])
            controller.delegate = self
            controller.presentationContextProvider = self
            self.controller = controller
            controller.performRequests()
        }
    }

    func authorizationController(
        controller: ASAuthorizationController,
        didCompleteWithAuthorization authorization: ASAuthorization
    ) {
        finish(.success(authorization))
    }

    func authorizationController(controller: ASAuthorizationController, didCompleteWithError error: Error) {
        let mapped: Error
        if let authorizationError = error as? ASAuthorizationError {
            switch authorizationError.code {
            case .canceled:
                mapped = SchoolPasskeyError.cancelled
            case .matchedExcludedCredential:
                mapped = SchoolPasskeyError.alreadyExists
            default:
                mapped = error
            }
        } else {
            mapped = error
        }
        finish(.failure(mapped))
    }

    func presentationAnchor(for controller: ASAuthorizationController) -> ASPresentationAnchor {
        #if os(iOS)
        let windows = UIApplication.shared.connectedScenes
            .compactMap { $0 as? UIWindowScene }
            .flatMap(\.windows)
        return windows.first(where: \.isKeyWindow) ?? windows.first ?? ASPresentationAnchor()
        #else
        return NSApplication.shared.keyWindow ?? NSApplication.shared.windows.first ?? ASPresentationAnchor()
        #endif
    }

    private func finish(_ result: Result<ASAuthorization, Error>) {
        guard let continuation else { return }
        self.continuation = nil
        controller = nil
        continuation.resume(with: result)
    }
}

// MARK: - Repository

@MainActor
final class SchoolPasskeyRepository {
    static let checkInInterval: TimeInterval = 12 * 60 * 60
    private static let checkInKey = "gradey.schoolPasskeys.lastCheckIn"

    private let client: any SchoolPasskeyClient
    private let authenticator: any PasskeyAuthenticating
    private let authClient: any GradeyAuthClient
    private let bakalariClient: any BakalariClient
    private let defaults: UserDefaults
    private let dateProvider: () -> Date

    init(
        client: any SchoolPasskeyClient,
        authenticator: any PasskeyAuthenticating,
        authClient: any GradeyAuthClient,
        bakalariClient: any BakalariClient,
        defaults: UserDefaults = .standard,
        dateProvider: @escaping () -> Date = Date.init
    ) {
        self.client = client
        self.authenticator = authenticator
        self.authClient = authClient
        self.bakalariClient = bakalariClient
        self.defaults = defaults
        self.dateProvider = dateProvider
    }

    func status() async throws -> SchoolPasskeyStatus {
        let gradeySession = try await authClient.validSession()
        return try await client.status(gradeySession: gradeySession)
    }

    /// Whether the school step on a new device should offer a passkey.
    func hasReadyPasskey() async -> Bool {
        guard (try? authClient.bootstrapSession()) != nil else { return false }
        return (try? await status())?.hasReadyPasskey ?? false
    }

    /// Creates the passkey first (Face ID / Touch ID), then signs in to the
    /// school on this device for a new token family and parks only those tokens.
    func create(for session: StoredSession) async throws -> SchoolPasskey {
        guard session.provider == .bakalari else { throw SchoolPasskeyError.unsupportedSchool }
        guard let linkedAccountID = session.linkedAccountID else { throw SchoolPasskeyError.schoolNotLinked }
        guard Self.hasPassword(session) else { throw SchoolPasskeyError.passwordRequired }

        let gradeySession = try await authClient.validSession()
        let ceremony = try await client.registrationOptions(
            linkedAccountID: linkedAccountID,
            gradeySession: gradeySession
        )
        let credential = try await authenticator.register(ceremony.options)
        do {
            let tokens = try await makeRestorePayload(from: session)
            return try await client.finishRegistration(
                challengeID: ceremony.challengeId,
                credential: credential,
                tokenPayload: tokens,
                gradeySession: gradeySession
            )
        } catch {
            // The server never stored it, so the passkey on this device leads nowhere.
            await authenticator.forget(credentialID: credential.id)
            throw error
        }
    }

    /// Proves a school passkey and takes over the school sign-in parked for it.
    func restore() async throws -> RestoredSchoolSignIn {
        let gradeySession = try await authClient.validSession()
        let ceremony = try await client.restoreOptions(gradeySession: gradeySession)
        let assertion = try await authenticator.assert(ceremony.options)
        return try await client.finishRestore(
            challengeID: ceremony.challengeId,
            credential: assertion,
            gradeySession: gradeySession
        )
    }

    func delete(_ passkey: SchoolPasskey) async throws {
        let gradeySession = try await authClient.validSession()
        if let credentialID = try await client.deletePasskey(id: passkey.id, gradeySession: gradeySession) {
            await authenticator.forget(credentialID: credentialID)
        }
    }

    /// Tells the server this Gradey ID is still in use and, on a device that
    /// holds the school password, parks a new sign-in for a passkey that
    /// handed its last one to a new device. At most every 12 hours.
    func checkInIfDue(session: StoredSession?) async {
        let now = dateProvider()
        if let last = defaults.object(forKey: Self.checkInKey) as? Date,
           last <= now,
           now.timeIntervalSince(last) < Self.checkInInterval {
            return
        }
        guard (try? authClient.bootstrapSession()) != nil,
              let gradeySession = try? await authClient.validSession(),
              let status = try? await client.status(gradeySession: gradeySession)
        else {
            return
        }
        defaults.set(now, forKey: Self.checkInKey)
        _ = await rearmIfWaiting(status: status, session: session, gradeySession: gradeySession)
    }

    /// Re-arms this school account's passkey right away when it waits for a
    /// device with the password and this is one. Settings calls it on open, so
    /// the 12-hour check-in throttle doesn't keep the passkey waiting.
    /// Returns whether a new token family was parked.
    func rearmIfWaiting(status: SchoolPasskeyStatus, session: StoredSession?) async -> Bool {
        guard let gradeySession = try? await authClient.validSession() else { return false }
        return await rearmIfWaiting(status: status, session: session, gradeySession: gradeySession)
    }

    private func rearmIfWaiting(
        status: SchoolPasskeyStatus,
        session: StoredSession?,
        gradeySession: GradeyAuthSession
    ) async -> Bool {
        guard status.available,
              let session,
              session.provider == .bakalari,
              Self.hasPassword(session),
              let passkey = status.passkey(for: session.linkedAccountID),
              !passkey.ready,
              let tokens = try? await makeRestorePayload(from: session)
        else {
            return false
        }
        return (try? await client.rearm(passkeyID: passkey.id, tokenPayload: tokens, gradeySession: gradeySession)) ?? false
    }

    static func hasPassword(_ session: StoredSession) -> Bool {
        guard let credentials = session.bakalari else { return false }
        return !credentials.username.isEmpty && !credentials.password.isEmpty
    }

    /// Signs in to the school on this device for a token family of its own.
    /// The password goes only to the school; the payload carries tokens only.
    private func makeRestorePayload(from session: StoredSession) async throws -> ProviderSecretSanitizer.SchoolPayload {
        guard let credentials = session.bakalari,
              !credentials.username.isEmpty,
              !credentials.password.isEmpty
        else {
            throw SchoolPasskeyError.passwordRequired
        }
        let response = try await bakalariClient.login(
            baseURL: session.baseURL,
            username: credentials.username,
            password: credentials.password
        )
        guard !response.accessToken.isEmpty,
              !response.refreshToken.isEmpty,
              response.refreshToken != session.refreshToken
        else {
            throw SchoolPasskeyError.passwordRequired
        }

        let now = dateProvider()
        let family = StoredSession(
            accessToken: response.accessToken,
            refreshToken: response.refreshToken,
            tokenType: response.tokenType,
            expiresAt: now.addingTimeInterval(TimeInterval(response.expiresIn)),
            baseURL: session.baseURL
        )
        var payload = ProviderSecretSanitizer.schoolPayload(from: family)
        payload.restoreSessionEstablishedAt = now
        return payload
    }
}

// MARK: - Demo

/// Server stand-in for previews and `-uiTestingMockAPI` runs.
final class MockSchoolPasskeyClient: SchoolPasskeyClient {
    private var passkeys: [SchoolPasskey]
    private let account: LinkedAccount?
    private let restoreBaseURL: URL

    init(passkeys: [SchoolPasskey] = [], account: LinkedAccount? = nil, restoreBaseURL: URL) {
        self.passkeys = passkeys
        self.account = account
        self.restoreBaseURL = restoreBaseURL
    }

    func status(gradeySession: GradeyAuthSession) async throws -> SchoolPasskeyStatus {
        SchoolPasskeyStatus(available: true, passkeys: passkeys)
    }

    func registrationOptions(
        linkedAccountID: String,
        gradeySession: GradeyAuthSession
    ) async throws -> PasskeyCeremony<PasskeyCreationOptions> {
        PasskeyCeremony(
            challengeId: "mock-register",
            options: PasskeyCreationOptions(
                challenge: "bW9jaw",
                rp: .init(id: PlatformPasskeyAuthenticator.defaultRelyingParty, name: "Gradey"),
                user: .init(id: "bW9jaw", name: "Gradey", displayName: "Gradey")
            )
        )
    }

    func finishRegistration(
        challengeID: String,
        credential: PasskeyRegistrationCredential,
        tokenPayload: ProviderSecretSanitizer.SchoolPayload,
        gradeySession: GradeyAuthSession
    ) async throws -> SchoolPasskey {
        let accountID = account?.id ?? "mock-account"
        let passkey = SchoolPasskey(
            id: UUID().uuidString.lowercased(),
            linkedAccountID: accountID,
            displayName: account?.displayName,
            schoolName: account?.schoolName,
            ready: true,
            createdAt: Date(),
            lastUsedAt: nil
        )
        passkeys.removeAll { $0.linkedAccountID == accountID }
        passkeys.append(passkey)
        return passkey
    }

    func rearm(
        passkeyID: String,
        tokenPayload: ProviderSecretSanitizer.SchoolPayload,
        gradeySession: GradeyAuthSession
    ) async throws -> Bool {
        guard let index = passkeys.firstIndex(where: { $0.id == passkeyID }), !passkeys[index].ready else {
            return false
        }
        let old = passkeys[index]
        passkeys[index] = SchoolPasskey(
            id: old.id,
            linkedAccountID: old.linkedAccountID,
            displayName: old.displayName,
            schoolName: old.schoolName,
            ready: true,
            createdAt: old.createdAt,
            lastUsedAt: old.lastUsedAt
        )
        return true
    }

    func restoreOptions(gradeySession: GradeyAuthSession) async throws -> PasskeyCeremony<PasskeyRequestOptions> {
        guard passkeys.contains(where: \.ready) else { throw SchoolPasskeyError.noReadyPasskey }
        return PasskeyCeremony(
            challengeId: "mock-restore",
            options: PasskeyRequestOptions(challenge: "bW9jaw", rpId: PlatformPasskeyAuthenticator.defaultRelyingParty)
        )
    }

    func finishRestore(
        challengeID: String,
        credential: PasskeyAssertionCredential,
        gradeySession: GradeyAuthSession
    ) async throws -> RestoredSchoolSignIn {
        guard let account else { throw SchoolPasskeyError.noReadyPasskey }
        return RestoredSchoolSignIn(
            accessToken: "mock-passkey-access",
            refreshToken: "mock-passkey-refresh",
            tokenType: "Bearer",
            expiresAt: Date().addingTimeInterval(3_600),
            baseURL: restoreBaseURL,
            account: account
        )
    }

    func deletePasskey(id: String, gradeySession: GradeyAuthSession) async throws -> String? {
        passkeys.removeAll { $0.id == id }
        return nil
    }
}

final class MockPasskeyAuthenticator: PasskeyAuthenticating {
    func register(_ options: PasskeyCreationOptions) async throws -> PasskeyRegistrationCredential {
        PasskeyRegistrationCredential(
            id: "bW9jaw",
            rawId: "bW9jaw",
            response: .init(clientDataJSON: "", attestationObject: "", transports: ["internal"]),
            authenticatorAttachment: "platform"
        )
    }

    func assert(_ options: PasskeyRequestOptions) async throws -> PasskeyAssertionCredential {
        PasskeyAssertionCredential(
            id: "bW9jaw",
            rawId: "bW9jaw",
            response: .init(clientDataJSON: "", authenticatorData: "", signature: "", userHandle: nil),
            authenticatorAttachment: "platform"
        )
    }

    func forget(credentialID: String) async {}
}
