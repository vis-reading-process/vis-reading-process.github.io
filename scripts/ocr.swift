// macOS Vision OCR. Usage: swift ocr.swift <image.png> [<image.png> ...]
// Prints one JSON line per image: {"file":..., "w":..., "h":..., "lines":[{"text","conf","box":[x,y,w,h]}]} in image px (top-left origin).
import Foundation
import Vision
import AppKit

for path in CommandLine.arguments.dropFirst() {
    guard let img = NSImage(contentsOfFile: path),
          let cg = img.cgImage(forProposedRect: nil, context: nil, hints: nil) else { continue }
    let W = Double(cg.width), H = Double(cg.height)
    let req = VNRecognizeTextRequest()
    req.recognitionLevel = .accurate
    req.usesLanguageCorrection = false
    req.minimumTextHeight = 0.004
    try? VNImageRequestHandler(cgImage: cg, options: [:]).perform([req])
    var lines: [[String: Any]] = []
    for (oi, obs) in (req.results ?? []).enumerated() {
        guard let cand = obs.topCandidates(1).first else { continue }
        // per-word boxes so multi-word lines can be split (e.g. a row of tick labels)
        let s = cand.string
        var idx = s.startIndex
        let words = s.split(separator: " ", omittingEmptySubsequences: true)
        for w in words {
            guard let r = s.range(of: w, range: idx..<s.endIndex) else { continue }
            idx = r.upperBound
            guard let b = try? cand.boundingBox(for: r)?.boundingBox else { continue }
            lines.append(["text": String(w), "conf": cand.confidence, "obs": oi,
                          "box": [b.minX * W, (1 - b.maxY) * H, b.width * W, b.height * H],
                          "full": s])
        }
    }
    let out: [String: Any] = ["file": path, "w": W, "h": H, "words": lines]
    let data = try! JSONSerialization.data(withJSONObject: out)
    print(String(data: data, encoding: .utf8)!)
}
