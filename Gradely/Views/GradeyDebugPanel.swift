import SwiftUI
#if os(iOS)
import UIKit
#elseif os(macOS)
import AppKit
#endif

struct GradeyDebugSnapshot: Equatable {
    var supabaseUserID: String?
    var revenueCatAppUserID: String?
    var revenueCatOriginalAppUserID: String?
    var linkedAccountID: String?
    var isGuestMode: Bool
    var hasCompletedOnboardingV2: Bool
    var hasCompletedOnboardingV1: Bool
    var savedJourney: OnboardingJourney?
    var savedStep: OnboardingStep?

    static func make(
        supabaseUserID: String?,
        linkedAccountID: String?,
        isGuestMode: Bool,
        userDefaults: UserDefaults = .standard,
        progressStore: any OnboardingProgressStoring = OnboardingProgressStore()
    ) -> GradeyDebugSnapshot {
        let progress = progressStore.loadProgress()
        return GradeyDebugSnapshot(
            supabaseUserID: supabaseUserID,
            revenueCatAppUserID: RevenueCatIdentity.appUserID,
            revenueCatOriginalAppUserID: RevenueCatIdentity.originalAppUserID,
            linkedAccountID: linkedAccountID,
            isGuestMode: isGuestMode,
            hasCompletedOnboardingV2: userDefaults.bool(forKey: OnboardingProgressStore.completionKey),
            hasCompletedOnboardingV1: userDefaults.bool(forKey: OnboardingProgressStore.legacyCompletionKey),
            savedJourney: progress?.journey,
            savedStep: progress?.step
        )
    }
}

enum GradeyDebugPendingAction: Equatable {
    case restart(OnboardingJourney)
    case signOut
    case clearCache
    case resetAsNewUser
}

struct GradeyDebugPanel: View {
    let snapshot: GradeyDebugSnapshot
    let onRestart: (OnboardingJourney) -> Void
    let onSignOut: () -> Void
    let onClearCache: () -> Void
    let onResetAsNewUser: () -> Void
    let onDisable: () -> Void
    var recapStore: RecapStore?

    @State private var pendingAction: GradeyDebugPendingAction?
    @State private var recapPeriod: RecapPeriod?
    @State private var copiedField: String?
    @AppStorage(ChristmasSeason.overrideKey) private var christmasOverride = ChristmasSeason.Override.auto.rawValue

    var body: some View {
        VStack(alignment: .leading, spacing: Spacing.xl) {
            DetailSectionHeader(title: "debug.title")

            christmasSection

            // Only for the Gradey IDs the server lists (CLUB_DEBUG_ACCOUNT_IDS);
            // unlocking this panel with taps isn't enough.
            if GradeyClubStore.shared.debugAllowed {
                clubSection(GradeyClubStore.shared)
            }

            if let recapStore {
                recapSection(recapStore)
            }

            SettingsSurface(padding: 0) {
                VStack(spacing: 0) {
                    copyableRow(
                        title: "debug.supabaseID",
                        value: snapshot.supabaseUserID,
                        copiedLabel: AppL10n.string("debug.supabaseID"),
                        identifier: "debugSupabaseID"
                    )
                    SettingsRowDivider()
                    copyableRow(
                        title: "debug.revenueCatID",
                        value: snapshot.revenueCatAppUserID,
                        copiedLabel: AppL10n.string("debug.revenueCatID"),
                        identifier: "debugRevenueCatID"
                    )
                    SettingsRowDivider()
                    copyableRow(
                        title: "debug.revenueCatOriginalID",
                        value: snapshot.revenueCatOriginalAppUserID,
                        copiedLabel: AppL10n.string("debug.revenueCatOriginalID"),
                        identifier: "debugRevenueCatOriginalID"
                    )
                    SettingsRowDivider()
                    copyableRow(
                        title: "debug.linkedAccountID",
                        value: snapshot.linkedAccountID,
                        copiedLabel: AppL10n.string("debug.linkedAccountID"),
                        identifier: "debugLinkedAccountID"
                    )
                }
            }

            SettingsSurface(padding: 0) {
                VStack(spacing: 0) {
                    SettingsValueRow(
                        title: "debug.guestMode",
                        value: snapshot.isGuestMode
                            ? AppL10n.string("debug.yes")
                            : AppL10n.string("debug.no")
                    )
                    .padding(20)
                    .accessibilityIdentifier("debugGuestMode")

                    SettingsRowDivider()

                    SettingsValueRow(
                        title: "debug.onboardingV2",
                        value: snapshot.hasCompletedOnboardingV2
                            ? AppL10n.string("debug.yes")
                            : AppL10n.string("debug.no")
                    )
                    .padding(20)

                    SettingsRowDivider()

                    SettingsValueRow(
                        title: "debug.onboardingV1",
                        value: snapshot.hasCompletedOnboardingV1
                            ? AppL10n.string("debug.yes")
                            : AppL10n.string("debug.no")
                    )
                    .padding(20)

                    SettingsRowDivider()

                    SettingsValueRow(
                        title: "debug.onboardingProgress",
                        value: progressSummary
                    )
                    .padding(20)
                }
            }

            SettingsSurface {
                VStack(alignment: .leading, spacing: Spacing.md) {
                    Button {
                        pendingAction = .restart(.newUser)
                    } label: {
                        Text("debug.restartNewUser")
                            .font(.gradely(.body).weight(.semibold))
                            .frame(maxWidth: .infinity, minHeight: ControlMetrics.minHeight)
                    }
                    .buttonStyle(.borderedProminent)
                    .tint(Brand.primary)
                    .accessibilityIdentifier("debugRestartNewUserButton")

                    Button {
                        pendingAction = .restart(.upgrade)
                    } label: {
                        Text("debug.restartUpgrade")
                            .font(.gradely(.body).weight(.semibold))
                            .frame(maxWidth: .infinity, minHeight: ControlMetrics.minHeight)
                    }
                    .buttonStyle(.bordered)
                    .tint(Brand.primary)
                    .accessibilityIdentifier("debugRestartUpgradeButton")

                    Button {
                        pendingAction = .resetAsNewUser
                    } label: {
                        Text("debug.resetAsNewUser")
                            .font(.gradely(.body).weight(.semibold))
                            .frame(maxWidth: .infinity, minHeight: ControlMetrics.minHeight)
                    }
                    .buttonStyle(.bordered)
                    .tint(Brand.primary)
                    .accessibilityIdentifier("debugResetAsNewUserButton")

                    Button {
                        pendingAction = .signOut
                    } label: {
                        Text("debug.signOut")
                            .frame(maxWidth: .infinity, minHeight: ControlMetrics.minHeight)
                    }
                    .buttonStyle(.bordered)
                    .accessibilityIdentifier("debugSignOutButton")

                    Button {
                        pendingAction = .clearCache
                    } label: {
                        Text("debug.clearCache")
                            .frame(maxWidth: .infinity, minHeight: ControlMetrics.minHeight)
                    }
                    .buttonStyle(.bordered)
                    .accessibilityIdentifier("debugClearCacheButton")

                    Button(role: .destructive) {
                        onDisable()
                    } label: {
                        Text("debug.disable")
                            .frame(maxWidth: .infinity, minHeight: ControlMetrics.minHeight)
                    }
                    .buttonStyle(.bordered)
                    .accessibilityIdentifier("debugDisableButton")
                }
            }

            if let copiedField {
                Text(String(format: AppL10n.string("debug.copied"), copiedField))
                    .font(.gradely(.caption))
                    .foregroundStyle(.secondary)
                    .accessibilityIdentifier("debugCopiedLabel")
            }
        }
        .confirmationDialog(
            actionTitle,
            isPresented: actionDialogBinding,
            titleVisibility: .visible
        ) {
            Button(actionConfirmTitle, role: actionIsDestructive ? .destructive : nil) {
                performPendingAction()
            }
            .accessibilityIdentifier("debugRestartConfirmButton")
            Button("action.cancel", role: .cancel) {
                pendingAction = nil
            }
        } message: {
            Text(actionMessage)
        }
        .accessibilityIdentifier("debugPanel")
    }

    /// Forces the Christmas look (red brand, red icon, snow) on or off
    /// outside 29 Nov – 24 Dec.
    private var christmasSection: some View {
        SettingsSurface(padding: 0) {
            HStack(spacing: Spacing.md) {
                Text(verbatim: "Christmas theme")
                    .font(.gradely(.subheadline).weight(.semibold))
                    .foregroundStyle(.primary)
                Spacer(minLength: Spacing.sm)
                Picker(selection: $christmasOverride) {
                    Text(verbatim: "Auto (29 Nov – 24 Dec)").tag(ChristmasSeason.Override.auto.rawValue)
                    Text(verbatim: "On").tag(ChristmasSeason.Override.on.rawValue)
                    Text(verbatim: "Off").tag(ChristmasSeason.Override.off.rawValue)
                } label: {
                    Text(verbatim: "Christmas theme")
                }
                .labelsHidden()
                .pickerStyle(.menu)
            }
            .padding(.horizontal, 20)
            .padding(.vertical, Spacing.sm)
        }
        .accessibilityIdentifier("debugChristmasSection")
    }

    /// Club levels to try on this device. Keep the picker in sync with the real ladder.
    private func clubSection(_ store: GradeyClubStore) -> some View {
        let level = Binding<Int>(
            get: { store.debugLevelOverride ?? -1 },
            set: { store.setDebugLevel($0 < 0 ? nil : $0) }
        )
        let serverSummary = store.status.map {
            "level \(store.serverLevel) · \($0.qualifiedInvites) qualified · \($0.pendingInvites) pending · \($0.code)"
                + " · member \($0.member.map { "#\($0.number)\($0.founding ? " founding" : "")" } ?? "none")"
                + " · drops \(($0.drops ?? []).map { $0.id + ($0.isClaimed ? "✓" : "") }.joined(separator: ","))"
        } ?? "no status"
        return SettingsSurface(padding: 0) {
            VStack(spacing: 0) {
                HStack(spacing: Spacing.md) {
                    Text(verbatim: "Gradey Club level")
                        .font(.gradely(.subheadline).weight(.semibold))
                        .foregroundStyle(.primary)
                    Spacer(minLength: Spacing.sm)
                    Picker(selection: level) {
                        Text(verbatim: "Server (\(store.serverLevel))").tag(-1)
                        Text(verbatim: "Not a member").tag(0)
                        ForEach(GradeyClub.levelThresholds.indices, id: \.self) { i in
                            Text(verbatim: "\(i + 1) · \(GradeyClub.levelName(i + 1)) (\(GradeyClub.levelThresholds[i]))")
                                .tag(i + 1)
                        }
                    } label: {
                        Text(verbatim: "Gradey Club level")
                    }
                    .labelsHidden()
                    .pickerStyle(.menu)
                    .accessibilityIdentifier("debugClubLevel")
                }
                .padding(.horizontal, 20)
                .padding(.vertical, Spacing.sm)

                SettingsRowDivider(leadingInset: 20)
                Text(verbatim: "Server: " + serverSummary)
                    .font(.gradely(.caption))
                    .foregroundStyle(.secondary)
                    .frame(maxWidth: .infinity, alignment: .leading)
                    .padding(.horizontal, 20)
                    .padding(.vertical, Spacing.md)
                    .textSelection(.enabled)

                SettingsRowDivider(leadingInset: 20)
                HStack(spacing: Spacing.md) {
                    Text(verbatim: "Founding member")
                        .font(.gradely(.subheadline).weight(.semibold))
                    Spacer(minLength: Spacing.sm)
                    Picker(selection: Binding<Int>(
                        get: { store.debugFoundingOverride.map { $0 ? 1 : 0 } ?? -1 },
                        set: { store.setDebugFounding($0 < 0 ? nil : $0 == 1) }
                    )) {
                        Text(verbatim: "Server").tag(-1)
                        Text(verbatim: "Yes").tag(1)
                        Text(verbatim: "No").tag(0)
                    } label: {
                        Text(verbatim: "Founding member")
                    }
                    .labelsHidden()
                    .pickerStyle(.menu)
                    .accessibilityIdentifier("debugClubFounding")
                }
                .padding(.horizontal, 20)
                .padding(.vertical, Spacing.sm)

                SettingsRowDivider(leadingInset: 20)
                Toggle(isOn: Binding(get: { store.debugAllDrops }, set: { store.setDebugAllDrops($0) })) {
                    Text(verbatim: "All monthly icons collected")
                        .font(.gradely(.subheadline).weight(.semibold))
                }
                .tint(Brand.primary)
                .padding(.horizontal, 20)
                .padding(.vertical, Spacing.sm)
                .accessibilityIdentifier("debugClubAllDrops")

                SettingsRowDivider(leadingInset: 20)
                clubDebugButton("Show \"You're in\" celebration") {
                    store.showDebugCelebration(GradeyClubCelebration(kind: .level(max(store.level, 1))))
                }
                SettingsRowDivider(leadingInset: 20)
                clubDebugButton("Show icon celebration") {
                    store.showDebugCelebration(GradeyClubCelebration(kind: .icon(store.currentDrop?.art.icon ?? .frost)))
                }

                SettingsRowDivider(leadingInset: 20)
                clubDebugButton("Reset Club colour and icon") {
                    store.selectAccent(nil)
                    store.selectIcon(nil)
                }
                if store.pendingCode != nil {
                    SettingsRowDivider(leadingInset: 20)
                    clubDebugButton("Forget pending invite code") {
                        store.forgetPendingCode()
                    }
                }
                SettingsRowDivider(leadingInset: 20)
                clubDebugButton("Refresh Club from server") {
                    Task { await store.refresh(force: true) }
                }
            }
        }
        .accessibilityIdentifier("debugClubSection")
    }

    private func clubDebugButton(_ title: String, action: @escaping () -> Void) -> some View {
        Button(action: action) {
            Text(verbatim: title)
                .font(.gradely(.subheadline).weight(.semibold))
                .foregroundStyle(Brand.primary)
                .frame(maxWidth: .infinity, alignment: .leading)
                .padding(.horizontal, 20)
                .padding(.vertical, Spacing.md)
                .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
    }

    /// Every recap of this and last school year, whether it's out yet or not.
    private func recapSection(_ store: RecapStore) -> some View {
        let listed = Set(RecapCalendar.listed(at: store.now()).map(\.id))
        let periods = RecapCalendar.candidates(around: store.now()).sorted {
            $0.end != $1.end ? $0.end > $1.end : $0.kind.priority < $1.kind.priority
        }
        return SettingsSurface(padding: 0) {
            VStack(spacing: 0) {
                ForEach(Array(periods.enumerated()), id: \.element.id) { offset, period in
                    if offset > 0 { SettingsRowDivider(leadingInset: 20) }
                    Button {
                        recapPeriod = period
                    } label: {
                        HStack(spacing: Spacing.md) {
                            Text(verbatim: "Gradey Recap · " + RecapText.title(period))
                                .font(.gradely(.subheadline).weight(.semibold))
                                .foregroundStyle(.primary)
                            Spacer(minLength: Spacing.sm)
                            Text(verbatim: listed.contains(period.id) ? "out" : "not out yet")
                                .font(.gradely(.caption))
                                .foregroundStyle(.secondary)
                        }
                        .padding(.horizontal, 20)
                        .padding(.vertical, Spacing.md)
                        .contentShape(Rectangle())
                    }
                    .buttonStyle(.plain)
                }
            }
        }
        .accessibilityIdentifier("debugRecapSection")
        .recapStory(item: $recapPeriod, store: store)
    }

    private var progressSummary: String {
        guard let journey = snapshot.savedJourney, let step = snapshot.savedStep else {
            return AppL10n.string("debug.none")
        }
        return "\(journey.rawValue) / \(step.rawValue)"
    }

    private var actionTitle: LocalizedStringKey {
        switch pendingAction {
        case .restart(.upgrade): "debug.restartUpgrade.confirm.title"
        case .restart: "debug.restartNewUser.confirm.title"
        case .signOut: "debug.signOut.confirm.title"
        case .clearCache: "debug.clearCache.confirm.title"
        case .resetAsNewUser: "debug.resetAsNewUser.confirm.title"
        case nil: "debug.title"
        }
    }

    private var actionMessage: LocalizedStringKey {
        switch pendingAction {
        case .restart(.upgrade): "debug.restartUpgrade.confirm.message"
        case .restart: "debug.restartNewUser.confirm.message"
        case .signOut: "debug.signOut.confirm.message"
        case .clearCache: "debug.clearCache.confirm.message"
        case .resetAsNewUser: "debug.resetAsNewUser.confirm.message"
        case nil: "debug.message"
        }
    }

    private var actionConfirmTitle: LocalizedStringKey {
        switch pendingAction {
        case .signOut: "debug.signOut"
        case .clearCache: "debug.clearCache"
        case .resetAsNewUser: "debug.resetAsNewUser"
        default: "debug.restart.confirm"
        }
    }

    private var actionIsDestructive: Bool {
        switch pendingAction {
        case .signOut, .clearCache, .resetAsNewUser: true
        default: false
        }
    }

    private var actionDialogBinding: Binding<Bool> {
        Binding(
            get: { pendingAction != nil },
            set: { if !$0 { pendingAction = nil } }
        )
    }

    private func performPendingAction() {
        switch pendingAction {
        case .restart(let journey):
            onRestart(journey)
        case .signOut:
            onSignOut()
        case .clearCache:
            onClearCache()
        case .resetAsNewUser:
            onResetAsNewUser()
        case nil:
            break
        }
        pendingAction = nil
    }

    private func copyableRow(
        title: LocalizedStringKey,
        value: String?,
        copiedLabel: String,
        identifier: String
    ) -> some View {
        let display = displayValue(value)
        return Button {
            copy(display)
            copiedField = copiedLabel
        } label: {
            SettingsValueRow(title: title, value: display)
                .padding(20)
        }
        .buttonStyle(.plain)
        .accessibilityIdentifier(identifier)
    }

    private func displayValue(_ value: String?) -> String {
        let trimmed = value?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
        return trimmed.isEmpty ? AppL10n.string("debug.unavailable") : trimmed
    }

    private func copy(_ value: String) {
        #if os(iOS)
        UIPasteboard.general.string = value
        #elseif os(macOS)
        let pasteboard = NSPasteboard.general
        pasteboard.clearContents()
        pasteboard.setString(value, forType: .string)
        #endif
    }
}
