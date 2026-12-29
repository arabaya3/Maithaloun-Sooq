import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { connection } from "next/server";

import {
  recordCashMoveAction,
  reverseEntryAction,
} from "@/features/accounting/application/accounting-actions";
import { resolveAccountingPeriod } from "@/features/accounting/domain/period";
import {
  cashMoveLabels,
  cashMoveKinds,
} from "@/features/accounting/domain/posting-rules";
import { Flash } from "@/features/accounting/ui/accounting-ui";
import { accountingService } from "@/features/admin/application/admin-services";
import { requireAdminSession } from "@/features/admin/auth/admin-session";
import { can } from "@/features/admin/domain/permissions";
import { Money, PageHeader } from "@/features/admin/ui/kit";
import { todayInStoreZone } from "@/shared/lib/store-time";

export const metadata: Metadata = { title: "مصروف أو حركة صندوق" };

export default async function CashPage({
  searchParams,
}: {
  searchParams: Promise<{ ok?: string; error?: string }>;
}) {
  await connection();
  const actor = await requireAdminSession();
  if (!can(actor, "accounting.view")) redirect("/admin");
  const params = await searchParams;
  const today = todayInStoreZone();
  const [categories, recent] = await Promise.all([
    accountingService.expenseCategories(actor),
    accountingService.manualEntries(
      actor,
      resolveAccountingPeriod({ period: "year" }, today).period,
    ),
  ]);
  const canRecord = can(actor, "accounting.record");

  return (
    <main className="admin-page">
      <PageHeader
        title="مصروف أو حركة صندوق"
        lede="المبيعات والمشتريات والدفعات تُرحَّل وحدها. سجّل هنا فقط ما لا يمر بها: الإيجار، الكهرباء، المواصلات، أو نقود أدخلتها أو سحبتها."
        back={{ href: "/admin/accounting", label: "المحاسبة" }}
      />
      <Flash ok={params.ok} error={params.error} />
      {canRecord ? (
        <form action={recordCashMoveAction} className="admin-form admin-panel">
          <input
            type="hidden"
            name="idempotencyKey"
            value={crypto.randomUUID()}
          />
          <fieldset className="admin-fieldset">
            <legend>نوع الحركة</legend>
            <div className="admin-choice-group">
              {cashMoveKinds.map((kind, index) => (
                <label key={kind} className="admin-choice">
                  <input
                    type="radio"
                    name="kind"
                    value={kind}
                    defaultChecked={index === 0}
                    required
                  />
                  {cashMoveLabels[kind]}
                </label>
              ))}
            </div>
          </fieldset>
          <label>
            المبلغ (₪)
            <input
              name="amount"
              inputMode="decimal"
              required
              autoComplete="off"
            />
          </label>
          <label>
            بند المصروف (للمصروف فقط)
            <select name="expenseAccountId" defaultValue={categories[0]?.id}>
              {categories.map((category) => (
                <option key={category.id} value={category.id}>
                  {category.nameAr}
                </option>
              ))}
            </select>
          </label>
          <label>
            دُفع المصروف من (للمصروف فقط)
            <select name="paidFrom" defaultValue="cash">
              <option value="cash">الصندوق</option>
              <option value="bank">البنك</option>
            </select>
          </label>
          <label>
            التاريخ
            <input
              type="date"
              name="date"
              defaultValue={today}
              max={today}
              required
            />
          </label>
          <label>
            ملاحظة (اختياري)
            <input name="note" maxLength={160} />
          </label>
          <button
            type="submit"
            className="admin-btn admin-btn-primary admin-btn-block"
          >
            سجّل
          </button>
        </form>
      ) : (
        <p className="admin-muted">التسجيل للمالك فقط.</p>
      )}

      <section className="admin-panel" aria-labelledby="recent-moves">
        <h2 id="recent-moves">ما سجّلته هذه السنة</h2>
        {recent.length ? (
          <ul className="admin-line-list">
            {recent.map((entry) => (
              <li key={entry.id} className="admin-line">
                <span className="admin-line-main">
                  {entry.description}
                  <br />
                  <small className="admin-muted">
                    <bdi dir="ltr">{entry.date}</bdi>
                    {entry.reversed ? " · معكوس" : ""}
                  </small>
                </span>
                <span className="admin-line-side">
                  <Money agorot={entry.amountAgorot} />
                  {canRecord && !entry.reversed ? (
                    <form action={reverseEntryAction}>
                      <input type="hidden" name="entryId" value={entry.id} />
                      <input type="hidden" name="reason" value="تسجيل خاطئ" />
                      <button
                        type="submit"
                        className="admin-btn admin-btn-ghost admin-btn-sm"
                        aria-label={`عكس: ${entry.description}`}
                      >
                        عكس
                      </button>
                    </form>
                  ) : null}
                </span>
              </li>
            ))}
          </ul>
        ) : (
          <p className="admin-empty">لم تسجّل شيئاً بعد.</p>
        )}
      </section>
    </main>
  );
}
