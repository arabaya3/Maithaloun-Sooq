"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";

import { accountingService } from "@/features/admin/application/admin-services";
import { requireTrustedAdminMutation } from "@/features/admin/auth/admin-session";
import { toLatinDigits } from "@/shared/lib/digits";
import { parseIlsToAgorot } from "@/shared/lib/parse-ils";

import { cashMoveKinds, type CashMoveKind } from "../domain/posting-rules";

import { mapAccountingError } from "./accounting-errors";

function text(formData: FormData, name: string): string {
  return toLatinDigits(String(formData.get(name) ?? "")).trim();
}

// Plain forms: every action returns to its page with a short message in the query string.
function back(path: string, params: Record<string, string>): never {
  const query = new URLSearchParams(params).toString();
  redirect(`${path}${path.includes("?") ? "&" : "?"}${query}`);
}

function refresh() {
  revalidatePath("/admin/accounting", "layout");
}

export async function recordCashMoveAction(formData: FormData): Promise<void> {
  const actor = await requireTrustedAdminMutation();
  const kind = text(formData, "kind") as CashMoveKind;
  const amountAgorot = parseIlsToAgorot(text(formData, "amount"));
  let message: string;
  let ok = false;
  try {
    if (!cashMoveKinds.includes(kind) || !amountAgorot) {
      throw new Error("invalid");
    }
    await accountingService.recordCashMove(actor, {
      idempotencyKey: text(formData, "idempotencyKey"),
      date: text(formData, "date"),
      kind,
      amountAgorot,
      expenseAccountId:
        kind === "expense" ? text(formData, "expenseAccountId") || null : null,
      paidFrom: text(formData, "paidFrom") === "bank" ? "bank" : "cash",
      note: text(formData, "note") || undefined,
    });
    ok = true;
    message = "تم التسجيل في الدفاتر.";
  } catch (error) {
    message =
      error instanceof Error && error.message === "invalid"
        ? "اكتب مبلغاً صحيحاً أكبر من صفر."
        : mapAccountingError(error);
  }
  refresh();
  back("/admin/accounting/cash", ok ? { ok: message } : { error: message });
}

export async function reverseEntryAction(formData: FormData): Promise<void> {
  const actor = await requireTrustedAdminMutation();
  let params: Record<string, string>;
  try {
    await accountingService.reverseManualEntry(
      actor,
      text(formData, "entryId"),
      text(formData, "reason") || "تصحيح",
    );
    params = { ok: "تم عكس القيد. القيد الأصلي باقٍ في السجل." };
  } catch (error) {
    params = { error: mapAccountingError(error) };
  }
  refresh();
  back("/admin/accounting/cash", params);
}

export async function addExpenseCategoryAction(
  formData: FormData,
): Promise<void> {
  const actor = await requireTrustedAdminMutation();
  let params: Record<string, string>;
  try {
    const account = await accountingService.addExpenseCategory(
      actor,
      text(formData, "name"),
    );
    params = { ok: `أضيف بند «${account.nameAr}».` };
  } catch (error) {
    params = { error: mapAccountingError(error) };
  }
  refresh();
  back("/admin/accounting/settings", params);
}

export async function updateVatAction(formData: FormData): Promise<void> {
  const actor = await requireTrustedAdminMutation();
  const enabled = text(formData, "vatEnabled") === "on";
  let params: Record<string, string>;
  try {
    await accountingService.updateVat(actor, {
      enabled,
      from: enabled ? text(formData, "vatFrom") : null,
    });
    params = {
      ok: enabled
        ? "تم تفعيل ضريبة القيمة المضافة للمستندات من التاريخ المختار."
        : "تم إيقاف ضريبة القيمة المضافة للمستندات الجديدة.",
    };
  } catch (error) {
    params = { error: mapAccountingError(error) };
  }
  refresh();
  back("/admin/accounting/settings", params);
}

export async function closeYearAction(formData: FormData): Promise<void> {
  const actor = await requireTrustedAdminMutation();
  const year = Number(text(formData, "year"));
  let params: Record<string, string>;
  try {
    if (text(formData, "confirm") !== "on") throw new Error("confirm");
    await accountingService.closeYear(actor, {
      year,
      stockCountConfirmed: text(formData, "stockCountConfirmed") === "on",
    });
    params = { ok: `أُقفلت سنة ${year}، وانتقلت الأرصدة إلى السنة الجديدة.` };
  } catch (error) {
    params = {
      error:
        error instanceof Error && error.message === "confirm"
          ? "أكّد الإقفال بوضع إشارة على المربع."
          : mapAccountingError(error),
    };
  }
  refresh();
  back(`/admin/accounting/close?year=${year}`, params);
}

export async function reopenYearAction(formData: FormData): Promise<void> {
  const actor = await requireTrustedAdminMutation();
  const year = Number(text(formData, "year"));
  let params: Record<string, string>;
  try {
    await accountingService.reopenYear(actor, {
      year,
      reason: text(formData, "reason"),
    });
    params = { ok: `أُعيد فتح سنة ${year}. سُجّل ذلك في سجل التدقيق.` };
  } catch (error) {
    params = { error: mapAccountingError(error) };
  }
  refresh();
  back(`/admin/accounting/close?year=${year}`, params);
}
