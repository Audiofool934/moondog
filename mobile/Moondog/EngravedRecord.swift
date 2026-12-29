import MetalKit
import SwiftUI

/// Where everything stands on the engraved record: written by `npm run record` from the desktop's own drawing.
struct RecordFigure: Decodable {
  struct Neck: Decodable {
    var left, right, torn: Double
    var low: [Double]
    /// Each column of the falling neck: where it stands, its lower edge, and the room from there to the rim.
    var columns: [[Double]]
  }
  /// The disc's middle and radius, as shares of the square the record is drawn in.
  var place: [Double]
  var rim, inner, pitch, lifted: Double
  var middle, pivot, stylus, armBox, bar: [Double]
  var craters: [[Double]]
  var neck: Neck

  static let shared: RecordFigure = {
    let url = Bundle.main.url(forResource: "record-figure", withExtension: "json")!
    return try! JSONDecoder().decode(RecordFigure.self, from: Data(contentsOf: url))
  }()
}

/// Moondog's record, the one the desktop window draws: a moon of one winding groove, the dog always still, a neck that
/// comes apart into falling pieces, and a long straight arm, all seen on an old picture tube. It turns slowly while
/// music plays. Its frame is the disc alone, so it sits centered where it is placed; the arm reaches past the frame,
/// above and to the right, by at most `reach`.
struct EngravedRecord: View {
  /// How far the drawing reaches above a disc this wide, in points.
  static func reach(_ disc: CGFloat) -> CGFloat {
    let place = RecordFigure.shared.place
    return disc * (place[1] - place[2]) / (2 * place[2])
  }

  var playing: Bool
  var armDown: Bool
  /// The playing cover's colours, of which the grooves take a trace, or nil for ink.
  var palette: [Tone]? = nil
  /// Out of sight behind another record: it isn't drawn.
  var hidden = false
  /// Called once, when its first picture is drawn: until then there is nothing to see.
  var drawn: (@MainActor () -> Void)? = nil

  @Environment(\.colorScheme) private var scheme
  @Environment(\.accessibilityReduceMotion) private var reduceMotion

  var body: some View {
    Color.clear
      .aspectRatio(1, contentMode: .fit)
      .overlay {
        GeometryReader { proxy in
          let place = RecordFigure.shared.place
          let side = proxy.size.width / (2 * place[2])
          RecordCanvas(playing: playing && !reduceMotion, armDown: armDown, still: reduceMotion, dark: scheme == .dark,
                       rings: palette.map { CoverPalette.grooves($0, dark: scheme == .dark) }, hidden: hidden, drawn: drawn)
            .frame(width: side, height: side)
            .position(x: proxy.size.width / 2 + (0.5 - place[0]) * side, y: proxy.size.height / 2 + (0.5 - place[1]) * side)
        }
        .allowsHitTesting(false)
      }
  }
}

/// What every record on the phone shares, so one that takes over from another goes on where it was.
private final class Platter {
  static let shared = Platter()

  private(set) var angle = Double.random(in: 0..<(2 * .pi))
  private(set) var swing: Double
  private(set) var waterfall: Waterfall
  private(set) var grains = NeedleGrains()
  /// How strongly the needle's grains show: they fade once it is off.
  private(set) var worn = 0.0
  /// Where the light falls on the vinyl, another place each time the app opens.
  let luck = Double.random(in: 5...45)
  private let lifted: Double
  private var pace = Wander(0.65, 1.4, every: 9)
  private var speed = 0.0, rate = 0.0, spring = 8.6
  private var turning = false, down = false, swinging = false, still = false
  private var last = 0.0

  private init() {
    let figure = RecordFigure.shared
    lifted = figure.lifted
    swing = figure.lifted
    waterfall = Waterfall(room: figure.neck.columns.map { $0[2] / figure.bar[1] })
  }

  func set(turning: Bool, down: Bool, still: Bool) {
    self.turning = turning
    self.still = still
    guard down != self.down else { return }
    self.down = down
    swinging = true
    spring = 8.6 * .random(in: 0.92...1.08)
  }

  private var resting: Double { down ? 0 : lifted }

  /// Moves on to `now`, and says whether anything is still on its way.
  func advance(to now: Double) -> Bool {
    let lapse = now - last > 0.2 ? 1.0 / 60 : max(0, now - last)
    last = now
    var moving = false
    func ease(_ value: Double, _ to: Double, _ seconds: Double, _ enough: Double) -> Double {
      if still || abs(to - value) < enough { return to }
      moving = true
      return to + (value - to) * exp(-lapse / seconds)
    }
    // The platter comes up to speed and runs down like one; a turn takes about forty seconds.
    speed = ease(speed, turning ? 1 : 0, turning ? 0.42 : 0.62, 0.01)
    let turned = lapse / 40 * speed * pace(lapse)
    if speed > 0 {
      moving = true
      angle = (angle + turned * 2 * .pi).truncatingRemainder(dividingBy: 16 * .pi)
      waterfall.step(lapse * speed)
    }
    if worn == 0 { grains.clear() }
    if speed > 0, down, !swinging { grains.step(lapse * speed, turned: turned) }
    worn = ease(worn, down && !swinging ? 1 : 0, down ? 0.9 : 1.6, 0.002)
    if swinging {
      // A spring that never overshoots, and keeps its speed when it is sent back on its way.
      let away = swing - resting, pull = (rate + spring * away) * lapse, left = exp(-spring * lapse)
      swing = resting + (away + pull) * left
      rate = (rate - spring * pull) * left
      if still || abs(swing - resting) < 0.0008 && abs(rate) < 0.004 {
        swing = resting
        rate = 0
        swinging = false
      } else { moving = true }
    }
    return moving
  }
}

private struct RecordCanvas: UIViewRepresentable {
  var playing, armDown, still, dark: Bool
  var rings: [SIMD3<Float>]?
  var hidden: Bool
  var drawn: (@MainActor () -> Void)?

  func makeCoordinator() -> RecordRenderer { RecordRenderer() }

  func makeUIView(context: Context) -> MTKView {
    let view = MTKView(frame: .zero, device: RecordRenderer.press?.device)
    view.isOpaque = false
    view.backgroundColor = .clear
    view.clearColor = MTLClearColor(red: 0, green: 0, blue: 0, alpha: 0)
    view.colorPixelFormat = .bgra8Unorm
    view.preferredFramesPerSecond = 30
    view.isUserInteractionEnabled = false
    view.isAccessibilityElement = false
    view.delegate = context.coordinator
    context.coordinator.drawn = drawn
    return view
  }

  func updateUIView(_ view: MTKView, context: Context) {
    // One that is hidden says nothing about the platter: the record in front of it does.
    if !hidden { Platter.shared.set(turning: playing, down: armDown, still: still) }
    context.coordinator.look(dark: dark, rings: rings, still: still)
    context.coordinator.hidden = hidden
    view.isPaused = hidden
  }
}

private struct GlassValues {
  var shape = SIMD4<Float>(), place = SIMD4<Float>()
  var sharp = SIMD4<Float>(), halo = SIMD4<Float>(), wash = SIMD4<Float>()
  var ink = SIMD4<Float>()
  var rim = SIMD4<Float>(), middle = SIMD4<Float>(), label = SIMD4<Float>()
}
private struct LoosePiece {
  var box: SIMD4<Float>
  var strong: SIMD4<Float>
}

private final class RecordRenderer: NSObject, MTKViewDelegate {
  /// What all records are drawn with, made once.
  struct Press {
    let device: MTLDevice
    let queue: MTLCommandQueue
    let print, glass, clearing, inking: MTLRenderPipelineState
    let plate, arm: MTLTexture
  }
  static let press: Press? = {
    guard let device = MTLCreateSystemDefaultDevice(), let queue = device.makeCommandQueue(), let library = device.makeDefaultLibrary() else { return nil }
    func pipeline(_ vertex: String, _ fragment: String, _ format: MTLPixelFormat, blend: MTLBlendFactor? = nil) throws -> MTLRenderPipelineState {
      let description = MTLRenderPipelineDescriptor()
      description.vertexFunction = library.makeFunction(name: vertex)
      description.fragmentFunction = library.makeFunction(name: fragment)
      let target = description.colorAttachments[0]!
      target.pixelFormat = format
      if let blend {
        target.isBlendingEnabled = true
        target.sourceRGBBlendFactor = blend
        target.sourceAlphaBlendFactor = blend
        target.destinationRGBBlendFactor = .oneMinusSourceAlpha
        target.destinationAlphaBlendFactor = .oneMinusSourceAlpha
      }
      return try device.makeRenderPipelineState(descriptor: description)
    }
    let loader = MTKTextureLoader(device: device)
    func picture(_ name: String) throws -> MTLTexture {
      try loader.newTexture(URL: Bundle.main.url(forResource: name, withExtension: "png")!,
                            options: [.SRGB: false, .generateMipmaps: true, .allocateMipmaps: true, .origin: MTKTextureLoader.Origin.topLeft])
    }
    do {
      return Press(device: device, queue: queue,
                   print: try pipeline("record_whole", "record_print", .rg8Unorm), glass: try pipeline("record_whole", "record_glass", .bgra8Unorm),
                   clearing: try pipeline("record_loose", "record_piece", .rg8Unorm, blend: .zero), inking: try pipeline("record_loose", "record_piece", .rg8Unorm, blend: .one),
                   plate: try picture("record-plate"), arm: try picture("record-arm"))
    } catch {
      assertionFailure("The record can't be drawn: \(error)")
      return nil
    }
  }()

  private static let wear = 0.6
  // How far aside each line of the beam begins, by chance, the same for every record while the app is open.
  private static let chances = (0..<1024).map { _ in Double.random(in: -0.5...0.5) }

  var hidden = false
  var drawn: (@MainActor () -> Void)?
  private var dark = false
  private var ink = SIMD3<Float>()
  private var rings: [SIMD3<Float>]?
  private var from: [SIMD3<Float>]?
  private var drifted = 0.0
  private var still = false
  private var looked = false
  private var picture: MTLTexture?
  private var begins: MTLTexture?
  private let figure = RecordFigure.shared

  func look(dark: Bool, rings: [SIMD3<Float>]?, still: Bool) {
    self.still = still
    if looked, dark == self.dark, rings == self.rings { return }
    // A new cover's colours drift into the grooves over the last ones; the first are there at once.
    from = looked && dark == self.dark && !still ? colours(at: CACurrentMediaTime()) : nil
    drifted = CACurrentMediaTime()
    looked = true
    self.dark = dark
    self.rings = rings
    ink = dark ? SIMD3(237, 234, 227) / 255 : SIMD3(27, 26, 23) / 255
  }

  private func colours(at now: Double) -> [SIMD3<Float>] {
    let to = rings ?? Array(repeating: ink, count: 3)
    guard let from else { return to }
    let k = Float(min(1, (now - drifted) / 2.4)), eased = k * k * (3 - 2 * k)
    return zip(from, to).map { $0 + ($1 - $0) * eased }
  }

  func mtkView(_ view: MTKView, drawableSizeWillChange size: CGSize) {
    if !hidden { view.isPaused = false }
  }

  func draw(in view: MTKView) {
    let pixels = Int(min(view.drawableSize.width, view.drawableSize.height))
    let size = Double(view.bounds.width)
    guard let press = Self.press, pixels > 8, size > 8, let buffer = press.queue.makeCommandBuffer() else { return }
    let now = CACurrentMediaTime()
    let platter = Platter.shared
    var moving = platter.advance(to: now)
    if from != nil {
      if now - drifted < 2.4 { moving = true } else { from = nil }
    }
    guard let picture = picture(pixels, press.device), let begins = begins(Int(size.rounded()) * 2, scale: Double(pixels) / size, press.device) else { return }

    let values = print(pixels: Double(pixels), size: size, platter)
    let (pieces, falling) = loose(size: size, platter)

    let first = MTLRenderPassDescriptor()
    first.colorAttachments[0].texture = picture
    first.colorAttachments[0].loadAction = .dontCare
    first.colorAttachments[0].storeAction = .store
    guard let drawing = buffer.makeRenderCommandEncoder(descriptor: first) else { return }
    drawing.setRenderPipelineState(press.print)
    values.withUnsafeBytes { drawing.setFragmentBytes($0.baseAddress!, length: $0.count, index: 0) }
    drawing.setFragmentTexture(press.plate, index: 0)
    drawing.setFragmentTexture(press.arm, index: 1)
    drawing.drawPrimitives(type: .triangle, vertexStart: 0, vertexCount: 3)
    if !pieces.isEmpty, let held = press.device.makeBuffer(bytes: pieces, length: MemoryLayout<LoosePiece>.stride * pieces.count) {
      drawing.setVertexBuffer(held, offset: 0, index: 0)
      values.withUnsafeBytes { drawing.setVertexBytes($0.baseAddress!, length: $0.count, index: 1) }
      // The grooves give way to the pieces, and stay whole under the grains.
      for (pipeline, room, count) in [(press.clearing, Float(3), falling), (press.inking, Float(0), pieces.count)] where count > 0 {
        var room = room
        drawing.setRenderPipelineState(pipeline)
        drawing.setVertexBytes(&room, length: 4, index: 2)
        drawing.drawPrimitives(type: .triangleStrip, vertexStart: 0, vertexCount: 4, instanceCount: count)
      }
    }
    drawing.endEncoding()
    if let copying = buffer.makeBlitCommandEncoder() {
      copying.generateMipmaps(for: picture)
      copying.endEncoding()
    }

    guard let last = view.currentRenderPassDescriptor, let drawable = view.currentDrawable,
          let showing = buffer.makeRenderCommandEncoder(descriptor: last) else { return }
    var seen = glass(pixels: Double(pixels), size: size, now: now)
    showing.setRenderPipelineState(press.glass)
    showing.setFragmentBytes(&seen, length: MemoryLayout<GlassValues>.stride, index: 0)
    showing.setFragmentTexture(picture, index: 0)
    showing.setFragmentTexture(begins, index: 1)
    showing.drawPrimitives(type: .triangle, vertexStart: 0, vertexCount: 3)
    showing.endEncoding()
    buffer.present(drawable)
    if let drawn {
      self.drawn = nil
      buffer.addCompletedHandler { _ in Task { @MainActor in drawn() } }
    }
    buffer.commit()
    // With nothing on its way, the drawing rests.
    if !moving { view.isPaused = true }
  }

  private func picture(_ side: Int, _ device: MTLDevice) -> MTLTexture? {
    if let picture, picture.width == side { return picture }
    let description = MTLTextureDescriptor.texture2DDescriptor(pixelFormat: .rg8Unorm, width: side, height: side, mipmapped: true)
    description.usage = [.renderTarget, .shaderRead]
    description.storageMode = .private
    picture = device.makeTexture(descriptor: description)
    return picture
  }

  private func begins(_ rows: Int, scale: Double, _ device: MTLDevice) -> MTLTexture? {
    if let begins, begins.height == rows { return begins }
    let description = MTLTextureDescriptor.texture2DDescriptor(pixelFormat: .r16Float, width: 1, height: rows, mipmapped: false)
    let texture = device.makeTexture(descriptor: description)
    func drift(_ at: Double, _ from: Int) -> Double {
      let whole = Int(at), k = at - Double(whole)
      let a = Self.chances[(whole + from) % 1024], b = Self.chances[(whole + from + 1) % 1024]
      return a + (b - a) * k * k * (3 - 2 * k)
    }
    let asides = (0..<rows).map { row -> UInt16 in
      let at = Double(row) + 0.5
      return Float16((drift(at / 52, 0) * 3.4 + drift(at / 10, 512) * 0.9) * scale * Self.wear).bitPattern
    }
    texture?.replace(region: MTLRegionMake2D(0, 0, 1, rows), mipmapLevel: 0, withBytes: asides, bytesPerRow: 2)
    begins = texture
    return texture
  }

  /// The shader's Print, as it lies in memory: the values, then the craters, then the neck's edge.
  private func print(pixels: Double, size: Double, _ platter: Platter) -> [SIMD4<Float>] {
    let radius = figure.place[2], plate = pixels * radius / figure.rim
    // Whole rows of pixels; too fine for the screen, they are twice the size.
    let coarse = plate * figure.bar[1] < 4.6 ? 2.0 : 1
    // Never so close that the screen's own pixels could make a pattern with the grooves.
    let pitch = max(1.35 * figure.pitch, 5 / (size * radius))
    func four(_ x: Double, _ y: Double, _ z: Double, _ w: Double) -> SIMD4<Float> { SIMD4(Float(x), Float(y), Float(z), Float(w)) }
    let low = figure.neck.low
    return [
      four(pixels, platter.angle, pitch, dark ? 1 : 0),
      four(rings == nil ? 0.72 : 0.95, 1, platter.luck, Self.wear),
      four(figure.bar[0] * coarse, max(3, (figure.bar[1] * coarse * plate).rounded()) / plate, 3 * figure.rim / (size * radius), atan2(figure.stylus[1], figure.stylus[0])),
      four(figure.place[0], figure.place[1], radius, figure.rim),
      four(cos(platter.swing), sin(platter.swing), figure.pivot[0], figure.pivot[1]),
      four(figure.armBox[0], figure.armBox[1], figure.armBox[2], figure.inner),
      four(figure.neck.left, figure.neck.right, figure.neck.torn, figure.middle[0]),
    ] + figure.craters.map { four($0[0], $0[1], $0[2], 0) }
      + stride(from: 0, to: low.count, by: 4).map { four(low[$0], low[$0 + 1], low[$0 + 2], low[$0 + 3]) }
  }

  private func glass(pixels: Double, size: Double, now: Double) -> GlassValues {
    let css = pixels / size
    func reach(_ points: Double) -> SIMD4<Float> { SIMD4(Float(points * css * 0.62 / pixels), Float(max(0, (log2(points * css) + 0.3).rounded(.down))), 0, 0) }
    let shown = colours(at: now)
    return GlassValues(
      shape: SIMD4(Float(pixels), Float(css), dark ? 1 : 0, Float(Self.wear)),
      place: SIMD4(Float(figure.place[0]), Float(figure.place[1]), Float(figure.place[2]), 0),
      sharp: reach(0.7 + 0.7 * Self.wear), halo: reach(4.2), wash: reach(11), ink: SIMD4(ink, 1),
      rim: SIMD4(shown[0], 1), middle: SIMD4(shown[1], 1), label: SIMD4(shown[2], 1))
  }

  /// The pieces falling from the neck, and after them the needle's grains; and how many of them fall.
  private func loose(size: Double, _ platter: Platter) -> ([LoosePiece], Int) {
    var boxes: [LoosePiece] = []
    func add(_ x: Double, _ y: Double, _ wide: Double, _ high: Double, _ strong: Double) {
      boxes.append(LoosePiece(box: SIMD4(Float(x), Float(y), Float(wide), Float(high)), strong: SIMD4(Float(strong), 0, 0, 0)))
    }
    let (rim, middle) = (figure.rim, figure.middle)
    // As thin as the tube's lines, and in fewer, longer bits on a small record, which also shows only every other column.
    let px = rim / (size * figure.place[2]), thin = max(1.7, min(px, 4)), count = px > 3 ? 3 : 5
    for (index, column) in figure.neck.columns.enumerated() where px <= 3 || index % 2 == 0 {
      for piece in platter.waterfall.pieces(in: index) {
        let way = piece.way, trail = piece.pace * figure.bar[1] / 60, crumbled = min(1, way * 1.7)
        let wide = figure.bar[0] * piece.long * (1 - 0.45 * way) / Double(count)
        let x = column[0] + piece.aside * figure.bar[0], y = column[1] - piece.from * 26 + piece.fallen * figure.bar[1]
        for (at, bit) in piece.bits.prefix(count).enumerated() {
          let across = x + (Double(at) - Double(count - 1) / 2) * wide * (1 + crumbled * 0.6) + bit.across * crumbled * 7
          let down = y + bit.down * crumbled * 9
          // None gets past the rim.
          let inside = min(1, max(0, (rim - 6 - hypot(across - middle[0], down - middle[1])) / 26))
          if inside == 0 { continue }
          let half = (1.05 + 0.35 * bit.size) * thin * (1 - 0.35 * way)
          let strong = piece.strong * inside * (1 - crumbled * Double(at % 2) * 0.35) * (half / (half + trail)).squareRoot()
          add(across, down, max(half * 1.1, wide * (1 - crumbled) / 2), half + trail, strong)
        }
      }
    }
    let falling = boxes.count
    if platter.worn > 0 {
      let needle = atan2(figure.stylus[1], figure.stylus[0]), played = hypot(figure.stylus[0], figure.stylus[1])
      let dot = min(3, max(1.9, size / 200)) * px
      for grain in platter.grains.grains {
        let at = needle + grain.behind * 2 * .pi, r = (played + grain.off) * rim
        let (big, strong) = grain.shown, half = dot * big / 2
        add(middle[0] + r * cos(at), middle[1] + r * sin(at), half * grain.long, half, strong * platter.worn)
      }
    }
    return (boxes, falling)
  }
}
