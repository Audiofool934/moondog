import MusicKit
import SwiftUI

/// The listening room. Before anything is said the record stands alone in the middle; once there are
/// words, it moves into the bar, small and still turning, and the conversation has the room.
struct RoomView: View {
  @Environment(Room.self) private var room
  @State private var draft = ""
  @State private var conversations = false
  @State private var settings = false
  @State private var offAir = false
  @State private var nowPlaying = false
  /// The record alone: whether it is open, and how far, from 0 in the room to 1 filling the screen.
  @State private var immersed = false
  /// The record alone is drawn, so the one it grows out of has stepped aside.
  @State private var risen = false
  /// On its way home, when it takes no more touches: a second one would cut the way short.
  @State private var closing = false
  @State private var openness: CGFloat = 0
  /// Where the record sits on screen, for the record alone to grow out of and return to.
  @State private var recordFrame = CGRect.zero
  @State private var viewport = CGSize.zero
  /// Where the top bar ends on screen, and the words with it.
  @State private var topEdge: CGFloat = 0
  @Namespace private var space
  /// Where the giant record's rim runs, which the words end above, and how wide the composer is.
  @State private var rim: CGFloat = 0
  @State private var composerWidth: CGFloat = 0
  @State private var band: CGFloat = 0
  @State private var composing = false
  @State private var scroll = ScrollPosition(edge: .bottom)
  /// How many messages were sent from here; each brings the conversation back to its end.
  @State private var sent = 0
  @Environment(\.colorScheme) private var scheme

  /// The record's width in the bar over a conversation.
  private static let small: CGFloat = 62

  var body: some View {
    ZStack {
      ZStack {
        Color.paper
        Mood(palette: lit, playing: room.player.state.playing)
      }
      .ignoresSafeArea()
      conversation
        // The room steps back while the record has the screen.
        .opacity(1 - openness)
        .scaleEffect(1 - openness * 0.04)
        .allowsHitTesting(!immersed)
        .accessibilityHidden(immersed)
      if immersed {
        ImmersiveLayer(openness: $openness, from: recordFrame, close: closeRecord, ready: raiseRecord)
          .allowsHitTesting(!closing)
      }
    }
    .statusBarHidden(immersed)
    .persistentSystemOverlays(immersed ? .hidden : .automatic)
    .sheet(isPresented: $conversations) { SidebarView() }
    .sheet(isPresented: $settings) { SettingsView() }
    .confirmationDialog("Go off air?", isPresented: $offAir, titleVisibility: .visible) {
      Button("Go off air", role: .destructive) { room.goOffAir() }
    } message: {
      Text("Moondog stops making music for the stream.")
    }
    // Words the Mac couldn't take yet come back to the composer.
    .onChange(of: room.returned) { _, words in
      guard let words else { return }
      draft = words
      room.returned = nil
    }
    .sheet(isPresented: $nowPlaying) {
      // The song opens out of its cover and goes back into it.
      NowPlayingView().navigationTransition(.zoom(sourceID: "song", in: space))
    }
  }

  private func openRecord() {
    composing = false
    immersed = true
  }

  /// Only once it is drawn: its first picture takes a moment, and it would miss the start of its way.
  private func raiseRecord() {
    guard immersed else { return }
    risen = true
    withAnimation(.spring(duration: 0.55, bounce: 0.16)) { openness = 1 }
  }

  private func closeRecord() {
    guard risen else { return immersed = false }
    guard !closing else { return }
    closing = true
    withAnimation(.spring(duration: 0.5, bounce: 0.12)) { openness = 0 } completion: {
      immersed = false
      risen = false
      closing = false
    }
  }

  private var conversation: some View {
    ScrollView {
      VStack(alignment: .leading, spacing: 0) {
        if empty { record(width: quietWidth, quiet: true) }
        status
        ForEach(Array(room.messages.enumerated()), id: \.offset) { _, message in
          MessageView(message: message)
        }
        if let turn = room.turn {
          MessageView(message: Message(role: "user", text: turn.user))
          if turn.assistant.isEmpty {
            working
          } else {
            MessageView(message: Message(role: "assistant", text: turn.assistant))
          }
        }
        if let notice = room.notice {
          Text(notice)
            .font(.callout)
            .foregroundStyle(Color.text3)
            .textSelection(.enabled)
            .padding(.top, 20)
        }
      }
      .padding(.horizontal, 22)
      .padding(.top, empty ? 0 : 8)
      .padding(.bottom, 24)
      // A short conversation hangs from the bar rather than sinking to the composer.
      .frame(minHeight: viewport.height, alignment: .top)
      // A tap anywhere in the conversation puts the keyboard away.
      .contentShape(.rect)
      .onTapGesture { composing = false }
    }
    // The marks at the top stand on the paper itself, so the words end under them, as a page ends at its margin.
    // Below they end at the rim of the record the song and the composer stand on.
    .scrollEdgeEffectHidden(true, for: .top)
    .mask {
      GeometryReader { proxy in
        let top = max(0, topEdge - proxy.frame(in: .global).minY)
        let under = max(0, proxy.frame(in: .global).maxY - rim)
        VStack(spacing: 0) {
          Color.clear.frame(height: max(0, top - 10))
          LinearGradient(colors: [.clear, .black], startPoint: .top, endPoint: .bottom).frame(height: 26)
          Color.black
          LinearGradient(colors: [.black, .clear], startPoint: .top, endPoint: .bottom).frame(height: 26)
          Color.clear.frame(height: under)
        }
      }
      .ignoresSafeArea()
    }
    .onScrollGeometryChange(for: CGSize.self) { $0.containerSize } action: { _, size in
      viewport = size
    }
    .scrollPosition($scroll)
    .onChange(of: sent) { withAnimation(.smooth(duration: 0.4)) { scroll.scrollTo(edge: .bottom) } }
    .defaultScrollAnchor(.bottom)
    .defaultScrollAnchor(.bottom, for: .sizeChanges)
    .scrollDismissesKeyboard(.interactively)
    .safeAreaInset(edge: .bottom, spacing: 0) {
      VStack(spacing: 0) {
        // The rim and the grooves under it.
        Color.clear.frame(height: 26)
        if room.player.state.current != nil {
          // On the same record as the words, a band further out.
          NowPlayingBar(arc: EdgeArc(width: composerWidth, out: EdgeGrooves.between + NowPlayingBar.height), space: space) { nowPlaying = true }
            .padding(.bottom, EdgeGrooves.between)
            .transition(.opacity)
        }
        composer
      }
      .onGeometryChange(for: CGFloat.self) { $0.frame(in: .global).minY } action: { rim = $0 }
      .animation(.smooth(duration: 0.45), value: room.player.state.current == nil)
    }
    .safeAreaInset(edge: .top, spacing: 0) {
      bar.onGeometryChange(for: CGFloat.self) { $0.frame(in: .global).maxY } action: { topEdge = $0 }
    }
    // Over the bar, so the large record can grow small on its way there.
    .overlay(alignment: .top) {
      // The record is its own button, as it is in a quiet room: a disc already, it needs none under it.
      if !empty {
        record(width: Self.small, quiet: false)
          // Its frame holds the arm too, so the disc alone is what goes in the middle.
          .offset(x: Self.small * LogoFigure.box.midX / LogoFigure.box.width)
          .foregroundStyle(Color.text)
          .padding(.top, 4)
      }
    }
    // It moves for a first message and for a new conversation. One that was already there, as when the app opens, is
    // simply shown: the large record would cross its words.
    .animation(empty || room.turn != nil ? .smooth(duration: 0.5) : nil, value: empty)
  }

  // MARK: Parts

  // Conversations and a new one on the left, On Air and the record alone on the right, and over a
  // conversation the record between them.
  private var bar: some View {
    HStack(spacing: 4) {
      InkMark(symbol: "list.bullet", label: "Conversations") { conversations = true }
      // A room with nothing said is already a new conversation.
      if !empty {
        InkMark(symbol: "square.and.pencil", label: "New conversation") {
          composing = false
          room.newConversation()
        }
        .disabled(!room.online || room.turn != nil)
      }
      Spacer()
      if room.onAir != nil {
        // The light over a studio's door.
        Button { offAir = true } label: {
          HStack(spacing: 6) {
            Circle().fill(Color.text).frame(width: 7, height: 7)
            Text("On Air").font(.subheadline.weight(.semibold))
          }
          .padding(.horizontal, 8)
          .frame(height: 44)
          .contentShape(.rect)
        }
        .buttonStyle(InkStyle())
        .accessibilityHint(Text("Goes off air"))
      } else if room.canMakeMusic && room.model.configured {
        InkMark(symbol: "dot.radiowaves.left.and.right", label: "Go on air") {
          composing = false
          room.goOnAir()
        }
        .disabled(!room.online || room.turn != nil)
      }
      InkMark(symbol: "arrow.up.left.and.arrow.down.right", label: "The record alone") { openRecord() }
    }
    // Over a conversation the bar is as tall as the small record, which lies in its middle from over it.
    .frame(minHeight: empty ? nil : Self.small)
    // The marks' own edges, not the room for a finger, line up with the words.
    .padding(.horizontal, 10)
    .padding(.top, empty ? 0 : 4)
    .padding(.bottom, 6)
  }

  /// The cover's colours light the room while its song is loaded.
  private var lit: [Tone]? { room.player.state.current == nil ? nil : room.player.palette }

  private var armDown: Bool { room.player.state.playing || room.cued }

  private var empty: Bool { room.messages.isEmpty && room.turn == nil }

  /// The record's width in a quiet room: most of the screen, less while the keyboard is up.
  private var quietWidth: CGFloat {
    min(max(0, viewport.width - 44) * 0.8, viewport.height * 0.5, 340)
  }

  /// The record, wherever it is: a tap plays or pauses what is loaded, or with nothing loaded asks Moondog to pick.
  private func record(width: CGFloat, quiet: Bool) -> some View {
    let reach = EngravedRecord.reach(width)
    return Button {
      composing = false
      room.record()
    } label: {
      Group {
        // This small, the engraving's lines run together, so the logo's own small version stands in.
        if quiet {
          EngravedRecord(playing: room.player.state.playing, armDown: armDown, palette: lit, hidden: immersed)
        } else {
          RecordMark(playing: room.player.state.playing && !immersed, armDown: armDown)
        }
      }
      .frame(width: width)
      .contentShape(.circle)
    }
    .buttonStyle(.plain)
    // Each keeps its own size and they share a centre, so the one fades into the other instead of beside it.
    .matchedGeometryEffect(id: "record", in: space, properties: .position)
    // The record alone grows out of this one, which steps aside meanwhile.
    .onGeometryChange(for: CGRect.self) { $0.frame(in: .global) } action: { frame in
      // The large one still tells its place while it leaves for the small one, and the other way round.
      guard quiet == empty else { return }
      // The disc's own place: the small version's frame holds its arm too.
      let box = LogoFigure.box, unit = frame.width / box.width
      recordFrame = quiet ? frame : CGRect(x: frame.minX + (-1 - box.minX) * unit, y: frame.minY + (-1 - box.minY) * unit, width: 2 * unit, height: 2 * unit)
    }
    .opacity(risen ? 0 : 1)
    .disabled(!room.online && room.player.state.current == nil)
    .sensoryFeedback(.impact(weight: .light), trigger: armDown)
    .accessibilityLabel(Text(room.player.state.current == nil ? "Play something" : room.player.state.playing ? "Pause" : "Play"))
    // In a quiet room the disc itself sits in the middle, with as much room below it as the arm takes above.
    .padding(.vertical, quiet ? reach + 14 : 0)
    .frame(maxWidth: quiet ? .infinity : nil)
    .frame(minHeight: quiet ? max(0, viewport.height - 60) : nil)
  }

  @ViewBuilder private var status: some View {
    let text: LocalizedStringKey? = switch room.link {
    case .refused: "Your Mac didn't accept this pairing key."
    case .connecting: "Waiting for your Mac"
    case .online:
      switch room.player.access {
      case .notDetermined: "Allow Apple Music"
      case .denied, .restricted: "Apple Music is off for Moondog"
      case .needsSubscription: "Playing whole songs needs an Apple Music subscription."
      default: nil
      }
    }
    if let text {
      Button {
        if room.link == .online && room.player.access == .notDetermined {
          Task { await room.player.refreshAccess(request: true); room.setActive(true) }
        } else {
          settings = true
        }
      } label: {
        HStack(spacing: 8) {
          if room.link == .connecting { ScratchMark() }
          Text(text)
        }
        .font(.callout)
        .foregroundStyle(Color.text2)
        .frame(maxWidth: .infinity)
        .frame(minHeight: 44)
      }
      .buttonStyle(.plain)
    }
  }

  private var working: some View {
    HStack(spacing: 8) {
      ScratchMark()
      Text(room.hostLine)
    }
    .font(.callout)
    .foregroundStyle(Color.text2)
    .padding(.top, 4)
    .transition(.opacity)
  }

  /// The edge of a giant record: the words stand on the band between its grooves and follow its curve, with the
  /// model's mark on one side and the send button on the other, as far from the middle.
  private var composer: some View {
    let arc = EdgeArc(width: composerWidth), side: CGFloat = 44, inset: CGFloat = 14, start = inset + side + 8
    return HStack(alignment: .bottom, spacing: 0) {
      // Its place is kept until the models are known, so the words stay in the middle.
      Color.clear
        .frame(width: side, height: side)
        .overlay { ModelMenu() }
        .onEdge(arc, x: inset + side / 2)
      BentField(text: $draft, focused: $composing, placeholder: String(localized: "Ask Moondog"), arc: arc, start: start, send: send)
        .padding(.horizontal, 8)
        // The room the outer words hang into isn't the band's.
        .padding(.bottom, -arc.drop(at: start))
      Button { if room.turn != nil { room.cancel() } else { send() } } label: {
        DiscArt(symbol: room.turn != nil ? "stop.fill" : "arrow.up", enabled: canSend || room.turn != nil)
          .frame(width: 38, height: 38)
          .frame(width: side, height: side)
          .contentShape(.circle)
      }
      .buttonStyle(PressedStyle())
      .disabled(room.turn == nil && !canSend)
      .accessibilityLabel(Text(room.turn != nil ? "Stop" : "Send"))
      .onEdge(arc, x: composerWidth - inset - side / 2)
    }
    .padding(.horizontal, inset)
    .onGeometryChange(for: CGSize.self) { $0.size } action: { size in
      composerWidth = size.width
      band = size.height
    }
    .padding(.bottom, arc.sag + 6)
    .background(alignment: .top) {
      EdgeGrooves(arc: arc, band: band, song: NowPlayingBar.height, playing: room.player.state.current != nil, tint: lit.map { CoverPalette.grooves($0, dark: scheme == .dark) }, dark: scheme == .dark)
        .padding(.top, -EdgeGrooves.over(song: NowPlayingBar.height))
        .ignoresSafeArea(.container, edges: .bottom)
        .accessibilityHidden(true)
    }
  }

  private var canSend: Bool { room.online && !draft.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty }

  private func send() {
    if room.prompt(draft) {
      draft = ""
      sent += 1
      // The reply is what to read next, not the keyboard.
      composing = false
    }
  }
}

private struct PressedStyle: ButtonStyle {
  func makeBody(configuration: Configuration) -> some View {
    configuration.label.opacity(configuration.isPressed ? 0.7 : 1)
  }
}

/// One message, set as a printed conversation is: the listener's words plain and to the right, Moondog's as a page.
/// Side and typeface tell them apart, so neither needs a bubble.
struct MessageView: View {
  var message: Message

  var body: some View {
    switch message.role {
    case "user":
      Text(message.text)
        .font(.body.weight(.medium))
        .foregroundStyle(Color.text)
        .textSelection(.enabled)
        .frame(maxWidth: .infinity, alignment: .trailing)
        .padding(.leading, 72)
        .padding(.top, 32)
        .padding(.bottom, 18)
    case "assistant":
      Text(Self.markdown(message.text))
        .page(.reply)
        .lineSpacing(6)
        .foregroundStyle(Color.text)
        .textSelection(.enabled)
        .frame(maxWidth: .infinity, alignment: .leading)
    default:
      Text(message.text)
        .font(.callout)
        .foregroundStyle(Color.text3)
        .textSelection(.enabled)
        .padding(.top, 8)
    }
  }

  static func markdown(_ text: String) -> AttributedString {
    let options = AttributedString.MarkdownParsingOptions(interpretedSyntax: .inlineOnlyPreservingWhitespace)
    guard let parsed = try? AttributedString(markdown: text, options: options) else { return AttributedString(text) }
    // Chinese has no slanted letters: asked for them, the system leaves the page's Song face for its sans.
    var shown = parsed
    for (intent, range) in parsed.runs[\.inlinePresentationIntent] {
      guard let intent, intent.contains(.emphasized) else { continue }
      for at in parsed.characters[range].indices where parsed.characters[at].isChinese {
        shown[at..<parsed.characters.index(after: at)].inlinePresentationIntent = intent.subtracting(.emphasized)
      }
    }
    return shown
  }
}

private extension Character {
  /// A Chinese character or its punctuation.
  var isChinese: Bool {
    guard let code = unicodeScalars.first?.value else { return false }
    return (0x2E80...0x9FFF).contains(code) || (0xF900...0xFAFF).contains(code) || (0xFF00...0xFFEF).contains(code)
      || (0x20000...0x3FFFF).contains(code)
  }
}

/// The shown conversation's model, as the desktop composer shows it: its maker's mark beside the send
/// button, and a menu of the models set up on the Mac, each by its mark and name, with the thinking levels
/// of the one chosen.
private struct ModelMenu: View {
  @Environment(Room.self) private var room

  var body: some View {
    if !room.models.isEmpty || room.model.model != nil {
      Menu {
        Picker("Model", selection: Binding(get: { current?.id ?? "" }, set: { id in
          if let choice = room.models.first(where: { $0.id == id }) { room.choose(choice) }
        })) {
          ForEach(room.models) { choice in
            Label {
              Text(verbatim: label(choice))
            } icon: {
              ModelMarks.image(provider: choice.provider, model: choice.model)
            }
            .tag(choice.id)
          }
        }
        .pickerStyle(.inline)
        if room.model.effortLevels.count > 1 {
          Picker("Thinking", selection: Binding(get: { room.model.effort ?? "default" }, set: { room.choose(effort: $0) })) {
            Text("Default").tag("default")
            ForEach(room.model.effortLevels, id: \.self) { level in
              Text(Self.effortName(level)).tag(level)
            }
          }
          .pickerStyle(.menu)
        }
      } label: {
        ModelMark(provider: room.model.provider ?? "", model: room.model.model ?? "")
          .frame(width: 19, height: 19)
          .foregroundStyle(Color.text2)
          .frame(width: 44, height: 44)
          .contentShape(.rect)
      }
      .accessibilityLabel(Text("Model"))
      .accessibilityValue(Text(verbatim: shown))
      .onAppear { if room.models.isEmpty { room.refreshModels() } }
    }
  }

  private var current: ModelChoice? {
    room.models.first { $0.provider == room.model.provider && $0.model == room.model.model }
  }

  /// The model's own name, with its provider's when two share one, as on the desktop.
  private func label(_ choice: ModelChoice) -> String {
    room.models.filter { $0.name == choice.name }.count > 1 ? "\(choice.name) · \(choice.providerName)" : choice.name
  }

  private var shown: String { current?.name ?? room.model.model ?? "" }

  private static func effortName(_ level: String) -> String {
    switch level {
    case "off": String(localized: "Off")
    case "low": String(localized: "Low")
    case "medium": String(localized: "Medium")
    case "high": String(localized: "High")
    case "xhigh": String(localized: "Extra high")
    case "max": String(localized: "Max")
    default: level
    }
  }
}
