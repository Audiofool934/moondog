# Moondog Roadmap

Moondog is a radio host just for you: a local-first personal music agent that shows its work.
This roadmap separates what works today, the next outcomes, and decisions that only the project owner can make.
It is a direction, not a release-date promise.

## North star

A listener can bring authorized music history, understand the evidence behind Moondog's profile, ask for grounded discovery, revise the result, and take an explicit action without giving up control of private source data.

The product should feel useful before a model or music-service connection is required.

## Current scope (2026-11-21)

- The listening room in the terminal launches with `npm start` from a checkout or `moondog` when installed.
- The desktop app in [`app/`](../app/README.md) is a native window on the same core, first for the owner's daily use and then for developers.
  The Mac build is signed and notarized; Windows has a test build since 0.3.0-beta.16, and Linux is built in CI but not offered yet.
- The project page in [`site/`](../site/README.md) plays a short scene in the desktop app's real window, in a browser, on made-up data.
- The earlier browser Studio and static showcase were removed on 2026-10-22.
  Git history keeps them for reference.

## Status language

- **Shipped** means the behavior exists on `main` and has direct automated or runtime evidence.
- **Now** means the next outcome, with a bounded acceptance test.
- **Next** means an outcome that depends on the current work.
- **Later** means part of the product thesis but not a current commitment.
- **Owner gate** means work that implementation alone cannot finish.

## Shipped

- [x] Open the listening room in the terminal, with the record sleeve, the profile, the full report, and the agent in one place.
- [x] Import Spotify Account Data and Extended Streaming History ZIPs, recent Spotify plays, an Apple Music Library.xml, a YouTube Music Takeout, Last.fm scrobbles by username, a ListenBrainz listens file, and public QQ Music or NetEase playlists.
  Every import shows what is inside before anything is saved, and importing the same file twice changes nothing.
- [x] Reconcile overlapping Spotify Account Data and Extended History independently of import order, without double-counting plays.
- [x] Project a profile without a model: repeat tracks, enduring and recent artists, the Listening Time Machine, Listening Pulse, Listening Seasons, music that came back, songs played back to back, continuity and change, session shape, and release depth.
  Each view stays descriptive and names what the evidence cannot prove.
- [x] Build a saved profile reading with a connected model through `/profile build`, with a whole-profile check, one repair pass, resumable progress, and `/profile saved` and `/profile explain` after a restart.
- [x] Keep listening measures that a source never recorded unknown, in one shared place, so they never reach the model or the explanations as zeros.
- [x] Like, avoid, and retract artists or tracks without rewriting the original listening history, in the profile or by saying it to the agent in chat.
  An Avoid holds on every play path and every credited artist.
- [x] See how each artist's place in the listening moved across the years: a yearly series and a label such as rising, fading or returning, in the profile dossier, the summary, and the agent's exploration.
- [x] Keep the songs Moondog chose apart from the listener's own attention, show the agent what it suggested before, and name the mix under each set it plays.
  The listening loop records the design and its limits.
- [x] Save the full report or a short recap card as a private page that works offline, with `/taste report`, `moondog taste --html`, or `moondog taste --card`.
- [x] Talk with an agent through Pi, with bounded profile, evidence, library, and playlist tools, memory kept apart from profile evidence, and `/web` research through DeepSeek, Brave Search, or the Codex CLI.
- [x] Learn explicit working practices from finished conversations: exact-quote gated, evidence-linked, revisioned, inspectable, archivable, and loaded on demand in later conversations.
  The learned practices note records the transaction, limits, and controls.
- [x] Play, queue, and build private Spotify playlists after explicit authorization, and edit an existing playlist only after a preview and a later confirmation.
  Without Spotify, play Apple Music, as 30-second previews in the terminal and whole songs through MusicKit in the desktop app, or NetEase Music through `ncm-cli`.
- [x] Answer an artist's latest released single from public catalogs without a model, with deterministic identity recovery.
- [x] Inspect, export, and recoverably reset local music data through a content-bound confirmation token.
- [x] Update a global install or a clean checkout with `moondog update` and `/update`, on stable and preview channels.
- [x] Reply in ten languages, with screens in five.
- [x] Run the desktop app on the same core: conversations, now playing, up next, settings with in-app sign-in, and signed and notarized releases that update themselves on a Stable or Beta channel.
- [x] Make an instrumental track on this Mac with the listener's own Stable Audio 3, once they turn it on in Settings or with `/generation on`.
  Moondog can download the pinned official model when asked, in Settings or with `/generation download`.
  The taste compiler keeps only sound descriptors it can trace to the listener's evidence or the moment, and none that names an artist, a song or an Avoid; the track plays in Moondog's own player, keeps a receipt, and enters the ledger as Moondog's pick.
  This is the first step of [music decentralization](MUSIC_DECENTRALIZATION.md), and the first generation tool connected through an observable, permissioned interface.
  Each made track's plays come back as outcomes (played through, skipped, stopped, asked for again), which the agent reads before it makes the next one; the listener can ask to hear one again.
- [x] Go on air: an atmosphere stream of made tracks, with a mark in the desktop app, `⌃⌘O` and `/onair`.
- [x] Keep a library: Saved, playlists in nested folders, songs and made tracks side by side, `/library`, the agent's collection tools, and playlist links imported as copies.
- [x] Show the listener's taste in the desktop app's room: the sidebar's taste view, the history pressed as a record, and the saved reading (`/taste`, `⌥⌘T`).
- [x] Give side tasks their own models: a vision model and a web search service, with images in a message and web search that falls back to the next service.
- [x] Change model, service and reply language by asking, and add any OpenAI- or Anthropic-style endpoint by its address.
- [x] Manage Up next in the desktop app's player: play a queued song now, take one out where Moondog keeps the queue, and, when the queue runs low, choose from a few songs the host picks.
- [x] Offer a Windows test build of the desktop app, with Spotify playback and Apple Music previews; the project page treats Mac, Windows and Linux as equals.
- [x] Offer Moondog's own model to invited testers: one invite code per tester, through Moondog's gateway, with no account.
- [x] Play a short scene in the desktop app's real window on the project page, on made-up data.
- [x] Run a deterministic offline demo and generate a fictional Spotify history ZIP, with no personal data, model, or credential.
- [x] Rebuild and verify the public source tree on Node 22.19.0 and Node 24 in CI, scan the full history for private material, and install the packed npm tarball into an empty project.

## Now

### First profile build quality

- [ ] Make the first requested profile build useful and reliable without a listener-led correction cycle.
  This is the highest-priority profile outcome.
  Success means a plausible, multidimensional, and internally coherent understanding that supports listening and discovery, with reasonable tolerance for inference error.
  Completion requires fresh-build evidence against the [first-build acceptance target](LISTENER_PROFILE_HARNESS_RESEARCH.md#first-build-quality-target-2026-10-05), with later listener feedback withheld from the builder's input.
  Fictional builds on 2026-10-14 avoided every planted trap once unrecorded measures stayed unknown.
  The remaining known gap was a fading older interest; the dossier now gives each artist its yearly plays and a trajectory label such as fading or returning.
  On 2026-10-25, a fresh DeepSeek Flash build on one fictional ten-year listener named the faded former favourite, the returning and rising artists, and the one-year burst, with no invented preferences.
  One fictional listener and one model is not proof of stable quality.
  The first build now uses the duration coverage of each listening window when it ranks artists.
  A mixed-source fixture checks that scrobbles with unknown skip status stay unknown and that an artist represented by several saves still appears as collection evidence.

### Daily use

- [ ] Use the desktop app daily on the owner's Mac and fix what that use finds.
- [x] Make `moondog doctor` exit non-zero when a required check fails, and describe an empty new install as "no library yet" with import hints instead of a missing Apple Music batch.
- [x] Fix the Spotify refresh timeout test that failed once on Node 24 in CI ("timeout fences a late response and explicit replacement").
- [x] Move `fast-uri` past its current security advisory, or move Ajv to a release that does, then rerun contract validation.
- [x] Replace the `Moondog/0.1 (https://ai.ruc.edu.cn/)` identity on Wikidata and ListenBrainz requests with the project's own contact.

### Library

- [ ] Use the first library slice daily and fix what that use finds: Saved, playlists in nested folders, songs and made tracks side by side, play on the chosen service, `/library`, and the agent's collection tools.
  The center stays the listener's: entries keep what names a song, not one platform's id, so a playlist outlives any one service.
- [x] Import a playlist link (Spotify, Apple Music, NetEase Music, QQ Music) into the library as a copy that keeps its link, and let it shape the listener's taste: a playlist they made does by default, any other one only when they say so.
  Playlists are the most direct way for a listener to tell Moondog their taste without exporting their listening data, so this stays a focus.
- [x] Read past the public page of a long Apple Music playlist in the macOS window and terminal.
  The signed Mac helper reads the public catalog in the link's storefront.
  A terminal without a compatible desktop installation uses the public page.
  A partial refresh keeps existing songs and their order.
- [x] Export a library playlist to Spotify as a copy, and let a later export bring that same copy up to date.
  Spotify can show the copy as a public playlist, and its Web API cannot make one private; Moondog says so and never calls the copy private.
  A playlist is made and arranged in the library; a music service reads one in, plays it, or takes a copy of it, and is never where it lives.
  A copy changed on Spotify since the last export is replaced only when the listener says so.
- [x] Make the agent's playlist plan a library playlist: `moondog_playlist_save` keeps the plan in the library, and sends its copy to Spotify in the same call when the listener names Spotify.
  The path that wrote a plan straight to Spotify is gone.
  The Spotify playlist tools that stay are for what already lives in the listener's Spotify account: read, exact edits, and removal.
  Saved and Spotify's Liked Songs stay separate.
- [x] Bring an imported playlist up to date from its link in the desktop Library or with `/library refresh`.
  The listener previews the change, and a partial read can only add songs.
- [x] Export a playlist as open files in the desktop Library and terminal.
  Each export includes a UTF-8 M3U8, ordered JSON, and available WAV files for tracks made in Moondog.
- [ ] Export a playlist directly to the Music app.
- [ ] Play a mixed playlist's made tracks between Spotify or NetEase songs, instead of leaving them out.
  The desktop playlist menu and `/library play-mix` can play the mix once using Apple's catalog and local audio.
  A made row also plays directly from the desktop Library with either service selected.
  Spotify restricts app-controlled segues between its recordings and other audio. [Spotify Developer Policy](https://developer.spotify.com/policy)
  The NetEase CLI's stopped state does not say whether playback ended or the listener stopped it.
- [x] Ground a message from an open playlist in that playlist and keep it in the listener's current conversation.

### Window layout

The owner's direction (2026-11-04): the window supports more than one form, and the listener arranges it.

- [x] Make the sidebar's conversations, library and taste three views the listener arranges: stacked as tabs, or split two at a time one above the other, by dragging a view's tab or header; the layout is kept.
  This ended the sidebar showing one or the other under a second switch, which fought the sidebar's own show and hide.
- [ ] Let a view dock in another column, such as the library beside the player, once the sidebar views have settled in daily use.
- [x] Make every menu that belongs to a control a native dropdown (owner direction, 2026-11-04).
  It opens from its control as a macOS pop-up or pull-down button does: over or under the control, with the current choice set on the control's words, not at the pointer.
  Only a right-click or context-menu-key menu opens at the pointer.
  The split sidebar's header switcher already works this way: `menuAt` in `app/renderer/renderer.mjs` anchors the menu to the control, and `positioningItem` sets its choice.
- The record wall planned here on 2026-11-04 became the library face of 0.4.0 (below).

### 0.4.0: Library face

The owner's direction (2026-11-26): the listener's own library stands level with the conversation.
Moondog is then a music app with a host in it, not a harness for an agent.
The room flips between two faces, the conversation and the library.
The sidebar, the record, now playing and Up next stay where they are on both faces, and so does the composer.
This is not a wall-first or collection-first app like Roon: the flip raises the library to the conversation's level, and no higher.

- [x] Add the flip: a two-icon switch centered in the title bar over the room, and ⌥⌘L, turn the room between the conversation and the library and back.
  A folded record fades out into the bar and leaves no mark there; the switch holds the middle alone (owner's choice, 2026-11-30).
  The sidebar's tabs keep switching only the sidebar.
  The window opens on the face the listener left.
  The room changes face at once, with no turn in between (owner's choice, 2026-12-03).
  The conversation's half of the switch is the small logo.
- [x] Browse Saved, folders, playlists, made tracks, albums and artists from the Library.
  The search field finds sleeves and songs, and each song's menu offers playback and Library actions.
  The song menu adds one row to the supported player's queue after the songs already waiting.
  The sidebar's library tab stays for now, and a playlist clicked there flips the room and opens it.
- [x] Write from the library face into the current conversation.
  The message names the open playlist, folder, album, artist, search, made tracks or Library overview.
  Its reference still opens the same place after a restart.
- [x] Keep a short action confirmation above the Library composer.
- [x] Show the Library as a listening room (owner's direction, 2026-12-03 to 2026-12-05).
  Two walls of shelves hold every album, face out, in the host's groups; the wheel comes closer and a drag moves the room.
  The room is printed with a fine newspaper screen, and its edges break into small squares that drift and fade.
  The record that plays leaves its place on the shelf, and its sleeve stands by the deck.
- [x] Let the host design the room and change it by words: several rooms are kept, a switch is immediate, and a small change sends only what changes.
- [x] Let the host light the albums it means on the wall and take the view to them.
- [x] Bring the listener's own Apple Music library into the library from the Mac app (Settings › Import): a collection of its own, apart from Saved, that a second reading brings up to date.
  It adds nothing to the taste profile.
  Songs that share an album's name and cover count as one album, whoever each song credits.
- [ ] Reach the records on the wall with the keyboard; today search and the folders do, and the wall needs the pointer.
- [ ] Ask the listener for a first room when the Library first opens.
- [ ] Check the host's grouping on real libraries; without it the wall stands in one group with no names.
  An explanation opens the conversation as it grows, and the listener can open a confirmation to see the full exchange.
- [x] Browse albums, artists and playlists in the terminal with the same Library queries and conversation references as the desktop.
  The selected name appears above the input.
  `/library close` leaves that selection.

Later layers, not in 0.4.0: local files and their playback, MuQ-MuLan analysis and a layout by sound, music databases such as MusicBrainz, and the flip in the iPhone app ([MUSIC_DECENTRALIZATION.md](MUSIC_DECENTRALIZATION.md)).

### First-run journey

- [x] Follow the [newcomer journey](TERMINAL_GUIDE.md#your-first-listening-session) to install the terminal, import a fictional history, read the profile and make one correction.
- [ ] Run at least three clean-install sessions with people who did not build Moondog, and record the first hesitation, the first success, and every misleading privacy or capability assumption.
- [ ] Turn every repeated failure from those sessions into a product fix or a documented boundary.

## Next

- [ ] Judge a build on the owner's real archive, and fresh fictional builds with more than one model, with the per-artist trajectory now in the profile dossier.
- [ ] Take the next listening loop slices in order: playback evaluations, outcome signals, an open descriptor layer, and a taste eval.
- [ ] Add a type boundary at the profile edge, for listening measures, evidence rows, and tool results that reach the agent runtime, without a repository-wide TypeScript migration.
- [ ] Split the terminal room along the screens it already has (sleeve, import, profile, conversation), with identical behavior.
- [x] Keep listening archive receipts available after restart, with listening dates, save dates, added plays, duplicates and richer replacements.
  Open **Import history** in Taste or run `/sources` to see the receipts and saved collection snapshots.
- [x] Compare incoming archives with saved history before confirmation, including richer replacements, duplicate records and newly covered UTC dates.
  Large histories show the overlap Moondog could verify.
  The import experience describes this slice and the recovery slice after it.
- [ ] Decide whether people who only want playback must create their own Spotify developer app.
- [ ] Evaluate recommendation quality with people, then publish the method and aggregate results only.
- [ ] Show album covers where the listener already looks (the sleeve lyric, a recommendation, now playing), as character art by default.
  [Issue #56](https://github.com/Audiofool934/moondog/issues/56) records the prototype's findings, including two search misses that need a test first.

## Later

- [ ] Move beyond streaming-first toward music decentralization: the local personal library, generative music, and an open format for independent artists.
  [Music decentralization](MUSIC_DECENTRALIZATION.md) records the stages; the owner opened stage 2 on 2026-10-29, and its first slice is shipped above.
  An atmosphere stream keeps making tracks for background listening, a new one queued while the last plays, steered away from what the listener skips.
  On Air starts and stops it: a mark in the desktop app's bar, `⌃⌘O`, and `/onair` in the terminal (2026-11-01).
  Next for it are Likes on generated tracks, a listener's replay counted as their attention, and an analysis stack that can score a stream's candidates.
- [ ] Carry listener intent and selected references into creative work without uploading raw history by default.
- [ ] Write a SQLite schema migration path before any release that changes stored data.
- [ ] Sign the Windows installer, so SmartScreen stops warning, and add an arm64 AppImage so Linux can be tested on an ARM machine and then offered.

## Owner gates

- [x] Confirm ownership and publication rights for source code, contracts, inherited DJ Claw material, and visual assets (2026-10-06).
- [x] Select the [Apache License 2.0](../LICENSE) (2026-10-06).
- [x] Use [Audiofool934/moondog](https://github.com/Audiofool934/moondog) as the canonical repository.
- [x] Use the Moondog name and the lunar-record visual identity.
- [x] Publish to npm through trusted publishing with provenance (2026-10-25).
  The registry serves the newest stable version as `latest` and the newest beta as `beta`; a stable version waits for the owner's approval in `release-approval`.
- [ ] Publish a security contact in `SECURITY.md` and a maintainer route.
- [x] Before the next public release that contains local generation, accept the Stability AI Community License for a public product and ship its copy and a Notice file ([Owner gates](MUSIC_DECENTRALIZATION.md#owner-gates)).
  The copy and the `NOTICE` file are in the repository and the package since 2026-10-30; the owner accepted the license by publishing 0.3.0-beta.1, the first release that contains them (2026-10-30).
- [x] Confirm which recent attention may shape a generation prompt, given Spotify's Developer Policy: stored plays, recent-play sync rows included; Spotify's own top artists stay out (2026-10-29, [Owner gates](MUSIC_DECENTRALIZATION.md#owner-gates)).

These decisions are intentionally not inferred from code or local repository state.

## Turning roadmap items into issues

Each unchecked item should become one outcome-shaped issue before implementation begins.
An issue should name the listener problem, the observable user path, the privacy and action boundaries, and the evidence that proves completion.

Bug reports and product ideas should use the [repository issue forms](https://github.com/Audiofool934/moondog/issues/new/choose).
Do not attach Spotify exports, Apple Music Library XML, OAuth credentials, personal Tasteprints, raw local database files, or unsanitized logs to a public issue.

## Supporting documents

- The [Product Charter](PRODUCT_CHARTER.md) defines the long-term thesis and non-goals.
- The import experience sets the direction and acceptance rules for each music service.
- [Release readiness](PUBLIC_RELEASE_READINESS.md) records the current release status and the checks behind it.
- The [DJ Claw lineage boundary](DJ_CLAW_LINEAGE.md) records which predecessor lessons carry forward.
