import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { connection } from "next/server";

import { accountingService } from "@/features/admin/application/admin-services";
import { requireAdminSession } from "@/features/admin/auth/admin-session";
import { can } from "@/features/admin/domain/permissions";
import { Money, PageHeader } from "@/features/admin/ui/kit";
import { sourceTypeLabels } from "@/features/accounting/domain/journal";
import { resolveAccountingPeriod } from "@/features/accounting/domain/period";
import {
  ExportLink,
  PeriodLede,
  PeriodPicker,
  periodQuery,
} from "@/features/accounting/ui/accounting-ui";
import { todayInStoreZone } from "@/shared/lib/store-time";

export const metadata: Metadata = { title: "دفتر اليومية" };

export default async function JournalPage({
  searchParams,
}: {
  searchParams: Promise<{ period?: string; from?: string; to?: string }>;
}) {
  await connection();
  const actor = await requireAdminSession();
  if (!can(actor, "accounting.view")) redirect("/admin");
  const { preset, period } = resolveAccountingPeriod(
    await searchParams,
    todayInStoreZone(),
  );
  const entries = await accountingService.journal(actor, period);
  return (
    <main className="admin-page">
      <PageHeader
        title="دفتر اليومية"
        lede={<PeriodLede period={period} />}
        back={{ href: "/admin/accounting", label: "المحاسبة" }}
        actions={
          <ExportLink
            href={`/admin/api/accounting/export?report=journal&${periodQuery(preset, period)}`}
          />
        }
      />
      <PeriodPicker
        path="/admin/accounting/journal"
        preset={preset}
        period={period}
      />
      {entries.length ? (
        <ol className="admin-line-list">
          {[...entries].reverse().map((entry) => (
            <li key={entry.entryId} className="admin-panel">
              <p>
                <strong>{entry.description}</strong>
                <br />
                <small className="admin-muted">
                  <bdi dir="ltr">{entry.date}</bdi> ·{" "}
                  {sourceTypeLabels[entry.sourceType]} · قيد{" "}
                  <bdi dir="ltr">{entry.entryNo}</bdi>
                </small>
              </p>
              <ul className="admin-line-list">
                {entry.lines.map((line, index) => (
                  <li key={index} className="admin-line">
                    <span className="admin-line-main">
                      {line.debitAgorot ? "مدين" : "دائن"}: {line.accountName}
                    </span>
                    <span className="admin-line-side">
                      <Money agorot={line.debitAgorot || line.creditAgorot} />
                    </span>
                  </li>
                ))}
              </ul>
            </li>
          ))}
        </ol>
      ) : (
        <p className="admin-empty">لا قيود في هذه الفترة.</p>
      )}
    </main>
  );
}
