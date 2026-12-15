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
    /// Published at gradey.openside.tech/privacy in Czech and English.
    static let current = 5
    static let effectiveDate = pragueDate(year: 2026, month: 12, day: 15, fallback: 1_797_289_200)

    static let changes = [
        PrivacyPolicyChange(id: "assistants", iconName: "ai-chat-02"),
        PrivacyPolicyChange(id: "chatGPTAge", iconName: "security-check"),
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
