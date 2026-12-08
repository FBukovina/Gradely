import Foundation

extension URLSession {
    /// For requests that carry school or Gradey ID tokens. Unlike `.shared`,
    /// responses (marks, messages, account data) and cookies stay in memory and
    /// never land in the on-disk `Cache.db` or cookie store.
    static let gradeyPrivate: URLSession = {
        let configuration = URLSessionConfiguration.ephemeral
        configuration.urlCredentialStorage = nil
        configuration.waitsForConnectivity = false
        return URLSession(configuration: configuration)
    }()
}
