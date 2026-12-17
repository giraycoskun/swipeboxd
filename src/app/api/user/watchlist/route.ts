import { NextRequest, NextResponse } from "next/server";
import { getIronSession } from "iron-session";
import { getSessionOptions } from "@/lib/session";
import { cookies } from "next/headers";
import { SessionData } from "@/types";
import { AuthService } from "@/lib/services/auth-service";
import { getMediaProvider } from "@/lib/providers/factory";
import { resolveMediaRequest } from "@/lib/services/session-sources";
import { handleApiError } from "@/lib/api-utils";
import { ProviderType } from "@/lib/providers/types";
import { isTmdbSourcedId, parseMemberItemId } from "@/lib/providers/item-source";
import { watchlistSchema } from "@/lib/validations";

export async function POST(request: NextRequest) {
  const cookieStore = await cookies();
  const session = await getIronSession<SessionData>(cookieStore, await getSessionOptions());
  if (!session.isLoggedIn) return new NextResponse("Unauthorized", { status: 401 });

  if (session.user.isGuest) {
    return NextResponse.json({ error: "Guests cannot modify watchlist/favorites" }, { status: 403 });
  }

    const bodyRaw = await request.json();
  const validated = watchlistSchema.safeParse(bodyRaw);
  if (!validated.success) return NextResponse.json({ error: "Invalid input" }, { status: 400 });
  const { itemId, action, useWatchlist } = validated.data;

  if (!itemId) return new NextResponse("Missing itemId", { status: 400 });

  // Streaming-only items (hybrid deck) don't exist on the media server
  if (isTmdbSourcedId(itemId)) {
    return NextResponse.json({ error: "Not available in your library" }, { status: 400 });
  }

  try {
    // A joined member's card belongs to that member's account; only its owner may
    // write to the source's watchlist/favorites. Bare ids keep using the signed-in
    // user's own credentials as before.
    const memberRef = parseMemberItemId(itemId);
    let provider;
    let auth: any;
    let targetId = itemId;
    if (memberRef) {
      const resolved = await resolveMediaRequest(session, itemId);
      if (resolved.sourceUserId !== session.user.Id) {
        return NextResponse.json({ error: "Not available in your library" }, { status: 403 });
      }
      provider = resolved.provider;
      auth = resolved.auth;
      targetId = resolved.externalId;
    } else {
      auth = await AuthService.getEffectiveCredentials(session);
      provider = getMediaProvider(auth.provider);
    }

    const effectiveUseWatchlist = (auth.provider || session.user.provider) === ProviderType.PLEX ? true : useWatchlist;

    if (effectiveUseWatchlist && provider.toggleWatchlist) {
      await provider.toggleWatchlist(targetId, action, auth);
    } else if (!effectiveUseWatchlist && provider.toggleFavorite) {
      await provider.toggleFavorite(targetId, action, auth);
    } else {
      return NextResponse.json({ error: "Operation not supported by this provider" }, { status: 400 });
    }

    return NextResponse.json({ success: true });
  } catch (error) {
    return handleApiError(error, "Failed to update watchlist/favorites");
  }
}
