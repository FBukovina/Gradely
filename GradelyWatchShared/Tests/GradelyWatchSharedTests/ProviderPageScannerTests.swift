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
}
