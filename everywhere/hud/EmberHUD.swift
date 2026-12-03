// Ember HUD, docked. A band that sits against the window of whichever
// supported tool is in front (Codex, Antigravity), drawn from the feed in
// ../cli.mjs. It never takes a click, never takes focus, and is only on screen
// while that tool has a task to show.
//
// What it asks of the system: the frame of the frontmost app's window, which
// macOS gives any app without a permission. It does not read window titles or
// contents, and needs neither Accessibility nor Screen Recording.

import AppKit
import WebKit

private let bandHeight: CGFloat = 104
private let defaults = UserDefaults.standard

/// Where the band sits against the window it belongs to.
enum Dock: String, CaseIterable {
    case below, above, top, bottom

    var title: String {
        switch self {
        case .below: return "Below the window"
        case .above: return "Above the window"
        case .top: return "Inside, at the top"
        case .bottom: return "Inside, above the prompt"
        }
    }
}

// MARK: - The feed

/// The feed process: one line of JSON a second on its standard output.
final class Feed {
    private var process: Process?
    private var input: Pipe?
    private var buffer = Data()
    var onLine: ((Data) -> Void)?
    var onExit: (() -> Void)?

    func start(runtime: String, cli: String, arguments: [String]) {
        let p = Process()
        p.executableURL = URL(fileURLWithPath: runtime)
        p.arguments = [cli, "stream", "--follow-stdin"] + arguments
        let out = Pipe()
        let stdin = Pipe()
        p.standardOutput = out
        // Held open for as long as this app lives: the feed ends when it closes.
        p.standardInput = stdin
        p.standardError = FileHandle.nullDevice
        out.fileHandleForReading.readabilityHandler = { [weak self] handle in
            let chunk = handle.availableData
            guard !chunk.isEmpty else { return }
            DispatchQueue.main.async { self?.take(chunk) }
        }
        p.terminationHandler = { [weak self] _ in
            out.fileHandleForReading.readabilityHandler = nil
            DispatchQueue.main.async { self?.onExit?() }
        }
        do {
            try p.run()
            process = p
            input = stdin
        } catch {
            DispatchQueue.main.async { self.onExit?() }
        }
    }

    private func take(_ chunk: Data) {
        buffer.append(chunk)
        while let newline = buffer.firstIndex(of: 0x0A) {
            let line = buffer.subdata(in: buffer.startIndex..<newline)
            buffer.removeSubrange(buffer.startIndex...newline)
            if !line.isEmpty { onLine?(line) }
        }
    }

    func stop() {
        process?.terminationHandler = nil
        process?.terminate()
    }
}

// MARK: - The docked band

final class HUD: NSObject, NSApplicationDelegate, WKNavigationDelegate {
    private var panel: NSPanel!
    private var web: WKWebView!
    private var statusItem: NSStatusItem!
    private let feed = Feed()
    private var timer: Timer?

    /// The bands of the last line the feed sent: the apps each belongs to, and its parts as JSON.
    private var bands: [(apps: [String], json: String)] = []
    private var feedNote = "Starting"
    private var restarts = 0

    /// The app the band goes with.
    private var host: NSRunningApplication?
    private var isPageReady = false
    private var isShown = false
    private var shownJSON = ""
    private var lastWindow = CGRect.null
    private var stillFor = 0

    private var isEnabled: Bool {
        get { defaults.object(forKey: "enabled") == nil ? true : defaults.bool(forKey: "enabled") }
        set { defaults.set(newValue, forKey: "enabled") }
    }

    private var dock: Dock {
        get { Dock(rawValue: defaults.string(forKey: "dock") ?? "") ?? .below }
        set { defaults.set(newValue.rawValue, forKey: "dock") }
    }

    /// How far above the window's bottom edge the band sits when docked inside, above the prompt.
    private var inset: CGFloat {
        let set = defaults.double(forKey: "inset")
        return set > 0 ? CGFloat(set) : 150
    }

    func applicationDidFinishLaunching(_ notification: Notification) {
        buildPanel()
        buildStatusItem()
        startFeed()
        let t = Timer(timeInterval: 0.1, repeats: true) { [weak self] _ in self?.tick() }
        RunLoop.main.add(t, forMode: .common)
        timer = t
    }

    func applicationWillTerminate(_ notification: Notification) {
        feed.stop()
    }

    // MARK: Building

    private func buildPanel() {
        let frame = NSRect(x: 0, y: 0, width: 760, height: bandHeight)
        panel = NSPanel(contentRect: frame, styleMask: [.borderless, .nonactivatingPanel], backing: .buffered, defer: false)
        panel.isOpaque = false
        panel.backgroundColor = .clear
        panel.hasShadow = true
        panel.level = .floating
        // Every click goes to whatever is underneath: the band is only ever looked at.
        panel.ignoresMouseEvents = true
        panel.hidesOnDeactivate = false
        panel.isReleasedWhenClosed = false
        panel.collectionBehavior = [.canJoinAllSpaces, .fullScreenAuxiliary, .ignoresCycle]
        panel.alphaValue = 0

        let glass = NSVisualEffectView(frame: frame)
        glass.material = .popover
        glass.blendingMode = .behindWindow
        glass.state = .active
        glass.maskImage = HUD.roundedMask(radius: 20)
        glass.autoresizingMask = [.width, .height]

        web = WKWebView(frame: glass.bounds, configuration: WKWebViewConfiguration())
        web.setValue(false, forKey: "drawsBackground")
        web.autoresizingMask = [.width, .height]
        web.navigationDelegate = self
        glass.addSubview(web)
        panel.contentView = glass

        if let page = Bundle.main.url(forResource: "band", withExtension: "html") {
            web.loadFileURL(page, allowingReadAccessTo: page.deletingLastPathComponent())
        } else {
            feedNote = "band.html is missing from the app"
        }
    }

    /// A rounded rectangle that stretches: the shape the glass, and so the window's shadow, takes.
    private static func roundedMask(radius: CGFloat) -> NSImage {
        let edge = radius * 2 + 1
        let image = NSImage(size: NSSize(width: edge, height: edge), flipped: false) { rect in
            NSColor.black.setFill()
            NSBezierPath(roundedRect: rect, xRadius: radius, yRadius: radius).fill()
            return true
        }
        image.capInsets = NSEdgeInsets(top: radius, left: radius, bottom: radius, right: radius)
        image.resizingMode = .stretch
        return image
    }

    private func buildStatusItem() {
        statusItem = NSStatusBar.system.statusItem(withLength: NSStatusItem.squareLength)
        if let button = statusItem.button {
            let image = NSImage(systemSymbolName: "circle.dotted", accessibilityDescription: "Ember HUD")
            image?.isTemplate = true
            button.image = image
            if image == nil { button.title = "◔" }
        }
        refreshMenu()
    }

    private func refreshMenu() {
        let menu = NSMenu()
        let running = bands.count
        let head = NSMenuItem(title: running == 0 ? "Ember HUD: \(feedNote)" : "Ember HUD: \(running) task\(running == 1 ? "" : "s") to show", action: nil, keyEquivalent: "")
        head.isEnabled = false
        menu.addItem(head)
        menu.addItem(.separator())

        let show = NSMenuItem(title: "Show the band", action: #selector(toggleEnabled), keyEquivalent: "")
        show.target = self
        show.state = isEnabled ? .on : .off
        menu.addItem(show)

        let place = NSMenuItem(title: "Dock it", action: nil, keyEquivalent: "")
        let places = NSMenu()
        for option in Dock.allCases {
            let item = NSMenuItem(title: option.title, action: #selector(chooseDock(_:)), keyEquivalent: "")
            item.target = self
            item.representedObject = option.rawValue
            item.state = option == dock ? .on : .off
            places.addItem(item)
        }
        place.submenu = places
        menu.addItem(place)

        menu.addItem(.separator())
        let quit = NSMenuItem(title: "Quit Ember HUD", action: #selector(quit), keyEquivalent: "q")
        quit.target = self
        menu.addItem(quit)
        statusItem.menu = menu
    }

    @objc private func toggleEnabled() {
        isEnabled.toggle()
        if !isEnabled { conceal() }
        refreshMenu()
    }

    @objc private func chooseDock(_ sender: NSMenuItem) {
        if let raw = sender.representedObject as? String, let option = Dock(rawValue: raw) { dock = option }
        lastWindow = .null
        refreshMenu()
    }

    @objc private func quit() {
        NSApp.terminate(nil)
    }

    // MARK: The feed

    /// Node, or Bun: whichever is installed where a Mac usually keeps it.
    private func runtime() -> String? {
        let env = ProcessInfo.processInfo.environment
        let home = NSHomeDirectory()
        let places: [String?] = [
            env["EMBER_NODE"], defaults.string(forKey: "node"),
            "/opt/homebrew/bin/node", "/usr/local/bin/node", "\(home)/.volta/bin/node",
            "/opt/homebrew/bin/bun", "\(home)/.bun/bin/bun",
        ]
        return places.compactMap { $0 }.first { FileManager.default.isExecutableFile(atPath: $0) }
    }

    private func startFeed() {
        let env = ProcessInfo.processInfo.environment
        // The feed's scripts travel inside the app, so the app can be moved anywhere.
        guard let cli = env["EMBER_CLI"] ?? Bundle.main.resourceURL?.appendingPathComponent("everywhere/cli.mjs").path,
              FileManager.default.fileExists(atPath: cli) else {
            feedNote = "the feed script was not found"
            refreshMenu()
            return
        }
        guard let node = runtime() else {
            feedNote = "Node was not found"
            refreshMenu()
            return
        }
        feed.onLine = { [weak self] line in self?.take(line) }
        feed.onExit = { [weak self] in
            guard let self else { return }
            self.bands = []
            self.feedNote = "the feed stopped"
            self.refreshMenu()
            self.restarts += 1
            // A feed that keeps falling over is left alone, not restarted forever.
            guard self.restarts <= 5 else { return }
            DispatchQueue.main.asyncAfter(deadline: .now() + 3) { self.startFeed() }
        }
        var arguments: [String] = []
        if env["EMBER_DEMO"] != nil { arguments += ["--demo", "--anywhere"] }
        feed.start(runtime: node, cli: URL(fileURLWithPath: cli).standardizedFileURL.path, arguments: arguments)
    }

    private func take(_ line: Data) {
        guard let root = try? JSONSerialization.jsonObject(with: line) as? [String: Any],
              let list = root["bands"] as? [[String: Any]] else { return }
        let before = bands.count
        bands = list.compactMap { band in
            guard let parts = band["parts"],
                  let data = try? JSONSerialization.data(withJSONObject: parts),
                  let json = String(data: data, encoding: .utf8) else { return nil }
            return (apps: band["apps"] as? [String] ?? [], json: json)
        }
        feedNote = "nothing running"
        if bands.count != before { refreshMenu() }
    }

    // MARK: Following the window

    private func tick() {
        guard isEnabled, isPageReady,
              let app = hostApp(),
              let bundle = app.bundleIdentifier,
              let band = bands.first(where: { $0.apps.contains(bundle) || $0.apps.contains("*") }),
              let window = frontWindow(of: app.processIdentifier) else {
            conceal()
            lastWindow = .null
            return
        }
        // A window on the move takes the band off; it comes back once the window settles.
        if window != lastWindow {
            lastWindow = window
            stillFor = 0
            conceal(isQuick: true)
            return
        }
        stillFor += 1
        guard stillFor >= 2 else { return }
        let frame = dockFrame(for: window)
        if panel.frame != frame { panel.setFrame(frame, display: true) }
        if band.json != shownJSON {
            shownJSON = band.json
            web.evaluateJavaScript("ember.show(\(band.json))", completionHandler: nil)
        }
        reveal()
    }

    /// The app whose window the band goes with: the one in front. Something with no place in
    /// the Dock (Spotlight, a launcher, Universal Control) takes the keyboard without taking
    /// the screen, so while one of those is in front the band stays where it was.
    private func hostApp() -> NSRunningApplication? {
        if let front = NSWorkspace.shared.frontmostApplication, front.activationPolicy == .regular {
            host = front
        } else if host == nil || host?.isTerminated == true {
            host = topWindowOwner()
        }
        return host
    }

    /// The app that owns the frontmost ordinary window on screen.
    private func topWindowOwner() -> NSRunningApplication? {
        guard let list = CGWindowListCopyWindowInfo([.optionOnScreenOnly, .excludeDesktopElements], kCGNullWindowID) as? [[String: Any]] else { return nil }
        for info in list {
            guard (info[kCGWindowLayer as String] as? Int) == 0,
                  let pid = info[kCGWindowOwnerPID as String] as? pid_t,
                  let app = NSRunningApplication(processIdentifier: pid),
                  app.activationPolicy == .regular else { continue }
            return app
        }
        return nil
    }

    /// The frame of an app's frontmost ordinary window, in AppKit's coordinates.
    private func frontWindow(of pid: pid_t) -> CGRect? {
        guard let primary = NSScreen.screens.first,
              let list = CGWindowListCopyWindowInfo([.optionOnScreenOnly, .excludeDesktopElements], kCGNullWindowID) as? [[String: Any]] else { return nil }
        for info in list {
            guard (info[kCGWindowOwnerPID as String] as? pid_t) == pid,
                  (info[kCGWindowLayer as String] as? Int) == 0,
                  let bounds = info[kCGWindowBounds as String] as? [String: Any],
                  let rect = CGRect(dictionaryRepresentation: bounds as CFDictionary),
                  rect.width >= 420, rect.height >= 300 else { continue }
            // The window list counts down from the top of the primary screen.
            return CGRect(x: rect.minX, y: primary.frame.height - rect.maxY, width: rect.width, height: rect.height)
        }
        return nil
    }

    private func dockFrame(for window: CGRect) -> CGRect {
        let screen = NSScreen.screens.first { $0.frame.intersects(window) } ?? NSScreen.screens[0]
        let visible = screen.visibleFrame
        let gap: CGFloat = 8
        let width = min(max(window.width - 120, 440), 940)
        let x = min(max(window.midX - width / 2, visible.minX + 6), max(visible.minX + 6, visible.maxX - width - 6))
        let below = window.minY - bandHeight - gap
        let above = window.maxY + gap
        let hasRoomBelow = below >= visible.minY + 2
        let hasRoomAbove = above + bandHeight <= visible.maxY - 2
        // Under the title bar, where a full-height window leaves no room outside it.
        let insideTop = window.maxY - 64 - bandHeight
        let y: CGFloat
        switch dock {
        case .below: y = hasRoomBelow ? below : hasRoomAbove ? above : insideTop
        case .above: y = hasRoomAbove ? above : hasRoomBelow ? below : insideTop
        case .top: y = insideTop
        case .bottom: y = window.minY + inset
        }
        return CGRect(x: x.rounded(), y: y.rounded(), width: width.rounded(), height: bandHeight)
    }

    private func reveal() {
        guard !isShown else { return }
        isShown = true
        panel.orderFrontRegardless()
        NSAnimationContext.runAnimationGroup { context in
            context.duration = 0.22
            panel.animator().alphaValue = 1
        }
    }

    private func conceal(isQuick: Bool = false) {
        guard isShown else { return }
        isShown = false
        NSAnimationContext.runAnimationGroup({ context in
            context.duration = isQuick ? 0.08 : 0.18
            panel.animator().alphaValue = 0
        }, completionHandler: { [weak self] in
            guard let self, !self.isShown else { return }
            self.panel.orderOut(nil)
        })
    }

    // MARK: The page

    func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) {
        isPageReady = true
    }
}

// One copy at a time: a second launch leaves the first in place.
let bundleID = Bundle.main.bundleIdentifier ?? "dev.emberhud.docked"
if NSRunningApplication.runningApplications(withBundleIdentifier: bundleID).count > 1 {
    exit(0)
}

let application = NSApplication.shared
let hud = HUD()
application.delegate = hud
application.setActivationPolicy(.accessory)
application.run()
