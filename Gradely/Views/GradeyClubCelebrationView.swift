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

/// Full screen, in the Club colour, with confetti: "You're in", a new level,
/// or an icon that's now yours. One button puts the new icon up.
struct GradeyClubCelebrationView: View {
    let celebration: GradeyClubCelebration

    @Environment(\.dismiss) private var dismiss
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @Bindable private var store = GradeyClubStore.shared
    @State private var appeared = false

    var body: some View {
        ZStack {
            if let newPrint {
                newPrint.accent.opacity(0.22).background(.white).ignoresSafeArea()
            } else {
                colour.recapTile.ignoresSafeArea()
            }

            ClubConfetti(isRunning: !reduceMotion)
                .ignoresSafeArea()
                .accessibilityHidden(true)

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
                                .foregroundStyle(.white)
                                .frame(maxWidth: .infinity, minHeight: 50)
                                .background(RecapPalette.ink, in: Capsule())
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
                            .foregroundStyle(colour.recapTile)
                            .frame(maxWidth: .infinity, minHeight: 50)
                            .background(RecapPalette.ink, in: Capsule())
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
            .foregroundStyle(RecapPalette.ink)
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
                .overlay {
                    // The card is the same colour as the screen, so it gets an edge.
                    RoundedRectangle(cornerRadius: Radius.card, style: .continuous)
                        .strokeBorder(RecapPalette.ink.opacity(0.85), lineWidth: 2)
                }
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
            model.colour = store.activeAccent ?? ClubTheme.forLevel(level)
        }
        return model
    }

    private var colour: ClubTheme {
        switch celebration.kind {
        case .level(let level): store.activeAccent ?? ClubTheme.forLevel(level)
        case .icon(let icon): icon.backdrop
        }
    }

    private var newPrint: ClubCardDesign? {
        guard case .level(let level) = celebration.kind, store.level >= level else { return nil }
        return ClubCardDesign.reward(at: level)
    }

    /// The icon the button puts up: the one this level brought.
    private var newIcon: ClubAppIcon? {
        switch celebration.kind {
        case .level(let level):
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

/// Paper confetti in the Club colours and ink, falling and turning.
/// Without motion it's a still sprinkle.
struct ClubConfetti: View {
    var isRunning = true

    private struct Piece {
        var x: Double
        var delay: Double
        var speed: Double
        var drift: Double
        var spin: Double
        var size: CGSize
        var colour: Color
    }

    private static let colours: [Color] = ClubTheme.allCases.flatMap { [$0.primary, $0.recapTile] } + [RecapPalette.ink, .white]

    private static let pieces: [Piece] = {
        var generator = SystemRandomNumberGenerator()
        return (0..<90).map { index in
            Piece(
                x: Double.random(in: 0...1, using: &generator),
                delay: Double.random(in: 0...1.6, using: &generator),
                speed: Double.random(in: 0.22...0.42, using: &generator),
                drift: Double.random(in: -40...40, using: &generator),
                spin: Double.random(in: 1.5...4, using: &generator) * (index.isMultiple(of: 2) ? 1 : -1),
                size: CGSize(width: Double.random(in: 6...11, using: &generator), height: Double.random(in: 10...18, using: &generator)),
                colour: colours[index % colours.count]
            )
        }
    }()

    @State private var start = Date.now

    var body: some View {
        TimelineView(.animation(paused: !isRunning)) { timeline in
            Canvas { context, size in
                let elapsed = isRunning ? timeline.date.timeIntervalSince(start) : 2.2
                for piece in Self.pieces {
                    let t = elapsed - piece.delay
                    guard t > 0 else { continue }
                    let y = -30 + t * piece.speed * size.height
                    guard y < size.height + 30 else { continue }
                    let x = piece.x * size.width + sin(t * 2 + piece.x * 6) * piece.drift
                    var pieceContext = context
                    pieceContext.translateBy(x: x, y: y)
                    pieceContext.rotate(by: .radians(t * piece.spin))
                    // Squashing one side reads as the paper turning over.
                    let flip = abs(cos(t * piece.spin * 0.8))
                    let rect = CGRect(
                        x: -piece.size.width / 2,
                        y: -piece.size.height * flip / 2,
                        width: piece.size.width,
                        height: max(piece.size.height * flip, 1.5)
                    )
                    pieceContext.fill(Path(roundedRect: rect, cornerRadius: 1.5), with: .color(piece.colour))
                }
            }
        }
        .allowsHitTesting(false)
        .environment(\.colorScheme, .light)
    }
}
