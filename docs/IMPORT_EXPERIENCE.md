# Listening-data import experience

The import journey should help a listener bring useful evidence into Moondog, understand what arrived, and return when more history becomes available.
It starts before the listener has a file and ends with an inspectable listening profile in the same session, in the terminal or the desktop app.

## Product direction: bring music from the services people use

Import is a user-facing product journey, and broad music-service coverage is an active product priority.
The target service set includes Spotify, Apple Music, YouTube Music, QQ Music and NetEase Music, with room for additional services.
This target list describes the direction; the implemented paths below describe what listeners can use today.

Start with the service name the listener recognizes, then explain what they can bring and how to bring it.
File formats, account setup and provider-specific requirements belong in the relevant step, after the listener understands the outcome.
Manual developer-app setup is a limitation of the current Spotify connection path, not the desired experience for ordinary listeners.

Keep two user goals across services:

- **Quick start:** build an initial profile from the easiest useful data available, such as favorite songs, playlists, a library snapshot or recent listening.
- **Add past listening:** bring older listening records where a verified export or authorized connection provides them.

A service does not need complete historical access before its useful library or playlist import can ship.
Label those imports by what they actually contain, and keep favorites, playlist membership, aggregate play counts and timestamped listening events distinct.
Missing timestamps or played duration remain unknown; a collection of songs does not become a fabricated play history.

## Acceptance for each service

- A listener can find their service and understand which data is supported before signing in or requesting a download.
- Each guide identifies the exact official website or app path, the data to select, any waiting or notification step, where the resulting file is saved and how to return to Moondog.
- The guide follows the provider's actual acquisition flow; some services may require an app or a support request instead of an export website.
- Every selectable import route has a verified path from source data through preview, explicit confirmation and cumulative-profile review.
- A guide-only route is clearly labeled before the listener spends time requesting data, and does not imply that its files can already be imported.
- A failed or unsupported import explains what happened and offers the next usable action while retaining the listener's input.
- Multiple services contribute to the same local profile, with source coverage and uncertain track matches kept visible.
- Keyboard navigation, narrow terminals and returning from the export website work throughout the journey.

## Expansion sequence

YouTube Music, QQ Music, NetEase Music and Last.fm are shipped; the coverage below describes them.
The next step is to extend historical coverage as actual provider exports become available, including the Apple privacy archive path currently limited to guidance.
A personal-information copy request alone does not establish that complete listening history will be supplied.

For each new service, ship a usable end-to-end import slice and update its visible support description together.

## Implemented service coverage

`/import` starts with **Spotify**, **Apple Music**, **YouTube Music**, **Last.fm**, **QQ Music** and **NetEase Music**, plus Other sources for ListenBrainz.
Spotify and Apple retain the paths described below.
YouTube Music offers saved-library and past-listening entrypoints with a Google Takeout request/download guide.
Its importer accepts the original ZIP or extracted music-library-songs CSV and watch-history JSON.
Library songs become saved-library evidence; only recognizable YouTube Music watched records become listening events, with no inferred duration or artist from a channel name.
Current action-title recognition covers English and Chinese; other actions, ordinary YouTube viewing and incomplete rows are skipped with a visible count.
General YouTube playlist exports, uploaded audio and HTML history are outside this slice.
ZIP parsing reads a bounded private snapshot, selects only supported music members and removes the temporary snapshot after inspection.

QQ Music and NetEase Music offer a working public-playlist share-link import, including a bounded official-host redirect path for share links.
Their guides state that complete account listening-history import is unavailable.
The preview names the playlist, shows sample songs and available/total coverage, and identifies it as a selected collection rather than listening or proof of ownership.
No credentials, cookies, creator profiles, comments or audio are persisted.
The public website metadata responses are compatibility adapters rather than a guaranteed public developer API, so network, private-playlist and format failures leave the input available for recovery.
The current QQ and NetEase responses were checked live against public playlists; Takeout parsing was validated against official schemas and synthetic fixtures rather than a private user export.

Last.fm reads a listener's public scrobbles and loved tracks by username, with no sign-in.

The YouTube Music, QQ Music and NetEase paths retain the inspected bundle, require confirmation, commit into the shared private subject and open the cumulative profile in the same session.
Repeated identical imports are idempotent, and overlapping YouTube observations use stable provider/video/time fingerprints across ZIP and extracted files.
Snapshots add observations without claiming to synchronize removed playlist entries.
`/library import <link>` and the desktop app's library copy a Spotify, Apple Music, NetEase Music or QQ Music playlist into the library; a playlist the listener made on Spotify also shapes their taste, and any other one only when they say so.
When the full list cannot be verified, both clients identify how many songs they could read.
They show the source total when it is known.
To update an imported copy, choose **Refresh from link** in the desktop Library or run `/library refresh` in the terminal.
Both show how many songs the update will add or remove before you confirm.
A full read follows the source order and keeps tracks made in Moondog.
A partial read can add songs and keeps all existing entries in place.
Refresh changes only the local playlist. The original profile evidence stays as imported.
Collection evidence and profile summaries carry their real source labels; Spotify-specific counters remain specific to Spotify.

## Getting started and adding history

Each service page describes the data it can actually supply and the available next action.
The home action and command palette open that same guide.
An unfinished conversation draft remains available after leaving the guide.

Spotify quick start reads the listener's library and up to 50 recent plays, and previews both before saving.
The library covers saved songs and albums, followed artists, the listener's own playlists, and Spotify's top artists and tracks for the last four weeks, six months and about a year.
Followed playlists made by someone else are left out, and a playlist that cannot be read is skipped and counted rather than failing the import.
It needs a Spotify connection, but no model or downloaded history archive.
The connection step uses Moondog's standard Spotify sign-in, so one consent covers both import and listening control and a later connect never narrows it.
An older sign-in that only allowed recent plays can still import them; the guide offers a reconnect to add the library.
Each library read is a complete snapshot: the newest one replaces older reads in the profile, so unsaved songs and unfollowed artists drop out after a re-sync.
Neither part includes actual played duration, and recent plays do not reconstruct older listening.
Empty results, expired authorization, app access denial, and quota failures keep the archive path available.
Repeated recent imports use the existing event fingerprints and do not duplicate the same recent observations.

This release uses a configured Spotify client ID rather than a shared public app.
The guide explains the one-time developer-app setup, opens Spotify Dashboard, and accepts the public Client ID in the TUI.
No client secret is requested.
Spotify currently limits new development apps to five allowlisted users and requires Premium for the app owner.
These platform prerequisites remain visible; the guide does not promise universal one-click connection.

Add past listening history supports an existing ZIP, a data-request guide, and a waiting screen that links back to Quick start.
The Spotify guide displays `https://www.spotify.com/account/privacy/` and opens that site from a dedicated action.
It directs the listener to Download your data and Extended Streaming History, explains the email confirmation and download, and returns them to `/import > Spotify > Add past listening history`.
Downloads normally go to the browser's Downloads folder or the location chosen by the listener.
Account Data contains past-year history and supported profile observations; Extended Streaming History provides longer coverage and more playback details.
Spotify prepares the archive asynchronously, so requesting it is separate from importing it.
Both routes open the cumulative Profile immediately after saving and preserve prior listening and explicit corrections.
Recent API observations and archive streams can overlap; their different timestamp semantics do not support a blanket cross-format deduplication claim.

Apple Music quick start uses Music on Mac's File > Library > Export Library to produce a local XML.
The same preview and confirmation flow imports the exact retained snapshot, rebuilds its shared Apple projection, and opens the cumulative Profile in the current terminal.
Favorites, ratings and aggregate play counts remain library observations; the importer creates no fabricated listening events.
An identical XML is an idempotent import, and an existing Spotify profile keeps its local subject and listening events.
If rebuilding the projection fails after the library was saved, the receipt is retained and `/reload` retries that rebuild.

The Apple past-history guide displays and opens `https://privacy.apple.com/`.
It explains Request a copy of your data, Apple Media Services information, the ready notification, downloading from Data & Privacy within 14 days, and locating the saved files.
It explicitly states that Apple privacy archive import is not implemented and offers the working XML route instead.
Opening either website does not submit a request, download a file, or import data automatically.
If browser opening fails, the guide keeps its place and displays the exact URL for manual use.

The file step accepts Spotify ZIP, Apple Music library XML, YouTube Music Takeout ZIP/CSV/JSON and ListenBrainz JSON formats.
For a ZIP or JSON file chosen in the desktop or dropped into the terminal, the contents identify the source even if the listener has renamed the file.
A ZIP containing both Spotify and YouTube Music history prompts the listener to import the original exports separately.
QQ Music and NetEase use the same preview/confirmation journey with a share-link input.
It uses Pi's editor and path completion, accepts pasted or dragged local paths, and retains the input when a file cannot be read.
Extracted Spotify folders or individual Spotify JSON files receive guidance to use the original ZIP.
ListenBrainz remains available under Other sources.

Inspection shows the source, file name, record and track counts, listening dates, supplied played durations, and other supported music observations.
The dates describe listening retained in the selected file, not when the file was imported or how current the listener's complete profile is.
The preview also compares the inspected data with the listener's saved history.
No listening records are added until the listener chooses **Import into my profile**.
The host commits the same parsed bundle that was inspected, without reading a changed source file again.

The process names the actual reading, saving, and profile-refresh stages without invented percentages.
The listener can stop a file read, return to the file step, or leave the guide before saving.
Once confirmed, the save finishes even if the listener quits.

The desktop conversation and the terminal show what each import changed before the cumulative listening profile.
Their receipt reports newly stored records, duplicates, and reconciled overlaps, including the duplicate count on a repeated file.
For dated listening history, the receipt gives the UTC listening dates separately from the date of import.
When the store recognizes a previously saved archive, its receipt also shows the date on the first import record.
Older versions recorded that date when the file was prepared for import.
New imports record the save date.
An Apple Music library XML is a collection snapshot and supplies no listening date range.
Newly stored records are not presented as an equal increase in effective plays, because a richer record can replace an overlapping observation.
When overlaps are reconciled, the receipt separates newly stored records from the actual change in the profile's play count, including an unchanged or reduced count.
A previously imported history archive can still contribute new collection evidence; the receipt reports that evidence instead of claiming nothing changed.
The receipt is kept before profile refresh, so a display failure cannot conceal a successful import.
The cumulative profile then opens immediately for evidence inspection and Like, Avoid, or retraction.
Repeated imports preserve existing history and explicit corrections.

## Revisit an import

Open **Import history** on the desktop Taste page or run `/sources` in the terminal, including after a restart.
Listening archive receipts keep the file's listening span, the confirmation time, records with a known played duration, and the net change in effective plays.
Repeat confirmations have their own receipts.
Confirming a Spotify quick import saves the recent plays, optional library observations, and one receipt in the same transaction.
An automatic recent-play sync updates listening coverage separately.
For archives saved before receipts were introduced, Moondog shows the retained batch totals and first recorded date.
The old database did not record the net effect of each save.
An Apple Music XML entry represents one retained snapshot and shows the source export date, track count, and first save time when known.
The source tool can read a page of receipts when the listener asks what an import changed.

## Compare before saving

The desktop and the terminal show how the import would change the saved play count.
They also show how many source records are new or already saved, which overlaps Moondog can reconcile, and whether the saved listening dates would extend earlier or later.
The count of newly covered UTC days includes gaps inside the existing date range.
For example, two new Spotify records can add one play when a more detailed record replaces a play from an earlier export.
Collection observations, such as a followed artist or a loved track, have their own count.
A repeat preview identifies a known archive and shows its first recorded import date when available.
If the reader now recognizes additional data in that archive, the preview shows what it can add.

The comparison uses a private snapshot and releases the saved database before the listener decides.
For histories that exceed the comparison limit, the preview shows the overlap it could check and leaves the final play count to the save.
If the reader can inspect the source but cannot calculate its effect, the preview says so.
The receipt gives the actual result, including any changes another client saved while the preview was open.

For Apple Music XML, a repeat refers to the same collection snapshot.
For a different export of the same library, the preview shows the observation date and song count for each snapshot when available.

## Cancel a file preview

While a local file opens, press Stop on desktop or Escape in the terminal to stop the read.
Dropping another file on the desktop replaces the pending preview.
Spotify and YouTube Music ZIP progress counts the supported members that have been read.
Only the file you confirm is saved.
A confirmed save finishes before the listening room quits.
If refreshing the profile then fails, the receipt still reports the save.

## Next slice: keep listening

Large-file optimization should follow measurements of representative archives.

The return path should make the next useful step obvious: inspect an unexpected profile reading, correct one preference, or explore a grounded listening plan.
Later history can then add evidence to the same profile and improve the next listening session.
Broader service support follows the expansion sequence above.
Once a listener has history and a Spotify connection, the room collects recent Spotify plays by itself when it opens and every 30 minutes while it runs, and rebuilds an overtaken saved reading on a slow cadence; see the [terminal guide](TERMINAL_GUIDE.md).
Per-import undo remains a separate product decision rather than an implied promise of the first-import guide.

## Source guidance

Spotify documents its download entry on the [account privacy page](https://support.spotify.com/us/article/data-rights-and-privacy-settings/) and the difference between [Account Data and Extended Streaming History](https://support.spotify.com/us/article/understanding-your-data/).
Apple documents [exporting library information as XML on Mac](https://support.apple.com/guide/music/mus27cd5060f/mac).
Current commands and format limits are described in the [terminal guide](TERMINAL_GUIDE.md#import-and-inspect-listening-history).
