// The profile chooser supplies the target. Text typed into the composer alone never creates one.
export function cleanProfileTrack(target) {
  if (target?.entityType !== "track") return null;
  const field = value => typeof value === "string"
    ? value.replace(/[\u0000-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069]/gu, " ").replace(/\s+/gu, " ").trim()
    : "";
  const label = field(target.label);
  const artistCredit = field(target.artistCredit);
  if (!label || !artistCredit || [...label].length > 512 || [...artistCredit].length > 512) return null;
  return { entityType: "track", label, artistCredit };
}

const contextOf = track => `Track: ${JSON.stringify(track.label)}\nArtist: ${JSON.stringify(track.artistCredit)}`;

export function profileTrackContext(target) {
  const track = cleanProfileTrack(target);
  return track ? contextOf(track) : null;
}

export function profileSeedForDraft(draft, target) {
  const track = cleanProfileTrack(target);
  return track && typeof draft === "string" && `\n${draft}\n`.includes(`\n${contextOf(track)}\n`) ? track : null;
}

// Keep the listener's request when they pick a track. A second pick replaces only the
// two lines supplied by the chooser; hand-typed metadata remains part of the request.
export function draftWithProfileTrack(draft, previous, target, defaultRequest) {
  const context = profileTrackContext(target);
  if (!context) return null;
  const selected = profileSeedForDraft(draft, previous);
  if (selected) {
    return `\n${draft}\n`.replace(`\n${contextOf(selected)}\n`, () => `\n${context}\n`).slice(1, -1);
  }
  return `${draft || defaultRequest}\n\n${context}`;
}
