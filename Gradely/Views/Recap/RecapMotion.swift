import SwiftUI

// MARK: - Time

extension EnvironmentValues {
    /// Seconds since the slide appeared. Nil draws the slide settled: the
    /// share image, Reduce Motion, VoiceOver.
    @Entry var recapSlideTime: Double? = nil
    /// Seconds on a clock that keeps running across slides, for the moving
    /// background and the text bands. Zero holds them still.
    @Entry var recapClock: Double = 0
    @Entry var recapLook = RecapLook()
}

/// Every Recap animation is a function of time instead of a SwiftUI
/// animation, so the story and the exported video draw the same frames.
enum RecapMotion {
    /// 0 before `delay`, 1 once `duration` has passed; 1 when nothing animates.
    static func progress(_ time: Double?, delay: Double, duration: Double = 0.6) -> Double {
        guard let time else { return 1 }
        return min(max((time - delay) / duration, 0), 1)
    }

    static func easeOut(_ progress: Double) -> Double {
        1 - pow(1 - progress, 3)
    }

    /// Overshoots a little before settling, for things that pop in.
    static func easeOutBack(_ progress: Double) -> Double {
        let overshoot = 1.70158
        return 1 + (overshoot + 1) * pow(progress - 1, 3) + overshoot * pow(progress - 1, 2)
    }
}

/// Fades a piece of a slide in and lifts it into place.
private struct RecapReveal: ViewModifier {
    let delay: Double
    let distance: CGFloat
    @Environment(\.recapSlideTime) private var time

    func body(content: Content) -> some View {
        let progress = RecapMotion.progress(time, delay: delay)
        content
            .opacity(min(1, progress * 1.6))
            .offset(y: (1 - RecapMotion.easeOut(progress)) * distance)
    }
}

extension View {
    func recapReveal(_ delay: Double, distance: CGFloat = 28) -> some View {
        modifier(RecapReveal(delay: delay, distance: distance))
    }
}

// MARK: - Background

/// Capture once for playback, PNG and video. A FIFTY custom theme remains
/// opt-in. Non-members keep the original slide-specific mesh gradients.
nonisolated struct RecapLook: Equatable, Sendable {
    var wave: ClubWave? = nil
    var mesh: [Color]? = nil
    var dark: Bool { wave != nil }
    var personalized: Bool { dark || mesh != nil }

    @MainActor static var current: Self {
        let club = GradeyClubStore.shared
        guard club.isMember else { return Self() }
        if let theme = club.activeCustomTheme, theme.includeRecap {
            let a = theme.first.adjusted(forDarkMode: true)
            let b = theme.last.adjusted(forDarkMode: true)
            return Self(mesh: RecapGradient(a, a.mix(with: b, by: 0.5), b).mesh)
        }
        return Self(wave: .selected(level: club.level, design: club.cardDesign, icon: club.activeIcon))
    }

    @MainActor var ink: Color { dark ? ClubWave.white : RecapPalette.ink }
    @MainActor var paper: Color { dark ? RecapPalette.ink : .white }
    @MainActor var highlight: Color { wave?.highlight ?? ink }
}

/// Three colours a slide's mesh gradient blends.
struct RecapGradient: Equatable {
    let lead: Color
    let middle: Color
    let trail: Color

    init(_ lead: Color, _ middle: Color, _ trail: Color) {
        self.lead = lead
        self.middle = middle
        self.trail = trail
    }

    fileprivate var mesh: [Color] {
        [lead, lead, middle,
         lead, middle, trail,
         middle, trail, trail]
    }
}

struct RecapBackground: View {
    let gradient: RecapGradient
    var showWave = true
    @Environment(\.recapLook) private var look
    @Environment(\.recapClock) private var clock

    var body: some View {
        if let wave = look.wave {
            ClubPaper(wave: wave)
                .overlay {
                    if showWave {
                        ClubWaveLines(wave: wave, phase: clock * 0.65)
                            .opacity(0.16)
                    }
                }
        } else {
            mesh
        }
    }

    private var mesh: some View {
        let time = Float(clock)
        return MeshGradient(
            width: 3,
            height: 3,
            points: [
                [0, 0], [0.5 + 0.14 * sin(time * 0.5), 0], [1, 0],
                [0, 0.5 + 0.12 * cos(time * 0.4)],
                [0.5 + 0.18 * sin(time * 0.33), 0.5 + 0.16 * cos(time * 0.45)],
                [1, 0.5 + 0.12 * sin(time * 0.38)],
                [0, 1], [0.5 + 0.14 * cos(time * 0.42), 1], [1, 1]
            ],
            colors: look.mesh ?? gradient.mesh
        )
    }
}

// MARK: - Text band

/// A tilted ink band with text running across it, as in year-end recaps.
/// Drawn on a canvas so its position depends on the clock alone.
struct RecapMarquee: View {
    let text: String
    let tint: Color
    var angle: Double = -5
    @Environment(\.recapClock) private var clock

    /// Points per second.
    private static let speed = 46.0

    var body: some View {
        Canvas { context, size in
            let unit = context.resolve(
                Text(verbatim: text.uppercased() + "   ·   ")
                    .font(.gradely(size: 22, weight: .bold, relativeTo: .title2))
                    .foregroundStyle(tint)
            )
            let width = unit.measure(in: CGSize(width: CGFloat.greatestFiniteMagnitude, height: size.height)).width
            guard width > 1 else { return }
            var x = -CGFloat((clock * Self.speed).truncatingRemainder(dividingBy: Double(width)))
            while x < size.width {
                context.draw(unit, at: CGPoint(x: x, y: size.height / 2), anchor: .leading)
                x += width
            }
        }
        .frame(height: 44)
        .background(RecapPalette.ink)
        // Wide enough to run past both edges once tilted.
        .padding(.horizontal, -220)
        .rotationEffect(.degrees(angle))
        .padding(.vertical, Spacing.lg)
        .dynamicTypeSize(.large)
        .accessibilityHidden(true)
    }
}

// MARK: - Grids

/// Lays `count` equal squares into a box as large as they can be.
enum RecapGridFit {
    struct Layout {
        let side: CGFloat
        let gap: CGFloat
        let columns: Int

        /// Where the first row starts so the grid sits in the middle of the box.
        func top(count: Int, in size: CGSize) -> CGFloat {
            let rows = CGFloat((count + columns - 1) / max(columns, 1))
            return max(0, (size.height - (rows * (side + gap) - gap)) / 2)
        }
    }

    static func layout(count: Int, in size: CGSize, columns preferred: Int? = nil, maxSide: CGFloat = 40) -> Layout {
        guard count > 0, size.width > 0, size.height > 0 else { return Layout(side: 0, gap: 0, columns: 1) }
        if let preferred {
            let rows = CGFloat((count + preferred - 1) / preferred)
            let byWidth = size.width / (CGFloat(preferred) * 1.25)
            let byHeight = size.height / (rows * 1.25)
            let side = min(maxSide, byWidth, byHeight)
            if side >= 10 { return Layout(side: side, gap: side * 0.25, columns: preferred) }
        }
        var side = maxSide
        while side > 4 {
            let gap = max(2, side * 0.22)
            let columns = max(1, Int((size.width + gap) / (side + gap)))
            let rows = (count + columns - 1) / columns
            if CGFloat(rows) * (side + gap) - gap <= size.height { return Layout(side: side, gap: gap, columns: columns) }
            side -= 1
        }
        return Layout(side: 4, gap: 2, columns: max(1, Int((size.width + 2) / 6)))
    }
}

/// Every mark of the period as a tile, popping in one after another.
struct RecapMarkWall: View {
    @Environment(\.recapLook) private var look
    let chips: [RecapMarkChip]
    var delay: Double = 0.5
    @Environment(\.recapSlideTime) private var time

    var body: some View {
        Canvas { context, size in
            let layout = RecapGridFit.layout(count: chips.count, in: size, maxSide: 60)
            guard layout.side > 0 else { return }
            let ink = look.ink
            let top = layout.top(count: chips.count, in: size)
            // The whole wall is in place about two seconds in, however many marks.
            let stagger = min(0.05, 1.6 / Double(max(chips.count, 1)))
            for (index, chip) in chips.enumerated() {
                let progress = RecapMotion.progress(time, delay: delay + Double(index) * stagger, duration: 0.35)
                guard progress > 0 else { continue }
                let scale = RecapMotion.easeOutBack(progress)
                let column = index % layout.columns, row = index / layout.columns
                let center = CGPoint(x: CGFloat(column) * (layout.side + layout.gap) + layout.side / 2,
                                     y: top + CGFloat(row) * (layout.side + layout.gap) + layout.side / 2)
                let side = layout.side * scale
                let rect = CGRect(x: center.x - side / 2, y: center.y - side / 2, width: side, height: side)
                let shape = Path(roundedRect: rect, cornerRadius: side * 0.28)
                var text = ink
                switch chip.bucket {
                case 1:
                    context.fill(shape, with: .color(ink))
                    text = look.paper
                case 2:
                    context.fill(shape, with: .color(ink.opacity(0.62)))
                    text = look.paper
                case 3:
                    context.fill(shape, with: .color(ink.opacity(0.26)))
                case 4:
                    context.fill(shape, with: .color(ink.opacity(0.08)))
                    context.stroke(shape, with: .color(ink.opacity(0.6)), lineWidth: max(1, side * 0.06))
                default:
                    context.stroke(shape, with: .color(ink), style: StrokeStyle(lineWidth: max(1, side * 0.07), dash: [side * 0.16, side * 0.1]))
                }
                if layout.side >= 18 {
                    let label = context.resolve(Text(verbatim: chip.text)
                        .font(.gradely(size: layout.side * 0.46 * scale, weight: .bold, relativeTo: .body))
                        .foregroundStyle(text))
                    context.draw(label, at: center)
                }
            }
        }
        // The labels are sized to their tiles, not to the reader's text size.
        .dynamicTypeSize(.large)
        .accessibilityHidden(true)
    }
}

/// One dot per school day, filled where there was absence.
struct RecapDayDots: View {
    @Environment(\.recapLook) private var look
    let days: [Date]
    let absent: Set<Date>
    var delay: Double = 0.6
    @Environment(\.recapSlideTime) private var time

    var body: some View {
        Canvas { context, size in
            let layout = RecapGridFit.layout(count: days.count, in: size, columns: days.count <= 31 ? 5 : nil, maxSide: 30)
            guard layout.side > 0 else { return }
            let ink = look.ink
            let stagger = min(0.04, 1.4 / Double(max(days.count, 1)))
            for (index, day) in days.enumerated() {
                let progress = RecapMotion.progress(time, delay: delay + Double(index) * stagger, duration: 0.3)
                guard progress > 0 else { continue }
                let side = layout.side * RecapMotion.easeOutBack(progress)
                let column = index % layout.columns, row = index / layout.columns
                let center = CGPoint(x: CGFloat(column) * (layout.side + layout.gap) + layout.side / 2,
                                     y: CGFloat(row) * (layout.side + layout.gap) + layout.side / 2)
                let dot = Path(ellipseIn: CGRect(x: center.x - side / 2, y: center.y - side / 2, width: side, height: side))
                context.fill(dot, with: .color(absent.contains(day) ? ink : ink.opacity(0.16)))
            }
        }
        .accessibilityHidden(true)
    }
}

/// Every lesson of the period as a tile: plain when it was held, dark for a
/// substitution, crossed out when it was canceled.
struct RecapLessonGrid: View {
    @Environment(\.recapLook) private var look
    let lessons: [RecapTimetable.Lesson]
    var delay: Double = 0.5
    @Environment(\.recapSlideTime) private var time

    var body: some View {
        Canvas { context, size in
            let layout = RecapGridFit.layout(count: lessons.count, in: size, maxSide: 34)
            guard layout.side > 0 else { return }
            let ink = look.ink
            let top = layout.top(count: lessons.count, in: size)
            let stagger = min(0.03, 1.6 / Double(max(lessons.count, 1)))
            for (index, lesson) in lessons.enumerated() {
                let progress = RecapMotion.progress(time, delay: delay + Double(index) * stagger, duration: 0.3)
                guard progress > 0 else { continue }
                let side = layout.side * RecapMotion.easeOutBack(progress)
                let column = index % layout.columns, row = index / layout.columns
                let center = CGPoint(x: CGFloat(column) * (layout.side + layout.gap) + layout.side / 2,
                                     y: top + CGFloat(row) * (layout.side + layout.gap) + layout.side / 2)
                let rect = CGRect(x: center.x - side / 2, y: center.y - side / 2, width: side, height: side)
                let tile = Path(roundedRect: rect, cornerRadius: side * 0.26)
                switch lesson {
                case .held:
                    context.fill(tile, with: .color(ink.opacity(0.16)))
                case .substitution:
                    context.fill(tile, with: .color(ink.opacity(0.7)))
                case .canceled:
                    let line = max(1, side * 0.09)
                    context.stroke(tile, with: .color(ink), lineWidth: line)
                    var slash = Path()
                    slash.move(to: CGPoint(x: rect.minX + side * 0.25, y: rect.maxY - side * 0.25))
                    slash.addLine(to: CGPoint(x: rect.maxX - side * 0.25, y: rect.minY + side * 0.25))
                    context.stroke(slash, with: .color(ink), style: StrokeStyle(lineWidth: line, lineCap: .round))
                }
            }
        }
        .accessibilityHidden(true)
    }
}

/// The average week by week, drawn left to right. Lower is better, so
/// better weeks sit higher.
struct RecapTrendChart: View {
    @Environment(\.recapLook) private var look
    let points: [RecapTrendPoint]
    var delay: Double = 0.9
    @Environment(\.recapSlideTime) private var time

    var body: some View {
        Canvas { context, size in
            guard points.count >= 2 else { return }
            let ink = look.ink
            let values = points.map(\.average)
            let low = values.min() ?? 1, high = values.max() ?? 5
            let middle = (low + high) / 2, span = max(high - low, 0.4) * 1.15
            let inset: CGFloat = 10
            let location = { (index: Int) -> CGPoint in
                let x = inset + (size.width - inset * 2) * CGFloat(index) / CGFloat(points.count - 1)
                let y = inset + (size.height - inset * 2) * CGFloat(0.5 + (values[index] - middle) / span)
                return CGPoint(x: x, y: y)
            }
            for line in 0...2 {
                let y = inset + (size.height - inset * 2) * CGFloat(line) / 2
                context.stroke(Path { $0.move(to: CGPoint(x: 0, y: y)); $0.addLine(to: CGPoint(x: size.width, y: y)) },
                               with: .color(ink.opacity(0.12)), style: StrokeStyle(lineWidth: 1, dash: [3, 4]))
            }
            let progress = RecapMotion.easeOut(RecapMotion.progress(time, delay: delay, duration: 1.4))
            var line = Path()
            line.move(to: location(0))
            for index in 1..<points.count { line.addLine(to: location(index)) }
            context.stroke(line.trimmedPath(from: 0, to: progress), with: .color(ink),
                           style: StrokeStyle(lineWidth: 4, lineCap: .round, lineJoin: .round))
            let reached = Int((Double(points.count - 1) * progress).rounded(.down))
            for index in 0...reached {
                let point = location(index), isLast = index == points.count - 1
                let radius: CGFloat = isLast ? 8 : 3.5
                context.fill(Path(ellipseIn: CGRect(x: point.x - radius, y: point.y - radius, width: radius * 2, height: radius * 2)),
                             with: .color(ink))
            }
        }
        .accessibilityHidden(true)
    }
}
