// Ember HUD, docked. A band that sits on the text box of whichever supported
// tool is in front (Codex, Antigravity), drawn from the feed in ../cli.mjs: the
// band's row on top, and a thin frame that wraps the text box beneath it. It
// never takes a click, never takes focus, and is only on screen while that tool
// has a task to show.
//
// What it asks of the system:
//   - the frame of the frontmost app's window, which macOS gives any app;
//   - with Accessibility allowed, where that window's text box is and whether
//     something is being typed in it. It reads roles, frames, class names, a
//     count of characters and where the caret is: never a title, a value or
//     anything else that is the user's.
// Without Accessibility it still works, placed by the window's frame alone.

import AppKit
import ApplicationServices
import WebKit

/// The height of the band's own row.
private let rowHeight: CGFloat = 100
private let defaults = UserDefaults.standard

/// Where the band sits against the window it belongs to.
enum Dock: String, CaseIterable {
    case textBox, below, above, top, bottom

    var title: String {
        switch self {
        case .textBox: return "On the text box"
        case .below: return "Below the window"
        case .above: return "Above the window"
        case .top: return "Inside, at the top"
        case .bottom: return "Inside, near the bottom"
        }
    }
}

// MARK: - The card

/// What a host says about its text box: the class names that mark it, how round its corners
/// are, and how far above the window's bottom edge its top usually is.
struct BoxHint: Equatable {
    var marks: [String] = []
    var radius: CGFloat = 14
    var lift: CGFloat = 124

    init() {}

    init(_ json: Any?) {
        guard let given = json as? [String: Any] else { return }
        marks = (given["marks"] as? [String] ?? []).filter { !$0.isEmpty }
        if let r = given["radius"] as? Double, r >= 0, r <= 60 { radius = CGFloat(r) }
        if let l = given["lift"] as? Double, l >= 40, l <= 600 { lift = CGFloat(l) }
    }
}

/// The card the band is drawn on: where it is, and the place cut out of it for the text box.
struct Card: Equatable {
    /// On screen, in AppKit's coordinates.
    var frame: CGRect
    /// The text box's place, measured from the card's bottom left corner.
    var hole: CGRect?
    var holeRadius: CGFloat = 0
    var radius: CGFloat = 20

    /// The band's row: the top of the card.
    var row: CGRect { CGRect(x: frame.minX, y: frame.maxY - rowHeight, width: frame.width, height: rowHeight) }

    /// The card's outline.
    func outline(at origin: CGPoint = .zero) -> CGPath {
        let rect = CGRect(origin: origin, size: frame.size)
        let r = max(0, min(radius, rect.width / 2, rect.height / 2))
        return CGPath(roundedRect: rect, cornerWidth: r, cornerHeight: r, transform: nil)
    }

    /// The outline with the text box's place inside it: filled even-odd, the place is left open.
    func shape(at origin: CGPoint = .zero) -> CGPath {
        let path = CGMutablePath()
        path.addPath(outline(at: origin))
        if let hole {
            let r = max(0, min(holeRadius, hole.width / 2, hole.height / 2))
            path.addRoundedRect(in: hole.offsetBy(dx: origin.x, dy: origin.y), cornerWidth: r, cornerHeight: r)
        }
        return path
    }
}

enum Layout {
    /// How far the card reaches round the text box, and the gap left between the two.
    static let wrap: CGFloat = 8
    static let moat: CGFloat = 3

    /// The card on a text box: the band's row above it, a thin frame around it. Both rectangles
    /// are in AppKit's coordinates.
    static func card(on box: CGRect, in window: CGRect, radius: CGFloat) -> Card? {
        guard box.width > 0, box.height > 0 else { return nil }
        let hole = box.insetBy(dx: -moat, dy: -moat)
        // The frame keeps inside the window: a text box near an edge is wrapped by less.
        let side = max(0, min(wrap, hole.minX - window.minX - 2, window.maxX - hole.maxX - 2))
        let floor = max(0, min(wrap, hole.minY - window.minY - 2))
        let frame = CGRect(x: hole.minX - side, y: hole.minY - floor, width: hole.width + side * 2, height: floor + hole.height + rowHeight)
        // A text box grown to fill its window leaves no room for the row, and a narrow one
        // leaves no room to say anything in.
        guard frame.maxY <= window.maxY - 30, frame.width >= 300 else { return nil }
        let holeRadius = max(0, min(radius + moat, hole.height / 2, hole.width / 2))
        return Card(
            frame: frame,
            hole: CGRect(x: side, y: floor, width: hole.width, height: hole.height),
            holeRadius: holeRadius,
            radius: holeRadius + max(side, floor))
    }

    /// The card placed by a window's frame alone. `lift` is how far above the window's bottom
    /// edge the card sits when it is inside, near the bottom.
    static func card(_ dock: Dock, against window: CGRect, visible: CGRect, lift: CGFloat) -> Card {
        let gap: CGFloat = 8
        let width = min(max(window.width - 120, 440), 940)
        let x = min(max(window.midX - width / 2, visible.minX + 6), max(visible.minX + 6, visible.maxX - width - 6))
        let below = window.minY - rowHeight - gap
        let above = window.maxY + gap
        let hasRoomBelow = below >= visible.minY + 2
        let hasRoomAbove = above + rowHeight <= visible.maxY - 2
        // Under the title bar, where a full-height window leaves no room outside it.
        let insideTop = window.maxY - 64 - rowHeight
        let insideBottom = min(window.minY + lift, insideTop)
        let y: CGFloat
        switch dock {
        case .below: y = hasRoomBelow ? below : hasRoomAbove ? above : insideTop
        case .above: y = hasRoomAbove ? above : hasRoomBelow ? below : insideTop
        case .top: y = insideTop
        case .bottom, .textBox: y = insideBottom
        }
        return Card(frame: CGRect(x: x.rounded(), y: y.rounded(), width: width.rounded(), height: rowHeight))
    }
}

// MARK: - Reading the text box

/// What is asked of another app's accessibility tree.
enum AX {
    static func value(_ element: AXUIElement, _ name: String) -> CFTypeRef? {
        var out: CFTypeRef?
        return AXUIElementCopyAttributeValue(element, name as CFString, &out) == .success ? out : nil
    }

    /// How long an app is given to answer a question. One that is busy for longer is asked again
    /// later: this app is never held up waiting on another.
    static func beBrief() {
        AXUIElementSetMessagingTimeout(AXUIElementCreateSystemWide(), 0.3)
    }

    /// Several attributes in one round trip. One the element does not have comes back as nil.
    static func values(_ element: AXUIElement, _ names: [String]) -> [CFTypeRef?] {
        answer(element, names).values
    }

    /// As `values`, and whether the app answered at all: one that is busy does not, and that is
    /// not the same as an element that has none of what was asked for.
    static func answer(_ element: AXUIElement, _ names: [String]) -> (values: [CFTypeRef?], isAnswered: Bool) {
        var out: CFArray?
        let none: [CFTypeRef?] = names.map { _ in nil }
        let status = AXUIElementCopyMultipleAttributeValues(element, names as CFArray, AXCopyMultipleAttributeOptions(rawValue: 0), &out)
        guard status == .success, let list = out as? [AnyObject], list.count == names.count else {
            return (none, status != .cannotComplete)
        }
        let values: [CFTypeRef?] = list.map { item in
            if item is NSNull { return nil }
            if CFGetTypeID(item) == AXValueGetTypeID(), AXValueGetType(item as! AXValue) == .axError { return nil }
            return item
        }
        return (values, true)
    }

    static func rect(_ value: CFTypeRef?) -> CGRect? {
        guard let value, CFGetTypeID(value) == AXValueGetTypeID() else { return nil }
        var rect = CGRect.zero
        return AXValueGetValue(value as! AXValue, .cgRect, &rect) ? rect : nil
    }

    static func range(_ value: CFTypeRef?) -> CFRange? {
        guard let value, CFGetTypeID(value) == AXValueGetTypeID() else { return nil }
        var range = CFRange()
        return AXValueGetValue(value as! AXValue, .cfRange, &range) ? range : nil
    }

    static func frame(_ element: AXUIElement) -> CGRect? { rect(value(element, "AXFrame")) }

    static func element(_ value: CFTypeRef?) -> AXUIElement? {
        guard let value, CFGetTypeID(value) == AXUIElementGetTypeID() else { return nil }
        return (value as! AXUIElement)
    }
}

/// Finds the text box in an app's front window and keeps hold of it. Every rectangle here is as
/// the accessibility tree gives it: counted down from the top of the primary screen.
final class TextBoxFinder {
    enum Sight: Equatable {
        /// The first look at this app is still under way.
        case pending
        /// It has been looked for, and there is none to be seen.
        case none
        case box(CGRect)
    }

    struct Found {
        let pid: pid_t
        /// The text itself is typed here.
        let input: AXUIElement
        /// The box drawn round it, which is what the band sits on.
        let box: AXUIElement
    }

    struct Search {
        var found: Found?
        var window: CGRect?
        var sawTextArea = false
        var visited = 0
        var how = "no text box seen"
        /// False where the app was too busy to answer: the look was cut short, and says nothing
        /// about whether there is a text box.
        var isAnswered = true

        /// A window with next to nothing in it: the look of a tree that has not been built yet.
        var isAsleep: Bool { found == nil && isAnswered && !sawTextArea && visited < 60 }
    }

    private let work = DispatchQueue(label: "dev.emberhud.textbox", qos: .userInitiated)
    private var found: Found?
    private var isLooking = false
    /// The app whose window has been looked through to the end, and the app last asked at all.
    private var looked: pid_t?
    private var tried: pid_t?
    private var lastLook = Date.distantPast
    /// A text box that was there a tick ago has gone: it is looked for again at once. That is
    /// done a few times running and no more, so one that keeps going is looked for at the
    /// ordinary pace and not in a loop.
    private var isUrgent = false
    private var urgentLeft = 3
    private var foundAt = Date.distantPast
    /// Goes up when the window changes, so a look begun in the last window is not kept.
    private var generation = 0
    private var wasWriting = false
    private var lastSeen: (pid: pid_t, frame: CGRect, at: Date)?
    private var woken = Set<pid_t>()

    /// Where the text box of an app's front window is, now.
    func sight(of pid: pid_t, hint: BoxHint, window: CGRect) -> Sight {
        if let held = found {
            if held.pid == pid, let frame = AX.frame(held.box), TextBoxFinder.isBox(frame, in: window) {
                lastSeen = (pid, frame, Date())
                if urgentLeft < 3, Date().timeIntervalSince(foundAt) > 2 { urgentLeft = 3 }
                return .box(frame)
            }
            lose()
        }
        look(pid: pid, hint: hint, window: window)
        // It was there a moment ago: an app that redraws its text box is given that moment to
        // hand over the new one, and the band holds still meanwhile. It holds still, too, for as
        // long as nothing has been looked at since: what is known is from before it went.
        if let seen = lastSeen, seen.pid == pid, TextBoxFinder.isBox(seen.frame, in: window),
           Date().timeIntervalSince(seen.at) < 0.9 || lastLook < seen.at {
            return .box(seen.frame)
        }
        return looked == pid ? .none : .pending
    }

    /// The text box that was held is no longer there.
    private func lose() {
        found = nil
        guard urgentLeft > 0 else { return }
        urgentLeft -= 1
        isUrgent = true
    }

    /// Another window is in front: what was found in the last one says nothing about this one,
    /// even where the two are the same size in the same place.
    func forget() {
        generation += 1
        found = nil
        lastSeen = nil
        looked = nil
        tried = nil
        isUrgent = false
        urgentLeft = 3
        wasWriting = false
    }

    /// Whether something is being written: the text box has the keyboard and is not empty.
    /// A count of characters and the caret's place are read, never the text.
    func isWriting() -> Bool {
        // Between one text box and the next that replaces it: as it was a moment ago.
        guard let held = found else { return wasWriting }
        let (got, isAnswered) = AX.answer(held.input, ["AXFocused", "AXNumberOfCharacters", "AXSelectedTextRange"])
        // Too busy to say: as it was a moment ago.
        guard isAnswered else { return wasWriting }
        guard let hasKeyboard = got[0] as? Bool else {
            // What was typed in is no longer there, though its surround is: an app that draws
            // its text box again leaves the old one behind. The new one is found at the next look.
            lose()
            return wasWriting
        }
        wasWriting = hasKeyboard && {
            // An empty rich text box counts one character: its own empty line.
            if let count = got[1] as? Int, count >= 2 { return true }
            if let caret = AX.range(got[2]), caret.location > 0 || caret.length > 0 { return true }
            return false
        }()
        return wasWriting
    }

    private func look(pid: pid_t, hint: BoxHint, window: CGRect) {
        guard !isLooking else { return }
        // A window with no text box in it is asked again, but not all the time. An app that was
        // too busy to answer is asked again sooner, and one whose text box has just gone (redrawn,
        // most often) sooner still: before the moment the band holds still for is up.
        let wait = isUrgent ? 0.3 : looked == pid ? 1.5 : tried == pid ? 0.4 : 0
        if Date().timeIntervalSince(lastLook) < wait { return }
        isLooking = true
        let begun = generation
        work.async { [weak self] in
            let result = TextBoxFinder.search(pid: pid, hint: hint, window: window)
            DispatchQueue.main.async {
                guard let self else { return }
                self.isLooking = false
                guard begun == self.generation else { return }
                self.isUrgent = false
                self.tried = pid
                self.lastLook = Date()
                if let hit = result.found {
                    self.found = hit
                    self.foundAt = Date()
                    self.looked = pid
                } else if result.isAnswered {
                    self.looked = pid
                    if result.isAsleep, !self.woken.contains(pid) {
                        self.woken.insert(pid)
                        TextBoxFinder.wake(pid)
                    }
                } else if self.looked == pid {
                    // Busy, which is not the same as having no text box: the band holds still
                    // until the app answers, and is not sent off to where a window without one
                    // would have it.
                    self.looked = nil
                }
            }
        }
    }

    /// An app built on Chromium keeps its accessibility tree unbuilt until something asks for
    /// it. Two ways of asking, neither of which changes anything else about the app: the switch
    /// Electron gives assistive tools, and a question about the app's role, which is how Apple
    /// has such tools make themselves known. The switch a screen reader throws
    /// (`AXEnhancedUserInterface`) is left alone: it also changes how the app behaves.
    static func wake(_ pid: pid_t) {
        let app = AXUIElementCreateApplication(pid)
        AXUIElementSetAttributeValue(app, "AXManualAccessibility" as CFString, kCFBooleanTrue)
        _ = AX.value(app, "AXRole")
    }

    // MARK: The look itself

    /// Things with nothing to type in inside them: not walked into.
    private static let closed: Set<String> = [
        "AXStaticText", "AXImage", "AXButton", "AXLink", "AXHeading", "AXCheckBox", "AXRadioButton",
        "AXPopUpButton", "AXMenuButton", "AXTextField", "AXComboBox", "AXSlider", "AXProgressIndicator",
        "AXListMarker", "AXTable", "AXOutline", "AXRow", "AXCell", "AXColumn", "AXMenuBar", "AXMenu",
    ]

    /// A frame a text box could have inside this window.
    private static func isInput(_ frame: CGRect, in window: CGRect) -> Bool {
        frame.width >= 220 && frame.height >= 16 && frame.height <= window.height * 0.5 && window.insetBy(dx: -2, dy: -2).contains(frame)
    }

    /// A frame the box round one could have: no smaller than what is typed in.
    static func isBox(_ frame: CGRect, in window: CGRect) -> Bool {
        frame.width >= 220 && frame.height >= 16 && window.insetBy(dx: -2, dy: -2).contains(frame)
    }

    private static func isSame(_ a: CGRect, _ b: CGRect) -> Bool {
        abs(a.minX - b.minX) < 2 && abs(a.minY - b.minY) < 2 && abs(a.width - b.width) < 2 && abs(a.height - b.height) < 2
    }

    /// Whether `outer` is still the text box's own surround, and not the pane it sits in.
    private static func hugs(_ outer: CGRect, _ inner: CGRect, in window: CGRect) -> Bool {
        outer.width <= inner.width + 240 && outer.height <= inner.height + 360 && window.insetBy(dx: -2, dy: -2).contains(outer)
    }

    /// Walk the front window for its text box. With marks, it is the text area that sits inside
    /// something of a marked class; without, the lowest wide text area on the window.
    static func search(pid: pid_t, hint: BoxHint, window given: CGRect?) -> Search {
        var result = Search()
        let app = AXUIElementCreateApplication(pid)
        let windows = AX.answer(app, ["AXFocusedWindow", "AXMainWindow", "AXWindows"])
        result.isAnswered = windows.isAnswered
        let open = [AX.element(windows.values[0]), AX.element(windows.values[1])].compactMap { $0 } + (windows.values[2] as? [AXUIElement] ?? [])
        // Of an app's windows, the one the band is following: the one with the keyboard, unless a
        // panel or a sheet has it, when it is the one whose frame is the frame being followed.
        let followed = given.flatMap { want in open.first { window in AX.frame(window).map { isSame($0, want) } ?? false } }
        guard let root = followed ?? open.first, let window = given ?? AX.frame(root) else { return result }
        result.window = window

        var parents: [AXUIElement: AXUIElement] = [:]
        var stack: [AXUIElement] = [root]
        var best: (input: AXUIElement, frame: CGRect, score: CGFloat)?
        let deadline = Date().addingTimeInterval(0.7)
        // The last child is looked at first: a text box is usually the last thing in its window.
        while let element = stack.popLast(), result.visited < 9000, Date() < deadline {
            result.visited += 1
            let (got, isAnswered) = AX.answer(element, ["AXRole", "AXFrame", "AXChildren"])
            guard isAnswered else {
                result.isAnswered = false
                return result
            }
            let role = got[0] as? String ?? ""
            let frame = AX.rect(got[1])
            if role == "AXTextArea" {
                result.sawTextArea = true
                guard let frame, isInput(frame, in: window) else { continue }
                if !hint.marks.isEmpty, let hit = marked(round: element, frame: frame, parents: parents, marks: hint.marks, window: window) {
                    result.found = Found(pid: pid, input: element, box: hit.box)
                    result.how = "inside a \(hit.mark)"
                    return result
                }
                let score = frame.maxY + min(frame.width, 1000) * 0.05
                if best == nil || score > best!.score { best = (element, frame, score) }
                continue
            }
            if closed.contains(role) { continue }
            if let frame, !CFEqual(element, root), frame.width < 200 || frame.height < 16 || !frame.intersects(window) { continue }
            guard let children = got[2] as? [AXUIElement] else { continue }
            for child in children { parents[child] = element }
            stack.append(contentsOf: children)
        }
        // A tool that renames its classes is not lost: its text box is still the text area at the
        // foot of its window. Higher up, an unmarked one is more likely a form than the text box.
        let isLow = { (frame: CGRect) in frame.maxY >= window.maxY - window.height / 3 }
        if let best, hint.marks.isEmpty || isLow(best.frame) {
            let box = surround(of: best.input, frame: best.frame, parents: parents, window: window)
            result.found = Found(pid: pid, input: best.input, box: box)
            result.how = hint.marks.isEmpty ? "the lowest text area in the window" : "the lowest text area in the window, none of the marks being on it"
        }
        return result
    }

    /// The outermost thing round a text area that carries one of the marks.
    private static func marked(round input: AXUIElement, frame: CGRect, parents: [AXUIElement: AXUIElement], marks: [String], window: CGRect) -> (box: AXUIElement, mark: String)? {
        var chosen: (box: AXUIElement, mark: String)?
        var node = input
        for _ in 0..<12 {
            guard let parent = parents[node] else { break }
            let got = AX.values(parent, ["AXFrame", "AXDOMClassList"])
            guard let outer = AX.rect(got[0]), hugs(outer, frame, in: window) else { break }
            if let classes = got[1] as? [String], let mark = marks.first(where: { mark in classes.contains { $0.contains(mark) } }) {
                chosen = (parent, mark)
            }
            node = parent
        }
        return chosen
    }

    /// The box drawn round a text area: the nearest thing about it that is larger both ways.
    private static func surround(of input: AXUIElement, frame: CGRect, parents: [AXUIElement: AXUIElement], window: CGRect) -> AXUIElement {
        var node = input
        for _ in 0..<12 {
            guard let parent = parents[node], let outer = AX.frame(parent), hugs(outer, frame, in: window) else { break }
            if outer.width >= frame.width + 8, outer.height >= frame.height + 8 { return parent }
            node = parent
        }
        return input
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

// MARK: - What the card is drawn with

/// The card's edge: a hairline along its outline and round the text box's place, and a
/// brighter line where its top catches the light.
final class EdgeView: NSView {
    var card: Card? { didSet { needsDisplay = true } }

    override var isOpaque: Bool { false }
    override func hitTest(_ point: NSPoint) -> NSView? { nil }
    override func viewDidChangeEffectiveAppearance() { needsDisplay = true }

    override func draw(_ dirtyRect: NSRect) {
        guard let card, let context = NSGraphicsContext.current?.cgContext else { return }
        let isDark = effectiveAppearance.bestMatch(from: [.darkAqua, .aqua]) == .darkAqua
        let shape = card.shape()
        context.saveGState()
        // Drawn twice as wide and clipped to the card, so the line lies wholly inside it.
        context.addPath(shape)
        context.clip(using: .evenOdd)
        context.setLineWidth(2)
        context.addPath(shape)
        context.setStrokeColor((isDark ? NSColor(white: 1, alpha: 0.14) : NSColor(white: 0, alpha: 0.13)).cgColor)
        context.strokePath()
        let lit = card.radius + 2
        context.clip(to: CGRect(x: 0, y: bounds.height - lit, width: bounds.width, height: lit))
        context.addPath(card.outline())
        context.setStrokeColor(NSColor(white: 1, alpha: isDark ? 0.16 : 0.75).cgColor)
        context.strokePath()
        context.restoreGState()
    }
}

/// The card's shadow, kept to the outside of it: none of it falls on the text box.
final class ShadeView: NSView {
    private let caster = CALayer()
    private let outside = CAShapeLayer()

    override init(frame: NSRect) {
        super.init(frame: frame)
        wantsLayer = true
        caster.shadowColor = NSColor.black.cgColor
        caster.shadowOpacity = 0.3
        caster.shadowRadius = 13
        caster.shadowOffset = CGSize(width: 0, height: -4)
        outside.fillRule = .evenOdd
        layer?.addSublayer(caster)
        layer?.mask = outside
    }

    required init?(coder: NSCoder) { nil }

    override func hitTest(_ point: NSPoint) -> NSView? { nil }

    func cast(_ card: Card, at origin: CGPoint) {
        CATransaction.begin()
        CATransaction.setDisableActions(true)
        caster.frame = bounds
        caster.shadowPath = card.outline(at: origin)
        let around = CGMutablePath()
        around.addRect(bounds)
        around.addPath(card.outline(at: origin))
        outside.frame = bounds
        outside.path = around
        CATransaction.commit()
    }
}

/// How much of the band is on screen.
enum Presence {
    case hidden, faint, shown

    var alpha: CGFloat {
        switch self {
        case .hidden: return 0
        case .faint: return 0.07
        case .shown: return 1
        }
    }
}

// MARK: - The docked band

final class HUD: NSObject, NSApplicationDelegate, WKNavigationDelegate {
    /// Room round the card, inside its window, for the card's shadow.
    private static let margin: CGFloat = 32

    private var panel: NSPanel!
    private var shade: ShadeView!
    private var glass: NSVisualEffectView!
    private var web: WKWebView!
    private var edge: EdgeView!
    private var statusItem: NSStatusItem!
    private let feed = Feed()
    private let finder = TextBoxFinder()
    private var timer: Timer?

    /// The bands of the last line the feed sent: the apps each belongs to, its parts as JSON,
    /// and what its host says about its text box.
    private var bands: [(apps: [String], json: String, hint: BoxHint)] = []
    private var feedNote = "Starting"
    private var restarts = 0

    /// The app the band goes with.
    private var host: NSRunningApplication?
    private var isPageReady = false
    private var presence = Presence.hidden
    private var shownJSON = ""
    private var shownCard: Card?
    private var lastWindow = CGRect.null
    private var lastWindowID = 0
    private var lastHost: pid_t = 0
    private var stillFor = 0
    private var pointedFor = 0
    private var ticks = 0
    private var isTrusted = AXIsProcessTrusted()

    private var isEnabled: Bool {
        get { defaults.object(forKey: "enabled") == nil ? true : defaults.bool(forKey: "enabled") }
        set { defaults.set(newValue, forKey: "enabled") }
    }

    private var dock: Dock {
        get { Dock(rawValue: defaults.string(forKey: "dock") ?? "") ?? .textBox }
        set { defaults.set(newValue.rawValue, forKey: "dock") }
    }

    /// Whether the band goes out of the way while something is being typed.
    private var stepsAside: Bool {
        get { defaults.object(forKey: "aside") == nil ? true : defaults.bool(forKey: "aside") }
        set { defaults.set(newValue, forKey: "aside") }
    }

    /// "light" or "dark" where the band's look is pinned; anything else follows the system.
    /// A tool that is always dark on a Mac that is set light is the reason to pin it.
    private var look: String {
        get { ProcessInfo.processInfo.environment["EMBER_LOOK"] ?? defaults.string(forKey: "look") ?? "" }
        set { defaults.set(newValue, forKey: "look") }
    }

    private func applyLook() {
        switch look {
        case "light": NSApp.appearance = NSAppearance(named: .aqua)
        case "dark": NSApp.appearance = NSAppearance(named: .darkAqua)
        default: NSApp.appearance = nil
        }
    }

    /// How far above the window's bottom edge the band sits when it is placed by the window
    /// alone, where that has been set by hand.
    private var inset: CGFloat? {
        let set = defaults.double(forKey: "inset")
        return set > 0 ? CGFloat(set) : nil
    }

    func applicationDidFinishLaunching(_ notification: Notification) {
        AX.beBrief()
        applyLook()
        buildPanel()
        buildStatusItem()
        startFeed()
        // Asked once, the first time: where the text box is cannot be known without it.
        if dock == .textBox, !isTrusted, !defaults.bool(forKey: "asked") { askForAccessibility() }
        let t = Timer(timeInterval: 0.1, repeats: true) { [weak self] _ in self?.tick() }
        RunLoop.main.add(t, forMode: .common)
        timer = t
    }

    func applicationWillTerminate(_ notification: Notification) {
        feed.stop()
    }

    // MARK: Building

    private func buildPanel() {
        let card = Card(frame: CGRect(x: 0, y: 0, width: 760, height: rowHeight))
        let frame = card.frame.insetBy(dx: -HUD.margin, dy: -HUD.margin)
        panel = NSPanel(contentRect: frame, styleMask: [.borderless, .nonactivatingPanel], backing: .buffered, defer: false)
        panel.isOpaque = false
        panel.backgroundColor = .clear
        // The card casts its own shadow: the system's would fall on the text box as well.
        panel.hasShadow = false
        panel.level = .floating
        // Every click goes to whatever is underneath: the band is only ever looked at.
        panel.ignoresMouseEvents = true
        panel.hidesOnDeactivate = false
        panel.isReleasedWhenClosed = false
        panel.collectionBehavior = [.canJoinAllSpaces, .fullScreenAuxiliary, .ignoresCycle]
        panel.alphaValue = 0

        let content = NSView(frame: NSRect(origin: .zero, size: frame.size))
        shade = ShadeView(frame: content.bounds)
        shade.autoresizingMask = [.width, .height]
        content.addSubview(shade)

        glass = NSVisualEffectView(frame: .zero)
        glass.material = .popover
        glass.blendingMode = .behindWindow
        glass.state = .active
        content.addSubview(glass)

        web = WKWebView(frame: .zero, configuration: WKWebViewConfiguration())
        web.setValue(false, forKey: "drawsBackground")
        web.navigationDelegate = self
        glass.addSubview(web)

        edge = EdgeView(frame: .zero)
        content.addSubview(edge)
        panel.contentView = content
        place(card)

        if let page = Bundle.main.url(forResource: "band", withExtension: "html") {
            web.loadFileURL(page, allowingReadAccessTo: page.deletingLastPathComponent())
        } else {
            feedNote = "band.html is missing from the app"
        }
    }

    /// The card's shape as the glass takes it: the text box's place is left clear.
    private static func mask(for card: Card) -> NSImage {
        NSImage(size: card.frame.size, flipped: false) { _ in
            guard let context = NSGraphicsContext.current?.cgContext else { return false }
            context.addPath(card.shape())
            context.setFillColor(NSColor.black.cgColor)
            context.fillPath(using: .evenOdd)
            return true
        }
    }

    /// Put the window, and everything the card is drawn with, where the card is.
    private func place(_ card: Card) {
        guard card != shownCard else { return }
        shownCard = card
        let margin = HUD.margin
        panel.setFrame(card.frame.insetBy(dx: -margin, dy: -margin), display: false)
        let local = CGRect(x: margin, y: margin, width: card.frame.width, height: card.frame.height)
        shade.cast(card, at: local.origin)
        glass.frame = local
        glass.maskImage = HUD.mask(for: card)
        web.frame = CGRect(x: 0, y: local.height - rowHeight, width: local.width, height: rowHeight)
        edge.frame = local
        edge.card = card
        panel.displayIfNeeded()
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

        let looks = NSMenuItem(title: "Looks", action: nil, keyEquivalent: "")
        let lookMenu = NSMenu()
        for (title, value) in [("Like the system", ""), ("Light", "light"), ("Dark", "dark")] {
            let item = NSMenuItem(title: title, action: #selector(chooseLook(_:)), keyEquivalent: "")
            item.target = self
            item.representedObject = value
            item.state = (look == "light" || look == "dark" ? look : "") == value ? .on : .off
            lookMenu.addItem(item)
        }
        looks.submenu = lookMenu
        menu.addItem(looks)

        if dock == .textBox {
            if isTrusted {
                let aside = NSMenuItem(title: "Step aside while I type", action: #selector(toggleAside), keyEquivalent: "")
                aside.target = self
                aside.state = stepsAside ? .on : .off
                menu.addItem(aside)
            } else {
                let ask = NSMenuItem(title: "Allow Accessibility, to find the text box…", action: #selector(askForAccessibility), keyEquivalent: "")
                ask.target = self
                menu.addItem(ask)
            }
        }

        menu.addItem(.separator())
        let quit = NSMenuItem(title: "Quit Ember HUD", action: #selector(quit), keyEquivalent: "q")
        quit.target = self
        menu.addItem(quit)
        statusItem.menu = menu
    }

    @objc private func toggleEnabled() {
        isEnabled.toggle()
        if !isEnabled { present(.hidden) }
        refreshMenu()
    }

    @objc private func toggleAside() {
        stepsAside.toggle()
        refreshMenu()
    }

    @objc private func chooseLook(_ sender: NSMenuItem) {
        look = sender.representedObject as? String ?? ""
        applyLook()
        refreshMenu()
    }

    @objc private func chooseDock(_ sender: NSMenuItem) {
        if let raw = sender.representedObject as? String, let option = Dock(rawValue: raw) { dock = option }
        lastWindow = .null
        refreshMenu()
    }

    /// The system asks the first time. After that the way in is its own settings, opened here.
    @objc private func askForAccessibility() {
        let hasAsked = defaults.bool(forKey: "asked")
        defaults.set(true, forKey: "asked")
        let options = [kAXTrustedCheckOptionPrompt.takeUnretainedValue() as String: true] as CFDictionary
        guard !AXIsProcessTrustedWithOptions(options), hasAsked,
              let settings = URL(string: "x-apple.systempreferences:com.apple.preference.security?Privacy_Accessibility") else { return }
        NSWorkspace.shared.open(settings)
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
        // Made-up tasks: over whichever window is in front, or (EMBER_DEMO=hosts) only over the
        // tools they are made up for, found there as a real task's band would be.
        var arguments: [String] = []
        if let demo = env["EMBER_DEMO"] { arguments += demo == "hosts" ? ["--demo"] : ["--demo", "--anywhere"] }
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
            return (apps: band["apps"] as? [String] ?? [], json: json, hint: BoxHint(band["box"]))
        }
        feedNote = "nothing running"
        if bands.count != before { refreshMenu() }
    }

    // MARK: Following the window

    private func tick() {
        ticks += 1
        if ticks % 10 == 0 {
            let trusted = AXIsProcessTrusted()
            if trusted != isTrusted {
                isTrusted = trusted
                refreshMenu()
            }
        }
        guard isEnabled, isPageReady,
              let app = hostApp(),
              let band = bands.first(where: { $0.apps.contains(app.bundleIdentifier ?? "") || $0.apps.contains("*") }),
              let window = frontWindow(of: app.processIdentifier) else {
            present(.hidden)
            lastWindow = .null
            return
        }
        // A window on the move takes the band off; it comes back once the window settles. So
        // does a change of window or of app: the band of one is never left lying on another.
        let isAnother = window.id != lastWindowID || app.processIdentifier != lastHost
        if isAnother || window.frame != lastWindow {
            if isAnother { finder.forget() }
            lastWindow = window.frame
            lastWindowID = window.id
            lastHost = app.processIdentifier
            stillFor = 0
            present(.hidden, isQuick: true)
            return
        }
        stillFor += 1
        guard stillFor >= 2 else { return }

        let onScreen = flipped(window.frame)
        var card: Card?
        var isWriting = false
        if dock == .textBox, isTrusted {
            switch finder.sight(of: app.processIdentifier, hint: band.hint, window: window.frame) {
            case .pending:
                // The first look takes a moment: better no band for that moment than one that jumps.
                return
            case .box(let box):
                card = Layout.card(on: flipped(box), in: onScreen, radius: band.hint.radius)
                isWriting = card != nil && stepsAside && finder.isWriting()
            case .none:
                break
            }
        }
        let placed = card ?? Layout.card(dock, against: onScreen, visible: visibleFrame(around: onScreen), lift: inset ?? band.hint.lift + 10)
        place(placed)
        if band.json != shownJSON {
            shownJSON = band.json
            web.evaluateJavaScript("ember.show(\(band.json))", completionHandler: nil)
        }
        // Pointed at for a moment, a band that lies over the app fades to let what is under it
        // be read. A pointer only passing through on its way to the text box does not count.
        let isPointedAt = placed.frame.intersects(onScreen) && placed.row.insetBy(dx: -2, dy: -2).contains(NSEvent.mouseLocation)
        pointedFor = isPointedAt ? pointedFor + 1 : 0
        present(isWriting ? .hidden : pointedFor >= 4 ? .faint : .shown)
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

    /// An app's frontmost ordinary window: the number the system knows it by, and its frame as
    /// the window list gives it, counted down from the top of the primary screen, which is how
    /// the accessibility tree counts too.
    private func frontWindow(of pid: pid_t) -> (frame: CGRect, id: Int)? {
        guard let list = CGWindowListCopyWindowInfo([.optionOnScreenOnly, .excludeDesktopElements], kCGNullWindowID) as? [[String: Any]] else { return nil }
        for info in list {
            guard (info[kCGWindowOwnerPID as String] as? pid_t) == pid,
                  (info[kCGWindowLayer as String] as? Int) == 0,
                  let bounds = info[kCGWindowBounds as String] as? [String: Any],
                  let rect = CGRect(dictionaryRepresentation: bounds as CFDictionary),
                  rect.width >= 420, rect.height >= 300 else { continue }
            return (rect, info[kCGWindowNumber as String] as? Int ?? 0)
        }
        return nil
    }

    private func visibleFrame(around window: CGRect) -> CGRect {
        (NSScreen.screens.first { $0.frame.intersects(window) } ?? NSScreen.screens[0]).visibleFrame
    }

    private func present(_ next: Presence, isQuick: Bool = false) {
        guard next != presence else { return }
        if presence == .hidden { panel.orderFrontRegardless() }
        presence = next
        NSAnimationContext.runAnimationGroup({ context in
            context.duration = isQuick ? 0.08 : next == .shown ? 0.22 : 0.16
            panel.animator().alphaValue = next.alpha
        }, completionHandler: { [weak self] in
            guard let self, self.presence == .hidden else { return }
            self.panel.orderOut(nil)
        })
    }

    // MARK: The page

    func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) {
        isPageReady = true
    }
}

/// From a rectangle counted down from the top of the primary screen to AppKit's, counted up
/// from its bottom, and back again.
func flipped(_ rect: CGRect) -> CGRect {
    guard let primary = NSScreen.screens.first else { return rect }
    return CGRect(x: rect.minX, y: primary.frame.height - rect.maxY, width: rect.width, height: rect.height)
}

// MARK: - Asked from a terminal

private func numbers(_ rect: CGRect) -> [Int] { [Int(rect.minX), Int(rect.minY), Int(rect.width), Int(rect.height)] }

private func rectangle(_ value: Any?) -> CGRect? {
    guard let n = value as? [Double], n.count == 4 else { return nil }
    return CGRect(x: n[0], y: n[1], width: n[2], height: n[3])
}

/// `--layout '<json>'`: where the card goes for a window and a text box, in AppKit's
/// coordinates. For the tests, and for anyone working out why a band is where it is.
private func layout(_ json: String) -> Int32 {
    guard let given = try? JSONSerialization.jsonObject(with: Data(json.utf8)) as? [String: Any],
          let window = rectangle(given["window"]) else {
        FileHandle.standardError.write(Data("--layout needs {\"window\":[x,y,w,h]} and, to sit on a text box, \"box\":[x,y,w,h]\n".utf8))
        return 2
    }
    let dock = Dock(rawValue: given["dock"] as? String ?? "") ?? .textBox
    let hint = BoxHint(given)
    var card: Card?
    if dock == .textBox, let box = rectangle(given["box"]) { card = Layout.card(on: box, in: window, radius: hint.radius) }
    let placed = card ?? Layout.card(dock, against: window, visible: rectangle(given["visible"]) ?? window, lift: hint.lift + 10)
    var out: [String: Any] = ["frame": numbers(placed.frame), "radius": Double(placed.radius), "onTextBox": card != nil]
    if let hole = placed.hole {
        out["hole"] = numbers(hole)
        out["holeRadius"] = Double(placed.holeRadius)
    }
    guard let data = try? JSONSerialization.data(withJSONObject: out, options: [.sortedKeys]), let text = String(data: data, encoding: .utf8) else { return 1 }
    print(text)
    return 0
}

/// `--where [pid]`: where the text box of an app's front window is found, in numbers only.
private func whereabouts(_ arguments: [String]) -> Int32 {
    let isTrusted = AXIsProcessTrusted()
    print("accessibility allowed:", isTrusted)
    guard isTrusted else { return 1 }
    let named = arguments.drop { $0 != "--where" }.dropFirst().first.flatMap { Int32($0) }
    guard let pid = named ?? NSWorkspace.shared.frontmostApplication?.processIdentifier else { return 1 }
    var hint = BoxHint()
    if let i = arguments.firstIndex(of: "--marks"), arguments.count > i + 1 { hint.marks = arguments[i + 1].split(separator: ",").map(String.init) }
    AX.beBrief()
    let started = Date()
    var result = TextBoxFinder.search(pid: pid, hint: hint, window: nil)
    print("looked at \(result.visited) elements in \(Int(Date().timeIntervalSince(started) * 1000)) ms")
    if !result.isAnswered {
        print("the app was too busy to answer: ask again")
        return 1
    }
    if result.isAsleep {
        // As the docked app does: ask for the tree, and look again once it has had time to be built.
        TextBoxFinder.wake(pid)
        Thread.sleep(forTimeInterval: 1.5)
        result = TextBoxFinder.search(pid: pid, hint: hint, window: nil)
        print("asked the app for its accessibility tree: \(result.visited) elements now")
    }
    guard let window = result.window else {
        print("window: none")
        return 1
    }
    print("window:", numbers(window))
    guard let found = result.found, let box = AX.frame(found.box), let input = AX.frame(found.input) else {
        print("text box: none (\(result.how))")
        return 1
    }
    print("text box:", numbers(box), "| typed in:", numbers(input), "| found:", result.how)
    if let card = Layout.card(on: flipped(box), in: flipped(window), radius: hint.radius) {
        print("card:", numbers(flipped(card.frame)), "| wraps the text box by", Int(card.hole?.minX ?? 0), "at the sides and", Int(card.hole?.minY ?? 0), "underneath")
    } else {
        print("card: no room on this text box")
    }
    return 0
}

let arguments = CommandLine.arguments
if let i = arguments.firstIndex(of: "--layout") {
    exit(layout(arguments.count > i + 1 ? arguments[i + 1] : ""))
}
if arguments.contains("--where") {
    exit(whereabouts(arguments))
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
