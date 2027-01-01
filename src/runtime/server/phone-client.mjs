// The iPhone as a client of the server. The Mac side of the app (mobile/host) opens its room, which is the window's,
// and passes what it says on to the phone.
export const PHONE_HOST = Object.freeze({
  // Songs play on the phone through Apple Music, whatever this Mac plays on.
  playbackService: "apple_music",
  agentNotes: Object.freeze([
    "The listener is on the Moondog iPhone app. Apple Music plays whole songs on the phone, not on this Mac, and the tracks you make play there too.",
  ]),
});
