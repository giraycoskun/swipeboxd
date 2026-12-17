import assert from "node:assert/strict";
import test from "node:test";

import { mergeSourceItems, sourceCatalogueKey, sourceListFingerprint } from "./union-deck";
import type { MediaItem } from "@/types/media";

const movie = (id: string, name: string, year: number, extra: Partial<MediaItem> = {}): MediaItem => ({
  Id: id,
  Name: name,
  ProductionYear: year,
  ...extra,
});

test("keeps host ids bare and namespaces joined members' items", () => {
  const merged = mergeSourceItems([
    { memberId: 1, isPrimary: true, provider: "jellyfin", items: [movie("host-guid", "Host Film", 2001)] },
    { memberId: 2, isPrimary: false, provider: "letterboxd", items: [movie("letterboxd:other-film", "Other Film", 2002)] },
  ]);

  assert.deepEqual(merged.map((item) => item.Id), ["host-guid", "member:2:letterboxd:other-film"]);
});

test("dedupes the same title across a library and a watchlist, keeping the host card", () => {
  const merged = mergeSourceItems([
    { memberId: 1, isPrimary: true, provider: "jellyfin", items: [movie("host-guid", "Shared Film", 1999, { Kind: "movie" })] },
    { memberId: 2, isPrimary: false, provider: "letterboxd", items: [movie("letterboxd:shared-film", "shared film", 1999)] },
  ]);

  assert.equal(merged.length, 1);
  assert.equal(merged[0].Id, "host-guid");
});

test("dedupes by TMDB id even when titles differ", () => {
  const merged = mergeSourceItems([
    { memberId: 1, isPrimary: true, provider: "jellyfin", items: [movie("host-guid", "Localized Title", 2001, { ProviderIds: { Tmdb: "550" } })] },
    { memberId: 2, isPrimary: false, provider: "tmdb", items: [movie("tmdb:movie:550", "Fight Club", 1999)] },
  ]);

  assert.equal(merged.length, 1);
  assert.equal(merged[0].Id, "host-guid");
});

test("does not merge a film and a series that share a title and year", () => {
  const merged = mergeSourceItems([
    { memberId: 1, isPrimary: true, provider: "jellyfin", items: [movie("film", "Same Name", 2020, { Kind: "movie" })] },
    { memberId: 2, isPrimary: false, provider: "jellyfin", items: [movie("show", "Same Name", 2020, { Kind: "series" })] },
  ]);

  assert.equal(merged.length, 2);
});

test("filters items by the deck's allowed kinds", () => {
  const sources = [
    {
      memberId: 1,
      isPrimary: true,
      provider: "jellyfin",
      items: [
        movie("film", "Film", 2001, { Kind: "movie" }),
        movie("show", "Show", 2002, { Kind: "series" }),
      ],
    },
  ];

  assert.deepEqual(mergeSourceItems(sources, ["series"]).map((item) => item.Id), ["show"]);
  assert.deepEqual(mergeSourceItems(sources, ["movie", "series"]).map((item) => item.Id), ["film", "show"]);
});

test("prefixes a joined source's series id with the same member namespace", () => {
  const merged = mergeSourceItems([
    { memberId: 1, isPrimary: true, provider: "jellyfin", items: [] },
    {
      memberId: 4,
      isPrimary: false,
      provider: "jellyfin",
      items: [movie("show-guid", "Show", 2002, { Kind: "series" }), movie("ep-guid", "Episode", 2002, { Kind: "episode", SeriesId: "show-guid" })],
    },
  ]);

  assert.equal(merged[0].Id, "member:4:show-guid");
  assert.equal(merged[1].Id, "member:4:ep-guid");
  assert.equal(merged[1].SeriesId, "member:4:show-guid");
});

test("two servers' identical bare ids stay distinct cards", () => {
  const merged = mergeSourceItems([
    { memberId: 1, isPrimary: true, provider: "plex", items: [movie("123", "Alpha", 2001)] },
    { memberId: 2, isPrimary: false, provider: "plex", items: [movie("123", "Beta", 2002)] },
  ]);

  assert.deepEqual(merged.map((item) => item.Id), ["123", "member:2:123"]);
});

test("the same server or watchlist counts as one catalogue", () => {
  assert.equal(
    sourceCatalogueKey({ provider: "jellyfin", providerConfig: { serverUrl: "https://media.example/" } }),
    sourceCatalogueKey({ provider: "jellyfin", providerConfig: { serverUrl: "https://media.example" } }),
  );
  assert.notEqual(
    sourceCatalogueKey({ provider: "letterboxd", providerConfig: { watchlistUrl: "https://letterboxd.com/a/watchlist/" } }),
    sourceCatalogueKey({ provider: "letterboxd", providerConfig: { watchlistUrl: "https://letterboxd.com/b/watchlist/" } }),
  );
});

test("the source fingerprint changes when membership changes", () => {
  const a = [
    { memberId: 1, isPrimary: true, provider: "jellyfin", providerConfig: { serverUrl: "https://one" } },
    { memberId: 2, isPrimary: false, provider: "letterboxd", providerConfig: { watchlistUrl: "https://letterboxd.com/a/watchlist/" } },
  ];
  const b = a.slice(0, 1);
  assert.notEqual(sourceListFingerprint(a), sourceListFingerprint(b));
});
