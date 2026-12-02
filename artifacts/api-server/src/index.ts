import app from "./app";
import { logger } from "./lib/logger";
import { ensureSkuInventoryMovementTables } from "./lib/ensure-inventory-movement-tables";
import { ensureIntegrationErrorLogTable } from "./lib/integration-error-log";
import { startFullAlertsScheduler } from "./lib/full-alerts";
import { startFullStockSyncScheduler } from "./lib/full-stock-scheduler";

/** Replit / production usually set PORT; local `pnpm run dev` defaults to 8080. */
const rawPort = process.env.PORT?.trim() || "8080";

const port = Number(rawPort);

if (Number.isNaN(port) || port <= 0) {
  throw new Error(`Invalid PORT value: "${rawPort}"`);
}

app.listen(port, (err) => {
  if (err) {
    logger.error({ err }, "Error listening on port");
    process.exit(1);
  }

  logger.info({ port }, "Server listening");
  void ensureSkuInventoryMovementTables().catch((err) => {
    logger.error({ err }, "failed to ensure sku inventory movement tables");
  });
  void ensureIntegrationErrorLogTable().catch((err) => {
    logger.error({ err }, "failed to ensure integration error log table");
  });
  startFullAlertsScheduler();
  startFullStockSyncScheduler();
});
