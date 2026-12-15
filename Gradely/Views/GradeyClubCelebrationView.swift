import SwiftUI

extension View {
    /// Shows the Club store's pending celebration over this view while
    /// `isActive`. The main window passes false while the Club page (which
    /// shows its own) or another sheet is up.
    func gradeyClubCelebrations(isActive: Bool) -> some View {
        modifier(GradeyClubCelebrationPresenter(isActive: isActive))
    }
}

private struct GradeyClubCelebrationPresenter: ViewModifier {
    let isActive: Bool
    @Bindable private var store = GradeyClubStore.shared

    func body(content: Content) -> some View {
        let item = Binding<GradeyClubCelebration?>(
            get: { isActive ? store.pendingCelebration : nil },
            set: { if $0 == nil { store.dismissCelebration() } }
        )
        #if os(iOS)
        content.fullScreenCover(item: item) { celebration in
            GradeyClubCelebrationView(celebration: celebration)
        }
        #else
        content.sheet(item: item) { celebration in
            GradeyClubCelebrationView(celebration: celebration)
                .frame(width: 440, height: 600)
        }
        #endif
    }
}

/// Full-screen preview for joining, a new level,
/// or an icon that's now yours. One button puts the new icon up.
struct GradeyClubCelebrationView: View {
    let celebration: GradeyClubCelebration

    @Environment(\.dismiss) private var dismiss
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @Bindable private var store = GradeyClubStore.shared
    @State private var appeared = false

    var body: some View {
        ZStack {
            ClubPaper(wave: newPrint?.wave ?? store.cardDesign.wave).ignoresSafeArea()

            VStack(spacing: Spacing.xl) {
                Spacer(minLength: Spacing.lg)

                hero
                    .scaleEffect(appeared || reduceMotion ? 1 : 0.6)
                    .rotationEffect(.degrees(appeared || reduceMotion ? 0 : -8))
                    .opacity(appeared ? 1 : 0)

                VStack(spacing: Spacing.sm) {
                    Text(verbatim: title)
                        .font(.gradely(size: 34, weight: .bold, relativeTo: .largeTitle))
                        .multilineTextAlignment(.center)
                        .fixedSize(horizontal: false, vertical: true)
                        .accessibilityAddTraits(.isHeader)
                    Text(verbatim: message)
                        .font(.gradely(.headline).weight(.medium))
                        .multilineTextAlignment(.center)
                        .opacity(0.8)
                        .fixedSize(horizontal: false, vertical: true)
                }
                .opacity(appeared ? 1 : 0)
                .offset(y: appeared || reduceMotion ? 0 : 16)

                Spacer(minLength: Spacing.lg)

                VStack(spacing: Spacing.sm) {
                    if let design = newPrint, store.cardDesign != design {
                        Button {
                            store.selectCardDesign(design)
                            dismiss()
                        } label: {
                            Text("club.celebration.usePrint")
                                .font(.gradely(.headline).weight(.bold))
                                .foregroundStyle(ClubWave.ink)
                                .frame(maxWidth: .infinity, minHeight: 50)
                                .background(ClubWave.mint, in: Capsule())
                        }
                        .buttonStyle(.plain)
                        .accessibilityIdentifier("gradeyClubCelebrationUsePrint")
                    } else if let icon = newIcon, store.isUnlocked(icon), store.activeIcon != icon {
                        Button {
                            store.selectIcon(icon)
                            dismiss()
                        } label: {
                            Text(verbatim: String(
                                format: AppL10n.string("club.celebration.useIcon"),
                                locale: AppLanguageOverride.locale,
                                icon.localizedTitle
                            ))
                            .font(.gradely(.headline).weight(.bold))
                            .foregroundStyle(ClubWave.ink)
                            .frame(maxWidth: .infinity, minHeight: 50)
                            .background(ClubWave.mint, in: Capsule())
                        }
                        .buttonStyle(.plain)
                        .accessibilityIdentifier("gradeyClubCelebrationUseIcon")
                    }
                    Button {
                        dismiss()
                    } label: {
                        Text("club.celebration.done")
                            .font(.gradely(.headline).weight(.semibold))
                            .frame(maxWidth: .infinity, minHeight: 50)
                            .contentShape(Rectangle())
                    }
                    .buttonStyle(.plain)
                    .accessibilityIdentifier("gradeyClubCelebrationDone")
                }
            }
            .foregroundStyle(ClubWave.white)
            .padding(.horizontal, Spacing.xl)
            .padding(.bottom, Spacing.lg)
            .frame(maxWidth: 520)
        }
        .environment(\.colorScheme, .light)
        .onAppear {
            withAnimation(reduceMotion ? .easeOut(duration: 0.2) : .spring(duration: 0.7, bounce: 0.35).delay(0.1)) {
                appeared = true
            }
        }
        .sensoryFeedback(.success, trigger: appeared)
        .accessibilityIdentifier("gradeyClubCelebration")
    }

    @ViewBuilder
    private var hero: some View {
        switch celebration.kind {
        case .level:
            GradeyClubCard(model: cardModel, canFlip: false)
                .frame(maxWidth: 340)
        case .icon(let icon):
            ClubIconThumbnail(imageName: icon.previewImageName, size: 168)
        }
    }

    private var cardModel: GradeyClubCardModel {
        var model = GradeyClubCardModel(store: store)
        if case .level(let level) = celebration.kind {
            model.isMember = true
            model.level = level
            if let newPrint { model.design = newPrint }
        }
        return model
    }

    private var newPrint: ClubCardDesign? {
        guard case .level(let level) = celebration.kind, store.level >= level else { return nil }
        return ClubCardDesign.reward(at: level)
    }

    /// The icon the button puts up: the one this level brought.
    private var newIcon: ClubAppIcon? {
        switch celebration.kind {
        case .level(let level):
            if level == GradeyClub.fiftyLevel { return .fifty }
            if level <= 1 { return store.isFounding ? .founding : .midnight }
            return level == 2 ? .violet : level == 3 ? .gold : nil
        case .icon(let icon):
            return icon
        }
    }

    private var title: String {
        switch celebration.kind {
        case .level(let level):
            let key = "club.celebration.level\(min(max(level, 1), GradeyClub.levelThresholds.count)).title"
            return AppL10n.string(String.LocalizationValue(key))
        case .icon:
            return AppL10n.string("club.celebration.icon.title")
        }
    }

    private var message: String {
        switch celebration.kind {
        case .level(let level):
            if level <= 1, store.isFounding {
                return AppL10n.string("club.celebration.level1.founding")
            }
            let key = "club.celebration.level\(min(max(level, 1), GradeyClub.levelThresholds.count)).message"
            return AppL10n.string(String.LocalizationValue(key))
        case .icon(let icon):
            return String(
                format: AppL10n.string("club.celebration.icon.message"),
                locale: AppLanguageOverride.locale,
                icon.localizedTitle
            )
        }
    }
}
