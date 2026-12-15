import SwiftUI

/// Shared with the offline icon renderer. Raw values keep existing icon selections valid.
nonisolated enum ClubWave: String, CaseIterable, Sendable {
    case tide, sorbet, matcha, dusk, aurora, onyx, fifty

    static let mint = Color(.sRGB, red: 26/255, green: 1, blue: 190/255)
    static let green = Color(.sRGB, red: 31/255, green: 249/255, blue: 140/255)
    static let white = Color(.sRGB, red: 242/255, green: 1, blue: 249/255)
    static let ink = Color(.sRGB, red: 4/255, green: 24/255, blue: 20/255)
    static let black = Color(.sRGB, red: 8/255, green: 8/255, blue: 14/255)

    var highlight: Color { self == .fifty ? .white : Self.mint }

    /// The pinch, width and direction distinguish prints at small sizes.
    var profile: (lines: Int, pinch: CGFloat, zoom: CGFloat, flipped: Bool) {
        switch self {
        case .tide:    (30, 0.50, 1, false)
        case .sorbet:  (19, 0.35, 1.18, false)
        case .matcha:  (23, 0.60, 1.30, true)
        case .dusk:    (33, 0.68, 1.16, false)
        case .aurora:  (37, 0.42, 1.27, true)
        case .onyx:    (42, 0.30, 1.45, false)
        case .fifty:   (26, 0.54, 1.14, false)
        }
    }
}

/// Gradey's App Store artwork, in the same sRGB values and relative positions
/// as AppStoreMockups/2.10/tools/make_pages.py. Independent of system appearance.
struct ClubPaper: View {
    let wave: ClubWave

    var body: some View {
        if wave == .fifty {
            ClubWave.black
        } else {
            GeometryReader { proxy in
                let size = proxy.size
                let landscape = size.width > size.height
                let x = size.width / (landscape ? 2880 : 1320)
                let y = size.height / (landscape ? 1800 : 2868)
                ZStack(alignment: .topLeading) {
                    LinearGradient(stops: [
                        .init(color: Color(.sRGB, red: 8/255, green: 25/255, blue: 15/255), location: 0),
                        .init(color: Color(.sRGB, red: 10/255, green: 32/255, blue: 24/255), location: 0.55),
                        .init(color: Color(.sRGB, red: 6/255, green: 20/255, blue: 14/255), location: 1)
                    ], startPoint: .top, endPoint: .bottom)
                    EllipticalGradient(colors: [ClubWave.green.opacity(0.08), ClubWave.green.opacity(0)])
                        .frame(width: 1260*x, height: 1260*y)
                        .position(x: 0, y: size.height)
                    EllipticalGradient(colors: [ClubWave.mint.opacity(0.16), ClubWave.mint.opacity(0)])
                        .frame(width: 1680*x, height: 1260*y)
                        .position(x: size.width * 0.85, y: size.height * 0.08)
                }
                .frame(width: size.width, height: size.height)
                .clipped()
            }
        }
    }
}

/// One family of cubic curves for the card, public invite, Recap and app icons.
/// Regular lines fan around a single crossing. Small icons use fewer, thicker lines.
struct ClubWaveLines: View {
    enum Placement { case card, poster, icon }
    let wave: ClubWave
    var placement: Placement = .poster
    var iconColors: [Color]? = nil
    var phase: Double = 0

    private static let foil = Gradient(colors: [
        Color(red: 0.72, green: 0.57, blue: 1), .white,
        Color(red: 0.49, green: 0.76, blue: 1),
        Color(red: 0.36, green: 1, blue: 0.91),
        Color(red: 1, green: 0.78, blue: 0.59)
    ])

    var body: some View {
        Canvas { context, size in
            let profile = wave.profile
            let icon = placement == .icon
            let card = placement == .card
            let small = size.width < 110 && !icon
            let w = size.width
            let h = size.height
            let count = icon ? (wave == .tide ? 7 : wave == .fifty ? 11 : 9) :
                small ? 8 : card ? profile.lines : max(15, profile.lines - 5)
            let thickness: CGFloat = icon ? w * 0.021 : small ? 0.8 : max(0.8, w / 408)
            let zoom = icon ? 1.55 : max(profile.zoom, card ? 1 : 1.26)
            let pinch = icon ? (wave == .tide ? 0.42 : profile.pinch) : profile.pinch
            let width = w * max(zoom, 2 * max(pinch, 1 - pinch))
            let height = h * (icon && wave != .tide ? 1.25 : 1)
            let start = w * pinch - width / 2
            let shift = icon ? h * (wave == .tide ? -0.08 : -0.24) : card ? 0 : -h * 0.08
            let motion = CGFloat(sin(phase)) * height * 0.05
            let colors = iconColors ?? [ClubWave.mint, ClubWave.green]
            let paint = GraphicsContext.Shading.linearGradient(Gradient(colors: colors),
                startPoint: .zero, endPoint: CGPoint(x: w, y: h))

            for index in 0..<count {
                let t = CGFloat(index) / CGFloat(count - 1)
                var path = Path()
                path.move(to: CGPoint(x: start - 1, y: shift + height * (1.14 - 0.18*t)))
                path.addCurve(to: CGPoint(x: start + width * 1.02, y: shift + height * (0.4 + t*0.68)),
                              control1: CGPoint(x: start + width * 0.48, y: shift + height * (1.2 - t) + motion),
                              control2: CGPoint(x: start + width * 0.6, y: shift + height * (t - 0.32) - motion))
                if wave == .fifty {
                    context.stroke(path, with: .linearGradient(Self.foil,
                        startPoint: CGPoint(x: w * 0.42, y: h * (0.63 + 0.41*t)),
                        endPoint: CGPoint(x: w * 0.88, y: h * (0.15 + 0.47*t))), lineWidth: thickness)
                } else {
                    context.stroke(path, with: paint, lineWidth: thickness)
                }
            }
        }
        .scaleEffect(x: wave.profile.flipped ? -1 : 1, y: 1)
        .mask {
            if placement == .card {
                LinearGradient(stops: [
                    .init(color: .black.opacity(0.025), location: 0.28),
                    .init(color: .black.opacity(0.10), location: wave == .tide ? 0.32 : 0.42),
                    .init(color: .black.opacity(0.88), location: 0.56),
                    .init(color: .black.opacity(0.86), location: 1)
                ], startPoint: .leading, endPoint: .trailing)
            } else {
                Color.black
            }
        }
        .accessibilityHidden(true)
    }
}
