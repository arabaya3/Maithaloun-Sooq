import { accountingService } from "@/features/admin/application/admin-services";
import { authorizeAdminApi } from "@/features/admin/auth/authorize-admin-api";
import { can } from "@/features/admin/domain/permissions";
import { sourceTypeLabels } from "@/features/accounting/domain/journal";
import { resolveAccountingPeriod } from "@/features/accounting/domain/period";
import {
  shekels,
  toCsv,
  type AccountLedger,
} from "@/features/accounting/domain/reports";
import { todayInStoreZone } from "@/shared/lib/store-time";

type Cell = string | number;

function ledgerRows(ledger: AccountLedger): Cell[][] {
  return [
    ["التاريخ", "رقم القيد", "النوع", "البيان", "مدين", "دائن", "الرصيد"],
    ["", "", "", "رصيد أول الفترة", "", "", shekels(ledger.openingAgorot)],
    ...ledger.rows.map((row) => [
      row.date,
      row.entryNo,
      sourceTypeLabels[row.sourceType],
      row.description,
      shekels(row.debitAgorot),
      shekels(row.creditAgorot),
      shekels(row.balanceAgorot),
    ]),
    ["", "", "", "رصيد آخر الفترة", "", "", shekels(ledger.closingAgorot)],
  ];
}

// Every accounting report as CSV (opens in Excel, Arabic intact).
export async function GET(request: Request) {
  const actor = await authorizeAdminApi(request);
  if (!actor || !can(actor, "accounting.view")) {
    return new Response("Unauthorized", { status: 401 });
  }
  const url = new URL(request.url);
  const params = Object.fromEntries(url.searchParams);
  const { period } = resolveAccountingPeriod(params, todayInStoreZone());
  const report = params.report;
  let rows: Cell[][];

  if (report === "profit") {
    const pnl = await accountingService.incomeStatement(actor, period);
    rows = [
      ["البند", "المبلغ"],
      ...pnl.revenue.map((r) => [r.account.nameAr, shekels(r.amountAgorot)]),
      ["صافي الإيرادات", shekels(pnl.netRevenueAgorot)],
      ...pnl.costOfSales.map((r) => [
        r.account.nameAr,
        shekels(r.amountAgorot),
      ]),
      ["الربح الإجمالي", shekels(pnl.grossProfitAgorot)],
      ...pnl.expenses.map((r) => [r.account.nameAr, shekels(r.amountAgorot)]),
      ["صافي الربح", shekels(pnl.netProfitAgorot)],
    ];
  } else if (report === "balance") {
    const sheet = await accountingService.balanceSheet(actor, period.to);
    rows = [
      ["البند", "المبلغ"],
      ...sheet.assets.map((r) => [r.account.nameAr, shekels(r.amountAgorot)]),
      ["مجموع الأصول", shekels(sheet.assetsAgorot)],
      ...sheet.liabilities.map((r) => [
        r.account.nameAr,
        shekels(r.amountAgorot),
      ]),
      ["مجموع الالتزامات", shekels(sheet.liabilitiesAgorot)],
      ...sheet.equity.map((r) => [r.account.nameAr, shekels(r.amountAgorot)]),
      ["ربح غير مُقفل", shekels(sheet.unclosedProfitAgorot)],
      ["مجموع حقوق المالك", shekels(sheet.equityAgorot)],
    ];
  } else if (report === "trial") {
    const trial = await accountingService.trialBalance(actor, period);
    rows = [
      [
        "الرمز",
        "الحساب",
        "رصيد أول مدين",
        "رصيد أول دائن",
        "مدين الفترة",
        "دائن الفترة",
        "رصيد آخر مدين",
        "رصيد آخر دائن",
      ],
      ...trial.rows.map((r) => [
        r.account.code,
        r.account.nameAr,
        shekels(r.openingDebitAgorot),
        shekels(r.openingCreditAgorot),
        shekels(r.periodDebitAgorot),
        shekels(r.periodCreditAgorot),
        shekels(r.closingDebitAgorot),
        shekels(r.closingCreditAgorot),
      ]),
    ];
  } else if (report === "journal") {
    const entries = await accountingService.journal(actor, period);
    rows = [
      ["التاريخ", "رقم القيد", "النوع", "البيان", "الحساب", "مدين", "دائن"],
      ...entries.flatMap((entry) =>
        entry.lines.map((line) => [
          entry.date,
          entry.entryNo,
          sourceTypeLabels[entry.sourceType],
          entry.description,
          line.accountName,
          shekels(line.debitAgorot),
          shekels(line.creditAgorot),
        ]),
      ),
    ];
  } else if (report === "ledger" && params.account) {
    const { ledger } = await accountingService.accountLedger(
      actor,
      params.account,
      period,
    );
    rows = ledgerRows(ledger);
  } else if (report === "statement" && params.party) {
    const [type, id] = params.party.split(":");
    if ((type !== "customer" && type !== "supplier") || !id) {
      return new Response("Bad request", { status: 400 });
    }
    const statement = await accountingService.partyStatement(
      actor,
      { type, id },
      period,
    );
    rows = [[`كشف حساب ${statement.name}`], ...ledgerRows(statement.ledger)];
  } else {
    return new Response("Bad request", { status: 400 });
  }

  const name = `${report}-${period.from}-${period.to}.csv`;
  return new Response(toCsv(rows), {
    headers: {
      "Content-Type": "text/csv; charset=utf-8",
      "Content-Disposition": `attachment; filename="${name}"`,
      "Cache-Control": "no-store",
    },
  });
}
