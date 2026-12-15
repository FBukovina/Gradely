import Observation
import SwiftUI

/// How far into the current slide the story is. Time stops while the slide
/// is held, paused or a video is being made, and the slide's animations
/// stop with it.
@MainActor @Observable
final class RecapPlayback {
    private(set) var isHeld = false
    private(set) var isPausedByUser = false
    private(set) var isExporting = false
    @ObservationIgnored private var accumulated: TimeInterval = 0
    @ObservationIgnored private var runningSince: Date? = Date()

    var isPaused: Bool { isHeld || isPausedByUser || isExporting }

    func elapsed(at date: Date = Date()) -> TimeInterval {
        accumulated + (runningSince.map { max(0, date.timeIntervalSince($0)) } ?? 0)
    }

    /// A new slide starts from zero. Moving to it ends a pause, as in stories;
    /// otherwise the new slide would sit there empty, waiting to come in.
    func restart() {
        isPausedByUser = false
        accumulated = 0
        runningSince = isPaused ? nil : Date()
    }

    func hold(_ held: Bool) {
        isHeld = held
        sync()
    }

    func togglePause() {
        isPausedByUser.toggle()
        sync()
    }

    func setExporting(_ exporting: Bool) {
        isExporting = exporting
        sync()
    }

    private func sync() {
        if isPaused, let since = runningSince {
            accumulated += Date().timeIntervalSince(since)
            runningSince = nil
        } else if !isPaused, runningSince == nil {
            runningSince = Date()
        }
    }
}

/// Gradey Recap as full-screen stories: tap right for the next slide, left
/// for the previous one, hold to pause, swipe down to close. Music plays
/// under it, and the whole recap can be saved as a video.
struct RecapStoryView: View {
    static let slideDuration: Double = 6.5

    let store: RecapStore
    let period: RecapPeriod
    @Environment(\.dismiss) private var dismiss
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @Environment(\.accessibilityVoiceOverEnabled) private var voiceOverEnabled
    @AppStorage("gradey.recap.musicMuted") private var musicMuted = false
    // Freeze the palette across playback, PNGs and every frame of the movie.
    @State private var look = RecapLook.current
    @State private var recap: Recap?
    /// False while only the quick summary is shown; the video waits for the rest.
    @State private var isComplete = false
    @State private var index = 0
    @State private var playback = RecapPlayback()
    @State private var music = RecapMusic()
    @State private var clockStart = Date()
    @State private var shareURL: URL?
    /// The slide `shareURL` shows; the button is dimmed while it's another.
    @State private var shareIndex: Int?
    @State private var pressStartedAt: Date?
    @State private var video: VideoState = .idle
    @State private var videoTask: Task<Void, Never>?
    @FocusState private var isFocused: Bool

    enum VideoState: Equatable {
        case idle
        case exporting(Double)
        case ready(URL)
        case failed
    }

    private var slides: [RecapSlide] { recap?.slides ?? [] }
    private var slide: RecapSlide? { slides.indices.contains(index) ? slides[index] : nil }
    private var hasMusic: Bool { RecapMusic.trackURL(for: period) != nil }
    /// Reduce Motion and VoiceOver get every slide settled.
    private var isSettled: Bool { reduceMotion || voiceOverEnabled }
    /// While a video is being made the story stands still: show the slide finished
    /// behind the panel (not frozen half-revealed) and leave the frames to the export.
    private var drawsSettled: Bool { isSettled || playback.isExporting }

    var body: some View {
        TimelineView(.animation(minimumInterval: 1.0 / 60, paused: drawsSettled)) { context in
            let elapsed = playback.elapsed(at: context.date)
            GeometryReader { proxy in
                ZStack {
                    background
                    if let recap, let slide {
                        RecapSlideView(recap: recap, slide: slide)
                            .id(slide)
                            .transition(slideTransition)
                            .padding(.horizontal, Spacing.xl)
                            .padding(.top, 72)
                            .padding(.bottom, 96)
                            .frame(maxWidth: 520)
                    } else {
                        loading
                    }
                    touchLayer(width: proxy.size.width)
                }
                .frame(maxWidth: .infinity, maxHeight: .infinity)
            }
            .overlay(alignment: .top) { header(elapsed: elapsed) }
            .environment(\.recapSlideTime, drawsSettled ? nil : elapsed)
            .environment(\.recapClock, drawsSettled ? 0 : context.date.timeIntervalSince(clockStart))
        }
        .overlay(alignment: .bottom) { footer }
        .overlay { videoPanel }
        .environment(\.recapLook, look)
        .environment(\.colorScheme, .light)
        #if os(iOS)
        .statusBarHidden()
        #endif
        .focusable()
        .focused($isFocused)
        .focusEffectDisabled()
        .onKeyPress(.rightArrow) { next(); return .handled }
        .onKeyPress(.leftArrow) { previous(); return .handled }
        .onKeyPress(.space) { togglePause(); return .handled }
        .sensoryFeedback(.selection, trigger: index)
        .onChange(of: GradeyClubStore.shared.isFifty) { _, unlocked in
            if period.kind == .custom && !unlocked { dismiss() }
        }
        .task {
            guard period.kind != .custom || GradeyClubStore.shared.isFifty else { dismiss(); return }
            isFocused = true
            // Seen once it's opened, even if it's closed before it finishes loading.
            store.hide(period)
            recap = store.summary(for: period)
            playback.restart()
            if !musicMuted { music.start(period) }
            let full = await store.recap(for: period)
            // The timetable slides may arrive late; stay on the slide being read.
            let current = slide
            recap = full
            isComplete = true
            if let current, let position = full.slides.firstIndex(of: current), position != index {
                index = position
            }
        }
        .task(id: TimerKey(index: index, isLoaded: recap != nil, isVoiceOver: voiceOverEnabled)) {
            await runTimer()
        }
        .task(id: ShareKey(index: index, recap: recap)) {
            // Rendering takes the main thread for a moment, so it waits until
            // the slide has settled and is skipped for slides tapped past.
            try? await Task.sleep(for: .milliseconds(600))
            guard !Task.isCancelled, let recap, let slide else { return }
            shareURL = RecapShareImage.render(recap, slide: slide, number: index + 1, look: look)
            shareIndex = index
        }
        .onDisappear {
            videoTask?.cancel()
            music.stop()
        }
    }

    // MARK: Layers

    /// Each slide's gradient fades into the next one.
    @ViewBuilder
    private var background: some View {
        if let recap, let slide {
            RecapBackground(gradient: RecapPalette.gradient(for: slide, in: recap), showWave: slide != .intro)
                .id(slide)
                .transition(.opacity)
                .ignoresSafeArea()
        } else {
            RecapBackground(gradient: RecapPalette.cover)
                .ignoresSafeArea()
        }
    }

    private var loading: some View {
        VStack(spacing: Spacing.lg) {
            ProgressView()
                .controlSize(.large)
                .tint(look.ink)
            Text(verbatim: AppL10n.string("recap.loading"))
                .font(.gradely(.title3).weight(.semibold))
                .foregroundStyle(look.ink)
        }
    }

    private var slideTransition: AnyTransition {
        reduceMotion ? .opacity : .asymmetric(insertion: .opacity, removal: .opacity.combined(with: .scale(scale: 1.04)))
    }

    /// Taps, holds and the swipe down. Buttons sit above it in the overlays.
    private func touchLayer(width: CGFloat) -> some View {
        Color.clear
            .contentShape(Rectangle())
            .gesture(
                DragGesture(minimumDistance: 0)
                    .onChanged { _ in
                        if pressStartedAt == nil { pressStartedAt = Date() }
                        if !playback.isHeld { playback.hold(true) }
                    }
                    .onEnded { value in
                        let duration = Date().timeIntervalSince(pressStartedAt ?? Date())
                        pressStartedAt = nil
                        playback.hold(false)
                        if value.translation.height > 120 && abs(value.translation.width) < value.translation.height {
                            dismiss()
                        } else if duration < 0.3, abs(value.translation.width) < 20, abs(value.translation.height) < 20 {
                            value.startLocation.x < width / 3 ? previous() : next()
                        }
                    }
            )
            .accessibilityHidden(true)
    }

    private func header(elapsed: TimeInterval) -> some View {
        VStack(spacing: Spacing.md) {
            RecapSegments(
                count: max(slides.count, 1),
                index: index,
                fill: index >= slides.count - 1 ? 1 : elapsed / Self.slideDuration
            )
            HStack(spacing: Spacing.xs) {
                // The intro and summary already say which period it is.
                if slide != .intro && slide != .summary {
                    Text(verbatim: RecapText.title(period))
                        .font(.gradely(.subheadline).weight(.semibold))
                        .foregroundStyle(look.ink.opacity(0.75))
                }
                Spacer()
                if hasMusic {
                    headerButton(musicMuted ? "volume-off" : "volume-high",
                                 label: RecapText.localized(musicMuted ? "recap.music.on" : "recap.music.off")) {
                        toggleMusic()
                    }
                }
                if !voiceOverEnabled {
                    headerButton(playback.isPausedByUser ? "play" : "pause",
                                 label: RecapText.localized(playback.isPausedByUser ? "recap.play" : "recap.pause")) {
                        togglePause()
                    }
                }
                headerButton("cancel-01", size: 20, label: AppL10n.string("recap.close")) {
                    dismiss()
                }
                .keyboardShortcut(.cancelAction)
                .accessibilityIdentifier("recapCloseButton")
            }
            .foregroundStyle(look.ink)
        }
        .padding(.horizontal, Spacing.lg)
        .padding(.top, Spacing.md)
        .frame(maxWidth: 560)
    }

    private func headerButton(_ icon: String, size: CGFloat = 18, label: String, action: @escaping () -> Void) -> some View {
        Button(action: action) {
            GradelyIcon(icon, size: size)
                .dynamicTypeSize(.large)
                .frame(width: 36, height: 36)
                .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .accessibilityLabel(label)
    }

    private var footer: some View {
        HStack(spacing: Spacing.md) {
            if voiceOverEnabled {
                Button(AppL10n.string("recap.previous")) { previous() }
                    .disabled(index == 0)
                Button(AppL10n.string("recap.next")) { next() }
                    .disabled(index >= slides.count - 1)
            }
            Spacer()
            if isComplete {
                Button(action: exportVideo) {
                    pill(icon: "video-01", title: AppL10n.string("recap.video.button"), filled: false)
                }
                .buttonStyle(.plain)
                .accessibilityIdentifier("recapVideoButton")
            }
            if let shareURL {
                ShareLink(item: shareURL) {
                    pill(icon: "share-03", title: AppL10n.string("recap.share"), filled: true)
                }
                .buttonStyle(.plain)
                .disabled(shareIndex != index)
                .opacity(shareIndex == index ? 1 : 0.5)
                .animation(.easeInOut(duration: 0.2), value: shareIndex == index)
                .accessibilityIdentifier("recapShareButton")
            }
        }
        .buttonStyle(.bordered)
        .tint(look.ink)
        .padding(.horizontal, Spacing.lg)
        .padding(.bottom, Spacing.lg)
        .frame(maxWidth: 560)
    }

    private func pill(icon: String, title: String, filled: Bool) -> some View {
        HStack(spacing: Spacing.sm) {
            GradelyIcon(icon, size: 18)
                .dynamicTypeSize(.large)
            Text(verbatim: title)
                .font(.gradely(.headline))
        }
        .padding(.horizontal, Spacing.lg)
        .padding(.vertical, Spacing.md)
        .background {
            if filled {
                Capsule().fill(look.ink)
            } else {
                Capsule().strokeBorder(look.ink, lineWidth: 2)
            }
        }
        .foregroundStyle(filled ? look.paper : look.ink)
        .contentShape(Capsule())
    }

    // MARK: Video

    @ViewBuilder
    private var videoPanel: some View {
        if video != .idle {
            ZStack {
                RecapPalette.ink.opacity(0.55)
                    .ignoresSafeArea()
                VStack(alignment: .leading, spacing: Spacing.lg) {
                    switch video {
                    case .idle:
                        EmptyView()
                    case .exporting(let progress):
                        Text(verbatim: AppL10n.string("recap.video.exporting"))
                            .font(.gradely(.title3).weight(.bold))
                        ProgressView(value: progress)
                            .tint(look.dark ? .white : (look.mesh?.first ?? RecapPalette.mint))
                        HStack {
                            Text(verbatim: (progress).formatted(.percent.precision(.fractionLength(0))))
                                .font(.gradely(.subheadline).weight(.semibold).monospacedDigit())
                                .opacity(0.75)
                            Spacer()
                            Button(AppL10n.string("recap.video.cancel")) { videoTask?.cancel() }
                                .font(.gradely(.headline))
                                .buttonStyle(.plain)
                        }
                    case .ready(let url):
                        Text(verbatim: AppL10n.string("recap.video.ready"))
                            .font(.gradely(.title3).weight(.bold))
                        ShareLink(item: url) {
                            HStack(spacing: Spacing.sm) {
                                GradelyIcon("share-03", size: 18)
                                    .dynamicTypeSize(.large)
                                Text(verbatim: AppL10n.string("recap.video.share"))
                                    .font(.gradely(.headline))
                            }
                            .frame(maxWidth: .infinity)
                            .padding(.vertical, Spacing.md)
                            .background(Capsule().fill(look.dark ? .white : (look.mesh?.first ?? RecapPalette.mint)))
                            .foregroundStyle(RecapPalette.ink)
                        }
                        .buttonStyle(.plain)
                        .accessibilityIdentifier("recapVideoShareButton")
                        closeVideoButton
                    case .failed:
                        Text(verbatim: AppL10n.string("recap.video.failed"))
                            .font(.gradely(.title3).weight(.bold))
                            .fixedSize(horizontal: false, vertical: true)
                        closeVideoButton
                    }
                }
                .foregroundStyle(Color.white)
                .padding(Spacing.xl)
                .frame(maxWidth: 340)
                .background(RoundedRectangle(cornerRadius: 28, style: .continuous).fill(RecapPalette.ink))
                .padding(Spacing.xl)
            }
            .transition(.opacity)
        }
    }

    private var closeVideoButton: some View {
        Button(AppL10n.string("recap.video.close")) { finishVideo() }
            .font(.gradely(.headline))
            .buttonStyle(.plain)
            .frame(maxWidth: .infinity)
    }

    private func exportVideo() {
        guard let recap, isComplete, videoTask == nil else { return }
        playback.setExporting(true)
        music.setPaused(true)
        withAnimation(.easeInOut(duration: 0.2)) { video = .exporting(0) }
        videoTask = Task {
            do {
                let url = try await RecapVideo.export(recap, look: look) { value in video = .exporting(value) }
                video = .ready(url)
            } catch is CancellationError {
                finishVideo()
            } catch {
                video = .failed
            }
            videoTask = nil
        }
    }

    private func finishVideo() {
        withAnimation(.easeInOut(duration: 0.2)) { video = .idle }
        playback.setExporting(false)
        if !playback.isPausedByUser { music.setPaused(false) }
    }

    // MARK: Playback

    private struct TimerKey: Equatable {
        let index: Int
        let isLoaded: Bool
        let isVoiceOver: Bool
    }

    private struct ShareKey: Equatable {
        let index: Int
        let recap: Recap?
    }

    /// The last slide stays put; VoiceOver users move on with the buttons.
    private func runTimer() async {
        guard recap != nil, !voiceOverEnabled, index < slides.count - 1 else { return }
        while playback.elapsed() < Self.slideDuration {
            try? await Task.sleep(for: .milliseconds(50))
            guard !Task.isCancelled else { return }
        }
        next()
    }

    private func togglePause() {
        playback.togglePause()
        music.setPaused(playback.isPausedByUser)
    }

    private func toggleMusic() {
        musicMuted.toggle()
        if musicMuted {
            music.stop()
        } else {
            music.start(period)
            if playback.isPaused { music.setPaused(true) }
        }
    }

    private func next() {
        guard index < slides.count - 1 else { return }
        restartSlide()
        withAnimation(.easeInOut(duration: 0.35)) { index += 1 }
    }

    private func previous() {
        restartSlide()
        guard index > 0 else { return }
        withAnimation(.easeInOut(duration: 0.35)) { index -= 1 }
    }

    private func restartSlide() {
        let wasPaused = playback.isPausedByUser
        playback.restart()
        if wasPaused { music.setPaused(false) }
    }
}

extension View {
    /// Full screen on iOS. On the Mac the Recap window opens instead: a sheet
    /// as tall as the story ran past Gradey's window and covered all of it.
    @ViewBuilder
    func recapStory(item: Binding<RecapPeriod?>, store: RecapStore) -> some View {
        #if os(macOS)
        modifier(RecapWindowOpener(item: item))
        #else
        fullScreenCover(item: item) { RecapStoryView(store: store, period: $0) }
        #endif
    }
}

#if os(macOS)
/// The recap the Mac's Recap window shows. There is one such window;
/// opening another recap swaps the story inside it.
@MainActor @Observable
final class RecapWindowModel {
    static let shared = RecapWindowModel()
    static let windowID = "recap"

    var period: RecapPeriod?

    /// Closes the window, for a sign-out or a switch to another school.
    func close() {
        period = nil
    }
}

/// Root of the Recap window scene in `GradelyApp`.
struct RecapWindowContent: View {
    let store: RecapStore
    @Environment(\.dismissWindow) private var dismissWindow
    /// Stays on the last recap while the window closes; an empty window
    /// would shrink first and reopen at that size.
    @State private var shown: RecapPeriod?
    private let model = RecapWindowModel.shared

    var body: some View {
        ZStack {
            if let shown {
                RecapStoryView(store: store, period: shown)
                    .id(shown)
            }
        }
        // Shaped like the story on a phone.
        .frame(minWidth: 360, idealWidth: 420, maxWidth: 640, minHeight: 600, idealHeight: 760, maxHeight: .infinity)
        .onAppear { shown = model.period }
        .onChange(of: model.period) { _, period in
            if let period {
                shown = period
            } else {
                dismissWindow(id: RecapWindowModel.windowID)
            }
        }
        .onDisappear { model.period = nil }
    }
}

/// Hands a recap picked in a window over to the Recap window and clears the
/// pick again, so the same recap can be opened twice in a row.
private struct RecapWindowOpener: ViewModifier {
    @Binding var item: RecapPeriod?
    @Environment(\.openWindow) private var openWindow

    func body(content: Content) -> some View {
        content.onChange(of: item) { _, period in
            guard let period else { return }
            RecapWindowModel.shared.period = period
            openWindow(id: RecapWindowModel.windowID)
            item = nil
        }
    }
}
#endif
