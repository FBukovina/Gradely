import SwiftUI
import HugeiconsCore
import HugeiconsStrokeRounded
#if os(macOS)
import AppKit
import CoreText
#endif
#if os(iOS)
import UIKit
#endif

// MARK: - Cross-platform SwiftUI helpers

enum GradelyKeyboardType {
    case numberPad
    case numbersAndPunctuation
    case url
}

enum GradelyTextInputAutocapitalization {
    case never
    case words
    case characters
}

enum GradelyNavigationTitleDisplayMode {
    case inline
    case large
}

extension Color {
    /// Solid text colour for the Mac. AppKit's `labelColor` is 85 % white (or
    /// black), which over the green background reads as greyed out; iOS text
    /// is fully opaque, so the Mac roots use this as their foreground style.
    static let gradelyLabel: Color = {
        #if os(macOS)
        Color(nsColor: NSColor(name: "gradelyLabel") { appearance in
            appearance.bestMatch(from: [.aqua, .darkAqua]) == .darkAqua ? .white : .black
        })
        #else
        Color(.label)
        #endif
    }()

    /// A colour with separate light- and dark-mode values.
    static func gradelyAdaptive(light: Color, dark: Color) -> Color {
        #if os(macOS)
        let lightColor = NSColor(light)
        let darkColor = NSColor(dark)
        return Color(nsColor: NSColor(name: nil) { appearance in
            appearance.bestMatch(from: [.aqua, .darkAqua]) == .darkAqua ? darkColor : lightColor
        })
        #else
        let lightColor = UIColor(light)
        let darkColor = UIColor(dark)
        return Color(uiColor: UIColor { traits in
            traits.userInterfaceStyle == .dark ? darkColor : lightColor
        })
        #endif
    }

    static let gradelyGroupedBackground: Color = {
        #if os(macOS)
        Color(nsColor: .windowBackgroundColor)
        #else
        Color(.systemGroupedBackground)
        #endif
    }()

    static let gradelySecondaryGroupedBackground: Color = {
        #if os(macOS)
        Color(nsColor: .controlBackgroundColor)
        #else
        Color(.secondarySystemGroupedBackground)
        #endif
    }()

    static let gradelyTertiaryGroupedBackground: Color = {
        #if os(macOS)
        Color(nsColor: .underPageBackgroundColor)
        #else
        Color(.tertiarySystemGroupedBackground)
        #endif
    }()

    static let gradelyTertiaryFill: Color = {
        #if os(macOS)
        Color(nsColor: .separatorColor).opacity(0.22)
        #else
        Color(.tertiarySystemFill)
        #endif
    }()

    static let gradelySystemOrange: Color = {
        #if os(macOS)
        Color(nsColor: .systemOrange)
        #else
        Color(.systemOrange)
        #endif
    }()

    static let gradelySystemPurple: Color = {
        #if os(macOS)
        Color(nsColor: .systemPurple)
        #else
        Color(.systemPurple)
        #endif
    }()
}

extension ToolbarItemPlacement {
    static var gradelyTopBarLeading: ToolbarItemPlacement {
        #if os(macOS)
        .navigation
        #else
        .topBarLeading
        #endif
    }

    static var gradelyTopBarTrailing: ToolbarItemPlacement {
        #if os(macOS)
        .primaryAction
        #else
        .topBarTrailing
        #endif
    }
}

extension View {
    @ViewBuilder
    func gradelyKeyboardType(_ keyboardType: GradelyKeyboardType) -> some View {
        #if os(iOS)
        self.keyboardType(keyboardType.uiKeyboardType)
        #else
        self
        #endif
    }

    @ViewBuilder
    func gradelyTextInputAutocapitalization(_ capitalization: GradelyTextInputAutocapitalization) -> some View {
        #if os(iOS)
        self.textInputAutocapitalization(capitalization.swiftUIValue)
        #else
        self
        #endif
    }

    @ViewBuilder
    func gradelyNavigationTitleDisplayMode(_ displayMode: GradelyNavigationTitleDisplayMode) -> some View {
        #if os(macOS)
        self
        #else
        self.navigationBarTitleDisplayMode(displayMode.swiftUIValue)
        #endif
    }

    /// Presents a `TabView` as a native source-list sidebar on macOS while leaving
    /// the standard tab bar in place on iOS.
    @ViewBuilder
    func gradelySidebarAdaptable() -> some View {
        #if os(macOS)
        self.tabViewStyle(.sidebarAdaptable)
        #else
        self
        #endif
    }

    /// Opens a macOS sheet at its ideal size instead of collapsing to the
    /// minimum, which left settings and Gradey AI cramped. No-op on iOS.
    @ViewBuilder
    func gradelyMacSheetSize(
        minWidth: CGFloat,
        idealWidth: CGFloat,
        minHeight: CGFloat,
        idealHeight: CGFloat
    ) -> some View {
        #if os(macOS)
        self
            .frame(
                minWidth: minWidth,
                idealWidth: idealWidth,
                maxWidth: .infinity,
                minHeight: minHeight,
                idealHeight: idealHeight,
                maxHeight: .infinity
            )
            .presentationSizing(.fitted)
        #else
        self
        #endif
    }

    /// Strips the macOS bezel and focus ring from text fields that sit inside
    /// a custom filled container, so the container is the only visible frame.
    @ViewBuilder
    func gradelyBorderlessTextFields() -> some View {
        #if os(macOS)
        self
            .textFieldStyle(.plain)
            .focusEffectDisabled()
        #else
        self
        #endif
    }

    /// Runs `action` when the Mac's View ▸ Refresh (⌘R) targets this screen.
    /// iOS has no such command, so the environment value never changes there.
    func gradelyOnRefreshCommand(_ action: @escaping () async -> Void) -> some View {
        modifier(RefreshCommandModifier(action: action))
    }

    /// Brand-tinted toolbar icons with a consistent visual size on every platform.
    @ViewBuilder
    func gradelyToolbarIconButton() -> some View {
        #if os(macOS)
        self.imageScale(.large)
        #else
        self
            .font(.gradely(.footnote).weight(.bold))
            .foregroundStyle(Brand.primary)
            .frame(width: 30, height: 30)
        #endif
    }
}

extension EnvironmentValues {
    /// A new id each time the menu bar asks the selected screen to refresh;
    /// screens that aren't selected see `nil`.
    @Entry var gradelyRefreshCommand: UUID?

    /// Room for the side-by-side layouts (Timetable week grid, Marks list
    /// beside the subject): always on the Mac; on iOS only when the screen
    /// is both wide and tall, so iPad and the unfolded iPhone Duo but not a
    /// Pro Max turned sideways.
    var gradelyUsesWideLayout: Bool {
        #if os(macOS)
        true
        #else
        horizontalSizeClass == .regular && verticalSizeClass == .regular
        #endif
    }
}

private struct RefreshCommandModifier: ViewModifier {
    let action: () async -> Void
    @Environment(\.gradelyRefreshCommand) private var command

    func body(content: Content) -> some View {
        content.onChange(of: command) { _, newValue in
            guard newValue != nil else { return }
            Task { await action() }
        }
    }
}

#if os(iOS)
private extension GradelyKeyboardType {
    var uiKeyboardType: UIKeyboardType {
        switch self {
        case .numberPad: .numberPad
        case .numbersAndPunctuation: .numbersAndPunctuation
        case .url: .URL
        }
    }
}

private extension GradelyTextInputAutocapitalization {
    var swiftUIValue: TextInputAutocapitalization {
        switch self {
        case .never: .never
        case .words: .words
        case .characters: .characters
        }
    }
}
#endif

#if !os(macOS)
private extension GradelyNavigationTitleDisplayMode {
    var swiftUIValue: NavigationBarItem.TitleDisplayMode {
        switch self {
        case .inline: .inline
        case .large: .large
        }
    }
}
#endif

// MARK: - Control metrics

enum ControlMetrics {
    /// Minimum height of tappable rows and button labels: Apple's 44-point
    /// touch target on iOS, a regular control height on the Mac where a
    /// pointer does the clicking.
    #if os(macOS)
    static let minHeight: CGFloat = 24
    /// Height of a filled text field container.
    static let fieldHeight: CGFloat = 30
    static let fieldVerticalPadding: CGFloat = 7
    /// Sign in with Apple and similar full-width buttons.
    static let prominentButtonHeight: CGFloat = 32
    #else
    static let minHeight: CGFloat = 44
    static let fieldHeight: CGFloat = 48
    static let fieldVerticalPadding: CGFloat = Spacing.md
    static let prominentButtonHeight: CGFloat = 50
    #endif
}

// MARK: - Brand palette

/// Gradey's brand colours. While `ChristmasSeason` is on (29 Nov – 24 Dec)
/// the teal and emerald turn Christmas red, and so does everything built
/// from them: the tint, the gradient and the aurora behind every screen.
enum Brand {
    /// Teal brand primary (deep #17A185 light, bright #1AFFBE dark), or
    /// Christmas red (#D4213D light, #FF5A6E dark) — both in the asset catalog.
    /// A Gradey Club member's accent colour wins over both.
    static var primary: Color {
        GradeyClubStore.shared.activeCustomTheme?.primary ?? GradeyClubStore.shared.activeAccent?.primary ?? defaultPrimary
    }

    /// Emerald brand secondary (#1DA565 light, #1FF98C dark), or deep
    /// crimson (#9E1030 light, #E8344E dark) — both in the asset catalog.
    static var secondary: Color {
        GradeyClubStore.shared.activeCustomTheme?.secondary ?? GradeyClubStore.shared.activeAccent?.secondary ?? defaultSecondary
    }

    /// The look without a Club accent: teal, or red at Christmas. The Club
    /// page shows it as the "Classic" choice.
    static var defaultPrimary: Color {
        ChristmasSeason.isActive ? christmasPrimary : standardPrimary
    }

    static var defaultSecondary: Color {
        ChristmasSeason.isActive ? christmasSecondary : standardSecondary
    }

    /// Ink for text and icons on the brand gradient: dark teal on the bright
    /// teal. Christmas red is too dark for dark ink in light mode, so there
    /// it's white, and a dark red ink in dark mode.
    static var onAccent: Color {
        if GradeyClubStore.shared.activeCustomTheme != nil { return .gradelyAdaptive(light: .white, dark: .black) }
        if let club = GradeyClubStore.shared.activeAccent { return club.onAccent }
        return ChristmasSeason.isActive ? christmasOnAccent : standardOnAccent
    }

    /// The dark teal ink whatever the season, for surfaces that keep their
    /// own colours (Recap slides).
    static let standardOnAccent = Color(.sRGB, red: 0.016, green: 0.094, blue: 0.078)

    /// Diagonal primary→secondary gradient used for hero surfaces and the primary CTA.
    static var gradient: LinearGradient {
        LinearGradient(
            colors: [primary, secondary],
            startPoint: .topLeading,
            endPoint: .bottomTrailing
        )
    }

    /// Layered "aurora" glow used behind auth/hero content.
    static var auroraGlows: [Color] {
        [
            primary.opacity(0.30),
            secondary.opacity(0.22),
            primary.opacity(0.16),
        ]
    }

    private static let standardPrimary = Color("BrandPrimary")
    private static let standardSecondary = Color("BrandSecondary")
    private static let christmasPrimary = Color("ChristmasPrimary")
    private static let christmasSecondary = Color("ChristmasSecondary")
    private static let christmasOnAccent = Color.gradelyAdaptive(
        light: .white,
        dark: Color(.sRGB, red: 0.094, green: 0.016, blue: 0.027)
    )
}

// MARK: - Spacing & radius tokens

enum Spacing {
    static let xs: CGFloat = 4
    static let sm: CGFloat = 8
    static let md: CGFloat = 12
    static let lg: CGFloat = 16
    static let xl: CGFloat = 24
    static let xxl: CGFloat = 32
}

enum Radius {
    static let sm: CGFloat = 12
    static let md: CGFloat = 16
    static let card: CGFloat = 20
    static let xl: CGFloat = 28
}

// MARK: - Iconography

/// Gradely's app-wide icon face. Like `Font.gradely`, this is the single
/// design-system entry point for a bundled visual family—in this case
/// Hugeicons Stroke Rounded.
struct GradelyIcon: View {
    private let iconName: String
    private let size: CGFloat

    init(_ iconName: String, size: CGFloat = 18) {
        self.iconName = iconName
        self.size = size
    }

    /// Compatibility initializer for semantic icon names that previously came
    /// from SF Symbols. Rendering is always performed by Hugeicons.
    init(systemName: String, size: CGFloat = 18) {
        iconName = GradelyIconCatalog.hugeiconName(for: systemName)
        self.size = size
    }

    var body: some View {
        GradelyIconGlyph(iconName: iconName, size: size)
            // The boxes icons sit in are fixed, so a glyph stops growing at
            // the largest standard text size.
            .dynamicTypeSize(...DynamicTypeSize.xxxLarge)
            .accessibilityHidden(true)
    }
}

/// The glyph in a box of its own size. Both come from one scaled number: a
/// font that grew on its own was cut off by a box that didn't.
private struct GradelyIconGlyph: View {
    private static let fontName = HugeiconsStrokeRounded.load()
    private static let attributedCacheLock = NSLock()
    private static var attributedCache: [String: AttributedString] = [:]

    private let iconName: String
    @ScaledMetric private var side: CGFloat

    init(iconName: String, size: CGFloat) {
        self.iconName = iconName
        _side = ScaledMetric(wrappedValue: size, relativeTo: .body)
    }

    var body: some View {
        Text(Self.attributedIcon(for: iconName))
            .font(Self.fontName.map { .custom($0, fixedSize: side) } ?? .system(size: side))
            .frame(width: side, height: side)
    }

    private static func attributedIcon(for name: String) -> AttributedString {
        attributedCacheLock.lock()
        if let cached = attributedCache[name] {
            attributedCacheLock.unlock()
            return cached
        }
        attributedCacheLock.unlock()

        let value = NSMutableAttributedString(string: name)
        value.addAttribute(
            .ligature,
            value: 2,
            range: NSRange(location: 0, length: value.length)
        )
        let attributed = AttributedString(value)

        attributedCacheLock.lock()
        attributedCache[name] = attributed
        attributedCacheLock.unlock()
        return attributed
    }
}

/// A native SwiftUI label whose icon is always rendered by Hugeicons.
struct GradelyLabel: View {
    private let title: Text
    private let iconName: String
    private let iconSize: CGFloat

    init(
        _ title: LocalizedStringKey,
        systemImage: String,
        iconSize: CGFloat = 16
    ) {
        self.title = Text(title)
        iconName = GradelyIconCatalog.hugeiconName(for: systemImage)
        self.iconSize = iconSize
    }

    init(
        _ title: String,
        systemImage: String,
        iconSize: CGFloat = 16
    ) {
        self.title = Text(LocalizedStringKey(title))
        iconName = GradelyIconCatalog.hugeiconName(for: systemImage)
        self.iconSize = iconSize
    }

    var body: some View {
        Label {
            title
        } icon: {
            GradelyIcon(iconName, size: iconSize)
        }
    }
}

/// Central migration map from the app's semantic icon vocabulary to Hugeicons.
/// Keeping it here prevents individual screens from drifting back to SF Symbols.
enum GradelyIconCatalog {
    static func hugeiconName(for semanticName: String) -> String {
        if let stepNumber = semanticName.first,
           semanticName.hasSuffix(".circle.fill"),
           stepNumber.isNumber {
            return "\(stepNumber)-circle"
        }

        let mapped = switch semanticName {
        case "apple.logo": "apple"
        case "arrow.clockwise": "refresh-04"
        case "arrow.down.right": "arrow-down-right-01"
        case "arrow.right", "arrow.right.circle", "arrow.right.circle.fill", "chevron.right":
            "arrow-right-01"
        case "arrow.up": "arrow-up-01"
        case "arrow.up.right": "arrow-up-right-01"
        case "bell.and.waves.left.and.right.fill", "bell.badge.fill":
            "notification-bubble"
        case "bell.fill": "notification-02"
        case "bubble.left.and.bubble.right.fill": "message-multiple-01"
        case "chart.bar.doc.horizontal": "analytics-01"
        case "clock": "clock-01"
        case "clock.arrow.circlepath": "reload"
        case "cloud.fill": "cloud"
        case "building.2.fill": "building-02"
        case "building.columns.fill": "university"
        case "calendar": "calendar-03"
        case "calendar.badge.checkmark": "calendar-check-in-02"
        case "calendar.badge.clock": "time-schedule"
        case "calendar.badge.exclamationmark": "calendar-remove-02"
        case "camera.fill": "camera-01"
        case "chart.line.uptrend.xyaxis": "chart-line-data-01"
        case "checklist": "check-list"
        case "checkmark": "tick-02"
        case "checkmark.circle.fill": "checkmark-circle-02"
        case "checkmark.seal.fill": "checkmark-badge-02"
        case "checkmark.shield.fill": "security-check"
        case "chevron.left": "arrow-left-01"
        case "chevron.up.chevron.down": "arrow-data-transfer-vertical"
        case "circle": "circle"
        case "clock.fill": "clock-01"
        case "creditcard.fill": "credit-card"
        case "door.left.hand.open": "door-open"
        case "ellipsis.circle": "more-horizontal-circle-01"
        case "envelope.fill": "mail-01"
        case "exclamationmark.circle.fill": "alert-circle"
        case "exclamationmark.triangle", "exclamationmark.triangle.fill": "alert-02"
        case "eye": "view"
        case "eye.slash": "view-off"
        case "fork.knife", "fork.knife.circle", "fork.knife.circle.fill": "restaurant-02"
        case "forward.fill": "forward-01"
        case "gearshape.fill": "settings-01"
        case "graduationcap.fill": "graduation-scroll"
        case "hand.raised.slash": "security-block"
        case "hand.tap": "touch-interaction-01"
        case "heart.circle.fill", "heart.fill": "favourite"
        case "info.circle", "info.circle.fill": "information-circle"
        case "key.fill": "key-01"
        case "link": "link-04"
        case "link.badge.plus": "link-circle-02"
        case "list.bullet.rectangle": "left-to-right-list-bullet"
        case "lock.shield.fill": "security-lock"
        case "magnifyingglass": "search-01"
        case "minus": "minus-sign"
        case "pause.circle.fill": "pause-circle"
        case "person.2.fill": "user-group"
        case "person.3.fill": "students"
        case "person.badge.key.fill": "user"
        case "person.crop.circle.badge.checkmark": "user-check-02"
        case "person.fill": "user"
        case "play.circle.fill": "play-circle"
        case "plus": "add-01"
        case "questionmark.circle": "help-circle"
        case "rectangle.portrait.and.arrow.right": "logout-01"
        case "sparkles": "sparkles"
        case "square.and.pencil": "edit-02"
        case "stop.fill": "stop"
        case "sun.max.fill": "sun-01"
        case "text.book.closed.fill": "book-02"
        case "trash": "delete-02"
        case "trash.slash": "delete-03"
        default: semanticName
        }

        // SF Symbol-style names that miss the map would otherwise be drawn as
        // raw text because Hugeicons only ligates its own kebab-case names.
        if mapped.contains(".") {
            return "help-circle"
        }
        return mapped
    }
}

// MARK: - Grade band styling

extension GradeBand {
    private static let excellentColor = Color(.sRGB, red: 0.118, green: 0.624, blue: 0.412)
    private static let goodColor = Color.gradelyAdaptive(
        light: Color(.sRGB, red: 0.063, green: 0.541, blue: 0.580),
        dark: Color(.sRGB, red: 0.200, green: 0.776, blue: 0.835)
    )
    private static let averageColor = Color(.sRGB, red: 0.851, green: 0.561, blue: 0.063)
    private static let poorColor = Color(.sRGB, red: 0.847, green: 0.243, blue: 0.310)
    private static let neutralSoftColor = Color.gray.opacity(0.16)
    private static let excellentSoftColor = excellentColor.opacity(0.14)
    private static let goodSoftColor = goodColor.opacity(0.14)
    private static let averageSoftColor = averageColor.opacity(0.14)
    private static let poorSoftColor = poorColor.opacity(0.14)

    /// Solid accent color used for numbers and emphasis.
    var foregroundColor: Color {
        switch self {
        case .excellent: Self.excellentColor
        // Teal. The deep light-mode value read as grey on the dark
        // background, so dark mode gets a brighter one.
        case .good: Self.goodColor
        case .average: Self.averageColor
        case .poor: Self.poorColor
        case .neutral: .secondary
        }
    }

    /// Soft tonal fill for badges and chips.
    var soft: Color {
        switch self {
        case .excellent: Self.excellentSoftColor
        case .good: Self.goodSoftColor
        case .average: Self.averageSoftColor
        case .poor: Self.poorSoftColor
        case .neutral: Self.neutralSoftColor
        }
    }

    /// Two-stop gradient used to tint hero surfaces by performance.
    var gradient: LinearGradient {
        let base = self == .neutral ? Brand.primary : foregroundColor
        return LinearGradient(
            colors: [base, base.opacity(0.78)],
            startPoint: .topLeading,
            endPoint: .bottomTrailing
        )
    }
}

// MARK: - Absence risk styling

extension AbsenceRiskLevel {
    /// Accent color for risk bars and percentages, reusing the grade palette.
    var color: Color {
        switch self {
        case .overLimit, .high: GradeBand.poor.foregroundColor
        case .watch: .gradelySystemOrange
        case .safe: Brand.primary
        case .unavailable: .secondary
        }
    }
}

// MARK: - Lesson change styling

extension LessonChangeKind {
    /// Accent color for the change chip and lesson emphasis, reusing the grade palette.
    var color: Color {
        switch self {
        case .none: .secondary
        case .canceled: GradeBand.poor.foregroundColor        // rose
        case .substitution: GradeBand.average.foregroundColor // amber
        case .roomChanged: GradeBand.good.foregroundColor     // teal
        case .added: .gradelySystemPurple                     // purple
        }
    }
}
