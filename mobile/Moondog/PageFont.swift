import SwiftUI
import UIKit

// Moondog's replies and the headings read like a page; everything else is steady UI text.
extension View {
  /// The page's serif: the system's own for Latin letters, and a Song face for Chinese, as on the desktop
  /// (app/renderer/tokens.css). iOS has no Chinese serif, so the app carries one, trimmed by scripts/trim-song.py;
  /// bold Chinese is the system's bold sans, as in print.
  func page(_ style: UIFont.TextStyle) -> some View { modifier(PageFont(style: style)) }
}

extension UIFont.TextStyle {
  static let reply = UIFont.TextStyle.body
  static let heading = UIFont.TextStyle.title3
  static let title = UIFont.TextStyle.title1
}

private struct PageFont: ViewModifier {
  var style: UIFont.TextStyle
  @Environment(\.dynamicTypeSize) private var size

  func body(content: Content) -> some View {
    let traits = UITraitCollection(preferredContentSizeCategory: UIContentSizeCategory(size))
    let plain = UIFontDescriptor.preferredFontDescriptor(withTextStyle: style, compatibleWith: traits)
    let serif = (plain.withDesign(.serif) ?? plain).addingAttributes([
      .cascadeList: [UIFontDescriptor(fontAttributes: [.name: "MoondogSong-Regular"])],
    ])
    content.font(Font(UIFont(descriptor: serif, size: plain.pointSize)))
  }
}
