import type { MediaItem, MediaKind } from "@/types/media";
import { itemKind } from "@/lib/media-kind";
import { getTmdbProviderId, memberItemId, toStreamingId, unwrapMemberPrefix } from "@/lib/providers/item-source";

/**
 * Pure pieces of the multi-source session deck.
 *
 * Every member may bring their own source (a Jellyfin library, a Letterboxd
 * watchlist, ...). The host's source keeps bare ids so existing rows and the
 * single-source routes stay unchanged; every other member's items are prefixed
 * with that member's `SessionMember.id` (`member:<id>:<itemId>`) so two servers
 * with colliding bare ids (Plex rating keys especially) cannot be confused and
 * any route can resolve the owning member's credentials from the id.
 */

export interface UnionSourceItems {
  memberId: number;
  memberName?: string;
  provider?: string;
  /** The host's source: its items keep their bare ids. */
  isPrimary: boolean;
  items: MediaItem[];
}

/** Kinds a whole-library deck can hold; season/episode map to their show. */
function allowedCardKinds(kinds: MediaKind[] | undefined): Set<"movie" | "series"> | null {
  if (!kinds?.length) return null;
  const allowed = new Set<"movie" | "series">();
  for (const kind of kinds) {
    if (kind === "series" || kind === "season" || kind === "episode") allowed.add("series");
    else allowed.add("movie");
  }
  return allowed.size > 0 ? allowed : null;
}

/**
 * Keys that identify the same title across sources.
 *
 * A TMDB id is the strongest match; a library title and a Letterboxd watchlist
 * entry only share title+year, so both keys are recorded. Kind is part of the
 * title key because a film and a series can share a name and year.
 */
export function itemIdentityKeys(item: MediaItem): string[] {
  const keys = new Set<string>();
  const kind = itemKind(item);
  const bareId = unwrapMemberPrefix(item.Id);

  if (bareId.startsWith("tmdb:movie:") || bareId.startsWith("tmdb:tv:")) {
    keys.add(bareId);
  }

  const tmdbId = getTmdbProviderId(item);
  if (tmdbId) {
    keys.add(toStreamingId(kind === "series" ? "series" : "movie", tmdbId));
  }

  if (bareId.startsWith("letterboxd:")) {
    keys.add(bareId);
  }

  if (item.Name && item.ProductionYear) {
    keys.add(`title:${item.Name.trim().toLowerCase()}|${item.ProductionYear}|${kind === "series" ? "series" : "movie"}`);
  }

  return Array.from(keys);
}

/**
 * Merge per-source lists into one deck.
 *
 * Sources are merged in the order given (host first, then join order), so the
 * host's card wins a duplicate and every member sees the same union. Items from
 * non-primary sources get their member prefix; `SeriesId` is prefixed too so a
 * show's children resolve through the same source.
 */
export function mergeSourceItems(sources: UnionSourceItems[], kindFilter?: MediaKind[]): MediaItem[] {
  const allowed = allowedCardKinds(kindFilter);
  const seen = new Set<string>();
  const merged: MediaItem[] = [];

  for (const source of sources) {
    const seenInSource = new Set<string>();
    for (const raw of source.items) {
      if (!raw || !raw.Id) continue;
      if (seenInSource.has(raw.Id)) continue;
      seenInSource.add(raw.Id);

      const kind = itemKind(raw);
      const cardKind = kind === "movie" ? "movie" : "series";
      if (allowed && !allowed.has(cardKind)) continue;

      const keys = itemIdentityKeys(raw);
      if (keys.some((key) => seen.has(key))) continue;
      for (const key of keys) seen.add(key);

      const item: MediaItem = {
        ...raw,
        Id: source.isPrimary ? raw.Id : memberItemId(source.memberId, raw.Id),
      };
      if (!source.isPrimary && item.SeriesId) {
        item.SeriesId = memberItemId(source.memberId, item.SeriesId);
      }
      merged.push(item);
    }
  }

  return merged;
}

/**
 * A stable identity for a source's catalogue, used to fetch a shared library
 * once when several members connect the same server/watchlist/catalog.
 */
export function sourceCatalogueKey(source: {
  provider?: string | null;
  providerConfig?: { serverUrl?: string; machineId?: string; watchlistUrl?: string } | null;
}): string {
  const provider = source.provider ?? "";
  const config = source.providerConfig ?? {};
  if (provider === "jellyfin" || provider === "emby" || provider === "plex") {
    const server = (config.serverUrl ?? config.machineId ?? "").trim().replace(/\/+$/, "").toLowerCase();
    return `${provider}:${server}`;
  }
  if (provider === "letterboxd") {
    return `letterboxd:${(config.watchlistUrl ?? "").trim().toLowerCase()}`;
  }
  if (provider === "tmdb") return "tmdb";
  return `${provider}:${JSON.stringify(config)}`;
}

/** Fingerprint of the session's current source list, for deck cache keys. */
export function sourceListFingerprint(
  sources: { memberId: number; provider?: string | null; providerConfig?: { serverUrl?: string; machineId?: string; watchlistUrl?: string } | null; isPrimary?: boolean }[]
): string {
  return sources
    .map((source) => `${source.memberId}:${source.isPrimary ? "p" : "m"}:${sourceCatalogueKey(source)}`)
    .sort()
    .join("|");
}
