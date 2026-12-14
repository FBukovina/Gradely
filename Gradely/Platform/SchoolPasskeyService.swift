import AuthenticationServices
import Foundation
import StoreKit
#if os(iOS)
import UIKit
#elseif os(macOS)
import AppKit
#endif

// App-created passkeys sign in on the web and in the app. A web-created
// passkey cannot establish a native Gradey ID session.
//
// A device that holds the Bakaláři password signs in to the school on its own
// and parks that separate token family on the server ("a waiting school
// sign-in"), encrypted. Any of the person's passkeys can take it: a new
// browser, or a new iPhone, iPad or Mac (which then gets a Gradey ID session
// too). The server forgets the family once it is taken and asks the devices
// with the password, by a silent push, to park a new one. The school password
// never leaves the device that has it.

// MARK: - Models

/// Where the key was created determines whether it can sign in to Gradey ID.
struct GradeyPasskey: Codable, Equatable, Identifiable {
    let id: String
    /// "app" or "web".
    let createdFrom: String?
    let createdAt: Date
    let lastUsedAt: Date?

    var isFromApp: Bool { createdFrom == "app" }
}

/// Whether a new browser or device can take a school sign-in for this account now.
struct SchoolSignInSlot: Codable, Equatable, Identifiable {
    let linkedAccountID: String
    let displayName: String?
    let schoolName: String?
    let ready: Bool
    let lastUsedAt: Date?

    var id: String { linkedAccountID }

    enum CodingKeys: String, CodingKey {
        case linkedAccountID = "linkedAccountId"
        case displayName
        case schoolName
        case ready
        case lastUsedAt
    }
}

struct SchoolPasskeyStatus: Codable, Equatable {
    let available: Bool
    let passkeys: [GradeyPasskey]
    let signIns: [SchoolSignInSlot]

    static let unavailable = SchoolPasskeyStatus(available: false, passkeys: [], signIns: [])

    init(available: Bool, passkeys: [GradeyPasskey], signIns: [SchoolSignInSlot]) {
        self.available = available
        self.passkeys = passkeys
        self.signIns = signIns
    }

    init(from decoder: Decoder) throws {
        let container = try decoder.container(keyedBy: CodingKeys.self)
        available = try container.decodeIfPresent(Bool.self, forKey: .available) ?? false
        passkeys = try container.decodeIfPresent([GradeyPasskey].self, forKey: .passkeys) ?? []
        signIns = try container.decodeIfPresent([SchoolSignInSlot].self, forKey: .signIns) ?? []
    }

    var hasPasskey: Bool {
        available && !passkeys.isEmpty
    }

    /// A passkey can sign a new device in to the school right now.
    var hasReadySignIn: Bool {
        hasPasskey && signIns.contains(where: \.ready)
    }

    func signIn(for linkedAccountID: String?) -> SchoolSignInSlot? {
        guard let linkedAccountID else { return nil }
        return signIns.first { $0.linkedAccountID == linkedAccountID }
    }
}

/// A Bakaláři token family handed over by a passkey.
struct RestoredSchoolSignIn: Equatable {
    let accessToken: String
    let refreshToken: String
    let tokenType: String
    let expiresAt: Date
    let baseURL: URL
    let account: LinkedAccount
}

/// A passkey sign-in on a device without Gradey ID: the Gradey ID session is
/// already kept; `school` is there when a school sign-in was waiting.
struct PasskeySignInOutcome: Equatable {
    let school: RestoredSchoolSignIn?
    /// Why no school sign-in came with it, when none did.
    let schoolProblem: SchoolPasskeyError?
}

enum SchoolPasskeyError: LocalizedError, Equatable {
    case unavailable
    case cancelled
    case noReadyPasskey
    case notReady
    case busy
    case expired
    case invalid
    case unknownPasskey
    case alreadyExists
    case passwordRequired
    case schoolNotLinked
    case unsupportedSchool
    case gradeySignInUnavailable
    case server(String)

    init(code: String?, message: String?) {
        switch code {
        case "passkeys_unavailable", "update_required": self = .unavailable
        case "no_ready_passkey", "no_passkey": self = .noReadyPasskey
        case "passkey_not_ready": self = .notReady
        case "passkey_busy": self = .busy
        case "passkey_challenge_expired": self = .expired
        case "passkey_invalid": self = .invalid
        case "passkey_unknown", "passkey_web_only": self = .unknownPasskey
        case "passkey_exists": self = .alreadyExists
        case "school_account_unknown": self = .schoolNotLinked
        case "unsupported_school", "invalid_school_tokens": self = .unsupportedSchool
        case "gradey_sign_in_unavailable": self = .gradeySignInUnavailable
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
        case .unknownPasskey: AppL10n.string("schoolPasskey.error.unknown")
        case .alreadyExists: AppL10n.string("schoolPasskey.error.alreadyExists")
        case .passwordRequired: AppL10n.string("schoolPasskey.error.passwordRequired")
        case .schoolNotLinked: AppL10n.string("settings.schoolPasskey.needsLink")
        case .unsupportedSchool: AppL10n.string("schoolPasskey.error.unsupportedSchool")
        case .gradeySignInUnavailable: AppL10n.string("schoolPasskey.error.gradeySignIn")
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

/// A school sign-in this device made to park on the server: tokens only.
struct ParkedSchoolTokens: Equatable {
    let linkedAccountID: String
    let payload: ProviderSecretSanitizer.SchoolPayload
}

/// What `passkey-sign-in` returns: the Gradey ID session as GoTrue sends it,
/// and the school sign-in when one was waiting.
struct PasskeySignInResponse {
    let gradeySession: Data
    let school: RestoredSchoolSignIn?
    let schoolProblem: SchoolPasskeyError?
}

protocol SchoolPasskeyClient {
    func status(gradeySession: GradeyAuthSession) async throws -> SchoolPasskeyStatus
    func registrationOptions(gradeySession: GradeyAuthSession) async throws -> PasskeyCeremony<PasskeyCreationOptions>
    /// Saves the passkey; with `school` it also parks that sign-in. Returns whether it parked one.
    func finishRegistration(
        challengeID: String,
        credential: PasskeyRegistrationCredential,
        school: ParkedSchoolTokens?,
        gradeySession: GradeyAuthSession
    ) async throws -> Bool
    /// Parks a school sign-in for the person's passkeys. False when one already waits.
    func arm(_ school: ParkedSchoolTokens, gradeySession: GradeyAuthSession) async throws -> Bool
    func restoreOptions(gradeySession: GradeyAuthSession) async throws -> PasskeyCeremony<PasskeyRequestOptions>
    func finishRestore(
        challengeID: String,
        credential: PasskeyAssertionCredential,
        gradeySession: GradeyAuthSession
    ) async throws -> RestoredSchoolSignIn
    /// Returns the removed credential's ID (base64url), so the device can drop it too.
    func deletePasskey(id: String, gradeySession: GradeyAuthSession) async throws -> String?
    /// Sign-in with a passkey alone, before there is a Gradey ID session.
    func signInOptions() async throws -> PasskeyCeremony<PasskeyRequestOptions>
    func finishSignIn(challengeID: String, credential: PasskeyAssertionCredential) async throws -> PasskeySignInResponse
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

    func registrationOptions(gradeySession: GradeyAuthSession) async throws -> PasskeyCeremony<PasskeyCreationOptions> {
        try await send(ActionBody(action: "register-options"), gradeySession: gradeySession)
    }

    func finishRegistration(
        challengeID: String,
        credential: PasskeyRegistrationCredential,
        school: ParkedSchoolTokens?,
        gradeySession: GradeyAuthSession
    ) async throws -> Bool {
        let response: RegisteredResponse = try await send(
            RegisterVerifyBody(
                challengeId: challengeID,
                response: credential,
                linkedAccountId: school?.linkedAccountID,
                tokenPayload: school?.payload
            ),
            gradeySession: gradeySession
        )
        return response.armed ?? false
    }

    func arm(_ school: ParkedSchoolTokens, gradeySession: GradeyAuthSession) async throws -> Bool {
        let response: ArmResponse = try await send(
            ArmBody(linkedAccountId: school.linkedAccountID, tokenPayload: school.payload),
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
        let response: HandoverResponse = try await send(
            AssertionBody(action: "restore-verify", challengeId: challengeID, response: credential),
            gradeySession: gradeySession
        )
        guard let restored = response.restored else { throw SchoolPasskeyError.notReady }
        return restored
    }

    func deletePasskey(id: String, gradeySession: GradeyAuthSession) async throws -> String? {
        let response: DeletedResponse = try await send(
            DeleteBody(passkeyId: id),
            gradeySession: gradeySession
        )
        return response.credentialId
    }

    func signInOptions() async throws -> PasskeyCeremony<PasskeyRequestOptions> {
        let data = try await sendData(ActionBody(action: "options"), function: "passkey-sign-in", gradeySession: nil)
        return try decoder.decode(PasskeyCeremony<PasskeyRequestOptions>.self, from: data)
    }

    func finishSignIn(challengeID: String, credential: PasskeyAssertionCredential) async throws -> PasskeySignInResponse {
        let data = try await sendData(
            AssertionBody(action: "verify", challengeId: challengeID, response: credential),
            function: "passkey-sign-in",
            gradeySession: nil
        )
        // The session goes to the Gradey ID client as GoTrue sent it.
        guard let object = try JSONSerialization.jsonObject(with: data) as? [String: Any],
              let session = object["session"] as? [String: Any]
        else {
            throw SchoolPasskeyError.server(AppL10n.string("gradey.account.error.invalidResponse"))
        }
        let sessionData = try JSONSerialization.data(withJSONObject: session)
        let response = try decoder.decode(HandoverResponse.self, from: data)
        let restored = response.restored
        let problem: SchoolPasskeyError? = restored == nil
            ? SchoolPasskeyError(code: response.schoolStatus ?? "passkey_not_ready", message: nil)
            : nil
        return PasskeySignInResponse(gradeySession: sessionData, school: restored, schoolProblem: problem)
    }

    private func send<Body: Encodable, Response: Decodable>(
        _ body: Body,
        gradeySession: GradeyAuthSession
    ) async throws -> Response {
        let data = try await sendData(body, function: "school-passkeys", gradeySession: gradeySession)
        return try decoder.decode(Response.self, from: data)
    }

    private func sendData<Body: Encodable>(
        _ body: Body,
        function: String,
        gradeySession: GradeyAuthSession?
    ) async throws -> Data {
        guard let configuration, configuration.isConfigured else {
            throw SchoolPasskeyError.unavailable
        }
        let data = try encoder.encode(body)
        // Belt and braces: the bodies are typed and carry no password field,
        // but nothing that looks like one may ever leave the device.
        guard !Self.containsPasswordField(data) else {
            assertionFailure("A passkey request carried a password field")
            throw SchoolPasskeyError.passwordRequired
        }

        var request = URLRequest(url: configuration.url.appending(path: "functions/v1/\(function)"))
        request.httpMethod = "POST"
        request.setValue(configuration.anonKey, forHTTPHeaderField: "apikey")
        if let gradeySession {
            request.setValue(gradeySession.authorizationHeader, forHTTPHeaderField: "Authorization")
        }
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
        return responseData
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

    fileprivate static func parseDate(_ value: String) -> Date? {
        let fractional = ISO8601DateFormatter()
        fractional.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
        return fractional.date(from: value) ?? ISO8601DateFormatter().date(from: value)
    }

    private struct ActionBody: Encodable {
        let action: String
    }

    private struct RegisterVerifyBody: Encodable {
        let action = "register-verify"
        let challengeId: String
        let response: PasskeyRegistrationCredential
        let linkedAccountId: String?
        let tokenPayload: ProviderSecretSanitizer.SchoolPayload?
    }

    private struct ArmBody: Encodable {
        let action = "arm"
        let linkedAccountId: String
        let tokenPayload: ProviderSecretSanitizer.SchoolPayload
    }

    private struct AssertionBody: Encodable {
        let action: String
        let challengeId: String
        let response: PasskeyAssertionCredential
    }

    private struct DeleteBody: Encodable {
        let action = "delete"
        let passkeyId: String
    }

    private struct RegisteredResponse: Decodable {
        let armed: Bool?
    }

    private struct ArmResponse: Decodable {
        let armed: Bool
    }

    /// A school sign-in handed over by `restore-verify` or `passkey-sign-in`.
    private struct HandoverResponse: Decodable {
        struct School: Decodable {
            let provider: String
            let baseURL: URL?
            let accessToken: String
            let refreshToken: String
            let tokenType: String?
            let expiresAt: String?
        }

        let school: School?
        let linkedAccount: LinkedAccount?
        let schoolStatus: String?

        var restored: RestoredSchoolSignIn? {
            guard let school, let linkedAccount, let baseURL = school.baseURL,
                  school.provider == "bakalari",
                  !school.accessToken.isEmpty,
                  !school.refreshToken.isEmpty
            else {
                return nil
            }
            return RestoredSchoolSignIn(
                accessToken: school.accessToken,
                refreshToken: school.refreshToken,
                tokenType: school.tokenType?.isEmpty == false ? school.tokenType! : "Bearer",
                // Unknown expiry: treat it as expired so the first request refreshes.
                expiresAt: school.expiresAt.flatMap(SupabaseSchoolPasskeyClient.parseDate) ?? Date(),
                baseURL: baseURL,
                account: linkedAccount
            )
        }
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
        // The person's passkeys when signed in to Gradey ID; empty lets the
        // passkey manager offer the Gradey passkey it holds.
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
    /// Devices without the school password only tell the server they are in use.
    static let checkInInterval: TimeInterval = 12 * 60 * 60
    /// Opening the app often in a row checks the waiting sign-in once.
    static let armCheckInterval: TimeInterval = 60
    private static let checkInKey = "gradey.schoolPasskeys.lastCheckIn"

    private let client: any SchoolPasskeyClient
    private let authenticator: any PasskeyAuthenticating
    private let authClient: any GradeyAuthClient
    private let bakalariClient: any BakalariClient
    private let defaults: UserDefaults
    private let dateProvider: () -> Date
    private var lastArmCheck: Date?
    private var armTask: Task<Bool, Never>?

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
    func hasReadySignIn() async -> Bool {
        guard (try? authClient.bootstrapSession()) != nil else { return false }
        return (try? await status())?.hasReadySignIn ?? false
    }

    /// Makes the person's Gradey passkey (Face ID / Touch ID). On a device with
    /// the school password it also signs in to the school for a new token
    /// family and parks only those tokens, ready for a new device.
    func create(for session: StoredSession?) async throws {
        let gradeySession = try await authClient.validSession()
        let ceremony = try await client.registrationOptions(gradeySession: gradeySession)
        let credential = try await authenticator.register(ceremony.options)
        do {
            let school = await parkableSchoolTokens(for: session)
            _ = try await client.finishRegistration(
                challengeID: ceremony.challengeId,
                credential: credential,
                school: school,
                gradeySession: gradeySession
            )
            lastArmCheck = dateProvider()
        } catch {
            // The server never stored it, so the passkey on this device leads nowhere.
            await authenticator.forget(credentialID: credential.id)
            throw error
        }
    }

    /// Proves one of the person's passkeys and takes over the waiting school sign-in.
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

    /// Signs in to Gradey ID with a passkey alone (a new device, no Apple
    /// sign-in), and takes the waiting school sign-in when there is one.
    func signInWithPasskey() async throws -> PasskeySignInOutcome {
        let ceremony = try await client.signInOptions()
        let assertion = try await authenticator.assert(ceremony.options)
        let response: PasskeySignInResponse
        do {
            response = try await client.finishSignIn(challengeID: ceremony.challengeId, credential: assertion)
        } catch SchoolPasskeyError.unknownPasskey {
            // Gradey no longer has it: let the passkey manager forget it too.
            await authenticator.forget(credentialID: assertion.id)
            throw SchoolPasskeyError.unknownPasskey
        }
        _ = try authClient.adoptPasskeySession(response.gradeySession)
        return PasskeySignInOutcome(school: response.school, schoolProblem: response.schoolProblem)
    }

    func delete(_ passkey: GradeyPasskey) async throws {
        let gradeySession = try await authClient.validSession()
        if let credentialID = try await client.deletePasskey(id: passkey.id, gradeySession: gradeySession) {
            await authenticator.forget(credentialID: credentialID)
        }
    }

    /// Called whenever the app opens. A device with the school password parks
    /// a new school sign-in when the last one was used (the server's status
    /// call also tells it this Gradey ID is in use). Other devices just check
    /// in every 12 hours.
    func refreshOnOpen(session: StoredSession?) async {
        if Self.canPark(session) {
            _ = await armIfNeeded(session: session)
            return
        }
        let now = dateProvider()
        if let last = defaults.object(forKey: Self.checkInKey) as? Date,
           last <= now,
           now.timeIntervalSince(last) < Self.checkInInterval {
            return
        }
        guard (try? authClient.bootstrapSession()) != nil,
              let gradeySession = try? await authClient.validSession(),
              (try? await client.status(gradeySession: gradeySession)) != nil
        else {
            return
        }
        defaults.set(now, forKey: Self.checkInKey)
    }

    /// Parks a new school sign-in when the person has a passkey, none waits for
    /// this school account, and this device has the password. `force` skips the
    /// one-minute throttle (Settings, the silent push). Returns whether it parked one.
    @discardableResult
    func armIfNeeded(session: StoredSession?, force: Bool = false) async -> Bool {
        guard Self.canPark(session), (try? authClient.bootstrapSession()) != nil else { return false }
        if let armTask { return await armTask.value }
        let now = dateProvider()
        if !force, let lastArmCheck, now.timeIntervalSince(lastArmCheck) < Self.armCheckInterval {
            return false
        }
        lastArmCheck = now
        let task = Task { await self.performArm(session: session) }
        armTask = task
        let parked = await task.value
        armTask = nil
        return parked
    }

    private func performArm(session: StoredSession?) async -> Bool {
        guard let gradeySession = try? await authClient.validSession(),
              let status = try? await client.status(gradeySession: gradeySession),
              status.hasPasskey,
              let slot = status.signIn(for: session?.linkedAccountID),
              !slot.ready,
              let school = await parkableSchoolTokens(for: session)
        else {
            return false
        }
        return (try? await client.arm(school, gradeySession: gradeySession)) ?? false
    }

    /// This device can make school sign-ins to park: Bakaláři, linked to the
    /// Gradey ID, and the password is here.
    static func canPark(_ session: StoredSession?) -> Bool {
        guard let session, session.provider == .bakalari, session.linkedAccountID != nil else { return false }
        return hasPassword(session)
    }

    static func hasPassword(_ session: StoredSession) -> Bool {
        guard let credentials = session.bakalari else { return false }
        return !credentials.username.isEmpty && !credentials.password.isEmpty
    }

    private func parkableSchoolTokens(for session: StoredSession?) async -> ParkedSchoolTokens? {
        guard let session, Self.canPark(session), let linkedAccountID = session.linkedAccountID,
              let payload = try? await makeRestorePayload(from: session)
        else {
            return nil
        }
        return ParkedSchoolTokens(linkedAccountID: linkedAccountID, payload: payload)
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

/// Where the app offers signing in with a passkey alone.
enum PasskeySignInAvailability {
    /// The passkey button on the Gradey ID step. The server lets only listed
    /// people sign in with a passkey for now, so App Store builds don't show
    /// it yet; TestFlight and debug builds do.
    static func showsOnWelcome() async -> Bool {
        #if DEBUG
        return true
        #else
        guard let result = try? await AppTransaction.shared,
              case .verified(let transaction) = result
        else {
            return false
        }
        return transaction.environment == .sandbox
        #endif
    }
}

/// The silent push the server sends after a waiting school sign-in was used:
/// a device with the password parks a new one in the background.
@MainActor
final class SchoolSignInRearm {
    static let shared = SchoolSignInRearm()

    private var handler: (() async -> Bool)?

    func install(_ handler: @escaping () async -> Bool) {
        self.handler = handler
    }

    nonisolated static func isRearmPush(_ userInfo: [AnyHashable: Any]) -> Bool {
        ((userInfo["gradey"] as? [String: Any])?["rearm"] as? String) == "school-sign-in"
    }

    /// Returns whether a new sign-in was parked.
    func run() async -> Bool {
        await handler?() ?? false
    }
}

// MARK: - Demo

/// Server stand-in for previews and `-uiTestingMockAPI` runs.
final class MockSchoolPasskeyClient: SchoolPasskeyClient {
    private var passkeys: [GradeyPasskey]
    private var signIns: [SchoolSignInSlot]
    private let account: LinkedAccount?
    private let restoreBaseURL: URL

    init(
        passkeys: [GradeyPasskey] = [],
        signIns: [SchoolSignInSlot] = [],
        account: LinkedAccount? = nil,
        restoreBaseURL: URL
    ) {
        self.passkeys = passkeys
        self.signIns = signIns
        self.account = account
        self.restoreBaseURL = restoreBaseURL
    }

    func status(gradeySession: GradeyAuthSession) async throws -> SchoolPasskeyStatus {
        SchoolPasskeyStatus(available: true, passkeys: passkeys, signIns: signIns)
    }

    func registrationOptions(gradeySession: GradeyAuthSession) async throws -> PasskeyCeremony<PasskeyCreationOptions> {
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
        school: ParkedSchoolTokens?,
        gradeySession: GradeyAuthSession
    ) async throws -> Bool {
        passkeys.append(GradeyPasskey(
            id: UUID().uuidString.lowercased(),
            createdFrom: "app",
            createdAt: Date(),
            lastUsedAt: nil
        ))
        guard let school else { return false }
        setReady(true, for: school.linkedAccountID)
        return true
    }

    func arm(_ school: ParkedSchoolTokens, gradeySession: GradeyAuthSession) async throws -> Bool {
        guard !passkeys.isEmpty, signIns.first(where: { $0.linkedAccountID == school.linkedAccountID })?.ready != true
        else {
            return false
        }
        setReady(true, for: school.linkedAccountID)
        return true
    }

    func restoreOptions(gradeySession: GradeyAuthSession) async throws -> PasskeyCeremony<PasskeyRequestOptions> {
        guard !passkeys.isEmpty, signIns.contains(where: \.ready) else { throw SchoolPasskeyError.noReadyPasskey }
        return Self.requestCeremony
    }

    func finishRestore(
        challengeID: String,
        credential: PasskeyAssertionCredential,
        gradeySession: GradeyAuthSession
    ) async throws -> RestoredSchoolSignIn {
        guard let restored = takeSignIn() else { throw SchoolPasskeyError.notReady }
        return restored
    }

    func deletePasskey(id: String, gradeySession: GradeyAuthSession) async throws -> String? {
        passkeys.removeAll { $0.id == id }
        if passkeys.isEmpty {
            signIns = signIns.map { slot in
                SchoolSignInSlot(
                    linkedAccountID: slot.linkedAccountID,
                    displayName: slot.displayName,
                    schoolName: slot.schoolName,
                    ready: false,
                    lastUsedAt: slot.lastUsedAt
                )
            }
        }
        return nil
    }

    func signInOptions() async throws -> PasskeyCeremony<PasskeyRequestOptions> {
        Self.requestCeremony
    }

    func finishSignIn(challengeID: String, credential: PasskeyAssertionCredential) async throws -> PasskeySignInResponse {
        guard !passkeys.isEmpty else { throw SchoolPasskeyError.unknownPasskey }
        let restored = takeSignIn()
        return PasskeySignInResponse(
            gradeySession: Data("{}".utf8),
            school: restored,
            schoolProblem: restored == nil ? .notReady : nil
        )
    }

    private static let requestCeremony = PasskeyCeremony(
        challengeId: "mock-restore",
        options: PasskeyRequestOptions(challenge: "bW9jaw", rpId: PlatformPasskeyAuthenticator.defaultRelyingParty)
    )

    private func takeSignIn() -> RestoredSchoolSignIn? {
        guard let account, let slot = signIns.first(where: \.ready) else { return nil }
        setReady(false, for: slot.linkedAccountID)
        return RestoredSchoolSignIn(
            accessToken: "mock-passkey-access",
            refreshToken: "mock-passkey-refresh",
            tokenType: "Bearer",
            expiresAt: Date().addingTimeInterval(3_600),
            baseURL: restoreBaseURL,
            account: account
        )
    }

    private func setReady(_ ready: Bool, for linkedAccountID: String) {
        if let index = signIns.firstIndex(where: { $0.linkedAccountID == linkedAccountID }) {
            let old = signIns[index]
            signIns[index] = SchoolSignInSlot(
                linkedAccountID: old.linkedAccountID,
                displayName: old.displayName,
                schoolName: old.schoolName,
                ready: ready,
                lastUsedAt: ready ? old.lastUsedAt : Date()
            )
        } else {
            signIns.append(SchoolSignInSlot(
                linkedAccountID: linkedAccountID,
                displayName: account?.displayName,
                schoolName: account?.schoolName,
                ready: ready,
                lastUsedAt: nil
            ))
        }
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
