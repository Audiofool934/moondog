import SwiftUI
import UIKit

// The app's own controls. Moondog is ink on paper and one record, so a control is a mark or a word in ink, and
// what starts music or a reply is a record. Nothing stands on a plate of its own: no glass, no capsules.

/// A mark in ink, with room around it for a finger.
struct InkMark: View {
  var symbol: String
  var label: LocalizedStringKey
  var size: CGFloat = 18
  var action: () -> Void

  var body: some View {
    Button(action: action) { Self.art(symbol, size: size) }
      .buttonStyle(InkStyle())
      .accessibilityLabel(Text(label))
  }

  static func art(_ symbol: String, size: CGFloat = 18) -> some View {
    Image(systemName: symbol)
      .font(.system(size: size))
      .frame(width: 44, height: 44)
      .contentShape(.rect)
  }
}

/// A word that does something, or anything else pressed in ink: it pales under the finger, and when it can't be used.
struct InkStyle: ButtonStyle {
  @Environment(\.isEnabled) private var enabled

  func makeBody(configuration: Configuration) -> some View {
    configuration.label
      .foregroundStyle(Color.text)
      .opacity(enabled ? configuration.isPressed ? 0.45 : 1 : 0.35)
  }
}

/// A line of its own that does something.
struct InkLine: View {
  var words: LocalizedStringKey
  var symbol: String
  var action: () -> Void

  var body: some View {
    Button(action: action) {
      HStack(spacing: 10) {
        Image(systemName: symbol).frame(width: 22, alignment: .leading)
        Text(words)
      }
      .frame(minHeight: 44)
      .contentShape(.rect)
    }
    .buttonStyle(InkStyle())
  }
}

extension View {
  /// The way back from a page in a sheet: a bare mark at the text's margin in place of the system's glass one.
  /// Hiding the system's button also turns off the swipe from the edge, so that is turned on again.
  func inkBack(_ action: @escaping () -> Void) -> some View {
    navigationBarBackButtonHidden()
      .toolbar {
        ToolbarItem(placement: .topBarLeading) {
          InkMark(symbol: "chevron.left", label: "Back", action: action).offset(x: -7)
        }
        .sharedBackgroundVisibility(.hidden)
      }
      .background(SwipeBack())
  }
}

private struct SwipeBack: UIViewControllerRepresentable {
  func makeUIViewController(context: Context) -> Page { Page() }
  func updateUIViewController(_ page: Page, context: Context) {}

  final class Page: UIViewController {
    override func viewDidAppear(_ animated: Bool) {
      super.viewDidAppear(animated)
      navigationController?.interactivePopGestureRecognizer?.delegate = Edge.shared
      navigationController?.interactivePopGestureRecognizer?.isEnabled = true
    }
  }

  /// Shared, as the recognizer doesn't keep its delegate. With nothing to go back to, the swipe does nothing.
  final class Edge: NSObject, UIGestureRecognizerDelegate {
    static let shared = Edge()
    func gestureRecognizerShouldBegin(_ gesture: UIGestureRecognizer) -> Bool {
      ((gesture.view?.next as? UINavigationController)?.viewControllers.count ?? 0) > 1
    }
  }
}

/// The one thing a form is for: words printed in paper on a block of ink, square as a sleeve.
struct PrintStyle: ButtonStyle {
  @Environment(\.isEnabled) private var enabled

  func makeBody(configuration: Configuration) -> some View {
    configuration.label
      .font(.body.weight(.medium))
      .foregroundStyle(Color.paper)
      .padding(.horizontal, 20)
      .frame(minHeight: 50)
      .background(Color.ink, in: .rect(cornerRadius: 4))
      .opacity(enabled ? configuration.isPressed ? 0.7 : 1 : 0.35)
  }
}

/// A button that is a record, such as the one that starts a playlist.
struct DiscButton: View {
  var symbol: String
  var label: LocalizedStringKey
  var size: CGFloat
  var action: () -> Void
  @Environment(\.isEnabled) private var enabled

  var body: some View {
    Button(action: action) {
      DiscArt(symbol: symbol, enabled: enabled, glyph: size * 0.3)
        .frame(width: size, height: size)
        .contentShape(.circle)
    }
    .buttonStyle(DiscStyle())
    .accessibilityLabel(Text(label))
  }

  private struct DiscStyle: ButtonStyle {
    func makeBody(configuration: Configuration) -> some View { configuration.label.opacity(configuration.isPressed ? 0.7 : 1) }
  }
}

/// The edge of the giant record as a button, where the composer will be once there is a Mac to talk to: the words
/// on the band, and the record that starts it where the send button goes.
struct EdgeButton: View {
  var words: String
  var symbol: String
  var width: CGFloat
  var action: () -> Void
  @Environment(\.colorScheme) private var scheme
  @Environment(\.dynamicTypeSize) private var textSize
  private static let inset: CGFloat = 14, side: CGFloat = 44, gap: CGFloat = 8

  var body: some View {
    let _ = textSize
    let arc = EdgeArc(width: width), start = Self.inset + Self.side + Self.gap, line = BentLines.wordHeight
    let band = max(48, line + 16)
    Button(action: action) {
      HStack(alignment: .top, spacing: Self.gap) {
        Color.clear.frame(width: Self.side, height: band)
        BentLines(title: words, artist: "", arc: arc, start: start, word: true)
          .frame(height: line + arc.drop(at: start))
          .padding(.top, (band - line) / 2)
        DiscArt(symbol: symbol)
          .frame(width: 38, height: 38)
          .frame(width: Self.side, height: band)
          .onEdge(arc, x: width - Self.inset - Self.side / 2)
      }
      .padding(.horizontal, Self.inset)
      .frame(height: band + arc.sag, alignment: .top)
      .contentShape(.rect)
    }
    .buttonStyle(InkStyle())
    .accessibilityLabel(Text(verbatim: words))
    .padding(.bottom, 6)
    .background(alignment: .top) {
      EdgeGrooves(arc: arc, band: band, song: 0, playing: false, tint: nil, dark: scheme == .dark)
        .padding(.top, -EdgeGrooves.over(song: 0))
        .ignoresSafeArea(.container, edges: .bottom)
        .accessibilityHidden(true)
    }
    // The rim and the grooves under it.
    .padding(.top, 26)
  }
}
