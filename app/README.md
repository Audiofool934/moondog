# Moondog desktop

A native window on the same core as the `moondog` command, as a desktop app is to its command line.
The application, agent, Spotify, profile and memory services are shared; the window draws its own surface.
Build targets are macOS on Apple silicon, Windows x64, and Linux x64.
Windows and Linux use the same renderer and core, with native window controls and Control shortcuts.
Full Apple Music playback through MusicKit and reading the Music app are macOS features; Apple Music previews and Spotify work through the shared desktop services.

## Run it

From a checkout with dependencies installed (`npm ci` at the repository root):

```bash
cd app
npm ci
npm start
```

The app reads and writes the same profile, settings, and sign-ins as the `moondog` command.

To try the whole window without touching a Spotify account, run it on a simulated Spotify:

```bash
cd app
npm run simulated
```

The simulated Spotify (`src/evaluation/simulated-spotify.mjs`) has real public titles, invented IDs and drawn covers.
The model is the one your settings choose; conversations stay in memory and are gone when the app quits.
A model or music service chosen there lasts until the app quits, and sign-in and sign-out are turned off.

## The window

- The first launch asks once, over the empty room, where you listen and which model Moondog uses.
  In a window 980 points wide or more, with the sidebar closed, it reads as an open sleeve: the record on the left, clear, and the question on the same sheet beside it. The composer and the bar step aside meanwhile, and the last answer sends the record home over the composer. In a narrower window the question is a sheet over the pale room.
  Each step shows the same rows as Settings, under a question and without Settings' other places.
  First come Spotify, Apple Music, and NetEase Music once it is ready, each by its mark; then the model's accounts, with sign-in in the browser or with an API key.
  Choosing a service saves it and moves on; the model step ends once a model can answer, and the core then ends the first run by itself.
  A step already done is not asked: a service saved in the terminal leaves only the model.
  The close button, or Esc, skips the rest; a click beside the sheet does not.
  Spotify's account and NetEase's setup stay in Settings › Playback.
  The terminal shares the first run (`first-run.json` beside `playback.json`), so one finished or skipped there closes it here within a few seconds, and it never comes back on either side.
  After a music folder, the model's step says under its question that the folder is being read, and the Library opens once nothing is asked any more; until the first album is there, a record is cut in the empty Library with how far reading has come.
  Until a service is chosen or Spotify is connected, the composer shows a loudspeaker in the service's place, and names none.
  Settings opened while it asks takes the sheet, and the first run returns when Settings closes.
- Before anything is said, the lunar record stands alone over the composer: the brand's key visual as a living engraving, drawn at the screen's own resolution at any size.
  Its one groove winds in from the rim. It is printed in one ink with a trace of the cover's colours, and its turns are never closer than five of the window's pixels, so they make no moiré on a screen; the light on the vinyl stays still while the craters ride by.
  Its light never changes while it plays: not with the music, not with the song's place, not on a timer. It only turns, once in forty seconds.
  The picture is seen as on an old picture tube (`engraving.mjs`): lines drop out, pieces are missing, specks of dust lie on the record, a beam draws it all in fine lines and light spreads softly round it. The glass and its beam stand still, so nothing flickers. The needle rubs fine grains off the record, which ride away on the grooves behind it and thin out (`needle-grains.mjs`).
  The dog's head and body never move. Its neck has no cut edge: it comes apart along the tube's lines, and while the record turns, pieces of those lines come loose, fall across the grooves like a waterfall and crumble into grains (`waterfall.mjs`), at a pace that follows how often and how hard the song strikes and how loud it is within a second or two, with a limit. Everything that moves in the record and the scenes does so by chance, different at each start (`wander.mjs`). The dog's earcup is blank with a slim, pale crescent moon in it (`earcup.mjs`). With Move with the music on (Settings › Appearance, or the switch at the record's upper left corner), only that fall and the full window's scenes answer.
  Whatever answers the music in the window does so in its shape, never its brightness, and slowly, so a fast song moves it as calmly as a slow one (`music-motion.mjs`); the fall at the neck, a small thing at the edge, is let go faster. Only what stands far off in a scene answers sooner, within about half a second, and it swells and sinks without ever snapping to a beat.
  It draws at most thirty frames a second here and sixty in the full window, and none while nothing moves or the full window covers it.
  Where the window has no WebGL it draws the terminal's own record in dots instead, and on a screen too slow for smooth motion the engraving turns in eight steps a second.
  When the graphics process ends or the Mac changes graphics cards, the record is drawn again by itself; if WebGL stays away, the dotted record stands in until it is back.
  A closed full window gives back its graphics memory after a few seconds, and a problem report says why the graphics process last ended.
  It turns while music plays and rests when it stops, coming up to speed and running down like a platter.
  On a Mac that can hear the music, that switch stands in view while a song plays until it has once been used, and then shows with the record's other corner buttons. Turned on with nothing heard for fifteen seconds of a playing song, the window says what macOS has to allow and that the song has to play on this Mac.
  Its tonearm is built as a real one is: a long, slim, straight tube with a counterweight behind its bearing and the key visual's headshell set at an angle, so the needle follows the groove. It swings onto the record when music starts and off it when the music stops, in one movement that can be turned back at any point; a click on the arm pauses, and another plays.
  A pointer near the arm lights it without moving it: the arm darkens as the pointer comes closer, most around the pointer, so the light follows it along the arm.
  With nothing loaded on any player, a click on the arm asks Moondog for a song, as the words "Play something for right now" would in the open conversation; the arm goes down at once and waits on the still record, and the record turns when the music starts. A reply that starts no music lifts the arm a few seconds after it ends. A paused song is still loaded, so the arm resumes it.
  The wheel over the record scratches it: the record turns with the wheel, the song's place shows just above it and on the player's progress line, and the music goes there once the wheel rests, in one seek.
  A slow wheel moves finely; a quick one covers more of the song.
  A turn of the wheel belongs to what it starts on until the wheel rests. Above the words, the record takes it only from a pointer put on the disc or its arm; a record that grew or moved under a still pointer, its square's empty corners, and a song that can't move leave the wheel to the words.
  The groove takes the three colours of the cover that is playing, from the rim inward, and drifts into the next song's; the dog and the arm stay in ink.
- In a conversation the record stays above the words, and the conversation runs between it and the composer.
  It is full size at home, where the latest exchange starts: the newest message just under the record, or the end of the words when everything after that message fits.
  Moving away from home, up into history or down a long reply, shrinks it as you scroll, to half its size and no smaller.
  Its size follows where the view is and nothing else, so it never jumps, and it is the same size each time the view rests at the same place. A reply growing below the view leaves it as it is.
  Shrinking and growing follow the hand at once.
  A glide (the round button, a request mark) takes it straight from its size where the glide starts to its size where the glide ends.
  The room above the first words is what the record takes at the top of the conversation, so it changes when the conversation does, never while you scroll, and the words never move under your hand.
  Its lines are drawn at the size the window shows, on the screen's pixels, so a smaller record never shimmers with moiré.
  A click on the record, or `⌥⌘R`, folds it up into the title bar, where it fades away; nothing of it stays there.
  `⌥⌘R` again, or the conversation half of the switch while the conversation shows, opens it and returns home under it.
  Where the bar has no room between its controls, the title gives way first, then the mark.
  Hovering the record offers a full-window view at the lower-right corner of its square, clear of the disc: two arrows with no frame, which darken and open a little under the pointer.
  It can show one of five scenes in the record's place, engraved in the cover's colours and moved by the same music. The buttons in its corner, or the left and right arrow keys, choose between them, and the choice is kept.
  Settings › Visuals lists them all, each as a small picture of itself (`visual-thumbs.mjs`): a click shows it in the full window, and a tick keeps it in the corner. The corner holds six at most; the record, Hills, Stars and Water stand there at first, and whichever scene a listener already used. The corner's last button opens that page.
  The button before it adjusts what is on show, on a panel over the picture (`visual-panel.mjs`): how worn its old picture tube looks, which for the record goes for every record in the window; and a scene's space between its lines, how far it moves with the music (where this Mac can hear it) and its colour, from the album, in ink alone or of the listener's own. An adjusted scene can be kept under a name of its own, and Moondog's then has its design back.
  Each adjustment has fixed steps (`visuals.mjs`), and none of them makes anything faster, regular or pulsing, or moves the dog. A new kind of visual is added there and to the scenes, and shows in Settings by itself.
  They are seen on the same old picture tube as the record (`picture-tube.mjs`), which stands still: only the picture on it moves.
  The picture that leaves breaks into halftone dots that shrink away while the next is drawn, also when a new album changes the sleeve. With reduced motion it changes at once.
  Hills is land under a moon: with Move with the music on, the nearest lines rise in slow waves all along the land and keep that shape as they recede, so the last few minutes of the song lie behind them, while the farthest ridges swell and sink with it. The waves here and in the other scenes stand over the whole width, each listening to a note of its own, and where, how wide and how high they stand is chance (`swells.mjs`). Without it, quiet land rolls by while music plays. A ring closes round the moon as the song goes. The moon, here, over the mast and on a song's poster, wears its phase of the day, worked out from the date (`moon.mjs`).
  Stars is the sky about its pole, exposed for as long as the song lasts: each trail grows from where its star was at the first note. The ground it is seen from sways as a whole with the music.
  Signal is a radio mast on a hill: a ring leaves its tip for each moment of the music and carries that moment's notes outward, thick where they lie; far out the rings lean with the music, and the ground sways. The moon crosses the sky once in a song.
  Sleeve is the playing album's own print, the picture an album without a cover wears in the Library, over the whole window, drifting slowly. The sheet is inked line by line as the song goes, and its far side lifts with the music.
  Water is still water with the moon in it, swaying a little and slowly, its far side swelling with the music. The moon goes over once in a song.
  A scene draws at most thirty frames a second and none while nothing moves; with reduced motion it is a still picture that follows the song's place. The mini player is always the record.
  The full-window view can shrink to a small square; the pin turns upright and solid when it keeps the window on top.
  The arm and the wheel work there as above the words. A click anywhere else in it, or Esc, returns to the conversation; a drag moves the window. The pin also locks the view: while it is on, clicks and Esc stay on the record, and a second click on the pin releases it. The page moves the window itself, because a native drag region never passes it the click.
- A poster is one engraved sheet to keep, printed from a playlist or album (its page's menu, Make a poster…) or from the listening on the Taste page's record (Poster, beside its range).
  A playlist's record has a band for each song from the rim in, in the colour of its cover, with a width and a swell of the song's own that are the same on every print. A history's bands swell with the plays, and its rows name each year's song, or the artist played most in each part of a shorter range.
  It prints on light or dark paper and saves as an A4 PNG at 300 dots an inch, only where the save dialog says. It is drawn in the window and sent nowhere.
- A song can be printed too, as the land it made. With Settings › Appearance › Move with the music on, the window keeps how loud each moment was and which notes sounded;
  once a quarter of the song has been heard, the full window offers its poster. Each line is a moment, the first at the back, risen where its notes lie, and level where nothing was heard.
  It is kept for the last six songs, only in the window's memory, and never leaves the Mac unless you save the picture (`song-land.mjs`).
- Conversations on the left are the terminal's conversations, in both directions: one started here shows up in `/resume`, and the other way round.
  While the window shows, a conversation or folder saved in the terminal appears within about two seconds; the core asks SQLite whether another process wrote to the memory store, so nothing is sent when nothing changed.
  The window and the terminal show the same conversation: the one either opened last, with `/new`, `/resume`, `/branch`, Branch, the sidebar or a launch.
  If you are typing in the terminal when the window switches, your message goes to the conversation where you started it.
  Each conversation keeps its unsent draft, and the last save wins: a draft saved in the terminal shows here unless you have typed here since.
  If another client switches chats just as you press Send, the message goes back as the draft of its original conversation, to edit or send from there.
  An edit made in either, with Edit here or `/rewind` there, shows in the other.
  A branch carries its place in the conversation's lineage until it is renamed, "Late night #2"; the number stays in sight when the title is cut short.
  A message sent in the terminal appears here, and its reply grows here as it is written; the other way round too.
  One of them answers at a time: a message sent while the other answers waits in the queue, here as there, and goes when that reply ends.
  Pinned ones come first, then folders, then the rest by day.
  A row's `⋯` button or a right-click renames, pins, moves it to a folder, or deletes it after asking.
  Dragging a row onto a folder files it there. `⌘N` or the pencil in the title bar starts a new conversation.
  From the keyboard, Up and Down move between conversations, and the context menu key or Shift+F10 opens a row's menu.
  Several rows can be chosen as in Finder: `⌘`-click adds or removes one, starting from the open conversation, and Shift-click or Shift+Up and Shift+Down choose a run of them.
  The menu of a chosen row, a drag of one, or `⌘⌫` then pins, files, or deletes all of them at once; a delete still asks first.
  A plain click, Esc, or a click on the list's empty space lets the selection go.
- Several conversations can answer at once, up to four; a breathing dot marks one that is still answering, and you can switch away and back.
- The conversation in the middle: your words in a bubble, Moondog's in serif type.
  While Moondog works, one quiet line says the step it is on; after a turn, the song it started takes that line, with its cover.
  A reply that failed offers Try again.
- In a long conversation, a mark for each request sits at the right edge: hover one to read it, click to go back to it.
  The view rests at home while the conversation changes: a message you send, or a conversation you open, shows from its message, and a reply longer than the window grows below for you to scroll, with the round button showing.
  Scrolling to the end, or the round button, rests the view at the end instead, where a reply still being written stays in view. Only a hand on the scroll (the wheel, keys, the scrollbar) lets go, so the window never pulls the view back from under it. Page Up and Page Down scroll from the composer.
  Point at a message to see Copy.
  The controls move above a reply if the composer would hide them.
  Point at a paragraph in a finished reply to see a dotted line in the margin.
  Click to mark the paragraph and show Copy paragraph.
  This copies the displayed words, while Copy on the whole reply keeps its Markdown.
  From the reply's Copy button, Up reaches the last paragraph.
  Up and Down move between paragraphs.
  Click the marked paragraph again, click empty space in the conversation or press Esc to clear the mark.
  Your own saved messages also have Edit, as `/rewind` in the terminal: the message opens in its own place, Enter sends the new words there and the replies after it go, and Esc leaves it as it was.
  Moondog's saved replies also have Branch, as `/branch`: a new conversation goes on from that reply, and the original stays among the conversations.
- The composer is the edge of a giant record that rises from the window's lower edge, in the same place before the first message and after it (`record-edge.mjs`).
  Your words stand centred on the smooth band between its grooves and follow its curve, with the caret, the selection and an input method's underline; the buttons beside them do too. In a narrow window the same curve is nearly flat.
  The words centre on the record, with the + and the music service on their left and the model and the send button on their right.
  The grooves are the main record's, on the same old picture tube, with a trace of the playing cover's colours; they are wider where the cover is light. Nothing in them moves.
  A real text area lies unseen under the words, so the keys, input methods, the pointer and screen readers work as in any other. The system's red line under a misspelt word is not drawn. Past six lines, or five in the smallest window, the words scroll, and the caret stays in view when a panel opens beside them.
- Typing `@` lists Saved, the playlists and the folders, filtered as you type; the + at the composer's left offers the same as a menu.
  The name stays in your words, and Moondog reads what it holds as it stands now, for each reply in that conversation, and can rename a playlist, take songs out or reorder it when you ask.
  In a sent message, a playlist's name opens it.
- Writing from the Library continues the conversation you already have open.
  The first line of the message names what you were looking at.
  Click it to return to that playlist, album, artist, folder, search or Library overview.
- A message sent while Moondog answers waits above the composer and goes when the reply ends, the first one first, as in the terminal's queue; up to 30 wait in a conversation.
  The reply goes on: Enter never stops it. Stopping a reply lets the next waiting message go; after a reply that failed, the rest wait until the next reply that ends.
  Up in an empty composer takes the last waiting message back to be changed, a click on one takes that one back, and the mark at its right, shown under the pointer, drops it.
  The queue belongs to its conversation and goes on while another one shows. It is kept until the app quits, not after.
- Paste or drop up to four PNG, JPEG, WebP or GIF images, and they wait in a row at the top of the composer, on its curve over the words, and go with the next message.
  A vision model chosen in Settings describes them for the chat model; otherwise a chat model that can see gets them as they are; otherwise the message comes back with what to change.
  The conversation keeps only text: the description, or a short stand-in for the image.
- On the right, the player shows the cover, song, progress line and playback controls.
  Point at the progress line to preview a time.
  Drag and release to move there.
  With the line focused, the arrow keys move five seconds at a time, or fifteen with Shift.
  In Up next, click the play mark on a queued song, double-click its row or press Return to play it.
  A plus on a suggested song adds it to the queue.
  Where the music plays, under it, opens Spotify's devices and the choice among the services that can play now; while Apple Music plays, it reads Apple Music.
  A control Spotify won't take right now, such as skipping on a free account, is dimmed.
  Music you play yourself in the Music app on this Mac shows here too, with the next songs of its playlist, and the buttons act on it there.
  When it and Spotify both play, the one that plays wins over a paused one, then the chosen service; a player you just pressed stays in view for 30 seconds.
  macOS asks once before Moondog may read the Music app.
  The player opens only when you open it: it starts folded, a song starting never opens it, and it folds again when nothing is left to play.
  With the player folded away, the song shows at the end of the title bar with play or pause and next; a click on the song opens the player.
- Drag the inner edge of either side panel to change its width; a double-click puts it back.
  The conversations also open only when you open them: every launch starts on the bare room.
- Beside the send button, the music service and the model, each by its mark (from Simple Icons, and Lobe Icons for the model makers Simple Icons lacks), with its name in the tooltip.
  A model shows its maker's mark, through OpenRouter or an endpoint too, by the maker its id names; a maker the window has no mark for shows a plain model glyph.
  The service's menu switches among the services that can play now: Apple Music, Spotify once connected, and NetEase Music once ncm-cli is signed in, with the one in use always listed.
  Connecting Spotify and setting up NetEase happen in Settings › Playback, not in the menu.
  Asking Moondog for another service switches too, within the same reply; the menu, the terminal and every conversation follow one saved choice, and the service left behind stops playing.
  Leaving Apple Music pauses the Music app too. Moondog can also pause, resume and skip the Music app itself, so "switch to Spotify and keep playing there" pauses one and picks the other up where it stopped.
  One thing plays at a time on this Mac: music Moondog starts pauses the Music app, Spotify when it plays on this Mac, and NetEase; music you start in the Music app stops Moondog's own player.
  The model's menu shows the models kept in Settings, flat, the one this conversation uses checked, and how hard it thinks.
  A model chosen there is that conversation's alone, and the conversation keeps it after a restart; a new conversation starts on the default, which Settings sets and the terminal uses.
  While the first run still asks for a service, the service reads "Choose a music service", as the model reads "Choose a model" until there is one.
- Typing `/` lists commands by what they open (a mistyped one stays in the composer instead of going to Moondog): `/new`, `/model`, `/language`, `/appearance`, `/service`, `/device`, `/import`, `/taste` (or `/profile`), `/memory`, `/remember`, `/folder`, `/library`, `/playlist`, `/settings` and `/help`.
- Settings (`⌘,`, or the button at the top right beside the player's) has Language, Appearance, Model, Playback, Import, Memory, iPhone on a Mac, and About.
  iPhone, off at first, lets the [iPhone app](../mobile/README.md) connect and shows the code that pairs it (`phone.mjs`).
  While it is on, the app listens on this Mac's Tailscale address and opens the phone's room in the shared server; it keeps doing so with the window closed, and stops when Moondog quits.
  Appearance sets the theme (System, Light or Dark) and the app icon.
  On a Mac with macOS 14.2 or later, Appearance also has Move with the music, off by default.
  Turned on, the fall at the dog's neck and the full window's scenes move with the song playing.
  The helper (`native/listen.swift`) hears only the processes music plays from: MusicKit's player service, the Music app, Spotify, the window itself and `mpv` for NetEase.
  macOS asks once whether Moondog may record system audio; the sound stays in the helper, which sends the window only a few numbers about thirty times a second, and only while the window shows.
  With reduced motion on, they stay still.
  Model lists the menu's models with the default named, one thinking scale for every model (a level a model lacks reaches it as the nearest lighter one), and the providers: OpenAI by a ChatGPT subscription or an API key, then Anthropic, Google and xAI by key, any other Pi provider once it has a key, and endpoints.
  More providers, one folded row after them, holds the other providers that take a key and have none yet: DeepSeek, Kimi (Moonshot AI, with its global and its China API), GLM (Z.AI) and OpenRouter, each with Add key.
  A key saved there moves its provider up among the others and opens it to its models, and removing the key folds it away again.
  The first run's model step shows the same row, so a new install can start on any of them without the terminal.
  An endpoint is any service that speaks OpenAI's Chat Completions or Anthropic's Messages, added by its address, an optional key and its model IDs (asked of the endpoint when left empty).
  Opening a provider lists its models, each ticked when the menu offers it.
  Auxiliary models hold what a side task uses: Vision and Web search each open to Auto and their choices, and Audio holds its place for later.
  Vision takes a model from the menu that can see images; Web search takes DeepSeek, Brave Search or the Codex CLI.
  They are kept in `model-roles.json` beside `settings.json`, and `/model roles` shows them in the terminal.
  Playback has one row per music service, its state under its name and the one in use checked.
  A click on a row unfolds that service's setup or its own controls (Spotify's devices and Disconnect), one row at a time.
  With the pointer on a row, a service that can play shows a switch at its right that uses it, and one that can't yet shows Set up.
  A Music generation group sits beside the services, with one Stable Audio 3 row: with the pointer on it, Turn on or Turn off, in words, once a model is installed, and until then Set up.
  Unfolded, it lists Medium and Small Music, each with its size and state: Download, Cancel while it downloads with a thin progress line, the switch to use it once installed, and Remove, which asks once inline.
  The first Download shows the Stability AI Community License and the Gemma Terms of Use in one sentence with Agree and download; the core then fetches the pinned, checked files into its own folder (see the [terminal guide](../docs/TERMINAL_GUIDE.md#use-the-listening-room)).
  Your own folder is the last row: it unfolds to its folder field and Check again, and is never removed.
  The [terminal guide](../docs/TERMINAL_GUIDE.md#use-the-listening-room) says how to install Stable Audio 3 and its Medium model.
  A track Moondog made plays in the window and reads "Made by Moondog" in now playing and the mini player; during a stream, Up next shows the track Moondog made next.
- On Air: once music generation is on and a model is set up, a mark beside the mini player starts Moondog's stream (`asks.mjs`).
  A click sends "Go on air: make new music for right now and keep it going" into the open conversation, and the agent starts the stream from your taste and the moment.
  The mark is lit while the stream runs; its tooltip says when the stream ends at the latest, and it dips once every few seconds while a record is being cut and nothing of the stream plays.
  Another click, `⌃⌘O`, the Playback menu, the Dock menu or the player's stop button takes it off the air at once, without the agent; nothing that the stream paused starts again, and that song waits in the player, paused.
  While on air, the stream owns the player: its track shows even paused, Up next ends with the record being cut, and between two tracks the player shows that record instead of a paused song elsewhere.
  Music that starts on this Mac ends the stream: a song Moondog plays, the Music app, Spotify on this Mac, or NetEase. Spotify on another device doesn't. Changing the music service doesn't end it.
  A stream that ends by itself goes dark without a word; one whose next record couldn't be made says so once.
  Changes are saved where the terminal reads them; the window never sees a key or token.
  The menu's list is `models.json`, each conversation's own model is `conversation-models.json`, and endpoints are `endpoints.json` (mode 600, with their keys), beside `settings.json`, so older Moondogs that read `settings.json` by a fixed shape keep working.
  OpenAI keeps a ChatGPT sign-in or an API key in `auth.json`; Moondog 0.2.0-beta.7 and older can't read a ChatGPT sign-in there.
  A model or a sign-in saved in an open terminal reaches the window within a few seconds, and the other way round; a reply that is running keeps its model until it ends.
- Choose a music export in Settings or drop it anywhere on the window.
  Moondog reads Spotify history ZIPs, Apple Music library XML, YouTube Music Takeout files (ZIP, CSV or JSON) and saved ListenBrainz JSON.
  You can also read recent Spotify listening or enter your Last.fm username.
  The window asks for your own Last.fm API key only if Last.fm refuses Moondog's.
  The preview uses the terminal's words, nothing is saved until you add it, and the updated profile then shows in the conversation.
- The room has two faces, the conversation and your library.
  The switch in the middle of the title bar, `⌥⌘L` or `/library` changes the room from one to the other at once, and the window opens on the face you left.
  The Library opens on **Albums**.
  Press Down from search to focus the first album, use the arrow keys to browse and press Enter to open a sleeve.
  Switch between **Albums** and **Playlists** at the upper left.
  Playlists holds Saved, tracks Moondog made, your folders and your playlists.
  An album without a cover shows a printed sleeve, one of eight pictures cut from its title, so it looks the same everywhere.
  Albums that join the wall while it shows are printed onto it down the sheet, one just after another, as they do while a music folder is read; with reduced motion they are simply there.
  A playlist without one shows a drawn record, with a band for each song up to twelve.
  A cover travels to its page as you open it and back as you leave, and the page shows its record partly out of the sleeve.
  An artist's page shows their albums above their songs: one row, or all of them from its heading. An album opened there goes back there.
  The back arrow inside a folder takes you up one level.
  Search albums and artists with ⌘K, switch between covers and rows, or jump to an initial at the right.
  Drag the slider beside search to resize covers in the grid and list.
  The two smallest grid sizes show just titles or just covers. Hover over a cover for the album and artist.
  Double-click the slider to restore the default size.
  Open an album to see its songs and play it.
  Click the Moondog icon beside search to ask for a recommendation without sending your draft or starting playback.
  Moondog picks from your checked albums, your search results or the whole collection.
  Click again for a different direction, or ask about the picks in the composer.
  Check a cover or ⌘-click it to attach it to the composer, even across searches.
  Shift-click to select a range, then press ⌘J to write about the selection.
  On Windows and Linux use Ctrl in place of ⌘.
  In Albums, Moondog’s picks appear in listening order in the browser.
  The back arrow restores your search and selection.
  Click the reply above the composer to read it in the conversation.
  Click a selection in the transcript to reopen its albums.
  Ask “Which records in my library would fit a late train home?” and Moondog can show its picks in the same space.
  Press Escape to leave the picks, or use the Library button in a reply to open them again.
  Open a folder to see its playlists and subfolders.
  Right-click a playlist or folder to rename or move it.
  The `+` button creates a playlist or folder or reads a playlist link.
  Type `/playlist` to name a new playlist.
  The search field finds playlists, albums, artists and songs at once; a click on a song's sleeve, a double-click or Enter plays it from the results.
  A playlist, an album or an artist opens one level down, as wide as the face, with a back arrow and Escape to go up; the face comes back where you left it.
  Its rows show each song's album when there is room, a play mark on the number under the pointer, and three dots on the song that plays, dark while it sounds; an album names its artist, and the name opens that artist.
  Open a song's menu and choose **Add to Up next** to put it after the songs already queued.
  This works on an active Spotify device, in Moondog's Apple Music player, or in a NetEase queue started by Moondog.
  The current song keeps its position, including when paused.
  When the queue runs low, the player offers songs that could follow its last track.
  Tell Moondog what to keep or change tonight and the suggestions follow your direction in this conversation.
  A temporary direction expires after three hours of silence.
  Albums, artists and made tracks are read from your playlists, so they can't be renamed or edited.
  On a mixed playlist, choose **Play mix with Apple Music** to hear the catalog recordings and local tracks in Library order while keeping your usual service selected.
  The window uses full Apple Music songs when available and previews where supported.
  Selecting a made track directly plays its retained audio even when Spotify or NetEase is selected.
  A short action confirmation appears above the composer while you browse.
  Click the confirmation to open the exchange.
  A longer reply or a question answered in words opens the conversation as it arrives.
- The library is also the sidebar's second view: Saved, then folders and playlists, folders inside folders four levels deep, with songs and the tracks Moondog made side by side.
  Its `+` makes a playlist or a folder, or imports a playlist from a Spotify, Apple Music, NetEase Music or QQ Music link; the window shows what it read and asks before it keeps the copy, and whether it should shape your taste.
  It also adds a folder of your own music files, as do Settings under Import and a folder dropped on the window.
  The songs in it are songs like any other: they play from their files, and go in Saved, playlists and albums beside the ones from your services.
  Settings shows how far reading a folder has come and takes one out again; the files are only read.
  Under the folders, **Find songs by sound** is off until you download its model; it then listens to a little of each song on this computer, and a song's menu gains **Find similar songs**.
  The sidebar's tabs switch only the sidebar; a click on a playlist turns the room to the library and opens it there, and its `⋯` button or a right-click opens its menu.
  It is the same library as `/library` in the terminal, in `library.sqlite` in Moondog's state folder.
- The sidebar's views show as tabs or split in two.
  Drag a tab or a header onto the upper or lower half of the sidebar to place it there, or onto the tab row or a header to stack them as tabs again; the layout is kept.
- Taste is the sidebar's third view, beside Chats and the library, by the record's mark; as the one tab, it brings your taste page into the room in the conversation's place, as a playlist opens, and another tab takes it away. `/taste`, `/profile`, and `⌥⌘T` from the View menu turn to it too. Split, any two of the three views share the sidebar and the tab row goes: each part's header is its switcher, a click listing the three views with the one there checked, so the other part's view trades places with it, the third takes its place, and Show as tabs stacks them again. Each view shows once, as a tab or as a header. Split, the taste page opens from a row of the taste view rather than on its own, since the other part may be the one using the room.
  The core builds it with the terminal's own `/taste` view, so both show the same artists and tracks in the same words.
  At the top: plays, hours, the history it covers and how many choices you've made, with Full report, which posts the whole report in the conversation.
  Then your history pressed as a record, in the record's own engraving: one spiral groove from the rim to the label, a turn a year, a quarter, a month or a week, whichever gives between four and fourteen turns, so a short history is a small single and a long one an album.
  Each turn is a band of fine lines, and the lines swell with each stretch's plays. The arm is the needle in time and rests on now; the wheel scratches back through the years as the record turns and the arm swings out, a click drops the needle on a groove, and the arm drags.
  A double-click, a pinch, or Enter opens one turn as its own record (a year in months, a month in days), and the trail above, or Esc, goes back out; Last 12 months and Last 3 months press a recent stretch.
  Beside it, the liner notes follow the turn under the needle: its plays, the song of the year as `/taste` picks it, and who moved across the range, each with their own groove laid flat. Rising, fading and returning are read within the range only, and a range under two years says only more or less lately, since a season can look like a change.
  A name recuts the record to that artist's plays alone, and a finding in the reading that names an artist does the same. Moondog's picks shows the stretches Moondog played into as hollow outlines, apart from your own.
  The core counts the plays a local day at a time from the listening history (`listeningDays`), with the plays Moondog started kept apart as everywhere else; only counts and artist names reach the window.
  Under the record, choose **Build reading** to send a summary of the imported evidence to your configured model.
  Taste shows progress while the model writes and checks the reading.
  You can stop the build and continue it later.
  The desktop and terminal share the saved summary and findings, each marked measured, interpretation or your choice.
  The Taste search finds songs by title and artist across all pages, including songs from an imported Apple library with no play counts.
  Use All, Artists, Tracks or Your choices to narrow the results.
  Opening Taste from the View menu or with `/taste` focuses search when there are songs or artists to browse.
  Returning to the conversation restores your previous sidebar layout.
  A click or Enter there unfolds one row at a time, opens the page if it was closed, and lights that artist across the record: where it comes from, Why it's here (the evidence and what it can't tell), I like this, Keep it out and Undo my choice, saved as `/profile correct` saves them, and for a track, Find more like this, which starts a request in the composer.
  The page asks the core again when it opens and after an import, a choice or a reply. Esc, a message sent or another conversation brings the conversation back; Up and Down move between rows.
- Apple Music plays whole songs where it can and 30-second previews where it can't.
  Stop also cancels Apple Music songs that Moondog is still looking up for playback in another conversation in the same window.
  Whole songs come from a small helper beside the app's executable (`native/music.swift`) that plays the Apple Music catalog through MusicKit, so they need an Apple Music subscription and the listener's permission, which Settings › Playback asks for once.
  Until the helper can play, the window plays previews in itself, with media keys and the system's Now Playing.
  If a song falls back to a preview, the host reports the format that actually started.
  A song still loading stays unconfirmed, and later songs stay in Up next.
- NetEase Music (网易云音乐) plays through NetEase's own command line tool, for listeners in mainland China.
  Settings › Playback always lists it; until `npm install -g @music163/ncm-cli`, `brew install mpv` and `ncm-cli login` are done, its row says what is missing and unfolds the setup, whose Check again says why a check still fails.
  ncm-cli keeps its own key and sign-in, and Moondog never reads them.
  The window looks for ncm-cli on its PATH, in Homebrew's folders, and then on the PATH of the listener's interactive shell, where Node managers such as nvm add their folders.
  The core (`src/integrations/netease/ncm-cli-player.mjs`) keeps the queue and plays one song at a time with ncm-cli, so the terminal and the window play the same way.
  Many songs, above all originals outside mainland China, are marked not playable, most often for copyright; Moondog never sends those and says so instead.
  Each search sends NetEase a short summary of the request, which Settings › Playback says.
- No accent color.
  The song playing tints the window and the record's grooves with its strongest colours, faintly, and they drift into the next song's over a few seconds.
  In the Library the color comes from the album artwork under a worn paper texture.
  The window is one pane: no panel has a ground of its own, your words sit on the light as a thin film, and the composer has no box: it is the edge of a giant record.
  Icon buttons name themselves, with their keys, after 650 ms of hovering, in a quiet tooltip matched to the light or dark theme.
  Moving to another button waits again; the record, expand, restore and pin controls keep accessible names without explanatory tooltips.
- Controls for the whole window sit in the title bar, which never folds: the conversations and new conversation at the top left, Settings and the player at the top right.
  The side panels hold only their own content.
- Keys: Enter sends, or queues the message while a reply runs, and Shift+Enter starts a new line. `⌘.` or Esc stops a reply.
  Typing anywhere goes to the composer. No plain key plays, pauses or skips, because a chat window is typed in all the time.
  `⌃⌘P` plays or pauses, and `⌃⌘→` and `⌃⌘←` skip, from the Playback menu; the media keys work too. `⌃⌘O` goes on or off the air.
  `⌥⌘S` and `⌥⌘P` show or hide the conversations and the player; a narrow window folds them on its own. `⌥⌘L` turns the room between the conversation and the library. `⌥⌘R` folds or opens the record. `⌥⌘T` opens or closes your taste.
  `⌘+`, `⌘−` and `⌘0`, from the View menu, draw the whole window larger, smaller or at its own size, and the next start keeps it. The smallest window grows with it.
  On Windows and Linux, Control replaces Command in editing shortcuts, in New, Settings and Stop, and in selecting or deleting several rows.
  There, Ctrl+Shift+S, Ctrl+Shift+P, Ctrl+Shift+R and Ctrl+Shift+T show or hide the conversations, the player, the record and your taste, and Ctrl+Shift+L turns the room to the library and back.
  Alt+Shift+P plays or pauses, and Alt+Shift+Right and Alt+Shift+Left skip.
  These keys avoid Control with Alt, which is AltGr on many Windows keyboards, and GNOME's keys for moving windows between workspaces (`platform.mjs`).
  Press Alt to open the application menu on Windows or Linux.
- Language: the window speaks the language the core speaks, which follows the choice in Settings or `/language`, then the system's language.
  The window's words, its menus included, exist in English, Simplified and Traditional Chinese, Japanese, Korean, Spanish, French, German, Brazilian Portuguese and Italian (`strings.mjs`).
- Closing the window on macOS hides it, and the music keeps going until you quit.
  On Windows and Linux, closing the window quits and saves the conversations.
  Opening Moondog again while it runs shows the open window; one profile never runs two cores.
  When Windows shuts down or signs out, it waits the few seconds Moondog needs to save a reply in progress.
  A reply in progress shows in the Dock or taskbar; the Mac Dock icon's menu plays, pauses and skips.
- Links open in your browser.

## How it fits together

- `main.mjs` opens the window, builds the localized menu, and starts the core in its own Node process.
- `core-process.mjs` runs `scripts/moondog.mjs` with a host that registers `runRoom`, so the command builds everything as it does for the terminal and hands it to the window instead of the terminal room.
- `window-room.mjs` is the core's side of the window: turns stream back as text and activity, sessions open and close, and Spotify's player state is read after every playback action, just after the playing song should end, when the window gains focus (at most every 10 seconds), and every 30 seconds in a showing window (every minute in a hidden one); the clock runs on its own between reads.
  Every read counts against the listener's Spotify app quota; when Spotify answers that the quota is used up, the window reads nothing until the time Spotify gave and says so.
  Each conversation that answers beside the first gets its own application and agent from `openConversation`, on the same memory and Spotify.
  Settings go through the services the terminal uses: `modelSettings` for providers, sign-in, the menu's list and endpoints, `rebuildRuntime`, `saveRuntimeSelection` for the default, `saveLanguage`, `savePlaybackService` and the import services.
- `renderer/` draws the window: `views.mjs` (the sidebar's views, as tabs or split), `sidebar.mjs` (conversations and folders), `library.mjs`, `face.mjs` and `shelf.mjs` (the library in the sidebar, the room's library face and a playlist open on it) with `library-parts.mjs` (the covers, song row and menus they share), `taste.mjs`, `taste-list.mjs` and `pressing.mjs` (the taste page, the taste view and the pressed record), `settings.mjs` (the Settings sheet), `first-run.mjs`, `palette.mjs` (slash commands), `previews.mjs`, `record.mjs` (the turning record), `record-edge.mjs` (the composer on its curve), `ui.mjs` (icons, tooltips, the overlay scrollbar), and `renderer.mjs` for the rest.
  Every colour, size, corner and duration is a token in `tokens.css`; the sheets use only the tokens: `sheet.css` (Settings and the first run), `window.css` (base, cover light, bar), `panels.css` (sidebar, taste, player), `library.css`, and `style.css` (the conversation and composer), which imports `tokens.css` and then the others in that order.
  That order is the cascade order: where two rules of equal weight in different sheets set the same property, the later sheet wins.
  The window is printed, not glazed: flat paper, one ink, and no blur or soft shadow.
  `--hover`, `--press` and `--current` are tones of one fine 45 degree screen of dots, written as whole backgrounds, so a rule sets one with `background`, never `background-color`, and never puts a tone on a tone.
  The ink has four strengths: `--text`, `--text-2` and `--text-3` for words, `--mark` for icons at rest, and `--text-4` for chevrons, ticks and disabled glyphs only.
  `themes.mjs` works out `--a-2`, `--a-3` and `--a-mark` for each theme, so its greys keep 4.5:1 for words and 3:1 for marks on its own grounds.
  `halftone.mjs` holds the same screen for what a script draws: the lattice at a density (`tile`), the look now (`look`, `onLook`), the record family's numbers (`SCREEN`), the cast for a canvas, and the screen for a shader; `theme.mjs` starts it, so the tile is a whole, even number of device pixels at every density.
  Replies render from Markdown into DOM text nodes (`markdown.mjs`), so a reply can't inject markup.
- Menus for a conversation and the model, device and service pickers are native menus, built in `main.mjs` from plain items the page sends.
- One message port carries everything between the core and the window, including the previews the agent plays.
  A track Moondog makes is the exception: the port carries only its id, and the window reads the file from `moondog-media://generated/<id>`, which `main.mjs` serves from Moondog's state folder and nothing else.
- The project page plays a scripted scene in this renderer and `window-room.mjs`, unchanged, in a browser, with `site/window/host.mjs` in place of the preload and the core process, so a change here shows there too (`site/README.md`).

## Whole Apple Music songs

MusicKit gives an app its developer token only when MusicKit is turned on for the app's identifier.
It is on for `ai.audiofool.moondog` in team DAK5S3455A.
A build under another team or identifier needs the same switch, once, in its Apple Developer account: Certificates, Identifiers & Profiles › Identifiers › register or open the App ID › App Services › check MusicKit › Save.
No build or setting in this repository changes after that; the helper's check starts answering yes, and Settings › Playback says "Full songs".
Until then the helper reports `developerTokenRequestFailed` and the window keeps playing previews.
Apple's own answer is in the system log: `/usr/bin/log show --last 5m --predicate 'process == "moondog-music"'` (zsh's built-in `log` is another command).
`Client not found` there means the switch has not reached Apple's token service yet; for this App ID that took about a minute.

The helper's check also reports the account's storefront, and the core then searches that storefront's catalog, so its songs are ones MusicKit has; without it the core searches the Mac's region, or the US.

At the end of a queue MusicKit does not stop: it pauses, at the end of the last song or back at the start of the first.
The helper reports either as the end of the queue, so the window and the agent hear it as they do for previews.

`node native/build.mjs` builds the helper on its own: `native/build/moondog-music` for packaging, and `native/build/apps.noindex/Moondog Music.app`, signed with the Developer ID, for `npm start`.
To ask it directly, run `"native/build/apps.noindex/Moondog Music.app/Contents/MacOS/moondog-music"` and type `{"id":1,"type":"check"}`.

## Look at every state

`npm run harness` draws the window against a stand-in core (`harness-preload.cjs`) with fictional songs and conversations, and saves a picture of each state, in light and dark, to `release/harness/`.
It needs no model, no music service and none of your data.
`MOONDOG_HARNESS_STATES=empty,reply` picks states, `MOONDOG_HARNESS_SIZE=900x700` changes the size, `MOONDOG_HARNESS_LOCALE=zh` the language, and `MOONDOG_HARNESS_SHOW=1` opens a window to try by hand.
`MOONDOG_HARNESS_THEME=nord` draws one theme once, in its own scheme, `MOONDOG_HARNESS_COVER=strong` sets the album colour strength, and both go into the file name (`reply-nord-strong.png`).
`MOONDOG_HARNESS_SCALE=1` sets the device scale (1, 1.25, 1.5 or 2); the file name does not carry it, so give each scale its own `MOONDOG_HARNESS_OUT`.
`MOONDOG_HARNESS_STATES=long MOONDOG_HARNESS_EVAL=check-ui.mjs npm run harness` checks tooltip timing and themes, the record handoff and corner placement, and pin feedback in both themes.
`MOONDOG_HARNESS_STATES=playlist MOONDOG_HARNESS_EVAL=check-long-playlist.mjs npm run harness` checks that a playlist of 50,000 songs draws only the rows in view, and still scrolls, selects and moves by keyboard as one list.
With `first-run`, `first-run-model-only` and `first-run-netease` among the states, it also checks the first run: both steps from the keyboard, one ended in the terminal, and one skipped with Esc.
With `first-run-fresh`, it checks a new install's model step: More providers unfolds, a key added there moves its provider up, and a model chosen under it ends the first run.
The `first-run-*` states draw its steps, sign-ins and skip tooltip on their own.
With `queued`, it checks the messages that wait while a reply runs: Enter adds one and stops nothing, Up and a click take one back, the mark drops one, and the send button still stops the reply.
With the `on-air-*` states among them (`on-air-available`, `on-air-tip`, `on-air-starting`, `on-air-playing`, `on-air-waiting`), it checks On Air: going on air, stopping while starting, stopping from the mark and from the player, and the song the stream paused showing again.
`MOONDOG_HARNESS_STATES=long,player,library-face,playlist,settings-appearance,first-run,taste MOONDOG_HARNESS_EVAL=check-halftone.mjs npm run harness` checks that the window is printed: no `backdrop-filter`, no blur, no shadow with a blur radius, a screen tile that is a whole, even number of device pixels, no visible text under 12px, and no visible text fainter than the theme's `--a-3` except on a disabled control.
`MOONDOG_HARNESS_STATES=reply,playlist,library-face,library-face-search MOONDOG_HARNESS_EVAL=check-record-picks.mjs npm run harness` checks album picks from the conversation, a playlist, the album grid and a search.
An evaluation failure exits with a nonzero status.

## Build the app

Run `npm run pack` on the target operating system and architecture.
It uploads nothing, and writes these files:

| Build host | Desktop package | Update metadata | Folder |
| --- | --- | --- | --- |
| macOS, Apple silicon | DMG and zip, for local QA | `latest-mac.yml` | `release/qa.noindex/<version>/` |
| Windows, x64 | NSIS installer `.exe` | `latest.yml` | `release/` |
| Linux, x64 | AppImage | `latest-linux.yml` | `release/` |

Builds use the host's production dependencies, so cross-compiling from another operating system is not supported.
Windows builds need Node.js, npm, Git, and the `tar.exe` in System32 that Windows 10 and later include.
The npm package lists macOS and Linux only, because the terminal launcher is a shell script.
On Windows, install the root dependencies with `npm ci --force`; `npm run pack` skips the same check for the app's copy of the core.
The installer installs for the current Windows account and preserves personal data on uninstall.
On Linux, make the AppImage executable before opening it; distributions without FUSE can use AppImage's extract-and-run mode.
`npm run pack:dir` leaves an unpacked app under `release/qa.noindex/<version>/` for `npm run smoke` to check.
The smoke check opens the packaged renderer and core with empty temporary data, imports fictional history, and quits.
`npm run recovery` ends the same app's graphics process twice under the record and under each full-window scene, and checks that each is drawn again; both run on Windows and Linux before every release.
It removes provider credentials from its environment and disables the system Music app and MusicKit helper with `MOONDOG_SYSTEM_MUSIC=off`.

`MOONDOG_SMOKE_EXECUTABLE` points the smoke check at an installed `Moondog.exe` or an AppImage instead.

The [Desktop builds workflow](../.github/workflows/desktop.yml) builds on Windows and Linux for `main` and for pull requests that change what the app carries, and saves the installers and update metadata as workflow artifacts.
On a pull request, Windows runs the unpacked app instead of building its installer, unless the pull request changes how the app is packaged.
A `v*` tag builds them in [Publish release](../.github/workflows/release.yml) instead, which publishes them with the Mac app.
It runs the smoke check on what a listener gets: the app that the Windows installer installs, and the AppImage in extract-and-run mode.
It does not publish a GitHub release.
Windows builds, released ones included, are unsigned; a signed Windows release needs the maintainer's signing certificate configured through electron-builder's `CSC_LINK` and `CSC_KEY_PASSWORD`.

On a Mac, `node pack.mjs --dir --sign --no-notarize` leaves a signed QA app in `release/qa.noindex/<version>/` without submitting it to Apple.
`npm run release` builds a signed, notarized app, ZIP and DMG, verifies the exact files, and records a release manifest in `release/`.
Formal builds require a clean checkout and a working Apple Music helper.
The helper's compiler errors stop the release instead of silently reducing playback to previews.
The build's command helper shows progress and allowlisted failure codes without echoing command arguments or captured output.
Keep raw tool diagnostics private if a failed step needs further investigation.

- The app carries the core exactly as the npm package ships it: `npm pack` decides the files, and `npm ci --omit=dev` adds their dependencies.
- Signing needs the Developer ID Application certificate in the login keychain.
  Notarization signs in with an App Store Connect API key when one is set up (see Updates below).
  Without a key, it uses the Keychain profile named by `MOONDOG_NOTARY_PROFILE`, then `APPLE_NOTARY_PROFILE`, then `mac-mini-notary`.
  To configure a profile on another machine, run `xcrun notarytool store-credentials mac-mini-notary --team-id <your team ID>` and enter the Apple ID and app-specific password at the secure prompts.
  `MOONDOG_SIGNING_IDENTITY` selects a different certificate.
  Keep passwords in Keychain; profile names and environment variables contain no password.
- The app records its source commit, version, build number and signing team inside the signed bundle.
  Publication verifies that record, both apps inside the ZIP and DMG, their signatures and notarization tickets, and every update checksum.
- Interrupted notarization resumes the recorded submission in `release/.state/<version>/`.
  Keep that directory and its original artifacts until the release finishes.
  Rerun the same command from the same commit; changed artifacts are rejected instead of submitted again.
- Opened from the Dock or Finder on macOS, the app has a minimal `PATH`, so the core gets the `PATH` of a login shell, as in a terminal.
  Programs such as `codex`, which web research can use, keep working.
  Windows and Linux inherit the desktop session's environment.
- The packaged core has no npm update notice, because the app updates as a whole.

## Updates

The packaged app updates itself from this repository's GitHub releases (`updates.mjs`, with electron-updater).

- It checks at launch and every six hours, and downloads nothing until you ask.
  Settings › About chooses the channel: Beta also takes releases marked as prereleases, Stable only the others.
  Until you choose, a beta version follows Beta and a stable one Stable; the choice is kept in `updates.json` beside the window's place.
  A change of channel takes back a build offered from the other one, unless it is already downloading, and checks again.
  It never goes back to an older version, so moving from Beta to Stable waits for a stable release newer than the installed beta.
- Settings › About › Check for Updates checks at once and answers in the sheet, with a button that downloads and installs a newer build.
- A newer build shows at the top right, before Settings, as a small solid button whose tooltip names the version.
  A click downloads it, the ring around the button fills as it arrives, and Moondog restarts into the new version when the download ends.
  A failed download leaves the installed app as it is and the button in place, so another click tries again.
- Moondog › Check for Updates… checks at once; with a newer build offered the item reads Download and Install Update, and once one is downloaded, Restart to Update.
- The check reads the release list and sends nothing about the listener.
  A failed check or download leaves the installed app as it is, and the next check tries again.
- macOS installs only a build signed by the same Developer ID team.
  Windows installs the NSIS update, and Linux replaces the AppImage; both then open the new version.
  Each download must match the SHA-512 checksum in that platform's update metadata.
- Updating replaces the app only. Profile, history, conversations and sign-ins stay where they are.
- Before starting the installer, Moondog stops its old core and waits for it to exit.
  A failure to stop it leaves the downloaded update available for another explicit attempt.
  On Linux the new version starts only after the old app has exited, so it never finds the old one still running.

Notarization signs in with an App Store Connect API key when one is set up, and with the `mac-mini-notary` Keychain profile otherwise.
The key needs no Keychain item and no app-specific password, and it works the same in a remote session; it lasts until it is revoked.
To set it up once:

1. In App Store Connect › Users and Access › Integrations › App Store Connect API, make a team key with the Developer role, and download its `.p8` file (Apple offers it only once).
2. Put the file in `~/.config/apple-notary/` and run `chmod 600` on it.
3. Write `~/.config/apple-notary/api-key.json` as `{ "key": "/Users/<you>/.config/apple-notary/AuthKey_<KEY ID>.p8", "keyId": "<KEY ID>", "issuer": "<Issuer ID>" }`; the issuer ID is shown above the keys.

`MOONDOG_NOTARY_KEY`, `MOONDOG_NOTARY_KEY_ID` and `MOONDOG_NOTARY_ISSUER` override the file.
The build says which of the two it notarizes with.

To publish an update:

1. Bump the version at the repository root (`package.json` and `package-lock.json`), commit and push it.
   The app compares versions, so a build with an unchanged version never reaches anyone.
2. Push the tag, `v` and the version.
   `Publish release` checks it, publishes or verifies the npm version, and prepares a GitHub draft.
   A beta version publishes on its own; a stable version first waits for the owner's approval in the `release-approval` environment.
   The desktop updater continues to see the previous complete release while the draft is prepared.
3. The same run builds all three platforms at once, each as a workflow artifact.
   `Build, sign and notarize the Mac app` keeps the ZIP, blockmap, DMG, release manifest and `latest-mac.yml`.
   `Build the windows x64 app` and `Build the linux x64 app` start right after the checks, unsigned; each runs the smoke check on what a listener gets, the installed app or the AppImage, and keeps the installer, its blockmap (Windows only; the AppImage carries its own) and `latest.yml` or `latest-linux.yml`.
4. `Upload and publish the release` waits for all three builds.
   It verifies the Mac artifacts again, checks that each Windows and Linux update file describes exactly the installer beside it, uploads every installer, ZIP, DMG, blockmap and the manifest together, and every platform's update metadata last.
   Then it publishes the complete release and rebuilds the project page once.
   If a build fails, nothing is on the draft yet: use Re-run failed jobs, which rebuilds only that platform and then uploads.
   If the upload fails, rerun only that job: it takes the same built bytes, reuses what is already on the draft, and rejects different bytes under a name already there.
   CI smoke checks do not establish a manually tested desktop release.

The runner signs with secrets in the `mac-signing` environment, which only `v*` tags can use.
`MAC_CERT_P12` is the Developer ID Application certificate and its private key as a base64 `.p12`, and `MAC_CERT_PASSWORD` is its password.
`MAC_NOTARY_KEY` is the text of the App Store Connect API key's `.p8` file, and `MAC_NOTARY_KEY_ID` and `MAC_NOTARY_ISSUER` are its key ID and issuer ID.

To publish from a Mac instead, cancel the workflow's Mac build and upload jobs first, then in a clean worktree at the tag run `npm ci` at the root and here, and `npm run publish-app`.
It builds and verifies the artifacts, waits up to an hour for the npm version and the draft, then uploads and publishes as the upload job does.
To include Windows and Linux, download the run's `release-windows-x64` and `release-linux-x64` artifacts into one folder outside the checkout and add `-- --platforms <folder>`; without it the release has the Mac app only.

These hold for both ways:

- `--skip-build` requires the recorded build manifest and verifies its artifacts again.
- `--create` prepares a missing draft; it does not bypass npm or artifact verification.
- Existing remote assets with identical hashes are reused.
- An upload that GitHub answers with 408 or a 5xx, or that times out on the way, is tried up to three times in all, 30 and 60 seconds apart.
- Each upload has a time limit sized to its file (a slow line, shared by the big files uploading at once, between ten minutes and an hour), so one that stalls without breaking is given up and tried again.
- Different bytes under the same filename are rejected; release a new version instead of overwriting a published build.

If publication tooling needs a fix after a version is tagged, keep its original artifacts and manifest.
From a clean checkout of the repaired tooling at the same package version, place those files in `app/release/` and run `node publish.mjs --skip-build --from-tag vX.Y.Z` from `app/`.
This mode never rebuilds the app and binds the artifacts, embedded source, build number and npm commit to the original local and remote tag.
Use `--verify-only --from-tag vX.Y.Z` to perform those checks without uploading.
Never move the tag or replace the version's artifacts.

To try an update before publishing it, build two versions with `node pack.mjs --sign --no-notarize` (signed, not notarized), serve the newer one's zip, `.blockmap` and `latest-mac.yml` over HTTP, and start the older app from a terminal with `MOONDOG_UPDATE_FEED=http://127.0.0.1:8765`.
Set `MOONDOG_CONFIG_HOME`, `MOONDOG_STATE_HOME` and `MOONDOG_APP_USER_DATA` to empty absolute folders too, so the test app never opens your own profile or window preferences.
Give both disposable bundles a unique matching bundle ID and a unique `updaterCacheDirName`, then sign each bundle.
Squirrel's caches and installer job belong to the bundle ID; `MOONDOG_APP_USER_DATA` alone does not isolate them.
With that feed, a click on Update downloads the newer build, installs it and quits without restarting, because a restarted app would have none of these settings and would open your own profile; start it again from the terminal with the same settings.
Also verify the normal published restart path: the old core must exit before the installer can launch the new app.
Extract test copies into a folder whose name ends in `.noindex`, so Spotlight doesn't offer them.

## Not yet

- The terminal plays Apple Music previews; only the macOS window plays whole songs.
- Builds from before the updater have none: install the first build with it by hand, as before.
- Mac builds target Apple silicon; Windows and Linux builds target x64.
- The Windows desktop does not require Node.js or npm at runtime.
  The terminal's shell launcher and `moondog update` remain supported on macOS and Linux.
- Optional Codex web research on Windows needs `codex.exe` on PATH or a native executable selected by `MOONDOG_CODEX_BIN`.
  The npm `codex.cmd` wrapper is not launched by that integration.
