// Playlist links the listener pastes into the library: Spotify, Apple Music, NetEase Music and QQ Music.
// Each link is read for its name and songs only; nothing signs in to a service it doesn't already have,
// and nothing but the official hosts is ever fetched.
import { signalWithin } from "../core/host.mjs";
import { fetchPublicPlaylist } from "./public-playlists.mjs";

const fail = (code, message) => { throw Object.assign(new Error(message), { code }); };
const PUBLIC_HOSTS = new Set(["y.qq.com", "c.y.qq.com", "i.y.qq.com", "m.y.qq.com", "music.163.com", "y.music.163.com", "163cn.tv"]);
const APPLE_PAGE_MAX = 12 * 1024 * 1024;

/** The one playlist link in some text: { provider, id, url } for Spotify and Apple Music, or { provider: "public", url } for NetEase and QQ. */
export function parsePlaylistLink(text) {
  const value = String(text ?? "").trim();
  const uri = /^spotify:playlist:([A-Za-z0-9]{10,40})$/u.exec(value);
  if (uri) return { provider: "spotify", id: uri[1], url: `https://open.spotify.com/playlist/${uri[1]}` };
  const links = value.match(/https?:\/\/[^\s<>"“”]+/gu) ?? [];
  if (links.length !== 1) fail("playlist_link_missing", "Paste one playlist link: Spotify, Apple Music, NetEase Music or QQ Music.");
  let url;
  try { url = new URL(links[0]); } catch { fail("playlist_link_missing", "That link can't be read."); }
  if (url.username || url.password || url.port) fail("playlist_link_unsupported", "That link can't be read.");
  if (url.hostname === "open.spotify.com") {
    const match = /^\/(?:intl-[a-z-]+\/)?playlist\/([A-Za-z0-9]{10,40})\/?$/u.exec(url.pathname);
    if (match) return { provider: "spotify", id: match[1], url: `https://open.spotify.com/playlist/${match[1]}` };
  }
  if (url.hostname === "music.apple.com" || url.hostname === "embed.music.apple.com") {
    const match = /^\/([a-z]{2})\/playlist\/(?:[^/]+\/)?(pl\.[A-Za-z0-9.-]{6,80})\/?$/u.exec(url.pathname);
    if (match) return { provider: "apple_music", id: match[2], storefront: match[1], url: `https://music.apple.com/${match[1]}/playlist/${match[2]}` };
  }
  if (PUBLIC_HOSTS.has(url.hostname)) return { provider: "public", url: url.href };
  fail("playlist_link_unsupported", "Moondog reads playlist links from Spotify, Apple Music, NetEase Music and QQ Music.");
}

// The page's text, bounded, from Apple's own host only and never through a redirect elsewhere.
async function applePage(url, id, fetchImpl, signal) {
  let response;
  try {
    response = await fetchImpl(url, { redirect: "follow", signal: signalWithin(20_000, signal),
      headers: { "User-Agent": "Mozilla/5.0 (Macintosh; Moondog playlist import)", "Accept-Language": "en" } });
  } catch (error) {
    if (signal?.aborted) throw error;
    fail("playlist_unreachable", "Couldn't reach Apple Music. Check your connection and try the link again.");
  }
  if (response.url) {
    let target;
    try { target = parsePlaylistLink(response.url); } catch { /* The service can redirect to a sign-in or error page. */ }
    if (target?.provider !== "apple_music" || target.id !== id) {
      await response.body?.cancel();
      fail("playlist_unavailable", "Apple Music did not return the linked playlist.");
    }
  }
  if (!response.ok) { await response.body?.cancel(); fail("playlist_unavailable", "Apple Music didn't show this playlist. Check that it opens in a browser without signing in."); }
  const chunks = [];
  let size = 0;
  for await (const chunk of response.body) {
    size += chunk.length;
    if (size > APPLE_PAGE_MAX) fail("playlist_too_large", "This playlist page is too large to read.");
    chunks.push(chunk);
  }
  return Buffer.concat(chunks).toString("utf8");
}

const text = (value, maximum = 200) => (typeof value === "string" ? Array.from(value.replace(/\s+/gu, " ").trim()).slice(0, maximum).join("") : "");

/**
 * An Apple Music playlist from its public page: its name, how many songs it has, and the songs the page
 * lists with their Apple Music ids and covers, and the playlist's own square cover (the page's og:image is a
 * wide share card). A long playlist's page may list only its first songs;
 * read and total say how many.
 */
export async function readApplePlaylist({ id, url, storefront }, { fetchImpl = fetch, signal, readCatalog } = {}) {
  const html = await applePage(url, id, fetchImpl, signal);
  const block = (pattern) => { const match = pattern.exec(html); try { return match ? JSON.parse(match[1]) : null; } catch { return null; } };
  const schemaBlock = block(/<script[^>]*id=["']?schema:music-playlist["']?[^>]*>([\s\S]*?)<\/script>/u) ?? block(/<script[^>]*application\/ld\+json[^>]*>([\s\S]*?)<\/script>/u);
  const schema = schemaBlock?.["@type"] === "MusicPlaylist" ? schemaBlock : null;
  let schemaForPlaylist = false;
  if (typeof schema?.url === "string") {
    try { schemaForPlaylist = parsePlaylistLink(schema.url).id === id; } catch { /* Older schemas have no usable playlist identity. */ }
  }
  const data = block(/<script[^>]*id="serialized-server-data"[^>]*>([\s\S]*?)<\/script>/u);
  const belongs = (descriptor) => descriptor?.kind === "playlist" && descriptor.identifiers?.storeAdamID === id;
  const pages = Array.isArray(data?.data) ? data.data.filter((page) => !page?.intent?.contentDescriptor || belongs(page.intent.contentDescriptor)) : null;
  const sections = (pages ?? []).flatMap((page) => Array.isArray(page?.data?.sections) ? page.data.sections : []);
  const listId = `track-list - ${id}`;
  const isPlaylistTrackList = (section) => section?.id === listId && section.itemKind === "trackLockup" &&
    belongs(section.containerContentDescriptor) && Array.isArray(section.items);
  const lists = sections.filter(isPlaylistTrackList);
  const hasMoreTracks = pages?.some((page) => {
    const { nextIntent, sections } = page?.data ?? {};
    return nextIntent?.$kind === "PlaylistPaginationIntent" && nextIntent.id === id &&
      (belongs(page?.intent?.contentDescriptor) || (Array.isArray(sections) && sections.some(isPlaylistTrackList)));
  });
  const artworkAt = (node, size) => {
    const url = node.artwork?.dictionary?.url;
    return typeof url === "string" && url.startsWith("https://") ? url.replace("{w}x{h}", `${size}x${size}`).replace("{c}", "").replace("{f}", "jpg") : null;
  };
  const recordingId = (node) => node?.contentDescriptor?.kind === "song" ? String(node.contentDescriptor.identifiers?.storeAdamID ?? "") : "";
  const trackOf = (node) => {
    const catalog = recordingId(node);
    const title = text(node?.title);
    const artist = text(node?.artistName);
    if (!/^\d{1,20}$/u.test(catalog) || !title || !artist) return null;
    const artwork = artworkAt(node, 300);
    return { id: catalog, title, artist, ...(artwork ? { artwork } : {}) };
  };

  // Older pages expose unnamed lockups in several rendering sections. Keep them readable for import.
  // Only the requested playlist's own ordered list establishes membership, including repeated recordings.
  const header = sections.find((section) => section?.id === `playlist-detail-header-section - ${id}` && section.itemKind === "containerDetailHeaderLockup");
  let own = Array.isArray(header?.items) ? header.items.find((item) => belongs(item?.contentDescriptor) && typeof item.title === "string") : null;
  const legacy = [];
  const seen = new Set();
  const walk = (node, depth) => {
    if (!node || typeof node !== "object" || depth > 12 || (own && lists.length)) return;
    if (Array.isArray(node)) { for (const each of node) walk(each, depth + 1); return; }
    if (node.containerContentDescriptor && !belongs(node.containerContentDescriptor)) return;
    if (node.itemKind === "trackLockup" && node.id && node.id !== listId) return;
    if (!own && belongs(node.contentDescriptor) && typeof node.title === "string") own = node;
    if (!lists.length && legacy.length < 2000 && node.contentDescriptor?.kind === "song") {
      const track = trackOf(node);
      if (track && !seen.has(track.id)) { legacy.push(track); seen.add(track.id); }
      return;
    }
    for (const value of Object.values(node)) walk(value, depth + 1);
  };
  walk(pages ?? data, 0);
  const first = lists[0]?.items;
  const tracks = first ? first.slice(0, 2000).map(trackOf).filter(Boolean) : legacy;
  const name = text(own?.title) || text(schema?.name) || text(/<meta property="og:title" content="([^"]+)"/u.exec(html)?.[1]) || "Apple Music playlist";
  const countOf = (value) => /^\d+$/u.test(String(value)) && Number.isSafeInteger(Number(value)) ? Number(value) : null;
  const schemaCount = schema?.url && !schemaForPlaylist ? null : schema?.numTracks;
  const counts = [own?.trackCount, schemaCount].filter((value) => value != null).map(countOf);
  // Apple can put the current page's row count in both fields even when another page follows.
  const visibleRows = first?.length ?? tracks.length;
  const total = counts.find((value) => value !== null && (!hasMoreTracks || value > visibleRows)) ?? null;
  if (!tracks.length && !(total === 0 && (own || schema))) fail("playlist_unavailable", "Apple Music didn't list the songs of this playlist. Check that it is shared publicly.");
  // A repeated rendering of this list is harmless only when it names the same occurrences in order.
  const verifiedCount = countOf(own?.trackCount) ?? (schemaForPlaylist ? countOf(schemaCount) : null);
  const complete = Boolean(!hasMoreTracks && first && first.length === tracks.length && verifiedCount === tracks.length && counts.every((count) => count === total) &&
    lists.every(({ items }) => items.length === first.length && items.every((row, i) => recordingId(row) === tracks[i].id)));
  const cover = own ? artworkAt(own, 600) : null;
  const preview = { provider: "apple_music", id, url, name, ...(cover ? { cover } : {}), complete,
    total: total !== null && total >= tracks.length ? total : null, tracks };
  if (complete || !readCatalog || !storefront) return preview;

  let catalog;
  try { catalog = await readCatalog({ id, storefront }, { signal }); }
  catch { signal?.throwIfAborted(); return preview; }
  signal?.throwIfAborted();
  if (catalog?.id !== id || catalog.storefront !== storefront || !Array.isArray(catalog.tracks)) return preview;
  const count = Number.isSafeInteger(catalog.total) && catalog.total >= catalog.tracks.length ? catalog.total : null;
  const catalogComplete = catalog.complete === true && count === catalog.tracks.length;
  // If Apple has just edited a playlist, its page and its catalog can disagree on its size.
  // A shorter response cannot authorize removing songs the same read still sees on the page.
  if (catalog.tracks.length < tracks.length || (!catalogComplete && catalog.tracks.length === tracks.length)) {
    return count !== null && count >= tracks.length && preview.total === null ? { ...preview, total: count } : preview;
  }
  // The catalog gives playlist order, including repeated songs. Keep covers from the public page by recording ID.
  const artwork = new Map(tracks.filter(track => track.artwork).map(track => [track.id, track.artwork]));
  const consistent = count === null || preview.total === null || count >= preview.total;
  const knownTotal = count ?? preview.total;
  return { ...preview, complete: catalogComplete && consistent,
    total: consistent && knownTotal >= catalog.tracks.length ? knownTotal : null,
    tracks: catalog.tracks.map(track => artwork.has(track.id) ? { ...track, artwork: artwork.get(track.id) } : track) };
}

/** A NetEase Music or QQ Music playlist through its public share link, as library songs. */
export async function readPublicPlaylistLink({ url }, { fetchImpl = fetch, signal } = {}) {
  // The public reader explains itself in words; the library's surfaces also need its kind, to say it in their language.
  const playlist = await fetchPublicPlaylist({ input: url, fetchImpl, signal }).catch((error) => {
    signal?.throwIfAborted();
    // Only the link checks' own refusals are about the link; any answer the service gave is about the playlist.
    const aboutLink = /^(Paste a QQ Music|Use a playlist link|Open this share link|This link belongs to another service)/u;
    if (!error.code) error.code = /^Could not reach/u.test(error.message) ? "playlist_unreachable" : aboutLink.test(error.message) ? "playlist_link_unsupported" : "playlist_unavailable";
    throw error;
  });
  return { provider: playlist.provider, id: playlist.id, url: playlist.url, name: playlist.name, total: playlist.total, ...(playlist.cover ? { cover: playlist.cover } : {}),
    tracks: playlist.rows.map((row) => ({ id: row.id, title: row.title, artist: row.artist, ...(row.album ? { album: row.album } : {}), ...(row.artwork ? { artwork: row.artwork } : {}) })).filter((track) => track.artist) };
}
