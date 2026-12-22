#!/usr/bin/env swift

import CoreGraphics
import Foundation
import ImageIO
import Vision

struct Metrics: Codable {
  let destinationRedRatio: Double
  let dominantRatio: Double
  let height: Int
  let luminanceVariance: Double
  let nonBackgroundRatio: Double
  let path: String
  /// Puck and vehicle ratios use only the reported map rectangle, or the whole image without one.
  let mapLibrePuckRatio: Double
  let perceptualSignature: [Int]
  /// Like `perceptualSignature`, sampled over the CarPlay map rectangle when there is one.
  let mapSignature: [Int]
  let quantizedColorCount: Int
  let recognizedText: [String]
  let originGreenRatio: Double
  let routeBlueRatio: Double
  /// The NavOSS vehicle marker's mean height within the CarPlay map rectangle the harness reported,
  /// 0 (top) to 1 (bottom); -1 if the marker is absent or the capture has no map rectangle.
  let vehicleMarkerFrameY: Double
  let vehicleMarkerRatio: Double
  let width: Int
}

/// A CarPlay capture's map rectangle in screenshot pixels, as the visual harness reports it.
struct MapFrame: Codable {
  let x: Double
  let y: Double
  let width: Double
  let height: Double
}

func analyze(path: String, mapFrame: MapFrame?) throws -> Metrics {
  let url = URL(fileURLWithPath: path) as CFURL
  guard let source = CGImageSourceCreateWithURL(url, nil),
    let image = CGImageSourceCreateImageAtIndex(source, 0, nil)
  else {
    throw NSError(domain: "NavOSSPng", code: 1, userInfo: [NSLocalizedDescriptionKey: "Cannot decode \(path)"])
  }

  let width = image.width
  let height = image.height
  var pixels = [UInt8](repeating: 0, count: width * height * 4)
  guard let context = CGContext(
    data: &pixels,
    width: width,
    height: height,
    bitsPerComponent: 8,
    bytesPerRow: width * 4,
    space: CGColorSpaceCreateDeviceRGB(),
    bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue
  ) else {
    throw NSError(domain: "NavOSSPng", code: 2, userInfo: [NSLocalizedDescriptionKey: "Cannot create bitmap context"])
  }
  context.draw(image, in: CGRect(x: 0, y: 0, width: width, height: height))

  let stride = max(1, Int(sqrt(Double(width * height) / 120_000)))
  var colors: [UInt32: Int] = [:]
  var luminanceSum = 0.0
  var luminanceSquaredSum = 0.0
  var sampleCount = 0
  var nearBackgroundCount = 0
  var destinationRedCount = 0
  var originGreenCount = 0
  var routeBlueCount = 0

  for y in Swift.stride(from: 0, to: height, by: stride) {
    for x in Swift.stride(from: 0, to: width, by: stride) {
      let offset = (y * width + x) * 4
      let red = pixels[offset]
      let green = pixels[offset + 1]
      let blue = pixels[offset + 2]
      let quantized = (UInt32(red >> 4) << 8) | (UInt32(green >> 4) << 4) | UInt32(blue >> 4)
      colors[quantized, default: 0] += 1
      let luminance = 0.2126 * Double(red) + 0.7152 * Double(green) + 0.0722 * Double(blue)
      luminanceSum += luminance
      luminanceSquaredSum += luminance * luminance
      if max(red, green, blue) - min(red, green, blue) < 5 && (luminance < 10 || luminance > 245) {
        nearBackgroundCount += 1
      }
      // The CarPlay route blue: #2F7BF6 on the light map, #5B9BFF on the dark one.
      if Int(blue) > 200 && Int(red) < 120 && Int(blue) > Int(red) + 110 && Int(green) > 90
        && Int(green) < 185
      {
        routeBlueCount += 1
      }
      if Int(red) < 90 && Int(green) > 160 && Int(blue) >= 50 && Int(blue) < 130
        && Int(green) > Int(blue) + 70
      {
        originGreenCount += 1
      }
      // The coral destination dot, #E5484D.
      if Int(red) > 200 && Int(green) < 110 && Int(blue) < 120 && Int(red) > Int(green) + 100 {
        destinationRedCount += 1
      }
      sampleCount += 1
    }
  }

  // Use the harness's map rectangle for both marker detection and the map signature. A simulator
  // location-in-use badge outside it can have the same blue as MapLibre's user-location puck.
  let sampledMapFrame = mapFrame.flatMap { frame -> (x: Int, y: Int, width: Int, height: Int)? in
    let x = max(0, min(width - 1, Int(frame.x)))
    let y = max(0, min(height - 1, Int(frame.y)))
    let frameWidth = min(width - x, Int(frame.width))
    let frameHeight = min(height - y, Int(frame.height))
    guard frameWidth >= 12, frameHeight >= 12 else { return nil }
    return (x, y, frameWidth, frameHeight)
  } ?? (0, 0, width, height)
  // The NavOSS vehicle marker's teal disc (#0F8F7F) and MapLibre's blue puck (about #0088F8).
  var vehicleMarkerCount = 0
  var vehicleMarkerYSum = 0.0
  var mapLibrePuckCount = 0
  var markerSampleCount = 0
  for y in Swift.stride(from: sampledMapFrame.y, to: sampledMapFrame.y + sampledMapFrame.height, by: stride) {
    for x in Swift.stride(from: sampledMapFrame.x, to: sampledMapFrame.x + sampledMapFrame.width, by: stride) {
      let offset = (y * width + x) * 4
      let red = Int(pixels[offset])
      let green = Int(pixels[offset + 1])
      let blue = Int(pixels[offset + 2])
      if red < 70 && green >= 115 && green <= 175 && blue >= 95 && blue <= 160
        && green > red + 60 && green > blue
      {
        vehicleMarkerCount += 1
        vehicleMarkerYSum += Double(y)
      }
      if red < 24 && green >= 120 && green <= 160 && blue > 235 {
        mapLibrePuckCount += 1
      }
      markerSampleCount += 1
    }
  }
  var vehicleMarkerFrameY = -1.0
  if let mapFrame, mapFrame.height > 0, vehicleMarkerCount > 0 {
    vehicleMarkerFrameY =
      (vehicleMarkerYSum / Double(vehicleMarkerCount) - mapFrame.y) / mapFrame.height
  }

  let mean = luminanceSum / Double(sampleCount)
  let variance = max(0, luminanceSquaredSum / Double(sampleCount) - mean * mean)
  let dominant = colors.values.max() ?? sampleCount
  /// Luminance at a 12 by 12 grid of points across `frame`.
  func signature(in frame: (x: Int, y: Int, width: Int, height: Int)) -> [Int] {
    let columns = 12
    let rows = 12
    var values: [Int] = []
    for row in 0..<rows {
      for column in 0..<columns {
        let sampleX = min(width - 1, frame.x + column * frame.width / columns + frame.width / (columns * 2))
        let sampleY = min(height - 1, frame.y + row * frame.height / rows + frame.height / (rows * 2))
        let offset = (sampleY * width + sampleX) * 4
        let luminance =
          0.2126 * Double(pixels[offset]) + 0.7152 * Double(pixels[offset + 1])
          + 0.0722 * Double(pixels[offset + 2])
        values.append(Int(luminance.rounded()))
      }
    }
    return values
  }
  let perceptualSignature = signature(in: (0, 0, width, height))
  // A CarPlay capture's map is a third of the phone screenshot; the black margins around it fill
  // two thirds of a whole-screen grid with points that can never differ.
  let mapSignature = signature(in: sampledMapFrame)
  let textRequest = VNRecognizeTextRequest()
  textRequest.recognitionLevel = .fast
  try VNImageRequestHandler(cgImage: image).perform([textRequest])
  let recognizedText = (textRequest.results ?? []).compactMap {
    $0.topCandidates(1).first?.string
  }
  return Metrics(
    destinationRedRatio: Double(destinationRedCount) / Double(sampleCount),
    dominantRatio: Double(dominant) / Double(sampleCount),
    height: height,
    luminanceVariance: variance,
    nonBackgroundRatio: 1 - Double(nearBackgroundCount) / Double(sampleCount),
    path: path,
    mapLibrePuckRatio: Double(mapLibrePuckCount) / Double(markerSampleCount),
    perceptualSignature: perceptualSignature,
    mapSignature: mapSignature,
    quantizedColorCount: colors.count,
    recognizedText: recognizedText,
    originGreenRatio: Double(originGreenCount) / Double(sampleCount),
    routeBlueRatio: Double(routeBlueCount) / Double(sampleCount),
    vehicleMarkerFrameY: vehicleMarkerFrameY,
    vehicleMarkerRatio: Double(vehicleMarkerCount) / Double(markerSampleCount),
    width: width
  )
}

let encoder = JSONEncoder()
encoder.outputFormatting = [.prettyPrinted, .sortedKeys]
// Usage: analyze-navigation-png.swift [--map-frames frames.json] image.png...
// `frames.json` maps a capture's file name to its CarPlay map rectangle in pixels.
var arguments = Array(CommandLine.arguments.dropFirst())
var mapFrames: [String: MapFrame] = [:]
if arguments.first == "--map-frames", arguments.count >= 2 {
  mapFrames = try JSONDecoder().decode(
    [String: MapFrame].self, from: Data(contentsOf: URL(fileURLWithPath: arguments[1])))
  arguments.removeFirst(2)
}
let metrics = try arguments.map {
  try analyze(path: $0, mapFrame: mapFrames[URL(fileURLWithPath: $0).lastPathComponent])
}
FileHandle.standardOutput.write(try encoder.encode(metrics))
FileHandle.standardOutput.write(Data("\n".utf8))
