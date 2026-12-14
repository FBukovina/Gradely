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
    var design: ClubCardDesign = .orbit

    @MainActor
    init(store: GradeyClubStore) {
        let level = store.level
        isMember = store.isMember
        self.level = level
        design = store.cardDesign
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

/// The Gradey Club card uses the selected print and the member’s Club colour
/// with dark text. Tapping it turns it over to a QR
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
        .accessibilityValue(showsBack ? Text("club.card.back.title") : Text(verbatim: "Gradey Club"))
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

/// Only the decoration changes. The card number and perks come from the server.
enum ClubCardDesign: String, CaseIterable {
    case orbit, ribbon, prism

    var title: LocalizedStringKey {
        switch self {
        case .orbit: "club.design.orbit"
        case .ribbon: "club.design.ribbon"
        case .prism: "club.design.prism"
        }
    }
}

private struct ClubPrint: View {
    let model: GradeyClubCardModel

    var body: some View {
        let base = model.isMember ? model.colour.recapTile : Color(red: 0.39, green: 1, blue: 0.79)
        ZStack {
            LinearGradient(colors: [base, base.opacity(0.58), base], startPoint: .topLeading, endPoint: .bottomTrailing)
                .background(.white)
            Canvas { context, size in
                let w = size.width, h = size.height
                let ink = GraphicsContext.Shading.color(RecapPalette.ink.opacity(0.16))
                switch model.design {
                case .orbit:
                    for n in 0..<24 {
                        let r = h * (0.32 + CGFloat(n) * 0.031)
                        let x = w * 0.93 + CGFloat(n) * w * 0.006
                        let y = h * 0.77
                        let circle = Path(ellipseIn: CGRect(x: x-r, y: y-r, width: r*2, height: r*2))
                        context.stroke(circle, with: ink, lineWidth: 0.8)
                    }
                case .ribbon:
                    for n in 0..<30 {
                        let t = CGFloat(n) / 29
                        var wave = Path()
                        wave.move(to: CGPoint(x: -1, y: h * (1.14 - 0.18*t)))
                        wave.addCurve(to: CGPoint(x: w * 1.02, y: h * (0.4 + t * 0.68)),
                                      control1: CGPoint(x: w * 0.48, y: h * (1.2 - t)),
                                      control2: CGPoint(x: w * 0.6, y: h * (t - 0.32)))
                        context.stroke(wave, with: ink, lineWidth: 0.9)
                    }
                case .prism:
                    for n in 0..<12 {
                        let start = CGFloat(n) * w / 12
                        var wedge = Path()
                        wedge.move(to: CGPoint(x: w * 0.75, y: h * 0.18))
                        wedge.addLine(to: CGPoint(x: start, y: h))
                        wedge.addLine(to: CGPoint(x: start + w / 12, y: h))
                        wedge.closeSubpath()
                        context.fill(wedge, with: .color(n.isMultiple(of: 2) ? .white.opacity(0.4) : RecapPalette.ink.opacity(0.055)))
                    }
                }
            }
        }
        .accessibilityHidden(true)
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
            .foregroundStyle(RecapPalette.ink)
            .background { ClubPrint(model: model) }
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
                        Text("club.invite.codeLabel")
                            .font(.gradely(.caption).weight(.bold))
                            .lineLimit(1)
                            .minimumScaleFactor(0.75)
                    }
                }

                Spacer(minLength: Spacing.md)

                Text(verbatim: numberText)
                    .font(.gradely(size: 46, weight: .bold))
                    .monospacedDigit()
                    .kerning(1)
                    .lineLimit(1)
                    .minimumScaleFactor(0.6)
                    .foregroundStyle(RecapPalette.ink)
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
                        .foregroundStyle(RecapPalette.ink.opacity(0.85))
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
        guard model.isMember else { return model.code ?? "Gradey" }
        return model.number.map(GradeyClub.memberNumber) ?? GradeyClub.levelName(model.level)
    }

    private var numberAccessibility: String {
        guard model.isMember else { return model.code?.map(String.init).joined(separator: " ") ?? "" }
        guard let number = model.number else { return GradeyClub.levelName(model.level) }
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
                        .foregroundStyle(.black)
                        .padding(14)
                        .background(.white, in: RoundedRectangle(cornerRadius: 12))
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
