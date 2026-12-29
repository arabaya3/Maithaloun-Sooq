import { AuthorizationError } from "@/features/admin/domain/admin-actor";

import { AccountingError } from "./accounting-service";

const messages: Record<AccountingError["code"], string> = {
  invalid_input: "تأكد من البيانات: المبلغ والتاريخ والبند.",
  not_found: "لم نجد هذا القيد أو الحساب.",
  locked: "هذه الفترة مقفلة. لا يمكن تسجيل شيء بتاريخ قبل تاريخ الإقفال.",
  not_reversible:
    "هذا القيد جاء من فاتورة أو دفعة؛ صحّحه من مكانه (إلغاء الفاتورة أو عكس الدفعة).",
  already_reversed: "هذا القيد معكوس من قبل.",
  year_not_ended: "لا يمكن إقفال السنة قبل آخر يوم فيها.",
  year_closed: "هذه السنة مقفلة من قبل.",
  year_not_closed: "هذه السنة غير مقفلة.",
  checklist: "أكمل خطوات التحقق أولاً.",
  duplicate: "هذا الاسم موجود من قبل.",
};

export function mapAccountingError(error: unknown): string {
  if (error instanceof AuthorizationError) return "هذه العملية للمالك فقط.";
  if (error instanceof AccountingError) return messages[error.code];
  console.error("accounting action failed", error);
  return "تعذّر تنفيذ العملية. حاول مرة أخرى.";
}
