import Foundation
import GradelyWatchShared
import XCTest
@testable import GradelyWatch

final class GradelyWatchTests: XCTestCase {
    func testSessionStoreSavesLoadsAndClearsAuth() throws {
        let store = WatchSessionStore(service: "GradelyWatchTests.\(UUID().uuidString)")
        let auth = GradelyWatchAuth(
            baseURL: URL(string: "https://demo.gradely.app")!,
            accessToken: "access",
            refreshToken: "refresh",
            tokenType: "Bearer",
            expiresAt: Date(timeIntervalSince1970: 1_000)
        )

        try store.save(auth)
        XCTAssertEqual(try store.load(), auth)

        try store.clear()
        XCTAssertNil(try store.load())
    }

    @MainActor
    func testPayloadFromOlderSessionAfterSignOutIsIgnored() async throws {
        let store = WatchSessionStore(service: "GradelyWatchTests.\(UUID().uuidString)")
        let model = makeModel(sessionStore: store)

        await model.apply(.signedOut(generatedAt: Date(), sessionGeneration: 5))
        await model.apply(
            GradelyWatchSyncPayload(
                generatedAt: Date(),
                sessionGeneration: 4,
                isSignedIn: true,
                auth: makeAuth(),
                user: GradelyWatchUser(fullName: "Student", schoolName: nil, classAbbrev: nil),
                timetable: nil
            )
        )

        XCTAssertFalse(model.isSignedIn)
        XCTAssertNil(model.user)
        XCTAssertNil(try store.load())
    }

    @MainActor
    func testNewSessionWithoutCredentialsDiscardsStoredCredentials() async throws {
        let store = WatchSessionStore(service: "GradelyWatchTests.\(UUID().uuidString)")
        try store.save(makeAuth())
        let model = makeModel(sessionStore: store)

        await model.apply(
            GradelyWatchSyncPayload(
                generatedAt: Date(),
                sessionGeneration: 1,
                isSignedIn: true,
                auth: nil,
                user: GradelyWatchUser(fullName: "Student", schoolName: nil, classAbbrev: nil),
                timetable: nil
            )
        )

        XCTAssertNil(try store.load())
        XCTAssertNil(model.auth)
        XCTAssertTrue(model.isAwaitingCredentials)
        XCTAssertTrue(model.isSignedIn)
    }

    @MainActor
    private func makeModel(sessionStore: WatchSessionStore) -> WatchAppModel {
        let directory = FileManager.default.temporaryDirectory
            .appending(path: "GradelyWatchTests-\(UUID().uuidString)", directoryHint: .isDirectory)
        return WatchAppModel(
            sessionStore: sessionStore,
            timetableCache: WatchTimetableCache(fileURL: directory.appending(path: "cache.json")),
            defaults: UserDefaults(suiteName: "GradelyWatchTests.\(UUID().uuidString)")!
        )
    }

    private func makeAuth() -> GradelyWatchAuth {
        GradelyWatchAuth(
            baseURL: URL(string: "https://school.example")!,
            accessToken: "access",
            refreshToken: "refresh",
            tokenType: "Bearer",
            expiresAt: Date(timeIntervalSince1970: 1_000),
            username: "student",
            password: "password"
        )
    }

    func testTimetableCacheSavesLoadsAndClears() throws {
        let directory = FileManager.default.temporaryDirectory
            .appending(path: "GradelyWatchTests-\(UUID().uuidString)", directoryHint: .isDirectory)
        let fileURL = directory.appending(path: "cache.json")
        let cache = WatchTimetableCache(fileURL: fileURL)
        let timetable = GradelyWatchDemoTimetable.make(
            weekStart: Date(timeIntervalSince1970: 0),
            now: Date(timeIntervalSince1970: 0)
        )

        try cache.save(timetable)
        XCTAssertEqual(try cache.load(), timetable)

        try cache.clear()
        XCTAssertNil(try cache.load())
    }

    func testDemoAuthIsRecognized() {
        let auth = GradelyWatchAuth(
            baseURL: URL(string: "https://demo.gradely.app")!,
            accessToken: "demo-access",
            refreshToken: "demo-refresh",
            tokenType: "Bearer",
            expiresAt: Date()
        )

        XCTAssertTrue(GradelyWatchDemoAccount.isDemo(auth))
    }

    func testTimetableRequestUsesMondayApiDate() {
        let client = WatchBakalariClient()
        var calendar = Calendar(identifier: .gregorian)
        calendar.timeZone = TimeZone(secondsFromGMT: 0)!
        let thursday = calendar.date(from: DateComponents(timeZone: calendar.timeZone, year: 2026, month: 6, day: 11, hour: 12))!
        let monday = GradelyWatchTimetableDates.monday(of: thursday)

        let url = client.makeTimetableURL(baseURL: URL(string: "https://school.example")!, date: monday)

        XCTAssertEqual(url.absoluteString, "https://school.example/api/3/timetable/actual?date=2026-06-08")
    }
}
