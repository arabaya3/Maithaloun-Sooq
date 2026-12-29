import Link from "next/link";
import { AlertTriangle, CheckCircle2, Download } from "lucide-react";
import type { ReactNode } from "react";

import { Money } from "@/features/admin/ui/kit";

import {
  periodPresetLabels,
  periodPresets,
  type PeriodPreset,
} from "../domain/period";
import type { AmountRow, Period } from "../domain/reports";

export function periodQuery(preset: PeriodPreset, period: Period): string {
  return preset === "custom"
    ? `period=custom&from=${period.from}&to=${period.to}`
    : `period=${preset}`;
}

/** Period tabs plus a date pair for «فترة أخرى». Extra query values (an account, a party) are kept. */
export function PeriodPicker({
  path,
  preset,
  period,
  keep = {},
}: {
  path: string;
  preset: PeriodPreset;
  period: Period;
  keep?: Record<string, string>;
}) {
  const extra = new URLSearchParams(keep).toString();
  const join = (query: string) => `${path}?${query}${extra ? `&${extra}` : ""}`;
  return (
    <>
      <nav className="admin-tabs admin-period-tabs" aria-label="الفترة">
        {periodPresets.map((item) => (
          <Link
            key={item}
            href={join(`period=${item}`)}
            prefetch={false}
            className={item === preset ? "admin-tab is-active" : "admin-tab"}
            aria-current={item === preset ? "page" : undefined}
          >
            {periodPresetLabels[item]}
          </Link>
        ))}
      </nav>
      {preset === "custom" ? (
        <form className="admin-form admin-inline-form" action={path}>
          <input type="hidden" name="period" value="custom" />
          {Object.entries(keep).map(([name, value]) => (
            <input key={name} type="hidden" name={name} value={value} />
          ))}
          <label>
            من تاريخ
            <input type="date" name="from" defaultValue={period.from} />
          </label>
          <label>
            إلى تاريخ
            <input type="date" name="to" defaultValue={period.to} />
          </label>
          <button type="submit" className="admin-btn admin-btn-primary">
            عرض
          </button>
        </form>
      ) : null}
    </>
  );
}

export function PeriodLede({ period }: { period: Period }) {
  return (
    <>
      من <bdi dir="ltr">{period.from}</bdi> إلى <bdi dir="ltr">{period.to}</bdi>
    </>
  );
}

export function Flash({ ok, error }: { ok?: string; error?: string }) {
  if (error) {
    return (
      <p className="admin-form-error" role="alert">
        <AlertTriangle size={16} aria-hidden="true" /> {error}
      </p>
    );
  }
  if (ok) {
    return (
      <p className="admin-form-success" role="status">
        <CheckCircle2 size={16} aria-hidden="true" /> {ok}
      </p>
    );
  }
  return null;
}

export function ExportLink({ href }: { href: string }) {
  return (
    <a
      className="admin-btn admin-btn-secondary admin-btn-sm"
      href={href}
      download
    >
      <Download size={16} aria-hidden="true" />
      تنزيل Excel
    </a>
  );
}

/** A titled list of account amounts with its total. */
export function AmountSection({
  title,
  rows,
  totalLabel,
  totalAgorot,
  empty = "لا شيء في هذه الفترة.",
}: {
  title: string;
  rows: AmountRow[];
  totalLabel: string;
  totalAgorot: number;
  empty?: string;
}) {
  return (
    <section className="admin-panel" aria-label={title}>
      <h2>{title}</h2>
      {rows.length ? (
        <ul className="admin-line-list">
          {rows.map((row) => (
            <li key={row.account.id} className="admin-line">
              <span className="admin-line-main">{row.account.nameAr}</span>
              <span className="admin-line-side">
                <Money agorot={row.amountAgorot} />
              </span>
            </li>
          ))}
        </ul>
      ) : (
        <p className="admin-empty">{empty}</p>
      )}
      <TotalLine label={totalLabel} agorot={totalAgorot} />
    </section>
  );
}

export function TotalLine({
  label,
  agorot,
  children,
}: {
  label: string;
  agorot: number;
  children?: ReactNode;
}) {
  return (
    <p className="admin-line admin-accounting-total">
      <strong className="admin-line-main">{label}</strong>
      <strong className="admin-line-side">
        <Money agorot={agorot} />
        {children}
      </strong>
    </p>
  );
}

export function BalanceNote({
  ok,
  children,
}: {
  ok: boolean;
  children: ReactNode;
}) {
  return ok ? (
    <p className="admin-form-success" role="status">
      <CheckCircle2 size={16} aria-hidden="true" /> {children}
    </p>
  ) : (
    <p className="admin-form-warning" role="alert">
      <AlertTriangle size={16} aria-hidden="true" /> {children}
    </p>
  );
}
