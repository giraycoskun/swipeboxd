import "server-only";
import { and, asc, eq } from "drizzle-orm";
import { db, sessions, sessionMembers } from "@/lib/db";
import { SessionData } from "@/types";
import { PROVIDER_CAPABILITIES, ProviderType, type MediaProvider } from "@/lib/providers/types";
import { getMediaProvider } from "@/lib/providers/factory";
import { decryptValue, encryptValue, getGuestLendingSecret } from "@/lib/security/crypto";
import { detailsIdFor, parseMemberItemId, resolveItemSource } from "@/lib/providers/item-source";
import { getRuntimeConfig } from "@/lib/runtime-config";
import { AuthService } from "./auth-service";
import { ConfigService } from "./config-service";
import { logger } from "@/lib/logger";

export interface ProviderConfigData {
  serverUrl?: string;
  machineId?: string;
  tmdbToken?: string;
  watchlistUrl?: string;
}

export interface SourceAuth {
  accessToken?: string;
  deviceId?: string;
  userId?: string;
  serverUrl?: string;
  machineId?: string;
  tmdbToken?: string;
  watchlistUrl?: string;
  provider?: string;
  watchRegion?: string;
}

export interface SessionSource {
  /** SessionMember.id — stable for the life of the member row; namespaces its item ids. */
  memberId: number;
  memberName: string;
  /** Provider-side user id (used by Jellyfin/Emby /Users/{id}/Items). */
  userId: string;
  provider: ProviderType;
  providerConfig: ProviderConfigData;
  accessToken?: string;
  deviceId?: string;
  /** The host's source: its items keep their bare ids. */
  isPrimary: boolean;
  auth: SourceAuth;
}

function parseConfig(raw: string | null | undefined): ProviderConfigData {
  if (!raw) return {};
  try {
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === "object" ? parsed : {};
  } catch {
    return {};
  }
}

function decryptOrUndefined(value: string | null | undefined, secret: string): string | undefined {
  if (!value) return undefined;
  try {
    return decryptValue(value, secret);
  } catch (error) {
    logger.warn("Could not decrypt a session member's provider token; skipping it", error);
    return undefined;
  }
}

function requiresToken(provider: string): boolean {
  return !!PROVIDER_CAPABILITIES[provider as ProviderType]?.hasAuth;
}

function cleanConfig(config: UserSourceConfig | undefined): ProviderConfigData {
  const out: ProviderConfigData = {};
  if (!config) return out;
  if (config.serverUrl) out.serverUrl = config.serverUrl;
  if (config.machineId) out.machineId = config.machineId;
  if (config.tmdbToken) out.tmdbToken = config.tmdbToken;
  if (config.watchlistUrl) out.watchlistUrl = config.watchlistUrl;
  return out;
}

type UserSourceConfig = NonNullable<SessionData["user"]["providerConfig"]>;

/**
 * Columns to write on a SessionMember row for the member's own source.
 * Guests and source-less joins write nulls (they borrow the session's sources).
 */
export function recordMemberSourceValues(user: SessionData["user"] | undefined, secret: string) {
  if (!user?.provider || user.isGuest) {
    return { provider: null, providerConfig: null, accessToken: null, deviceId: null };
  }
  const config = cleanConfig(user.providerConfig);
  return {
    provider: user.provider,
    providerConfig: Object.keys(config).length > 0 ? JSON.stringify(config) : null,
    accessToken: user.AccessToken ? encryptValue(user.AccessToken, secret) : null,
    deviceId: user.DeviceId ? encryptValue(user.DeviceId, secret) : null,
  };
}

function buildAuth(
  provider: ProviderType,
  userId: string,
  config: ProviderConfigData,
  accessToken: string | undefined,
  deviceId: string | undefined,
  watchRegion: string
): SourceAuth {
  return {
    accessToken,
    deviceId,
    userId,
    serverUrl: config.serverUrl,
    machineId: config.machineId,
    tmdbToken: config.tmdbToken,
    watchlistUrl: config.watchlistUrl,
    provider,
    watchRegion,
  };
}

function sameSourceEndpoint(provider: string, stored: ProviderConfigData, incoming: ProviderConfigData): boolean {
  if (provider === ProviderType.JELLYFIN || provider === ProviderType.EMBY || provider === ProviderType.PLEX) {
    return (stored.serverUrl || stored.machineId || "") === (incoming.serverUrl || incoming.machineId || "");
  }
  if (provider === ProviderType.LETTERBOXD) {
    return !stored.watchlistUrl || !incoming.watchlistUrl || stored.watchlistUrl === incoming.watchlistUrl;
  }
  return true;
}

/**
 * Use the signed-in member's fresh cookie credentials over the stored copy for
 * their own source. Tokens expire (Plex especially), and the cookie is the
 * server-verified source of truth for the current user's identity.
 */
function overlayCurrentUser(source: SessionSource, session: SessionData): SessionSource {
  const user = session.user;
  if (!user || user.isGuest || !user.provider) return source;
  if (user.Id !== source.userId || user.provider !== source.provider) return source;

  const incoming = cleanConfig(user.providerConfig);
  if (!sameSourceEndpoint(source.provider, source.providerConfig, incoming)) return source;

  const config: ProviderConfigData = { ...source.providerConfig, ...incoming };
  const accessToken = user.AccessToken || source.accessToken;
  const deviceId = user.DeviceId || source.deviceId;
  return {
    ...source,
    providerConfig: config,
    accessToken,
    deviceId,
    auth: buildAuth(source.provider, source.userId, config, accessToken, deviceId, source.auth.watchRegion || ""),
  };
}

function usable(source: SessionSource): boolean {
  if (!PROVIDER_CAPABILITIES[source.provider]) return false;
  if (requiresToken(source.provider) && !source.accessToken) return false;
  return true;
}

async function watchRegionFor(session: SessionData): Promise<string> {
  try {
    const settings = await ConfigService.getUserSettings(session.user?.Id);
    if (settings?.watchRegion) return settings.watchRegion;
  } catch {
    // Fall back to the instance default below.
  }
  return getRuntimeConfig().tmdbDefaultRegion;
}

async function sourceFromMemberRow(
  row: typeof sessionMembers.$inferSelect,
  session: SessionData,
  secret: string,
  isPrimary: boolean,
  watchRegion: string
): Promise<SessionSource | null> {
  if (!row.provider) return null;
  const provider = row.provider as ProviderType;
  if (!PROVIDER_CAPABILITIES[provider]) return null;

  const providerConfig = parseConfig(row.providerConfig);
  const accessToken = decryptOrUndefined(row.accessToken, secret);
  const deviceId = decryptOrUndefined(row.deviceId, secret);
  const source: SessionSource = {
    memberId: row.id,
    memberName: row.externalUserName,
    userId: row.externalUserId,
    provider,
    providerConfig,
    accessToken,
    deviceId,
    isPrimary,
    auth: buildAuth(provider, row.externalUserId, providerConfig, accessToken, deviceId, watchRegion),
  };
  return overlayCurrentUser(source, session);
}

/**
 * All sources that currently contribute cards to a session: the host's source
 * first (bare ids), then each joined member who connected their own source.
 * Source-less guests and members without stored credentials are omitted.
 */
export async function getSessionSources(
  session: SessionData,
  options: { sessionCode?: string | null } = {}
): Promise<SessionSource[]> {
  const sessionCode = options.sessionCode !== undefined ? options.sessionCode : session.sessionCode;
  if (!sessionCode) return [];

  const sessionRow = await db.select().from(sessions).where(eq(sessions.code, sessionCode)).then((rows: any[]) => rows[0]);
  if (!sessionRow) return [];

  const members = await db
    .select()
    .from(sessionMembers)
    .where(eq(sessionMembers.sessionCode, sessionCode))
    .orderBy(asc(sessionMembers.id));

  const secret = await getGuestLendingSecret();
  const watchRegion = await watchRegionFor(session);
  const hostUserId = sessionRow.hostUserId;
  const hostMember = members.find((m: any) => m.externalUserId === hostUserId);
  const sources: SessionSource[] = [];

  // Host source: the host's member row when it has a provider, otherwise the
  // session row (legacy sessions store the host's provider/credentials there).
  if (hostMember?.provider) {
    const hostSource = await sourceFromMemberRow(hostMember, session, secret, true, watchRegion);
    if (hostSource && usable(hostSource)) sources.push(hostSource);
  } else if (sessionRow.provider) {
    const provider = sessionRow.provider as ProviderType;
    if (PROVIDER_CAPABILITIES[provider]) {
      const config = parseConfig(sessionRow.providerConfig);
      const accessToken = decryptOrUndefined(sessionRow.hostAccessToken, secret);
      const deviceId = decryptOrUndefined(sessionRow.hostDeviceId, secret);
      const legacy: SessionSource = {
        memberId: hostMember?.id ?? 0,
        memberName: hostMember?.externalUserName ?? session.user?.Name ?? "",
        userId: hostUserId,
        provider,
        providerConfig: config,
        accessToken,
        deviceId,
        isPrimary: true,
        auth: buildAuth(provider, hostUserId, config, accessToken, deviceId, watchRegion),
      };
      const overlaid = overlayCurrentUser(legacy, session);
      if (usable(overlaid)) sources.push(overlaid);
    }
  }

  for (const member of members) {
    if (member.externalUserId === hostUserId) continue;
    if (!member.provider) continue;
    const source = await sourceFromMemberRow(member, session, secret, false, watchRegion);
    if (source && usable(source)) sources.push(source);
  }

  return sources;
}

export interface ResolvedMediaRequest {
  providerType: ProviderType;
  provider: MediaProvider;
  auth: SourceAuth;
  externalId: string;
  detailsId: string;
  memberId?: number;
  sourceUserId?: string;
}

/**
 * Resolve the provider and credentials for a card id.
 *
 * - `member:<id>:...` always resolves through that member's own source and the
 *   current session (a member of another session's id is rejected).
 * - Bare/typed ids in a multi-source session belong to the host's source.
 * - Everywhere else (solo, single-source sessions) the signed-in member's
 *   effective credentials answer as they always did.
 */
export async function resolveMediaRequest(
  session: SessionData,
  id: string,
  options: { sessionCode?: string | null } = {}
): Promise<ResolvedMediaRequest> {
  const sessionCode = options.sessionCode !== undefined ? options.sessionCode : session.sessionCode;
  const memberRef = parseMemberItemId(id);

  if (memberRef) {
    if (!sessionCode) throw new Error("Media source not found");
    const row = await db
      .select()
      .from(sessionMembers)
      .where(and(eq(sessionMembers.id, memberRef.memberId), eq(sessionMembers.sessionCode, sessionCode)))
      .then((rows: any[]) => rows[0]);
    if (!row?.provider) throw new Error("Media source not found");

    const secret = await getGuestLendingSecret();
    const watchRegion = await watchRegionFor(session);
    const source = await sourceFromMemberRow(row, session, secret, false, watchRegion);
    if (!source || !usable(source)) throw new Error("Media source not found");

    const innerId = memberRef.itemId;
    const { providerType, externalId } = resolveItemSource(innerId, source.provider);
    const resolvedType = (providerType || source.provider) as ProviderType;
    return {
      providerType: resolvedType,
      provider: getMediaProvider(resolvedType),
      auth: source.auth,
      externalId,
      detailsId: detailsIdFor(innerId, resolvedType),
      memberId: memberRef.memberId,
      sourceUserId: source.userId,
    };
  }

  if (sessionCode) {
    const sources = await getSessionSources(session, { sessionCode });
    const hasJoinedSources = sources.some((source) => !source.isPrimary);
    if (hasJoinedSources) {
      const primary = sources.find((source) => source.isPrimary);
      if (primary) {
        const { providerType, externalId } = resolveItemSource(id, primary.provider);
        const resolvedType = (providerType || primary.provider) as ProviderType;
        return {
          providerType: resolvedType,
          provider: getMediaProvider(resolvedType),
          auth: primary.auth,
          externalId,
          detailsId: detailsIdFor(id, resolvedType),
          sourceUserId: primary.userId,
        };
      }
    }
  }

  const auth = await AuthService.getEffectiveCredentials(session);
  const baseProvider = (auth.provider || ProviderType.JELLYFIN) as ProviderType;
  const { providerType, externalId } = resolveItemSource(id, baseProvider);
  const resolvedType = (providerType || baseProvider) as ProviderType;
  return {
    providerType: resolvedType,
    provider: getMediaProvider(resolvedType),
    auth: auth as SourceAuth,
    externalId,
    detailsId: detailsIdFor(id, resolvedType),
  };
}
