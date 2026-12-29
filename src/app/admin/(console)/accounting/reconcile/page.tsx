import type { Metadata } from "next";
import Link from "next/link";
import { redirect } from "next/navigation";
import { connection } from "next/server";

import { accountingService } from "@/features/admin/application/admin-services";
import { requireAdminSession } from "@/features/admin/auth/admin-session";
import { can } from "@/features/admin/domain/permissions";
import { Money, PageHeader } from "@/features/admin/ui/kit";
import { BalanceNote } from "@/features/accounting/ui/accounting-ui";

export const metadata: Metadata = { title: "جرد الحسابات" };

function Row({
  label,
  books,
  other,
  otherLabel,
}: {
  label: string;
  books: number;
  other: number;
  otherLabel: string;
}) {
  const ok = books === other;
  return (
    <section className="admin-panel" aria-label={label}>
      <h2>{label}</h2>
      <dl className="admin-figures">
        <div>
          <dt>في الدفاتر</dt>
          <dd>
            <Money agorot={books} />
          </dd>
        </div>
        <div>
          <dt>{otherLabel}</dt>
          <dd>
            <Money agorot={other} />
          </dd>
        </div>
      </dl>
      <BalanceNote ok={ok}>
        {ok ? (
          "متطابق."
        ) : (
          <>
            الفرق <Money agorot={books - other} />.
          </>
        )}
      </BalanceNote>
    </section>
  );
}

export default async function ReconcilePage() {
  await connection();
  const actor = await requireAdminSession();
  if (!can(actor, "accounting.view")) redirect("/admin");
  const check = await accountingService.reconcile(actor);
  return (
    <main className="admin-page">
      <PageHeader
        title="جرد الحسابات"
        lede="نقارن أرصدة الدفاتر بما يقوله المخزون وحسابات الزبائن والموردين."
        back={{ href: "/admin/accounting", label: "المحاسبة" }}
      />
      <BalanceNote ok={check.pending === 0}>
        {check.pending === 0
          ? "كل العمليات مرحّلة إلى الدفاتر."
          : `${check.pending} عملية لم تُرحَّل بعد. حدّث الصفحة بعد قليل.`}
      </BalanceNote>
      <Row
        label="المخزون"
        books={check.inventory.booksAgorot}
        other={check.inventory.stockAgorot}
        otherLabel="قيمة المخزون بالتكلفة"
      />
      <Row
        label="ذمم الزبائن"
        books={check.receivables.booksAgorot}
        other={check.receivables.ledgerAgorot}
        otherLabel="مجموع ديون الزبائن"
      />
      <Row
        label="ذمم الموردين"
        books={check.payables.booksAgorot}
        other={check.payables.ledgerAgorot}
        otherLabel="مجموع المستحق للموردين"
      />
      <section className="admin-panel" aria-label="الصندوق">
        <h2>الصندوق</h2>
        <p>
          حسب الدفاتر يجب أن يكون في الصندوق <Money agorot={check.cashAgorot} />
          . عُدّ النقود؛ إن وجدت فرقاً سجّله من{" "}
          <Link href="/admin/accounting/cash" prefetch={false}>
            حركة صندوق
          </Link>
          .
        </p>
      </section>
      <section className="admin-panel" aria-label="جرد المخزون">
        <h2>جرد المخزون</h2>
        <p>
          عُدّ البضاعة على الرفوف وصحّح الكميات من{" "}
          <Link href="/admin/inventory" prefetch={false}>
            المخزون
          </Link>{" "}
          بسبب «تصحيح جرد» أو «تالف». كل تصحيح يُرحَّل تلقائياً إلى «فروقات
          الجرد» أو «تالف ومنتهي الصلاحية».
        </p>
      </section>
    </main>
  );
}
