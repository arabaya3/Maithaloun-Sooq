import type { Period } from "./reports";

export const periodPresets = ["month", "last_month", "year", "custom"] as const;
export type PeriodPreset = (typeof periodPresets)[number];

export const periodPresetLabels: Record<PeriodPreset, string> = {
  month: "هذا الشهر",
  last_month: "الشهر الماضي",
  year: "هذه السنة",
  custom: "فترة أخرى",
};

const isDate = (value: unknown): value is string =>
  typeof value === "string" && /^\d{4}-\d{2}-\d{2}$/.test(value);

function lastDayOfMonth(year: number, month: number): string {
  const day = new Date(Date.UTC(year, month, 0)).getUTCDate();
  return `${year}-${String(month).padStart(2, "0")}-${String(day).padStart(2, "0")}`;
}

/** The period a report covers, from the picker's query string. Today is a store-local date. */
export function resolveAccountingPeriod(
  params: { period?: string; from?: string; to?: string },
  today: string,
): { preset: PeriodPreset; period: Period } {
  const preset =
    periodPresets.find((item) => item === params.period) ?? "month";
  const year = Number(today.slice(0, 4));
  const month = Number(today.slice(5, 7));
  if (preset === "year") {
    return { preset, period: { from: `${year}-01-01`, to: `${year}-12-31` } };
  }
  if (preset === "last_month") {
    const y = month === 1 ? year - 1 : year;
    const m = month === 1 ? 12 : month - 1;
    const mm = String(m).padStart(2, "0");
    return {
      preset,
      period: { from: `${y}-${mm}-01`, to: lastDayOfMonth(y, m) },
    };
  }
  if (preset === "custom" && isDate(params.from) && isDate(params.to)) {
    const [from, to] =
      params.from <= params.to
        ? [params.from, params.to]
        : [params.to, params.from];
    return { preset, period: { from, to } };
  }
  const mm = String(month).padStart(2, "0");
  return {
    preset: preset === "custom" ? "custom" : "month",
    period: { from: `${year}-${mm}-01`, to: lastDayOfMonth(year, month) },
  };
}
