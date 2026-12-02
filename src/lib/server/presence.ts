import { createHmac } from "node:crypto";
import type { SessionData } from "@/types";

type Presence = { room: string | null; expiry: ReturnType<typeof setTimeout> };

// The heartbeat and the dashboard are separate Next.js bundles in the same Node process.
// Nothing in this map is written to the database or sent to a browser.
const state = globalThis as typeof globalThis & { swipeboxdPresence?: Map<string, Presence> };
const active = state.swipeboxdPresence ??= new Map<string, Presence>();

export function markOnline(secret: string, user: SessionData["user"], room: string | null) {
  const digest = (value: string) => createHmac("sha256", secret).update(value).digest("hex");
  const key = digest(JSON.stringify(["participant", user.provider, user.providerConfig?.serverUrl, user.Id]));
  clearTimeout(active.get(key)?.expiry);
  active.set(key, {
    room: room ? digest(`room:${room}`) : null,
    expiry: setTimeout(() => active.delete(key), 120_000).unref(),
  });
}

export function onlineTotals() {
  const rooms = new Set<string>();
  for (const { room } of active.values()) {
    if (room) rooms.add(room);
  }
  return { participants: active.size, rooms: rooms.size };
}
