// Renders a local HTML page or a web URL with WebKit to a PNG of an exact pixel size.
// Usage: swift render.swift <page.html|https://…> out.png WIDTH HEIGHT [SCALE] [WAIT_SECONDS]
// SCALE lays the page out at WIDTH/SCALE x HEIGHT/SCALE CSS pixels (2 = Retina).
// RENDER_PREP_JS (env) runs at document start, before the page's own scripts.
import AppKit
import WebKit

final class Renderer: NSObject, WKNavigationDelegate {
    let web: WKWebView
    let out: URL
    let pixels: CGSize
    let points: CGSize
    let wait: Double

    init(target: String, out: URL, pixels: CGSize, scale: Double, wait: Double) {
        self.out = out
        self.pixels = pixels
        self.points = CGSize(width: pixels.width / scale, height: pixels.height / scale)
        self.wait = wait
        let config = WKWebViewConfiguration()
        if let prep = ProcessInfo.processInfo.environment["RENDER_PREP_JS"], !prep.isEmpty {
            config.userContentController.addUserScript(
                WKUserScript(source: prep, injectionTime: .atDocumentStart, forMainFrameOnly: true))
        }
        web = WKWebView(frame: NSRect(origin: .zero, size: points), configuration: config)
        // RENDER_PAGE_ZOOM=1 lays a full-size page out inside the smaller view
        // (for canvases past WebKit's snapshot limit, captured at Retina scale).
        if ProcessInfo.processInfo.environment["RENDER_PAGE_ZOOM"] == "1" {
            web.pageZoom = 1 / scale
        }
        super.init()
        web.navigationDelegate = self
        if target.hasPrefix("http://") || target.hasPrefix("https://"), let url = URL(string: target) {
            web.load(URLRequest(url: url))
        } else {
            let page = URL(fileURLWithPath: target)
            web.loadFileURL(page, allowingReadAccessTo: page.deletingLastPathComponent().deletingLastPathComponent())
        }
    }

    func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) {
        // Wait for web fonts, images and network content to settle.
        DispatchQueue.main.asyncAfter(deadline: .now() + wait) {
            let config = WKSnapshotConfiguration()
            config.rect = CGRect(origin: .zero, size: self.points)
            config.snapshotWidth = NSNumber(value: Double(self.points.width))
            webView.takeSnapshot(with: config) { image, error in
                guard let image, let cg = image.cgImage(forProposedRect: nil, context: nil, hints: nil) else {
                    print("snapshot failed: \(String(describing: error))"); exit(1)
                }
                let w = Int(self.pixels.width), h = Int(self.pixels.height)
                guard let rep = NSBitmapImageRep(bitmapDataPlanes: nil, pixelsWide: w, pixelsHigh: h,
                                                 bitsPerSample: 8, samplesPerPixel: 4, hasAlpha: true, isPlanar: false,
                                                 colorSpaceName: .deviceRGB, bytesPerRow: 0, bitsPerPixel: 0),
                      let ctx = NSGraphicsContext(bitmapImageRep: rep) else { print("no bitmap context"); exit(1) }
                ctx.cgContext.interpolationQuality = .high
                ctx.cgContext.draw(cg, in: CGRect(x: 0, y: 0, width: w, height: h))
                ctx.flushGraphics()
                guard let png = rep.representation(using: .png, properties: [:]) else { exit(1) }
                try? png.write(to: self.out)
                print("saved \(self.out.lastPathComponent) \(w)x\(h) (source \(cg.width)x\(cg.height))")
                exit(0)
            }
        }
    }
}

let a = CommandLine.arguments
guard a.count >= 5, let w = Double(a[3]), let h = Double(a[4]) else {
    print("usage: render.swift page.html|URL out.png WIDTH HEIGHT [SCALE] [WAIT]"); exit(2)
}
let scale = a.count > 5 ? Double(a[5]) ?? 1 : 1
let wait = a.count > 6 ? Double(a[6]) ?? 2 : 2
let app = NSApplication.shared
let renderer = Renderer(target: a[1], out: URL(fileURLWithPath: a[2]), pixels: CGSize(width: w, height: h), scale: scale, wait: wait)
_ = renderer
app.run()
