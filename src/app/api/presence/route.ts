import { and, eq } from "drizzle-orm";
import { getIronSession } from "iron-session";
import { cookies } from "next/headers";
import { db, sessionMembers } from "@/lib/db";
import { adminSecret } from "@/lib/server/admin-secret";
import { markOnline } from "@/lib/server/presence";
import { getSessionOptions } from "@/lib/session";
import type { SessionData } from "@/types";

export async function POST() {
  const secret = adminSecret();
  if (!secret) return new Response(null, { status: 404 });

  const session = await getIronSession<SessionData>(await cookies(), await getSessionOptions());
  if (!session.isLoggedIn || !session.user?.Id) return new Response(null, { status: 401 });

  let room = null;
  if (session.sessionCode) {
    const [membership] = await db.select({ code: sessionMembers.sessionCode }).from(sessionMembers)
      .where(and(eq(sessionMembers.sessionCode, session.sessionCode), eq(sessionMembers.externalUserId, session.user.Id)))
      .limit(1);
    room = membership?.code ?? null;
  }
  markOnline(secret, session.user, room);
  return new Response(null, { status: 204 });
}
