// A listening direction belongs to this conversation. Only the listener can supply its words.
export function emptyListeningMoment() {
  return { situation: null, likes: [], avoids: [], queue_action: null };
}

// Newest entry first. Only a completed turn commits directions; an earlier playback
// receipt remains true when the listener interrupts the words that followed it.
export function restoreListeningMoment(entries, readSnapshot) {
  let action = null;
  let directions = null;
  for (const entry of entries) {
    const snapshot = readSnapshot(entry);
    action ??= snapshot?.queue_action;
    if (entry.outcome === "completed") {
      directions = snapshot;
      break;
    }
  }
  return directions || action ? { ...(directions ?? emptyListeningMoment()), queue_action: action ?? null } : null;
}

export function momentQuotes(moment) {
  return moment ? [moment.situation, ...moment.likes, ...moment.avoids].filter(Boolean) : [];
}

function invalidDirection(message) {
  return Object.assign(new Error(message), { code: "listening_moment_invalid" });
}

export function updateListeningMoment(current, request, patch) {
  const keys = ["situation", "likes", "avoids"];
  if (!patch || Object.keys(patch).some(key => key !== "source_text" && !keys.includes(key)) ||
      !keys.some(key => Object.hasOwn(patch, key))) throw invalidDirection("Choose a listening direction to update.");
  const exactQuote = (value) => typeof value === "string" && value.trim().length > 0 &&
    value.length <= 240 && request.includes(value);
  if (!exactQuote(patch.source_text)) throw invalidDirection("Quote the listener's current message to change its listening direction.");
  const next = structuredClone(current);
  const marked = new Set();
  for (const key of keys) {
    if (!Object.hasOwn(patch, key)) continue;
    const value = patch[key];
    const previous = current[key];
    if (key === "situation" && value === null) { next.situation = null; continue; }
    const words = key === "situation" ? [value] : value;
    if (!Array.isArray(words) || words.length > 5) throw invalidDirection("Use up to five listener quotes per list.");
    for (const word of words) {
      if (exactQuote(word)) marked.add(word);
      else if (!(key === "situation" ? word === previous : previous.includes(word))) {
        throw invalidDirection("Each new listening direction must quote the listener's current message exactly.");
      }
    }
    next[key] = key === "situation" ? value : [...new Set(words)];
  }
  if (!marked.size) marked.add(patch.source_text);
  return { next, marked: [...marked] };
}

// The shared local player keeps an event-driven selection. Sampling it makes no service requests.
export function localPlayerSelection(player) {
  let now;
  try { now = player?.nowPlaying?.(); }
  catch { return null; }
  if (typeof now?.song?.title !== "string" || !now.song.title) return null;
  const song = (track) => ({ title: track.title.slice(0, 240),
    ...(typeof track.artist_credit === "string" && track.artist_credit ? { artist: track.artist_credit.slice(0, 240) } : {}) });
  return { selected: song(now.song), next: (now.next ?? []).filter(track => typeof track?.title === "string").slice(0, 10).map(song) };
}
