import Foundation

// What moves on the engraved record besides its turning, as on the desktop (app/renderer/wander.mjs, waterfall.mjs and
// needle-grains.mjs). All of it is drawn by lot, anew each time the app opens, so nothing in it repeats, and all of it
// is slow. The dog itself never moves.

private func soft(_ at: Double) -> Double {
  let k = min(1, max(0, at))
  return k * k * (3 - 2 * k)
}

/// A rate that wanders between two values, always smooth, toward a new place every so many seconds.
struct Wander {
  private let low, high, every: Double
  private var from, to, at, long: Double

  init(_ low: Double, _ high: Double, every: Double) {
    (self.low, self.high, self.every) = (low, high, every)
    from = .random(in: low...high)
    to = .random(in: low...high)
    at = 0
    long = every * .random(in: 0.5...1.5)
  }

  mutating func callAsFunction(_ seconds: Double) -> Double {
    at += seconds
    if at >= long {
      from = to
      to = .random(in: low...high)
      at = 0
      long = every * .random(in: 0.5...1.5)
    }
    return from + (to - from) * soft(at / long)
  }
}

/// The waterfall at the dog's neck: pieces of its lines come loose there, fall across the grooves, crumble on the way
/// and are gone before the rim. The phone can't hear Apple Music, so they fall at the desktop's pace for a song unheard.
struct Waterfall {
  struct Bit { var across, down, size: Double }
  struct Piece {
    var age = 0.0, fallen = 0.0, pace = 0.0
    var step, own, reach, aside, from, long: Double
    var bits: [Bit]
    /// What share of its way it has fallen, and how strong it is.
    var way: Double { min(1, fallen / reach) }
    var strong: Double { soft(age / Waterfall.forms) * (1 - 0.35 * way) * soft((1 - way) / 0.25) }
  }
  private struct Column { var rows, busy, wait: Double; var falling: [Piece] = [] }

  private static let forms = 0.7, gathers = 1.1, fastest = 12.0, beat = 1.4, gap = 0.3, apart = 1.3
  private var columns: [Column]

  /// `room`: how many rows each column has under the neck's edge before the rim.
  init(room: [Double]) {
    columns = room.map { Column(rows: $0 + pow(.random(in: 0...1), 1.6) * 6, busy: .random(in: 0.55...1.6), wait: Self.lot()) }
    // It has been falling a while when it is first seen.
    for _ in 0..<400 { step(0.1) }
  }

  private static func lot() -> Double { -log(1 - .random(in: 0...0.98)) * gap }

  mutating func step(_ seconds: Double) {
    let quick = min(2, max(1, Self.beat * 1.25))
    for index in columns.indices {
      columns[index].wait -= seconds * columns[index].busy * Self.beat * 3
      if columns[index].wait <= 0, (columns[index].falling.last?.fallen ?? .infinity) >= Self.apart + 0.4 {
        let further = Double.random(in: 0...1) < 0.8 ? Double.random(in: 1...6) : 0
        columns[index].falling.append(Piece(
          step: [2, 2, 3, 4].randomElement()!, own: .random(in: 0.75...1.25), reach: columns[index].rows * .random(in: 0.45...1) + further,
          aside: .random(in: -0.5...0.5), from: .random(in: 0...1), long: 0.35 + 1.5 * pow(.random(in: 0...1), 1.7),
          bits: (0..<5).map { _ in Bit(across: .random(in: -1...1), down: .random(in: -1...1), size: .random(in: 0.55...1.3)) }))
        columns[index].wait = Self.lot()
      }
      var ahead = Double.infinity
      for at in columns[index].falling.indices {
        var piece = columns[index].falling[at]
        piece.age += seconds * quick
        let pace = min(Self.fastest, Self.beat * piece.step * piece.own) * soft((piece.age - Self.forms * 0.7) / Self.gathers)
        let next = max(piece.fallen, min(ahead - Self.apart, piece.fallen + pace * seconds))
        piece.pace = seconds > 0 ? (next - piece.fallen) / seconds : 0
        piece.fallen = next
        ahead = next
        columns[index].falling[at] = piece
      }
      while let first = columns[index].falling.first, first.fallen >= first.reach { columns[index].falling.removeFirst() }
    }
  }

  func pieces(in column: Int) -> [Piece] { columns[column].falling }
}

/// What the needle rubs off the record: fine grains that lie down on the grooves behind it and ride away as it turns.
struct NeedleGrains {
  struct Grain {
    var age = 0.0
    var behind, reach, slips, from, to, size, long, ink: Double
    var off: Double { from + (to - from) * (1 - exp(-age / 2.6)) }
    private var left: Double { min(1, (1 - behind / reach) / 0.35) }
    var shown: (size: Double, strong: Double) { (size * (0.6 + 0.4 * left), ink * left * soft(age / 0.45)) }
  }
  private(set) var grains: [Grain] = []
  private var rate = Wander(10, 40, every: 2.5)
  private var next = 0.0

  private static func lot() -> Double { -log(1 - .random(in: 0...0.98)) }
  // About the middle, most of them near it.
  private static func spread() -> Double { .random(in: 0...1) + .random(in: 0...1) + .random(in: 0...1) - 1.5 }

  /// Some seconds, in which the record went round by `turned`.
  mutating func step(_ seconds: Double, turned: Double) {
    for index in grains.indices {
      grains[index].age += seconds
      grains[index].behind += turned * (1 - grains[index].slips * exp(-grains[index].age / 2.6))
    }
    grains.removeAll { $0.behind >= $0.reach }
    next -= seconds * rate(seconds)
    while next <= 0 {
      grains.append(Grain(
        behind: .random(in: 0...0.006), reach: min(0.42, 0.045 + 0.09 * Self.lot()), slips: .random(in: -0.5...0.6),
        from: Self.spread() * 0.011, to: Self.spread() * (Double.random(in: 0...1) < 0.25 ? 0.13 : 0.05),
        size: 0.5 + 0.8 * pow(.random(in: 0...1), 2.5), long: .random(in: 0.8...1.5), ink: .random(in: 0.6...1)))
      next += Self.lot()
    }
  }

  mutating func clear() { grains = []; next = 0 }
}
