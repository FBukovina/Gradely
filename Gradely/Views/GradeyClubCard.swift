import CoreImage
import CoreImage.CIFilterBuiltins
import SwiftUI

/// What the member card shows. Built from the store, or by hand for the
/// share image and the celebration.
struct GradeyClubCardModel: Equatable {
    var isMember: Bool
    var level: Int
    var number: Int?
    var since: Date?
    var founding: Bool
    /// The tile colour: the member's own pick, else their level's colour.
    var colour: ClubTheme
    var code: String?
    var inviteURL: URL?
    /// Last day someone can still join as a founding member, for people
    /// who aren't in yet.
    var foundingUntil: Date?

    @MainActor
    init(store: GradeyClubStore) {
        let level = store.level
        isMember = store.isMember
        self.level = level
        number = store.member?.number
        since = store.member?.since
        founding = store.isFounding
        colour = store.activeAccent ?? ClubTheme.forLevel(level)
        code = store.status?.code
        inviteURL = store.status?.inviteURL
        foundingUntil = store.isFoundingOpen ? store.status?.foundingUntil : nil
    }

    init(
        isMember: Bool,
        level: Int,
        number: Int?,
        since: Date?,
        founding: Bool,
        colour: ClubTheme,
        code: String?,
        inviteURL: URL?,
        foundingUntil: Date? = nil
    ) {
        self.isMember = isMember
        self.level = level
        self.number = number
        self.since = since
        self.founding = founding
        self.colour = colour
        self.code = code
        self.inviteURL = inviteURL
        self.foundingUntil = foundingUntil
    }
}

extension ClubTheme {
    /// The card colour a level comes with: Půlnoc, Fialová, Zlatá.
    static func forLevel(_ level: Int) -> ClubTheme {
        switch level {
        case ..<2: .midnight
        case 2: .violet
        default: .gold
        }
    }
}

/// The Gradey Club member card: a flat tile in the member's Club colour
/// with ink text, like the Recap tiles. Tapping it turns it over to a QR
/// code of the invite, for showing a friend in person.
struct GradeyClubCard: View {
    let model: GradeyClubCardModel
    /// Off for the share image and the celebration.
    var canFlip = true

    @State private var showsBack = false
    @Environment(\.accessibilityReduceMotion) private var reduceMotion

    var body: some View {
        CardFlip(angle: showsBack ? 180 : 0, reduceMotion: reduceMotion) {
            GradeyClubCardFront(model: model)
        } back: {
            GradeyClubCardBack(model: model)
        }
        .aspectRatio(1.586, contentMode: .fit)
        .contentShape(RoundedRectangle(cornerRadius: Radius.card, style: .continuous))
        .onTapGesture {
            guard canFlip, model.inviteURL != nil else { return }
            withAnimation(reduceMotion ? .easeInOut(duration: 0.25) : .spring(duration: 0.6, bounce: 0.25)) {
                showsBack.toggle()
            }
        }
        .accessibilityElement(children: .combine)
        .accessibilityAddTraits(canFlip ? .isButton : [])
        .accessibilityHint(canFlip && model.inviteURL != nil ? Text("club.card.flipHint") : Text(verbatim: ""))
        .accessibilityIdentifier("gradeyClubCard")
    }
}

/// Turns between two faces by `angle` (0 front, 180 back), swapping them
/// halfway so the back never shows mirrored.
private struct CardFlip<Front: View, Back: View>: View, Animatable {
    var angle: Double
    var reduceMotion: Bool
    @ViewBuilder var front: Front
    @ViewBuilder var back: Back

    var animatableData: Double {
        get { angle }
        set { angle = newValue }
    }

    var body: some View {
        let showsBack = angle > 90
        ZStack {
            front.opacity(showsBack ? 0 : 1)
            back
                .opacity(showsBack ? 1 : 0)
                .rotation3DEffect(.degrees(reduceMotion ? 0 : 180), axis: (x: 0, y: 1, z: 0))
        }
        .rotation3DEffect(.degrees(reduceMotion ? 0 : angle), axis: (x: 0, y: 1, z: 0), perspective: 0.45)
    }
}

/// The tile both faces sit on.
private struct ClubCardSurface<Content: View>: View {
    let model: GradeyClubCardModel
    @ViewBuilder var content: Content

    var body: some View {
        let shape = RoundedRectangle(cornerRadius: Radius.card, style: .continuous)
        content
            .padding(Spacing.lg)
            .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topLeading)
            .foregroundStyle(model.isMember ? RecapPalette.ink : Color.primary)
            .background {
                if model.isMember {
                    shape.fill(model.colour.recapTile)
                } else {
                    shape.fill(Color.gradelyTertiaryFill)
                }
            }
            .overlay(alignment: .bottomTrailing) {
                // A big crown in the corner, cut off by the edge.
                GradelyIcon("crown", size: 150)
                    .dynamicTypeSize(.large)
                    .opacity(model.isMember ? 0.09 : 0.05)
                    .offset(x: 34, y: 34)
                    .accessibilityHidden(true)
            }
            .clipShape(shape)
            .dynamicTypeSize(...DynamicTypeSize.xxLarge)
    }
}

private struct GradeyClubCardFront: View {
    let model: GradeyClubCardModel

    var body: some View {
        ClubCardSurface(model: model) {
            VStack(alignment: .leading, spacing: 0) {
                HStack(alignment: .center, spacing: Spacing.sm) {
                    GradeyClubWordmark(size: 17)
                    Spacer(minLength: Spacing.sm)
                    if model.isMember {
                        Text(verbatim: GradeyClub.levelName(model.level).uppercased())
                            .font(.gradely(size: 12, weight: .bold))
                            .kerning(1.2)
                            .foregroundStyle(model.colour.recapTile)
                            .padding(.horizontal, 9)
                            .padding(.vertical, 4)
                            .background(RecapPalette.ink, in: Capsule())
                    } else {
                        GradelyIcon("square-lock-02", size: 18)
                            .foregroundStyle(.secondary)
                    }
                }

                Spacer(minLength: Spacing.md)

                Text(verbatim: numberText)
                    .font(.gradely(size: 46, weight: .bold))
                    .monospacedDigit()
                    .kerning(1)
                    .lineLimit(1)
                    .minimumScaleFactor(0.6)
                    .foregroundStyle(model.isMember ? AnyShapeStyle(RecapPalette.ink) : AnyShapeStyle(.secondary))
                    .accessibilityLabel(Text(verbatim: numberAccessibility))

                Spacer(minLength: Spacing.sm)

                if model.isMember {
                    HStack(spacing: Spacing.xs) {
                        if model.founding {
                            GradelyIcon("star", size: 14)
                            Text("club.card.founding")
                                .font(.gradely(.subheadline).weight(.bold))
                        } else if let since = model.since {
                            Text(verbatim: String(
                                format: AppL10n.string("club.card.since"),
                                locale: AppLanguageOverride.locale,
                                SchoolDateFormatting.shortDate(since)
                            ))
                            .font(.gradely(.subheadline).weight(.semibold))
                            .opacity(0.75)
                        }
                    }
                    .lineLimit(1)
                    .minimumScaleFactor(0.8)
                } else {
                    Text(verbatim: lockedMessage)
                        .font(.gradely(.subheadline).weight(.medium))
                        .foregroundStyle(.secondary)
                        .fixedSize(horizontal: false, vertical: true)
                        .lineLimit(2)
                }
            }
        }
        .overlay(alignment: .bottom) {
            if model.isMember, model.founding {
                FoundingStripe()
                    .frame(height: 7)
                    .accessibilityHidden(true)
            }
        }
        // The stripe follows the card's rounded corners.
        .clipShape(RoundedRectangle(cornerRadius: Radius.card, style: .continuous))
    }

    private var numberText: String {
        guard model.isMember else { return "#????" }
        return model.number.map(GradeyClub.memberNumber) ?? "#----"
    }

    private var numberAccessibility: String {
        guard model.isMember, let number = model.number else { return "" }
        return String(format: AppL10n.string("club.card.numberAccessibility"), locale: AppLanguageOverride.locale, number)
    }

    private var lockedMessage: String {
        if let until = model.foundingUntil {
            return String(
                format: AppL10n.string("club.card.lockedFounding"),
                locale: AppLanguageOverride.locale,
                SchoolDateFormatting.shortDate(until)
            )
        }
        return AppL10n.string("club.card.locked")
    }
}

/// Founding members' cards end in a band of all four Club colours.
private struct FoundingStripe: View {
    var body: some View {
        HStack(spacing: 0) {
            ForEach(ClubTheme.allCases) { theme in
                Rectangle().fill(theme.primary)
            }
        }
        .environment(\.colorScheme, .light)
    }
}

private struct GradeyClubCardBack: View {
    let model: GradeyClubCardModel

    var body: some View {
        ClubCardSurface(model: model) {
            HStack(alignment: .center, spacing: Spacing.lg) {
                if let url = model.inviteURL {
                    GradeyClubQRCode(text: url.absoluteString)
                        .aspectRatio(1, contentMode: .fit)
                        .frame(maxHeight: .infinity)
                }
                VStack(alignment: .leading, spacing: Spacing.xs) {
                    Text("club.card.back.title")
                        .font(.gradely(.subheadline).weight(.semibold))
                        .opacity(0.75)
                    if let code = model.code {
                        Text(verbatim: code)
                            .font(.gradely(size: 30, weight: .bold))
                            .kerning(3)
                            .lineLimit(1)
                            .minimumScaleFactor(0.6)
                            .accessibilityLabel(Text(verbatim: code.map(String.init).joined(separator: " ")))
                    }
                    Text("club.card.back.scan")
                        .font(.gradely(.footnote).weight(.medium))
                        .opacity(0.75)
                        .fixedSize(horizontal: false, vertical: true)
                }
                .frame(maxWidth: .infinity, alignment: .leading)
            }
        }
    }
}

/// The crown and "Gradey Club", in the colour around it.
struct GradeyClubWordmark: View {
    var size: CGFloat = 17

    var body: some View {
        HStack(spacing: size * 0.3) {
            GradelyIcon("crown", size: size * 1.1)
                .dynamicTypeSize(.large)
            Text(verbatim: "Gradey Club")
                .font(.gradely(size: size, weight: .bold))
        }
        .dynamicTypeSize(.large)
        .fixedSize()
        .accessibilityElement(children: .ignore)
        .accessibilityLabel(Text(verbatim: "Gradey Club"))
    }
}

/// A QR code in the foreground colour on a clear background.
struct GradeyClubQRCode: View {
    let text: String

    var body: some View {
        if let image = ClubQRCodeImage.make(text) {
            Image(decorative: image, scale: 1)
                .resizable()
                .interpolation(.none)
                .renderingMode(.template)
                .accessibilityHidden(true)
        }
    }
}

enum ClubQRCodeImage {
    private static let context = CIContext()

    /// The code's modules opaque, everything else clear, so it can be tinted.
    static func make(_ text: String) -> CGImage? {
        let generator = CIFilter.qrCodeGenerator()
        generator.message = Data(text.utf8)
        generator.correctionLevel = "M"
        guard let code = generator.outputImage else { return nil }
        let inverted = code.applyingFilter("CIColorInvert")
        let mask = inverted.applyingFilter("CIMaskToAlpha")
        let scaled = mask.transformed(by: CGAffineTransform(scaleX: 8, y: 8))
        return context.createCGImage(scaled, from: scaled.extent)
    }
}

/// An icon's picker thumbnail with the iOS corner shape.
struct ClubIconThumbnail: View {
    let imageName: String
    var size: CGFloat = 60
    var isLocked = false

    var body: some View {
        Image(imageName)
            .resizable()
            .interpolation(.high)
            .frame(width: size, height: size)
            .clipShape(RoundedRectangle(cornerRadius: size * 0.235, style: .continuous))
            .saturation(isLocked ? 0.2 : 1)
            .opacity(isLocked ? 0.55 : 1)
    }
}
