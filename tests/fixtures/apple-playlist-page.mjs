export const id = "pl.u-room1234";
export const url = `https://music.apple.com/us/playlist/${id}`;
export const playlist = (id) => ({ kind: "playlist", identifiers: { storeAdamID: id } });
export const song = (id) => ({ title: `Song ${id}`, artistName: "The Fixtures", contentDescriptor: { kind: "song", identifiers: { storeAdamID: id } } });
export const list = (items, owner = id) => ({ id: `track-list - ${owner}`, itemKind: "trackLockup", containerContentDescriptor: playlist(owner), items });
export const body = (sections, { count, schemaCount = count, schemaUrl = url, pageId = id, nextIntent, more = [] } = {}) => {
  const header = { id: `playlist-detail-header-section - ${pageId}`, itemKind: "containerDetailHeaderLockup",
    items: [{ title: "Fixture", contentDescriptor: playlist(pageId), trackCount: count }] };
  const pages = [{ intent: { $kind: "PlaylistDetailPageIntent", contentDescriptor: playlist(pageId) }, data: { sections: [header, ...sections], nextIntent } }, ...more];
  return `<script id="schema:music-playlist" type="application/ld+json">${JSON.stringify({ "@type": "MusicPlaylist", url: schemaUrl, numTracks: schemaCount })}</script>
    <script id="serialized-server-data" type="application/json">${JSON.stringify({ data: pages })}</script>`;
};

export const nextPage = (offset) => ({ $kind: "PlaylistPaginationIntent", id, url: `/v1/catalog/us/playlists/${id}/tracks?l=en-US&offset=${offset}`, isChart: false });

export function countedPlaylistPage(read, total, continued) {
  const rows = Array.from({ length: read }, (_, index) => song(String(index + 1)));
  return body([list(rows)], { count: total, nextIntent: continued ? nextPage(read) : null });
}

export function longCatalogTracks() {
  const tracks = Array.from({ length: 315 }, (_, index) => ({
    id: String(index + 1), title: `Song ${index + 1}`, artist: "The Fixtures",
  }));
  // The source repeats its last public song at the start of the next page.
  tracks.splice(300, 0, { ...tracks[299] });
  return tracks;
}
