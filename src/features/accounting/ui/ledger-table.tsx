import { Money } from "@/features/admin/ui/kit";

import { sourceTypeLabels } from "../domain/journal";
import type { AccountLedger } from "../domain/reports";

/** Movements with a running balance; used for account ledgers and كشف حساب. */
export function LedgerTable({
  ledger,
  balanceLabel = "الرصيد",
}: {
  ledger: AccountLedger;
  balanceLabel?: string;
}) {
  return (
    <section className="admin-panel" aria-label="الحركات">
      <p className="admin-line">
        <span className="admin-line-main">رصيد أول الفترة</span>
        <strong className="admin-line-side">
          <Money agorot={ledger.openingAgorot} />
        </strong>
      </p>
      {ledger.rows.length ? (
        <div className="admin-table-wrap">
          <table className="admin-data-table admin-accounting-table">
            <thead>
              <tr>
                <th scope="col">التاريخ والبيان</th>
                <th scope="col" className="admin-accounting-wide">
                  مدين
                </th>
                <th scope="col" className="admin-accounting-wide">
                  دائن
                </th>
                <th scope="col">{balanceLabel}</th>
              </tr>
            </thead>
            <tbody>
              {ledger.rows.map((row) => (
                <tr
                  key={`${row.entryId}-${row.debitAgorot}-${row.creditAgorot}`}
                >
                  <th scope="row">
                    <bdi dir="ltr">{row.date}</bdi>
                    <br />
                    {row.description}
                    <br />
                    <small className="admin-muted">
                      {sourceTypeLabels[row.sourceType]}
                    </small>
                    <span className="admin-accounting-narrow">
                      {row.debitAgorot ? "مدين " : "دائن "}
                      <Money agorot={row.debitAgorot || row.creditAgorot} />
                    </span>
                  </th>
                  <td className="admin-accounting-wide">
                    {row.debitAgorot ? (
                      <Money agorot={row.debitAgorot} />
                    ) : null}
                  </td>
                  <td className="admin-accounting-wide">
                    {row.creditAgorot ? (
                      <Money agorot={row.creditAgorot} />
                    ) : null}
                  </td>
                  <td>
                    <Money agorot={row.balanceAgorot} />
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : (
        <p className="admin-empty">لا حركات في هذه الفترة.</p>
      )}
      <p className="admin-line admin-accounting-total">
        <strong className="admin-line-main">رصيد آخر الفترة</strong>
        <strong className="admin-line-side">
          <Money agorot={ledger.closingAgorot} />
        </strong>
      </p>
    </section>
  );
}
