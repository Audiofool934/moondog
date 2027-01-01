<p align="center">
  <img src="assets/brand/moondog-logo.svg" width="156" alt="Moondog: a dog in headphones inside a moon that is also a record">
</p>

<h1 align="center">Moondog</h1>

<p align="center">Version 0.4.0-beta.16</p>

<p align="center"><strong>On the air, just for you.</strong></p>

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="assets/demo/moondog-desktop-dark.webp">
    <img src="assets/demo/moondog-desktop-light.webp" width="1000" alt="Moondog's desktop window: a request for a late train home, the host's answer with three songs, and the player with the cover of Last Tram Home and two songs up next">
  </picture>
</p>

<p align="center"><sub>The desktop app, with a made-up listener. The <a href="https://moondog.audiofool.ai">project page</a> plays the whole scene.</sub></p>

Moondog is a radio host just for you.
It reads the history your music services already keep, learns your taste from it, and plays music for you on Spotify, Apple Music, or NetEase Music.
Ask it for something, and it answers like a host: what it picked, and why each song is there.
It can also write you an instrumental track or go on air with music it makes itself.

The desktop app and terminal share your profile, settings, sign-ins, and conversations.
A personal iPhone client connects to the same core on your Mac.
Your profile works without a model, an API key, or a music-service login, and your data stays on your machine.
The agent is built on [Pi](https://github.com/earendil-works/pi).

## Get Moondog

| Where | How |
| --- | --- |
| Mac, Apple silicon | Download the signed, notarized app from the [project page](https://moondog.audiofool.ai), which gives the newest version, beta or stable. The last stable one is under [Releases](https://github.com/Audiofool934/moondog/releases/latest). |
| Windows, x64 | A test build from the same places. It is not code-signed yet, so SmartScreen asks before it opens. |
| Linux, x64 | An AppImage, in beta for now, from the [project page](https://moondog.audiofool.ai). Make it executable, then open it. |
| Terminal, macOS or Linux | `npm install --global @audiofool/moondog`, then `moondog`; `@audiofool/moondog@beta` is the newest beta. Needs Node.js 22.19.0 or newer. |

The [getting-started guide](https://moondog.audiofool.ai/start.html) goes from the first run to the first song: the music service, the model, and your history.

The desktop app updates itself, on a Stable or Beta channel you choose in Settings › About.
The terminal updates with `moondog update` or `/update`, on the npm `latest` or `beta` channel.
See [updating and release channels](docs/UPDATES.md).

To run from this checkout:

```bash
git clone https://github.com/Audiofool934/moondog.git
cd moondog
npm ci
npm start
```

`npm run demo` shows the agent at work on fictional data, with no sign-in at all.
`cd app && npm ci && npm start` opens the desktop app; [app/README.md](app/README.md) covers its builds for macOS, Windows, and Linux.

A personal [iPhone client](mobile/README.md) plays Apple Music on the phone and connects to the agent on your Mac over Tailscale.
It is a native SwiftUI app that builds from source with Xcode.

## Where it plays

| Service | What you get |
| --- | --- |
| Apple Music | The Mac and iPhone apps play whole songs with your subscription. The Windows app and terminal play 30-second previews with a link to the full song. |
| Spotify | Playback on your active device, after you connect your account. |
| NetEase Music | Whole songs through NetEase's own `ncm-cli`, for listeners in mainland China. |

Pick the service beside the send button, or with `/service` in the terminal.
Moondog also sees what you already play: the song and playlist in the Music app on a Mac, or on Spotify's active device, so “more like this playlist” needs no names.
The Windows build supports Spotify playback and Apple Music previews.

## A model to talk through

Testers with an invite code can use Moondog's own model, with no account and no API key.
Enter the code in Settings, or type `/invite <code>` in the terminal.

Or bring your own.
GLM, Kimi, DeepSeek, Grok, GPT, Claude, Gemini, and OpenRouter are built in, and OpenAI takes your ChatGPT subscription or an API key.
Any service that speaks OpenAI's or Anthropic's API can be added by its address, in Settings or with `/endpoint`.
You can switch models in the middle of a conversation, or change settings by asking, such as the model or the language it replies in.
The [model setup guide](docs/TERMINAL_GUIDE.md#enable-agent-conversation) lists each provider.

## Bring your history

Import in the desktop app's Settings › Import, or drop the file on its window; in the terminal, type `/import`.
Moondog shows you what is inside before anything is saved, and the original files are never touched.

| Service | What you can bring |
| --- | --- |
| Spotify | Recent plays after you connect, or the whole history from the ZIP Spotify emails you. |
| Apple Music | The Library.xml you export from Music on a Mac, for your taste. In the Mac app, your whole Apple Music library, as a collection of its own in the library. |
| YouTube Music | A Google Takeout export. |
| Last.fm | Your scrobbles and loved tracks, read by username. |
| QQ Music and NetEase | Any public playlist, from its share link. |
| ListenBrainz | A saved listens file. |
| Your own music files | A folder of songs, added in Settings › Import, by dropping it on the window, or with `/library add-folder` in the terminal. They join your library, and Moondog plays them itself. |

The [terminal guide](docs/TERMINAL_GUIDE.md#import-and-inspect-listening-history) has every format.

With a model connected, choose **Build reading** in the desktop Taste page or enter `/profile build` in the terminal.
Moondog writes a reading of the imported evidence, usually in a few minutes.
It names the threads in your listening, keeps what you played apart from what you saved, and marks its interpretations as interpretations.
A second pass checks the draft for contradictions and invented claims, and the build fixes what it finds before saving.

## Your profile

The profile says what you played, and what that cannot prove.
Playing a song a lot does not, on its own, establish how much it matters to you.

<p align="center">
  <img src="assets/demo/moondog-tui-profile.png" width="1000" alt="The listening profile in the terminal for the fictional track Midnight Lines by Mara Vale, with the plays, what they cannot tell, and how sure Moondog is">
</p>

<p align="center"><sub>The terminal's profile, with fictional data: the evidence, and the limit of that evidence.</sub></p>

Open it from Taste in the desktop app's sidebar (⌥⌘T), or with `/taste` in the terminal.
Find a song or artist, see why it is there, and choose **I like this** or **Keep it out**; the profile updates in place, and **Undo my choice** puts it back.
You can also say it to the host, for example “never play this again”.
`/taste report` walks the years one song at a time and ends on what play counts can never tell anyone; you can keep it as a private page that works offline.

## What it learns

Moondog also learns a small set of working practices from finished conversations.
A practice is a procedure, not a taste claim: for example, how you asked for the first picks in an open request.
Only an explicit instruction, quoted exactly from your own words, can become one automatically.
It is kept in the same local database as memory, with every revision, and never grants a new capability or permission.

A new conversation sees only the practice names and descriptions.
The full instructions load when the current request needs one.
Open them with `moondog skills list` and `moondog skills show <name>`, turn one off with `moondog skills archive <name>`, and bring it back with `moondog skills restore <name>`.

## On the air

Ask for music in your own words, in any of ten languages.
Each step shows in the conversation as it happens, and the host checks every recording on your service before it plays or queues it.
What it reads about the wider music world stays separate from what it knows about you, and songs it chose for you do not count as your own taste.
Under a set of songs, one line names the mix: how many you know well, how many come back after a while, and how many are new to you.

- **Up next.** The desktop player shows the queue: play a song now, or take one out. When it runs low, the host offers a few picks.
- **Your library.** Saved songs, your playlists, and the tracks Moondog made sit side by side.
  Import a playlist from Spotify, Apple Music, NetEase Music, or QQ Music by its link.
  Export a copy to Spotify, or choose **Export playlist files…** to keep an M3U8, a JSON playlist, and the available audio for tracks Moondog made.
- **Music it makes.** Ask for an instrumental and Moondog can write a score and play it on its built-in synthesizer.
  For Stable Audio 3, powered by Stability AI, choose Medium or Small Music in Settings › Playback or use `/generation download medium`.
  After you accept the licenses and download a model, it runs offline on Apple silicon, Windows x64, or Linux x64 or ARM64.
- **On Air.** With Stable Audio 3 ready, press the On Air mark, ⌃⌘O, or type `/onair`, and Moondog keeps making music from your taste until you stop it.

## The terminal room

<p align="center">
  <img src="assets/demo/moondog-tui-home.png" width="1000" alt="Moondog's listening room in the terminal, in charcoal: the record sleeve drawn in characters beside the wordmark, a four-line tracklist, and the line Where have you been">
</p>

<p align="center"><sub>The real terminal room, in charcoal, with fictional data.</sub></p>

The terminal opens on a record sleeve drawn in characters, with a lyric from music in your profile.
Moondog asks [LRCLIB](https://lrclib.net/) for the original words only, by the title and artist of songs in your profile, and sends nothing else about you.
Set `MOONDOG_LYRICS=off` and it stops asking.
The room is black and white, like the moon: `/theme paper`, `/theme charcoal`, or `/theme terminal` for your own colors.
Tab on an empty input steps onto the tracklist, and Ctrl+P searches every command.

| Command | What it does |
| --- | --- |
| `/taste` | Open your profile. |
| `/import` | Bring your history. |
| `/library` | Your saved songs and playlists. |
| `/onair` | Go on air, or come off it. |
| `/skip`, `/stop` | Skip the current track or stop playback. On Spotify, `/stop` pauses the active device. |
| `/resume`, `/new` | Pick up a saved conversation, or start a fresh one. |
| `/rewind`, `/branch` | Change an earlier message, or go on in a new conversation. |
| `/home` | Back to the sleeve, without clearing the conversation. |
| `/help` | Everything else. |

The [terminal guide](docs/TERMINAL_GUIDE.md) has every command and key.

## Your data

Your profile is stored on your computer.
When you talk, your model gets your messages and the parts of your profile it needs to answer.
That can include the titles, artists and albums of songs in your library, your own music files among them. The files themselves, and where they are, are not sent.
While one of your files plays with the player open, Up next can send the model up to 60 of their titles and artists to pick from.
The profile builder sends it a compact summary of your music evidence when you ask for a build, and again when Moondog refreshes a reading you already have.
The agent talks only to the services you set up, and to public music catalogs to find songs and similar artists.
Web search sends the question or the link you give it, and nothing from your profile, history, or files.
An image you attach goes to the model that reads it.
A Spotify ZIP does not need a Spotify sign-in.
Read the [connection and data details](docs/TERMINAL_GUIDE.md) before you connect anything.

## Further

- [Terminal guide](docs/TERMINAL_GUIDE.md): import formats, commands, appearance, models, Spotify, memory, and your local data.
- [Desktop app](app/README.md): the window, its keys, builds, and updates.
- [Project page](site/README.md): how the page plays the scene in the app's real window, in a browser, on made-up data.
- [Private Tasteprint](docs/PRIVATE_TASTEPRINT.md): what the evidence can support, and what a report reveals about you.
- [Product charter](docs/PRODUCT_CHARTER.md) and [public roadmap](docs/ROADMAP.md): where Moondog is headed, and what it will not do.
- [Runtime and server spec](docs/RUNTIME_SERVER.md) for sharing live conversations between the desktop and the terminal, and a [vision note](docs/RUNTIME_SERVER_VISION.md) on what could follow.
- [Evaluating the host](docs/LISTENING_EVAL.md) with fictional listeners and a simulated player.
- [Contribution guide](CONTRIBUTING.md): local setup, checks, and how private data is kept out.
- [Release status](docs/PUBLIC_RELEASE_READINESS.md): what is published, and what the checks cover.
- [Translating Moondog](docs/TRANSLATING.md): how replies choose a language, and how to add one.

## License

Moondog is open source under the [Apache License 2.0](LICENSE).
Copyright 2026 Audiofool.
Music making runs Stable Audio 3, which Moondog downloads from Stability AI when you ask, or your own install; [NOTICE](NOTICE) holds its attribution, and [licenses/](licenses/stability-ai-community-license.md) holds the Stability AI Community License.
