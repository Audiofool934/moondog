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

/// The song in full: the sleeve, where the song is, the controls, and what comes next.
struct NowPlayingView: View {
  @Environment(Room.self) private var room
  @Environment(\.dismiss) private var dismiss
  /// The song last saved from here, so its button shows it is kept.
  @State private var saved: Track?

  var body: some View {
    let state = room.player.state
    ScrollView {
      VStack(alignment: .leading, spacing: 0) {
        GeometryReader { proxy in
          Sleeve(artwork: room.player.artwork, cover: room.player.coverURL, size: proxy.size.width)
        }
        .aspectRatio(1, contentMode: .fit)
        .padding(.top, 36)
        .padding(.bottom, 28)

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
          PlayerButton(symbol: saved == state.current ? "bookmark.fill" : "bookmark", label: "Save to the library", size: 20) {
            room.savePlaying()
            saved = state.current
          }
          .disabled(!room.online || state.current?.keepRef == nil)
          .glassEffect(.regular.interactive(), in: .circle)
        }

        Progress(player: room.player, playing: state.playing)
          .padding(.top, 22)

        GlassEffectContainer(spacing: 12) { HStack(spacing: 20) {
          PlayerButton(symbol: "backward.fill", label: "Previous song", size: 24) { room.control("previous") }
            .glassEffect(.regular.interactive(), in: .circle)
          PlayerButton(symbol: state.playing ? "pause.fill" : "play.fill", label: state.playing ? "Pause" : "Play", size: 34) {
            room.control(state.playing ? "pause" : "resume")
          }
          .glassEffect(.regular.interactive(), in: .circle)
          PlayerButton(symbol: "forward.fill", label: "Next song", size: 24) { room.control("next") }
            .disabled(state.upNext.isEmpty)
            .glassEffect(.regular.interactive(), in: .circle)
        } }
        .frame(maxWidth: .infinity)
        .padding(.top, 20)

        if !state.upNext.isEmpty {
          Text("Up next")
            .font(.footnote)
            .foregroundStyle(Color.text3)
            .padding(.top, 28)
            .padding(.bottom, 6)
          ForEach(state.upNext, id: \.position) { position, track in
            // A tap plays it now; a long press takes it out, as on the desktop.
            Button { room.player.jump(to: position) } label: {
              HStack(spacing: 6) {
                if track.made { Image(systemName: "waveform").foregroundStyle(Color.text3) }
                Text(track.title).foregroundStyle(Color.text)
                Text(track.artist).foregroundStyle(Color.text2)
                Spacer(minLength: 0)
              }
              .font(.subheadline)
              .lineLimit(1)
              .padding(.vertical, 7)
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
      .padding(.horizontal, 32)
      .padding(.bottom, 32)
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
}

/// Where the song is: a hairline that fills, with the time on either side.
private struct Progress: View {
  var player: Player
  var playing: Bool

  var body: some View {
    TimelineView(.periodic(from: .now, by: 0.5)) { _ in
      let (elapsed, duration) = player.position()
      VStack(spacing: 6) {
        GeometryReader { proxy in
          ZStack(alignment: .leading) {
            Capsule().fill(Color.wash)
            Capsule().fill(Color.text2)
              .frame(width: proxy.size.width * min(1, duration.map { elapsed / max($0, 1) } ?? 0))
          }
        }
        .frame(height: 3)
        HStack {
          Text(Self.time(elapsed))
          Spacer()
          if let duration { Text("-" + Self.time(max(0, duration - elapsed))) }
        }
        .font(.caption.monospacedDigit())
        .foregroundStyle(Color.text3)
      }
    }
    .accessibilityElement(children: .combine)
  }

  static func time(_ seconds: TimeInterval) -> String {
    Duration.seconds(seconds.rounded(.down)).formatted(.time(pattern: .minuteSecond))
  }
}
