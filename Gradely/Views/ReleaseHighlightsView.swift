import SwiftUI

/// A device-local announcement, shared across accounts and builds of 2.11.
/// Record a fresh install before setup can change the onboarding flags.
enum ReleaseHighlights {
    // People who read the original (6) sheet should see the new beta features once too.
    static let seenKey = GradeyClub.isLaunched
        ? "gradey.releaseHighlights.2.11.clubAndMCP.seen"
        : "gradey.releaseHighlights.2.11.seen"

    static func prepare(atInstall: Bool, defaults: UserDefaults = .standard) {
        guard atInstall else { return }
        defaults.set(true, forKey: seenKey)
    }

    static var enabled: Bool {
        #if DEBUG
        let arguments = ProcessInfo.processInfo.arguments
        if arguments.contains("-uiTestingMockAPI") {
            return arguments.contains("-uiTestingReleaseHighlights")
        }
        #endif
        return Bundle.main.object(forInfoDictionaryKey: "CFBundleShortVersionString") as? String == "2.11"
    }
}

struct ReleaseHighlightsView: View {
    let isGuest: Bool
    let passkeys: SchoolPasskeyRepository
    let supportsPasskeys: Bool
    let openSettings: (SettingsDestination?) -> Void
    @Environment(\.dismiss) private var dismiss
    @State private var showPasskeys = false

    var body: some View {
        VStack(spacing: 0) {
            ScrollView {
                VStack(alignment: .leading, spacing: GradeyClub.isLaunched ? Spacing.md : Spacing.xl) {
                    HStack(spacing: Spacing.md) {
                        Image(ChristmasSeason.isActive ? "ClubIconPreviewChristmas" : "ClubIconPreviewDefault")
                            .resizable()
                            .scaledToFit()
                            .frame(width: 62, height: 62)
                            .clipShape(RoundedRectangle(cornerRadius: 14, style: .continuous))
                            .accessibilityHidden(true)
                        VStack(alignment: .leading, spacing: 2) {
                            Text("release211.title")
                                .font(.gradely(.subheadline).weight(.medium))
                                .foregroundStyle(Color.gradelyLabel.opacity(0.76))
                            Text(verbatim: "Gradey 2.11")
                                .font(.gradelyDisplay(size: 30))
                        }
                        .accessibilityElement(children: .combine)
                        .accessibilityAddTraits(.isHeader)
                    }
                    .padding(.bottom, Spacing.sm)
                    if GradeyClub.isLaunched && !isGuest {
                        shortcut(.club, title: "settings.destination.club.title", body: "release211.club.body") {
                            GradelyIcon("crown", size: 23).foregroundStyle(Brand.primary)
                        }
                        shortcut(.linkedDevices, title: "release211.mcp.title", body: "release211.mcp.body") {
                            AssistantMarks()
                        }
                    }
                    item("security-check", "release211.security.title", "release211.security.body")
                    item("play-circle", "release211.recap.title", "release211.recap.body")
                    item("settings-01", "release211.settings.title",
                         isGuest ? "release211.settings.guest" : "release211.settings.body")
                    if showPasskeys {
                        item("key-01", "settings.schoolPasskey.title", "release211.key.body")
                    }
                }
                .frame(maxWidth: 480, alignment: .leading)
                .padding(.horizontal, 24)
                .padding(.top, 30)
                .padding(.bottom, 24)
            }
            VStack(spacing: Spacing.sm) {
                Button("action.done") { dismiss() }
                    .buttonStyle(PrimaryButtonStyle())
                    .keyboardShortcut(.defaultAction)
                    .accessibilityIdentifier("releaseHighlightsDone")
                Button("release211.settings.open") { openSettings(nil) }
                    .buttonStyle(.plain)
                    .foregroundStyle(Brand.primary)
                    .font(.gradely(.body).weight(.medium))
                    .frame(minHeight: 44)
                    .accessibilityIdentifier("releaseHighlightsSettings")
            }
            .frame(maxWidth: 480)
            .padding(.horizontal, 24)
            .padding(.vertical, Spacing.md)
        }
        .background { SettingsBackground() }
        .gradelyMacSheetSize(minWidth: 440, idealWidth: 500, minHeight: 480, idealHeight: 600)
        #if os(iOS)
        .presentationDetents(GradeyClub.isLaunched && !isGuest ? [.large] : [.height(655), .large])
        .presentationDragIndicator(.visible)
        #endif
        .accessibilityIdentifier("releaseHighlights211")
        .task {
            guard !isGuest, supportsPasskeys else { return }
            showPasskeys = (try? await passkeys.status().available) == true
        }
    }

    private func shortcut<Icon: View>(_ destination: SettingsDestination, title: LocalizedStringKey,
                                     body: LocalizedStringKey, @ViewBuilder icon: () -> Icon) -> some View {
        Button {
            openSettings(destination)
        } label: {
            HStack(spacing: Spacing.md) {
                VStack(alignment: .leading, spacing: Spacing.xs) {
                    HStack(spacing: Spacing.sm) {
                        icon()
                        Text(title).font(.gradely(.headline))
                    }
                    Text(body)
                        .font(.gradely(.subheadline))
                        .foregroundStyle(Color.gradelyLabel.opacity(0.80))
                        .fixedSize(horizontal: false, vertical: true)
                }
                .frame(maxWidth: .infinity, alignment: .leading)
                GradelyIcon("arrow-right-01", size: 18).foregroundStyle(Brand.primary)
            }
            .padding(Spacing.md)
            .background(Brand.primary.opacity(0.085), in: RoundedRectangle(cornerRadius: 18))
        }
        .buttonStyle(.plain)
        .accessibilityIdentifier("releaseOpen-\(destination.rawValue)")
    }

    private func item(_ icon: String, _ title: LocalizedStringKey, _ detail: LocalizedStringKey) -> some View {
        HStack(alignment: .top, spacing: Spacing.md) {
            GradelyIcon(icon, size: 23)
                .foregroundStyle(Brand.primary)
                .frame(width: 30, height: 26)
                .accessibilityHidden(true)
            VStack(alignment: .leading, spacing: Spacing.xs) {
                Text(title).font(.gradely(.headline))
                Text(detail)
                    .font(.gradely(.subheadline))
                    .foregroundStyle(Color.gradelyLabel.opacity(0.76))
            }
            .fixedSize(horizontal: false, vertical: true)
        }
        .accessibilityElement(children: .combine)
    }
}
