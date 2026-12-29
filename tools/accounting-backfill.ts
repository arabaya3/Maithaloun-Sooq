// Posts every historical sale, purchase, payment, stock change and delivered order to the books.
// Safe to run any number of times: each document is posted once (unique source key).
//   pnpm accounting:backfill           dry run: shows what would be posted
//   pnpm accounting:backfill --apply   posts it
import { config } from "dotenv";

import { AccountingService } from "../src/features/accounting/application/accounting-service";
import { createDatabaseConnection } from "../src/server/db/database";

config({ path: ".env.local", quiet: true });

const databaseUrl = process.env.DATABASE_URL;
if (!databaseUrl) throw new Error("DATABASE_URL is required");
const apply = process.argv.includes("--apply");
const target = new URL(databaseUrl);
console.log(
  `Database: ${target.hostname}:${target.port || "(default)"}${target.pathname}`,
);

const connection = createDatabaseConnection(databaseUrl, 1);
try {
  const service = new AccountingService(connection.db);
  const pending = await service.pendingByType();
  console.log("Documents not yet in the books:", pending);
  if (!apply) {
    console.log("Dry run. Run again with --apply to post them.");
  } else {
    const result = await service.sync();
    console.log(`Posted ${result.posted} entries.`);
    if (result.failed.length) {
      console.error("Not posted:", result.failed);
      process.exitCode = 1;
    }
  }
} finally {
  await connection.client.end();
}
