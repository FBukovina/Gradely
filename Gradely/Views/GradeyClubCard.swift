import CoreImage
import CoreImage.CIFilterBuiltins
import SwiftUI

/// Snapshot used by the card, public invite and celebration.
struct GradeyClubCardModel: Equatable {
    var isMember: Bool
    var level: Int
    var number: Int?
    var since: Date?
    var founding: Bool
    var code: String?
    var inviteURL: URL?
    /// Last day someone can still join as a founding member, for people
    /// who aren't in yet.
    var foundingUntil: Date?
    var design: ClubCardDesign = .ribbon

    @MainActor
    init(store: GradeyClubStore) {
        let level = store.level
        isMember = store.isMember
        self.level = level
        design = store.cardDesign
        number = store.member?.number
        since = store.member?.since
        founding = store.isFounding
        code = store.status?.code
        inviteURL = store.status?.inviteURL
        foundingUntil = store.isFoundingOpen ? store.status?.foundingUntil : nil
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

/// Tapping the Club card turns it over to a QR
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
    case ribbon, orbit, prism, halo, eclipse, spectrum, obsidian

    var requiredLevel: Int {
        switch self {
        case .orbit, .ribbon, .prism: 0
        case .halo: 4
        case .eclipse: 5
        case .spectrum: 6
        case .obsidian: GradeyClub.fiftyLevel
        }
    }

    static func reward(at level: Int) -> Self? {
        allCases.first { $0.requiredLevel > 0 && $0.requiredLevel == level }
    }

    // Keep saved card designs, including the unlock thresholds of the old prints.
    var wave: ClubWave {
        switch self {
        case .ribbon: .tide
        case .orbit: .sorbet
        case .prism: .matcha
        case .halo: .dusk
        case .eclipse: .aurora
        case .spectrum: .onyx
        case .obsidian: .fifty
        }
    }

    var title: LocalizedStringKey {
        switch self {
        case .orbit: "club.design.orbit"
        case .ribbon: "club.design.ribbon"
        case .prism: "club.design.prism"
        case .halo: "club.design.halo"
        case .eclipse: "club.design.eclipse"
        case .spectrum: "club.design.spectrum"
        case .obsidian: "club.design.obsidian"
        }
    }
}

struct ClubRewardPrint: View {
    let design: ClubCardDesign

    var body: some View {
        ClubPaper(wave: design.wave)
            .overlay {
                ClubWaveLines(wave: design.wave, placement: .card)
            }
            .accessibilityHidden(true)
    }
}

/// The tile both faces sit on.
private struct ClubCardSurface<Content: View>: View {
    let model: GradeyClubCardModel
    var isBack = false
    @ViewBuilder var content: Content

    var body: some View {
        let shape = RoundedRectangle(cornerRadius: Radius.card, style: .continuous)
        content
            .padding(Spacing.lg)
            .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topLeading)
            .foregroundStyle(ClubWave.white)
            .background {
                ClubRewardPrint(design: model.design)
                    .overlay {
                        if !model.isMember {
                            LinearGradient(colors: [.black.opacity(0.94), .clear],
                                           startPoint: .bottom, endPoint: .center)
                        }
                        if isBack {
                            LinearGradient(colors: [.clear, .black.opacity(0.82), .black.opacity(0.84)],
                                           startPoint: .leading, endPoint: .trailing)
                        }
                    }
            }
            .clipShape(shape)
            .overlay(shape.strokeBorder(.white.opacity(0.10)))
            .dynamicTypeSize(...DynamicTypeSize.xxLarge)
    }
}

private struct GradeyClubCardFront: View {
    let model: GradeyClubCardModel

    var body: some View {
        ClubCardSurface(model: model) {
            VStack(alignment: .leading, spacing: 0) {
                HStack(alignment: .center, spacing: Spacing.sm) {
                    GradeyClubWordmark(size: 18)
                    Spacer(minLength: Spacing.sm)
                    if model.isMember {
                        Text(verbatim: GradeyClub.levelName(model.level).uppercased())
                            .font(.gradely(size: 12, weight: .bold))
                            .kerning(model.design == .obsidian ? 3 : 1.4)
                            .foregroundStyle(model.design.wave.highlight)
                    } else {
                        Text("club.invite.codeLabel")
                            .font(.gradely(.caption).weight(.bold))
                            .lineLimit(1)
                            .minimumScaleFactor(0.75)
                    }
                }

                Spacer(minLength: Spacing.md)

                Text(verbatim: numberText)
                    .font(.gradely(size: model.design == .obsidian ? 39 : 46, weight: .bold))
                    .monospacedDigit()
                    .kerning(1)
                    .lineLimit(1)
                    .minimumScaleFactor(0.6)
                    .foregroundStyle(model.design.wave.highlight)
                    .shadow(color: ClubWave.black.opacity(0.95), radius: 5)
                    .accessibilityLabel(Text(verbatim: numberAccessibility))

                if model.design == .obsidian {
                    Spacer().frame(height: 1)
                } else {
                    Spacer(minLength: Spacing.sm)
                    Color.clear.frame(height: 22)
                }

                if model.isMember {
                    HStack(spacing: Spacing.xs) {
                        if model.founding {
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
                        .foregroundStyle(ClubWave.white.opacity(0.9))
                        .fixedSize(horizontal: false, vertical: true)
                        .lineLimit(2)
                }
            }
        }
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

private struct GradeyClubCardBack: View {
    let model: GradeyClubCardModel

    var body: some View {
        ClubCardSurface(model: model, isBack: true) {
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
