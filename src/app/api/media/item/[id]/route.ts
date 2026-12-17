import { NextRequest, NextResponse } from "next/server";
import { getIronSession } from "iron-session";
import { getSessionOptions } from "@/lib/session";
import { cookies } from "next/headers";
import { SessionData } from "@/types";
import { db, likes, sessionMembers } from "@/lib/db";
import { eq, and, isNull, or } from "drizzle-orm";
import { resolveMediaRequest } from "@/lib/services/session-sources";
import { ProviderType } from "@/lib/providers/types";
import { isTmdbSourcedId } from "@/lib/providers/item-source";
import { getEffectiveCapabilities } from "@/lib/runtime-config";
import { logger } from "@/lib/logger";
import { attachWatchProviders } from "@/lib/services/watch-providers";
import { handleApiError } from "@/lib/api-utils";

export async function GET(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const cookieStore = await cookies();
  const session = await getIronSession<SessionData>(cookieStore, await getSessionOptions());
  if (!session.isLoggedIn) return new NextResponse("Unauthorized", { status: 401 });

  const { id } = await params;
  const { searchParams } = new URL(request.url);
  const sessionCodeQuery = searchParams.get("sessionCode");
  const includeUserState = searchParams.get("includeUserState") !== "0";

  // Determine which session code to use for looking up likes
  // 1. Explicit query param (important for distinguishing solo vs session likes in lists)
  // 2. Fallback to current session code if none provided
  const targetSessionCode = sessionCodeQuery !== null 
    ? (sessionCodeQuery === "" ? null : sessionCodeQuery)
    : (session.sessionCode || null);

  try {
    // Resolve joined members' namespaced cards through their own source; bare ids
    // use the host source in a union session or the member's effective credentials.
    const resolved = await resolveMediaRequest(session, id);
    const { provider, providerType, auth, externalId, detailsId } = resolved;
    const item = await provider.getItemDetails(detailsId, auth, { includeUserState });
    // Keep the prefixed id: likes/swipes/undo on the client are keyed by it
    item.Id = id;

    const hybridCapable = (providerType === ProviderType.JELLYFIN || auth.provider === ProviderType.JELLYFIN)
      && getEffectiveCapabilities(ProviderType.JELLYFIN).hasStreamingSettings;

    if (isTmdbSourcedId(id) || providerType === ProviderType.TMDB) {
      item.InLibrary = false;
    } else if (hybridCapable) {
      item.InLibrary = true;
      // One TMDB call, non-fatal — shared with the likes list so both routes answer the same way.
      await attachWatchProviders(item, auth);
    }

    const itemLikes = await db.select().from(likes).where(and(
        eq(likes.externalId, id),
        targetSessionCode 
            ? eq(likes.sessionCode, targetSessionCode)
            : isNull(likes.sessionCode)
    ));

    if (itemLikes.length > 0) {
        if (targetSessionCode) {
            const members = await db.select().from(sessionMembers).where(eq(sessionMembers.sessionCode, targetSessionCode));
            
            item.likedBy = itemLikes.map((l: any) => ({
                userId: l.externalUserId,
                userName: members.find((m: any) => m.externalUserId === l.externalUserId)?.externalUserName || "Unknown",
                sessionCode: l.sessionCode
            }));
        } else {
            // Solo mode: only show if the CURRENT user liked it
            const myLike = itemLikes.find((l: any) => l.externalUserId === session.user.Id);
            if (myLike) {
                item.likedBy = [{
                    userId: session.user.Id,
                    userName: session.user.Name,
                    sessionCode: null
                }];
            } else {
                item.likedBy = [];
            }
        }
    } else {
        item.likedBy = [];
    }

    // Add sessionCode to the item so the UI knows the context it was fetched for
    (item as any).sessionCode = targetSessionCode;

    item.BlurDataURL = await provider.getBlurDataUrl(externalId, "Primary", auth);

    if (!includeUserState && item.UserData) {
      item.UserData = undefined;
    }

    return NextResponse.json(item);
  } catch (error) {
    return handleApiError(error, "Failed to fetch item details");
  }
}
