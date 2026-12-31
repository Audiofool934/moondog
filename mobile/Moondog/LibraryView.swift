import SwiftUI

/// The listener's library on the Mac, the desktop's shelf: Saved first, then each playlist, by folder. It
/// shows in the sidebar beside the conversations, and a playlist plays here, on the phone, through the same
/// core as on the desktop.
struct LibraryView: View {
  @Environment(Room.self) private var room

  var body: some View {
    List {
      Section {
        ForEach(room.playlists.filter { $0.folderID == nil }) { row($0) }
      }
      ForEach(room.libraryFolders.filter { folder in room.playlists.contains { $0.folderID == folder.id } }) { folder in
        Section {
          ForEach(room.playlists.filter { $0.folderID == folder.id }) { row($0) }
        } header: {
          Text(folder.name)
            .font(.footnote)
            .foregroundStyle(Color.text3)
        }
      }
    }
    .listStyle(.plain)
    .scrollContentBackground(.hidden)
  }

  private func row(_ playlist: Playlist) -> some View {
    NavigationLink {
      PlaylistView(playlist: playlist)
    } label: {
      HStack(spacing: 12) {
        Sleeve(cover: playlist.cover, size: 44)
        VStack(alignment: .leading, spacing: 2) {
          Text(playlist.saved ? String(localized: "Saved") : playlist.name)
            .foregroundStyle(Color.text)
            .lineLimit(1)
          Text("\(playlist.count) songs")
            .font(.footnote)
            .foregroundStyle(Color.text3)
        }
      }
    }
    .listRowInsets(EdgeInsets(top: 6, leading: 24, bottom: 6, trailing: 24))
    .listRowBackground(Color.clear)
    .listRowSeparator(.hidden)
  }
}

/// One playlist: its record plays it from the top; it can be shuffled, or played from any song in it.
private struct PlaylistView: View {
  var playlist: Playlist
  @Environment(Room.self) private var room
  @Environment(\.dismiss) private var dismiss

  private var name: String { playlist.saved ? String(localized: "Saved") : playlist.name }

  var body: some View {
    let detail = room.openPlaylist?.id == playlist.id ? room.openPlaylist : nil
    List {
      HStack(alignment: .bottom, spacing: 16) {
        Sleeve(cover: playlist.cover, size: 112, corner: 4)
        VStack(alignment: .leading, spacing: 2) {
          Text(name)
            .font(.heading)
            .foregroundStyle(Color.text)
            .lineLimit(2)
          Text("\(playlist.count) songs")
            .font(.footnote)
            .foregroundStyle(Color.text3)
          HStack(spacing: 8) {
            DiscButton(symbol: "play.fill", label: "Play", size: 48) { room.play(playlist: playlist.id) }
            InkMark(symbol: "shuffle", label: "Shuffle") { room.play(playlist: playlist.id, shuffle: true) }
          }
          .padding(.top, 8)
          .disabled(playlist.count == 0 || !room.online)
        }
      }
      .listRowInsets(EdgeInsets(top: 4, leading: 24, bottom: 18, trailing: 24))
      .listRowBackground(Color.clear)
      .listRowSeparator(.hidden)

      if let detail {
        ForEach(detail.entries) { entry in
          Button { room.play(playlist: playlist.id, from: entry.id) } label: {
            HStack(spacing: 12) {
              Sleeve(cover: entry.cover, size: 40)
              VStack(alignment: .leading, spacing: 1) {
                Text(entry.title).foregroundStyle(Color.text)
                Text(entry.made ? String(localized: "Made by Moondog") : entry.artist)
                  .font(.footnote)
                  .foregroundStyle(Color.text2)
              }
              .lineLimit(1)
              Spacer(minLength: 0)
            }
            .contentShape(.rect)
          }
          .buttonStyle(.plain)
          .listRowInsets(EdgeInsets(top: 6, leading: 24, bottom: 6, trailing: 24))
          .listRowBackground(Color.clear)
          .listRowSeparator(.hidden)
        }
      } else {
        ScratchMark()
          .frame(maxWidth: .infinity)
          .listRowBackground(Color.clear)
          .listRowSeparator(.hidden)
      }
    }
    .listStyle(.plain)
    .scrollContentBackground(.hidden)
    .overlay {
      if detail?.entries.isEmpty == true {
        Text("Nothing here yet")
          .font(.callout)
          .foregroundStyle(Color.text3)
      }
    }
    // Its name stands on the page, so the bar holds only the way back.
    .navigationTitle("")
    .navigationBarTitleDisplayMode(.inline)
    .toolbarVisibility(.visible, for: .navigationBar)
    .navigationBarBackButtonHidden()
    .toolbar {
      ToolbarItem(placement: .topBarLeading) {
        InkMark(symbol: "chevron.left", label: "Back") { dismiss() }
      }
      .sharedBackgroundVisibility(.hidden)
    }
    .roomSheet()
    .onAppear { room.openPlaylistOnMac(playlist.id) }
    .onDisappear { room.openPlaylistOnMac(nil) }
  }
}
