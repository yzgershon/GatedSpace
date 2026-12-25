import AppKit

// Finder supplies the two draggable icons and their localized labels. Their
// centers are at (130, 220) and (410, 220), measured from the upper left.
let output = URL(fileURLWithPath: ".cache/mac-installer", isDirectory: true)
try FileManager.default.createDirectory(at: output, withIntermediateDirectories: true)
let width = 540, height = 354
for scale in [1, 2] {
    guard let bitmap = NSBitmapImageRep(
        bitmapDataPlanes: nil, pixelsWide: width * scale, pixelsHigh: height * scale,
        bitsPerSample: 8, samplesPerPixel: 4, hasAlpha: true, isPlanar: false,
        colorSpaceName: .deviceRGB, bytesPerRow: 0, bitsPerPixel: 0
    ), let context = NSGraphicsContext(bitmapImageRep: bitmap) else {
        fatalError("Cannot render the installer layout")
    }
    NSGraphicsContext.saveGraphicsState()
    NSGraphicsContext.current = context
    context.cgContext.scaleBy(x: CGFloat(scale), y: CGFloat(scale))
    NSColor(white: 0.975, alpha: 1).setFill()
    NSBezierPath(rect: NSRect(x: 0, y: 0, width: width, height: height)).fill()

    func label(_ text: String, top: CGFloat, size: CGFloat, weight: NSFont.Weight,
               tracking: CGFloat, white: CGFloat) {
        let line = NSAttributedString(string: text, attributes: [
            .font: NSFont.systemFont(ofSize: size, weight: weight),
            .foregroundColor: NSColor(white: white, alpha: 1),
            .kern: tracking
        ])
        line.draw(at: NSPoint(x: ((CGFloat(width) - line.size().width) / 2).rounded(),
                              y: CGFloat(height) - top - line.size().height))
    }
    label("GatedSpace", top: 50, size: 32, weight: .bold, tracking: -1.1, white: 0.09)
    label("Drag GatedSpace into Applications.", top: 99, size: 15,
          weight: .regular, tracking: -0.15, white: 0.32)

    // Match the blue and rounded edges of the GatedSpace Finder icon.
    NSColor(srgbRed: 0.15, green: 0.24, blue: 0.78, alpha: 1).setStroke()
    let arrow = NSBezierPath()
    arrow.lineWidth = 5
    arrow.lineCapStyle = .round
    arrow.lineJoinStyle = .round
    let y = CGFloat(height - 220)
    arrow.move(to: NSPoint(x: 238, y: y))
    arrow.line(to: NSPoint(x: 301, y: y))
    arrow.move(to: NSPoint(x: 283, y: y + 18))
    arrow.line(to: NSPoint(x: 301, y: y))
    arrow.line(to: NSPoint(x: 283, y: y - 18))
    arrow.stroke()
    NSGraphicsContext.restoreGraphicsState()
    guard let png = bitmap.representation(using: .png, properties: [:]) else {
        fatalError("Cannot write the installer layout")
    }
    try png.write(to: output.appendingPathComponent("installer-\(scale)x.png"))
}
