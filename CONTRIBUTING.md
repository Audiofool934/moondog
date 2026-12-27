# Contributing to Moondog

Moondog welcomes changes that make the personal music loop more useful, understandable, private, and reproducible.

The project favors complete listener outcomes over isolated feature volume.
A strong contribution identifies the user path, preserves evidence boundaries, and includes the smallest proof that the outcome works.

## License and contributions

Moondog is open source under the [Apache License 2.0](LICENSE).
The canonical repository is [Audiofool934/moondog](https://github.com/Audiofool934/moondog), and contributions arrive there as pull requests.
Unless you state otherwise, a contribution you submit is licensed under the Apache License 2.0, as section 5 of the license describes.
There is no separate contributor agreement.

## Run and verify

```bash
npm ci --ignore-scripts
npm start          # the listening room
npm run demo       # the zero-auth product loop
npm run lint       # names nothing defines or imports; `npm test` runs it first
npm run verify:rules  # what CI checks besides the tests, in under a minute
npm run verify     # the complete public gate
```

The desktop app and the project page have their own dependencies: see [`app/`](app/README.md) and [`site/`](site/README.md).
To try changes without touching your own profile, point Moondog at empty folders with absolute `MOONDOG_STATE_HOME` and `MOONDOG_CONFIG_HOME` paths.

## Protect private listener data

Tests, bug reports, fixtures, screenshots, terminal output, commits, and pull requests must not include:

- Spotify Account Data or Extended Streaming History exports.
- Apple Music Library XML from a real listener.
- Personal Tasteprints, review packets, or recommendation comments.
- Local profile databases, resolution caches, or generated run artifacts.
- OAuth credentials, provider tokens, client secrets, or authorization URLs containing credentials.
- Real user-directory paths, private-network addresses, device identifiers, or unsanitized logs.

Use synthetic fixtures under `tests/fixtures/` and fictional names in documentation.
Keep private experiments and generated evaluations under ignored paths such as `runs/`, `outputs/`, and `data/private/`.

If a failure can only be reproduced with private data, reduce it to a synthetic fixture or describe the behavior without publishing the source material.

## Pull requests

Describe the listener outcome, the behavior before and after, and how you verified it.
Keep unrelated work out of the change.
The [pull request template](.github/PULL_REQUEST_TEMPLATE.md) lists the rest.
