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
    case orbit, ribbon, prism, halo, eclipse, spectrum, obsidian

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

    var isDark: Bool { self == .eclipse || self == .spectrum || self == .obsidian }
    var ink: Color { isDark ? .white : RecapPalette.ink }

    var accent: Color {
        switch self {
        case .halo: .gradelyAdaptive(light: Color(red: 0, green: 0.45, blue: 0.47), dark: .mint)
        case .eclipse: .gradelyAdaptive(light: .indigo, dark: Color(red: 0.71, green: 0.76, blue: 1))
        case .spectrum: .gradelyAdaptive(light: .purple, dark: Color(red: 1, green: 0.57, blue: 0.92))
        case .obsidian: .gradelyAdaptive(light: .indigo, dark: Color(red: 0.64, green: 0.90, blue: 1))
        default: Brand.primary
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

/// A shared foil stamp for the card, invitation and small previews. The
/// right-hand placement on the card leaves the member number unobstructed.
struct ClubObsidian: View {
    enum Placement { case card, story, swatch }
    let placement: Placement

    var body: some View {
        GeometryReader { proxy in
            let w = proxy.size.width
            let h = proxy.size.height
            let width = w * (placement == .card ? 0.41 : placement == .story ? 0.54 : 0.69)
            let center = UnitPoint(x: placement == .card ? 0.75 : 0.5,
                                   y: placement == .story ? 0.293 : placement == .card ? 0.535 : 0.5)
            RadialGradient(colors: [
                Color(red: 0.19, green: 0.18, blue: 0.255),
                Color(red: 0.077, green: 0.077, blue: 0.106),
                Color(red: 0.018, green: 0.018, blue: 0.027)
            ], center: center, startRadius: 0, endRadius: w * 0.66)
            FiftyStamp()
                .fill(Self.foil, style: FillStyle(eoFill: true))
                .overlay(FiftyStamp().stroke(.white.opacity(0.52), lineWidth: width * 0.003))
                .frame(width: width, height: width / 1.5)
                .position(x: w * center.x, y: h * center.y)
        }
        .accessibilityHidden(true)
    }

    private static let foil = LinearGradient(
        colors: [
            .white, Color(red: 0.58, green: 0.97, blue: 1), Color(red: 0.59, green: 0.62, blue: 0.98),
            Color(red: 0.96, green: 0.79, blue: 1), .white, Color(red: 1, green: 0.86, blue: 0.65),
            Color(red: 0.53, green: 0.95, blue: 0.89), Color(red: 0.52, green: 0.61, blue: 0.95), .white
        ],
        startPoint: UnitPoint(x: 0.16, y: 0), endPoint: UnitPoint(x: 0.86, y: 1)
    )
}

private struct FiftyStamp: Shape {
    func path(in rect: CGRect) -> Path {
        var path = Path()
        path.move(to: CGPoint(x: 7, y: 2))
        path.addLine(to: CGPoint(x: 66, y: 2))
        path.addLine(to: CGPoint(x: 66, y: 21))
        path.addLine(to: CGPoint(x: 24, y: 21))
        path.addLine(to: CGPoint(x: 22, y: 39))
        path.addCurve(to: CGPoint(x: 71, y: 66),
                      control1: CGPoint(x: 43, y: 23), control2: CGPoint(x: 71, y: 38))
        path.addCurve(to: CGPoint(x: 36, y: 100),
                      control1: CGPoint(x: 71, y: 87), control2: CGPoint(x: 56, y: 100))
        path.addCurve(to: CGPoint(x: 0, y: 71),
                      control1: CGPoint(x: 16, y: 100), control2: CGPoint(x: 2, y: 90))
        path.addLine(to: CGPoint(x: 22, y: 71))
        path.addCurve(to: CGPoint(x: 49, y: 66),
                      control1: CGPoint(x: 25, y: 86), control2: CGPoint(x: 49, y: 85))
        path.addCurve(to: CGPoint(x: 22, y: 60),
                      control1: CGPoint(x: 49, y: 48), control2: CGPoint(x: 28, y: 46))
        path.addLine(to: CGPoint(x: 1, y: 56))
        path.closeSubpath()
        path.addRoundedRect(in: CGRect(x: 75, y: 0, width: 75, height: 100), cornerSize: CGSize(width: 37.5, height: 37.5))
        path.addRoundedRect(in: CGRect(x: 98, y: 20, width: 29, height: 60), cornerSize: CGSize(width: 14.5, height: 14.5))
        return path.applying(CGAffineTransform(translationX: rect.minX, y: rect.minY)
            .scaledBy(x: rect.width / 150, y: rect.height / 100))
    }
}


/// The same artwork is used for the locked preview, the card and its celebration.
struct ClubRewardPrint: View {
    let design: ClubCardDesign

    var body: some View {
        if design == .obsidian {
            ClubObsidian(placement: .card)
        } else {
            artwork
        }
    }

    private var artwork: some View {
        Canvas { context, size in
            let w = size.width, h = size.height
            let bounds = Path(CGRect(origin: .zero, size: size))
            let center = CGPoint(x: w * 0.79, y: h * 0.56)
            let night = Color(red: 0.045, green: 0.048, blue: 0.11)
            switch design {
            case .halo:
                let pearl = Gradient(colors: [
                    Color(red: 0.64, green: 1, blue: 0.88), .white,
                    Color(red: 0.66, green: 0.88, blue: 1),
                    Color(red: 0.91, green: 0.77, blue: 1), .white
                ])
                context.fill(bounds, with: .linearGradient(pearl, startPoint: .zero, endPoint: CGPoint(x: w, y: h)))
                for i in 0..<18 {
                    let r = h * (0.25 + 0.029 * CGFloat(i))
                    let ring = Path(ellipseIn: CGRect(x: center.x - r, y: center.y - r, width: 2*r, height: 2*r))
                    context.stroke(ring, with: .linearGradient(pearl, startPoint: CGPoint(x: center.x-r, y: center.y-r),
                                                                endPoint: CGPoint(x: center.x+r, y: center.y+r)),
                                   lineWidth: h * 0.022)
                }
            case .eclipse:
                let glow = Gradient(colors: [.white, .white, .indigo, night])
                context.fill(bounds, with: .radialGradient(glow, center: center,
                                                          startRadius: h * 0.285, endRadius: h * 0.58))
                let radius = h * 0.318
                let disc = CGRect(x: center.x-radius, y: center.y-radius, width: 2*radius, height: 2*radius)
                context.fill(Path(ellipseIn: disc), with: .color(night))
            case .spectrum:
                context.fill(bounds, with: .color(night))
                let spectrum = Gradient(colors: [.mint, .cyan, .indigo, .purple, .pink, .orange, .yellow])
                for i in 0..<48 {
                    let t = CGFloat(i) / 47
                    var curve = Path()
                    curve.move(to: CGPoint(x: w * (0.48 + 0.42*t), y: h * 1.12))
                    curve.addCurve(to: CGPoint(x: w * (1.07 - 0.42*t), y: -h * 0.12),
                                   control1: CGPoint(x: w * (0.52 + 0.57*t), y: h * (0.22 + 0.7*t)),
                                   control2: CGPoint(x: w * (1.15 - 0.69*t), y: h * (0.88 - t)))
                    context.stroke(curve, with: .linearGradient(spectrum, startPoint: CGPoint(x: w*0.42, y: h),
                                                              endPoint: CGPoint(x: w, y: 0)), lineWidth: h * 0.007)
                }
            default: break
            }
        }
        .accessibilityHidden(true)
    }
}

private struct ClubPrint: View {
    let model: GradeyClubCardModel

    var body: some View {
        if model.design.requiredLevel > 0 {
            ClubRewardPrint(design: model.design)
        } else {
            standardPrint
        }
    }

    private var standardPrint: some View {
        let base = model.isMember ? model.colour.recapTile : Color(red: 0.39, green: 1, blue: 0.79)
        return ZStack {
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
                case .halo, .eclipse, .spectrum, .obsidian: break
                }
            }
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
            .foregroundStyle(model.design.ink)
            .background {
                ClubPrint(model: model)
                    .overlay {
                        if isBack && model.design.isDark {
                            // Keep the QR instructions legible over the luminous part of the print.
                            LinearGradient(colors: [.clear, .black.opacity(0.82), .black.opacity(0.84)],
                                           startPoint: .leading, endPoint: .trailing)
                        } else if model.design == .spectrum {
                            LinearGradient(colors: [.clear, .black.opacity(0.65)],
                                           startPoint: UnitPoint(x: 0.38, y: 0.66), endPoint: .bottomLeading)
                        }
                    }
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
                            .foregroundStyle(badgeInk)
                            .padding(.horizontal, 9)
                            .padding(.vertical, 4)
                            .background(model.design.ink, in: Capsule())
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
                    .foregroundStyle(model.design.ink)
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

    private var badgeInk: Color {
        if model.design.isDark { return RecapPalette.ink }
        if model.design == .halo { return .white }
        return model.colour.recapTile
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
