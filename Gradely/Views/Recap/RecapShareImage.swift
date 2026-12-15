import ImageIO
import SwiftUI
import UniformTypeIdentifiers

/// A 1080 × 1920 PNG of one slide for Instagram stories and the like. It
/// carries the Recap logo and the period, never a name or school.
enum RecapShareImage {
    static let size = CGSize(width: 360, height: 640)

    static func render(_ recap: Recap, slide: RecapSlide, number: Int, look: RecapLook) -> URL? {
        let renderer = ImageRenderer(content: RecapCanvas(recap: recap, slide: slide, look: look))
        renderer.scale = 3
        renderer.proposedSize = ProposedViewSize(size)
        guard let image = renderer.cgImage else { return nil }

        let url = RecapExportFolder.url(for: recap.period).appending(path: "Gradey Recap \(number).png")
        guard let destination = CGImageDestinationCreateWithURL(url as CFURL, UTType.png.identifier as CFString, 1, nil) else {
            return nil
        }
        CGImageDestinationAddImage(destination, image, nil)
        return CGImageDestinationFinalize(destination) ? url : nil
    }
}

/// Where a recap's share images and video are written.
enum RecapExportFolder {
    static func url(for period: RecapPeriod) -> URL {
        let folder = FileManager.default.temporaryDirectory
            .appending(path: "Gradey Recap", directoryHint: .isDirectory)
            .appending(path: period.id, directoryHint: .isDirectory)
        try? FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
        return folder
    }
}

/// A slide as a 9 : 16 picture: the share image, and every frame of the video,
/// which also shows the story segments along the top.
struct RecapCanvas: View {
    struct Segments {
        let index: Int
        let count: Int
        let fill: Double
    }

    let recap: Recap
    let slide: RecapSlide
    let look: RecapLook
    var segments: Segments?

    var body: some View {
        Group {
            if let wave = look.wave, slide == .average, segments == nil, let average = recap.average {
                // The average poster shows one figure. Playback and video keep the weekly trend.
                averagePoster(wave: wave, average: average)
            } else {
                standardCanvas
                    .background(RecapBackground(gradient: RecapPalette.gradient(for: slide, in: recap),
                                                showWave: slide != .intro))
            }
        }
        .frame(width: RecapShareImage.size.width, height: RecapShareImage.size.height)
        .clipped()
        .environment(\.recapLook, look)
        .environment(\.locale, AppLanguageOverride.locale)
        .environment(\.colorScheme, .light)
        .dynamicTypeSize(.large)
    }

    private var standardCanvas: some View {
        VStack(alignment: .leading, spacing: Spacing.lg) {
            if let segments {
                RecapSegments(count: segments.count, index: segments.index, fill: segments.fill)
                    .padding(.bottom, Spacing.sm)
            }
            RecapSlideView(recap: recap, slide: slide)
            // The first and the last slide open with the logo and the period.
            if slide != .intro && slide != .summary {
                HStack(alignment: .lastTextBaseline, spacing: Spacing.sm) {
                    RecapLogo(size: 20, showsGradey: true)
                    Spacer()
                    Text(verbatim: RecapText.title(recap.period))
                        .font(.gradely(.subheadline).weight(.semibold))
                        .opacity(0.75)
                }
                .foregroundStyle(look.ink)
            }
        }
        .padding(.horizontal, Spacing.xl)
        .padding(.top, segments == nil ? 48 : 24)
        .padding(.bottom, Spacing.xl)
    }

    private func averagePoster(wave: ClubWave, average: Double) -> some View {
        VStack(alignment: wave == .fifty ? .center : .leading, spacing: 0) {
            Text(verbatim: "Gradey Club").font(.gradely(size: 22, weight: .bold))
            Text(verbatim: "Recap").font(.gradely(size: 46, weight: .bold))
            Spacer(minLength: 10)
            Text(verbatim: GradeMath.formattedAverage(average))
                .font(.gradely(size: 128, weight: .bold))
                .tracking(-4)
                .lineLimit(1)
                .minimumScaleFactor(0.6)
                .foregroundStyle(look.highlight)
            Text("recap.average.kicker").font(.gradely(size: 31, weight: .bold))
            ClubWaveLines(wave: wave)
                .padding(.horizontal, -28)
                .frame(maxWidth: .infinity, maxHeight: 232)
            Text(verbatim: RecapText.title(recap.period))
                .font(.gradely(size: 22, weight: .medium))
                .lineLimit(2)
                .minimumScaleFactor(0.7)
        }
        .foregroundStyle(look.ink)
        .padding(.horizontal, 28)
        .padding(.vertical, 44)
        .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .leading)
        .background(ClubPaper(wave: wave))
    }
}

/// One segment per slide, like stories: done ones full, the current one filling.
struct RecapSegments: View {
    @Environment(\.recapLook) private var look
    let count: Int
    let index: Int
    let fill: Double

    var body: some View {
        HStack(spacing: 4) {
            ForEach(0..<max(count, 1), id: \.self) { segment in
                GeometryReader { proxy in
                    Capsule()
                        .fill(look.ink.opacity(0.2))
                        .overlay(alignment: .leading) {
                            Capsule()
                                .fill(look.ink.opacity(0.85))
                                .frame(width: proxy.size.width * amount(for: segment))
                        }
                }
                .frame(height: 4)
            }
        }
        .accessibilityElement()
        .accessibilityLabel(Text(verbatim: String(format: AppL10n.string("recap.progress"), index + 1, count)))
    }

    private func amount(for segment: Int) -> CGFloat {
        if segment < index { return 1 }
        if segment > index { return 0 }
        return CGFloat(min(max(fill, 0), 1))
    }
}
