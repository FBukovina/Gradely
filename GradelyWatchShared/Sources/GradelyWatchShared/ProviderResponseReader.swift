import Foundation

public extension ProviderResponse {
    /// Downloads a school server's response without trusting its size: the body
    /// is counted while it streams and the read stops as soon as it passes `maxBytes`.
    static func data(
        from session: URLSession,
        for request: URLRequest,
        maxBytes: Int = maxBytes
    ) async throws -> (Data, URLResponse) {
        let (bytes, response) = try await session.bytes(for: request)
        if response.expectedContentLength > Int64(maxBytes) {
            bytes.task.cancel()
            throw ProviderResponseError.tooLarge
        }
        var data = Data()
        if response.expectedContentLength > 0 {
            data.reserveCapacity(Int(response.expectedContentLength))
        }
        for try await byte in bytes {
            guard data.count < maxBytes else {
                bytes.task.cancel()
                throw ProviderResponseError.tooLarge
            }
            data.append(byte)
        }
        return (data, response)
    }
}
