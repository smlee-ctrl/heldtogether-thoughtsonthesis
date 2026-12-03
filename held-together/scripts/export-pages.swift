import PDFKit
import AppKit
let a = CommandLine.arguments
let doc = PDFDocument(url: URL(fileURLWithPath: a[1]))!
let out = a[2]; let scale = CGFloat(Double(a[3])!)
func render(_ p: PDFPage, _ rect: CGRect, _ name: String, _ s: CGFloat) {
  let w = Int(rect.width*s), h = Int(rect.height*s)
  let rep = NSBitmapImageRep(bitmapDataPlanes: nil, pixelsWide: w, pixelsHigh: h, bitsPerSample: 8, samplesPerPixel: 4, hasAlpha: true, isPlanar: false, colorSpaceName: .deviceRGB, bytesPerRow: 0, bitsPerPixel: 0)!
  let cg = NSGraphicsContext(bitmapImageRep: rep)!.cgContext
  cg.setFillColor(NSColor.white.cgColor); cg.fill(CGRect(x:0,y:0,width:w,height:h))
  cg.interpolationQuality = .high
  cg.scaleBy(x: s, y: s); cg.translateBy(x: -rect.origin.x, y: -rect.origin.y)
  p.draw(with: .mediaBox, to: cg)
  let d = rep.representation(using: .jpeg, properties: [.compressionFactor: 0.86])!
  try! d.write(to: URL(fileURLWithPath: out + "/" + name))
}
var idx = 0
for i in 0..<doc.pageCount {
  let p = doc.page(at: i)!
  let t = p.bounds(for: .trimBox)
  if t.width < 700 {
    render(p, t, String(format: "page-%02d.jpg", idx), scale); idx += 1
  } else {
    let hw = t.width/2
    render(p, CGRect(x: t.minX, y: t.minY, width: hw, height: t.height), String(format: "page-%02d.jpg", idx), scale); idx += 1
    render(p, CGRect(x: t.minX+hw, y: t.minY, width: hw, height: t.height), String(format: "page-%02d.jpg", idx), scale); idx += 1
  }
}
// thumbnails for contents/stamp
print("pages", idx)
