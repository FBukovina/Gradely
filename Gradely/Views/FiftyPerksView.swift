import SwiftUI

/// Keep the two original sRGB picks. Adapt them for the current appearance
/// when drawing so white text in light mode and black text in dark mode stay legible.
struct ClubCustomTheme: Codable, Equatable {
    struct RGB: Codable, Equatable {
        let red: Double
        let green: Double
        let blue: Double

        init(_ color: Color) {
            let rgb = color.resolve(in: EnvironmentValues())
            // The picker round-trips through the system colour space.
            // Compare saved colours at display precision, not Float precision.
            func component(_ value: Float) -> Double {
                (min(1, max(0, Double(value))) * 255).rounded() / 255
            }
            red = component(rgb.red)
            green = component(rgb.green)
            blue = component(rgb.blue)
        }

        var color: Color { Color(.sRGB, red: red, green: green, blue: blue) }

        func adjusted(forDarkMode dark: Bool) -> Color {
            func linear(_ x: Double) -> Double {
                x <= 0.04045 ? x / 12.92 : pow((x + 0.055) / 1.055, 2.4)
            }
            // Tint toward white or shade toward black in small steps.
            for step in 0...40 {
                let t = Double(step) / 40
                let base = dark ? t : 0
                let r = red * (1 - t) + base
                let g = green * (1 - t) + base
                let b = blue * (1 - t) + base
                let luminance = linear(r) * 0.2126 + linear(g) * 0.7152 + linear(b) * 0.0722
                if dark ? luminance >= 0.40 : luminance <= 0.18 {
                    return Color(.sRGB, red: r, green: g, blue: b)
                }
            }
            return dark ? .white : .black
        }

        var adaptive: Color {
            .gradelyAdaptive(light: adjusted(forDarkMode: false), dark: adjusted(forDarkMode: true))
        }
    }

    var first: RGB
    var last: RGB
    var includeRecap: Bool
    var primary: Color { first.adaptive }
    var secondary: Color { last.adaptive }
}

struct FiftyPerksView: View {
    let store: GradeyClubStore
    let recapStore: RecapStore?
    @State private var period: RecapPeriod?
    @State private var selected: Perk?
    @State private var code: String?
    @State private var errorText: String?
    @Environment(\.scenePhase) private var phase

    private enum Perk { case recap, theme, gift }

    var body: some View {
        VStack(alignment: .leading, spacing: Spacing.md) {
            DetailSectionHeader(title: "club.fifty.title")
            SettingsSurface(padding: 0) {
                VStack(spacing: 0) {
                    if let recapStore {
                        entry(.recap, title: "club.fifty.recap", icon: "play.rectangle") {
                            CustomRecapPanel(store: recapStore) { period = $0 }
                                .recapStory(item: $period, store: recapStore)
                        }
                        Divider()
                    }
                    entry(.theme, title: "club.fifty.theme", icon: "paintpalette") {
                        ClubThemeEditor(store: store)
                    }
                    Divider()
                    entry(.gift, title: "club.fifty.gift", icon: "gift") { gift }
                }
                .padding(.horizontal, SettingsRowMetrics.inset)
            }
        }
        .onChange(of: phase) { _, value in
            if value == .active, selected == .gift { Task { await store.refresh(force: true) } }
        }
        .onChange(of: store.status?.giftUsed) { _, used in
            if used == true { code = nil }
        }
        .accessibilityIdentifier("clubFiftyPerks")
    }

    private func entry<Content: View>(_ perk: Perk, title: LocalizedStringKey, icon: String,
                                      @ViewBuilder content: @escaping () -> Content) -> some View {
        DisclosureGroup(isExpanded: Binding(get: { selected == perk }, set: { selected = $0 ? perk : nil })) {
            content()
                .frame(maxWidth: .infinity, alignment: .leading)
                .padding(.bottom, Spacing.lg)
        } label: {
            HStack(spacing: Spacing.md) {
                Image(systemName: icon).foregroundStyle(Brand.primary).frame(width: 22)
                    .accessibilityHidden(true)
                Text(title).font(.gradely(.body).weight(.medium))
                Spacer(minLength: 0)
                if perk == .theme, let theme = store.activeCustomTheme {
                    Capsule().fill(LinearGradient(colors: [theme.primary, theme.secondary],
                                                  startPoint: .leading, endPoint: .trailing))
                        .frame(width: 42, height: 16)
                }
                if perk == .gift, store.status?.giftUsed == true {
                    Image(systemName: "checkmark").accessibilityLabel(Text("club.gift.used"))
                }
            }
            .frame(minHeight: 56)
            .contentShape(Rectangle())
        }
        .tint(Brand.primary)
    }

    @ViewBuilder private var gift: some View {
        VStack(alignment: .leading, spacing: Spacing.md) {
            if store.status?.giftUsed == true {
                Text("club.gift.used")
            } else if store.serverLevel < GradeyClub.fiftyLevel {
                Text("club.gift.locked")
            } else {
                Text("club.gift.info")
                if let code {
                    Text(verbatim: code).font(.system(.footnote, design: .monospaced))
                        .foregroundStyle(.primary).textSelection(.enabled).privacySensitive()
                    ShareLink(item: code, message: Text("club.gift.message")) {
                        Label("club.gift.share", systemImage: "square.and.arrow.up")
                    }
                    .buttonStyle(PrimaryButtonStyle(showsGlow: false))
                } else {
                    Button("club.gift.create") {
                        Task {
                            errorText = nil
                            do { code = try await store.issueGift() }
                            catch { errorText = giftError(error) }
                        }
                    }
                    .buttonStyle(PrimaryButtonStyle(showsGlow: false))
                    .disabled(store.isIssuingGift)
                    .accessibilityIdentifier("clubIssueGift")
                    if let errorText { Text(errorText).foregroundStyle(.red) }
                }
            }
        }
        .font(.gradely(.subheadline))
        .foregroundStyle(.secondary)
        .fixedSize(horizontal: false, vertical: true)
    }
}

struct ClubThemeEditor: View {
    let store: GradeyClubStore
    @State private var first: Color
    @State private var last: Color
    @State private var includeRecap: Bool

    init(store: GradeyClubStore) {
        self.store = store
        _first = State(initialValue: store.customTheme?.first.color ?? Color(red: 0.35, green: 0.47, blue: 1))
        _includeRecap = State(initialValue: store.customTheme?.includeRecap ?? (store.activeIcon?.isGradient != true))
        _last = State(initialValue: store.customTheme?.last.color ?? Color(red: 0.85, green: 0.40, blue: 0.98))
    }

    var body: some View {
        let theme = ClubCustomTheme(first: .init(first), last: .init(last), includeRecap: includeRecap)
        VStack(spacing: Spacing.md) {
            RoundedRectangle(cornerRadius: 18)
                .fill(LinearGradient(colors: [theme.primary, theme.secondary], startPoint: .leading, endPoint: .trailing))
                .frame(height: 74)
                .accessibilityHidden(true)
            ColorPicker("club.fifty.first", selection: $first, supportsOpacity: false)
            ColorPicker("club.fifty.last", selection: $last, supportsOpacity: false)
            Toggle("club.fifty.useRecap", isOn: $includeRecap)
            if theme == store.activeCustomTheme {
                Button("club.fifty.restore") { store.selectAccent(store.selectedAccent) }
                    .buttonStyle(.bordered)
            } else {
                Button("club.fifty.apply") { store.selectCustomTheme(theme) }
                    .buttonStyle(PrimaryButtonStyle(showsGlow: false))
                    .accessibilityIdentifier("clubApplyTheme")
            }
        }
    }
}

struct ClubGiftRedemption: View {
    let store: GradeyClubStore
    @State private var draft = ""
    @State private var errorText: String?

    var body: some View {
        DisclosureGroup("club.gift.have") {
            VStack(alignment: .leading, spacing: Spacing.md) {
                TextField("club.gift.placeholder", text: $draft)
                    .gradelyTextInputAutocapitalization(.characters)
                    .autocorrectionDisabled()
                    .textFieldStyle(.roundedBorder)
                    .privacySensitive()
                    .accessibilityIdentifier("clubGiftCode")
                if let errorText {
                    Text(errorText).font(.gradely(.subheadline)).foregroundStyle(.red)
                }
                Button("club.gift.redeem") {
                    Task {
                        errorText = nil
                        do {
                            try await store.claimGift(draft)
                            draft = ""
                        } catch { errorText = giftError(error) }
                    }
                }
                .buttonStyle(PrimaryButtonStyle(showsGlow: false))
                .disabled(store.isRedeeming || draft.isEmpty)
                .accessibilityIdentifier("clubClaimGift")
            }
            .padding(.top, Spacing.md)
        }
        .font(.gradely(.headline))
        .tint(Brand.primary)
    }
}

private func giftError(_ error: Error) -> String {
    (error as? GradeyClubRedeemError)?.localizedMessage ?? AppL10n.string("gradey.account.error.requestFailed")
}
