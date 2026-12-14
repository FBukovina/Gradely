import Foundation
import Testing
@testable import GradelyWatchShared

struct ProviderPageScannerTests {
    @Test func findsObjectWithKeyAfterOtherLiterals() throws {
        let page = """
        <script>var a = {x: 1}; var b = {"other": "dates"}; ASC.init({"dates": {"2026-12-14": {"plan": []}}, "n": "}{"});</script>
        """
        let object = try #require(try ProviderResponse.firstJSONObject(in: page, containingKey: "dates"))
        #expect(object["n"] as? String == "}{")
        #expect((object["dates"] as? [String: Any])?["2026-12-14"] != nil)
    }

    @Test func returnsDataThatParsesBackToTheSameObject() throws {
        let page = #"x {"userid": "Student1", "name": "Žofie"} y"#
        let data = try #require(try ProviderResponse.firstJSONObjectData(in: page, containingKey: "userid"))
        #expect(ProviderResponse.jsonObject(from: data)?["name"] as? String == "Žofie")
    }

    @Test func returnsNilWhenKeyIsMissing() throws {
        #expect(try ProviderResponse.firstJSONObject(in: #"{"a": 1}"#, containingKey: "dates") == nil)
    }

    @Test func manyOpenBracesWithoutKeyReturnQuickly() throws {
        let page = String(repeating: "{", count: 500_000)
        let started = ContinuousClock.now
        #expect(try ProviderResponse.firstJSONObject(in: page, containingKey: "dates") == nil)
        #expect(ContinuousClock.now - started < .milliseconds(500))
    }

    @Test func manyOpenBracesBeforeKeyStopAtTheBudget() {
        let page = String(repeating: "{", count: 500_000) + #""dates""#
        let started = ContinuousClock.now
        #expect(throws: ProviderResponseError.pageTooComplex) {
            try ProviderResponse.firstJSONObject(in: page, containingKey: "dates", budget: 5_000_000)
        }
        #expect(ContinuousClock.now - started < .seconds(5))
    }

    @Test func nestedObjectsWithTheKeyDeeperStopAtTheBudget() {
        let depth = 50_000
        let page = String(repeating: #"{"a":"#, count: depth) + #"{"dates":1}"# + String(repeating: "}", count: depth)
        #expect(throws: ProviderResponseError.pageTooComplex) {
            try ProviderResponse.firstJSONObject(in: page, containingKey: "dates", budget: 5_000_000)
        }
    }

    @Test func limitsCombinedObjectAndArrayDepthBeforeDecoding() throws {
        func page(arrays: Int) -> String {
            #"{"dates":"# + String(repeating: "[", count: arrays) + "0"
                + String(repeating: "]", count: arrays) + "}"
        }
        let allowed = page(arrays: 63)
        let excessive = page(arrays: 64)
        #expect(try ProviderResponse.firstJSONObjectData(in: allowed, containingKey: "dates") != nil)
        #expect(ProviderResponse.jsonObject(from: Data(allowed.utf8)) != nil)
        #expect(throws: ProviderResponseError.pageTooComplex) {
            try ProviderResponse.firstJSONObjectData(in: excessive, containingKey: "dates")
        }
        #expect(ProviderResponse.jsonObject(from: Data(excessive.utf8)) == nil)
    }

    @Test func ignoresDelimitersInEscapedText() throws {
        let value = String(repeating: "[{\"}\\\\", count: 100)
        let data = try JSONSerialization.data(withJSONObject: ["dates": value])
        let page = "init(" + String(decoding: data, as: UTF8.self) + ");"
        let object = try ProviderResponse.firstJSONObject(in: page, containingKey: "dates")
        #expect(object?["dates"] as? String == value)
        #expect(ProviderResponse.jsonObject(from: data)?["dates"] as? String == value)
    }
}
