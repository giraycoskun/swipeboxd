import { lt, sql } from "drizzle-orm";
import { db, dailyUsage } from "@/lib/db";
import { logger } from "@/lib/logger";
import { adminSecret } from "./admin-secret";

function monthsAgo(months: number) {
  // SQLite 3.45 rolls overflow into the following month; clamp to the end of the target month.
  return sql<string>`min(date('now', ${`-${months} months`}), date('now', 'start of month', ${`-${months - 1} months`}, '-1 day'))`;
}

export async function recordUsage(action: "swipes" | "rooms") {
  if (!adminSecret()) return;

  try {
    await db.batch([
      db.insert(dailyUsage).values({ day: sql`date('now')`, [action]: 1 }).onConflictDoUpdate({
        target: dailyUsage.day,
        set: { [action]: sql`${dailyUsage[action]} + 1` },
      }),
      db.delete(dailyUsage).where(lt(dailyUsage.day, monthsAgo(12))),
    ]);
  } catch {
    // Monitoring is best-effort and must not fail an already-saved action.
    logger.warn("[usage] Could not update daily counters");
  }
}

export async function usageTotals(): Promise<{ period: string; swipes: number; rooms: number }[]> {
  return db.all(sql`
    with periods(position, period, cutoff) as (values
      (1, 'Last 7 days', date('now', '-6 days')),
      (2, 'Last 30 days', date('now', '-29 days')),
      (3, 'Last 3 months', ${monthsAgo(3)}),
      (4, 'Last 6 months', ${monthsAgo(6)}),
      (5, 'Last 12 months', ${monthsAgo(12)})
    )
    select period, coalesce(sum(${dailyUsage.swipes}), 0) as swipes, coalesce(sum(${dailyUsage.rooms}), 0) as rooms
    from periods
    left join ${dailyUsage} on ${dailyUsage.day} between cutoff and date('now')
    group by position, period order by position
  `);
}
