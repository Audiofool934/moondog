import path from "node:path";

const allowedUserPathPlaceholders = new Set([
  "example",
  "private",
  "synthetic",
]);

const userPathPatterns = [
  {
    label: "macOS user path",
    pattern: /(?:file:\/\/)?\/Users\/([A-Za-z0-9._-]+)\//gu,
  },
  {
    label: "Linux user path",
    pattern: /(?:file:\/\/)?\/home\/([A-Za-z0-9._-]+)\//gu,
  },
  {
    label: "Windows user path",
    pattern: /[A-Za-z]:\\Users\\([^\\\s]+)\\/giu,
  },
];

const exactContentPatterns = [
  {
    label: "private key",
    pattern: new RegExp(
      ["-----BEGIN ", "(?:RSA |EC |OPENSSH )?", "PRIVATE KEY-----"].join(""),
      "u",
    ),
  },
  {
    label: "GitHub access token",
    pattern: new RegExp(["gh", "[pousr]", "_", "[A-Za-z0-9]{20,}"].join(""), "u"),
  },
  {
    label: "GitHub fine-grained access token",
    pattern: new RegExp(["github", "_pat_", "[A-Za-z0-9_]{20,}"].join(""), "u"),
  },
  {
    label: "OpenAI API key",
    pattern: new RegExp(["sk", "-", "[A-Za-z0-9_-]{20,}"].join(""), "u"),
  },
  {
    label: "AWS access key",
    pattern: new RegExp(["(?:AK", "IA|AS", "IA)", "[0-9A-Z]{16}"].join(""), "u"),
  },
  {
    label: "Google API key",
    pattern: new RegExp(["AI", "za", "[A-Za-z0-9_-]{35}"].join(""), "u"),
  },
  {
    label: "Google OAuth access token",
    pattern: new RegExp(["ya", "29\\.", "[A-Za-z0-9._-]{20,}"].join(""), "u"),
  },
  {
    label: "npm access token",
    pattern: new RegExp(["npm", "_", "[A-Za-z0-9]{20,}"].join(""), "u"),
  },
  {
    label: "credential-bearing URL",
    pattern: /https?:\/\/[^/@\s:]+:[^/@\s]+@/iu,
  },
  {
    label: "personal Spotify export name",
    pattern: new RegExp(["my", "spotify", "data"].join("_"), "iu"),
  },
  {
    label: "private IPv4 address",
    pattern:
      /\b(?:10\.(?:[0-9]{1,3}\.){2}[0-9]{1,3}|192\.168\.[0-9]{1,3}\.[0-9]{1,3}|172\.(?:1[6-9]|2[0-9]|3[01])\.[0-9]{1,3}\.[0-9]{1,3})\b/u,
  },
];

const exactAllowedPaths = new Set([
  ".env.example",
  ".gitignore",
  ".oxlintrc.json",
  "AGENTS.md",
  "CONTRIBUTING.md",
  "LICENSE",
  "NOTICE",
  "README.md",
  // The Stability AI Community License, whose attribution terms the NOTICE file follows.
  "licenses/stability-ai-community-license.md",
  // The MIT license of the DAWN SDK, whose renderer is bundled in src/integrations/score/vendor.
  "licenses/dawn-sdk-mit.md",
  "package-lock.json",
  "package.json",
  // The showcase was removed, but its page stays in the public history the release check scans.
  "showcase/index.html",
  "tests/fixtures/apple-music-library/minimal.xml",
]);

const allowedPathPrefixes = [
  ".github/",
  "app/",
  "assets/",
  "contracts/",
  "docs/",
  "gateway/",
  "mobile/",
  "scripts/",
  "site/",
  "src/",
  "tests/",
];

const forbiddenExtensions = new Set([
  ".db",
  ".env",
  ".key",
  ".log",
  ".musiclibrary",
  ".p8",
  ".p12",
  ".pem",
  ".sqlite",
  ".sqlite3",
  ".temp",
  ".tgz",
  ".tmp",
  ".xml",
  ".zip",
]);

const forbiddenBasenames = new Set([
  ".ds_store",
  ".npmrc",
  ".spotify_pkce.json",
  ".spotify_token.json",
  "auth-profiles.json",
  "auth.json",
  "credentials.json",
  "endpoints.json",
  "secrets.json",
]);

// Raised when the project page (site/) arrived: main was at 346 entries and 14.9 MiB.
// Raised again on 2026-10-29 for local music generation, its taste compiler and their tests: main was at 448.
// Raised again on 2026-11-04 for the library, its playlist import and the sidebar's views: main was at 480.
// Model roles (vision, web search, audio later) and their tests add three more entries within it.
// The window's taste page and its record add three more files under the same ceiling.
// The Windows and Linux desktop adds twelve more (2026-11-08): 505 entries, still under it.
// Raised on 2026-11-14 for Moondog's own model and its gateway (gateway/): main was at 509, and the
// thirteen new files pass 520.
// Raised on 2026-11-22 for the film's sources (site/film/): main was at 556, and the film's ten files
// pass 560.
// The ceilings still catch bulk accidents such as a data dump or a build folder.
// The public catalog reader and its native and JavaScript checks add four source files.
// The local import worker and its regression test add two files.
// The shared Taste window label is used by both clients and the offline exports.
// The NetEase adapter tracks each accepted queue entry in its own module.
// The profile track chooser and saved draft share one helper.
// The window and terminal share the Library draft location.
// The desktop keeps each conversation's unsent photos in one window-local module.
// The desktop players share the recording selection for Keep.
// Learned practices add their guide beside the listening-room stack.
// The Library's listening room adds its scene rules, and the music map its two modules.
// Original Library artwork and the album browser.
const libraryArtwork = [
  "app/renderer/divider.webp",
  "app/renderer/note.webp",
  "app/renderer/patina.webp",
];
const albumBrowserFiles = ["app/renderer/albums.mjs", "app/renderer/albums.css", "app/check-albums.mjs"];
// Moving with the music adds the helper's listening, the window's motion and its test.
const motionFiles = ["app/native/listen.swift", "app/renderer/music-motion.mjs", "tests/runtime/app-music-motion.test.mjs"];
// The engraved record adds its drawing and the test that it keeps to the logo's shapes.
const engravingFiles = ["app/renderer/engraving.mjs", "app/renderer/scenes.mjs", "app/renderer/full-window.mjs", "app/renderer/up-next.mjs", "app/renderer/poster.mjs", "app/renderer/song-land.mjs", "app/renderer/moon.mjs", "tests/runtime/app-poster.test.mjs", "tests/runtime/app-song-land.test.mjs", "tests/runtime/app-moon.test.mjs", "tests/core/logo-plate.test.mjs"];
// The listening evaluation adds its guide, two scripts, the session and visit runners, the simulated host and their tests.
const listeningEvaluationFiles = [
  "docs/LISTENING_EVAL.md",
  "scripts/eval-listening.mjs",
  "scripts/report-listening.mjs",
  "src/evaluation/listening-host.mjs",
  "src/evaluation/listening-relationship.mjs",
  "src/evaluation/listening-session.mjs",
  "tests/runtime/listening-relationship.test.mjs",
  "tests/runtime/listening-session.test.mjs",
];
// The listener's own music files: the folder reader, its index, their playback beside a service's songs, and their tests.
const localMusicFiles = [
  "src/core/song-relay.mjs",
  "app/renderer/drops.mjs",
  "src/integrations/local-music/cue-sheet.mjs",
  "src/integrations/local-music/index-store.mjs",
  "src/integrations/local-music/local-listening.mjs",
  "src/integrations/local-music/local-music.mjs",
  "src/integrations/local-music/media-request.mjs",
  "src/integrations/local-music/playable-file.mjs",
  "src/integrations/local-music/playlist-file.mjs",
  "src/integrations/local-music/read-tags.mjs",
  "src/integrations/local-music/sound-of-file.mjs",
  "src/integrations/local-music/wave-part.mjs",
  "tests/core/song-relay.test.mjs",
  "tests/importers/local-listening.test.mjs",
  "tests/importers/local-music.test.mjs",
  "tests/importers/playlist-file.test.mjs",
];
// Finding the listener's own files by sound: the shared checked download, the model's graphs without weights, and its parts.
const soundAnalysisFiles = [
  "docs/SOUND_ANALYSIS.md",
  "scripts/export-sound-model.py",
  "src/integrations/sound-analysis/clap2-xxs/audio.onnx",
  "src/integrations/sound-analysis/clap2-xxs/text.onnx",
  "src/integrations/sound-analysis/engine-worker.mjs",
  "src/integrations/sound-analysis/engine.mjs",
  "src/integrations/sound-analysis/excerpts.mjs",
  "src/integrations/sound-analysis/features.mjs",
  "src/integrations/sound-analysis/models.mjs",
  "src/integrations/sound-analysis/sound-analysis.mjs",
  "src/integrations/sound-analysis/tokenizer.mjs",
  "src/integrations/verified-download.mjs",
  "tests/importers/sound-analysis.test.mjs",
];
export const maximumReleaseEntries = 638 + localMusicFiles.length + soundAnalysisFiles.length + libraryArtwork.length + albumBrowserFiles.length + motionFiles.length + engravingFiles.length + listeningEvaluationFiles.length;
export const maximumReleaseFileBytes = 5 * 1024 * 1024;
export const maximumReleaseTreeBytes = 20 * 1024 * 1024;

export const requiredReleasePaths = new Set([
  ...libraryArtwork,
  ...albumBrowserFiles,
  ".github/PULL_REQUEST_TEMPLATE.md",
  ".github/ISSUE_TEMPLATE/bug.yml",
  ".github/ISSUE_TEMPLATE/config.yml",
  ".github/ISSUE_TEMPLATE/product-idea.yml",
  ".github/workflows/ci.yml",
  ".gitignore",
  ".oxlintrc.json",
  "AGENTS.md",
  "CONTRIBUTING.md",
  "LICENSE",
  "NOTICE",
  "README.md",
  "licenses/stability-ai-community-license.md",
  "licenses/dawn-sdk-mit.md",
  "assets/brand/README.md",
  "assets/brand/moondog-app-icon.png",
  "assets/brand/moondog-logo.svg",
  "assets/brand/moondog-logo-small.svg",
  "assets/brand/moondog-lunar-record/EXPORT_MANIFEST.md",
  "assets/brand/moondog-lunar-record/moondog-key-visual-1x1.webp",
  "contracts/v1/definitions.schema.json",
  "contracts/v2/profile-evidence.schema.json",
  "docs/PRIVATE_TASTEPRINT.md",
  "docs/PRODUCT_CHARTER.md",
  "docs/PUBLIC_RELEASE_READINESS.md",
  "docs/ROADMAP.md",
  "docs/RUNTIME_SERVER.md",
  "docs/RUNTIME_SERVER_VISION.md",
  "package-lock.json",
  "package.json",
  "scripts/export-public-source.mjs",
  "scripts/moondog",
  "scripts/public-source-tree.mjs",
  "scripts/verify-clean-source.mjs",
  "scripts/verify-release-tree.mjs",
  "src/demo/fictional-spotify-history.mjs",
  "src/demo/moondog-demo.mjs",
  "src/integrations/spotify/extended-streaming-history.mjs",
  "src/profile/listener-corrections.mjs",
  "src/profile/local-music-data.mjs",
  "src/surfaces/cli/data-command.mjs",
  "src/surfaces/cli/profile-command.mjs",
  "tests/runtime/moondog-demo-history.test.mjs",
]);

export const requiredIgnoredPaths = [
  ".env",
  ".env.local",
  ".npmrc",
  ".spotify_pkce.json",
  ".spotify_token.json",
  "Library.xml",
  "auth-profiles.json",
  "auth.json",
  "data/imports/account-data.zip",
  "data/private/listening-history.json",
  "docs/DJ_CLAW_LINEAGE_AND_MIGRATION.md",
  "docs/DJ_CLAW_MIGRATION_MANIFEST.md",
  "docs/NEXT_PHASE_AGENT_DEVELOPMENT.md",
  "docs/NEXT_PHASE_PROFILE_FOUNDATION.md",
  "endpoints.json",
  "local.musiclibrary/Library.musicdb",
  "moondog.log",
  "outputs/tasteprint.html",
  "profile.db",
  "profile.sqlite",
  "profile.sqlite3",
  "app/signing.p8",
];

/**
 * The history to check, as arguments for git rev-list. GitHub's run for a pull request reads what the pull
 * request would put on its base branch and that branch itself, so another branch's unmerged work can't fail
 * it. Every other run, such as a release, a push to main or one by hand, reads every branch, tag and remote.
 */
export function historyRevisions(environment = process.env) {
  if (environment.GITHUB_EVENT_NAME !== "pull_request") return ["HEAD", "--branches", "--tags", "--remotes"];
  if (!environment.GITHUB_BASE_REF) throw new Error("A pull request's run does not name its base branch");
  return ["HEAD", `refs/remotes/origin/${environment.GITHUB_BASE_REF}`];
}

export function validateReleasePath(relativePath) {
  const issues = [];
  const normalized = relativePath.split(path.sep).join("/");
  const segments = normalized.split("/");
  const basename = segments.at(-1)?.toLocaleLowerCase("en-US") ?? "";
  const extension = path.posix.extname(normalized).toLocaleLowerCase("en-US");
  const privateEnvironmentFile = basename !== ".env.example" && (basename === ".env" || basename.startsWith(".env."));

  if (
    !normalized ||
    normalized.startsWith("/") ||
    normalized.includes("\0") ||
    segments.some((segment) => !segment || segment === "." || segment === "..")
  ) {
    issues.push("unsafe path");
  }
  if (
    !exactAllowedPaths.has(normalized) &&
    !allowedPathPrefixes.some((prefix) => normalized.startsWith(prefix))
  ) {
    issues.push("unexpected release-tree path");
  }
  if (
    !exactAllowedPaths.has(normalized) &&
    (privateEnvironmentFile || forbiddenBasenames.has(basename) || forbiddenExtensions.has(extension))
  ) {
    issues.push("private or generated file type");
  }
  return issues;
}

export function scanForbiddenContent(buffer) {
  const source = Buffer.isBuffer(buffer) ? buffer.toString("latin1") : String(buffer);
  const issues = [];

  for (const { label, pattern } of userPathPatterns) {
    pattern.lastIndex = 0;
    for (const match of source.matchAll(pattern)) {
      const username = match[1].toLocaleLowerCase("en-US");
      if (!allowedUserPathPlaceholders.has(username)) issues.push(label);
    }
  }
  for (const { label, pattern } of exactContentPatterns) {
    if (pattern.test(source)) issues.push(label);
  }
  return [...new Set(issues)];
}
