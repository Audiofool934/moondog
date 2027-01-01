import SwiftUI
import UIKit

// The composer: the edge of a giant record, as on the desktop (app/renderer/record-edge.mjs). The words stand on the
// smooth band between its grooves and follow the record's curve. Nothing here moves by itself.

/// The curve, for a composer this wide. `bend` is where a point of the flat composer lies on it, and `flatten` the way back.
struct EdgeArc: Equatable {
  var width: CGFloat
  /// How far outside the composer's band this one lies, on the same record.
  var out: CGFloat = 0
  /// The desktop's record is 2600 points to the band; a phone is narrower, so its record is smaller and bends as much.
  var radius: CGFloat { max(900, width * 2.3) + out }
  /// How far the band's ends hang below its middle.
  var sag: CGFloat { drop(at: 0) }

  func drop(at x: CGFloat) -> CGFloat { bend(CGPoint(x: x, y: 0)).point.y }

  func bend(_ flat: CGPoint) -> (point: CGPoint, turn: CGFloat) {
    let r = radius - flat.y, turn = (flat.x - width / 2) / r
    return (CGPoint(x: width / 2 + r * sin(turn), y: radius - r * cos(turn)), turn)
  }

  func flatten(_ point: CGPoint) -> CGPoint {
    let across = point.x - width / 2, down = radius - point.y
    let r = hypot(across, down)
    return CGPoint(x: width / 2 + atan2(across, down) * r, y: radius - r)
  }
}

extension View {
  /// Puts something `x` points along a composer of this curve onto the curve, turned as the words beside it are.
  func onEdge(_ arc: EdgeArc, x: CGFloat) -> some View {
    let place = arc.bend(CGPoint(x: x, y: 0))
    return rotationEffect(.radians(place.turn)).offset(y: place.point.y)
  }
}

// MARK: The grooves

/// The record's grooves over and under the band, seen on the same old picture tube as the record above: pieces of them
/// are missing, a beam draws them in fine lines a little out of true, and light spreads round them.
struct EdgeGrooves: UIViewRepresentable {
  /// How far the drawing reaches over the outermost band.
  static let reach: CGFloat = 32
  /// From the composer's band to the song's, with the grooves between them.
  static let between: CGFloat = 19

  var arc: EdgeArc
  /// The band's own height, for the words.
  var band: CGFloat
  /// The height of the song's band outside it, and whether a song is on it.
  var song: CGFloat
  var playing: Bool
  /// The playing cover's colours, of which the lines take a trace.
  var tint: [SIMD3<Float>]?
  var dark: Bool

  /// From the drawing's top to the composer's band. The same with a song and without, so the grooves there stay put.
  static func over(song: CGFloat) -> CGFloat { reach + between + song }

  func makeUIView(context: Context) -> GroovesView {
    let view = GroovesView()
    view.isOpaque = false
    view.backgroundColor = .clear
    view.isUserInteractionEnabled = false
    // From the top, whatever its height. The layer's own gravity is upside down here, so it is left to this.
    view.contentMode = .top
    return view
  }

  func updateUIView(_ view: GroovesView, context: Context) {
    view.edge = GroovesView.Edge(arc: arc, band: band, top: Self.over(song: song), song: playing ? song : nil, tint: tint, dark: dark)
  }
}

final class GroovesView: UIView {
  struct Edge: Equatable {
    var arc: EdgeArc
    var band: CGFloat
    /// Where the composer's band begins in the drawing.
    var top: CGFloat
    /// The song's band, while there is a song.
    var song: CGFloat?
    var tint: [SIMD3<Float>]?
    var dark: Bool
    /// How far the rim has moved out for the song.
    var lift: CGFloat { song.map { $0 + EdgeGrooves.between } ?? 0 }
  }
  var edge: Edge? { didSet { if edge != oldValue { setNeedsLayout() } } }

  // Grooves over the band and under it, the points from one to the next, how far over them the rim's thin line runs,
  // and the smooth points beside the words.
  private static let over = 3, under = 9
  private static let pitch: CGFloat = 5, underPitch: CGFloat = 6.5, rim: CGFloat = 16, margin: CGFloat = 4, underMargin: CGFloat = 5
  // What never came through is chance, the same for as long as the app is open.
  private static let chance = (0..<1024).map { _ in CGFloat.random(in: 0...1) }

  private var drawn: (edge: Edge, size: CGSize)?

  override func layoutSubviews() {
    super.layoutSubviews()
    guard let edge, edge.arc.width > 0, bounds.height > edge.top else { return }
    // A taller view, as when the keyboard slides away, only needs drawing again if it shows more of the record.
    if let drawn, drawn.edge == edge, drawn.size.width == bounds.width, drawn.size.height >= bounds.height { return }
    let size = CGSize(width: bounds.width, height: bounds.height)
    if let drawn, (drawn.edge.song == nil) != (edge.song == nil) {
      // The song's band comes and goes softly, as the song does.
      let fade = CATransition()
      fade.type = .fade
      fade.duration = 0.45
      layer.add(fade, forKey: "song")
    }
    drawn = (edge, size)
    layer.contentsScale = traitCollection.displayScale
    layer.masksToBounds = true
    layer.contents = Self.picture(edge, size: size, scale: traitCollection.displayScale)
  }

  private static func noise(_ at: CGFloat, _ from: Int) -> CGFloat {
    let whole = at.rounded(.down), k = at - whole
    let a = chance[(Int(whole) + from) & 1023], b = chance[(Int(whole) + from + 1) & 1023]
    return a + (b - a) * k * k * (3 - 2 * k)
  }
  private static func smooth(_ from: CGFloat, _ to: CGFloat, _ at: CGFloat) -> CGFloat {
    let k = min(1, max(0, (at - from) / (to - from)))
    return k * k * (3 - 2 * k)
  }

  private static func picture(_ edge: Edge, size: CGSize, scale: CGFloat) -> CGImage? {
    let format = UIGraphicsImageRendererFormat()
    format.scale = scale
    format.opaque = false
    format.preferredRange = .standard
    let ink = edge.dark ? SIMD3<Float>(237, 234, 227) / 255 : SIMD3<Float>(27, 26, 23) / 255
    let plain = UIGraphicsImageRenderer(size: size, format: format).image { grooves(edge, size: size, ink: ink, in: $0.cgContext) }
    guard let lines = plain.cgImage else { return nil }

    let small = { (share: CGFloat) -> UIImage in
      let format = UIGraphicsImageRendererFormat()
      format.scale = 1
      format.opaque = false
      let box = CGSize(width: (size.width / share).rounded(.up), height: (size.height / share).rounded(.up))
      return UIGraphicsImageRenderer(size: box, format: format).image { $0.cgContext.interpolationQuality = .high; plain.draw(in: CGRect(origin: .zero, size: box)) }
    }
    let halo = small(3), wash = small(10)
    let whole = CGRect(origin: .zero, size: size)
    return UIGraphicsImageRenderer(size: size, format: format).image { renderer in
      let context = renderer.cgContext
      // The vinyl itself, as a thin film from the rim down.
      let r = edge.arc.radius + edge.lift + margin + rim
      context.setFillColor(UIColor(red: CGFloat(ink.x), green: CGFloat(ink.y), blue: CGFloat(ink.z), alpha: edge.dark ? 0.035 : 0.025).cgColor)
      context.fillEllipse(in: CGRect(x: edge.arc.width / 2 - r, y: edge.top + edge.arc.radius - r, width: r * 2, height: r * 2))
      // The light spreads in a halo close by and a wash beyond: the picture made small and drawn large again.
      context.interpolationQuality = .high
      let glow: CGFloat = edge.dark ? 0.3 : 0.2
      wash.draw(in: whole, blendMode: .normal, alpha: glow * 0.5)
      halo.draw(in: whole, blendMode: .normal, alpha: glow * 0.6)
      // The beam: lines three points apart, no two of which begin quite at the same place.
      context.interpolationQuality = .none
      let beam = max(3, (3 * scale).rounded())
      for row in 0..<lines.height {
        guard let line = lines.cropping(to: CGRect(x: 0, y: row, width: lines.width, height: 1)) else { continue }
        let at = CGFloat(row) + 0.5
        let aside = ((noise(at / 52, 0) - 0.5) * 3.4 + (noise(at / 10, 512) - 0.5) * 0.9) * 0.45
        UIImage(cgImage: line, scale: scale, orientation: .up)
          .draw(at: CGPoint(x: (aside * scale).rounded() / scale, y: CGFloat(row) / scale), blendMode: .normal, alpha: 0.83 + 0.17 * cos(at / beam * 2 * .pi))
      }
    }.cgImage
  }

  private static func grooves(_ edge: Edge, size: CGSize, ink: SIMD3<Float>, in context: CGContext) {
    let centre = CGPoint(x: edge.arc.width / 2, y: edge.top + edge.arc.radius)
    let colours = (0...2).map { index -> UIColor in
      var own = ink
      if let tint = edge.tint, tint.count == 3 {
        let colour = tint[index], peak = max(colour.x, colour.y, colour.z, 0.004)
        own = ink * 0.7 + colour / peak * (edge.dark ? 0.88 : 0.37) * 0.3
      }
      return UIColor(red: CGFloat(own.x), green: CGFloat(own.y), blue: CGFloat(own.z), alpha: 1)
    }
    let space = CGColorSpaceCreateDeviceRGB()

    // One groove, as a shape for each unbroken piece: its ends run out to nothing, as the main record's do.
    func groove(_ radius: CGFloat, _ row: Int, _ strength: CGFloat, _ least: CGFloat, _ most: CGFloat, whole: Bool = false) {
      let path = CGMutablePath()
      var piece: [(turn: CGFloat, half: CGFloat)] = []
      func close() {
        defer { piece = [] }
        guard piece.count > 1 else { return }
        func place(_ each: (turn: CGFloat, half: CGFloat), _ side: CGFloat) -> CGPoint {
          CGPoint(x: centre.x + sin(each.turn) * (radius + each.half * side), y: centre.y - cos(each.turn) * (radius + each.half * side))
        }
        path.addLines(between: piece.map { place($0, 1) } + piece.reversed().map { place($0, -1) })
        path.closeSubpath()
      }
      let steps = Int(edge.arc.width / 2) + 24
      for along in -steps...steps {
        let turn = CGFloat(along) / radius, y = centre.y - cos(turn) * radius
        if y > size.height + 4 { close(); continue }
        let at = CGFloat(along) + 4096, light = noise(at / 60 + CGFloat(row) * 11.3, 256)
        let lost = noise(at / 13 + CGFloat(row) * 97.3, 0) * 0.6 + noise(at / 3.6 + CGFloat(row) * 41.7, 512) * 0.4
        let half = (least + (most - least) * light) * (whole ? 1 : smooth(-0.05, 0.05, lost - 0.32))
        if half < 0.08 { close() } else { piece.append((turn, half)) }
      }
      close()
      // Out of sight, as under several lines of words: an empty path would clip nothing, and its ink would fill the view.
      guard !path.isEmpty else { return }
      context.saveGState()
      context.addPath(path)
      context.clip()
      let faded = colours.map { $0.withAlphaComponent(strength).cgColor } as CFArray
      if let gradient = CGGradient(colorsSpace: space, colors: faded, locations: [0, 0.5, 1]) {
        context.drawLinearGradient(gradient, start: .zero, end: CGPoint(x: size.width, y: 0), options: [])
      }
      context.restoreGState()
    }
    let top = edge.arc.radius + margin, ink: CGFloat = 0.5
    groove(top + edge.lift + rim, 0, ink * 0.6, 0.35, 0.45, whole: true)
    if edge.song != nil {
      for row in 0..<over { groove(top + edge.lift + CGFloat(row) * pitch, over + under + row + 1, ink * (1 - CGFloat(row) * 0.16), 0.6, 1.15) }
    }
    for row in 0..<over { groove(top + CGFloat(row) * pitch, row + 1, ink * (1 - CGFloat(row) * 0.16), 0.6, 1.15) }
    for row in 0..<under { groove(edge.arc.radius - edge.band - underMargin - CGFloat(row) * underPitch, over + row + 1, ink * max(0.12, 0.85 - CGFloat(row) * 0.09), 0.55, 0.95) }
  }
}

// MARK: The words

/// Lays its letters along the curve. Everything else about the text, where lines break and what is selected, stays flat.
// Its superclass belongs to no actor, so neither can this.
private nonisolated final class BentLayoutManager: NSLayoutManager {
  /// Where a point of the text lies on the curve, and how it is turned there.
  var bend: ((CGPoint) -> (point: CGPoint, turn: CGFloat))?
  /// How much of a letter shows there: those scrolled off the band fade before they reach the grooves.
  var shown: ((CGPoint) -> CGFloat)?

  // Letters that join or stack across signs keep whole words: bent one by one they would come apart.
  private static let joined = try! NSRegularExpression(pattern: "[\\p{Arabic}\\p{Syriac}\\p{Devanagari}\\p{Bengali}\\p{Gurmukhi}\\p{Gujarati}\\p{Tamil}\\p{Telugu}\\p{Kannada}\\p{Malayalam}\\p{Sinhala}\\p{Thai}\\p{Lao}\\p{Khmer}\\p{Myanmar}\\p{Tibetan}\\p{Mongolian}]")

  static func pieces(of text: NSString, in range: NSRange) -> [NSRange] {
    let part = text.substring(with: range)
    let whole = joined.firstMatch(in: part, range: NSRange(location: 0, length: (part as NSString).length)) != nil
    var pieces: [NSRange] = []
    text.enumerateSubstrings(in: range, options: whole ? [.byWords, .substringNotRequired] : [.byComposedCharacterSequences, .substringNotRequired]) { _, piece, enclosing, _ in
      pieces.append(whole ? enclosing : piece)
    }
    return pieces
  }

  override func drawGlyphs(forGlyphRange glyphs: NSRange, at origin: CGPoint) {
    guard let bend, let context = UIGraphicsGetCurrentContext(), let text = textStorage?.string as NSString? else {
      super.drawGlyphs(forGlyphRange: glyphs, at: origin)
      return
    }
    enumerateLineFragments(forGlyphRange: glyphs) { _, _, container, line, _ in
      let shown = NSIntersectionRange(line, glyphs)
      guard shown.length > 0 else { return }
      for piece in Self.pieces(of: text, in: self.characterRange(forGlyphRange: shown, actualGlyphRange: nil)) {
        let own = self.glyphRange(forCharacterRange: piece, actualCharacterRange: nil)
        let box = self.boundingRect(forGlyphRange: own, in: container)
        let flat = CGPoint(x: box.midX + origin.x, y: box.midY + origin.y)
        let strength = self.shown?(flat) ?? 1
        guard strength > 0 else { continue }
        let place = bend(flat)
        context.saveGState()
        context.setAlpha(strength)
        context.translateBy(x: place.point.x, y: place.point.y)
        context.rotate(by: place.turn)
        context.translateBy(x: -flat.x, y: -flat.y)
        super.drawGlyphs(forGlyphRange: own, at: origin)
        context.restoreGState()
      }
    }
  }
}

private final class BentSelectionRect: UITextSelectionRect {
  private let box: CGRect
  private let source: UITextSelectionRect
  private let first, last: Bool

  init(_ box: CGRect, of source: UITextSelectionRect, first: Bool, last: Bool) {
    (self.box, self.source, self.first, self.last) = (box, source, first, last)
  }
  override var rect: CGRect { box }
  override var writingDirection: NSWritingDirection { source.writingDirection }
  override var containsStart: Bool { first && source.containsStart }
  override var containsEnd: Bool { last && source.containsEnd }
  override var isVertical: Bool { source.isVertical }
}

/// A text view whose words, caret and selection lie on the curve, and which finds the letter under a finger there.
final class BentTextView: UITextView {
  /// The composer's curve, and where this view begins in the composer.
  var arc = EdgeArc(width: 0) { didSet { if arc != oldValue { redraw() } } }
  var start: CGFloat = 0 { didSet { if start != oldValue { redraw() } } }
  var placeholder = "" { didSet { if placeholder != oldValue { redraw() } } }

  init() {
    let storage = NSTextStorage(), layout = BentLayoutManager(), container = NSTextContainer(size: .zero)
    container.widthTracksTextView = true
    container.lineFragmentPadding = 0
    layout.addTextContainer(container)
    storage.addLayoutManager(layout)
    super.init(frame: .zero, textContainer: container)
    // A text view draws its letters on the main thread.
    layout.bend = { [weak self] point in MainActor.assumeIsolated { self?.bend(point) ?? (point, 0) } }
    layout.shown = { [weak self] point in MainActor.assumeIsolated { self?.shown(point) ?? 1 } }
    backgroundColor = .clear
    isOpaque = false
    clipsToBounds = false
    textAlignment = .center
    contentMode = .redraw
    font = .preferredFont(forTextStyle: .body)
    adjustsFontForContentSizeCategory = true
    NotificationCenter.default.addObserver(self, selector: #selector(redraw), name: UITextView.textDidChangeNotification, object: self)
  }
  required init?(coder: NSCoder) { fatalError("Made in code only.") }

  override var contentOffset: CGPoint { didSet { if contentOffset != oldValue { redraw() } } }
  override var bounds: CGRect { didSet { if bounds.size != oldValue.size { redraw() } } }
  override var text: String! { didSet { redraw() } }

  // One changed letter moves the others on the curve, so all of them are drawn again.
  @objc private func redraw() {
    layoutManager.invalidateDisplay(forCharacterRange: NSRange(location: 0, length: textStorage.length))
    setNeedsDisplay()
  }

  private func inComposer(_ point: CGPoint) -> CGPoint { CGPoint(x: point.x + start, y: point.y - contentOffset.y) }
  private func inText(_ point: CGPoint) -> CGPoint { CGPoint(x: point.x - start, y: point.y + contentOffset.y) }
  private func bend(_ point: CGPoint) -> (point: CGPoint, turn: CGFloat) {
    guard arc.width > 0 else { return (point, 0) }
    let place = arc.bend(inComposer(point))
    return (inText(place.point), place.turn)
  }
  /// The lines the band has room for, from the first one's top to the last one's bottom, in the text's own flat places.
  private var band: ClosedRange<CGFloat> {
    let top = contentOffset.y + textContainerInset.top
    return top...max(top, contentOffset.y + bounds.height - textContainerInset.bottom)
  }
  private func shown(_ point: CGPoint) -> CGFloat {
    guard isScrollEnabled else { return 1 }
    let half = (font?.lineHeight ?? 20) / 2, inside = min(point.y - band.lowerBound, band.upperBound - point.y)
    return min(1, max(0, (inside + half * 0.8) / (half * 1.6)))
  }
  /// Scrolls so the caret's line lies on the band. The text view's own scrolling stops at its edge, among the grooves.
  func keepCaretOnBand() {
    guard isScrollEnabled, let end = selectedTextRange?.end else { return }
    let caret = super.caretRect(for: end)
    guard caret.minY.isFinite, caret.height.isFinite else { return }
    let line = min(caret.height, band.upperBound - band.lowerBound)
    if caret.minY < band.lowerBound - 0.5 { contentOffset.y -= band.lowerBound - caret.minY }
    else if caret.minY + line > band.upperBound + 0.5 { contentOffset.y += caret.minY + line - band.upperBound }
  }
  private func flatten(_ point: CGPoint) -> CGPoint { arc.width > 0 ? inText(arc.flatten(inComposer(point))) : point }
  private func moved(_ box: CGRect) -> CGRect {
    let place = bend(CGPoint(x: box.midX, y: box.midY)).point
    return CGRect(x: place.x - box.width / 2, y: place.y - box.height / 2, width: box.width, height: box.height)
  }

  // The placeholder's letters, laid out as the words would be.
  private var hint: [(text: NSAttributedString, x: CGFloat, width: CGFloat)] {
    let style: [NSAttributedString.Key: Any] = [.font: font ?? .preferredFont(forTextStyle: .body), .foregroundColor: UIColor(Color.text2)]
    let whole = placeholder as NSString
    let pieces = BentLayoutManager.pieces(of: whole, in: NSRange(location: 0, length: whole.length)).map { NSAttributedString(string: whole.substring(with: $0), attributes: style) }
    let widths = pieces.map { $0.size().width }
    var x = (bounds.width - widths.reduce(0, +)) / 2
    return zip(pieces, widths).map { piece, width in
      defer { x += width }
      return (piece, x, width)
    }
  }

  override func draw(_ rect: CGRect) {
    super.draw(rect)
    guard textStorage.length == 0, let context = UIGraphicsGetCurrentContext() else { return }
    for (text, x, width) in hint {
      let height = text.size().height, flat = CGPoint(x: x + width / 2, y: textContainerInset.top + height / 2)
      let place = bend(flat)
      context.saveGState()
      context.translateBy(x: place.point.x, y: place.point.y)
      context.rotate(by: place.turn)
      text.draw(at: CGPoint(x: -width / 2, y: -height / 2))
      context.restoreGState()
    }
  }

  override func caretRect(for position: UITextPosition) -> CGRect {
    var box = super.caretRect(for: position)
    // Before anything is typed the caret stands before the placeholder, not in the middle of it.
    if textStorage.length == 0, let first = hint.first { box.origin.x = first.x - box.width - 1 }
    return moved(box)
  }
  override func firstRect(for range: UITextRange) -> CGRect { moved(super.firstRect(for: range)) }
  override func selectionRects(for range: UITextRange) -> [UITextSelectionRect] {
    super.selectionRects(for: range).flatMap { rect -> [UITextSelectionRect] in
      let box = rect.rect
      guard box.width > 0, box.width.isFinite else { return [BentSelectionRect(moved(box), of: rect, first: true, last: true)] }
      let count = max(1, Int(box.width / 6))
      return (0..<count).map { index in
        let slice = CGRect(x: box.minX + box.width * CGFloat(index) / CGFloat(count), y: box.minY, width: box.width / CGFloat(count) + 0.3, height: box.height)
        return BentSelectionRect(moved(slice), of: rect, first: index == 0, last: index == count - 1)
      }
    }
  }
  override func closestPosition(to point: CGPoint) -> UITextPosition? { super.closestPosition(to: flatten(point)) }
  override func closestPosition(to point: CGPoint, within range: UITextRange) -> UITextPosition? { super.closestPosition(to: flatten(point), within: range) }
  override func characterRange(at point: CGPoint) -> UITextRange? { super.characterRange(at: flatten(point)) }
}

/// The words of the composer, on its curve.
struct BentField: UIViewRepresentable {
  @Binding var text: String
  @Binding var focused: Bool
  var placeholder: String
  var arc: EdgeArc
  /// Where the words begin in the composer.
  var start: CGFloat
  var send: () -> Void

  /// The room over a line and under it.
  static let inset: CGFloat = 13

  func makeCoordinator() -> Coordinator { Coordinator(self) }

  func makeUIView(context: Context) -> BentTextView {
    let view = BentTextView()
    view.delegate = context.coordinator
    view.returnKeyType = .send
    view.textColor = UIColor(Color.text)
    view.tintColor = UIColor(Color.text)
    view.setContentCompressionResistancePriority(.defaultLow, for: .horizontal)
    return view
  }

  func updateUIView(_ view: BentTextView, context: Context) {
    context.coordinator.field = self
    view.arc = arc
    view.start = start
    view.placeholder = placeholder
    // The outer words hang lower than the middle ones, and need room for it.
    view.textContainerInset = UIEdgeInsets(top: Self.inset, left: 0, bottom: Self.inset + arc.drop(at: start), right: 0)
    view.accessibilityLabel = placeholder
    if view.text != text { view.text = text }
    if focused != view.isFirstResponder {
      let focused = focused
      // Not during the update itself: the keyboard's first change would come back into it.
      Task { @MainActor in _ = focused ? view.becomeFirstResponder() : view.resignFirstResponder() }
    }
  }

  func sizeThatFits(_ proposal: ProposedViewSize, uiView: BentTextView, context: Context) -> CGSize? {
    guard let width = proposal.width, width > 0, width.isFinite else { return nil }
    let font = uiView.font ?? .preferredFont(forTextStyle: .body)
    // Lines stand a leading apart, so without it the fifth would already scroll.
    let line = font.lineHeight + max(0, font.leading)
    let own = uiView.sizeThatFits(CGSize(width: width, height: .greatestFiniteMagnitude)).height
    let most = (line * 5 + uiView.textContainerInset.top + uiView.textContainerInset.bottom).rounded(.up)
    uiView.isScrollEnabled = own > most
    return CGSize(width: width, height: min(own, most))
  }

  final class Coordinator: NSObject, UITextViewDelegate {
    var field: BentField
    init(_ field: BentField) { self.field = field }

    func textViewDidChange(_ view: UITextView) { field.text = view.text }
    func textViewDidChangeSelection(_ view: UITextView) {
      // After the text view has done its own scrolling, and grown if it has to.
      Task { @MainActor in (view as? BentTextView)?.keepCaretOnBand() }
    }
    func textViewDidBeginEditing(_ view: UITextView) { if !field.focused { field.focused = true } }
    func textViewDidEndEditing(_ view: UITextView) { if field.focused { field.focused = false } }
    func textView(_ view: UITextView, shouldChangeTextIn range: NSRange, replacementText text: String) -> Bool {
      // Return sends, but not while an input method still holds the word.
      guard text == "\n", view.markedTextRange == nil else { return true }
      field.send()
      return false
    }
  }
}

/// The song's name and its artist, one line each on the curve. Longer than the band has room for, they end in an ellipsis.
struct BentLines: UIViewRepresentable {
  var title: String
  var artist: String
  var arc: EdgeArc
  /// Where the words begin on the band.
  var start: CGFloat
  /// One line that is a button's words, in the middle of the band.
  var word = false

  static var wordHeight: CGFloat { UIFont.preferredFont(forTextStyle: .body).lineHeight.rounded(.up) }
  static var fonts: (title: UIFont, artist: UIFont) {
    let title = UIFont.preferredFont(forTextStyle: .subheadline)
    return (.systemFont(ofSize: title.pointSize, weight: .medium), .preferredFont(forTextStyle: .footnote))
  }
  /// The height of the two lines.
  static var height: CGFloat { (fonts.title.lineHeight + fonts.artist.lineHeight + 1).rounded(.up) }

  func makeUIView(context: Context) -> BentLinesView { BentLinesView() }
  func updateUIView(_ view: BentLinesView, context: Context) {
    // Named here, so a change of text size draws them again.
    _ = context.environment.dynamicTypeSize
    view.show(title: title, artist: artist, arc: arc, start: start, word: word)
  }
  func sizeThatFits(_ proposal: ProposedViewSize, uiView: BentLinesView, context: Context) -> CGSize? {
    guard let width = proposal.width, width.isFinite else { return nil }
    return CGSize(width: width, height: proposal.height ?? Self.height)
  }
}

final class BentLinesView: UIView {
  private let storage = NSTextStorage(), layout = BentLayoutManager(), container = NSTextContainer(size: .zero)
  private var words = (title: "", artist: "")
  private var arc = EdgeArc(width: 0)
  private var start: CGFloat = 0
  private var word = false

  init() {
    super.init(frame: .zero)
    container.lineFragmentPadding = 0
    layout.addTextContainer(container)
    storage.addLayoutManager(layout)
    layout.bend = { [weak self] point in MainActor.assumeIsolated { self?.bend(point) ?? (point, 0) } }
    isOpaque = false
    backgroundColor = .clear
    contentMode = .redraw
    isUserInteractionEnabled = false
  }
  required init?(coder: NSCoder) { fatalError("Made in code only.") }

  func show(title: String, artist: String, arc: EdgeArc, start: CGFloat, word: Bool) {
    words = (title, artist)
    (self.arc, self.start, self.word) = (arc, start, word)
    setNeedsDisplay()
  }

  private func bend(_ point: CGPoint) -> (point: CGPoint, turn: CGFloat) {
    let place = arc.bend(CGPoint(x: point.x + start, y: point.y))
    return (CGPoint(x: place.point.x - start, y: place.point.y), place.turn)
  }

  private static func line(_ words: String, _ font: UIFont, _ colour: Color, width: CGFloat, centred: Bool = false) -> NSAttributedString {
    let style = NSMutableParagraphStyle()
    // From the cover on, whatever the words' own direction.
    style.alignment = centred ? .center : .left
    let look: [NSAttributedString.Key: Any] = [.font: font, .foregroundColor: UIColor(colour), .paragraphStyle: style]
    func made(_ text: String) -> NSAttributedString { NSAttributedString(string: text, attributes: look) }
    let flat = words.components(separatedBy: .newlines).joined(separator: " ")
    if made(flat).size().width <= width { return made(flat) }
    // The most letters that fit with the ellipsis.
    let letters = Array(flat)
    var fits = 0, over = letters.count
    while over - fits > 1 {
      let middle = (fits + over) / 2
      if made(String(letters[..<middle]) + "…").size().width <= width { fits = middle } else { over = middle }
    }
    return made(String(letters[..<fits]).trimmingCharacters(in: .whitespaces) + "…")
  }

  override func draw(_ rect: CGRect) {
    guard arc.width > 0, bounds.width > 0 else { return }
    let fonts = BentLines.fonts
    let lines = NSMutableAttributedString()
    if word {
      let font = UIFont.systemFont(ofSize: UIFont.preferredFont(forTextStyle: .body).pointSize, weight: .medium)
      lines.append(Self.line(words.title, font, .text, width: bounds.width - 1, centred: true))
    } else {
      lines.append(Self.line(words.title, fonts.title, .text, width: bounds.width - 1))
      lines.append(NSAttributedString(string: "\n", attributes: [.font: fonts.title]))
      lines.append(Self.line(words.artist, fonts.artist, .text2, width: bounds.width - 1))
    }
    container.size = CGSize(width: bounds.width, height: .greatestFiniteMagnitude)
    storage.setAttributedString(lines)
    layout.drawGlyphs(forGlyphRange: layout.glyphRange(for: container), at: .zero)
  }
}

// MARK: The send button

/// A record button, as the desktop's (app/renderer/disc.mjs): grooves in dots round a solid label, with the glyph on it.
struct DiscArt: View {
  var symbol: String
  var enabled = true
  var glyph: CGFloat = 13

  var body: some View {
    Canvas { context, size in
      let centre = CGPoint(x: size.width / 2, y: size.height / 2), label = size.width * 0.33
      var ring = label + 2.4
      while ring < size.width / 2 - 0.6 {
        let count = Int((2 * .pi * ring / 2).rounded()), outer = ring > size.width / 2 - 2.6
        var dots = Path()
        for index in 0..<count {
          let angle = Double(index) / Double(count) * 2 * .pi
          dots.addEllipse(in: CGRect(x: centre.x + cos(angle) * ring - 0.64, y: centre.y + sin(angle) * ring - 0.64, width: 1.28, height: 1.28))
        }
        context.fill(dots, with: .color(.ink.opacity((outer ? 0.8 : 0.36) * (enabled ? 1 : 0.6))))
        ring += 2
      }
      context.fill(Path(ellipseIn: CGRect(x: centre.x - label, y: centre.y - label, width: label * 2, height: label * 2)), with: .color(.ink.opacity(enabled ? 0.93 : 0.4)))
    }
    .overlay {
      Image(systemName: symbol)
        .font(.system(size: glyph, weight: .bold))
        .foregroundStyle(Color.paper)
        .contentTransition(.symbolEffect(.replace))
    }
  }
}
