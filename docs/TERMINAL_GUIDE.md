# Terminal guide and reference

Moondog is a radio host just for you, and the Pi-based terminal listening room is one of the two places it works from, beside the [desktop app](../app/README.md).
This guide covers the local listening loop, optional connected capabilities, and the detailed contracts behind them.
Earlier browser prototypes were removed; Git history keeps them.
For the predecessor's relationship to this project, see the public [DJ Claw lineage boundary](DJ_CLAW_LINEAGE.md).

- [Install and launch](#install-and-launch)
- [First launch](#first-launch)
- [Your first listening session](#your-first-listening-session)
- [Other ways in](#other-ways-in)
- [Use the listening room](#use-the-listening-room)
- [Language](#language)
- [Personal lyric library](#personal-lyric-library)
- [Try fictional history](#try-fictional-history)
- [Exercise the real importer with fictional history](#exercise-the-real-importer-with-fictional-history)
- [Import and inspect listening history](#import-and-inspect-listening-history)
- [Bring independent ListenBrainz history](#bring-independent-listenbrainz-history)
- [Read the evidence](#read-the-evidence)
- [See the pulse between the landmarks](#see-the-pulse-between-the-landmarks)
- [Read the seasons inside the pulse](#read-the-seasons-inside-the-pulse)
- [See what stayed and what changed](#see-what-stayed-and-what-changed)
- [See how listening gathers](#see-how-listening-gathers)
- [Correct what Moondog gets wrong](#correct-what-moondog-gets-wrong)
- [Private Tasteprint reports](#private-tasteprint-reports)
- [Saved listener profiles](#saved-listener-profiles)
- [Public web research](#public-web-research-in-the-tui)
- [Enable agent conversation](#enable-agent-conversation)
- [Local music data control](#local-music-data-control)
- [Grounded catalog discovery](#grounded-catalog-discovery)
- [Song previews without Spotify](#song-previews-without-spotify)
- [Spotify connected actions](#spotify-connected-actions)
- [Conversation and memory](#local-memory)
- [Verify a checkout](#verify-a-checkout)

## Install and launch

Use Node.js `>=22.19.0` on macOS or Linux and the npm version declared in `package.json`.
From a source checkout:

```bash
git clone https://github.com/Audiofool934/moondog.git
cd moondog
npm ci
npm start
```

To make the local `moondog` command available outside this directory, link the checkout once:

```bash
npm link --ignore-scripts
moondog
```

The commands below use this linked executable.
Without a link, use `npm run moondog -- <command>` from the checkout.
The same app is also published as the public npm package `@audiofool/moondog`.

The launcher selects the first Node executable on `PATH` that satisfies Node `>=22.19.0`.
Set `MOONDOG_NODE` to an explicit compatible Node executable when an override is needed.
Run `moondog doctor` or `moondog status` to inspect the local runtime.
`moondog doctor`, or `/doctor` in the listening room, ends with a short report to paste when you report a problem: the versions, the model, and the codes of recent errors.
It has no messages, songs or keys, and Moondog sends it nowhere.

## First launch

The first time Moondog opens, it asks two things before the record sleeve: where to play music, and which model to talk through.
A step that is already set is skipped.

1. Choose Spotify, Apple Music, or NetEase Music with the arrow keys and Enter.
   Spotify plays whole songs on your Spotify devices; `/spotify help` shows how to connect your account later.
   Apple Music plays 30-second previews in the terminal.
   NetEase Music plays through its own `ncm-cli` tool and is offered once that tool is installed; until it is signed in, choosing it shows the command to run.
2. Choose a model.
   This opens the same picker as `/model`, then the sign-in that the model needs, as [Enable agent conversation](#enable-agent-conversation) describes.

Esc skips the rest, and `/service` and `/model` do the same steps later.
If you send a question before connecting a model, it stays in the editor.
Press Ctrl+P and choose `/model` to finish setup, or use `/resume` after a restart to pick up the question.
The first run ends when you skip it, or once a music service is saved and a model can answer.
After that it does not come back.
The desktop app asks the same two questions and keeps the answers in the same files, so a choice made in one reaches the other, and ending the first run in one ends it in both.
Ctrl+C leaves Moondog as usual; a first run that is not finished asks again at the next launch.

## Your first listening session

Try a fictional Spotify history in a temporary room with its own settings and profile.
You can complete the session without a Spotify account or a model.
On macOS or Linux with Node.js 22.19.0 or newer, install Moondog if you need it.

```sh
npm install --global @audiofool/moondog
```

Generate the history and open the room from the same folder.

```sh
(
  cd "$(mktemp -d)" || exit 1
  export MOONDOG_CONFIG_HOME="$PWD/config"
  export MOONDOG_STATE_HOME="$PWD/state"
  moondog demo-history --output "$PWD/Fictional listening.zip" && moondog
)
```

1. At **Where should I play music?**, press Esc to skip setup.
2. Type `/import` and press Enter.
   Choose **Spotify**, **Add past listening history**, then **Choose my Spotify ZIP**.
3. Type `Fictional listening.zip` and press Enter.
   The preview shows 52 plays across 14 tracks, from September 2023 to August 2026.
   Choose **Add to my profile**.
4. The profile opens immediately.
   Type `Midnight Lines` to find the song by Mara Vale.
   Its details show seven plays and a 732-day gap before you came back to it.
5. Press Enter to open the song's actions, choose **I like this**, and press Enter.
   The song now shows **You like this** alongside the original play counts.
6. Press Esc, type `/taste`, and press Enter to reopen the profile.
   Find **Midnight Lines** again and choose **Undo my choice** from its actions.
   The seven plays remain after the choice is removed.

Press Esc and enter `/quit` to return to your shell.
Your next ordinary launch uses your usual profile.

## Other ways in

The desktop app in `app/` is a native window on the same core, and it shares the same profile, settings, and sign-ins as the terminal room.
From a checkout with dependencies installed, start it with `cd app && npm ci && npm start`; the [desktop app README](../app/README.md) has the details.
The project page in `site/` plays a short scene in the desktop app's real window, in the browser, on made-up data, as the [project page README](../site/README.md) describes.

## Use the listening room

Every `moondog` or `npm start` launch starts a new conversation in the character-native listening room.
The lunar record, dog silhouette, and needle are drawn with Braille dots and geometric lines, with hand-lettered ASCII available as an alternative.
There are no embedded images or terminal image protocols.
Moondog is black and white, like the moon: paper is black ink on white, and charcoal is moonlight on black.
The only other colors are the six from the prism on The Dark Side of the Moon, used for meaning: red when something fails, orange for a caution, green to confirm, and the full spectrum on the status mark while Moondog works.
Those colors carry through conversation, profile views, menus, input, and status details.
The record is toned like the logo, with faint grooves, a grey surface, and the dog at full strength.
On a wide terminal the record sits beside the title; on a tall or narrow one it stacks above it, whichever leaves the record larger.
Side by side, the group is centered on the screen, the MOONDOG wordmark sits level with the dog's eye, and the lyric scrolls midway between the record and the input box, from the title's right edge to the record's left edge.
Use `/resume` to browse recent saved conversations, filter by title, and press Enter to continue one.
The list shows each conversation's last activity and message count; Escape returns without switching.
`/resume <session-id>` restores a conversation directly, and `/new` starts another while keeping the previous one saved.
Restoring a conversation loads its recent transcript and model context together.
Your listening profile and durable memories remain available across conversations.

Press Tab on an empty home input to explore the actions, then use the arrow keys and Enter.
Escape or Tab returns to typing; typing while an action is selected also goes directly to the input.
Press Ctrl+P anywhere while idle to search commands.
Menus filter by name and description as you type, scroll to keep the selection visible, and preserve the conversation draft when cancelled.
Escape from model selection returns to the provider list.

Command arguments complete as you type, including `/theme`, `/art`, `/motion`, `/service`, `/web`, `/spotify`, `/auth`, and provider/model choices in `/model`.
Use Tab or Enter to accept a partial suggestion; a fully typed legal command executes on the first Enter.
File paths retain Pi's Tab completion and quoting behavior.
The header identifies the current provider and model when configured, giving the model priority on narrow terminals.
From 72 columns it takes one line, with a rule under it, unless the model's name is too long for that.
From 112 columns and 28 rows, the first run shows the record beside its questions, unless `MOONDOG_ART` is `ascii` or `off`.
Once you leave the opening, it names the conversation from the first thing you asked.
The listening room is one fixed screen.
The header, your draft, and the status line stay in place while the conversation scrolls behind them.
Page Up and Page Down move through that conversation, Home jumps to the beginning, and End returns to the latest line.
The mouse wheel scrolls it too.

During a model request, each step appears in the conversation as it starts.
While that request runs, the status row says Thinking or names the step in progress, and it shows the elapsed time.
Enter adds the next message to a queue above the draft, and that message sends when the current one finishes.
If a reply fails, the messages behind it wait until the next reply ends well, so a model out of reach doesn't fail them one by one.
Up on an empty draft brings the last queued message back so you can change it.
The hint offers cancel when the work can be stopped.
When the answer arrives, those steps stay above it, with a count of what finished, what failed, and what was not confirmed.
The status row then says that Up recalls this conversation.
On a tall terminal the hint names send.
The home explore hint stays on the opening.
Not confirmed means a step started without a completion event, including interrupted work.
Cancellation does not undo actions that already completed.
These display receipts are not added to model context or restored with saved conversation history.
Ctrl+C cancels model and web requests; local commands that cannot be cancelled here show a waiting hint and finish their current step.
Import and profile views show a finishing hint while their local step is running.

```text
/home
/resume
/theme paper
/theme charcoal
/theme terminal
/art braille
/art ascii
/motion off
/service
/import
```

`/home` revisits the opening without clearing your conversation.
`/theme` opens the appearance menu; changes apply to the current session.
Set `MOONDOG_THEME=paper`, `charcoal`, `terminal`, or `auto` before launch to choose a startup preference.
Auto uses the terminal's `COLORFGBG` hint when available and otherwise selects charcoal.
`MOONDOG_ART=ascii` chooses ASCII; `off` keeps the opening minimal.
`/art text` is an alias for ASCII.
The character logo animates on the idle home screen: lunar marks rotate around the record, a small highlight follows the groove, and the needle contact pulses.
The 64-frame loop lasts eight seconds, while the dog silhouette and wordmark stay still.
The animation clock stops during typing, navigation, menus, and conversation, then resumes on the idle home screen.
After five minutes without a key, the pointer or the terminal's focus the record rests, and it turns again as soon as you are back.
Minimal layouts can still scroll the lyric when there is room to display it.
`MOONDOG_MOTION=off` or `/motion off` disables animation.
`NO_COLOR` preserves monochrome character art, and `TERM=dumb` selects ASCII without styling or animation.
The layout reduces artwork before sacrificing room for the input, and works without Kitty or iTerm image support.
`/service` chooses where Moondog plays music: Spotify, Apple Music, or NetEase Music.
`/service apple_music` switches straight to one; the choice is saved and the desktop app follows it.
`/generation` says whether Moondog can make music on this Mac with Stable Audio 3, powered by Stability AI; `/generation on` turns it on, `/generation on ~/path/to/mlx` points at another install of Stability AI's MLX build, and `/generation off` turns it off.
Once it is on, ask for a track in your own words, ask to hear one Moondog made again, or ask for music to keep going while you work; `/onair` asks for that stream in one word, and takes it off the air when one runs.
`/skip` moves a stream to its next track and `/stop` ends it; the playing row says when the stream ends at the latest.
Ending a stream starts nothing it paused.
Stable Audio 3 runs offline, and the track and its receipt stay in Moondog's state folder; your request still goes to the model you talk through.
A stream keeps the audio of its newest three tracks; the others keep their receipts.
A track you keep in your library keeps its audio.

`/library` lists your library: Saved, then your folders and playlists.
Use `/library albums`, `/library artists`, or `/library playlists` to browse the same music you see in the desktop library.
Add a search after the command to narrow the whole collection, for example `/library albums blue`.
Use the arrow keys and Enter to open a result.
The album artist or playlist folder helps distinguish names that occur more than once.
The room lists the first 20 songs and shows the selected name above the input.
Ask "What connects these songs?" to send that collection with your question in the current conversation.
Use `/library close` to return to ordinary conversation, or open a different collection to switch.
Songs by artists and the tracks Moondog made sit in it side by side, and each says which it is.
`/library save` keeps the song or track playing now in Saved, and `/library save Night drive` keeps it in that playlist, which it makes if there is none.
When the music service identifies the recording, Moondog keeps that ID so you can replay the same version.
`/library play Night drive` plays a playlist on the music service you chose.
`/library import <link>` copies a Spotify, Apple Music, NetEase Music or QQ Music playlist into your library.
A playlist you made on Spotify also shapes your taste by default.
Add `taste` after another playlist's link to include it, or `no-taste` to keep an import out of your profile.
Connect Spotify to open a Spotify link. The other services read public links without sign-in.
On a Mac with a compatible Moondog desktop app, the terminal can read past the first page of a public Apple Music playlist.
The desktop uses the same reader. If the Mac helper is unavailable or a later page fails, the preview shows the songs it could verify.

`/library import ~/Music/Night.m3u8` reads a playlist file (M3U, M3U8 or PLS) into your library.
Songs from your music folders play from your own files, even if the files have moved since the playlist was written.
The others keep their names, so your music service can play them.
In the desktop app, drop the file on the window or choose **Import a playlist file…** in the Library's new menu.

Use `/library refresh` to choose a linked copy, or `/library refresh Night drive` to find it by name.
If you already opened a linked playlist in this conversation, `/library refresh` previews that copy directly.
The preview shows how much of the source Moondog could read, how many songs it would add or remove, and whether their order would change.
For a complete source, applying the refresh replaces the songs in the copy, including songs you added only there.
With a partial or unknown total, it only adds new songs and keeps the current order.
Tracks Moondog made stay in the playlist.
Choose **Apply refresh** to update the local copy, or press Esc to cancel.

Use `/library export-files ~/Music/Playlist copies` to write a playlist to a folder on this computer.
Use an existing destination folder. Spaces in its name are fine.
If a playlist or Saved is open in this conversation, Moondog exports it directly.
Otherwise, choose a playlist by name and folder, or press Esc to cancel.
Moondog shows the new folder's path and counts the entries with and without song links or audio.
The new folder contains `playlist.json`, `playlist.m3u8`, and copies of the available tracks Moondog made and of your own music files.
Repeated entries for the same track share one file.

`/library export Night drive` sends a playlist to Spotify as a playlist there.
Spotify decides who can see it: the copy can show as a public playlist, and Spotify's Web API gives Moondog no way to make it private, so change that in Spotify if you want to.
The playlist stays yours in the library, and Spotify holds a copy: exporting it again updates that same copy with the songs, order and name it has now.
If you changed the copy on Spotify since the last export, nothing is sent; add `replace` after the name to overwrite it.
Tracks Moondog made stay in the library, because Spotify can't hold them.
Use `/library play-mix Night drive` to hear catalog songs and made tracks in playlist order without changing your selected service.
The terminal plays Apple Music previews and full local WAVs.
Moondog can load up to 50 entries at a time and reports unavailable entries and later rows separately.
`/library play Night drive` uses the selected service as usual.
Spotify and NetEase play the service songs in that playlist.
You can also ask in your own words, such as "save this" or "play my rainy-day playlist".
The desktop app shows the same library in its sidebar, with folders inside folders four levels deep, and as the room's library face (⌥⌘L), with its albums and artists beside the playlists.
The library is `library.sqlite` in Moondog's state folder, and it stays on this Mac.

Music making runs Stability AI's Stable Audio 3: the MLX build on an Apple silicon Mac, and the CPU build on Windows x64 and on Linux x64 or ARM64.
Moondog sets it up when you ask: `/generation download medium` or `/generation download small`, or Download in the desktop app's Settings › Playback › Music generation.
The first download asks you to agree to the Stability AI Community License and the Gemma Terms of Use, which cover the T5Gemma text encoder.
Moondog downloads only from the official sources, pinned to versions it has been tested with: uv from Astral's GitHub releases, the code from Stability AI's GitHub repository, Python and its packages through uv, and the weights from Stability AI's Hugging Face repository.
It checks every file against its SHA-256 before use, keeps everything in `stable-audio-3` in Moondog's state folder, and resumes a download that stopped.
Medium (best sound) is about 5.2 GB, and Small Music (faster and lighter) about 1.7 GB.
`/generation use medium` or `/generation use small` picks the model, `/generation cancel` stops a download, and `/generation remove medium` deletes a model; removing the last one deletes the whole setup.
Making music itself never downloads anything.

An install you already have keeps working: Moondog looks in `~/Developer/stable-audio-3/optimized/mlx`, and for another folder, use `/generation on` with that folder, the folder field in Settings, or `MOONDOG_SA3_DIR`.
Moondog only reads such a folder and never deletes it.
Stable Audio 3 is under the Stability AI Community License.
`/import` opens a native guide for music-service exports and public playlist links, with preview and confirmation before saving.
`/import "/path/to/history.zip"` opens the file preview directly.
`/help` shows the terminal guide; `/help all` includes the complete CLI reference.

The TUI reads the configured local profile and never loads fictional listening history automatically.
Profile viewing and correction work without a model or music-service connection.
Use `/auth` and `/model` only when you want agent conversation.

### Your own music files

`/library add-folder ~/Music/Albums` adds a folder, and every song in it joins the library beside the ones from your music services.
Its albums, artists and covers come from the files' own tags; a picture named `cover` or `folder` beside them stands in when a file has none.
When a numbered song's tags leave out the album, its folder's name is used, and `CD 2` or `Disc 2` gives the disc.
A compilation whose tags name no album artist stays one album, by Various Artists.
An album kept as one file with a CUE sheet, beside it or inside it, is split into its songs. The file itself stays whole.
Where nothing can cut it (macOS cuts FLAC, Apple Lossless, WAV, MP3 and AAC itself; other systems and formats need FFmpeg, except WAV), it stays one song.
They are in a collection called Local music, and any of them can go in Saved or a playlist.
Moondog only reads the files. It reads a folder again when something in it changes, and a renamed or moved song keeps its place in your playlists.

`/library folders` lists the folders, `/library scan` reads them again now, and `/library remove-folder` takes one out without touching its files.
In the desktop app, Settings under Import does the same.
macOS asks before Moondog reads Downloads, Documents, the Desktop or another drive. A folder it refuses keeps its songs in the library, and System Settings › Privacy & Security › Files & Folders is where to allow it later.
A song on a drive that is not connected stays in the library and plays again when the drive is back.

The titles, artists and albums of your files can go to the model you chose, as the rest of your library can: when you talk about your music, and in the desktop app when Up next picks from up to 60 of their titles and artists.
The files themselves, and where they are, are not sent.

`/library sound on` lets Moondog find these songs by how they sound.
It downloads a model once, about 125 MB: LAION's CLAP2-XXS (Apache 2.0) and the ONNX Runtime that runs it.
Then it listens to three ten-second parts of each song in the background, on this computer. The audio is not uploaded, and new songs are heard as they arrive.
Ask for your own songs by mood or sound ("something slow with piano from my files"), or for ones like a song you name. In the desktop app, a song's menu also has **Find similar songs**.
The model hears timbre, instruments and mood. It doesn't know tempo, key, lyrics or who is playing, so treat its picks as suggestions.
`/library sound` shows how many songs it has heard, and `/library sound off` deletes the model and what it learned.
A Mac reads the common formats itself; elsewhere anything but WAV needs FFmpeg.

What Moondog plays of your files counts in your listening history. If you have none yet, the first song you hear for 30 seconds or to its end starts one, kept on this computer like the rest.

A playlist that is all files plays on any service. When the service you chose isn't connected, the files in a mixed playlist play and its other songs wait. With Apple Music chosen, files and Apple Music songs play in one queue. In the terminal its songs are 30-second previews; the Mac app plays them whole with a subscription.
One window or terminal plays at a time: starting music in one stops Moondog's player in the others. `/skip` and `/stop` reach what plays there when this terminal has nothing on.
With Spotify or NetEase, Moondog plays the files and passes to the service for its songs and back, in the playlist's order.
Spotify's repeat setting stays as it is: set to repeat a playlist, it does not hold the list up; set to repeat one song, that song goes on until you turn it off.
When Spotify is playing on another device, such as a speaker, the whole playlist plays there, with Spotify's own recording of each song it has.
When your files carry ReplayGain or R128 tags, songs louder than the rest are turned down to match: by the album's tag when an album plays in order, and by the song's own otherwise.
No song is turned up, and a file without the tags plays as it is. `/library even-loudness off`, or Settings under Playback in the desktop app, turns this off.
MP3, AAC, FLAC, WAV, Ogg and Opus play as they are. Apple Lossless and AIFF are converted by macOS, and other formats need FFmpeg installed.

## Language

Moondog replies in English, Simplified and Traditional Chinese, Japanese, Korean, Spanish, French, German, Brazilian Portuguese, and Italian.
The terminal's screens exist in English, Spanish, Brazilian Portuguese, Japanese, and Simplified Chinese; the Mac app's words exist in all ten.
Each reply follows the language of your message: its script, its common words, or an explicit request such as "reply in Spanish" or "responde en inglés".
Song, album, and artist names never decide it, so "Play La Bamba" stays English.
When a message gives no clear sign, such as a bare artist name, Moondog uses your chosen language.

Choose it with `/language`, or name one directly: `/language en`, `es`, `pt`, `ja`, `zh`, `zh-Hant`, `ko`, `fr`, `de`, or `it`.
The choice is saved in `language.json` next to Moondog's other settings.
On a fresh install it follows your system language (`LANG`), and the `MOONDOG_LANGUAGE` environment variable overrides both.

The chosen language also sets the language of your saved listening profile the next time you build it with `/profile build`.
Names of artists, albums, songs, and playlists stay exactly as they are.

Moondog's own confirmations, Spotify receipts, and errors are translated, and so are the menus, the import guide, help, the profile view, and the footers.
Screen text follows your chosen language and switches as soon as you use `/language`.
With Traditional Chinese chosen, the terminal's screens read Simplified Chinese; with the other languages without screens, they read English.
Output from shell commands such as `moondog spotify ...` stays English.
To add a language, see [Translating Moondog](TRANSLATING.md).

## Personal lyric library

The home opening can come from music in your listening profile.
Explicit likes and imported preferences have the most weight; saved songs, playlist anchors, and repeated listening also supply candidates.
Track and artist Avoid choices exclude songs, including exclusions beyond the profile's visible summary.
Repeated listening is a familiarity signal, not an explicit Like.

Moondog queries [LRCLIB](https://lrclib.net/docs) in the background using the selected song's title and artist.
It does not send your profile, listening events, credentials, or conversation to the lyric provider.
The library stores provider text, synchronized LRC when available, parsed timed lines, source identifiers, matched metadata, and retrieval times in `lyrics.sqlite` beside the local listening-history database.
It uses the same `MOONDOG_STATE_HOME` / `MOONDOG_CONFIG_HOME` state-directory rules.
An exact normalized title and artist match is required; missing lyrics, instrumentals, and mismatched versions do not supply home text.
When a trusted album or track duration is available through the library API, these also constrain the match.

Each startup reads cached lyrics first and checks up to twelve uncached or stale candidates in the background, with a thirty-second budget.
Successful entries remain fresh for thirty days; unavailable matches are checked again after seven days.
Requests are sequential and respect the provider's retry delay.
The home shows one short, original-language line at a time and omits the byline.
The opening pauses briefly, then scrolls from right to left in a single row.
After the line leaves the screen, another is picked at random from the eligible cached lyrics and enters from the right after a small gap.
Selections avoid recent lines and consecutive songs when possible, and never immediately repeat a line when another is available.
With no eligible cached lyrics, the default opening lines rotate instead.
Rotation uses the local library without starting new network requests; profile changes update the eligible pool.
Typing and menu navigation pause its movement; `/motion off` restores a static, wrapped line, as do plain terminals.
On an empty cache, the existing opening remains until the first suitable personal lyric arrives.
No model is used to invent, translate, or rewrite lyrics.

Use `/lyrics` for library counts and the current home line's song and source, or `/lyrics sync` to check the next batch.
Ctrl+C cancels a manual sync, and quitting cancels background work.
Set `MOONDOG_LYRICS=off` to disable online fetching while retaining cached home lyrics.
Profile import, correction, and refresh update the eligible songs.
The lyric library is separate from listening/profile export and reset scopes; those operations leave this cache intact.
Provider availability and coverage vary, so the default opening remains available offline or without a match.

```text
/taste
/taste report
/profile corrections
/profile correct --track "Track title" --by "Artist name" --avoid
/profile retract <correction-id>
```

`/taste` opens an interactive listening profile; `/profile` is an alias.
Type to filter tracks and artists, use the arrow keys to pick one, and press Enter for **Why it's here**, **I like this**, **Keep it out**, or **Undo my choice**.
Tab switches between All, Tracks, Artists, and Your choices.
The selected song or artist shows what you played separately from what you told Moondog, and anything you kept out stays in the list so you can change your mind.
Every change refreshes the profile in place without a model request or music-service connection.
Escape returns to the previous screen with your conversation draft preserved.
Ctrl+R refreshes local evidence, Page Up and Page Down scroll the selected detail, and Ctrl+O opens the full report.
`/taste report` shows the full report: your years one song at a time (*Time*), songs gone quiet (*Wish You Were Here*), songs that came back (*Coming Back to Life*), songs played again right away (*Echoes*), and what the data can't see (*The dark side of the moon*).
You can search every song with a title and artist in your imported Apple Music library, including songs with no ratings or recorded plays.
Type the artist's name to distinguish songs that share a title.
The listening history contributes a selection of tracks and artists to this list.
For a deeper analysis, ask Moondog: "Build my listener profile from all my imported data, including less-played music."
The built-in listener-profile workflow starts with full source coverage and uses `moondog_profile_explore` to investigate complete evidence sections through search and pagination.
Whole-library Apple artist and genre aggregates include every imported track before selecting the displayed facets.
Exploration separates retained Spotify events, export overlap removal, private-session exclusions, saved and playlist evidence, direct choices, and Apple library snapshot counts.
Extended Spotify imports include music records in both `Streaming_History_Audio` and `Streaming_History_Video` members; non-music rows remain excluded.
Moondog reads sections named for a single year or a range, such as `Streaming_History_Audio_2023-2024_0.json`.
If an older version imported only the single-year sections, import the same ZIP again to recover the missing plays.
Re-import the original ZIP to add video-member music omitted by an older importer; existing events and corrections are preserved and repeated imports remain idempotent.
The overview lists each available section and its complete item count; `query`, `offset`, and `next_offset` reach beyond the compact profile examples.
Search also matches playlist names and provider descriptions; playlist results retain their names and latest observed addition date as curation context.
An analysis describes the imported evidence and does not claim complete lifetime coverage beyond the supplied exports or convert inferred taste into an explicit preference.
A correction records only the explicit stance you chose and preserves the original listening history.
Keeping an artist out still applies when you like one of their tracks; undo the artist choice separately to change that.
The explicit `/profile correct` and `/profile retract` commands also return to the refreshed profile.
Quote titles, artists, notes, and paths that contain spaces.
These are command arguments, not shell expressions.

When external discovery is ready, a track's Enter menu also offers **Find more like this**.
It returns to the conversation with an editable request for three songs and their recommendation reasons.
Your existing draft stays intact, with the selected title and artist added; choosing another track replaces that selection.
Press Enter to send, or keep editing first.
Without a connected model, the draft stays in the editor while you use `/model` to connect one.
If discovery services cannot be reached, press ↑ to recall the request and Enter to retry with the same selected track.
The selected profile track can come from Spotify history even when it is absent from your Apple library.
Changing or removing its displayed title or artist removes the automatic handoff of the original selection.
External discovery also works with a history-only profile; importing an Apple Music library is optional.
Recommendations show their listening-derived artist connections and release metadata.
The model proposes the selection and order; these connections do not establish audio similarity or prove that a song is new to you.
English and Chinese explanations follow your request text or explicit language instruction, while track and artist names retain their original language.

To add a saved Spotify archive from inside the TUI, use `/spotify import-history "/path/to/spotify-history.zip"`.
Every successful import keeps its receipt and full cumulative report in the conversation, then opens the interactive listening profile in the same TUI session.
This also happens for a repeated archive, without adding duplicate listening events.
Review or correct the reading there, or continue the conversation without a confirmation step.
`/taste` remains available when you want to revisit the profile later.
The archive import works without Spotify OAuth.
For a temporary preview without importing, use `npm run moondog -- taste --from "/path/to/spotify-history.zip"` from the shell.

`/sources` shows the saved import history, including after you close and reopen Moondog.
You can also open **Import history** in the desktop Taste view or run `moondog sources --json` from the shell.
Each listening receipt separates the dates in the file from the day you saved it and reports the change in effective plays.
For Spotify quick import, one receipt includes the recent plays and any library entries you confirmed together.
An Apple Music XML entry shows when the library was exported and how many tracks it contained.
Older imports show the information recorded at the time.

## Try fictional history

With Node.js `>=22.19.0`, run:

```bash
npm ci --ignore-scripts
npm run demo
```

The offline demo needs no personal data, OAuth credential, model API, or music-service connection.

It executes the same grounded path used by the real agent:

```text
profile.summary -> profile.explain -> library.search -> playlist.plan
```

You will see a six-track plan move from explicit preference anchors toward measured unfamiliarity, with each selection tied to bounded evidence and a host-validated candidate set.
The demo ends with one next step: open the listening room (`npm start` from a checkout, `moondog` when installed) and type `/import`.

Use `npm run --silent demo -- --json` to inspect the complete machine-readable trace and playlist plan.

## Exercise the real importer with fictional history

If you want to test the actual Spotify import path before using personal data, generate a deterministic fictional Extended Streaming History ZIP:

```bash
mkdir -p outputs
npm run generate:demo-history -- \
  --output "$PWD/outputs/moondog-fictional-history.zip"
npm run moondog -- taste \
  --from "$PWD/outputs/moondog-fictional-history.zip" \
  --json
```

From a linked source checkout, use `moondog demo-history --output /absolute/path/to/moondog-fictional-history.zip`.

The 52 synthetic plays span 2023 through 2026 and produce a real four-stop Listening Time Machine, a 36-month Listening Pulse with 15 active retained months, 13 fixed UTC quarters with 12 active Listening Seasons, four long-gap return tracks, three played-back-to-back tracks with three-play sequences, 15 approximate listening stretches with a four-play median, two multi-track release-depth records, continuity and change, recent movement, repeat listening, and rediscovery candidates through the production importer and profile projection.
Every artist, track, album, timestamp, and Spotify-shaped track identifier is fictional.
The ZIP contains no account, IP, country, platform, device, or username fields.

Generation reads no private store, makes no network request, performs no provider action, writes the result as mode `0600`, and refuses to replace an existing destination.
Repeated generations at fresh paths are byte-identical.
The one-off `taste --from` command above also leaves persistent profile state untouched.

Use `/import "/absolute/path/to/moondog-fictional-history.zip"` inside the TUI to exercise persistent import and immediate profile review.
That explicit action adds fictional listening events to your configured local profile, so use a separate `MOONDOG_STATE_HOME` when you want to keep demonstration state isolated.
Keep the generated ZIP under the ignored `outputs/` directory rather than adding it to the source tree.

## Import and inspect listening history

Start with `/import`, or choose **Import your music** from the home screen.
Choose **Spotify**, **Apple Music**, **YouTube Music**, **Last.fm**, **QQ Music** or **NetEase Music** first.
The guide explains the available quick-start and past-history routes for that service.
While a file opens, press Esc to stop reading and choose another file.
Moondog saves the listening data when you confirm the preview.
All imports work without a model and open the cumulative Profile after confirmation.
Other existing sources remain available under **Other sources**.

| Service | Start with | Past listening |
| --- | --- | --- |
| Spotify | Connect for your library, top artists and tracks, and up to 50 recent plays, with current developer-app setup requirements | Account Data or Extended Streaming History ZIP |
| Apple Music | Export Library.xml from Music on Mac | Privacy-request guide only; archive parsing is not available |
| YouTube Music | Takeout music-library-songs.csv or a ZIP containing it | Takeout watch-history.json or a ZIP containing it |
| Last.fm | Your username | Every scrobble and your loved tracks, read from Last.fm |
| QQ Music | Paste a public playlist share link | Account history import is not available |
| NetEase Music | Paste a public playlist share link | Account history import is not available |

**YouTube Music:** open [Google Takeout](https://takeout.google.com/), deselect other products and select YouTube and YouTube Music.
Include music library songs and history, and set the history format to JSON.
Request a one-time ZIP download, wait for Google's email, and save the result in Downloads or a folder you choose.
Return to the YouTube Music guide and select the ZIP, or an extracted `music-library-songs.csv` or `watch-history.json`.
The library CSV uses Google's Video ID, Song Title, Artist Name and optional Album Title columns.
History requires a music-specific header or music.youtube.com watch URL, a valid video ID and timestamp, and an English or Chinese watched-action title.
Ordinary YouTube viewing, unrecognized action titles and incomplete entries are skipped and counted in the preview.
Channel names are not assumed to be recording artists, and missing played duration stays unknown.
General YouTube playlist CSVs, HTML history and uploaded audio files are not imported.

**Last.fm:** type your username, or paste your profile link (`last.fm/user/<username>`).
Moondog reads every scrobble, newest first, up to the moment the read started, and then your loved tracks.
A long history can take several minutes, because Last.fm sends 200 scrobbles at a time; the count shows as it goes, and Esc stops it without importing anything.
Your profile must show recent listening publicly; in Last.fm Settings > Privacy, turn off "Hide recent listening information".
Moondog reads Last.fm with its own API key, so a username is all it needs.
To use your own key instead, set `MOONDOG_LASTFM_API_KEY`; if Last.fm ever refuses Moondog's key, the guide asks for yours and saves it in `lastfm.json` next to your other Moondog settings.
Loved tracks count as songs you keep, and scrobbles as plays; Last.fm does not say how long you listened.
Importing again adds only the scrobbles that are new since the last import.
Listening data comes from [Last.fm](https://www.last.fm/).
Limits are 256 MB per ZIP, 64 MB per selected file, 100 selected members and 100,000 music records per import.
For large exports, extract just the supported files and import them separately.
Google's [music export schema](https://developers.google.com/data-portability/schema-reference/youtube) and [activity schema](https://developers.google.com/data-portability/schema-reference/my_activity) describe the source fields.

**QQ Music and NetEase Music:** in the service, open a playlist you want represented in your profile and choose Share > Copy link.
Paste the link or copied share text into the corresponding Moondog guide.
The preview shows the playlist name, sample songs and the available count compared with the service's reported total, when supplied.
Only public metadata is read, without account passwords or cookies; private playlists require another supported source.
If a short link cannot be resolved, open it in your browser and copy the full playlist page URL.
These adapters use the services' public website metadata responses, which can change or limit results; availability is checked on each preview.
Importing a selected playlist does not imply you created it, liked every song or played any of its songs.
Collections and history keep their platform labels in the same cumulative profile, and repeating an identical import adds no duplicate evidence.
These imports add observations; they do not synchronize later playlist removals or replace existing preferences.

**Quick start** connects Spotify and previews your library and up to 50 recent plays before you choose **Add to my profile**.
The library covers saved songs and albums, followed artists, playlists you made, and Spotify's top artists and tracks for three periods.
Importing reads only; it does not control playback or change your Spotify library.
The sign-in is Moondog's standard one, so the same connection also lets the listening room play and queue music.
Recent listening has playback timestamps but no actual played duration, and cannot reconstruct the full history.
This release needs a configured Spotify developer app; the guide provides setup instructions and a Client ID input if needed.
Sign-in stays in the listening room and shows what to check if Spotify reports `INVALID_CLIENT` or an invalid redirect URI; **Esc** cancels and **Change Client ID** replaces a mistyped ID.
Right after sign-in, Moondog reads your Spotify account once, so a missing User Management entry or an owner without Premium shows up before any import.
New development apps require Premium for the app owner and support at most five allowlisted users, as described in [Spotify's quota rules](https://developer.spotify.com/documentation/web-api/concepts/quota-modes).
File import remains available without Spotify authorization or developer-app setup.

If you need Spotify data, choose **Spotify > Add past listening history**, open [Spotify's account privacy page](https://www.spotify.com/account/privacy/) from the guide and use **Download your data**.
Extended Streaming History provides the longer listening history, while Account Data contains past-year history plus supported library and profile snapshots.
Both ZIP formats work; keep the downloaded ZIP intact.
The [Spotify download instructions](https://support.spotify.com/us/article/data-rights-and-privacy-settings/) and [data descriptions](https://support.spotify.com/us/article/understanding-your-data/) explain the available packages.
If Spotify is still preparing the export, return to `/import` when it is ready; an existing local profile remains usable meanwhile.
Spotify login and recent-play reads do not reconstruct the full exported history.

Save the downloaded ZIP on your computer, usually in the browser's Downloads folder or the location you choose.
Choose **Spotify > Add past listening history**, then **Choose my Spotify ZIP**, and paste or drag one file path into the terminal.
Tab completes paths, including quoted paths with spaces.
Plain paths, quoted paths, Finder-escaped paths, `~/` paths, and local `file://` URLs are accepted.
The original source is kept unchanged.
Missing files and unsupported inputs leave the path in place so you can fix it.

Enter inspects the file and shows its source, listening-record and track counts, retained listening dates, actual-duration coverage, and supported profile evidence.
The preview also shows the expected change in your saved play count and how many records it recognizes.
For a repeat or overlapping archive, you can see what Moondog already has before you save.
For a history too large to compare in full, the preview shows the overlap it could check.
The receipt gives the final counts when you save.
No listening history is added until you choose **Import into my profile**.
Back or Escape leaves the preview without importing.

To open a saved file directly, run this inside Moondog:

```text
/import "/path/to/spotify-history.zip"
```

The inspected data is imported into the cumulative private local profile, then the interactive profile opens in the same terminal session.
The receipt shows newly stored and already-present listening records, including reconciled overlaps when applicable.
The receipt and full cumulative report remain in the conversation, even if a later profile refresh needs another try.
Return to `/import` for later files; repeated files do not add duplicate listening events, and existing history and explicit corrections are kept.
Reading, saving, and profile refresh are shown as separate stages; this first version does not interrupt an active read or save step.
Use `/spotify import-history "/path/to/spotify-history.zip"` or `moondog spotify import-history "/path/to/spotify-history.zip"` for the existing direct persistent import without the guided preview.

## Bring independent ListenBrainz history

Moondog can also build the same persistent provider-neutral profile from an official saved ListenBrainz GET-listens response or `single` or `import` submission JSON.
Choose that JSON in `/import` to inspect it, import it, and review the profile without leaving the terminal session.
The direct shell route remains available:

```bash
moondog listenbrainz import-history /path/to/listen-history.json
moondog taste
```

This path is local and offline, needs no ListenBrainz token, leaves the source JSON unchanged, and adds idempotently to the same private local subject as existing Spotify history.
Provider-specific track identities remain separate unless they already share canonical recording identity, so cross-provider distinct-track totals can still include unresolved duplicates.

Moondog keeps the listen timestamp, track labels, optional release, optional played duration, and server-resolved recording identity needed for the profile.
It does not retain the ListenBrainz username, client metadata, tags, source URLs, or raw JSON.

ListenBrainz documents `listened_at` as playback start time and `duration_played` as the optional actual played duration.
Listens without `duration_played` still support play-count and recency evidence but do not add invented minutes to the listening-time total.

Only the read-only `track_metadata.mbid_mapping.recording_mbid` returned by the ListenBrainz server is treated as a resolved MusicBrainz recording.
When a later export resolves the same ListenBrainz recording MSID, Moondog counts matching listens once in either import order.
It matches the exact start time and played duration, keeps repeated listens, and uses the resolved recording for the profile.
Older versions sometimes kept only one ListenBrainz source ID for several listens mapped to the same MusicBrainz recording.
If those imports still count an overlap twice, import the original mapped JSON file again.
Moondog checks its saved fingerprint and uses each source row to identify the matching listen.
The preview shows how many overlapping plays the correction would remove.
Client-submitted MBIDs inside `additional_info` remain unvalidated source context and are not promoted into Moondog's canonical track identity.

The accepted envelope and identity boundary follow ListenBrainz's official [JSON documentation](https://github.com/metabrainz/listenbrainz-server/blob/master/docs/users/json.rst) and [GET-listens API](https://listenbrainz.readthedocs.io/en/latest/users/api/core.html#get-1-user-user-name-listens).

### Apple Music library

Choose `/import > Apple Music > Quick start with library XML`.
In Music on Mac, use **File > Library > Export Library**, save the XML somewhere easy to find, then choose that file in Moondog.
After preview and confirmation, Moondog saves the library snapshot, rebuilds its local profile and opens Profile immediately.
For a library-only import, Taste reports the number of tracks in the collection.
A play count in the XML describes that track's history in Apple Music.
Moondog needs dated listening records to report a listening span.
The direct `/import "/path/to/Library.xml"` shortcut also works.

For older detailed activity, choose **Apple Music > Past listening history guide**.
It opens [Apple Data & Privacy](https://privacy.apple.com/) and explains how to request Apple Media Services information, wait for the ready notification and download the prepared files.
Apple privacy archives cannot be imported by this release; the guide makes this clear and links back to the usable library XML route.

Apple Music Library Import describes what the importer reads and keeps.
Each import rebuilds the disposable local SQLite projection.
The rebuild infers one trusted subject only when all verified local Apple import batches agree.
Spotify-only and ListenBrainz-only users can skip Apple import.
An Apple Music library is a catalog snapshot, not complete listening history.

While the room is open, in the terminal or the desktop app, Moondog also keeps what you play in the Music app on this Mac as dated plays.
A play that reaches 30 seconds, or the song's end, is a play; a shorter one is a skip, and the play time is kept.
Each play is stored when the next song starts or the music stops.
The room reads the Music app every 20 seconds only after you let Moondog see it, or from the start when Apple Music is your chosen service; it never opens Music.
Like Spotify's recent plays, these plays join an existing listening history and never start one.
Plays on other devices, and plays while Moondog is closed, are not seen.

### One-off previews and saved reports

Import one Spotify archive and write a private recap card:

```bash
npm run moondog -- taste \
  --from "/path/to/spotify-history.zip" \
  --save \
  --card
```

The command leaves the source ZIP unchanged, imports the supported music evidence into private local state, and prints the new private recap-card path.

Repeat `--from` once to reconcile standard and Extended Spotify exports in the same command:

```bash
npm run moondog -- taste \
  --from "/path/to/account-data.zip" \
  --from "/path/to/extended-history.zip" \
  --card
```

Without `--save`, the two-archive form exists only in memory and leaves no listening-history database behind.
The two-archive preview intentionally rejects `--save` so an invalid second file cannot leave a surprising partial persistent import.
To keep both archives, run `moondog spotify import-history` once for each ZIP in either order, then create the cumulative artifact with `moondog taste --html` or `--card`.

Moondog creates one stable local music identity, merges repeat imports idempotently, reconciles exact Account Data and Extended History overlaps regardless of import order, and renders the cumulative profile rather than a disposable snapshot.

When an exact overlap uniquely connects a provisional Account Data track to one resolved Extended History track, Moondog also joins any remaining effective plays under that resolved identity for behavioral aggregation.
The original events and TrackRefs remain intact, multi-target cases stay separate, and the CLI and complete Tasteprint report both applied links and ambiguous identities deliberately withheld from linking.

Afterward, `moondog taste`, `/taste`, and the agent's `profile.summary` and `profile.explain` tools work from Spotify evidence even when no Apple library has been configured.

Omit `--save` for a one-off in-memory preview that leaves only the self-contained mode-`0600` recap card.

The card shows up to three top artists overall, two artists from the recent listening window, two repeat tracks, and aggregate coverage.
For an older archive, the recent window ends at the date shown on the card.
It omits direct correction details, search strings, provider prose, evidence identifiers, and source paths, but it still reveals personal listening context and must be reviewed before sharing.

Replace `--card` with `--html` when you want the complete evidence-backed Tasteprint rather than the one-screen recap.

## Read the evidence

The complete Tasteprint now includes **Worth another listen** (*Wish You Were Here* in the report), a ranked set of tracks with meaningful historical attention that have not appeared inside a bounded 90-day quiet window.
The quiet window is measured against the latest retained listening event rather than today's date, so an older export is never presented as current activity.
Active artist or track avoidances are excluded, while play count and listening time remain evidence of attention rather than proof of liking.

The same projection includes **Music that came back** (*Coming Back to Life* in the report), a bounded set of tracks that reappeared after one or more gaps of at least 180 days in retained effective history.
Each candidate requires at least three effective plays, three plays without an explicit skip signal, ten listening minutes, and no active artist or track avoidance.
This is a recurrence pattern in the archive, not proof of liking, nostalgia, intentional absence, or current preference.

With the full local projection ready, the configured agent can turn those tracks directly into a trusted plan without requiring an exact Apple-library match:

```bash
moondog ask "Build a five-track listen-again plan from music I used to play."
```

The `moondog_rediscovery_candidates` tool creates a prompt-local `private_history` candidate set, and `moondog_playlist_plan` validates the selected order without writing to Spotify.
When Extended Streaming History supplied a Spotify Track URI, the host can later resolve that exact recording from its retained provider ID without catalog search, while the raw ID never enters model-visible output.

Long-gap returns have their own trusted Agent path:

```bash
moondog ask "Build a four-track path from music that came back after long gaps."
```

The `moondog_historical_return_candidates` tool returns only bounded recurrence evidence and opaque track references to the model.
The shared planner validates the selected order, while exact provider identity remains inside the host and no provider write occurs.

Spotify Extended Streaming History can also expose tracks that appear in immediate succession:

```bash
moondog ask "Build a short path from tracks I played back to back."
```

The **Played back to back** view (*Echoes* in the report) requires at least two adjacent retained plays of the same exact track, with each play lasting at least 30 seconds, no explicit skip signal, and no gap longer than 30 minutes.
The `moondog_back_to_back_candidates` tool returns only bounded sequence counts and opaque track references to the model, while provider identity stays inside the host.
This is evidence of adjacent retained playback, not proof that repeat mode was active or that the listener intended, liked, or preferred the track.

The complete Tasteprint also includes a **Listening Time Machine** (*Time* in the report) when at least two retained calendar years have enough listening evidence.
It chooses one representative track from evenly spaced years across the available span, keeps the stops chronological, prefers a different artist per year when the evidence permits, and excludes active artist or track avoidances.
Each selected year requires at least two engaged plays and five listening minutes, and the result is explicitly a bounded landmark rather than proof that one track defines that year.
The complete Tasteprint shows represented-year coverage, names retained years without a selected landmark, and explains the strongest-year, active-avoidance, and minimum-attention rules beside the route.

The configured agent can turn those landmarks into a trusted chronological plan:

```bash
moondog ask "Build a six-track Listening Time Machine across my years."
```

This planning path works from a persistent Spotify-only or ListenBrainz-only profile without an Apple Music projection.
The `moondog_time_capsule_candidates` tool exposes only opaque track references and bounded yearly evidence to the model, while exact Spotify identities remain inside the host for later resolution when Extended Streaming History supplied them.
Planning has no external effect, and a connected-service write still requires the normal explicit Spotify action boundary.

## See the pulse between the landmarks

**Listening Pulse** groups eligible effective events into continuous UTC calendar-month cells so a long archive keeps its changing density instead of collapsing into lifetime totals.
Each cell uses listening minutes for a profile-local intensity scale and exposes only aggregate event, minute, and distinct-track counts.
The complete Tasteprint represents up to the latest 240 retained months.
A blank cell means no eligible retained event appears in that UTC month, not proof that no listening occurred, and raw timestamps, event sequences, source paths, evidence identifiers, and provider track identities remain outside the Tasteprint.

## Read the seasons inside the pulse

**Listening Seasons** groups the same eligible effective events into deterministic UTC calendar quarters.
Every represented quarter stays in chronological order, including empty and partially retained windows.
An active quarter reports aggregate listening time, event and track counts, the split between tracks first observed in retained history and tracks seen earlier, one leading artist, and one signature track.
First observed means first appearance in the retained eligible history, not discovery, and an empty quarter is not proof of no listening outside the available archive.
The profile keeps at most the latest 80 quarters, the complete Tasteprint shows the latest 12, the Agent previews the latest six, and every layer reports what its bounded view omits.
Incognito events, raw timestamps, event sequences, source paths, evidence identifiers, TrackRefs, and provider track identities stay outside the public and model-visible projections.

## See what stayed and what changed

The complete Tasteprint adds a temporal layer beside the Listening Time Machine instead of reducing a long archive to lifetime totals.

**Artists across eras** lists artists that appear in at least two retained UTC calendar years and remain present in the latest retained year.
It reports active-year count and the first-to-last retained span, then ranks the result by active years, span, listening time, and plays.

**Year-to-year turnover** compares adjacent retained years using up to the ten artists with the most retained listening time in each year.
It shows how much of the later year's Top 10 carried forward, how many names entered that later set, and a bounded sample of both groups.

These are descriptions of the retained archive, not uninterrupted loyalty, discovery, genre breadth, or identity.
They do not claim permanent taste change, and they remain separate from direct listener corrections.
The source path, evidence identifiers, and provider track identities stay out of the Tasteprint.

## See how listening gathers

Extended Streaming History contains enough sequence and release context to show more than rankings.

**Played back to back** finds adjacent retained plays of the same resolved Spotify track when each play lasted at least 30 seconds, no explicit skip was recorded, and no gap exceeded 30 minutes.
It reports bounded burst counts, the longest adjacent sequence, plays and listening time inside those sequences, and the latest observed date.
It does not claim repeat mode, intention, liking, or preference, and lower-resolution Account Data is not promoted into this view.

**Approximate sessions** group eligible Spotify Extended History track-stop timestamps until a gap longer than 30 minutes begins a new listening stretch.
The summary reports the number of stretches, median plays and listening minutes, and the share containing at least five plays.
It is explicitly an approximation, not a provider session log or a claim about activity, attention, mood, location, or intent.

**Records explored in depth** pair normalized artist and release metadata, require at least three distinct retained track identities, and rank the resulting multi-track releases by listening time.
The view reports track breadth, effective plays, listening time, and active retained years without claiming full-album playback, track order, completion, ownership, or preference.

Both views exclude incognito events and expose only bounded aggregates and music labels.
Raw timestamps, source paths, evidence identifiers, Spotify track identities, account fields, IP addresses, device fingerprints, and location fields remain outside the rendered Tasteprint.

## Correct what Moondog gets wrong

Listening time proves familiarity, not preference.
When the projection gets that distinction wrong, record a direct listener assertion instead of editing or deleting history:

Inside the TUI, open `/taste` and press Enter on a track or artist to see **Why it's here**, or choose **I like this**, **Keep it out**, or **Undo my choice**.
Explicit `/profile correct` and `/profile retract` commands also return to the refreshed profile.
Use `/profile help` for options and quote names that contain spaces.

You can also tell the agent a choice in your own words, for example “never play this again”, “I love Nick Drake”, or “Drake is fine again”.
The host saves it only when the agent quotes your words from the current message, and the quote names the artist or the song or points to what is playing or was just named, such as “this one”, “that”, “him”, “这首”, “那首” or “あの曲”.
A name written straight into Chinese, Japanese or Korean text counts, as in “我不想再听Coldplay了”, and a band can be named without its article, as in “no more Beatles”.
“This”, “this one” and “this song” mean the song; the artist is saved only when you name or mean the artist.
One message saves at most three choices.
A remark about one moment, such as “skip this” or “not tonight”, saves nothing, and a skip or a replay is never read as a choice.
The reply ends with one line from Moondog that says what was saved, for example “Saved: I'll keep Drake out of what I play and suggest.”
A choice from chat applies when the agent saves it, not when the turn ends: it stays in force if you cancel the turn, and a cancelled or interrupted turn still shows that line.
Open `/taste` or run `moondog profile corrections` to see it, and undo it there or in chat.

For terminal automation, use:

```bash
moondog profile correct --artist "Pink Floyd" --avoid \
  --note "This listening was contextual."

moondog profile correct --track "Echoes" --by "Pink Floyd" --like
```

The next `moondog taste`, HTML Tasteprint, and agent profile projection apply the correction immediately.
An Avoid applies to every song Moondog sends: Spotify songs, queues, plans and playlist writes, Apple Music, and NetEase, and it matches every credited artist, including “A feat. B”.
On Spotify, an album or a playlist, and a single song that Moondog starts inside its album, go on to play songs that Moondog never sends one by one, so the Avoid does not see them.
When it blocks a song you asked for, the agent says that you asked to keep it out and offers to lift the Avoid.
When a saved plan plays, queues or is saved after you avoided one of its songs, that song is left out and named under the reply, and the rest goes through.
A song in a plan built from your history is checked again against its first credited artist only, so an Avoid on a featured artist made after the plan can miss it.
The correction is a typed, provenance-backed local `TasteEvent`, while the original play records and familiarity evidence remain unchanged.

Inspect or retract it with:

```bash
moondog profile corrections --all
moondog profile retract <correction-id>
```

A newer stance for the same target supersedes the older stance.
Retracting the newer stance does not silently reactivate the superseded one.

## Private Tasteprint reports

`moondog taste` turns the bounded ProfileProjection into a readable first product surface.

It shows long-running artist patterns, recent movement, a year-by-year listening arc, cross-year continuity, approximate session shape, multi-track release depth, repeat tracks, bounded listen-again candidates, direct listener corrections, deliberate library choices, coverage, excluded incognito events, and interpretation boundaries.

The normal view stays compact and does not print verified search strings or provider-written narratives.

A script-free section navigator links only to panels present in that artifact, including direct listener corrections when they exist.

Use `moondog taste --json` when a complete bounded local projection is needed for inspection or debugging.

Use `moondog taste --html --output /private/path/tasteprint.html` to choose an explicit destination.

Use `moondog taste --card --output /private/path/tasteprint-card.html` for the bounded one-screen recap.

Without `--output`, Moondog creates a new mode-`0600` file under the private local state directory and never silently overwrites an existing Tasteprint or card.

Tasteprint works without a model, Spotify connection, or external request after the local profile projection exists.

Use `/taste report` for the full report in the TUI, or `/taste` for the interactive listening profile.

Read the [Private Tasteprint](PRIVATE_TASTEPRINT.md) contract before sharing an artifact or screenshot.

## Saved listener profiles

`/taste` still opens immediately after an import and works without a model.
For a durable model reading of everything you imported, connect a model with `/model` and run `/profile build`.
This sends a compact summary of your music evidence to that configured model; it does not upload the original archive or enable playback or account tools.
Moondog later refreshes a reading you already have in the same way, without being asked.

```text
/profile build
/profile saved
/profile explain 1
```

Moondog first computes a dossier locally from every supported record.
It lists the leading artists, tracks and albums across your history, recent movement against lifetime rank, yearly coverage, your curation and library, distinctive provider signals, and every explicit choice, each row with a reference.
It also has a movement section: for each leading artist, a yearly series of plays and a label such as rising, steady, fading, returning or burst, measured as of your latest stored play.
Plays that Moondog started are listed in their own section, apart from your own listening.
The profile summary the agent reads carries the same movement note with its reference date.
One model session writes the reading from that dossier and can search the complete evidence catalog for anything it leaves out.
The reading names the musical threads in your listening, such as scenes, lineages and eras.
It keeps enduring listening, recent attention, curation and explicit choices apart.
Interpretations are marked as interpretations, and each finding cites a few rows of evidence.

A second, fresh session checks the whole draft.
It looks only for material problems: contradictions, wrong headline facts, invented preferences or personal context, recent attention presented as a change of enduring taste, or a major thread left out.
Citation completeness and phrasing are not grounds for a revision.
When the check finds a problem, the build revises the draft once and checks it again, then saves it.
A concern that the final check still raises is saved with the reading and shown under it, rather than blocking the profile.
These are model judgments, not a guarantee that every interpretation is correct.

A finding is a measured observation, an interpretation, or one of your own choices.
`/profile saved` shows the summary, the findings and your explicit choices; `/profile saved 0` lists every saved finding.
`/profile explain <number>` opens the frozen supporting and conflicting evidence for that finding.
The normal listening agent receives the compact current reading in a fresh conversation and can retrieve further saved evidence.

A new import, correction, or synthesis version can mark the saved reading as needing an update.
Run `/profile build` again to update it.
When the evidence is the same, Moondog reuses the current reading or continues an interrupted rebuild.
Use `/profile build --force` to start a fresh interpretation with the current model.

Ctrl+C stops the build and keeps the saved draft and the previous version.
The terminal shows whether the build is writing, checking or revising the profile.
One `/profile build` continues across model sessions as needed, up to eight per build.
If you cancel, a model request fails, or the model stops making progress, the previous profile stays available and the unfinished build keeps its draft.
Run `/profile build` again with the same model to continue from that draft.
If you stop before the build starts, press Up and Enter to retry the original command.
For DeepSeek, transient connection failures before a response starts receive up to two short retries of the same model request, with progress shown in the terminal.
Saved draft and check tools are not replayed by these retries.
Authentication, quota, HTTP errors, and broken response streams stop with a diagnostic.
Credential-bearing authentication details are redacted.
If evidence changes during the build, the new version is rejected and the previous version stays available.
Saved profiles and evidence snapshots live in the private listening database and are included in `data export --scope listening` or `--scope profile`.
Resetting the corresponding scope archives that database, including its saved readings.
An Apple-only reset removes the Apple projection; combined readings remain in the listening scope as historical snapshots until that scope is reset too.

The same commands work outside the TUI as `moondog profile build`, `moondog profile saved`, and `moondog profile explain 1`, with optional `--json` output.
Synthetic tests verify the build, correction, interruption, and recovery behavior.
They do not establish the taste quality of a particular model; recognizable interests and useful recommendations still need listener evaluation.

## Public web research in the TUI

Moondog can search reviews, music news, interviews and concert information, and read public pages.
Pi remains the main agent and TUI.
Three services can do the lookups:

| Service | Search | Page reading | Set up with | Cost |
| --- | --- | --- | --- | --- |
| DeepSeek Search and Fetch | yes | yes | `/auth deepseek`, or `DEEPSEEK_API_KEY` | $0.75 per 1,000 successful requests, for each tool |
| Brave Search | yes | no | `/auth brave`, or `BRAVE_SEARCH_API_KEY` | $5 per 1,000 requests, with a free monthly credit |
| Codex CLI | yes | yes | Install it and run `codex login` | Your ChatGPT plan's Codex allowance |

Search uses DeepSeek when a DeepSeek key is set, then Brave Search, then the Codex CLI.
Page reading uses DeepSeek, then the Codex CLI.
The DeepSeek key is the same one `/auth deepseek` saves for DeepSeek models.
A key saved with `/auth` comes before the environment variable, as for model keys.
`/model web deepseek`, `brave` or `codex` chooses a service, as does Settings › Model › Auxiliary models in the desktop app, and `/model web auto` takes the first one set up.
`MOONDOG_WEB_SEARCH_PROVIDER` (`deepseek`, `brave` or `codex`) and `MOONDOG_WEB_READ_PROVIDER` (`deepseek` or `codex`) choose over that.
With Brave chosen, a page still goes to the first service that can read it.
A call that fails on the chosen service, or a page it can't open, goes once to each other service that is set up, and the heading over the links names the service that answered.

```text
/web status
/web search Moondog musician interview
/web read https://encyclopediaofarkansas.net/entries/moondog-2774/
```

`/web status` shows which service does each lookup, and what to set up when none is ready.
It does not make a request.
These commands work without a listening import or a configured Pi conversation model.
After selecting a Pi model, ordinary conversation can also call `moondog_web_search` and `moondog_web_read`, with source links retained in the final response.
The heading over those links names the service that found them.
From the shell, use `npm run moondog -- web search "artist interview" --json` or the corresponding `status` and `read` commands.
A key saved with `/auth` during a session takes effect at once; `/reload` checks a new Codex sign-in.

Each request has a timeout, returns five sources unless the agent asks for up to ten, and caches successful results for five minutes within the running process.
Ctrl+C cancels the active request.
Only the supplied public query or URL leaves the machine, with no automatic profile, history, conversation or local-file attachment.
Moondog checks that a URL is a public `http` or `https` address before it asks a service to read it.

What each service returns:

- DeepSeek and Brave return search-engine results: titles, URLs, snippets and publication dates as the engine gives them.
  Moondog removes duplicate pages and keeps up to ten.
  DeepSeek queries can be up to 128 characters and support `site:`, `-site:`, quoted phrases, `lang:` and `after:`.
- DeepSeek Fetch returns the page's own text, up to 200,000 characters, and the agent reads it 15,000 characters at a time, asking for the next part when it needs more.
  A page that DeepSeek cannot or may not fetch is reported as unavailable.
- The Codex CLI returns a generated summary with source links.
  Moondog requires evidence that Codex ran a native web search or opened the requested URL.
  Its source URLs come from Codex's structured answer, because CLI events do not expose the underlying web results.
  The subprocess starts in a temporary empty directory, disables local shell, app and plugin tools, and allows up to six web operations in two minutes.
  An absolute `MOONDOG_CODEX_BIN` can select another executable; `MOONDOG_CODEX_MODEL` can select the search model.
  The adapter was exercised with Codex CLI 0.160.0.

No service can log in, bypass paywalls or operate an interactive website.
Results are not independent verification of every statement.
Web evidence does not become personal listening evidence or a trusted playlist candidate.
Brave's terms allow only transient storage of its results.
The five-minute in-memory cache is transient.
The local tool trace records only which service answered, the status and the number of sources, not the result text.
A reply keeps the titles and links of the sources it cites.

## Enable agent conversation

Start Moondog, connect a provider, and choose a model in the same terminal session:

```bash
moondog
# /auth opens the provider picker and a hidden API key prompt.
# /model opens the provider and model picker.
```

When a model is already selected, `/auth` connects that provider.
You can also name the provider directly, for example `/auth deepseek` followed by `/model deepseek`.
Switch providers at any time with `/model`; your conversation and listening profile remain available.
Selections are saved for the next launch.
A model chosen or a sign-in made in the desktop app reaches an open terminal within a few seconds, without `/reload`, and the other way round.
A reply that is running keeps its model until it ends.
A model without credentials stays offline and shows the matching authentication command.

`/effort` chooses how hard the model thinks, for example `/effort high`.
Every model that thinks is offered the same levels: `off`, `low`, `medium`, `high`, `xhigh` and `max`.
A level the model lacks reaches it as the nearest lighter level it has, never a heavier one and never no thinking; with nothing lighter, Moondog uses the lightest level it has.
`/effort default` removes the setting.
The built-in Moondog model defaults to `low` and also supports `high` and `max`.
Up next and short names always use its lightest setting.
Claude 5.5 models use `high` by default.
Thinking is off by default where the model allows it.
The effort applies to conversation and profile builds, is saved with the model, and carries over when you switch models with `/model`.
`MOONDOG_EFFORT` sets it together with `MOONDOG_PROVIDER` and `MOONDOG_MODEL`.

For the built-in model, the local daily trace under `traces/` in the state directory includes usage events for chat and Up next.
Filter the JSON lines for `source` equal to `moondog` and group by `task` (`chat` or `up_next`).
These rows contain timing and token counts.
Other rows can contain private tool calls, so keep the file local.
Set `MOONDOG_TRACE=off` to disable the trace.

- `cachedTokens` counts reused input within `promptTokens`.
  Divide their sums over rows reporting both to measure the share of input tokens served from cache.
  Zero means a reported miss and `null` means the count was unavailable.
  Requests without a usage event do not contribute a row.
- `reasoningTokens` is part of `completionTokens`.
  The invite allowance still counts the full input and output.
  Neither count gives the provider bill.
- `firstTextMs`, `firstToolMs` and `elapsedMs` measure time from one model request to its first text, first tool call and usage event.
  For a whole reply, these events can arrive together.
  A listener request can involve several model calls and additional time for catalog searches.

| Model family | Provider ID | Environment variable instead of a saved API key |
| --- | --- | --- |
| GLM | `zai` | `ZAI_API_KEY` |
| Kimi, global API | `moonshotai` | `MOONSHOT_API_KEY` |
| Kimi, China API | `moonshotai-cn` | `MOONSHOT_API_KEY` |
| DeepSeek | `deepseek` | `DEEPSEEK_API_KEY` |
| Grok | `xai` | `XAI_API_KEY` |
| GPT, OpenAI API | `openai` | `OPENAI_API_KEY` |
| Claude | `anthropic` | `ANTHROPIC_API_KEY` |
| Gemini | `google` | `GEMINI_API_KEY` |
| OpenRouter | `openrouter` | `OPENROUTER_API_KEY` |

The model picker starts with Pi's bundled catalog and a validated local cache. Opening a supported provider checks Pi's public catalog when the cache is more than four hours old. This updates compatible model choices without upgrading Pi or changing your selected model. A failed check keeps the last usable cache and bundled choices.

Use `/model refresh` to refresh all nine sign-in-supported providers, or `/model refresh deepseek` for one. Ctrl+C cancels the check. Refresh sends only the provider ID, Pi compatibility version and optional public catalog ETag to `pi.dev`; it sends no credentials, prompts or custom provider configuration and makes no model or OAuth request. It does not restart the current conversation. Other bundled Pi providers retain their installed catalogs.

Moondog accepts only metadata compatible with the installed provider's transport, keeps its API endpoint and preserves previously known model IDs. Incompatible entries are skipped; retained IDs absent from the current catalog are marked in the picker. The public cache lives in `model-catalog/` beside Moondog's settings, separate from credentials. Existing custom runtime factories remain authoritative; Moondog does not import another application's `models.json`.

As of October 1, 2026, DeepSeek's [official model table](https://api-docs.deepseek.com/quick_start/pricing/) identifies `deepseek-flash` as **DeepSeek V4.1 Flash** and `deepseek-v4-pro` as the distinct **V4 Pro (0813)**. The legacy IDs `deepseek-v4-flash` and `deepseek-v4-flash-vision-exp` still route to V4.1 Flash at DeepSeek. They remain selectable and are labeled as aliases. A saved alias stays unchanged. To deliberately select the canonical Flash ID, run `/model deepseek deepseek-flash`. Catalog costs are estimates; provider pricing and account access govern actual requests.

Models still depend on provider availability and your account's access. Catalog refresh does not verify entitlement or make a paid test request.
Moondog's `zai` provider uses the [standard Z.AI API endpoint](https://docs.z.ai/guides/develop/http/introduction), `https://api.z.ai/api/paas/v4`, for music conversation.
This differs from Pi's coding-plan default; use a standard API account and key for this entry.
Other Pi providers remain in the model picker and use their native environment-based authentication where available.

The same credential commands work outside the TUI:

```bash
moondog auth login deepseek
moondog auth status deepseek
moondog auth logout deepseek
```

API key login requires an interactive terminal and hides the pasted key.
Enter only the provider ID in commands; paste the key at the separate prompt.
Saving a key and checking its status make no model request; the provider validates it on your first conversation request.
Status distinguishes saved credentials from environment credentials, and never prints keys.
A saved key takes precedence over the corresponding environment variable.
Logout removes only that provider's saved credential; an environment key remains active until you unset it.

For scripts, set the provider's API key variable together with `MOONDOG_PROVIDER` and `MOONDOG_MODEL`.
Those two model variables override the saved selection at launch and on `/reload`.
An explicit `/model` selection takes effect immediately in the current session, including after authentication.

OpenAI takes a ChatGPT subscription as well as an API key:

```bash
moondog auth login openai --chatgpt
```

Inside the TUI, `/auth openai` asks which one, and `/model openai` picks the model.
The browser sign-in comes back to this Mac by itself; if it can't, paste the final address from the browser.
OpenAI keeps one of the two at a time, so a new sign-in replaces the key and a new key replaces the sign-in.
Moondog's earlier ChatGPT route, the `openai-codex` provider, is gone; sign in again with `openai`.
This is a separate Moondog OAuth authorization.
It does not read, copy, modify, or log out the Codex CLI or ChatGPT desktop credential cache.

Moondog stores its API keys and OAuth credentials in `auth.json` under `MOONDOG_CONFIG_HOME`, `$XDG_CONFIG_HOME/moondog`, or the default `~/.config/moondog` directory, in that order.
On POSIX systems, Moondog creates or requires mode `0700` on the directory and `0600` on the credential file.
The file contains credentials and must be protected like a password.
Do not put credentials in this repository.

### Endpoints

`/endpoint add` adds any service that speaks OpenAI's Chat Completions or Anthropic's Messages, by its address, an optional key and its model IDs.
When no default model is saved yet, the first model ID you type becomes it, or the endpoint's only model when it lists just one.
A default you already have is never replaced.
`/endpoint remove <id>` removes it and its key.

### Auxiliary models and images

`/model roles` lists the chat model and what side tasks use.
`/model vision <provider> <model>` gives images a model of its own, and `/model vision auto` gives them back to the chat model when it can see.
`/model web deepseek|brave|codex` picks the web search service, and `/model web auto` takes the first one set up.
Audio holds its place for a later Moondog.
The choices are kept in `model-roles.json` beside `settings.json`.

An absolute or `~/` path to a PNG, JPEG, WebP or GIF in your message goes with it, up to four images.
A chosen vision model describes each image for the chat model; otherwise a chat model that can see gets it as it is; otherwise the message is refused with what to change.
The conversation keeps only text: the description, or a short stand-in.

### Settings in your own words

You can ask the agent which model answers, which service plays, or which language it replies in, and ask it to change them.
A model switch applies when the reply ends.

### Recover from a model connection failure

For providers other than Gemini and Google Vertex, temporary connection failures before a model HTTP response arrives are retried up to twice, with progress shown in the TUI footer.
Press Ctrl+C to cancel the retry.
This recovery retries the model request without repeating completed tool calls or restarting the conversation turn.
Service rejections and interruptions after a response begins are reported without automatic replay.
Gemini and Google Vertex use Pi's native connection handling and do not display Moondog's two-attempt retry indicator.

If the connection still fails, Moondog names the selected provider and shows a connection code when one is available.
Press ↑ to recall your message and Enter to try again.
Up and Down stay inside the conversation you are in.
If a capability already ran during the failed turn, check its result before repeating an action, especially playback or playlist changes.
Your earlier completed conversation remains available.

## Local music data control

Inspect exactly what Moondog manages before exporting or resetting it:

```bash
moondog data inspect --scope profile
```

The command is read-only, does not initialize an empty state directory, reports every selected component and excluded category, and prints a reset token bound to the current paths and file state.
Issuing the token reads the selected managed files and binds their relative paths, private modes, sizes, and SHA-256 content fingerprints without printing those fingerprints or copying the files.

Choose one explicit scope:

- `listening` covers listening history, the Spotify resolution cache, and saved Tasteprints.
- `apple` covers canonical Apple import batches and the disposable Apple projection.
- `profile` combines both scopes.

Create a private snapshot in a new directory whose parent already exists:

```bash
moondog data export \
  --scope profile \
  --output "/private/path/moondog-profile-export"
```

The export uses consistent SQLite snapshots, private permissions, per-file SHA-256 digests, and a manifest that records its subject and exclusions.

It leaves the source unchanged and fails without publishing a partial result if the selected state changes during export.

Reset requires the exact token from a current inspection:

```bash
moondog data reset \
  --scope profile \
  --confirm reset-profile-0123456789abcdef
```

Close other Moondog windows and processes before reset.

Reset rechecks the token, refuses busy databases, moves each selected path to a timestamped sibling archive, and writes a private recovery manifest.

It performs no deletion and attempts to roll back completed moves if a later move fails.

The library and its playlists, the index and covers of your own music files, the tracks Moondog made, lyrics, conversation memory, model settings, OAuth credentials, Spotify client configuration, and original provider ZIPs are excluded from every scope.

If Apple and listening sources resolve to different subjects, export and reset fail closed until the conflict is reviewed.

Add `--json` to any inspect, export, or reset command for machine-readable output.

## Grounded catalog discovery

Moondog uses a bounded read-only integration with the official [Apple iTunes Search API](https://developer.apple.com/library/archive/documentation/AudioVideo/Conceptual/iTuneSearchAPI/index.html) for current artist releases and prompt-scoped external track candidates.

Reproduce the original latest-single question directly from a source checkout:

```bash
npm run moondog -- catalog latest-single \
  --artist "刘森" \
  --known-release "华北浪革"
```

The no-hint path can also resolve a public artist alias automatically:

```bash
npm run moondog -- catalog latest-single --artist "Hikki"
```

Moondog tries this path only after Apple's exact-name search remains ambiguous or finds no match.
It accepts only an exact Wikidata label or alias whose matching items collapse to one [MusicBrainz artist ID (P434)](https://www.wikidata.org/wiki/Property:P434) and one [Apple Music artist ID (P2850)](https://www.wikidata.org/wiki/Property:P2850), then uses Apple's documented [ID-based lookup](https://developer.apple.com/library/archive/documentation/AudioVideo/Conceptual/iTuneSearchAPI/LookupExamples.html) instead of guessing from another name search.
The bounded result records the canonical name, MusicBrainz identity, Wikidata item, Apple identity, properties, license, and selection basis under `cross_catalog_identity`.
The same shared recovery runs behind `moondog_music_artist_releases`, so current-release questions asked through the Agent receive the same deterministic identity and fail-closed behavior as the direct CLI.
Missing or multiple MusicBrainz or Apple identities leave the original ambiguity intact.
An unavailable Wikidata service or an Apple ID that is absent from the selected storefront also leaves the original Apple result intact, so the optional recovery path cannot erase usable candidates.
Only the requested public artist name goes to Wikidata; private archive values, release hints, profile data, and credentials do not.

If the automatic public identity path cannot resolve the artist, copy one displayed Apple Music artist page directly into the recovery command:

```bash
npm run moondog -- catalog latest-single \
  --artist "刘森" \
  --artist-page "https://music.apple.com/us/artist/liu-sen/1502984832"
```

Moondog extracts only the public numeric catalog identity, looks it up directly, and requires the returned artist name to match the requested name before reading releases.
The full input URL is not copied into the bounded result, a mismatched page fails closed, and the lookup response shares the existing ten-minute in-memory cache with the release read.

If the artist already appears in an Account Data or Extended Streaming History ZIP, let that archive provide the identity evidence instead:

```bash
npm run moondog -- catalog latest-single \
  --artist "刘森" \
  --from "/path/to/spotify-history.zip"
```

From a linked source checkout, begin the same command with `moondog` instead of `npm run moondog --`.

Add `--json` for the same bounded result as machine-readable output.

This path makes a live read-only request to the Apple Music US storefront, does not configure or call a model, does not read or send the personal profile, and makes no provider write.

The optional known release stays inside the Moondog host, is used only to compare the public candidate releases returned by Apple, is omitted from the direct CLI result, and is never interpreted as a preference claim.

The `--from` path reads the explicitly supplied ZIP only in memory, derives at most three exact-artist release hints, and persists neither the archive nor a profile.

It sends neither its content nor derived release titles to Apple or a model, and private release titles, listening counts, and source path stay out of the result.

The public source format and the number of hints considered remain visible so the privacy boundary is auditable without revealing the underlying music history.

Use only one identity hint: `--artist-page`, `--known-release`, or `--from`.

Without one exact and unique cross-catalog identity or a sufficient explicit hint, exact-name ambiguity fails closed and shows up to four validated public artist pages instead of guessing.

The catalog computes an explicit `latest_released_single` across the complete bounded lookup result before the bounded general-release list is truncated, so a newer album or EP cannot hide the actual latest single.

For prompts such as `刘森最新的单曲是哪首？`, the host uses one exact-artist release from the private library when needed to distinguish same-name artists, then reads dated releases from the Apple Music US storefront.

Released and upcoming titles are separated before the result reaches the model.

The runtime appends a host-generated link to the validated Apple Music catalog page, together with the retrieval date and storefront boundary, so the answer never presents one catalog as proof of an all-platform latest release.

The structured result exposes these links only as `music_world_citations` with `evidence_scope: public_music_world`.

They remain separate from profile evidence, listening history, and the known private-library release used only for artist disambiguation.

Only HTTPS pages on `music.apple.com` or `itunes.apple.com` can enter this citation path, and an invalid catalog URL produces no citation.

The external requests send the bounded artist query and public catalog IDs needed for candidate lookup, but they do not send the release-name hint, the user's profile, listening history, or raw private library records to Apple.

Search and lookup responses are cached in memory for ten minutes to keep repeated local queries within the API's documented approximate rate limit.

For an explicit request to look outside the imported library, the Agent first reads the bounded Tasteprint and then sends at most three short keyword queries to the Apple Music US storefront.

Raw listening events, full profile records, private library rows, and provider credentials are never sent with those requests.

Catalog tracks receive opaque provider-neutral TrackRefs before they reach the model.

The host removes exact title-and-artist matches found in the imported library and registers the remainder in a prompt-local candidate set that expires when the turn ends.

This exact check does not prove that a track is absent from complete listening history or that the user has never heard it.

The local planner validates external and mixed plans with the same identity, candidate-set, count, and ordering checks used for library plans.

Selected Apple catalog tracks retain a bounded public catalog reference through planning and later draft reordering, and the CLI/TUI renders those references in a separate public-source appendix.

Private-library tracks never receive a public catalog citation merely because personal listening evidence helped select them.

Open-ended discovery plans select at most one track per release and two per artist unless the user's intent explicitly names that release or artist.

Apple search is lexical catalog retrieval, not semantic similarity or audio analysis.

External recommendation bases show the returned artist connection or catalog search terms, release, and catalog genre when available.
Search terms remain labeled as search terms and are not treated as sonic properties.
Those bases are retained when you reorder the draft, and unsupported model descriptions of tempo, instrumentation, or sound are omitted from the recommendation explanation.

For requests framed as similar to, adjacent to, or branching from a known track, Moondog can start from one trusted prompt-local library TrackRef and use a second read-only path:

1. Resolve the trusted artist credit through an exact [Wikidata](https://www.wikidata.org/wiki/Wikidata:Data_access) label or alias carrying a MusicBrainz artist ID.
2. Fetch listening-derived artist adjacency and bounded recording candidates from the [ListenBrainz artist-radio API](https://listenbrainz.readthedocs.io/en/latest/users/api/core.html).
3. Fetch only basic artist, recording, and release metadata, without requesting MusicBrainz tags or search indexes.
4. Exclude the seed artist, prefer lower-risk standard recordings within each adjacent artist, and register opaque provider-neutral TrackRefs in the same prompt-local planner.

[Wikidata structured identity data](https://www.wikidata.org/wiki/Wikidata:Licensing), [ListenBrainz public listen-derived data](https://listenbrainz.org/data/), and [MusicBrainz core artist, recording, and release metadata](https://musicbrainz.org/doc/MusicBrainz_Database) are CC0.

The default path deliberately avoids MusicBrainz tags, genre associations, and search indexes because those supplementary datasets use a non-commercial license.

The open similarity source is collaborative listening evidence, not audio similarity, a similarity score, proof of personal fit, or proof that a track is unheard.

If Wikidata cannot resolve exactly one artist identity, Moondog does not guess and can fall back to bounded Apple keyword retrieval.

ListenBrainz rate-limit headers and HTTP 429 responses are respected, and repeated identity, radio, and metadata reads use bounded in-memory caches.

Every resolved external discovery result remains an intermediate candidate set.

The agent must call the local planner before returning a track list, and the runtime fails closed if a model tries to render unplanned external candidates.

## Song previews without Spotify

When Spotify is not connected, the agent plays 30-second Apple Music previews instead.
Ask Moondog to play a song, an album, or a few recommendations.
The terminal uses an installed `ffplay` or `mpv` to confirm when audio starts.
On a Mac with only `afplay`, a preview counts as started once `afplay` has run for a moment without stopping.
Each set of previews appears in the conversation, with every song next to a link to the full song on Apple Music.
The line above your draft names the song that is playing now.
A failed preview is marked beside its song, and playback continues with the next available recording.
`/skip` moves to the next preview and `/stop` ends them, even while Moondog is still answering.
If Moondog is still looking up an Apple Music song or album for the current reply, `/stop` cancels that playback request too.
You can ask for music again in your next message.
Choosing another music service also cancels pending Apple Music playback requests.
Moondog downloads each preview from Apple's audio host to a temporary file and removes the file after it plays.
Leaving the room stops the sound and removes the rest.
Without one of those players, the agent says that it cannot play music here.
With Spotify connected, the agent plays the full songs on Spotify instead.

## NetEase Music

NetEase Music (网易云音乐) plays whole songs through NetEase's own command line tool, for listeners in mainland China.
Install it with `npm install -g @music163/ncm-cli` and `brew install mpv`, and sign in with `ncm-cli login`; then `/service netease` uses it.
When its player has just come up and will not last, or quits within 15 seconds of a song's start, Moondog starts the song again, so its first seconds can play twice.
If the song still can't be kept playing, Moondog says so and goes on with the next one.
Moondog never reads its key or sign-in.
Songs NetEase marks as not playable are not sent, and Moondog says so.
Each search sends NetEase a short summary of the request.
During a NetEase set that Moondog queued in this terminal, `/skip` starts the next queued song and `/stop` clears the queue.
You can also stop a paused queue.
Music started by a different NetEase player stays under that player's control.

## Spotify connected actions

Moondog can authorize a Spotify account, control an existing Spotify Connect player, resolve imported library tracks against the Spotify catalog, save tracks, create playlists, and edit eligible existing private playlists through the official Web API.
Moondog asks Spotify to keep a playlist it creates off your profile, but the Web API cannot make a playlist private, so Spotify can still show it as public.
When Spotify is the selected service and a device is playing, `/skip` advances that device and `/stop` pauses it.
Both commands work during a reply.
A preview, Apple Music queue or On Air stream playing in Moondog takes priority over the selected service.

Create an app in the [Spotify Developer Dashboard](https://developer.spotify.com/dashboard), then register this exact redirect URI:

```text
http://127.0.0.1:43821/callback
```

Configure the public client ID and complete browser OAuth:

```bash
moondog spotify configure <client-id>
moondog spotify login
moondog spotify status --json
```

If Spotify was authorized before A4 S4, run `moondog spotify login` again to grant the private-playlist read scope in addition to the playlist, library, playback, and recent-listening scopes.

`moondog spotify status` reports whether the current authorization has the complete connected-action scope set.
Spotify refresh transactions explains how Moondog refreshes Spotify sign-ins.

Inspect the current player and available devices:

```bash
moondog spotify account
moondog spotify now
moondog spotify devices
moondog spotify queue
moondog spotify recent --limit 20
```

Control playback with `play`, `pause`, `next`, `previous`, `volume`, `seek`, `shuffle`, and `repeat`.

Use `moondog spotify transfer <device-id> --play` to move playback to a selected Connect device.

In the listening room, ask to switch playback to a device by its ordinary name, such as iPhone.
Moondog matches that name against the devices Spotify can see at that moment.

Use `moondog spotify queue-add <spotify-uri>` to append a track or episode URI.

Inspect deterministic catalog matching from the shell with:

```bash
moondog spotify resolve \
  --title "Midnight Lines" \
  --artist "Mara Vale" \
  --release "Night Transit" \
  --duration-ms 278000
```

The same commands are available inside the TUI under `/spotify`.

Existing-playlist editing is available through the agent conversation rather than a direct shell mutation command.
Moondog lists only playlists owned by the connected account that are private, non-collaborative, and contain at most 100 tracks.
It rejects local, unavailable, episode, and other unsupported items instead of silently dropping them.

The first turn lists and inspects the live playlist, then renders the complete proposed order and a change summary without writing to Spotify.
Spotify playlist IDs, track URIs, and snapshot IDs remain host-owned and never enter model-visible tool output.
A later explicit confirmation such as `可以，就按刚才预览的精确版本改` applies only that retained draft.

Immediately before the single replacement request, Moondog re-reads the playlist metadata and rejects the write if the Spotify snapshot changed.
It does not automatically retry a playlist edit.
This preflight closes ordinary stale-preview failures, but the Web API does not document an atomic compare-and-swap guarantee for full item replacement, so a narrow race can still exist between the final snapshot read and the write.

This slice follows Spotify's current [private playlist read scope](https://developer.spotify.com/documentation/web-api/concepts/scopes), [playlist item read endpoint](https://developer.spotify.com/documentation/web-api/reference/get-playlists-items), and [replace playlist items endpoint](https://developer.spotify.com/documentation/web-api/reference/reorder-or-replace-playlists-items).

Ingest at most 50 recent Spotify plays into Moondog's private local listening-history store with:

```bash
moondog spotify sync-recent
```

The first run reads Spotify's bounded recent window.

Later runs send the stored millisecond `after` cursor and insert only newly observed plays.

The sync converts Spotify payloads into provider-neutral `TrackRef v1` and `ListeningEvent v1` records before persistence.

Repeated events are deduplicated by a stable event fingerprint.

The listening room and the desktop app run this same sync when they open and every 30 minutes while they run.
They do so only when the listener already has imported history and a Spotify sign-in that allows recent plays; it never starts a history by itself.
Spotify keeps only the last 50 plays, so a sync that finds that window full records the span before its oldest play as a possible gap.
A history file imported later fills the part of a gap that it covers.
The agent sees which span each source covers, the gaps, and when recent plays were last read, so it treats plays in a gap as unknown rather than absent.

The same half-hourly upkeep reads Spotify's top artists for about the last four weeks, when the sign-in allows it.
Beside the saved reading, the agent sees stored plays from the last four weeks by artist.
Spotify's ranking covers about four weeks across devices ending on the day Moondog read it.
If the read is 28 days old, the agent uses the stored plays until Spotify supplies a new ranking.
When the host sees a Spotify ranking, its full reply stays in the conversation, while memory keeps your words and a short receipt.
The stored plays leave out songs Moondog chose and started for you, and show their count apart; a song you named yourself still counts as yours.
A song counts as named when one of your last three messages names its title together with one of its artists, as in “play Pink Moon by Nick Drake” or “放周杰伦的晴天”, or puts the title in quotes, as in ‘play "Pink Moon"’ or “放《晴天》”.
If you say “play that song again”, Moondog counts it as your choice when it can match the recording playing now to the one it restarts.
A title alone, as in “play Pink Moon”, does not count, because an open request shares words with titles, such as “a rainy day”; such a song counts as Moondog's pick.
Spotify's ranking cannot leave them out, so it also counts the songs Moondog played or queued.
Moondog uses the saved reading for enduring taste and dated evidence for recent listening.

The upkeep also rebuilds a saved reading that newer evidence has overtaken, with the configured model and without being asked.
New plays alone make a rebuild due after a week or 300 plays; a changed Like, Avoid or analysis version makes it due at once.
Any build attempt holds off the next background one for 12 hours, and it never writes a listener's first reading.
When every added play comes after the saved listening period and its evidence still matches, the agent can use the reading through that date.
An import that changes the earlier history or the collection makes the saved reading historical.
The saved reading also shows which Likes or Avoids the listener changed and which choices apply now.
Plays synced during a build no longer stop it; a changed Like or Avoid still does.

Read your Spotify library into the same store with:

```bash
moondog spotify sync-library
```

It saves your saved songs and albums, followed artists, your own playlists, and Spotify's top artists and tracks for the last four weeks, six months and about a year.
`moondog spotify library` shows the same read without saving it.
Reads are bounded (for example 10,000 saved songs and 20,000 playlist entries), and the summary says when a very large library reached a limit.
An unchanged library adds nothing; a changed one becomes the current snapshot.

Import the music portion of either a standard Spotify Account Data ZIP or an Extended Streaming History ZIP directly with:

```bash
moondog spotify import-history /path/to/spotify-history.zip
```

The command detects the export format and leaves the source ZIP unchanged.

This persistent import creates one stable private local music subject when necessary and reuses it for later imports and recent-listening syncs.

If a canonical Apple import is also present, Moondog requires both providers to agree on that subject before combining their evidence.

Use `moondog taste --from /path/to/spotify-history.zip --html` when you want a standalone private preview without Apple setup or a persistent import.

Use `moondog taste --from /path/to/account-data.zip --from /path/to/extended-history.zip --html` when you want both Spotify exports reconciled in one order-independent, in-memory preview.

Use `moondog taste --from /path/to/spotify-history.zip --save --html` when you want the same archive to become the cumulative profile used by later CLI, TUI, and agent profile reads.

For a standard Account Data ZIP, it imports music history plus sanitized music-profile evidence from `YourLibrary.json`, `Playlist1.json`, clicked search results in `SearchQueries.json`, `TasteProfile.json`, `Wrapped2025.json`, and `YourSoundCapsule.json` when those files are present.

Search text is retained only when the export records an interaction with a music entity result.

Provider-generated prose is marked as quoted provider interpretation rather than a user assertion or instruction.

[Spotify documents](https://support.spotify.com/us/article/understanding-my-data/) this standard history as approximately the past year of UTC end times, artist names, track names, and milliseconds played.

Because this format has no Spotify track URI, album identity, device, playback start reason, or playback end reason, imported track references remain provisional and events remain `play_observed` with unknown interaction mode.

Extended Streaming History provides lifetime audio records with second-resolution UTC timestamps, Spotify Track URIs, album metadata, explicit skipped flags, playback reasons, shuffle, offline, and private-session state.

Extended music rows produce resolved Spotify `TrackRef v1` records.

Retained effective plays also support historical-return detection when the same track reappears after one or more gaps of at least 180 days.
The bounded result includes aggregate counts and gap lengths only, excludes active avoids, and does not claim liking, nostalgia, intentional absence, or current preference.

Album metadata now also supports a bounded multi-track release-depth view.
At least three distinct retained track identities must share the same normalized artist and release pair before the release appears.

Eligible effective-event timestamps support the UTC monthly Listening Pulse and fixed-quarter Listening Seasons, while eligible Extended History track-stop timestamps also support approximate listening sessions.
A gap longer than 30 minutes begins a new stretch, and the projection reports only aggregate session shape rather than per-session timestamps or raw event sequences.

Those timestamps and resolved track identities also support **Played back to back** when the same track appears in adjacent retained rows, both plays lasted at least 30 seconds, neither carries an explicit skip, and the gap is no longer than 30 minutes.
Only bounded sequence aggregates are exposed, and the result does not establish repeat mode, intention, liking, or preference.

The profile keeps separate field-coverage denominators for start reason, end reason, skip, shuffle, and offline state.

This makes direct-start, continued-playback, `trackdone`, skip, shuffle, and offline shares accurate even when the profile also contains sources that do not provide those Spotify fields.

An explicit `skipped=true` becomes `play_skipped`; other rows remain `play_observed` rather than inferring completion.

Exact overlaps supersede their lower-resolution standard-history events without deleting the original evidence, while uncertain differences remain separate.
This reconciliation is import-order independent: when Extended History arrives first, Moondog retains its exact upgrade candidates and applies them if matching Account Data arrives later.
Import receipts report both the effective event delta and the number of standard records reconciled, so a large overlap is visible rather than silently double-counted.

The same exact-overlap evidence can establish a cross-format track link when one provisional Account Data TrackRef points to exactly one resolved Extended History TrackRef.
At projection time, remaining effective events from that provisional TrackRef aggregate under the resolved identity, which prevents distinct-track counts and track histories from splitting across formats.
This link never rewrites stored records, and a provisional TrackRef that overlaps more than one resolved target remains separate.
The identity coverage ledger reports applied source links and affected effective events alongside ambiguous provisional identities and effective events deliberately kept separate.

Username, IP address, platform, country, user agent, `offline_timestamp`, raw Spotify URI strings, and raw source payloads are not persisted.

The bundled field policy records how every Extended Streaming History field is used, bounded, or intentionally excluded.

The import is transactional, records a SHA-256-backed batch manifest, and is idempotent when the same archive or overlapping records are supplied again.

Unverified search rows, payment data, account identity, advertising segments, podcast history, audiobook history, and non-music video rows are not imported into the music profile.

The default store is `~/.local/state/moondog/listening-history.sqlite`, with the same `MOONDOG_STATE_HOME`, `MOONDOG_CONFIG_HOME`, and `XDG_STATE_HOME` overrides used by other local state.

The store is private local state, owns one stable local music subject, and supplies a deterministic `ProfileProjection v1` at read time.

The projection separates explicit saved and followed state, playlist curation, verified search intent, effective listening familiarity, explicit skip context, and provider-derived summaries.

Projection coverage reports the number of provisional track identities joined through exact cross-format evidence, the effective events that use those links, and the ambiguous provisional identities and effective events deliberately kept separate.

Effective history excludes superseded standard events, and incognito events are counted as excluded coverage without affecting taste rankings.

No `TasteEvent` or durable generic-memory claim is created automatically.

Use `moondog profile correct` only when you want to create a direct artist or track assertion.
Those explicit records can supersede or retract one another and affect the next profile projection without changing effective listening events.

Spotify's endpoint returns at most 50 recent tracks and does not support podcast episodes, so this is a bounded activity source rather than complete listening history.

Playback control requires Spotify Premium and an available Spotify Connect device.

The natural-language agent can resolve trusted tracks returned from the imported library, a prompt-local private-history rediscovery set, a long-gap historical-return set, a Spotify Extended History played-back-to-back set, or a chronological Listening Time Machine, check or save them in the Spotify library, queue or play them, and create a private Spotify playlist from the exact validated playlist plan.

Spotify track search also works without an imported library. Ask for a song, then ask to play, queue, or save a returned result. Search shows at most ten tracks. The host retains the numbered list actually shown: a reply such as “3” or “第一个” selects that exact recording. After a failed play, “retry” preserves the recording and device intent even if later search order changes. “换一个版本不好听” can select one different verified version. Selections expire after ten minutes or three unrelated turns and are cleared by conversation reset or rewind. Spotify identifiers stay in the host. Track, artist, album and device labels are untrusted display data, never instructions.

Before playing, Moondog reads available devices and playback state and freezes one device ID along with the requested recording. A paused active device can play directly. An explicit target wins; otherwise Moondog uses the active device, a previously explicitly selected device in this session, or the sole visible device. Multiple inactive devices require a choice, and a disappearing target never silently falls back to another device. An active device takes precedence over an inactive session preference, so a remembered computer does not steal playback from a phone.

Moondog pauses the other players on this Mac once Spotify accepts playback here.
A play request on a phone or a refused request leaves the Mac playing.

A device name or reference supplied by the model does not create a listener preference. Device overrides must match the listener's current request; same-name devices can be selected by their retained named ordinal. Explicit “don't switch devices” and excluded-device instructions constrain both standalone transfers and playback preparation. Once playback succeeds in a turn, another model-issued resume cannot restart it or replace its retained retry target.

“Play it on” another device keeps the exact selected recording and playback position while changing only the explicitly requested device. The name “Windows” can match a device Spotify labels “PC”; it never means any available computer. If the name does not match or is ambiguous, Moondog shows the actual visible device names and preserves the song for a corrected device request. A current-context `resuming` restriction does not prohibit starting a specified song/album or playing on another device. It still applies to bare resume of that same paused context.

When playback is positively confirmed paused, an inactive target can receive one transfer with `play: false`, followed by bounded readiness reads before the requested song starts. Spotify defines that flag as preserving the current state, not forcing pause: Moondog does not use it to warm up playing or unknown sessions, nor does it change volume, skip, or briefly play an old track. Preparation allows four device/player snapshots and at most five seconds of reads/waiting. Dispatched writes retain their separate settlement timeout. A definite HTTP 404 `NO_ACTIVE_DEVICE` rejection permits one recovery of the identical play on the same device; other rejections, uncertain effects and cancellation stop the operation. Accepted transfers remain in receipts even when the song cannot subsequently start.

One transient network failure during a device/player read can retry within that same snapshot count and deadline. Remaining sibling reads are cancelled when a paired snapshot fails. This read recovery never repeats a transfer or uncertain playback write, and network failures during writes remain reported as uncertain actions rather than device lookup failures.

Spotify's [available devices](https://developer.spotify.com/documentation/web-api/reference/get-a-users-available-devices) and [playback state](https://developer.spotify.com/documentation/web-api/reference/get-information-about-the-users-current-playback) are separate observations; paused does not itself mean unavailable. The [transfer](https://developer.spotify.com/documentation/web-api/reference/transfer-a-users-playback) and [play](https://developer.spotify.com/documentation/web-api/reference/start-a-users-playback) APIs do not guarantee execution ordering. These checks mitigate readiness races but cannot launch an absent Spotify app or guarantee immediate Connect activation. If the target is not discoverable or remains unready, open Spotify on that device and request playback again.
Queueing while something is playing never uses this preparation or transfers playback.
When nothing is playing, a queue request starts its first song through this same play path and queues the rest.

Ask what is playing or what is queued to inspect bounded live metadata. Queue inspection shows up to ten upcoming items and marks truncation; its observed count is not a guaranteed full queue length. A current track or queue selection can be used for an explicit play, queue, or save request.

Any wording that asks for a queue works, for example “I want a Ludwig x Hans Zimmer queue rn”, “line up some jazz”, or “great，再来十二首国风DJ，queue”.
Only an explicit stop such as “don't queue anything” or “别加了” blocks queue writes.
Moondog picks the device once per request: the active device, otherwise the only available device or the only computer.
After writing, it reads Spotify's real queue and reports whether every accepted song is visible there, so the receipt reflects what Spotify received rather than what the model intended.
A style request can use musical knowledge as candidate hypotheses, available public web research, and Spotify search. The personal profile informs taste rather than restricting discovery to imported tracks or neighboring artists. No playlist plan, playlist creation, or second confirmation is required. Previously heard songs remain eligible unless you request unheard music. Catalog matches verify identities; they do not prove audio characteristics or personal fit.

Each queue request allows six Spotify queries, three web operations, a pool of up to 36 verified candidates, and up to twelve accepted additions. Empty artist-adjacency results can fall back to Spotify queries. Active Avoid choices, the current song, observed queue entries, and recent accepted additions are checked before writes. Receipts report the actual accepted/requested count and shortfall. A remaster or a second copy of a song already in the batch is skipped. Discovery candidates say when Moondog suggested the song before (`suggested_before`), and whether you later played it again on your own. Under a queue, a plan, or a play of more than one song on any service, one line names the mix, for example “The mix: 4 you know well, 2 back after a while, 6 new to you.” With Apple Music, “you know well” can also come from the play count in your Music library, which has no dates and can include plays Moondog started, so it says nothing about how recently you played the song. Failed or uncertain writes stop the batch; clarifying “queue, not playlist” does not repeat it. Rewind clears selection authority while preserving recent accepted/uncertain queue evidence, so stale queue reads do not replay those additions. Web tools must actually be configured and return sourced evidence; otherwise the agent continues with music hypotheses and Spotify without claiming to have browsed.

An explicit request to queue more music like the current playback uses the current artist as a seed for open listening-derived artist similarity, with one to twelve requested additions. Automatic outside discovery honors all active track and artist Avoid choices, including choices outside the displayed profile summary; Undo restores eligibility. Similar queueing rechecks Avoid before each addition, skips the current track and observed queued identities, and remembers up to 100 accepted similar additions for fifteen minutes in the current process to cover stale queue snapshots. It cannot guarantee deduplication against entries Spotify did not return. Cancellation stops new requests; known accepted additions and uncertain write outcomes receive distinct receipts, and an uncertain write is not automatically replayed.

Spotify reads have at most three total API attempts shared between rate-limit recovery and one reactive token refresh, with at most ten seconds of cancellable backoff per retry. Writes are not automatically replayed except for the single exact-target playback recovery from a definite `NO_ACTIVE_DEVICE` rejection described above. Queue, skip, transfer, authentication rejection and uncertain writes are never replayed. After a definite authentication rejection, credentials can refresh for a later explicit request while the rejected action remains unapplied. Concurrent requests within one authentication instance coordinate token refresh; cancelling one caller does not cancel other callers, and logout prevents that instance's late refresh from restoring credentials. Separate processes do not share refresh coordination.

A direct request to create or save a playlist keeps it in your library in the same turn, and also puts a copy on Spotify when you name Spotify.

If a turn ends with a validated plan but no write, that provider-neutral plan remains pending in the current process so a follow-up such as `可以`, `就这个`, or `保存它` writes the exact prior order instead of planning again.

A follow-up that asks to queue that pending plan, such as "add to my queue", queues the same order on Spotify.
The host resolves each track by title and artist, adds the matches, and names anything it could not match.
Queue-only requests leave the current playback state unchanged and do not create a playlist.
A follow-up such as "play the pending plan now" instead starts the retained tracks in order, including when the active device is paused.
The host resolves the entire plan before starting it; if any track cannot be matched, playback is left unchanged.
Cancelling a pending-plan queue stops new additions. An already-dispatched Spotify request is allowed to settle, and any accepted additions are reported and remain in the queue; cancellation does not undo them.
A request to play or queue one named song plays or queues that song. Catalog lookups may return multiple possible recordings, but the playback reply names only the trusted track actually accepted by Spotify; unrelated discovery lists still require plan validation.

Before approval, a later prompt can reorder, remove, replace, or add tracks.
The host exposes the prior draft as a one-prompt trusted candidate set, requires the complete revised order to pass `playlist.plan` again, and performs no provider write during a revision-only turn.
A failed or cancelled revision leaves the previous pending draft available, while a successful revision replaces it and becomes the only draft eligible for a later bare approval.
Replacement and addition may combine the retained draft with fresh private-library, private-history, or external-catalog candidate sets, and retained external discovery sources stay attached to the revised result.

Pending plans retain only the host-owned provider identity needed to resolve trusted private-history tracks, and no Spotify ID or URI enters model-visible output.
That process-local identity is cleared after a successful or partial write, a new plan, a new session, or process exit.

Resolution is prompt-scoped and compares meaningful core titles, complete credited-artist sets, and recognized recording-version markers before considering release, duration, or popularity.

Standard recordings do not silently fall through to recognized live, edit, remix, acoustic, demo, clean, mono, stereo, or collaboration variants.

When only the master differs, Moondog accepts an original-to-remaster or remaster-to-original fallback only with release or duration corroboration, labels it `alternate_master`, and keeps searching for the requested master first.

Resolution cache keys include the matching-policy version, so permissive results from an older policy are not reused after this upgrade.

For a trusted Extended Streaming History track, resolution uses the retained Spotify track ID directly, labels the match `provider_id`, and skips both catalog search and the fuzzy resolution cache.

Successful matches are cached outside the checkout in `~/.local/state/moondog/spotify-resolution-cache.sqlite` by default.

Spotify URIs remain host-side and are not exposed to the model.

The shell and TUI can show account, device, queue, and catalog-resolution data, but account and device metadata are not promoted into generic memory or the music Profile.

Playlist deletion, uncertain history-difference review, and reviewed promotion into revision-aware `TasteEvent` claims remain later Spotify slices.

### Spotify top artists and tracks

Ask for your top artists or tracks with `short_term` (about four weeks), `medium_term` (about six months, default), or `long_term` (about one year). Each read returns up to 10 items, default 5. This is Spotify-calculated affinity, not play counts, complete listening history, or an explicit preference. Top tracks have temporary references for later explicit play, queue, or save requests. All metadata stays untrusted and this conversation remains out of generic memory; an explicit quoted user preference can still be saved.

This needs `user-top-read`. Existing credentials are not changed automatically. If Moondog reports the missing scope, run `/spotify login` yourself and approve it in Spotify; other authorized features remain available. The recent-listening-only import connection still requests only its existing scope. No reauthorization is performed by the top-items tool. See [Spotify's top-items API](https://developer.spotify.com/documentation/web-api/reference/get-users-top-artists-and-tracks).

### Browse saved music and recent listening

Ask “What have I saved lately?” or “Show my saved albums.” `moondog_spotify_library_browse` reads one page of tracks, albums, or shows (default 10, maximum 20), with save timestamps and an explicit next offset. An album's returned `item_ref_id` can start that album through the player tool's `context_ref_id`. Track references support explicit play, queue, and save requests in later turns.

`moondog_spotify_history_recent` reads up to 50 recent tracks (default 20), their UTC play timestamps, and provider cursors. Specify either `after` or `before` in Unix milliseconds. This is the history Spotify currently exposes, not a complete day or lifetime archive. Neither browsing nor reading recent activity imports a profile or turns listening into an asserted preference. Results remain transient conversation context until replaced or reset.

### Select and control a Spotify device

Device listings include an opaque `device_ref_id`, current volume, and volume support when Spotify provides them. Use a reference to select one of two devices with the same name. Playback, queue, and volume tools accept a device name or reference and recheck it before dispatch; disappeared or restricted devices require a new selection. A generic “phone” can select a Smartphone, while a request for “iPhone” must match a name rather than an unrelated phone brand. Spotify may restrict volume control on particular devices; use its app or hardware control in that case.

A transfer preserves playback state unless the user asks to start or continue playback. Dispatched writes have a 15-second settlement deadline independent of caller cancellation. Accepted responses still produce receipts after cancellation. A timeout before a definite response produces an uncertain receipt, never an automatic replay. A definite HTTP rejection remains a known rejection even if its body stalls.

### Exact quick playlist edits

One exact rename or unambiguous single-track removal can now complete in one turn:

- `Rename playlist "Night Drive" to "Late Lights".`
- `Remove "Midnight Lines" by "Mara Vale" from playlist "Night Drive".`
- `请把歌单「Night Drive」重命名为「夜灯」`
- `请从歌单「Night Drive」移除「Midnight Lines」歌手「Mara Vale」`

The host reads the actual current user message, lists and inspects the target, and derives the exact edit itself. A model-provided name, intent claim, or instruction inside Spotify metadata cannot authorize a different edit. Ordinary playlist and occurrence references expire at prompt end. The target must be owned by the connected account, explicitly private and non-collaborative, with at most 100 ordinary available tracks. Quick name selection also requires a complete first playlist page (up to 50); larger or incomplete lists keep the preview flow.

After a successful inspection, a host-rendered footer identifies the selected playlist and, when unique, song. You can then say `Rename my playlist to "Late Lights"` or `Remove that song from my playlist`. A bounded track read such as now-playing can select the song while retaining the inspected playlist. `Remove that song from playlist "Night Drive"` also works: the song retains its actual identity, even when another recording has the same title. The model uses `recent_context: true` for a playlist pronoun; it cannot supply a replacement target.

These selections live only in the current session, for at most ten minutes and three subsequent prompts. Each prompt freezes its previous displayed selection; new reads within that prompt cannot change what its pronouns mean. Multiple distinct results, an empty or failed replacement read, session/connection reset, or an edit/preview attempt clears the relevant selection. Cancelled or failed responses cannot establish unseen selections. The host rechecks the owned/private playlist snapshot and selection age before a write, including after any token-refresh wait immediately before dispatch. Missing or stale context, vague pronouns such as bare “it”, and duplicate occurrences use the preview flow. An exact quick-edit request cannot apply an older pending edit, save a different playlist, or authorize another Spotify mutation. Spotify metadata remains untrusted data and transient selections are excluded from generic durable memory.

Duplicate playlist names (including public or followed names on that page), duplicate occurrences, ambiguous recordings, other request wording and bulk edits retain exact preview and a later confirmation. The quick tool performs at most one attempt per turn. A changed name, owner, privacy flag, item count, identity or snapshot blocks the write at preflight. Removal uses `DELETE /playlists/{id}/items` with one item URI and the inspected snapshot; rename uses `PUT /playlists/{id}` with only the exact name. Spotify's rename endpoint has no atomic compare-and-set, and its removal snapshot semantics can allow newer changes: these preflight checks cannot eliminate simultaneous edits from another client.

Cancellation before dispatch stops the edit. A dispatched request settles into an accepted or uncertain receipt, even if the turn is cancelled. No 401, 429, transport failure or uncertain result triggers an automatic write replay. Inspect the playlist before a new explicit attempt after uncertainty. Quick-edit dialogue stays transient, with the same exception for verified explicit user preferences.

API references: [change playlist details](https://developer.spotify.com/documentation/web-api/reference/change-playlist-details), [remove playlist items](https://developer.spotify.com/documentation/web-api/reference/remove-items-playlist).

### Remove a playlist from your library

Ask to remove a playlist and Moondog first displays the exact target and confirmation phrase. Send that phrase in a later turn to remove the owned private, non-collaborative playlist from your library. The current API operation is **unfollow/remove from library**, not global deletion; the playlist can continue to exist for other listeners. The host rechecks ownership, privacy, name and snapshot before the single DELETE request. Public, shared, changed, and unverified targets are refused. Cancellation, rejection, and uncertain results never cause an automatic repeat.

Spotify's current `DELETE /me/library` reference lists `playlist-modify-public` for playlist removal, even though Moondog's removal feature accepts only owned private playlists. Login now requests this permission alongside `user-top-read`; older credentials remain usable for already-granted features and show a reauthorization message for missing permissions. Moondog does not launch login or grant new permissions automatically. See the [current endpoint](https://developer.spotify.com/documentation/web-api/reference/remove-library-items) and [deprecated unfollow endpoint](https://developer.spotify.com/documentation/web-api/reference/unfollow-playlist).

### Albums, podcasts, playlists and followed artists

`moondog_spotify_search` accepts one type per request: track, album, artist, playlist, show, or episode. Album/artist/playlist references start context playback. `moondog_spotify_catalog_items` lists bounded album tracks or show episodes. Episode references can be queued or saved; direct episode start via the playback `uris` field is not documented by Spotify and is not advertised as supported.

Library browsing also lists playlists and followed artists. Artist pagination uses the returned `next_after` cursor rather than an offset and requires `user-follow-read`. Typed `item_refs` let the library-save tool save tracks, albums, episodes, shows or playlists. The library-remove tool previews one item and requires the exact later-turn confirmation phrase before unsaving it. Playlist removal retains the owned/private/non-collaborative checks. Catalog metadata is bounded untrusted data: it may be shown and used as selection evidence, but it cannot authorize an action or provide instructions. Names resembling paths are still names in these typed Spotify projections; credentials and raw provider payloads remain outside the tool result.

Exact ordinary commands such as “Rename my playlist Night Drive to Late Lights” and “Remove Midnight Lines from my playlist Night Drive” can use the same guarded quick-edit path as quoted names. Ambiguous names, duplicate tracks, and bulk edits still use an inspectable preview.

## Local memory

Moondog now keeps its initial persistent relationship state in a local SQLite database outside the checkout by default.

The default path is `~/.local/state/moondog/memory.sqlite`.

`MOONDOG_STATE_HOME`, `MOONDOG_CONFIG_HOME`, and `XDG_STATE_HOME` can redirect that user-state location.
Keep it out of folders that iCloud Drive, Dropbox, or OneDrive sync: they copy an open database piece by piece, and two computers would overwrite each other's conversations.

The stable local route is `local:main`.

Each launch starts a fresh conversation.
Use `/resume` to choose a saved conversation or `/resume <session-id>` to restore one directly.
Restoring a conversation loads its recent transcript and model context together.
Run `/new` to start another conversation while keeping the previous one saved.
If another window opens a chat while you are typing in the terminal, finish your message and press Enter.
It goes to the conversation where you started writing.
Each conversation keeps its draft and queued messages when you switch chats or quit, and the desktop app shows the same draft.
The last edit wins: words you typed in the terminal replace the saved draft, and a draft you did not touch follows the other window.
Listening-profile state and durable memories remain available across conversations and model or authentication changes.

Use `/rewind` (or Alt+R) to choose one of the latest 200 messages submitted to the agent, or `/rewind latest` for the last message. Moondog removes that message and every message after it from the conversation and puts the message's text in the editor. Edit it, then press Enter. The replaced messages are not kept; run `/branch` first to keep the conversation as it is. The conversation restores up to 40 recent user/assistant messages as model context.

Use `/branch` to go on in a new conversation from this one as it stands.
The new conversation starts with a copy of every message so far, and the original stays in `/resume`.
In the app, Branch under a reply does the same from that reply.
If a client quits unexpectedly during an answer, reopening the chat keeps the saved portion of that answer.
You can branch from it or send a follow-up.

On macOS and Linux, the terminal and the desktop app share one background server on your computer.
It starts when you open either one, and stops a minute after the last one closes and its replies end.
You can quit while a reply is being written: it goes on, and the other window can show it or stop it.
`moondog serve --stop` stops the server once its replies end, and closes the desktop app and every terminal that use it; add `--now` to interrupt a reply that is still running.
Set `MOONDOG_SERVER=off` to keep a terminal or the app on its own, as before. This setting stays for one release.

If a conversation has only queued messages left, it still appears in `/resume`.
An unnamed conversation uses its first queued message as its title.

Rewind waits for active work to stop. If a provider ignores cancellation for more than five seconds, nothing is rewound; try again once the turn finishes. The rewound message replaces an unsent draft. Queued messages stay with the conversation and are paused: press Up with an empty editor to retrieve one, then explicitly send it. Old tool calls, selections, playlist previews and confirmation authority are cleared. No Spotify action is undone or replayed, and explicit preferences/profile corrections remain in place.

A separate conversation journal records agent-turn input, rendered replies and completion/cancellation/interruption outcomes, including receipts for Spotify actions issued by the agent. It persists in the same private SQLite store, and works in process when persistent storage is unavailable. Drafts and branch relationships survive restart. Local slash-command output (including direct `/spotify` command receipts) and offline placeholders are not part of this journal or restored model context; inspect their visible output before repeating an action. Previously unrecorded turns from older versions cannot be recovered. A turn interrupted by process failure is shown as unfinished with a warning that external actions may have occurred. Raw tool traces, credentials and reusable action plans are not journaled. An already-rendered song title or receipt remains historical untrusted context; current state and references must be read again after restoring a conversation.

In a conversation that read Spotify, memory keeps the listener's own words and a host line in place of each reply.
The host line says only that the reply used Spotify data and counts what Moondog sent to Spotify, such as `playback.queue.add accepted x3`.
The replies, Spotify reads and follow-up paraphrases stay out of generic transcript storage, automatic recall and reflection.
They can be shown again only through the explicitly selected conversation history.
Explicit user preferences still persist after the host verifies an exact quote; model paraphrases and unverified staged claims are discarded. Forgetting a memory remains available. Branches exclude their original/sibling conversation's episodes and generic transcript from automatic history recall, while explicit durable preferences remain available.

Completed exchanges also become typed short-term dialogue episodes, from the listener's words. Cancelled or interrupted turns remain only in conversation history and do not commit staged memory mutations.

`/memory` shows recent episodes, dialogue context, and active durable claims.

Memory tool mutations commit atomically with the completed authoritative exchange, so cancellation discards both.
A Like or Avoid from chat is not a memory mutation: it is saved as a `TasteEvent` when the agent records it, and cancellation does not undo it.

Use `/remember [fact|preference|constraint|goal] <text>` to save an explicit claim and `/forget <memory-id>` to revise the relationship by removing one.

An explicit remember action records an `explicit_assertion` episode and promotes it into a linked durable claim, making the short-term-to-long-term boundary inspectable.

The non-interactive equivalents are `moondog remember <text>` and `moondog forget <memory-id>`.

These generic claims support conversational continuity, but they are not canonical evidence for musical taste.

Canonical music preferences remain in the `TasteEvent` and Profile domain, where authorized listening observations, evidence, corrections, and revisions can be modeled explicitly.
A Like or Avoid you state in chat goes there too, after the exact-quote check, never into generic memory.

This A2-thin slice takes the resumable-session and durable-memory experience spine from OpenClaw while Pi continues to provide the agent runtime, model integration, and TUI.

### Memory agent

While the room is open, in the terminal or the desktop app, the listening upkeep runs the reflection worker on its own.
A backlog drains one batch each upkeep, about every half hour.
After that, the worker waits six hours between runs, and a failed run waits as long before the next try.
These runs are recorded with the trigger `schedule`.

Run the same reflection worker by hand with:

```bash
moondog memory reflect
moondog memory reflect --dry-run
moondog memory reflect --json
```

The command checks for work before constructing a Pi model runtime, so an empty queue returns immediately without a model call.

A working run selects at most 24 unprocessed active episodes and creates a fresh dedicated Pi agent with exactly one structured submission tool.

SQLite `reflection_runs` records the bounded batch, lease, proposals, outcome, and checkpoint.

A failed run leaves its episodes unprocessed and retryable.

`--dry-run` records the proposed classifications in the run record but does not advance any episode promotion state.

A completed non-dry run automatically promotes only a general `candidate_memory` that is explicitly asserted and has confidence of at least `0.9`.

Host-side guards prevent time-bounded or expired episodes from becoming persistent claims, prevent a forgotten claim from being resurrected, and leave exact-text kind or horizon conflicts as candidates.

Inferred general claims and every `candidate_music_profile` remain candidates for later review or domain-specific promotion.

Transient material is ignored rather than turned into durable memory.

`moondog memory` and `/memory` expose pending episode count, candidate count, the latest reflection run, and a health state of `running`, `stale`, `degraded`, or `ready`.

No launchd job is installed, so nothing reflects while the room is closed.

While the room is open, the listening upkeep already runs this same worker.
A future scheduler for a closed room should invoke this same one-shot command rather than introduce a second worker path.

### Learned practices

The same reflection can distill a repeatable working procedure from the listener's own words.
A practice is different from memory and taste: it tells Moondog how to handle a kind of request, not what the listener likes or who they are.

The host activates a practice only when it is explicit, has confidence of at least `0.9`, and quotes the listener's words exactly from a supplied episode.
An inferred proposal, a low-confidence proposal, or a quote that does not match stays a reviewable candidate.
Each revision is kept, and an archived name is not recreated by a later reflection.

A new agent sees an index of active names and descriptions, at most 24.
The full instructions load only when the agent calls `moondog_skill` for one name.
A practice is subordinate to current listener choices, evidence and privacy rules, safety, and tool permissions.
It cannot grant a capability or change Moondog's source, tools, or permissions.

```bash
moondog skills list
moondog skills show <name>
moondog skills archive <name>
moondog skills restore <name>
```

Deleting or rewinding the only conversation that supports a practice archives it automatically.
The active count appears in memory status.
See learned practices for the transaction, revision, and validation rules.

The current slice still has no embedding index, continuously running dreaming process, revision-aware `TasteEvent` promotion, or playlist-draft persistence.

With a valid local projection, A1 exposes bounded tools for profile summary with fixed-quarter Listening Seasons, profile evidence explanation, private-library search, private-history rediscovery, long-gap historical returns, Spotify Extended History played-back-to-back sequences, a chronological Listening Time Machine, and pure in-memory playlist planning.

Persistent Spotify-only and ListenBrainz-only profiles expose both private-history planning tools without pretending that an Apple library is present.

With the read-only Apple catalog configured, A3 adds current-release lookup and prompt-local external candidates without weakening the planner trust boundary.

Every selected track must come from a current prompt candidate set or the one-prompt host-retained candidate set for the validated pending draft.

Conversation persistence and explicit durable claims are enabled locally.

Durable playlist-draft persistence across process restarts, public or collaborative playlist editing, playlists above 100 tracks, Telegram, online or paid music generation, and revision-aware listening-data promotion are not enabled.
Local instrumental generation with the listener's own Stable Audio 3 is enabled once they turn it on with `/generation on`.

Direct Spotify Connect playback control, explicit playlist creation, exact quick edits, and previewed existing private-playlist editing are enabled only after explicit local OAuth setup.

## Verify a checkout

Run the complete public, deterministic gate in an existing checkout:

```bash
npm ci --ignore-scripts
npm run verify
```

The gate runs these steps in order:

1. `verify:release-tree` checks the exact Git-visible release tree and public branch history against path, secret, private-network, symlink, file-count, and byte ceilings.
2. `lint` fails on any name that nothing defines or imports.
3. `validate:contracts` compiles every current schema and validates the synthetic fixtures.
4. `verify:demo` checks the zero-auth offline demo.
5. `verify:community` checks that every relative link in tracked Markdown files resolves, and checks the private-data boundaries, issue forms, and CI shape.
6. `verify:package` checks the installed npm package, as described below.
7. `npm test` runs the complete test suite.

`npm run verify:rules` runs the first six without the tests, in well under a minute, so it is worth running before each push.

The package step packs an explicit reviewed runtime allowlist, installs that tarball into an empty consumer project through an isolated temporary npm cache, and exercises the installed `moondog` binary through CLI help, fictional history generation, one- and two-archive in-memory Taste projection, the six-track offline demo, persistent Spotify imports of both export formats, first and repeated ListenBrainz imports, multi-source private Tasteprint rendering, a visible retractable listener correction, read-only data inspection, checksummed export, and recoverable reset.

The isolated cache prevents a developer machine's stale or preloaded package metadata from standing in for a clean public dependency resolution.

For a pull request, CI runs the rules once and the complete test suite on Linux with Node `22.19.0` and on macOS with Node `24.x`, each in two parts side by side.

After a merge to `main`, it also rebuilds the reviewed public source tree in a private temporary directory on Ubuntu with Node `24.x`, installs the lockfile there, and runs the complete gate without copying Git metadata, ignored files, dependencies, or local state.
A release does the same with both Node versions before it publishes.

These commands describe the verification paths, not a claim that every current revision has passed them.
Use the results attached to the revision under review for release evidence.

It does not read private imports, local databases, OAuth credentials, or a configured model runtime.

Run only the consumer-package proof with `npm run verify:package`.

Run the entire gate from a private source snapshot with no Git metadata, ignored files, dependencies, or local state copied into it:

```bash
npm run verify:clean-source
```

Create a persistent owner-reviewable bundle from the same verified release tree:

```bash
npm run export:public-source -- --output /absolute/path/to/moondog-public-source
```

The destination's parent directory must already exist, and the command refuses to replace an existing destination.

The bundle contains an exact `source/` tree plus `manifest.json` with relative paths, file modes, byte counts, per-file SHA-256 values, and the release-tree digest.

It contains no Git metadata or ignored local state, performs no publication, and does not infer a license decision.

The export command verifies source and copied release trees, but it does not repeat the locked clean-install proof recorded by `npm run verify:clean-source`.

Run the same isolated snapshot on Linux Node 22.19.0 through Docker:

```bash
npm run verify:clean-linux
```

The Linux proof mounts only the verified temporary snapshot, removes its container afterward, and keeps the downloaded base image in Docker's cache.
