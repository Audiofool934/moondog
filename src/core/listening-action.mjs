// The count is the size of the accepted sequence. Starting a sequence starts its first song.
// These are past actions in one conversation; they do not describe the current service queue.
export function listeningAction(kind, receipt) {
  if (!receipt) return null;
  const sequence = (service, action, songs) => Array.isArray(songs) && songs.length
    ? { service, action, count: songs.length } : null;

  if (kind === "music") {
    if (receipt.provider === "netease") {
      if (receipt.result === "queued") return sequence("netease", "queued", receipt.songs);
      if (receipt.result === "playing") return sequence("netease", "started", receipt.songs);
      return null;
    }
    if (receipt.state === "resolved" && (receipt.playing_in_order?.length || receipt.completed?.length)) {
      return sequence("apple_music", "started", [...(receipt.completed ?? []), ...(receipt.playing_in_order ?? []), ...(receipt.queued_in_order ?? [])]);
    }
    return sequence("apple_music", "queued", receipt.queued_in_order);
  }
  if (kind === "generated" || kind === "replay") {
    const started = receipt.state === "playing" || (kind === "generated" && receipt.state === "streaming");
    return started && receipt.track ? { service: "moondog", action: "started", count: 1 } : null;
  }

  // spotify_playback repeats a selection reference already covered by spotify_write.
  if (receipt.provider !== "spotify" || receipt.effect !== "write_external" || receipt.ok !== true || receipt.already || receipt.stopped === true) return null;
  if (kind === "spotify_plan" && ["accepted", "partial"].includes(receipt.state)) {
    // A partial batch lists every accepted write in queued, including the first song if it started playback.
    return sequence("spotify", receipt.started_playback ? "started" : "queued", receipt.queued);
  }
  if (kind === "spotify_write" && receipt.state === "accepted") {
    if (receipt.action === "playback.queue.add") {
      return { service: "spotify", action: receipt.started_playback ? "started" : "queued", count: 1 };
    }
    if (receipt.action === "playback.resume") {
      // One named target can also be a whole album. A plain resume has no sequence length at all.
      const count = receipt.track_count;
      if (Number.isSafeInteger(count) && count > 0) return { service: "spotify", action: "started", count };
    }
  }
  return null;
}
