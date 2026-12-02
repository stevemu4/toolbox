import Foundation
import AVFoundation
import CoreGraphics
import ImageIO

struct RenderError: Error, CustomStringConvertible {
    let description: String
    init(_ description: String) { self.description = description }
}

func readBytes(_ count: Int) throws -> Data {
    var buffer = Data()
    buffer.reserveCapacity(count)
    while buffer.count < count {
        let chunk = try FileHandle.standardInput.read(upToCount: count - buffer.count) ?? Data()
        if chunk.isEmpty { throw RenderError("Frame stream ended early") }
        buffer.append(chunk)
    }
    return buffer
}

func encode(_ url: URL, width: Int, height: Int, fps: Int32, count: Int) async throws {
    let writer = try AVAssetWriter(outputURL: url, fileType: .mp4)
    writer.shouldOptimizeForNetworkUse = true
    let input = AVAssetWriterInput(mediaType: .video, outputSettings: [
        AVVideoCodecKey: AVVideoCodecType.h264, AVVideoWidthKey: width, AVVideoHeightKey: height,
        AVVideoColorPropertiesKey: [AVVideoColorPrimariesKey: AVVideoColorPrimaries_ITU_R_709_2,
                                    AVVideoTransferFunctionKey: AVVideoTransferFunction_ITU_R_709_2,
                                    AVVideoYCbCrMatrixKey: AVVideoYCbCrMatrix_ITU_R_709_2],
        AVVideoCompressionPropertiesKey: [AVVideoAverageBitRateKey: width >= 3840 ? 36_000_000 : (width >= 1920 ? 16_000_000 : 5_000_000),
                                          AVVideoExpectedSourceFrameRateKey: fps,
                                          AVVideoMaxKeyFrameIntervalKey: fps * 2,
                                          AVVideoProfileLevelKey: AVVideoProfileLevelH264HighAutoLevel]
    ])
    let adaptor = AVAssetWriterInputPixelBufferAdaptor(assetWriterInput: input, sourcePixelBufferAttributes: [
        kCVPixelBufferPixelFormatTypeKey as String: kCVPixelFormatType_32BGRA,
        kCVPixelBufferWidthKey as String: width, kCVPixelBufferHeightKey as String: height,
        kCVPixelBufferCGImageCompatibilityKey as String: true,
        kCVPixelBufferCGBitmapContextCompatibilityKey as String: true,
    ])
    guard writer.canAdd(input) else { throw RenderError("Cannot add video input") }
    writer.add(input)
    guard writer.startWriting() else { throw writer.error ?? RenderError("Cannot start video writer") }
    writer.startSession(atSourceTime: .zero)
    guard let pool = adaptor.pixelBufferPool else { throw RenderError("Missing video pixel buffer pool") }
    let color = CGColorSpace(name: CGColorSpace.sRGB)!
    for frame in 0..<count {
        let header = try readBytes(4)
        let length = Int(header.withUnsafeBytes { $0.loadUnaligned(as: UInt32.self).littleEndian })
        guard (1...32_000_000).contains(length) else { throw RenderError("Invalid JPEG length") }
        let data = try readBytes(length)
        while !input.isReadyForMoreMediaData {
            if writer.status != .writing { throw writer.error ?? RenderError("Video writer stopped") }
            try await Task.sleep(nanoseconds: 2_000_000)
        }
        try autoreleasepool {
            guard let source = CGImageSourceCreateWithData(data as CFData, nil),
                  let image = CGImageSourceCreateImageAtIndex(source, 0, nil),
                  image.width == width, image.height == height else { throw RenderError("Invalid JPEG at frame \(frame)") }
            var pixel: CVPixelBuffer?
            let code = CVPixelBufferPoolCreatePixelBuffer(kCFAllocatorDefault, pool, &pixel)
            guard code == kCVReturnSuccess, let pixel else { throw RenderError("Cannot allocate frame \(frame)") }
            CVPixelBufferLockBaseAddress(pixel, [])
            do {
                defer { CVPixelBufferUnlockBaseAddress(pixel, []) }
                let layout = CGBitmapInfo.byteOrder32Little.rawValue | CGImageAlphaInfo.noneSkipFirst.rawValue
                guard let context = CGContext(data: CVPixelBufferGetBaseAddress(pixel), width: width, height: height,
                    bitsPerComponent: 8, bytesPerRow: CVPixelBufferGetBytesPerRow(pixel), space: color, bitmapInfo: layout)
                else { throw RenderError("Cannot create drawing context") }
                context.draw(image, in: CGRect(x: 0, y: 0, width: width, height: height))
            }
            let time = CMTime(value: Int64(frame), timescale: fps)
            guard adaptor.append(pixel, withPresentationTime: time) else {
                throw writer.error ?? RenderError("Cannot append frame \(frame)")
            }
        }
    }
    writer.endSession(atSourceTime: CMTime(value: Int64(count), timescale: fps))
    input.markAsFinished()
    await writer.finishWriting()
    if writer.status != .completed { throw writer.error ?? RenderError("Video encode did not complete") }
}

func mux(_ output: URL, music: URL, videos: [URL]) async throws {
    let composition = AVMutableComposition()
    guard let video = composition.addMutableTrack(withMediaType: .video, preferredTrackID: kCMPersistentTrackID_Invalid),
          let audio = composition.addMutableTrack(withMediaType: .audio, preferredTrackID: kCMPersistentTrackID_Invalid)
    else { throw RenderError("Cannot make composition tracks") }
    var time = CMTime.zero
    for url in videos {
        let asset = AVURLAsset(url: url)
        guard let source = try await asset.loadTracks(withMediaType: .video).first else { throw RenderError("Missing picture") }
        let range = try await source.load(.timeRange)
        try video.insertTimeRange(range, of: source, at: time)
        time = CMTimeAdd(time, range.duration)
    }
    let musicAsset = AVURLAsset(url: music)
    guard let musicTrack = try await musicAsset.loadTracks(withMediaType: .audio).first else { throw RenderError("Missing music track") }
    let audioRange = try await musicTrack.load(.timeRange)
    try audio.insertTimeRange(CMTimeRange(start: audioRange.start, duration: CMTimeMinimum(time, audioRange.duration)),
                              of: musicTrack, at: .zero)
    guard let export = AVAssetExportSession(asset: composition, presetName: AVAssetExportPresetPassthrough)
    else { throw RenderError("Cannot create MP4 exporter") }
    export.shouldOptimizeForNetworkUse = true
    try await export.export(to: output, as: .mp4)
}

func inspect(_ url: URL, at times: [Double]) async throws {
    let asset = AVURLAsset(url: url)
    let duration = try await asset.load(.duration).seconds
    let videos = try await asset.loadTracks(withMediaType: .video)
    let audios = try await asset.loadTracks(withMediaType: .audio)
    print("Duration \(duration)s, video tracks \(videos.count), audio tracks \(audios.count)")
    if let video = videos.first {
        let size = try await video.load(.naturalSize)
        let fps = try await video.load(.nominalFrameRate)
        print("\(Int(size.width))×\(Int(size.height)) at \(fps) fps")
    }
    guard !times.isEmpty else { return }
    let generator = AVAssetImageGenerator(asset: asset)
    generator.maximumSize = CGSize(width: 960, height: 540)
    generator.requestedTimeToleranceBefore = .zero
    generator.requestedTimeToleranceAfter = .zero
    for time in times {
        let (image, _) = try await generator.image(at: CMTime(seconds: time, preferredTimescale: 600))
        let filename = url.deletingLastPathComponent().appendingPathComponent(String(format: "frame-%.2f.png", time))
        guard let sink = CGImageDestinationCreateWithURL(filename as CFURL, "public.png" as CFString, 1, nil)
        else { throw RenderError("Cannot save preview image") }
        CGImageDestinationAddImage(sink, image, nil)
        guard CGImageDestinationFinalize(sink) else { throw RenderError("Cannot finalize preview image") }
    }
}

@main struct MotionVideo {
    static func main() async throws {
        let args = Array(CommandLine.arguments.dropFirst())
        guard args.count >= 2 else { throw RenderError("Expected encode, mux, or inspect") }
        let url = URL(fileURLWithPath: args[1])
        switch args[0] {
        case "encode" where args.count == 6:
            guard let width = Int(args[2]), let height = Int(args[3]), let fps = Int32(args[4]), let count = Int(args[5])
            else { throw RenderError("Invalid encoder parameters") }
            try await encode(url, width: width, height: height, fps: fps, count: count)
        case "mux" where args.count >= 4:
            try await mux(url, music: URL(fileURLWithPath: args[2]), videos: args.dropFirst(3).map { URL(fileURLWithPath: $0) })
        case "inspect": try await inspect(url, at: args.dropFirst(2).compactMap(Double.init))
        default: throw RenderError("Invalid command")
        }
    }
}
