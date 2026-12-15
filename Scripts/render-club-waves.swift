import UniformTypeIdentifiers
import SwiftUI
import ImageIO

/// Runs from make-club-icons.py. Draw with the same SwiftUI code used on the card.
@main
struct RenderClubWaves {
    private struct Icon {
        let wave: ClubWave
        let inverse: Bool
        let colors: [Color]?

        init(_ wave: ClubWave, inverse: Bool = false, colors: [Color]? = nil) {
            self.wave = wave
            self.inverse = inverse
            self.colors = colors
        }
    }

    /// The founding and collectible icons retain their own ink on the Club paper.
    private static let collectibles: [String: Icon] = [
        "Midnight": Icon(.tide, colors: [.white, .cyan, .indigo]),
        "Violet": Icon(.sorbet, colors: [.white, .purple]),
        "Pink": Icon(.matcha, colors: [.white, .pink]),
        "Gold": Icon(.onyx, colors: [.white, .yellow, .orange]),
        "Founding": Icon(.aurora, colors: [.white, ClubWave.mint, .white]),
        "Frost": Icon(.matcha, colors: [.cyan, .white]),
        "Hearts": Icon(.dusk, colors: [.pink, .white, .red]),
        "Spring": Icon(.aurora, colors: [.yellow, ClubWave.green]),
        "Glitch": Icon(.onyx, colors: [.cyan, .purple, .pink]),
        "Graduation": Icon(.dusk, colors: [.orange, .white]),
        "Summer": Icon(.sorbet, colors: [.yellow, .orange, .pink])
    ]

    @MainActor static func main() throws {
        for target in CommandLine.arguments.dropFirst() {
            let url = URL(fileURLWithPath: target)
            let name = url.deletingPathExtension().lastPathComponent
            let icon: Icon
            if let wave = ClubWave(rawValue: name.lowercased()) {
                icon = Icon(wave, inverse: wave == .matcha || wave == .dusk)
            } else if let collectible = collectibles[name] {
                icon = collectible
            } else {
                fatalError("Unknown Club icon \(name)")
            }
            let art = ZStack {
                if icon.inverse {
                    LinearGradient(colors: [ClubWave.mint, ClubWave.green],
                                   startPoint: .topLeading, endPoint: .bottomTrailing)
                } else {
                    ClubPaper(wave: icon.wave)
                }
                ClubWaveLines(wave: icon.wave, placement: .icon,
                              iconColors: icon.inverse ? [ClubWave.ink, ClubWave.ink] : icon.colors)
            }.frame(width: 1024, height: 1024)
            let renderer = ImageRenderer(content: art)
            renderer.isOpaque = true
            guard let cg = renderer.cgImage,
                  let dst = CGImageDestinationCreateWithURL(url as CFURL, UTType.png.identifier as CFString, 1, nil)
            else { throw CocoaError(.fileWriteUnknown) }
            CGImageDestinationAddImage(dst, cg, nil)
            guard CGImageDestinationFinalize(dst) else { throw CocoaError(.fileWriteUnknown) }
        }
    }
}
