import path from "node:path";
import { listZipMembers } from "../../importers/zip-reader.mjs";

import { readSpotifyAccountDataHistoryArchive } from "./account-data-history.mjs";
import { readSpotifyExtendedStreamingHistoryArchive } from "./extended-streaming-history.mjs";

const accountMember = /^Spotify Account Data\/StreamingHistory_music_[0-9]+\.json$/u;
const extendedMember = /^Spotify Extended Streaming History\/Streaming_History_(?:Audio|Video)_[0-9]{4}(?:_[0-9]+)?\.json$/u;
export const isSpotifyHistoryMember = name => accountMember.test(name) || extendedMember.test(name);

function fail(message, code = "spotify_history_archive_invalid") {
  const error = new Error(message);
  error.code = code;
  throw error;
}

export async function readSpotifyHistoryArchive(options = {}, members) {
  if (typeof options.archivePath !== "string" || !options.archivePath.trim()) {
    fail("A Spotify history ZIP path is required.");
  }
  const archivePath = path.resolve(options.archivePath);
  try {
    members ??= await listZipMembers(archivePath);
  } catch {
    fail(
      "The Spotify history ZIP could not be read safely.",
      "spotify_history_archive_unreadable",
    );
  }
  const hasAccountData = members.some(name => accountMember.test(name));
  const hasExtendedHistory = members.some(name => extendedMember.test(name));
  if (hasAccountData === hasExtendedHistory) {
    fail("The ZIP does not contain one unambiguous Spotify history format.");
  }
  const reader = hasExtendedHistory
    ? readSpotifyExtendedStreamingHistoryArchive
    : readSpotifyAccountDataHistoryArchive;
  return reader({ ...options, archivePath });
}
