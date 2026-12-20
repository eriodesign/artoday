// The director sends fixed-size BGRA thumbnails over stdin. No media path,
// account information, prompts or images are written to the result stream.
import Foundation
import Vision
import CoreVideo

let width = 320
let height = 576
let size = width * height * 4
let faces = VNDetectFaceRectanglesRequest()
let hands = VNDetectHumanHandPoseRequest()
let bodies = VNDetectHumanBodyPoseRequest()
hands.maximumHandCount = 2
let degrees = 180 / Double.pi

func xy(_ p: VNRecognizedPoint) -> [Double] {
    [p.location.x, 1 - p.location.y, Double(p.confidence)]
}

func inspect(_ image: CVPixelBuffer) throws -> [String: Any] {
    let handler = VNImageRequestHandler(cvPixelBuffer: image, orientation: .up)
    try handler.perform([faces, hands, bodies])
    var row = [String: Any]()
    row["faces"] = (faces.results ?? []).map { f -> [Double] in
        let r = f.boundingBox
        return [r.midX, 1-r.midY, r.width, r.height, Double(f.confidence),
                (f.yaw?.doubleValue ?? 100) * degrees,
                (f.pitch?.doubleValue ?? 100) * degrees,
                (f.roll?.doubleValue ?? 100) * degrees]
    }
    let fingers: [VNHumanHandPoseObservation.JointName] = [.wrist, .middleMCP, .indexTip, .middleTip, .ringTip, .thumbTip, .littleTip]
    row["hands"] = (hands.results ?? []).map { hand in
        fingers.map { key in (try? hand.recognizedPoint(key)).map(xy) ?? [] }
    }
    let arms: [VNHumanBodyPoseObservation.JointName] = [.leftWrist, .rightWrist, .leftElbow, .rightElbow]
    row["arms"] = (bodies.results ?? []).first.map { body in
        arms.map { key in (try? body.recognizedPoint(key)).map(xy) ?? [] }
    } ?? []
    let joints: [VNHumanBodyPoseObservation.JointName] = [.leftShoulder, .rightShoulder, .leftHip, .rightHip]
    row["bodies"] = (bodies.results ?? []).prefix(4).map { body in
        joints.map { key in (try? body.recognizedPoint(key)).map(xy) ?? [] }
    }
    return row
}

let input = FileHandle.standardInput
var buffer: CVPixelBuffer?
guard CVPixelBufferCreate(nil, width, height, kCVPixelFormatType_32BGRA, nil, &buffer) == kCVReturnSuccess,
      let image = buffer else { exit(1) }
for _ in 0..<750 {
    let chunk = input.readData(ofLength: size)
    if chunk.isEmpty { break }
    guard chunk.count == size else { exit(1) }
    try autoreleasepool {
        CVPixelBufferLockBaseAddress(image, [])
        let dest = CVPixelBufferGetBaseAddress(image)!
        let stride = CVPixelBufferGetBytesPerRow(image)
        chunk.withUnsafeBytes { bytes in
            for y in 0..<height {
                memcpy(dest.advanced(by: y * stride), bytes.baseAddress!.advanced(by: y * width * 4), width * 4)
            }
        }
        CVPixelBufferUnlockBaseAddress(image, [])
        var data = try JSONSerialization.data(withJSONObject: inspect(image))
        data.append(10)
        FileHandle.standardOutput.write(data)
    }
}
