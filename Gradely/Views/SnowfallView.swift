import SwiftUI
#if os(macOS)
import AppKit
#endif

/// Light snow falling behind the top of Today while `ChristmasSeason` is on.
/// Purely decorative: no hit testing, hidden from VoiceOver, gone with
/// Reduce Motion, and still while the scene isn't active.
struct SnowfallView: View {
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @Environment(\.scenePhase) private var scenePhase
    @Environment(\.colorScheme) private var colorScheme

    fileprivate static let flakes: [Flake] = (0..<42).map(Flake.init(seed:))
    /// Flakes fade out over the lower part of the area they fall through.
    fileprivate static let fadeStart = 0.55

    var body: some View {
        if !reduceMotion {
            snow
                .allowsHitTesting(false)
                .accessibilityHidden(true)
        }
    }

    @ViewBuilder
    private var snow: some View {
        #if os(macOS)
        // Core Animation moves the flakes, so a frame costs Gradey nothing.
        // Drawn by a TimelineView, every frame was a SwiftUI update plus a
        // layout of the whole window, which kept the Mac app near 16 % CPU
        // and made the sidebar stutter.
        SnowfallLayerView(color: NSColor(flakeColor))
        #else
        TimelineView(.animation(minimumInterval: 1 / 30, paused: scenePhase != .active)) { context in
            Canvas { canvas, size in
                let time = context.date.timeIntervalSinceReferenceDate
                for flake in Self.flakes {
                    let rect = flake.frame(at: time, in: size)
                    canvas.fill(
                        Path(ellipseIn: rect),
                        with: .color(flakeColor.opacity(flake.opacity))
                    )
                }
            }
        }
        .mask {
            LinearGradient(
                stops: [
                    .init(color: .black, location: 0),
                    .init(color: .black, location: Self.fadeStart),
                    .init(color: .clear, location: 1),
                ],
                startPoint: .top,
                endPoint: .bottom
            )
        }
        #endif
    }

    /// White disappears on the light background, so light mode gets a cool
    /// grey-blue.
    private var flakeColor: Color {
        colorScheme == .dark
            ? .white
            : Color(.sRGB, red: 0.62, green: 0.69, blue: 0.80)
    }
}

private struct Flake {
    let x: Double
    let phase: Double
    let diameter: Double
    let speed: Double
    let sway: Double
    let swaySpeed: Double
    let opacity: Double

    /// The same flakes every launch: values come from the index.
    init(seed: Int) {
        var generator = SeededGenerator(seed: UInt64(seed + 1))
        x = .random(in: 0...1, using: &generator)
        phase = .random(in: 0...1, using: &generator)
        diameter = .random(in: 2...5, using: &generator)
        speed = .random(in: 18...40, using: &generator)
        sway = .random(in: 4...14, using: &generator)
        swaySpeed = .random(in: 0.4...1.1, using: &generator)
        opacity = .random(in: 0.45...0.9, using: &generator)
    }

    func frame(at time: TimeInterval, in size: CGSize) -> CGRect {
        let travel = size.height + diameter * 2
        let y = (phase * travel + time * speed).truncatingRemainder(dividingBy: travel) - diameter
        let x = x * size.width + sin(time * swaySpeed + phase * .pi * 2) * sway
        return CGRect(x: x - diameter / 2, y: y, width: diameter, height: diameter)
    }
}

/// SplitMix64, so the flakes don't depend on the system random source.
private struct SeededGenerator: RandomNumberGenerator {
    private var state: UInt64

    init(seed: UInt64) {
        state = seed &* 0x9E37_79B9_7F4A_7C15
    }

    mutating func next() -> UInt64 {
        state &+= 0x9E37_79B9_7F4A_7C15
        var value = state
        value = (value ^ (value >> 30)) &* 0xBF58_476D_1CE4_E5B9
        value = (value ^ (value >> 27)) &* 0x94D0_49BB_1331_11EB
        return value ^ (value >> 31)
    }
}

#if os(macOS)
/// The Mac's snowfall: the same flakes, each a Core Animation layer whose
/// fall, sway and fade repeat in the render server.
private struct SnowfallLayerView: NSViewRepresentable {
    let color: NSColor

    func makeNSView(context: Context) -> SnowfallLayerHost {
        SnowfallLayerHost()
    }

    func updateNSView(_ view: SnowfallLayerHost, context: Context) {
        view.color = color
    }
}

private final class SnowfallLayerHost: NSView {
    var color: NSColor = .white {
        didSet {
            guard color != oldValue else { return }
            CATransaction.begin()
            CATransaction.setDisableActions(true)
            layer?.sublayers?.forEach { $0.backgroundColor = color.cgColor }
            CATransaction.commit()
        }
    }

    private var builtSize: CGSize = .zero

    override init(frame: NSRect) {
        super.init(frame: frame)
        wantsLayer = true
        layer?.masksToBounds = true
    }

    @available(*, unavailable)
    required init?(coder: NSCoder) {
        fatalError("init(coder:) has not been implemented")
    }

    override var isFlipped: Bool { true }

    override func hitTest(_ point: NSPoint) -> NSView? { nil }

    override func layout() {
        super.layout()
        if bounds.size != builtSize { rebuild() }
    }

    /// The fall depends on the height, so a new size starts the flakes again.
    private func rebuild() {
        guard let layer, bounds.width > 0, bounds.height > 0 else { return }
        builtSize = bounds.size
        CATransaction.begin()
        CATransaction.setDisableActions(true)
        layer.sublayers?.forEach { $0.removeFromSuperlayer() }
        // Sublayer y grows downwards in a flipped layer, upwards otherwise.
        let down: CGFloat = layer.contentsAreFlipped() ? 1 : -1
        let top: CGFloat = down > 0 ? 0 : bounds.height
        let start = CACurrentMediaTime()
        for flake in SnowfallView.flakes {
            layer.addSublayer(flakeLayer(flake, top: top, down: down, start: start))
        }
        CATransaction.commit()
    }

    private func flakeLayer(_ flake: Flake, top: CGFloat, down: CGFloat, start: CFTimeInterval) -> CALayer {
        let size = bounds.size
        let diameter = flake.diameter
        let travel = size.height + diameter * 2
        let fallDuration = travel / flake.speed

        let dot = CALayer()
        dot.bounds = CGRect(x: 0, y: 0, width: diameter, height: diameter)
        dot.cornerRadius = diameter / 2
        dot.backgroundColor = color.cgColor
        dot.position = CGPoint(x: flake.x * size.width, y: top - down * diameter / 2)
        dot.opacity = 0

        let fall = CABasicAnimation(keyPath: "position.y")
        fall.fromValue = top - down * diameter / 2
        fall.toValue = top + down * (travel - diameter / 2)

        let fade = CAKeyframeAnimation(keyPath: "opacity")
        fade.values = [flake.opacity, flake.opacity, 0]
        fade.keyTimes = [0, NSNumber(value: SnowfallView.fadeStart), 1]

        let group = CAAnimationGroup()
        group.animations = [fall, fade]
        group.duration = fallDuration
        group.repeatCount = .infinity
        group.beginTime = start
        // Spread the flakes over the fall, as the Canvas version does.
        group.timeOffset = flake.phase * fallDuration
        dot.add(group, forKey: "fall")

        let swayPeriod = 2 * Double.pi / flake.swaySpeed
        let sway = CAKeyframeAnimation(keyPath: "position.x")
        sway.values = [0, flake.sway, 0, -flake.sway, 0]
        sway.keyTimes = [0, 0.25, 0.5, 0.75, 1]
        sway.calculationMode = .cubic
        sway.isAdditive = true
        sway.duration = swayPeriod
        sway.repeatCount = .infinity
        sway.beginTime = start
        sway.timeOffset = flake.phase * swayPeriod
        dot.add(sway, forKey: "sway")
        return dot
    }
}
#endif
