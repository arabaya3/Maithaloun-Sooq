import "server-only";

import { after } from "next/server";

/**
 * Posts new documents to the books once the response has gone out. Every admin mutation calls this, so
 * sales, purchases, payments, stock changes and delivered orders reach the journal without each flow
 * knowing about accounting. Posting is idempotent; anything missed is picked up by the next run.
 */
export function scheduleAccountingSync(): void {
  try {
    after(async () => {
      const { accountingService } =
        await import("@/features/admin/application/admin-services");
      await accountingService.syncQuietly();
    });
  } catch {
    // Outside a request (scripts, tests) there is nothing to schedule; the next sync catches up.
  }
}
