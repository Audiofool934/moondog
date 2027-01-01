# Public source status

Updated 2026-12-03.

The canonical repository is [Audiofool934/moondog](https://github.com/Audiofool934/moondog).
The source is open under the [Apache License 2.0](../LICENSE), selected by the owner on 2026-10-06.
Contribution information is in [CONTRIBUTING.md](../CONTRIBUTING.md).

## Distribution

Moondog is distributed as a signed and notarized Mac app for Apple silicon, as a Windows x64 installer and a Linux x64 AppImage, as the npm package for macOS or Linux on Node.js 22.19.0 or newer, and as a source checkout with locked npm dependencies.
The source version is `0.4.0-beta.17`.
`@audiofool/moondog` is the public npm package name, and stable releases use the `latest` channel.
Version 0.1.0 predates the updater, so its installs need a one-time manual upgrade; see [updates and maintainer setup](UPDATES.md).
A `v` tag publishes through npm trusted publishing with provenance. A prerelease tag publishes on its own; a stable tag waits for the owner's approval in the `release-approval` environment.
The tagged release workflow runs the clean-source check before OIDC publication.
It prepares a draft GitHub release; verified Mac artifacts must be uploaded before that release becomes public.
The project page offers the newest stable Mac download; Windows and Linux use their newest beta until they have a stable release.

The desktop app has native build targets in [`app/`](../app/README.md): Mac DMG and zip for Apple silicon, a Windows x64 installer, and a Linux x64 AppImage.
Mac releases retain the Developer ID signing and Apple notarization workflow.
The desktop workflow builds and checks the Windows and Linux packages on their own operating systems for each change, and keeps those files as CI artifacts only.
The tagged release workflow builds them again and adds them to the GitHub release beside the Mac files.
The [project page](https://moondog.audiofool.ai) offers each platform's download only after its file exists on a GitHub release.
The Windows installer first shipped on 0.3.0-beta.16 as a test build; it is not code-signed yet.
Full Apple Music songs and Music app control remain macOS-only; Windows and Linux offer previews and Spotify playback.

## Source boundary

The public history starts with a new Git history that excludes internal planning documents, imported data, local databases, credentials, generated runs, and private verification output.
`npm run verify:release-tree` checks the tracked tree and every blob reachable from branches, tags, and remotes against a path allowlist and content markers such as user paths, keys, and tokens.
A pull request's run on GitHub reads only that pull request's history and its base branch, so another branch's unmerged work can't fail it.
A push to `main`, a release and a run by hand read every branch, tag and remote.
This is a bounded publication check, not a security audit.

## Checks

`npm run verify` runs the release-tree check, lint, contract validation, the demo check, the documentation link check, the installed-package check, and the full test suite.
`npm run verify:clean-source` rebuilds an isolated source copy, installs the lockfile, and runs `npm run verify` there.
A push to `main` runs that clean-source check on Node 24, and a release runs it on Node 22.19.0 and Node 24.
A pull request runs the same rules and tests from its checkout, on Linux with Node 22.19.0 and on macOS with Node 24.
Use [GitHub Actions](https://github.com/Audiofool934/moondog/actions/workflows/ci.yml) for the hosted status of a published commit.
A local pass is not evidence of a successful hosted run.

## Limits

The README terminal images show real output with fictional listening history, not a personal account or a live service.
Local checks do not establish live provider availability, native-terminal behavior on every platform, recommendation quality, or newcomer usability.
The [roadmap](ROADMAP.md) lists the human evaluation and first-run work still to be done.
