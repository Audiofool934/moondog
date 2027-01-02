# Moondog for iPhone

A native SwiftUI app that plays Apple Music on the iPhone and talks to Moondog on your Mac over Tailscale.
The phone is one more window on Moondog's core there, as the desktop app is.
The Mac opens a room for the phone in the server that the desktop app and the terminal share, through the desktop window's own room (`app/window-room.mjs`) and player (`app/preview-player.mjs`), so all of them can be open at once.
So the conversations, the models, the library and On Air are the Mac's, shared with the desktop app and the terminal.
A conversation opened or started on the phone is the one the desktop shows too.
When a request comes from the phone, Apple Music plays on the phone, and the phone tells the Mac what actually plays.
The phone keeps the pairing in Keychain.

## Pair with the Mac

In the Mac app, open Settings › iPhone and turn it on.
Scan the code it shows in the iPhone app, or with the iPhone's Camera, which opens Moondog and pairs it.
Copy pairing link copies the same as a link, which Universal Clipboard makes ready to paste when both devices use the same Apple ID.
Once the phone connects, the code is put away; Show pairing code brings it back.
New code replaces it, for a code someone else has seen: the old one stops working at once, and your own iPhone scans the new one.
The choice is kept, so the Mac app takes the phone each time it opens, also with its window closed.
When Tailscale is off, it says so and tries again by itself.
Both devices need to be on the same tailnet, and the phone needs access to port `47831` on the Mac, which listens on its Tailscale address only.

### From Terminal

Without the Mac app, a checkout does the same.
Install the root dependencies and the host's one dependency.

```sh
npm ci
cd mobile
npm ci
npm run pair
```

`npm run pair` shows the pairing code in the terminal, copies the link and starts the host.
The key is the Mac app's, so a phone paired with one reaches the other. Only one of them can serve the phone at a time.
macOS draws the code itself, so the host needs no package for it.
Once paired, `npm run host` starts the host without the code.
To type the key by hand, `npm run --silent host -- --show-key` prints it.
A Moondog on the Mac from before the iPhone app can't take the phone. The host then runs the `moondog` command itself, and the desktop app and terminals have to be closed first.

Keep the host running while you use the phone.
Either way, the Mac reads the same settings, profile, library and memory as the desktop app, and the phone always plays on Apple Music, whatever the Mac plays on.
The Terminal host prints a line for each queue it sends, and each step of starting songs on the phone, with the phone's own error when one comes back.
Music sent while the phone is away waits for it, for up to ten minutes.
Tracks Moondog makes on the Mac, as On Air does, reach the paired phone from the Mac, by id and with the pairing key.

## Build the app

Open `Moondog.xcodeproj` in Xcode, choose your iPhone, and run the Moondog scheme.
The project has no packages or generated files.
The app's Swift sources are in `Moondog/`, the Live Activity's in `MoondogActivity/`, and what both use in `Shared/`.
It needs iOS 26 or later.

The app uses the bundle ID `ai.audiofool.moondog` and team `DAK5S3455A`.
Playing whole songs needs the MusicKit service on that App ID in the Apple Developer portal.
The Live Activity extension uses `ai.audiofool.moondog.activity`.
To build under another team, change the team and bundle IDs in both targets' Signing settings, and turn on MusicKit for your own App ID.

The record is the desktop window's engraved one (`app/renderer/engraving.mjs`), drawn in Metal: the same plate, the same old picture tube over it, blocks that come loose from the dog's lower neck edge and fall, and grains the needle lifts. The dog itself never moves.
The composer is the desktop's too (`app/renderer/record-edge.mjs`): the edge of a giant record, bent more so the curve shows on a narrower screen, with the words following it. The song that plays lies on the same record, a band further out.
After a change to `app/renderer/engraving.mjs`, run `npm run record` here to write `Moondog/record-plate.png`, `Moondog/record-arm.png` and `Moondog/record-figure.json`; it draws them in a headless Chrome.
After a change to `logo.mjs` or `app-icon.mjs` in `src/surfaces/brand`, run `npm run logo` here to write `Moondog/logo-figure.json`, and `node scripts/generate-logo.mjs` from the root for the app icon and the Live Activity's mark.
The model makers' marks are the desktop window's own symbols in `app/renderer/index.html` (Simple Icons, CC0; Lobe Icons, MIT); after a change there, `npm run marks` writes them to `Moondog/Assets.xcassets`.
Replies and headings are set in a serif: the system's for Latin letters, and for Chinese a Song face the app carries, because iOS has none. It is Noto Serif SC (SIL Open Font License, `Moondog/MoondogSong-OFL.txt`) in one weight, trimmed to 9,186 common characters by `scripts/trim-song.py` and given half-width punctuation by `scripts/halve-song.py`, which iOS needs to space Chinese marks; rarer ones fall back to the system's sans.

## Try it in Simulator

Simulator can't play Apple Music, so there the app acts out the queue without sound, and each made-up song lights the room with colours taken from its title rather than a cover.

```sh
npm run demo
```

The demo host runs the desktop's window room on `127.0.0.1` with made-up songs, two made-up models and a scripted host, and uses no profile, model, or key of yours.
Ask it to make something, and it writes a short tone as a made track and plays it from the host, the way On Air's tracks come.
It prints a pairing link; open it in Simulator with `xcrun simctl openurl booted '<link>'`, or copy it with `xcrun simctl pbcopy booted` and paste it in the app.

## Listen

Scan the pairing code, then allow Apple Music when the room asks.
Ask for something, or tap the record and Moondog picks.
Once there are words, the record moves into the bar, small and still turning; it plays and pauses there too.
A tap on the conversation, or sending a message, puts the keyboard away.
Tap the song above the composer to see where it is and what comes next; tap a song in Up next to play it, or press it to take it out, and the bookmark keeps the song playing in Saved.
The app is ink on paper and one record, not stock iOS: a control is a mark or a word in ink, with no glass, capsule or bubble under it (`Moondog/Controls.swift`), and what starts music or a reply is a record.
The conversation ends under the marks at the top and at the rim of the record below, and a sheet is another page of the same paper.
The list button at the top left opens the sidebar, as on the desktop: Settings on the left, Chats, Library and Taste as headings, and on the right the + of whichever shows.
In Chats the + makes a folder; in Library it makes a playlist or a folder, or imports a playlist from a link, asking first whether it should shape your taste; Taste makes nothing.
Chats lists every conversation on the Mac, pinned first and then by folder; swipe one to pin or delete it, or press it to rename it or move it to a folder. Press a folder's name to rename or delete it; its conversations stay.
The pencil beside the list button starts a new conversation.
The library plays a playlist from the top, shuffled, or from any song in it.
Taste lists the artists and tracks your profile rests on, as the desktop's taste view does; open one to see why it's there, like it, keep it out, or find more like a track.
The mark at the left of the composer is this conversation's model, by its maker's mark as on the desktop; tap it for the models set up on the Mac and their thinking levels.
When the Mac can make music, the radio button goes on air as the desktop's does, by asking Moondog; while it is on, the On Air mark stops it.
As on the desktop, the playing cover's colours tint the record's grooves and light the room faintly.
The button at the top right opens the record alone: it grows out of its place to fill the screen over the cover's light, and keeps the screen on.
Tap the record to play or pause; swipe down, or tap beside it, to send it back.
Away from the app, a Live Activity puts the logo in the Dynamic Island and on the Lock Screen with the song and what the host is doing or last said.
The system player keeps playing in the background, and the Lock Screen controls report back to the Mac.
Leave the app while Moondog works and the reply still arrives for a short while; songs it picks start if iOS allows, and otherwise the moment you are back.
New requests need the Mac online; a queue already playing keeps playing when the connection drops.

`npm test` runs the host's tests: the phone's port (the room drawn again on connect, music kept while the phone is away, messages both ways) and the made-track route (paired phone only, byte ranges).
