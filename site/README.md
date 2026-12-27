# Moondog Project Page

This folder builds Moondog's project page at <https://moondog.audiofool.ai>.
It opens on Moondog's own window, the desktop app's renderer, playing a short scene with a made-up listener and made-up songs, with music made by Stable Audio 3.
The posters, the full window's scenes and the hills at the foot are drawn in the page by the app's own `poster.mjs` and `scenes.mjs` (`art.mjs`).
The song's poster is the land of the scene's second song: `node song-land-data.mjs` reads the notes from its sound file into `land.json`, and needs ffmpeg. Run it again if that song changes.
The names under the scenes choose which one shows. Each scene is made as it comes near the screen, and moves only while it is on it.
With the sound on, the scene's second song plays while they are on screen, and they move with it: `hearing.mjs` reads from the page's own sound what the Mac's helper (`app/native/listen.swift`) reads in the app, and gives it to the app's `music-motion.mjs`.
Nothing on the page blinks or pulses.
The picture a shared link shows, `static/moondog-og.png`, is the app's record (`engraving.mjs`) beside the page's first line, at 1200 by 630.
The window fills the first screen; what Moondog is, and the download, come right under it.
The page loads only its own files, and Cloudflare's Web Analytics, which Cloudflare adds to the pages it serves; its content security policy allows nothing else.

## Run it

It needs Node.js 22.19 or newer.
Run `npm ci` at the repository root first.

```bash
cd site
npm ci
npm run dev
```

Then open <http://localhost:8737>.
`npm run build` writes the page to `dist/`.
The build asks GitHub for each desktop platform's download, chosen in `download.mjs`.
Each button gives the platform's newest version. While that is a beta, the page says so, and a line under the button links the last stable release.
A stable release newer than the beta takes the button back at the next build.
The terminal's install line follows npm's `beta` and `latest` in the same way.
A platform appears only after its installer or AppImage has been uploaded.
If there is no Mac download, or with `node build.mjs --offline`, the Mac link goes to the release list.
The intro's button follows the visitor's system (`page.mjs`): Windows gets its download, and Linux the terminal install until it has an AppImage.
Without a script, and on phones, the intro shows the Mac's line; each line names the other systems the same way.
Each download links to its copy on `downloads.audiofool.ai`, a Cloudflare R2 bucket, when that copy has the same size as the GitHub file (`mirror.mjs`); otherwise it links to GitHub.

## The scene

The window waits on a new conversation with the record's arm up, and the page's cover asks the visitor in with sound ("Experience Moondog"); a quiet link watches without it.
The record doesn't answer the visitor's pointer before that.
The click turns the sound on and starts the station's ident; the cover's words fade, and the scene's pointer fades in beside the record, below and to the right of its arm, glides to the arm, and clicks it.
As in the app, the click asks for "Play something for right now", and the needle goes down at once and waits on the still record while the ident plays on and Moondog picks three songs; the record turns as the first one starts.
Then a request for a late train home is typed and answered, and the record takes the whole window.
The needle lifts, the music stops, and the pointer goes back to where it came in and clicks there, beside the record; the record glides back to a new conversation, where the scene began, so the scene plays again in place, with no reload.
The pointer fades in wherever it shows and fades out wherever it hides.
Without a click, the scene begins silently after ten seconds on screen, the scene's pointer clicks the arm, and the Sound switch stands out until it is used.
The window is the real one: `app/renderer` and `app/window-room.mjs` run unchanged, so a change to the app's window shows here too.

- `window/offscreen.mjs` holds the window's frames while none of it is on screen, so the record isn't drawn for nobody.
- `window/host.mjs` stands in for the app's preload and core process, and starts the scene.
- `window/scene.mjs` holds what happens: each exchange's steps, reply and songs, and the drawn covers.
  The listener is the demo history's (`src/demo/fictional-spotify-history.mjs`); the new artists are made up too.
- `window/agent.mjs` is the scene's Moondog: it runs each exchange's steps through the agent's events, starts its songs, and writes its reply at a reading pace.
- `window/application.mjs` keeps the scene's conversation and plays its songs as the Music app on a Mac would.
- `window/director.mjs` waits for the page to let the scene begin, then moves a pointer and types, as a visitor would: the record's arm, the player, the composer, and the record's full-window arrows.
  The scene runs only while the window is on screen.
  With reduced motion it shows the finished scene at once, with no pointer.
  Where the window is narrower than the app gives its player room, the player stays folded.

The cover playing in the window lights the whole page, as it lights the app's window: the frame reads its colours with the app's `coverPalette`, and the page paints them as three faint fields behind everything with the app's `moodColours` (`app/renderer/mood.mjs`).
The colours drift in over a few seconds, and hold while the window is off screen.

The two songs the scene plays have music, made with Stability AI's Stable Audio 3 Medium on a Mac through its MLX version (`~/Developer/stable-audio-3/optimized/mlx` on the Mac mini).
The page plays it from `static/scene/` when the visitor turns the sound on; `page.mjs` follows the scene's songs and fades between them.
The station's ident, which plays as the scene begins and each time the arm is clicked after that, was made the same way.
Each song was made 32 seconds long and the ident 6, with `./sa3 --dit medium --decoder same-l --seconds N --seed N` and these prompts, then normalized to -16 LUFS (the ident, under the songs, to -20) with a true peak of -1.5 dB, faded out at the end, and encoded as AAC at 160 kb/s:

- `ident.m4a`, seed 11: "TrackType: Music, VocalType: Instrumental. A short late-night radio station ident. A stylus lands on a vinyl record with a soft crackle, then a warm Rhodes electric piano chord blooms over a deep, round bass note, with tape warmth and a gentle reverb tail. Calm, inviting, intimate. 76 BPM."

- `glass-highway.m4a`, seed 7: "TrackType: Music, VocalType: Instrumental, Genre: Electronic, Genre: Dream Pop. A warm, unhurried dream pop instrumental for driving at dusk on an empty highway. Soft analog synth pads glow like the last light of the day, a round pulsing bass keeps a gentle motion, and a drum machine plays a soft, steady beat with brushed hi-hats. A chiming clean electric guitar repeats a simple, wistful motif, with tape warmth and a little reverb. Nostalgic, calm, slightly melancholic. 92 BPM."
- `last-tram-home.m4a`, seed 21: "TrackType: Music, VocalType: Instrumental, Genre: Downtempo, Genre: Jazz. A late-night downtempo instrumental for the last tram home through a quiet city. A close-miked Rhodes electric piano plays soft, tired chords, a warm upright bass walks slowly, and brushed drums keep a relaxed swing. A distant city hum and the gentle rhythm of rails sit under the music, with warm tape saturation and soft reverb. Intimate, sleepy, tender, a little lonely. 76 BPM."
  Its first bar opens on a rough first frame, so the page's file starts 3.13 seconds in, just before the second bar's chord, with a 30 ms fade-in, and runs 28.9 seconds.

## The guide

`start.html` is the getting-started guide, at <https://moondog.audiofool.ai/start.html>.
It goes from the download to the first song in five steps: install, the music service, the model, your history, and the first request.
It follows the Mac desktop app, and it is words and pictures; its one script is the Copy buttons (`copy.mjs`).
The page links it from its masthead and from Get Moondog.

The pictures in `static/guide/` are the app's own window, drawn by a script and never edited by hand:

```bash
cd site
node guide-pictures.mjs
```

It needs `npm ci` in `app/`, and `cwebp` (`brew install webp`).
The script runs the app's harness (`app/harness.mjs`) on its sample data, in light and dark, and saves each state as WebP.
Two harness states exist for these pictures: `first-run-fresh`, the model step of a new install, and `settings-spotify-setup`, Spotify's row before the listener has made a Spotify app.
The taste page is drawn twice, and a phone gets the one from a narrow window.
The last picture is the README's, the scene with its made-up listener (`assets/demo/`).
Draw the pictures again when the first run, the Settings sheet, or the taste page changes.

## The film

`film/` makes a film of about a minute for showing Moondog elsewhere: the needle's drop, the first run, an import, the taste page, a typed request, and the record turning in the whole window.
The page does not link it, and `node build.mjs` leaves it out; `node build.mjs --film` adds its documents to `dist/`.

```bash
cd site
node film/render.mjs --draft
node film/render.mjs
```

The draft is 1920 by 1080 at 30 frames a second and takes about six minutes.
The full cut is 3840 by 2160 at 60 frames a second, with a 1920 by 1080 copy beside it.
The files go to `outputs/promo-video/`, which Git ignores, or to the folder `--out` names.
It needs ffmpeg and a Chromium: `MOONDOG_FILM_BROWSER` names one, and Playwright's cached headless shell is found on its own.

- `film/stage.mjs` is the cut: which window shows, what it does, and the line of words under it.
  The stage is 1920 by 1080, with the app's window drawn 1136 points wide and shown 1.24 times larger, so its words read at film size.
- `film/room.mjs` and `film/room-host.mjs` are the listening room: the app's window on the scene's core, with the page's made-up listener, songs and covers.
- `film/harness.mjs` and `film/harness-shots.mjs` are the setup windows: the app's window on the harness's stand-in core (`app/harness-preload.cjs`), one window each for the first run, the import and the taste page.
  The harness states `first-run-new` and `new-room` exist for them, and the harness answers an invite code and an import as the core would.
- `film/shots.mjs` holds the gestures the windows share: the scene's pointer gliding to a control, a click, typing.
- `film/recorder.mjs` plays the stage a frame at a time.
  It moves the page's timers and clocks by hand and places every CSS animation and transition through the Web Animations API, then takes a picture; the real mouse follows the film's pointer, so controls light under it.
  Chromium's own frame control is not supported on macOS.
  Smooth scrolling and video would stay on real time; the window uses neither.
  Every moment on its clock is a whole number of ticks, 1024 to a millisecond: on rounded times, a wait in the page could fail to end, and the render stalled.
  A page that keeps asking for no time, or a browser call left unanswered for two minutes, now stops the render with an error.
- `film/render.mjs` builds, records, and mixes the sound: the station's ident and the scene's two songs from `static/scene/`, each from the moment the stage noted.
  The second song is asked for so that it starts under the last second of the first, because the first file is 32 seconds long.

Typing and reading pace come from a seeded `Math.random`, so two renders of the same sources give the same film.
After a change to the app's window, render again and watch the draft before the full cut.

`build.mjs` bundles with esbuild, and swaps the Node built-ins the window's core imports for the stand-ins in `shims/`.
Each published document asks for its script and styles by a hash of their content, because Cloudflare keeps them for hours.

## The public agent

`server/` holds the agent that visitors could talk to from an earlier version of the page.
The page no longer calls it.
`server/agent-server.mjs` runs the real `PiAgentRuntime` on the fictional listener (`server/fictional-history.mjs`), with limits on turns, conversations, tool calls, output tokens and a daily budget.
`node --test server/agent-server.test.mjs` runs it against Pi's fake model, with no key and no cost.
Build `server/Dockerfile` from the repository root to run it.

## Publishing

`.github/workflows/pages.yml` builds the page on pull requests and publishes `dist/` to GitHub Pages from `main`.
`npm run publish-app` in `app/` runs it again once a release has its DMG, so the download button links the new version.
On `main`, the build first copies each chosen download that the mirror lacks into the `moondog` R2 bucket (`node build.mjs --mirror`).
It uses the `CLOUDFLARE_API_TOKEN` and `CLOUDFLARE_ACCOUNT_ID` repository secrets; the token needs only Workers R2 Storage: Edit.
Without them, or if a copy fails, that download links to GitHub.
After the page is published, `node mirror.mjs --prune` deletes every file in the bucket that the live page does not link, so the mirror holds only what the page offers: each platform's newest version, and its last stable one while that is a beta; GitHub keeps every version.
