import Foundation
import Testing
@testable import GradelyWatchShared

@Suite(.serialized)
struct ProviderResponseReaderTests {
    @Test func readsBodyWithinLimit() async throws {
        let (data, _) = try await ProviderResponse.data(
            from: StubURLProtocol.session(body: Data(repeating: 0x61, count: 1_000)),
            for: URLRequest(url: URL(string: "https://example.edupage.org/user")!),
            maxBytes: 1_000
        )
        #expect(data.count == 1_000)
    }

    @Test func rejectsBodyOverLimit() async throws {
        await #expect(throws: ProviderResponseError.tooLarge) {
            try await ProviderResponse.data(
                from: StubURLProtocol.session(body: Data(repeating: 0x7B, count: 3_000_000)),
                for: URLRequest(url: URL(string: "https://example.edupage.org/user")!)
            )
        }
    }
}

private final class StubURLProtocol: URLProtocol, @unchecked Sendable {
    nonisolated(unsafe) static var body = Data()

    static func session(body: Data) -> URLSession {
        self.body = body
        let configuration = URLSessionConfiguration.ephemeral
        configuration.protocolClasses = [StubURLProtocol.self]
        return URLSession(configuration: configuration)
    }

    override class func canInit(with request: URLRequest) -> Bool { true }
    override class func canonicalRequest(for request: URLRequest) -> URLRequest { request }

    override func startLoading() {
        let response = HTTPURLResponse(url: request.url!, statusCode: 200, httpVersion: nil, headerFields: nil)!
        client?.urlProtocol(self, didReceive: response, cacheStoragePolicy: .notAllowed)
        client?.urlProtocol(self, didLoad: Self.body)
        client?.urlProtocolDidFinishLoading(self)
    }

    override func stopLoading() {}
}
