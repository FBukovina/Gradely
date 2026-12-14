import SwiftUI

/// Gradey Club: friends invite each other with a personal code, and a week
/// after a friend joins, both get Club perks. The server (`club-referrals`)
/// decides who has qualified; this file turns that into levels and perks.
nonisolated enum GradeyClub {
    /// Internal iOS TestFlight archives opt in explicitly. An ordinary Release
    /// keeps the existing Club debug list and privacy revision.
    #if os(iOS) && (GRADEY_INTERNAL_BETA || DEBUG)
    static let isLaunched = true
    #else
    static let isLaunched = false
    #endif

    /// Qualified invites needed for each level. A friend who joined through
    /// someone's invite is a member too, at level 1.
    // Also used by public.club_level in the Club rewards migration.
    static let fiftyLevel = 7
    static let levelThresholds = [1, 3, 5, 8, 12, 20, 50]

    /// A code read aloud or typed from a screenshot: letters and digits only,
    /// without I, O, 0 or 1. Matches `club_referral_codes.code`.
    static func normalizedCode(_ raw: String) -> String? {
        let code = String(raw.lowercased().map { czechNumberRow[$0] ?? $0 })
            .uppercased()
            .filter { $0.isASCII && ($0.isLetter || $0.isNumber) }
        let allowed = Set("ABCDEFGHJKLMNPQRSTUVWXYZ23456789")
        guard code.count == 6, code.allSatisfy(allowed.contains) else { return nil }
        return code
    }

    /// The code in whatever was typed or pasted: the code itself, written
    /// any way (`k7m-pq2`), or a whole invite message or link with the code
    /// in it.
    static func extractCode(from text: String) -> String? {
        if let code = normalizedCode(text) { return code }
        if let url = URL(string: text.trimmingCharacters(in: .whitespacesAndNewlines)), let code = code(from: url) {
            return code
        }
        // An invite link inside a message: the code follows "/i/" or "club/".
        for marker in ["/i/", "club/"] {
            if let range = text.range(of: marker, options: .caseInsensitive) {
                let tail = text[range.upperBound...].prefix { $0.isASCII && ($0.isLetter || $0.isNumber) }
                if let code = normalizedCode(String(tail)) { return code }
            }
        }
        // Otherwise a code-shaped word; requiring a digit keeps ordinary
        // six-letter words out.
        let words = text.split { !($0.isASCII && ($0.isLetter || $0.isNumber)) }
        return words.reversed().lazy.compactMap { word in
            word.count == 6 && word.contains(where: \.isNumber) ? normalizedCode(String(word)) : nil
        }.first
    }

    /// The Czech keyboard's number row without Shift, so a code typed on a
    /// Mac (or a hardware keyboard) with the Czech layout still reads right.
    private static let czechNumberRow: [Character: Character] = [
        "+": "1", "ě": "2", "š": "3", "č": "4", "ř": "5",
        "ž": "6", "ý": "7", "á": "8", "í": "9", "é": "0",
    ]

    /// `gradey://club/K7MPQ2` from the invite page or the Smart App Banner,
    /// or the invite link itself.
    static func code(from url: URL) -> String? {
        let scheme = url.scheme?.lowercased()
        if scheme == "gradey" || scheme == "gradely", url.host?.lowercased() == "club" {
            return url.pathComponents.dropFirst().first.flatMap(normalizedCode)
        }
        if scheme == "https", url.pathComponents.count == 3, url.pathComponents[1] == "i",
           url.host == inviteHost {
            return normalizedCode(url.pathComponents[2])
        }
        return nil
    }

    static func isClubURL(_ url: URL) -> Bool {
        let scheme = url.scheme?.lowercased()
        return (scheme == "gradey" || scheme == "gradely") && url.host?.lowercased() == "club"
    }

    static let inviteHost = "gradey-9628e.web.app"

    /// The level for this many qualified invites: 0 until the first friend's
    /// week is over.
    static func level(qualifiedInvites: Int, joinedViaInvite: Bool) -> Int {
        let earned = levelThresholds.lastIndex { qualifiedInvites >= $0 }.map { $0 + 1 } ?? 0
        return max(earned, joinedViaInvite ? 1 : 0)
    }

    /// Invites still needed for the next level, nil at the top.
    static func invitesToNextLevel(qualifiedInvites: Int, level: Int) -> Int? {
        guard level < levelThresholds.count else { return nil }
        return max(levelThresholds[level] - qualifiedInvites, 1)
    }

    /// The localized title shown on cards and invitations.
    @MainActor static func levelName(_ level: Int) -> String {
        let key = "club.level.\(min(max(level, 1), levelThresholds.count)).name"
        return AppL10n.string(String.LocalizationValue(key))
    }

    /// "#0042": a member number on the card, at least four digits.
    static func memberNumber(_ number: Int) -> String {
        "#" + String(format: "%04d", number)
    }
}

/// The monthly Club icons the app has art for. The server decides when
/// each one is on (`club_drops`); a drop the app doesn't know is skipped.
/// Keep in step with `Scripts/make-club-icons.py`.
enum ClubDropArt: String, CaseIterable, Identifiable, Sendable {
    case frost
    case hearts
    case spring
    case glitch
    case graduation
    case summer

    var id: String { rawValue }

    var icon: ClubAppIcon {
        switch self {
        case .frost: .frost
        case .hearts: .hearts
        case .spring: .spring
        case .glitch: .glitch
        case .graduation: .graduation
        case .summer: .summer
        }
    }
}

/// Every app icon Club gives out: the level colours, gradients, founding
/// member's foil one and the monthly drops. Raw values of the level colours
/// match `ClubTheme`, so a pick saved by an older build still loads.
enum ClubAppIcon: String, CaseIterable, Identifiable, Codable, Sendable {
    case midnight
    case violet
    case pink
    case gold
    case tide, sorbet, matcha, dusk, aurora, onyx
    case founding
    case frost
    case hearts
    case spring
    case glitch
    case graduation
    case summer

    var id: String { rawValue }

    /// Permanent member icons. Independent of accent colours and monthly drops.
    static let gradients: [Self] = [.tide, .sorbet, .matcha, .dusk, .aurora, .onyx]

    var isGradient: Bool { Self.gradients.contains(self) }

    /// The level colour this icon belongs to, if it's one of those.
    var theme: ClubTheme? { ClubTheme(rawValue: rawValue) }

    var drop: ClubDropArt? { ClubDropArt(rawValue: rawValue) }

    /// The Club colour that goes with this icon's art, for the screens
    /// that show it big.
    var backdrop: ClubTheme {
        if let theme { return theme }
        switch self {
        case .frost, .graduation, .tide, .onyx, .matcha: return .midnight
        case .hearts, .sorbet: return .pink
        case .spring, .glitch, .dusk, .aurora: return .violet
        default: return .gold
        }
    }

    var localizedTitle: String {
        let key = "club.icon.\(rawValue)"
        return AppL10n.string(String.LocalizationValue(key))
    }

    private var assetName: String {
        rawValue.prefix(1).uppercased() + rawValue.dropFirst()
    }

    /// iOS alternate icon in the asset catalog.
    var iconName: String { "AppIconClub\(assetName)" }

    /// Pre-masked Mac Dock tile.
    var dockImageName: String { "ClubDockIcon\(assetName)" }

    /// Small copy of the icon for pickers; app icon sets can't be loaded as
    /// images.
    var previewImageName: String { "ClubIconPreview\(assetName)" }
}

/// The Club colours. Each one is both an app icon (`icon`) and an accent
/// colour, and unlocks at a level. Keep in step with
/// `Scripts/make-club-icons.py`.
enum ClubTheme: String, CaseIterable, Identifiable, Codable, Sendable {
    case midnight
    case violet
    case pink
    case gold

    var id: String { rawValue }

    var requiredLevel: Int {
        switch self {
        case .midnight: 1
        case .violet, .pink: 2
        case .gold: 3
        }
    }

    var titleKey: String {
        "club.theme.\(rawValue)"
    }

    var localizedTitle: String {
        AppL10n.string(String.LocalizationValue(titleKey))
    }

    /// The app icon in this colour.
    var icon: ClubAppIcon { ClubAppIcon(rawValue: rawValue) ?? .midnight }

    var primary: Color {
        switch self {
        case .midnight: .gradelyAdaptive(light: Color(clubHex: 0x3B55C4), dark: Color(clubHex: 0x8EA2FF))
        case .violet: .gradelyAdaptive(light: Color(clubHex: 0x7C3AED), dark: Color(clubHex: 0xC4A1FF))
        case .pink: .gradelyAdaptive(light: Color(clubHex: 0xD02672), dark: Color(clubHex: 0xFF8CC6))
        case .gold: .gradelyAdaptive(light: Color(clubHex: 0xB0700A), dark: Color(clubHex: 0xFFD166))
        }
    }

    var secondary: Color {
        switch self {
        case .midnight: .gradelyAdaptive(light: Color(clubHex: 0x1E2F7A), dark: Color(clubHex: 0x5D74E8))
        case .violet: .gradelyAdaptive(light: Color(clubHex: 0x5B21B6), dark: Color(clubHex: 0x9B6DFF))
        case .pink: .gradelyAdaptive(light: Color(clubHex: 0x9D174D), dark: Color(clubHex: 0xF0559E))
        case .gold: .gradelyAdaptive(light: Color(clubHex: 0x8A5300), dark: Color(clubHex: 0xF4B400))
        }
    }

    /// Ink on the gradient: white on the deep light-mode colours, a dark ink
    /// of the same hue on the bright dark-mode ones.
    var onAccent: Color {
        switch self {
        case .midnight: .gradelyAdaptive(light: .white, dark: Color(clubHex: 0x070B22))
        case .violet: .gradelyAdaptive(light: .white, dark: Color(clubHex: 0x1A0838))
        case .pink: .gradelyAdaptive(light: .white, dark: Color(clubHex: 0x2E0516))
        case .gold: .gradelyAdaptive(light: .white, dark: Color(clubHex: 0x2A1A00))
        }
    }

    /// Bright tone for Recap tiles, which keep their dark ink.
    var recapTile: Color {
        switch self {
        case .midnight: Color(clubHex: 0x9DB0FF)
        case .violet: Color(clubHex: 0xC9A8FF)
        case .pink: Color(clubHex: 0xFF9ECF)
        case .gold: Color(clubHex: 0xFFD36B)
        }
    }
}

private extension Color {
    init(clubHex hex: UInt32) {
        self.init(
            .sRGB,
            red: Double((hex >> 16) & 0xFF) / 255,
            green: Double((hex >> 8) & 0xFF) / 255,
            blue: Double(hex & 0xFF) / 255
        )
    }
}
