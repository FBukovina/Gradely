import AVFoundation
import CoreVideo
import SwiftUI

/// The whole recap as a 1080 × 1920 MP4 with its music, for TikTok and
/// Instagram. Each frame is the slide drawn at that moment, the same
/// drawing the story shows, so the video plays like the story.
@MainActor
enum RecapVideo {
    static let framesPerSecond: Int32 = 30
    private static let width = 1080, height = 1920

    static func duration(of slide: RecapSlide) -> Double {
        slide == .intro ? 4 : 5
    }

    enum ExportError: Error {
        case writer
        case frame
    }

    /// Reports progress from 0 to 1 and returns the finished file.
    static func export(_ recap: Recap, look: RecapLook, progress: @MainActor (Double) -> Void) async throws -> URL {
        let folder = RecapExportFolder.url(for: recap.period)
        let silent = folder.appending(path: "video-only.mp4")
        // "1. pololetí 2026/27" would open a folder.
        let name = RecapText.title(recap.period).replacingOccurrences(of: "/", with: "-")
        let output = folder.appending(path: "Gradey Recap – \(name).mp4")
        try? FileManager.default.removeItem(at: silent)
        try? FileManager.default.removeItem(at: output)

        let writer = try AVAssetWriter(outputURL: silent, fileType: .mp4)
        let input = AVAssetWriterInput(mediaType: .video, outputSettings: [
            AVVideoCodecKey: AVVideoCodecType.h264,
            AVVideoWidthKey: width,
            AVVideoHeightKey: height,
            AVVideoCompressionPropertiesKey: [
                AVVideoAverageBitRateKey: 10_000_000,
                AVVideoProfileLevelKey: AVVideoProfileLevelH264HighAutoLevel,
                AVVideoExpectedSourceFrameRateKey: Int(framesPerSecond)
            ]
        ])
        input.expectsMediaDataInRealTime = false
        let adaptor = AVAssetWriterInputPixelBufferAdaptor(assetWriterInput: input, sourcePixelBufferAttributes: [
            kCVPixelBufferPixelFormatTypeKey as String: kCVPixelFormatType_32BGRA,
            kCVPixelBufferWidthKey as String: width,
            kCVPixelBufferHeightKey as String: height
        ])
        guard writer.canAdd(input) else { throw ExportError.writer }
        writer.add(input)
        guard writer.startWriting() else { throw writer.error ?? ExportError.writer }
        writer.startSession(atSourceTime: .zero)

        let slides = recap.slides
        let total = slides.reduce(0) { $0 + frames(for: $1) }
        var frame: Int64 = 0
        do {
            for (index, slide) in slides.enumerated() {
                for local in 0..<frames(for: slide) {
                    try Task.checkCancellation()
                    let slideTime = Double(local) / Double(framesPerSecond)
                    let canvas = RecapCanvas(
                        recap: recap,
                        slide: slide,
                        look: look,
                        segments: .init(index: index, count: slides.count, fill: slideTime / duration(of: slide))
                    )
                    .environment(\.recapSlideTime, slideTime)
                    .environment(\.recapClock, Double(frame) / Double(framesPerSecond))
                    guard let buffer = autoreleasepool(invoking: { pixelBuffer(of: canvas, pool: adaptor.pixelBufferPool) }) else {
                        throw ExportError.frame
                    }
                    while !input.isReadyForMoreMediaData {
                        try await Task.sleep(for: .milliseconds(5))
                    }
                    guard adaptor.append(buffer, withPresentationTime: CMTime(value: frame, timescale: framesPerSecond)) else {
                        throw writer.error ?? ExportError.writer
                    }
                    frame += 1
                    progress(Double(frame) / Double(total) * 0.95)
                    // Lets the progress bar and the Cancel button through.
                    await Task.yield()
                }
            }
        } catch {
            input.markAsFinished()
            writer.cancelWriting()
            try? FileManager.default.removeItem(at: silent)
            throw error
        }
        input.markAsFinished()
        await writer.finishWriting()
        guard writer.status == .completed else { throw writer.error ?? ExportError.writer }

        let length = CMTime(value: frame, timescale: framesPerSecond)
        if let music = RecapMusic.trackURL(for: recap.period) {
            try await addMusic(music, to: silent, output: output, length: length)
            try? FileManager.default.removeItem(at: silent)
        } else {
            try FileManager.default.moveItem(at: silent, to: output)
        }
        progress(1)
        return output
    }

    private static func frames(for slide: RecapSlide) -> Int {
        Int((duration(of: slide) * Double(framesPerSecond)).rounded())
    }

    private static func pixelBuffer(of view: some View, pool: CVPixelBufferPool?) -> CVPixelBuffer? {
        let renderer = ImageRenderer(content: view)
        renderer.scale = CGFloat(width) / RecapShareImage.size.width
        renderer.proposedSize = ProposedViewSize(RecapShareImage.size)
        guard let image = renderer.cgImage, let pool else { return nil }
        var created: CVPixelBuffer?
        CVPixelBufferPoolCreatePixelBuffer(nil, pool, &created)
        guard let buffer = created else { return nil }
        CVPixelBufferLockBaseAddress(buffer, [])
        defer { CVPixelBufferUnlockBaseAddress(buffer, []) }
        guard let context = CGContext(
            data: CVPixelBufferGetBaseAddress(buffer),
            width: width,
            height: height,
            bitsPerComponent: 8,
            bytesPerRow: CVPixelBufferGetBytesPerRow(buffer),
            space: CGColorSpace(name: CGColorSpace.sRGB) ?? CGColorSpaceCreateDeviceRGB(),
            bitmapInfo: CGImageAlphaInfo.premultipliedFirst.rawValue | CGBitmapInfo.byteOrder32Little.rawValue
        ) else { return nil }
        context.draw(image, in: CGRect(x: 0, y: 0, width: width, height: height))
        return buffer
    }

    /// Lays the track under the video, looped if it's shorter, fading out at the end.
    private static func addMusic(_ music: URL, to video: URL, output: URL, length: CMTime) async throws {
        let composition = AVMutableComposition()
        let videoAsset = AVURLAsset(url: video), audioAsset = AVURLAsset(url: music)
        guard let source = try await videoAsset.loadTracks(withMediaType: .video).first,
              let sound = try await audioAsset.loadTracks(withMediaType: .audio).first,
              let videoTrack = composition.addMutableTrack(withMediaType: .video, preferredTrackID: kCMPersistentTrackID_Invalid),
              let audioTrack = composition.addMutableTrack(withMediaType: .audio, preferredTrackID: kCMPersistentTrackID_Invalid) else {
            throw ExportError.writer
        }
        try videoTrack.insertTimeRange(CMTimeRange(start: .zero, duration: length), of: source, at: .zero)
        let trackLength = try await audioAsset.load(.duration)
        guard CMTimeCompare(trackLength, .zero) > 0 else { throw ExportError.writer }
        var cursor = CMTime.zero
        while CMTimeCompare(cursor, length) < 0 {
            let piece = CMTimeMinimum(trackLength, length - cursor)
            try audioTrack.insertTimeRange(CMTimeRange(start: .zero, duration: piece), of: sound, at: cursor)
            cursor = cursor + piece
        }

        let parameters = AVMutableAudioMixInputParameters(track: audioTrack)
        let fade = CMTime(seconds: 1.5, preferredTimescale: 600)
        parameters.setVolumeRamp(fromStartVolume: 1, toEndVolume: 0, timeRange: CMTimeRange(start: length - fade, duration: fade))
        let mix = AVMutableAudioMix()
        mix.inputParameters = [parameters]

        guard let session = AVAssetExportSession(asset: composition, presetName: AVAssetExportPresetHighestQuality) else {
            throw ExportError.writer
        }
        session.audioMix = mix
        try await session.export(to: output, as: .mp4)
    }
}

/// The music under a recap: a different track for every month, and one each
/// for the quarters, the semesters and the year. A track that isn't in the
/// app yet simply means silence.
@MainActor
final class RecapMusic {
    private var player: AVAudioPlayer?

    static func trackName(for period: RecapPeriod) -> String {
        switch period.kind {
        case .month: "recap-month-\(period.number)"
        case .quarter: "recap-quarter"
        case .semester: "recap-semester"
        case .calendarYear, .custom: "recap-year"
        }
    }

    static func trackURL(for period: RecapPeriod) -> URL? {
        Bundle.main.url(forResource: trackName(for: period), withExtension: "m4a")
    }

    var isPlaying: Bool { player != nil }

    func start(_ period: RecapPeriod) {
        guard player == nil, let url = Self.trackURL(for: period) else { return }
        #if os(iOS)
        let session = AVAudioSession.sharedInstance()
        // Music the student is already listening to wins.
        guard !session.isOtherAudioPlaying else { return }
        // Ambient: quiet with the ring/silent switch, never stops other audio.
        try? session.setCategory(.ambient)
        try? session.setActive(true)
        #endif
        guard let player = try? AVAudioPlayer(contentsOf: url) else { return }
        player.numberOfLoops = -1
        player.volume = 0
        player.prepareToPlay()
        player.play()
        player.setVolume(0.85, fadeDuration: 1)
        self.player = player
    }

    func setPaused(_ paused: Bool) {
        guard let player else { return }
        if paused { player.pause() } else { player.play() }
    }

    func stop() {
        player?.stop()
        player = nil
    }
}
