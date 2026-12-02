import type { Metadata } from "next";
import { headers } from "next/headers";
import { notFound } from "next/navigation";
import { Suspense } from "react";
import { Badge } from "@/components/ui/badge";
import { hasAdminCredentials } from "@/lib/server/admin-secret";
import { onlineTotals } from "@/lib/server/presence";
import { usageTotals } from "@/lib/server/usage";
import { Refresh } from "./Refresh";

export const metadata: Metadata = { title: { absolute: "Usage | Swipeboxd" }, robots: { index: false, follow: false } };

async function Board() {
  if (!hasAdminCredentials((await headers()).get("authorization"))) notFound();

  const usage = await usageTotals().catch(() => null);
  const online = onlineTotals();

  return (
    <main className="h-dvh overflow-y-auto px-4 py-7 sm:px-8 sm:py-16">
      <div className="mx-auto max-w-3xl space-y-6 sm:space-y-8">
        <header className="space-y-3">
          <Badge variant="meta">Swipeboxd Admin</Badge>
          <h1 className="text-3xl font-semibold tracking-tight sm:text-4xl">Usage dashboard</h1>
          <p className="text-sm text-muted-foreground">Private instance overview. Refreshes every 30 seconds.</p>
        </header>

        <section aria-labelledby="online" className="space-y-3">
          <h2 id="online" className="text-lg font-semibold">Online now</h2>
          <dl className="grid grid-cols-2 gap-3">
            <div className="border bg-card p-4 sm:p-5">
              <dt className="text-sm text-muted-foreground">Participants</dt>
              <dd className="mt-2 font-mono text-3xl">{online.participants}</dd>
            </div>
            <div className="border bg-card p-4 sm:p-5">
              <dt className="text-sm text-muted-foreground">Rooms</dt>
              <dd className="mt-2 font-mono text-3xl">{online.rooms}</dd>
            </div>
          </dl>
          <p className="text-xs text-muted-foreground">Participants active on this server in the last 2 minutes. A room counts when at least one member is online.</p>
        </section>

        <section aria-labelledby="usage" className="space-y-3">
          <h2 id="usage" className="text-lg font-semibold">Usage totals</h2>
          {usage ? (
            <table className="w-full border bg-card text-left text-sm">
              <thead className="border-b text-muted-foreground">
                <tr>
                  <th scope="col" className="p-3 ps-4 font-medium sm:ps-5">Period</th>
                  <th scope="col" className="p-3 text-right font-medium">Swipes saved</th>
                  <th scope="col" className="p-3 pe-4 text-right font-medium sm:pe-5">Group sessions created</th>
                </tr>
              </thead>
              <tbody className="divide-y">
                {usage.map(({ period, swipes, rooms }) => (
                  <tr key={period}>
                    <th scope="row" className="whitespace-nowrap px-3 py-2.5 font-medium sm:py-3 sm:ps-5">{period}</th>
                    <td className="px-3 py-2.5 text-right font-mono sm:py-3">{swipes}</td>
                    <td className="px-3 py-2.5 pe-4 text-right font-mono sm:py-3 sm:pe-5">{rooms}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          ) : <p className="border bg-card p-5 text-sm">Usage totals are currently unavailable.</p>}
          <p className="text-xs text-muted-foreground">Daily totals use UTC and start when monitoring is enabled. No individual activity history is kept here.</p>
        </section>
      </div>
      <Refresh />
    </main>
  );
}

export default function AdminPage() {
  return <Suspense><Board /></Suspense>;
}
