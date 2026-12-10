import Foundation

protocol StravaCZSessionStoring {
    func loadSession() throws -> StravaCZStoredSession?
    func save(loginResponse: StravaCZLoginResponse) throws -> StravaCZStoredSession
    func save(_ session: StravaCZStoredSession) throws
    func clearSession() throws
}

final class StravaCZSessionStore: StravaCZSessionStoring {
    private let keychain: KeychainClient
    private let sessionAccount = "stravacz.session"
    private let cacheLock = NSLock()
    private var hasLoadedCache = false
    private var cachedSession: StravaCZStoredSession?

    init(keychain: KeychainClient = .live()) {
        self.keychain = keychain
    }

    func loadSession() throws -> StravaCZStoredSession? {
        cacheLock.lock()
        if hasLoadedCache {
            let session = cachedSession
            cacheLock.unlock()
            return session
        }
        cacheLock.unlock()

        guard let data = try keychain.read(account: sessionAccount) else {
            cacheLock.lock()
            hasLoadedCache = true
            cachedSession = nil
            cacheLock.unlock()
            return nil
        }
        let session = try JSONDecoder.sessionDecoder.decode(StravaCZStoredSession.self, from: data)
        cacheLock.lock()
        hasLoadedCache = true
        cachedSession = session
        cacheLock.unlock()
        return session
    }

    func save(loginResponse: StravaCZLoginResponse) throws -> StravaCZStoredSession {
        let session = StravaCZStoredSession(
            sessionID: loginResponse.sessionID,
            serviceURL: loginResponse.serviceURL,
            canteenNumber: loginResponse.canteenNumber,
            username: loginResponse.username,
            fullName: loginResponse.user.fullName,
            email: loginResponse.user.email,
            balance: loginResponse.user.balance,
            currency: loginResponse.user.currency,
            canteenName: loginResponse.user.canteenName,
            savedAt: Date()
        )
        try save(session)
        return session
    }

    func save(_ session: StravaCZStoredSession) throws {
        let data = try JSONEncoder.sessionEncoder.encode(session)
        try keychain.save(data, account: sessionAccount)
        cacheLock.lock()
        hasLoadedCache = true
        cachedSession = session
        cacheLock.unlock()
    }

    func clearSession() throws {
        try keychain.delete(account: sessionAccount)
        cacheLock.lock()
        hasLoadedCache = true
        cachedSession = nil
        cacheLock.unlock()
    }
}

final class InMemoryStravaCZSessionStore: StravaCZSessionStoring {
    private(set) var session: StravaCZStoredSession?

    init(session: StravaCZStoredSession? = nil) {
        self.session = session
    }

    func loadSession() throws -> StravaCZStoredSession? {
        session
    }

    func save(loginResponse: StravaCZLoginResponse) throws -> StravaCZStoredSession {
        let saved = StravaCZStoredSession(
            sessionID: loginResponse.sessionID,
            serviceURL: loginResponse.serviceURL,
            canteenNumber: loginResponse.canteenNumber,
            username: loginResponse.username,
            fullName: loginResponse.user.fullName,
            email: loginResponse.user.email,
            balance: loginResponse.user.balance,
            currency: loginResponse.user.currency,
            canteenName: loginResponse.user.canteenName,
            savedAt: Date()
        )
        session = saved
        return saved
    }

    func save(_ session: StravaCZStoredSession) throws {
        self.session = session
    }

    func clearSession() throws {
        session = nil
    }
}
