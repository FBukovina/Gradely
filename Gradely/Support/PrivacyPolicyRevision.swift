import Foundation
import SwiftUI

/// One entry in the "what changed" breakdown shown by `PrivacyPolicyUpdateView`.
///
/// Copy lives in the strings catalog under `privacy.update.change.<id>.*` so the
/// Czech and chronically-online voices come from the same place as the rest of
/// the app.
struct PrivacyPolicyChange: Identifiable, Hashable, Sendable {
    /// Stable slug. Also forms the row's accessibility identifier and its
    /// localization keys, so it must not change once shipped.
    let id: String
    /// Raw Hugeicons Stroke Rounded glyph name, rendered through `GradelyIcon`.
    let iconName: String

    var titleKey: LocalizedStringKey { LocalizedStringKey(titleKeyString) }
    var summaryKey: LocalizedStringKey { LocalizedStringKey(summaryKeyString) }
    var detailKey: LocalizedStringKey { LocalizedStringKey(detailKeyString) }

    var titleKeyString: String { "privacy.update.change.\(id).title" }
    var summaryKeyString: String { "privacy.update.change.\(id).summary" }
    var detailKeyString: String { "privacy.update.change.\(id).detail" }
}

/// The privacy-policy revision the app currently ships, and the breakdown of
/// what changed since the previous one.
///
/// `current` is deliberately independent of `CFBundleShortVersionString`: a
/// release that does not touch the policy must not re-prompt. Bump it only when
/// the published policy materially changes, and refresh `changes` when you do.
enum PrivacyPolicyRevision {
    /// Revision 4 adds Gradey Club, the invite program; it's what
    /// help.bukovinafilip.com shows since 2 December 2026. Club is its only
    /// change, so until Club launches (`GradeyClub.isLaunched`) the app keeps
    /// asking for revision 3 and nobody reads about a feature they can't see.
    /// Launching Club brings the revision 4 prompt back. Revision 3 (effective
    /// 5 November 2026) added friends' timetables, TŠ Vavruška dance classes,
    /// school homework, Komens messages and report cards. Revision 2
    /// (effective 15 September 2026) removed Bakaláři password upload and
    /// documented the Planner, Gradey AI and Apple Watch.
    static var current: Int { GradeyClub.isLaunched ? 4 : 3 }

    /// The date on `Docs/PrivacyPolicy.en.md` and `Docs/PrivacyPolicy.cs.md`
    /// for `current`, as published on help.bukovinafilip.com.
    static var effectiveDate: Date {
        GradeyClub.isLaunched
            ? pragueDate(year: 2026, month: 12, day: 2, fallback: 1_796_166_000)
            : pragueDate(year: 2026, month: 11, day: 5, fallback: 1_793_833_200)
    }

    /// Ordered most-important first; the sheet renders them in this order.
    static var changes: [PrivacyPolicyChange] {
        GradeyClub.isLaunched ? revision4Changes : revision3Changes
    }

    private static let revision4Changes = [
        // Policy sections 3.13 and 7
        PrivacyPolicyChange(id: "club", iconName: "crown"),
    ]

    private static let revision3Changes = [
        // Policy section 3.11
        PrivacyPolicyChange(id: "friends", iconName: "user-group"),
        // Policy section 3.12
        PrivacyPolicyChange(id: "dance", iconName: "music-note-01"),
        // Policy section 3.3
        PrivacyPolicyChange(id: "homework", iconName: "book-open-01"),
        // Policy section 3.3
        PrivacyPolicyChange(id: "messages", iconName: "mail-01"),
        // Policy section 3.3
        PrivacyPolicyChange(id: "reportCards", iconName: "graduation-scroll"),
    ]

    private static func pragueDate(year: Int, month: Int, day: Int, fallback: TimeInterval) -> Date {
        var components = DateComponents()
        components.year = year
        components.month = month
        components.day = day
        var calendar = Calendar(identifier: .gregorian)
        calendar.timeZone = TimeZone(identifier: "Europe/Prague") ?? .gmt
        return calendar.date(from: components) ?? Date(timeIntervalSince1970: fallback)
    }

    /// Effective date in the in-app language, not the device language.
    static func formattedEffectiveDate(locale: Locale = AppLanguageOverride.locale) -> String {
        effectiveDate.formatted(
            Date.FormatStyle(date: .long, time: .omitted)
                .locale(locale)
        )
    }
}
