import assert from "node:assert/strict";
import test from "node:test";

import {
  AppleMusicCatalogError,
  createAppleMusicCatalog,
  createAppleMusicCatalogClient,
} from "../../src/integrations/apple-music/catalog.mjs";

function jsonResponse(value, status = 200) {
  return new Response(JSON.stringify(value), {
    status,
    headers: { "content-type": "application/json" },
  });
}

test("stopping a preview leaves a shared catalog read available and skips follow-up searches", async () => {
  for (const kind of ["track", "album"]) {
    const reading = Promise.withResolvers();
    const response = Promise.withResolvers();
    const requests = [];
    const client = createAppleMusicCatalogClient({ fetchImpl: async input => {
      requests.push(new URL(input).searchParams.get("entity"));
      reading.resolve();
      return response.promise;
    } });
    const catalog = createAppleMusicCatalog({ client });
    const stop = new AbortController();
    const song = { artist: "North Window", title: "Northern Relay" };
    const pending = kind === "track" ? catalog.findPreview(song, { signal: stop.signal })
      : catalog.findAlbumPreviews(song, { signal: stop.signal });
    await reading.promise;
    const shared = kind === "track" ? client.searchTracks("North Window Northern Relay") : client.searchAlbums("North Window Northern Relay");
    stop.abort();
    response.resolve(jsonResponse({ results: [] }));
    await assert.rejects(pending, { name: "AbortError" });
    assert.deepEqual(await shared, []);
    assert.deepEqual(requests, [kind === "track" ? "song" : "album"]);
  }
});

function artistResult(artistId, artistName, primaryGenreName) {
  return {
    wrapperType: "artist",
    artistId,
    artistName,
    primaryGenreName,
    artistLinkUrl: `https://music.apple.com/us/artist/${artistId}`,
  };
}

function releaseResult({
  artistId,
  collectionId,
  collectionName,
  releaseDate,
  trackCount = 1,
}) {
  return {
    wrapperType: "collection",
    collectionType: "Album",
    artistId,
    artistName: "刘森",
    collectionId,
    collectionName,
    releaseDate,
    trackCount,
    primaryGenreName: "Indie Rock",
    collectionViewUrl: `https://music.apple.com/us/album/${collectionId}`,
  };
}

function trackResult({
  trackId,
  trackName,
  artistName,
  collectionName,
  primaryGenreName = "Electronic",
}) {
  return {
    wrapperType: "track",
    kind: "song",
    trackId,
    trackName,
    artistName,
    collectionName,
    trackTimeMillis: 240000,
    primaryGenreName,
    releaseDate: "2025-04-18T07:00:00Z",
    trackViewUrl: `https://music.apple.com/us/album/${trackId}`,
  };
}

test("a saved Apple Music recording is resolved by catalog ID without substituting another take", async () => {
  const requests = [];
  const raw = (id) => ({ ...trackResult({ trackId: id, trackName: "Moon", artistName: "Moon Band", collectionName: "Night" }),
    previewUrl: "https://audio-ssl.itunes.apple.com/fixture.m4a" });
  const client = createAppleMusicCatalogClient({ fetchImpl: async (input) => {
    const url = new URL(input);
    requests.push([url.pathname, url.searchParams.get("id")]);
    return jsonResponse({ results: [raw(999), raw(321)] });
  } });
  const catalog = createAppleMusicCatalog({ client });
  const wanted = { title: "Moon", artist: "Moon Band" };
  const resolved = await catalog.findPreview({ ...wanted, catalogId: "321" });
  assert.equal(resolved.track.catalog_url, "https://music.apple.com/us/album/321");
  assert.equal((await catalog.findPreview({ ...wanted, catalogId: "777" })).state, "not_found");
  assert.deepEqual(requests, [["/lookup", "321"], ["/lookup", "777"]]);
});

test("an exact Library lookup keeps the saved title and credit even when a tribute or live recording comes first", async () => {
  const wanted = { title: "Haze", artist: "Harbor", exactRecording: true };
  const raw = (id, title, artist) => ({ ...trackResult({ trackId: id, trackName: title, artistName: artist, collectionName: "Glass" }),
    previewUrl: `https://audio-ssl.itunes.apple.com/${id}.m4a` });
  const rows = [raw(41, "Haze", "Harbor Tribute"), raw(42, "Haze (Live)", "Harbor"), raw(43, "Haze", "Harbor")];
  const catalog = createAppleMusicCatalog({ client: createAppleMusicCatalogClient({ fetchImpl: async () => jsonResponse({ results: rows }) }) });
  for (const allowCatalogOnly of [false, true]) {
    assert.equal((await catalog.findPreview({ ...wanted, allowCatalogOnly })).track.preview_url, rows[2].previewUrl);
    // A stored ID that names another artist or a live take is a stale match: the saved song is looked for by name.
    assert.equal((await catalog.findPreview({ ...wanted, allowCatalogOnly, catalogId: "41" })).track.preview_url, rows[2].previewUrl);
    assert.equal((await catalog.findPreview({ ...wanted, allowCatalogOnly, catalogId: "42" })).track.preview_url, rows[2].previewUrl);
    assert.equal((await catalog.findPreview({ ...wanted, allowCatalogOnly, catalogId: "43" })).state, "resolved");
  }
});

test("a stored Apple ID plays under this storefront's title, and one this storefront lacks is found by name", async () => {
  const row = (id, title, artist) => {
    const track = { track_ref_id: id, title, artist_credit: artist, release: "A Night at the Opera", preview_url: `https://audio-ssl.itunes.apple.com/${id}.m4a`,
      catalog_url: `https://music.apple.com/us/album/x/1?i=${id}` };
    return Object.defineProperty(track, "catalog_id", { value: id });
  };
  const catalog = createAppleMusicCatalog({ client: {
    searchTracks: async () => [row("111", "Bohemian Rhapsody", "Queen")], searchArtists: async () => [], artistReleases: async () => [],
    trackById: async id => id === "222" ? row("222", "ボヘミアン・ラプソディ (Remastered 2011)", "Queen") : null,
  } });
  const wanted = { title: "Bohemian Rhapsody - Remastered 2011", artist: "Queen", exactRecording: true };
  assert.equal((await catalog.findPreview({ ...wanted, catalogId: "222" })).track.catalog_id, "222");
  assert.equal((await catalog.findPreview({ ...wanted, catalogId: "333" })).track.catalog_id, "111");
  assert.equal((await catalog.findPreview(wanted)).track.catalog_id, "111");
});

test("a full-song lookup keeps a matching recording without requiring a preview", async () => {
  const wanted = { title: "Copper Wires", artist: "North Room" };
  const raw = (id, title, artist, url) => ({ ...trackResult({ trackId: id, trackName: title, artistName: artist, collectionName: "Signal" }), trackViewUrl: url });
  const rows = [
    raw(701, wanted.title, "North Room Tribute", "https://music.apple.com/us/song/tribute/701"),
    raw(702, "Copper Wires (Live)", wanted.artist, "https://music.apple.com/us/song/live/702"),
    raw(703, wanted.title, wanted.artist, "https://music.apple.com/us/album/signal/600?i=999"),
    raw(704, wanted.title, wanted.artist, "https://music.apple.com/us/album/signal/600"),
  ];
  const client = createAppleMusicCatalogClient({ fetchImpl: async input => {
    const url = new URL(input);
    return jsonResponse({ results: url.searchParams.get("entity") === "song" ? rows : [] });
  } });
  const catalog = createAppleMusicCatalog({ client });
  assert.equal((await catalog.findPreview(wanted)).state, "not_found");
  assert.equal((await catalog.findPreview({ catalogId: "704" })).state, "not_found");
  for (const query of [wanted, { catalogId: "704" }]) {
    const answer = await catalog.findPreview({ ...query, allowCatalogOnly: true });
    assert.equal(answer.state, "resolved");
    assert.equal(answer.track.catalog_id, "704");
    assert.equal(answer.track.preview_url, undefined);
  }
  assert.equal((await catalog.findPreview({ catalogId: "703", allowCatalogOnly: true })).state, "not_found");
  assert.equal((await catalog.findPreview({ catalogId: "777", allowCatalogOnly: true })).state, "not_found");
});

function liuSenFixture() {
  const calls = [];
  const fetchImpl = async (input) => {
    const url = new URL(input);
    calls.push(url);
    if (url.pathname === "/search") {
      return jsonResponse({
        resultCount: 3,
        results: [
          artistResult(1502984832, "刘森", "Mandopop"),
          artistResult(1581360981, "刘森", "Folk-Rock"),
          artistResult(1441422851, "刘森迪", "Mandopop"),
        ],
      });
    }
    if (url.pathname === "/lookup" && url.searchParams.get("id") === "1502984832") {
      return jsonResponse({
        resultCount: 5,
        results: [
          artistResult(1502984832, "刘森", "Mandopop"),
          releaseResult({
            artistId: 1502984832,
            collectionId: 2000000001,
            collectionName: "下一站 - Single",
            releaseDate: "2026-10-01T07:00:00Z",
          }),
          releaseResult({
            artistId: 1502984832,
            collectionId: 1895713664,
            collectionName: "天长地久 - Single",
            releaseDate: "2026-05-09T07:00:00Z",
          }),
          releaseResult({
            artistId: 1502984832,
            collectionId: 1888047163,
            collectionName: "无人保卫我 - Single",
            releaseDate: "2026-03-29T07:00:00Z",
          }),
          releaseResult({
            artistId: 1502984832,
            collectionId: 1861765849,
            collectionName: "华北浪革",
            releaseDate: "2021-07-11T07:00:00Z",
            trackCount: 10,
          }),
        ],
      });
    }
    if (url.pathname === "/lookup" && url.searchParams.get("id") === "1581360981") {
      return jsonResponse({
        resultCount: 2,
        results: [
          artistResult(1581360981, "刘森", "Folk-Rock"),
          releaseResult({
            artistId: 1581360981,
            collectionId: 1600000001,
            collectionName: "Fei Chai - Single",
            releaseDate: "2022-03-04T08:00:00Z",
          }),
        ],
      });
    }
    return jsonResponse({}, 404);
  };
  return { calls, fetchImpl };
}

test("Apple Music catalog disambiguates an artist with a known release", async () => {
  const fixture = liuSenFixture();
  const now = () => Date.parse("2026-09-02T05:00:00.000Z");
  const client = createAppleMusicCatalogClient({
    fetchImpl: fixture.fetchImpl,
    now,
  });
  const catalog = createAppleMusicCatalog({ client, now });

  const result = await catalog.findArtistReleases({
    artistName: "刘森",
    knownRelease: "华北浪革",
    limit: 4,
  });

  assert.equal(result.state, "resolved");
  assert.equal(result.artist.catalog_id, "1502984832");
  assert.equal(result.selection_basis, "exact_artist_name_and_known_release");
  assert.deepEqual(
    result.releases.map((release) => [
      release.title,
      release.release_type,
      release.release_date,
    ]),
    [
      ["天长地久", "single", "2026-05-09"],
      ["无人保卫我", "single", "2026-03-29"],
      ["华北浪革", "album", "2021-07-11"],
    ],
  );
  assert.deepEqual(
    result.upcoming_releases.map((release) => release.title),
    ["下一站"],
  );
  assert.deepEqual(
    [
      result.latest_released_single.title,
      result.latest_released_single.release_type,
      result.latest_released_single.release_date,
    ],
    ["天长地久", "single", "2026-05-09"],
  );
  assert.equal(result.source.storefront, "US");
  assert.equal(fixture.calls.length, 3);
  assert.equal(
    fixture.calls.some((url) =>
      [...url.searchParams.values()].some((value) => value.includes("华北浪革")),
    ),
    false,
    "the host-side release hint must not become an Apple request parameter",
  );

  await catalog.findArtistReleases({
    artistName: "刘森",
    knownRelease: "华北浪革",
    limit: 4,
  });
  assert.equal(fixture.calls.length, 3, "repeated reads should use the process cache");
});

test("Apple Music catalog resolves an explicit public artist identity without a name search", async () => {
  const fixture = liuSenFixture();
  const now = () => Date.parse("2026-09-02T05:00:00.000Z");
  const catalog = createAppleMusicCatalog({
    client: createAppleMusicCatalogClient({
      fetchImpl: fixture.fetchImpl,
      now,
    }),
    now,
  });

  const result = await catalog.findArtistReleases({
    artistName: "刘森",
    artistCatalogId: "1581360981",
    limit: 4,
  });

  assert.equal(result.state, "resolved");
  assert.equal(result.artist.catalog_id, "1581360981");
  assert.equal(result.selection_basis, "explicit_artist_catalog_page");
  assert.equal(result.latest_released_single.title, "Fei Chai");
  assert.equal(fixture.calls.length, 1);
  assert.equal(fixture.calls[0].pathname, "/lookup");
  assert.equal(fixture.calls[0].searchParams.get("id"), "1581360981");
});

test("Apple Music catalog resolves a trusted cross-catalog ID without requiring the query alias", async () => {
  const fixture = liuSenFixture();
  const now = () => Date.parse("2026-09-02T05:00:00.000Z");
  const catalog = createAppleMusicCatalog({
    client: createAppleMusicCatalogClient({
      fetchImpl: fixture.fetchImpl,
      now,
    }),
    now,
  });

  const result = await catalog.findArtistReleasesByCatalogId({
    artistCatalogId: "1581360981",
    limit: 4,
  });

  assert.equal(result.state, "resolved");
  assert.equal(result.artist.name, "刘森");
  assert.equal(result.selection_basis, "explicit_artist_catalog_identity");
  assert.equal(result.latest_released_single.title, "Fei Chai");
  assert.deepEqual(result.query, { artist_catalog_id: "1581360981" });
  assert.equal(fixture.calls.length, 1);
  assert.equal(fixture.calls[0].pathname, "/lookup");
});

test("Apple Music catalog rejects an explicit identity whose artist name differs", async () => {
  const now = () => Date.parse("2026-09-02T05:00:00.000Z");
  const catalog = createAppleMusicCatalog({
    now,
    client: {
      async searchTracks() {
        return [];
      },
      async searchArtists() {
        throw new Error("explicit identity must not fall back to name search");
      },
      async artistIdentity() {
        return {
          catalog_id: "909253",
          name: "Jack Johnson",
          catalog_url: "https://music.apple.com/us/artist/jack-johnson/909253",
        };
      },
      async artistReleases() {
        throw new Error("mismatched identity must not load releases");
      },
    },
  });

  const result = await catalog.findArtistReleases({
    artistName: "刘森",
    artistCatalogId: "909253",
  });

  assert.equal(result.state, "artist_identity_mismatch");
  assert.equal(result.artist.name, "Jack Johnson");
  assert.equal(result.query.artist_catalog_id, "909253");
});

test("latest released single survives the bounded general release list", async () => {
  const now = () => Date.parse("2026-09-03T05:00:00.000Z");
  const catalog = createAppleMusicCatalog({
    now,
    client: {
      async searchTracks() {
        return [];
      },
      async searchArtists() {
        return [
          {
            catalog_id: "1502984832",
            name: "刘森",
            catalog_url: "https://music.apple.com/us/artist/1502984832",
          },
        ];
      },
      async artistReleases() {
        return [
          {
            catalog_id: "2000000001",
            title: "Newest Album",
            collection_name: "Newest Album",
            artist_name: "刘森",
            release_type: "album",
            release_date: "2026-08-01",
          },
          {
            catalog_id: "2000000002",
            title: "Future Single",
            collection_name: "Future Single - Single",
            artist_name: "刘森",
            release_type: "single",
            release_date: "2026-10-01",
          },
          {
            catalog_id: "1895713664",
            title: "天长地久",
            collection_name: "天长地久 - Single",
            artist_name: "刘森",
            release_type: "single",
            release_date: "2026-05-09",
          },
        ];
      },
    },
  });

  const result = await catalog.findArtistReleases({
    artistName: "刘森",
    limit: 1,
  });

  assert.deepEqual(result.releases.map((release) => release.title), [
    "Newest Album",
  ]);
  assert.equal(result.upcoming_releases[0].title, "Future Single");
  assert.equal(result.latest_released_single.title, "天长地久");
  assert.equal(result.latest_released_single.release_type, "single");
});

test("Apple Music catalog refuses to guess between exact same-name artists", async () => {
  const fixture = liuSenFixture();
  const now = () => Date.parse("2026-09-02T05:00:00.000Z");
  const catalog = createAppleMusicCatalog({
    client: createAppleMusicCatalogClient({
      fetchImpl: fixture.fetchImpl,
      now,
    }),
    now,
  });

  const result = await catalog.findArtistReleases({ artistName: "刘森" });

  assert.equal(result.state, "ambiguous_artist");
  assert.deepEqual(
    result.candidates.map((candidate) => candidate.artist.catalog_id),
    ["1502984832", "1581360981"],
  );
  assert.equal(fixture.calls.length, 1, "ambiguity should not fan out without a hint");
});

test("Apple Music catalog reports bounded provider errors", async () => {
  const client = createAppleMusicCatalogClient({
    fetchImpl: async () => jsonResponse({ error: "rate limited" }, 429),
    cacheTtlMs: 0,
  });

  await assert.rejects(
    () => client.searchArtists("刘森"),
    (error) => {
      assert.equal(error instanceof AppleMusicCatalogError, true);
      assert.equal(error.code, "apple_music_catalog_http_error");
      assert.equal(error.message, "Apple Music catalog returned HTTP 429.");
      assert.equal(error.message.includes("刘森"), false);
      return true;
    },
  );
});

test("Apple Music catalog interleaves opaque external track candidates", async () => {
  const calls = [];
  const shared = trackResult({
    trackId: 1700000001,
    trackName: "Shared Horizon",
    artistName: "Aster North",
    collectionName: "Night Forms",
  });
  const fetchImpl = async (input) => {
    const url = new URL(input);
    calls.push(url);
    const term = url.searchParams.get("term");
    assert.equal(url.searchParams.get("entity"), "song");
    assert.equal(url.searchParams.get("explicit"), "No");
    if (term === "ambient piano") {
      return jsonResponse({
        resultCount: 2,
        results: [
          shared,
          trackResult({
            trackId: 1700000002,
            trackName: "Quiet Geometry",
            artistName: "Mara Vale",
            collectionName: "Rooms at Night",
          }),
        ],
      });
    }
    return jsonResponse({
      resultCount: 2,
      results: [
        shared,
        trackResult({
          trackId: 1700000003,
          trackName: "Slow Meridian",
          artistName: "North Window",
          collectionName: "After Hours",
          primaryGenreName: "Jazz",
        }),
      ],
    });
  };
  const now = () => Date.parse("2026-09-02T05:00:00.000Z");
  const catalog = createAppleMusicCatalog({
    client: createAppleMusicCatalogClient({ fetchImpl, now }),
    now,
  });

  const result = await catalog.searchTracks({
    queries: ["ambient piano", "late night jazz"],
    limit: 3,
  });

  assert.equal(result.state, "resolved");
  assert.deepEqual(
    result.tracks.map((track) => track.title),
    ["Shared Horizon", "Quiet Geometry", "Slow Meridian"],
  );
  assert.deepEqual(result.tracks[0].matched_queries, [
    "ambient piano",
    "late night jazz",
  ]);
  assert.match(result.tracks[0].track_ref_id, /^[0-9a-f-]{36}$/u);
  assert.equal("catalog_id" in result.tracks[0], false);
  assert.notEqual(result.tracks[0].track_ref_id, "1700000001");
  assert.match(result.source.coverage, /not proof of personal fit/u);
  assert.equal(calls.length, 2);

  await catalog.searchTracks({
    queries: ["ambient piano", "late night jazz"],
    limit: 3,
  });
  assert.equal(calls.length, 2, "repeated discovery reads should use the cache");
});

test("Apple Music discovery candidates are diverse by release and artist", async () => {
  const fetchImpl = async () =>
    jsonResponse({
      resultCount: 5,
      results: [
        trackResult({
          trackId: 1800000001,
          trackName: "Movement One",
          artistName: "Single Artist",
          collectionName: "Shared Release",
        }),
        trackResult({
          trackId: 1800000002,
          trackName: "Movement Two",
          artistName: "Single Artist",
          collectionName: "Shared Release",
        }),
        trackResult({
          trackId: 1800000003,
          trackName: "Second Shape",
          artistName: "Single Artist",
          collectionName: "Second Release",
        }),
        trackResult({
          trackId: 1800000004,
          trackName: "Third Shape",
          artistName: "Single Artist",
          collectionName: "Third Release",
        }),
        trackResult({
          trackId: 1800000005,
          trackName: "Different Voice",
          artistName: "Another Artist",
          collectionName: "Separate Release",
        }),
      ],
    });
  const catalog = createAppleMusicCatalog({
    client: createAppleMusicCatalogClient({ fetchImpl }),
  });

  const result = await catalog.searchTracks({
    queries: ["night writing"],
    limit: 5,
  });

  assert.deepEqual(
    result.tracks.map((track) => [track.artist_credit, track.release]),
    [
      ["Single Artist", "Shared Release"],
      ["Single Artist", "Second Release"],
      ["Another Artist", "Separate Release"],
    ],
  );
});

test("a song and an album the keyword index misses are found in the named artist's own catalog", async () => {
  // As Apple answers for 刘森's 华北浪革: the keyword search finds neither the album nor its songs, and
  // the album's lookup lists no songs, but the artist's song lookup has them.
  const song = (trackId, trackName, collectionId, collectionName, trackNumber) => ({
    ...trackResult({ trackId, trackName, artistName: "刘森", collectionName }),
    collectionId, discNumber: 1, trackNumber,
    previewUrl: `https://audio-ssl.itunes.apple.com/itunes-assets/${trackId}.m4a`,
  });
  const fetchImpl = async (input) => {
    const url = new URL(input);
    const entity = url.searchParams.get("entity");
    if (url.pathname === "/search" && entity === "musicArtist") {
      return jsonResponse({ results: [artistResult(1581360981, "刘森", "Folk-Rock"), artistResult(1502984832, "刘森", "Mandopop"), artistResult(1441422851, "刘森迪", "Mandopop")] });
    }
    if (url.pathname === "/search") return jsonResponse({ resultCount: 0, results: [] });
    const id = url.searchParams.get("id");
    if (id === "1581360981") return jsonResponse({ results: [artistResult(1581360981, "刘森", "Folk-Rock")] });
    if (id === "1502984832" && entity === "song") {
      return jsonResponse({ results: [artistResult(1502984832, "刘森", "Mandopop"), song(1861766163, "疯土", 1861765849, "华北浪革", 10),
        song(1866332048, "过去来的人", 1866332047, "过去来的人 - Single", 1), song(1861766001, "深海", 1861765849, "华北浪革", 2)] });
    }
    if (id === "1502984832" && entity === "album") {
      return jsonResponse({ results: [artistResult(1502984832, "刘森", "Mandopop"),
        releaseResult({ artistId: 1502984832, collectionId: 1861765849, collectionName: "华北浪革", releaseDate: "2021-07-11T07:00:00Z", trackCount: 10 })] });
    }
    if (id === "1861765849") return jsonResponse({ results: [releaseResult({ artistId: 1502984832, collectionId: 1861765849, collectionName: "华北浪革", releaseDate: "2021-07-11T07:00:00Z", trackCount: 10 })] });
    return jsonResponse({}, 404);
  };
  const catalog = createAppleMusicCatalog({ client: createAppleMusicCatalogClient({ fetchImpl }) });

  const found = await catalog.findPreview({ title: "疯土", artist: "刘森" });
  assert.equal(found.state, "resolved");
  assert.equal(found.track.title, "疯土");
  assert.equal(found.track.catalog_url, "https://music.apple.com/us/album/1861766163");

  const album = await catalog.findAlbumPreviews({ title: "华北浪革", artist: "刘森" });
  assert.equal(album.state, "resolved");
  assert.equal(album.album.catalog_id, "1861765849");
  assert.deepEqual(album.tracks.map((track) => track.title), ["深海", "疯土"]);

  assert.equal((await catalog.findPreview({ title: "不存在", artist: "刘森" })).state, "not_found");
});

test("known recordings and an open album are read together, and a refused request is not asked again song by song", async () => {
  const requests = [];
  let storefront = "US", refuse = false;
  const raw = (id) => ({ ...trackResult({ trackId: id, trackName: `Song ${id}`, artistName: "Moon Band", collectionName: "Night" }),
    collectionId: 9, discNumber: 1, trackNumber: id, previewUrl: `https://audio-ssl.itunes.apple.com/${id}.m4a` });
  const client = createAppleMusicCatalogClient({ storefront: () => storefront, fetchImpl: async (input) => {
    const { searchParams } = new URL(input);
    requests.push([searchParams.get("country"), searchParams.get("id")]);
    if (refuse) return jsonResponse({}, 403);
    const ids = searchParams.get("id") === "9" ? [1, 2] : searchParams.get("id").split(",").map(Number).filter((id) => id !== 13);
    return jsonResponse({ results: ids.map(raw).reverse() });
  } });
  const catalog = createAppleMusicCatalog({ client, storefront: () => storefront });
  assert.deepEqual(await catalog.readTracks(["11", "12", "13", "11", "not an id"]), []);
  assert.equal((await catalog.findPreview({ title: "Song 12", artist: "Moon Band", catalogId: "12", exactRecording: true })).track.title, "Song 12");
  // The storefront lacks one, which is an answer.
  assert.equal(await client.trackById("13"), null);
  assert.deepEqual(requests, [["us", "11,12,13"]]);

  // An album's songs are known once it has been opened.
  assert.deepEqual((await client.albumTracks("9")).map((track) => track.title), ["Song 1", "Song 2"]);
  assert.deepEqual(await catalog.readTracks(["1", "2"]), []);
  assert.equal(requests.length, 2);

  // Only IDs with no answer yet are asked for, and a refusal names them without keeping it as an answer.
  refuse = true;
  assert.deepEqual(await catalog.readTracks(["11", "21", "22"]), ["21", "22"]);
  assert.deepEqual(requests.at(-1), ["us", "21,22"]);
  refuse = false;
  assert.deepEqual(await catalog.readTracks(["21", "22"]), []);
  // Another storefront has its own recordings, and a long list goes out in parts.
  storefront = "JP";
  requests.length = 0;
  await catalog.readTracks(Array.from({ length: 51 }, (_, index) => String(100 + index)));
  assert.deepEqual(requests.map(([country, ids]) => [country, ids.split(",").length]), [["jp", 50], ["jp", 1]]);
});
