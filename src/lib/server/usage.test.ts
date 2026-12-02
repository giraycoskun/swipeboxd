import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { subDays, subMonths } from "date-fns";

test("usage includes each UTC cutoff and prunes only beyond the last 12 months", async () => {
  process.env.DATABASE_URL = "file::memory:";
  process.env.SWIPEBOXD_ADMIN_SECRET = "test-secret-not-used-outside-this-test";
  process.env.TZ = "UTC";
  const { db, dailyUsage } = await import("@/lib/db");
  const { recordUsage, usageTotals } = await import("./usage");
  await db.run(readFileSync(new URL("../../db/migrations/0015_daily-usage.sql", import.meta.url), "utf8"));

  const today = new Date();
  const yearCutoff = subMonths(today, 12);
  const old = subDays(yearCutoff, 1);
  const days = [subDays(today, 6), subDays(today, 29), subMonths(today, 3), subMonths(today, 6), yearCutoff, old];
  const iso = (date: Date) => date.toISOString().slice(0, 10);
  await db.insert(dailyUsage).values(days.map((day, i) => ({ day: iso(day), swipes: 2 ** i, rooms: i + 1 })));

  await recordUsage("swipes");

  assert.deepEqual(await usageTotals(), [
    { period: "Last 7 days", swipes: 2, rooms: 1 },
    { period: "Last 30 days", swipes: 4, rooms: 3 },
    { period: "Last 3 months", swipes: 8, rooms: 6 },
    { period: "Last 6 months", swipes: 16, rooms: 10 },
    { period: "Last 12 months", swipes: 32, rooms: 15 },
  ]);
  const rows: { day: string }[] = await db.select({ day: dailyUsage.day }).from(dailyUsage).orderBy(dailyUsage.day);
  assert.equal(rows[0].day, iso(yearCutoff));
});
