import QuartzCore
import SwiftUI
#if os(macOS)
import AppKit
#elseif canImport(UIKit)
import UIKit
#endif

/// Light snow falling behind the top of Today while `ChristmasSeason` is on.
/// Rendered via Core Animation's GPU-composited `CAEmitterLayer` so it runs
/// without ticking SwiftUI's `ViewGraph` or waking the main thread each frame.
/// Purely decorative: no hit testing, hidden from VoiceOver, gone with
/// Reduce Motion, and paused while the scene or tab isn't active.
struct SnowfallView: View {
    var heightFraction: CGFloat = 1
    var isActive: Bool = true

    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @Environment(\.scenePhase) private var scenePhase
    @Environment(\.colorScheme) private var colorScheme

    var body: some View {
        if !reduceMotion {
            SnowfallEmitterRepresentable(
                heightFraction: heightFraction,
                isPaused: !isActive || scenePhase != .active,
                isDarkMode: colorScheme == .dark
            )
            .allowsHitTesting(false)
            .accessibilityHidden(true)
        }
    }
}

private enum SnowfallAssets {
    /// Cached anti-aliased white circle sprite (16×16 px @ 2x = 8pt base).
    static let flakeImage: CGImage? = {
        let pixels = 16
        let colorSpace = CGColorSpaceCreateDeviceRGB()
        guard let context = CGContext(
            data: nil,
            width: pixels,
            height: pixels,
            bitsPerComponent: 8,
            bytesPerRow: pixels * 4,
            space: colorSpace,
            bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue
        ) else {
            return nil
        }
        context.setAllowsAntialiasing(true)
        context.setShouldAntialias(true)
        context.setFillColor(red: 1, green: 1, blue: 1, alpha: 1)
        context.fillEllipse(in: CGRect(x: 1, y: 1, width: pixels - 2, height: pixels - 2))
        return context.makeImage()
    }()

    /// White disappears on the light background, so light mode gets a cool
    /// grey-blue matching the original palette.
    static func flakeColor(isDarkMode: Bool) -> CGColor {
        if isDarkMode {
            return CGColor(srgbRed: 1, green: 1, blue: 1, alpha: 0.68)
        }
        return CGColor(srgbRed: 0.62, green: 0.69, blue: 0.80, alpha: 0.68)
    }

    static func makeFlakeCell(
        snowHeight: CGFloat,
        isDarkMode: Bool,
        isBottomUpCoordinates: Bool
    ) -> CAEmitterCell {
        let cell = CAEmitterCell()
        cell.name = "flake"
        cell.contents = flakeImage
        cell.contentsScale = 2
        // Base sprite is 8pt; scale 0.4375 ± 0.1875 yields 2pt…5pt flakes.
        cell.scale = 3.5 / 8.0
        cell.scaleRange = 1.5 / 8.0
        cell.color = flakeColor(isDarkMode: isDarkMode)
        cell.alphaRange = 0.45
        // Calm snowfall: 18…40 pt/s with subtle sideways drift.
        cell.velocity = 29
        cell.velocityRange = 11
        cell.emissionLongitude = isBottomUpCoordinates ? -.pi / 2 : .pi / 2
        cell.emissionRange = .pi / 12
        // Keep flakes alive past the full band height at minimum speed, and
        // tune birthRate to keep ~42 flakes visible on screen at steady state.
        let travel = max(snowHeight + 16, 40)
        cell.lifetime = Float(travel / 16.0)
        cell.birthRate = Float(42.0 / max(snowHeight / 29.0, 1.0))
        return cell
    }
}

#if os(macOS)
private struct SnowfallEmitterRepresentable: NSViewRepresentable {
    let heightFraction: CGFloat
    let isPaused: Bool
    let isDarkMode: Bool

    func makeNSView(context: Context) -> SnowfallNSView {
        let view = SnowfallNSView()
        view.configure(heightFraction: heightFraction, isPaused: isPaused, isDarkMode: isDarkMode)
        return view
    }

    func updateNSView(_ nsView: SnowfallNSView, context: Context) {
        nsView.configure(heightFraction: heightFraction, isPaused: isPaused, isDarkMode: isDarkMode)
    }

    func sizeThatFits(_ proposal: ProposedViewSize, nsView: SnowfallNSView, context: Context) -> CGSize? {
        proposal.replacingUnspecifiedDimensions()
    }
}

private final class SnowfallNSView: NSView {
    private let emitterLayer = CAEmitterLayer()
    private let maskLayer = CAGradientLayer()

    private var heightFraction: CGFloat = 1
    private var requestedPaused = false
    private var isDarkMode = false
    private var isLayerPaused = false
    private var hasConfiguredParticles = false
    private var lastBoundsSize: CGSize = .zero
    private var lastConfiguredHeight: CGFloat = 0
    private var occlusionObserver: NSObjectProtocol?

    override init(frame frameRect: NSRect) {
        super.init(frame: frameRect)
        let rootLayer = CALayer()
        rootLayer.isGeometryFlipped = false
        self.layer = rootLayer
        wantsLayer = true
        layerContentsRedrawPolicy = .never

        emitterLayer.isGeometryFlipped = false
        emitterLayer.emitterShape = .line
        emitterLayer.renderMode = .unordered
        emitterLayer.masksToBounds = true
        emitterLayer.speed = 0
        isLayerPaused = true

        // Bottom-up AppKit layer coordinates: y = 1 is the top, y = 0 is the bottom.
        maskLayer.isGeometryFlipped = false
        maskLayer.colors = [
            CGColor(gray: 0, alpha: 1),
            CGColor(gray: 0, alpha: 1),
            CGColor(gray: 0, alpha: 0),
        ]
        maskLayer.locations = [0, 0.55, 1]
        maskLayer.startPoint = CGPoint(x: 0.5, y: 1)
        maskLayer.endPoint = CGPoint(x: 0.5, y: 0)
        emitterLayer.mask = maskLayer

        rootLayer.addSublayer(emitterLayer)
    }

    @available(*, unavailable)
    required init?(coder: NSCoder) {
        fatalError("init(coder:) has not been implemented")
    }

    deinit {
        if let occlusionObserver {
            NotificationCenter.default.removeObserver(occlusionObserver)
        }
    }

    override func hitTest(_ point: NSPoint) -> NSView? { nil }
    override func isAccessibilityElement() -> Bool { false }

    override func viewDidMoveToWindow() {
        super.viewDidMoveToWindow()
        if let occlusionObserver {
            NotificationCenter.default.removeObserver(occlusionObserver)
            self.occlusionObserver = nil
        }
        if let window {
            occlusionObserver = NotificationCenter.default.addObserver(
                forName: NSWindow.didChangeOcclusionStateNotification,
                object: window,
                queue: .main
            ) { [weak self] _ in
                self?.updatePauseState()
            }
        }
        updateBackingScale()
        updatePauseState()
    }

    override func viewDidChangeBackingProperties() {
        super.viewDidChangeBackingProperties()
        updateBackingScale()
    }

    private func updateBackingScale() {
        let scale = window?.backingScaleFactor ?? NSScreen.main?.backingScaleFactor ?? 2
        CATransaction.begin()
        CATransaction.setDisableActions(true)
        layer?.contentsScale = scale
        emitterLayer.contentsScale = scale
        maskLayer.contentsScale = scale
        CATransaction.commit()
    }

    override func viewDidHide() {
        super.viewDidHide()
        updatePauseState()
    }

    override func viewDidUnhide() {
        super.viewDidUnhide()
        updatePauseState()
    }

    func configure(heightFraction: CGFloat, isPaused: Bool, isDarkMode: Bool) {
        let fractionChanged = self.heightFraction != heightFraction
        let appearanceChanged = self.isDarkMode != isDarkMode
        self.heightFraction = heightFraction
        self.requestedPaused = isPaused
        self.isDarkMode = isDarkMode

        if appearanceChanged, hasConfiguredParticles {
            CATransaction.begin()
            CATransaction.setDisableActions(true)
            let cell = SnowfallAssets.makeFlakeCell(
                snowHeight: lastConfiguredHeight,
                isDarkMode: isDarkMode,
                isBottomUpCoordinates: true
            )
            emitterLayer.emitterCells = [cell]
            CATransaction.commit()
        }

        if fractionChanged {
            lastBoundsSize = .zero
            needsLayout = true
        }
        updatePauseState()
    }

    override func layout() {
        super.layout()
        let size = bounds.size
        guard size.width > 0, size.height > 0 else { return }
        guard size != lastBoundsSize else { return }
        lastBoundsSize = size

        let snowHeight = max(size.height * heightFraction, 1)
        let snowRect = CGRect(x: 0, y: size.height - snowHeight, width: size.width, height: snowHeight)

        CATransaction.begin()
        CATransaction.setDisableActions(true)
        emitterLayer.frame = snowRect
        emitterLayer.emitterPosition = CGPoint(x: snowRect.width * 0.5, y: snowRect.height + 6)
        emitterLayer.emitterSize = CGSize(width: snowRect.width + 24, height: 1)
        maskLayer.frame = CGRect(origin: .zero, size: snowRect.size)

        if !hasConfiguredParticles {
            let cell = SnowfallAssets.makeFlakeCell(
                snowHeight: snowHeight,
                isDarkMode: isDarkMode,
                isBottomUpCoordinates: true
            )
            emitterLayer.emitterCells = [cell]
            lastConfiguredHeight = snowHeight
            hasConfiguredParticles = true
            let prewarm = Double(cell.lifetime)
            let now = CACurrentMediaTime()
            if effectivePaused {
                emitterLayer.speed = 0
                emitterLayer.beginTime = 0
                emitterLayer.timeOffset = prewarm
                isLayerPaused = true
            } else {
                emitterLayer.speed = 1
                emitterLayer.timeOffset = 0
                emitterLayer.beginTime = now - prewarm
                isLayerPaused = false
            }
        } else if abs(snowHeight - lastConfiguredHeight) > 40 {
            let cell = SnowfallAssets.makeFlakeCell(
                snowHeight: snowHeight,
                isDarkMode: isDarkMode,
                isBottomUpCoordinates: true
            )
            emitterLayer.emitterCells = [cell]
            lastConfiguredHeight = snowHeight
        }
        CATransaction.commit()
    }

    private var effectivePaused: Bool {
        guard !requestedPaused, !isHiddenOrHasHiddenAncestor, let window else { return true }
        return !window.occlusionState.contains(.visible)
    }

    private func updatePauseState() {
        guard hasConfiguredParticles else { return }
        let shouldPause = effectivePaused
        guard shouldPause != isLayerPaused else { return }
        isLayerPaused = shouldPause

        CATransaction.begin()
        CATransaction.setDisableActions(true)
        let now = CACurrentMediaTime()
        if shouldPause {
            let pausedLocalTime = max(now - emitterLayer.beginTime, 0)
            emitterLayer.speed = 0
            emitterLayer.beginTime = 0
            emitterLayer.timeOffset = pausedLocalTime
        } else {
            let pausedLocalTime = emitterLayer.timeOffset
            emitterLayer.speed = 1
            emitterLayer.timeOffset = 0
            emitterLayer.beginTime = now - pausedLocalTime
        }
        CATransaction.commit()
    }
}

#elseif canImport(UIKit)
private struct SnowfallEmitterRepresentable: UIViewRepresentable {
    let heightFraction: CGFloat
    let isPaused: Bool
    let isDarkMode: Bool

    func makeUIView(context: Context) -> SnowfallUIView {
        let view = SnowfallUIView()
        view.configure(heightFraction: heightFraction, isPaused: isPaused, isDarkMode: isDarkMode)
        return view
    }

    func updateUIView(_ uiView: SnowfallUIView, context: Context) {
        uiView.configure(heightFraction: heightFraction, isPaused: isPaused, isDarkMode: isDarkMode)
    }

    func sizeThatFits(_ proposal: ProposedViewSize, uiView: SnowfallUIView, context: Context) -> CGSize? {
        proposal.replacingUnspecifiedDimensions()
    }
}

private final class SnowfallUIView: UIView {
    private let emitterLayer = CAEmitterLayer()
    private let maskLayer = CAGradientLayer()

    private var heightFraction: CGFloat = 1
    private var requestedPaused = false
    private var isDarkMode = false
    private var isLayerPaused = false
    private var hasConfiguredParticles = false
    private var lastBoundsSize: CGSize = .zero
    private var lastConfiguredHeight: CGFloat = 0

    override init(frame: CGRect) {
        super.init(frame: frame)
        isUserInteractionEnabled = false
        isAccessibilityElement = false
        backgroundColor = .clear

        emitterLayer.emitterShape = .line
        emitterLayer.renderMode = .unordered
        emitterLayer.masksToBounds = true
        emitterLayer.speed = 0
        isLayerPaused = true

        maskLayer.colors = [
            CGColor(gray: 0, alpha: 1),
            CGColor(gray: 0, alpha: 1),
            CGColor(gray: 0, alpha: 0),
        ]
        maskLayer.locations = [0, 0.55, 1]
        maskLayer.startPoint = CGPoint(x: 0.5, y: 0)
        maskLayer.endPoint = CGPoint(x: 0.5, y: 1)
        emitterLayer.mask = maskLayer

        layer.addSublayer(emitterLayer)
    }

    @available(*, unavailable)
    required init?(coder: NSCoder) {
        fatalError("init(coder:) has not been implemented")
    }

    override func didMoveToWindow() {
        super.didMoveToWindow()
        let scale = window?.screen.scale ?? traitCollection.displayScale
        if scale > 0 {
            CATransaction.begin()
            CATransaction.setDisableActions(true)
            emitterLayer.contentsScale = scale
            maskLayer.contentsScale = scale
            CATransaction.commit()
        }
        updatePauseState()
    }

    func configure(heightFraction: CGFloat, isPaused: Bool, isDarkMode: Bool) {
        let fractionChanged = self.heightFraction != heightFraction
        let appearanceChanged = self.isDarkMode != isDarkMode
        self.heightFraction = heightFraction
        self.requestedPaused = isPaused
        self.isDarkMode = isDarkMode

        if appearanceChanged, hasConfiguredParticles {
            CATransaction.begin()
            CATransaction.setDisableActions(true)
            let cell = SnowfallAssets.makeFlakeCell(
                snowHeight: lastConfiguredHeight,
                isDarkMode: isDarkMode,
                isBottomUpCoordinates: false
            )
            emitterLayer.emitterCells = [cell]
            CATransaction.commit()
        }

        if fractionChanged {
            lastBoundsSize = .zero
            setNeedsLayout()
        }
        updatePauseState()
    }

    override func layoutSubviews() {
        super.layoutSubviews()
        let size = bounds.size
        guard size.width > 0, size.height > 0 else { return }
        guard size != lastBoundsSize else { return }
        lastBoundsSize = size

        let snowHeight = max(size.height * heightFraction, 1)
        let snowRect = CGRect(x: 0, y: 0, width: size.width, height: snowHeight)

        CATransaction.begin()
        CATransaction.setDisableActions(true)
        emitterLayer.frame = snowRect
        emitterLayer.emitterPosition = CGPoint(x: snowRect.width * 0.5, y: -6)
        emitterLayer.emitterSize = CGSize(width: snowRect.width + 24, height: 1)
        maskLayer.frame = CGRect(origin: .zero, size: snowRect.size)

        if !hasConfiguredParticles {
            let cell = SnowfallAssets.makeFlakeCell(
                snowHeight: snowHeight,
                isDarkMode: isDarkMode,
                isBottomUpCoordinates: false
            )
            emitterLayer.emitterCells = [cell]
            lastConfiguredHeight = snowHeight
            hasConfiguredParticles = true
            let prewarm = Double(cell.lifetime)
            let now = CACurrentMediaTime()
            if effectivePaused {
                emitterLayer.speed = 0
                emitterLayer.beginTime = 0
                emitterLayer.timeOffset = prewarm
                isLayerPaused = true
            } else {
                emitterLayer.speed = 1
                emitterLayer.timeOffset = 0
                emitterLayer.beginTime = now - prewarm
                isLayerPaused = false
            }
        } else if abs(snowHeight - lastConfiguredHeight) > 40 {
            let cell = SnowfallAssets.makeFlakeCell(
                snowHeight: snowHeight,
                isDarkMode: isDarkMode,
                isBottomUpCoordinates: false
            )
            emitterLayer.emitterCells = [cell]
            lastConfiguredHeight = snowHeight
        }
        CATransaction.commit()
    }

    private var effectivePaused: Bool {
        requestedPaused || window == nil
    }

    private func updatePauseState() {
        guard hasConfiguredParticles else { return }
        let shouldPause = effectivePaused
        guard shouldPause != isLayerPaused else { return }
        isLayerPaused = shouldPause

        CATransaction.begin()
        CATransaction.setDisableActions(true)
        let now = CACurrentMediaTime()
        if shouldPause {
            let pausedLocalTime = max(now - emitterLayer.beginTime, 0)
            emitterLayer.speed = 0
            emitterLayer.beginTime = 0
            emitterLayer.timeOffset = pausedLocalTime
        } else {
            let pausedLocalTime = emitterLayer.timeOffset
            emitterLayer.speed = 1
            emitterLayer.timeOffset = 0
            emitterLayer.beginTime = now - pausedLocalTime
        }
        CATransaction.commit()
    }
}
#endif
