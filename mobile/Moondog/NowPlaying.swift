import MusicKit
import SwiftUI

/// The album sleeve: the cover is the one picture of what plays, nearly square, resting on the paper.
struct Sleeve: View {
  var artwork: Artwork? = nil
  /// The catalog's picture, for a song played as a preview or listed in the library.
  var cover: URL? = nil
  var size: CGFloat
  /// Its corners; a sleeve inside a rounded bar takes the bar's radius less its inset, so the curves stay parallel.
  var corner: CGFloat?

  var body: some View {
    Group {
      if let artwork {
        ArtworkImage(artwork, width: size, height: size)
      } else if let cover {
        AsyncImage(url: cover) { image in
          image.resizable().scaledToFill()
        } placeholder: {
          Color.wash
        }
      } else {
        // No cover yet, as in Simulator: the record stands in for the sleeve.
        Color.wash.overlay {
          RecordMark(playing: false, armDown: false)
            .padding(size * 0.22)
            // Faded as one picture: the dog's parts overlap, and faded one by one they'd show it.
            .compositingGroup()
            .opacity(0.16)
        }
      }
    }
    .frame(width: size, height: size)
    .clipShape(.rect(cornerRadius: corner ?? (size > 100 ? 8 : 4)))
    .shadow(color: .black.opacity(size > 100 ? 0.22 : 0.1), radius: size > 100 ? 18 : 3, y: size > 100 ? 12 : 1)
    .accessibilityHidden(true)
  }
}

/// The song and its two most used controls, on a band of the composer's record, just outside the words'.
struct NowPlayingBar: View {
  @Environment(Room.self) private var room
  @Environment(\.dynamicTypeSize) private var textSize
  var arc: EdgeArc
  /// Where the song in full opens from: its cover.
  var space: Namespace.ID
  var open: () -> Void
  private static let cover: CGFloat = 40
  // The cover stands over the model's mark, and the last button over the send button.
  private static let inset: CGFloat = 14, side: CGFloat = 44, gap: CGFloat = 8

  /// The band's height, with room for larger text.
  static var height: CGFloat { max(48, BentLines.height + 8) }

  var body: some View {
    let _ = textSize
    let state = room.player.state
    let height = Self.height, start = Self.inset + Self.side + Self.gap, last = arc.width - Self.inset - Self.side / 2
    let hang = arc.drop(at: Self.inset)
    HStack(alignment: .top, spacing: 0) {
      Button(action: open) {
        HStack(alignment: .top, spacing: Self.gap) {
          // Round, as the label of the record it lies on.
          Sleeve(artwork: room.player.artwork, cover: room.player.coverURL, size: Self.cover, corner: Self.cover / 2)
            .matchedTransitionSource(id: "song", in: space) { $0.clipShape(.rect(cornerRadius: Self.cover / 2)) }
            .frame(width: Self.side, height: height)
            .onEdge(arc, x: Self.inset + Self.side / 2)
          BentLines(title: state.current?.title ?? "", artist: state.current?.artist ?? "", arc: arc, start: start)
            // The words nearer the ends hang lower than the middle ones.
            .frame(height: BentLines.height + hang)
            .padding(.top, (height - BentLines.height) / 2)
        }
        .frame(height: height + hang, alignment: .top)
        .contentShape(.rect)
      }
      .buttonStyle(.plain)
      .accessibilityLabel(Text(verbatim: [state.current?.title, state.current?.artist].compactMap { $0 }.joined(separator: ", ")))
      .accessibilityHint(Text("Shows the song and what comes next"))
      .padding(.trailing, Self.gap)
      PlayerButton(symbol: state.playing ? "pause.fill" : "play.fill", label: state.playing ? "Pause" : "Play") {
        room.control(state.playing ? "pause" : "resume")
      }
      .frame(width: Self.side, height: height)
      .onEdge(arc, x: last - Self.side)
      PlayerButton(symbol: "forward.fill", label: "Next song") { room.control("next") }
        .disabled(state.upNext.isEmpty)
        .frame(width: Self.side, height: height)
        .onEdge(arc, x: last)
    }
    .padding(.horizontal, Self.inset)
    .frame(height: height, alignment: .top)
  }
}

struct PlayerButton: View {
  var symbol: String
  var label: LocalizedStringKey
  var size: CGFloat = 17
  var action: () -> Void

  var body: some View {
    Button(action: action) {
      Image(systemName: symbol)
        .font(.system(size: size))
        .contentTransition(.symbolEffect(.replace))
        .frame(width: max(44, size * 2.2), height: max(44, size * 2.2))
        .contentShape(.rect)
    }
    .buttonStyle(.plain)
    .foregroundStyle(Color.text)
    .accessibilityLabel(Text(label))
  }
}

/// The song in full: the sleeve, and under it the edge of the record it came from. The outer groove is where the song
/// is, and the controls stand on the band inside it. What comes next follows as a list.
struct NowPlayingView: View {
  @Environment(Room.self) private var room
  @Environment(\.dismiss) private var dismiss
  /// The song last saved from here, so its button shows it is kept.
  @State private var saved: Track?
  @State private var width: CGFloat = 0
  private static let margin: CGFloat = 32

  var body: some View {
    let state = room.player.state
    ScrollView {
      VStack(alignment: .leading, spacing: 0) {
        VStack(alignment: .leading, spacing: 0) {
          GeometryReader { proxy in
            Sleeve(artwork: room.player.artwork, cover: room.player.coverURL, size: proxy.size.width, corner: 4)
          }
          .aspectRatio(1, contentMode: .fit)
          .padding(.top, 36)
          .padding(.bottom, 26)

          HStack(alignment: .top) {
            VStack(alignment: .leading, spacing: 2) {
              Text(state.current?.title ?? "")
                .font(.title)
                .foregroundStyle(Color.text)
              Text(state.current?.artist ?? "")
                .font(.body)
                .foregroundStyle(Color.text2)
            }
            Spacer(minLength: 12)
            // The song shown, kept in Saved on the Mac, as the desktop's save button does.
            InkMark(symbol: saved == state.current ? "bookmark.fill" : "bookmark", label: "Save to the library", size: 20) {
              room.savePlaying()
              saved = state.current
            }
            .disabled(!room.online || state.current?.keepRef == nil)
            .accessibilityAddTraits(saved == state.current ? .isSelected : [])
            // Its edge in line with the sleeve's.
            .padding(.trailing, -14)
          }
        }
        .padding(.horizontal, Self.margin)

        edge
          .padding(.top, 24)

        if !state.upNext.isEmpty {
          next(state.upNext)
            .padding(.horizontal, Self.margin)
            .padding(.top, 20)
        }
      }
      .padding(.bottom, 32)
      .onGeometryChange(for: CGFloat.self) { $0.size.width } action: { width = $0 }
    }
    .background {
      ZStack {
        Color.paper
        Mood(palette: room.player.palette, playing: state.playing)
      }
      .ignoresSafeArea()
    }
    .presentationDragIndicator(.visible)
    .presentationBackground(Color.paper)
    .onChange(of: state.current == nil) { _, gone in if gone { dismiss() } }
  }

  private var edge: some View {
    let state = room.player.state, arc = EdgeArc(width: width), middle = width / 2
    return ZStack(alignment: .topLeading) {
      GrooveProgress(player: room.player, arc: arc, margin: Self.margin)
      PlayerButton(symbol: "backward.fill", label: "Previous song", size: 24) { room.control("previous") }
        .place(on: arc, x: middle - 96, y: 66)
      DiscButton(symbol: state.playing ? "pause.fill" : "play.fill", label: state.playing ? "Pause" : "Play", size: 76) {
        room.control(state.playing ? "pause" : "resume")
      }
      .place(on: arc, x: middle, y: 66)
      PlayerButton(symbol: "forward.fill", label: "Next song", size: 24) { room.control("next") }
        .disabled(state.upNext.isEmpty)
        .place(on: arc, x: middle + 96, y: 66)
    }
    .frame(height: 110)
  }

  private func next(_ songs: [(position: Int, track: Track)]) -> some View {
    VStack(alignment: .leading, spacing: 0) {
      Text("Up next")
        .font(.footnote)
        .foregroundStyle(Color.text3)
        .padding(.bottom, 6)
      ForEach(songs, id: \.position) { position, track in
        // A tap plays it now; a long press takes it out, as on the desktop.
        Button { room.player.jump(to: position) } label: {
          HStack(spacing: 6) {
            if track.made { Image(systemName: "waveform").foregroundStyle(Color.text3) }
            Text(track.title).foregroundStyle(Color.text).layoutPriority(1)
            Text(track.artist).foregroundStyle(Color.text2)
            Spacer(minLength: 0)
          }
          .font(.subheadline)
          .lineLimit(1)
          .frame(minHeight: 44)
          .contentShape(.rect)
        }
        .buttonStyle(.plain)
        .contextMenu {
          Button(role: .destructive) { room.player.remove(at: position) } label: {
            Label("Take out of Up next", systemImage: "minus.circle")
          }
        }
      }
    }
  }
}

private extension View {
  /// Stands `y` points inside the record's edge, turned as the edge is there.
  func place(on arc: EdgeArc, x: CGFloat, y: CGFloat) -> some View {
    let place = arc.bend(CGPoint(x: x, y: y))
    return rotationEffect(.radians(place.turn)).position(place.point)
  }
}

/// Where the song is: the record's outer groove, inked as far as it has played, with the time at either end.
private struct GrooveProgress: View {
  var player: Player
  var arc: EdgeArc
  var margin: CGFloat

  var body: some View {
    TimelineView(.periodic(from: .now, by: 0.5)) { _ in
      let (elapsed, duration) = player.position()
      let part = min(1, max(0, duration.map { elapsed / max($0, 1) } ?? 0))
      ZStack(alignment: .topLeading) {
        // A little taller than the groove, for the needle on its highest point.
        Canvas { context, _ in
          context.translateBy(x: 0, y: 6)
          // The grooves run past the screen, as the record does; only the outer one tells the time.
          for (depth, strength) in [(CGFloat(0), 0.26), (5, 0.16), (10, 0.09)] {
            context.stroke(groove(from: -2, to: arc.width + 2, depth: depth), with: .color(.ink.opacity(strength)), lineWidth: 1)
          }
          let at = margin + (arc.width - margin * 2) * part
          context.stroke(groove(from: margin, to: at, depth: 0), with: .color(.ink.opacity(0.9)), style: StrokeStyle(lineWidth: 2.5, lineCap: .round))
          let needle = arc.bend(CGPoint(x: at, y: 0)).point
          context.fill(Path(ellipseIn: CGRect(x: needle.x - 4, y: needle.y - 4, width: 8, height: 8)), with: .color(.ink))
        }
        .padding(.top, -6)
        time(Self.time(elapsed), x: margin + 16)
        if let duration { time("-" + Self.time(max(0, duration - elapsed)), x: arc.width - margin - 18) }
      }
    }
    .accessibilityElement(children: .combine)
  }

  private func time(_ words: String, x: CGFloat) -> some View {
    Text(verbatim: words)
      .font(.caption.monospacedDigit())
      .foregroundStyle(Color.text3)
      // They stand between the grooves and the buttons, which don't grow.
      .dynamicTypeSize(...DynamicTypeSize.xLarge)
      .fixedSize()
      .place(on: arc, x: x, y: 26)
  }

  private func groove(from: CGFloat, to: CGFloat, depth: CGFloat) -> Path {
    Path { path in
      guard arc.width > 0, to > from else { return }
      let steps = max(2, Int((to - from) / 6))
      path.addLines((0...steps).map { arc.bend(CGPoint(x: from + (to - from) * CGFloat($0) / CGFloat(steps), y: depth)).point })
    }
  }

  private static func time(_ seconds: TimeInterval) -> String {
    Duration.seconds(seconds.rounded(.down)).formatted(.time(pattern: .minuteSecond))
  }
}
