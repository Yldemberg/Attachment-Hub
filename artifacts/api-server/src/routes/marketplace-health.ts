import { and, eq, inArray, sql } from "drizzle-orm";
import { Router } from "express";
import {
  accountsTable,
  marketplaceCatalogSnapshotsTable,
  ordersTable,
  productsTable,
} from "@workspace/db/schema";
import { getDb } from "../lib/db";
import { requireAuth } from "../lib/auth";
import { requireActivePlan } from "../lib/trial";
import { orderPaidLocalDateSp, PAID_ORDER_STATUSES } from "../lib/ml-order-report";
import {
  aggregateMarketplaceHealthRows,
  fillMarketplaceHealthDailySeries,
  toMarketplaceHealthMetric,
  type MarketplaceHealthSalesRow,
} from "../lib/marketplace-health-metrics";
import { loadMarketplaceHealthSignals } from "../lib/marketplace-health-signals";

const router = Router();
const auth = [requireAuth, requireActivePlan];
const MAX_RANGE_DAYS = 366;
const REPORT_TZ = "America/Sao_Paulo";

function isValidDateOnly(value: unknown): value is string {
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const date = new Date(`${value}T00:00:00.000Z`);
  return Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === value;
}

function daysBetweenInclusive(from: string, to: string): number {
  return (Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / 86_400_000 + 1;
}

function shiftDate(value: string, days: number): string {
  const date = new Date(`${value}T00:00:00.000Z`);
  date.setUTCDate(date.getUTCDate() + days);
  return date.toISOString().slice(0, 10);
}

function shiftCalendarMonth(value: string, months: number): string {
  const date = new Date(`${value}T00:00:00.000Z`);
  const originalDay = date.getUTCDate();
  date.setUTCDate(1);
  date.setUTCMonth(date.getUTCMonth() + months);
  const lastDay = new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth() + 1, 0)).getUTCDate();
  date.setUTCDate(Math.min(originalDay, lastDay));
  return date.toISOString().slice(0, 10);
}

function shiftCalendarYear(value: string, years: number): string {
  const date = new Date(`${value}T00:00:00.000Z`);
  const originalDay = date.getUTCDate();
  date.setUTCDate(1);
  date.setUTCFullYear(date.getUTCFullYear() + years);
  const lastDay = new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth() + 1, 0)).getUTCDate();
  date.setUTCDate(Math.min(originalDay, lastDay));
  return date.toISOString().slice(0, 10);
}

function todayInSaoPaulo(): string {
  return new Intl.DateTimeFormat("en-CA", {
    timeZone: REPORT_TZ,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(new Date());
}

function itemUnitsExpression() {
  return sql<number>`coalesce(sum((
    select sum(coalesce(nullif(item->>'quantity', '')::int, 0))
    from jsonb_array_elements(
      case when jsonb_typeof(${ordersTable.itemsJson}) = 'array'
        then ${ordersTable.itemsJson}
        else '[]'::jsonb
      end
    ) as items(item)
  )), 0)::int`;
}

router.get("/marketplace-health/summary", ...auth, async (req, res) => {
  try {
    const {
      account_id: accountId,
      date_from: dateFrom,
      date_to: dateTo,
      listing_status: rawListingStatus,
      logistic_type: rawLogisticType,
      account_type: rawAccountType,
      comparison_period: rawComparisonPeriod,
      comparison_from: comparisonFrom,
      comparison_to: comparisonTo,
    } = req.query as Record<string, string>;
    const listingStatus = rawListingStatus || "all";
    const logisticType = rawLogisticType || "all";
    const accountType = rawAccountType || "all";
    const comparisonPeriod = rawComparisonPeriod || "previous";

    if (!isValidDateOnly(dateFrom) || !isValidDateOnly(dateTo) || dateFrom > dateTo) {
      res.status(400).json({
        error: { code: "VALIDATION_ERROR", message: "Informe um intervalo de datas válido." },
      });
      return;
    }

    const periodDays = daysBetweenInclusive(dateFrom, dateTo);
    if (periodDays > MAX_RANGE_DAYS) {
      res.status(400).json({
        error: { code: "VALIDATION_ERROR", message: "O intervalo máximo é de 366 dias." },
      });
      return;
    }

    if (!["all", "active", "paused"].includes(listingStatus)
      || !["all", "full", "flex", "other"].includes(logisticType)
      || !["all", "owner", "prospect"].includes(accountType)
      || !["none", "previous", "previous_month", "previous_year", "custom"].includes(comparisonPeriod)) {
      res.status(400).json({
        error: { code: "VALIDATION_ERROR", message: "Um ou mais filtros são inválidos." },
      });
      return;
    }

    let comparisonDateFrom = "";
    let comparisonDateTo = "";
    if (comparisonPeriod === "custom") {
      if (!isValidDateOnly(comparisonFrom) || !isValidDateOnly(comparisonTo) || comparisonFrom > comparisonTo
        || daysBetweenInclusive(comparisonFrom, comparisonTo) !== periodDays
        || daysBetweenInclusive(comparisonFrom, comparisonTo) > MAX_RANGE_DAYS) {
        res.status(400).json({
          error: { code: "VALIDATION_ERROR", message: "Informe um intervalo de comparação válido com a mesma duração, até 366 dias." },
        });
        return;
      }
      comparisonDateFrom = comparisonFrom;
      comparisonDateTo = comparisonTo;
    } else if (comparisonPeriod === "previous_month") {
      comparisonDateFrom = shiftCalendarMonth(dateFrom, -1);
      comparisonDateTo = shiftCalendarMonth(dateTo, -1);
    } else if (comparisonPeriod === "previous_year") {
      comparisonDateFrom = shiftCalendarYear(dateFrom, -1);
      comparisonDateTo = shiftCalendarYear(dateTo, -1);
    } else if (comparisonPeriod === "previous") {
      comparisonDateFrom = shiftDate(dateFrom, -periodDays);
      comparisonDateTo = shiftDate(dateFrom, -1);
    }

    const db = getDb();
    const accountFilters = [
      eq(accountsTable.userId, req.user!.id),
      eq(accountsTable.platform, "mercadolivre"),
    ];
    if (accountId) accountFilters.push(eq(accountsTable.id, accountId));
    if (accountType !== "all") accountFilters.push(eq(accountsTable.accountType, accountType));
    const ownedMarketplaceAccounts = await db
      .select({
        id: accountsTable.id,
        nickname: accountsTable.mlNickname,
        mlUserId: accountsTable.mlUserId,
        accountType: accountsTable.accountType,
        lastSyncAt: accountsTable.lastSyncAt,
      })
      .from(accountsTable)
      .where(and(...accountFilters));
    const scopedAccountIds = ownedMarketplaceAccounts.map((account) => account.id);
    const accountNames = new Map(
      ownedMarketplaceAccounts.map((account) => [
        account.id,
        account.nickname || account.mlUserId || "Conta Mercado Livre",
      ]),
    );

    let catalog = {
      activeListings: 0,
      pausedListings: 0,
      fullListings: 0,
      flexListings: 0,
      totalListings: 0,
      uniqueSkus: 0,
      averageListingsPerSku: 0,
      missingSkuListings: 0,
    };
    let snapshots: Array<{
      date: string;
      activeListings: number;
      pausedListings: number;
      fullListings: number;
      flexListings: number;
    }> = [];
    let currentRows: MarketplaceHealthSalesRow[] = [];
    let previousRows: MarketplaceHealthSalesRow[] = [];

    if (scopedAccountIds.length > 0) {
      const productFilters = [inArray(productsTable.accountId, scopedAccountIds)];
      if (listingStatus !== "all") productFilters.push(eq(productsTable.status, listingStatus));
      if (logisticType === "full") productFilters.push(eq(productsTable.isFull, true));
      if (logisticType === "flex") productFilters.push(eq(productsTable.isFlex, true));
      if (logisticType === "other") {
        productFilters.push(eq(productsTable.isFull, false), eq(productsTable.isFlex, false));
      }

      const [catalogRows] = await db
        .select({
          activeListings: sql<number>`cast(count(*) filter (where ${productsTable.status} = 'active') as int)`,
          pausedListings: sql<number>`cast(count(*) filter (where ${productsTable.status} = 'paused') as int)`,
          fullListings: sql<number>`cast(count(*) filter (where ${productsTable.status} = 'active' and ${productsTable.isFull}) as int)`,
          flexListings: sql<number>`cast(count(*) filter (where ${productsTable.status} = 'active' and ${productsTable.isFlex}) as int)`,
          totalListings: sql<number>`cast(count(*) as int)`,
        })
        .from(productsTable)
        .where(and(...productFilters));
      catalog = {
        activeListings: catalogRows?.activeListings ?? 0,
        pausedListings: catalogRows?.pausedListings ?? 0,
        fullListings: catalogRows?.fullListings ?? 0,
        flexListings: catalogRows?.flexListings ?? 0,
        totalListings: catalogRows?.totalListings ?? 0,
        uniqueSkus: 0,
        averageListingsPerSku: 0,
        missingSkuListings: 0,
      };

      const skuSummaryResult = await db.execute(sql`
        WITH sku_pairs AS (
          SELECT ${productsTable.id} AS listing_id, lower(trim(${productsTable.sku})) AS sku
          FROM ${productsTable}
          WHERE ${and(...productFilters)}
          UNION ALL
          SELECT ${productsTable.id} AS listing_id, lower(trim(variation->>'sku')) AS sku
          FROM ${productsTable}
          CROSS JOIN LATERAL jsonb_array_elements(
            CASE
              WHEN jsonb_typeof(${productsTable.variationsJson}) = 'array' THEN ${productsTable.variationsJson}
              ELSE '[]'::jsonb
            END
          ) AS variations(variation)
          WHERE ${and(...productFilters)}
        ),
        distinct_pairs AS (
          SELECT DISTINCT listing_id, sku
          FROM sku_pairs
          WHERE sku IS NOT NULL AND sku <> ''
        )
        SELECT
          (SELECT count(DISTINCT sku)::int FROM distinct_pairs) AS "uniqueSkus",
          (SELECT count(*)::int FROM distinct_pairs) AS "skuListingPairs",
          (SELECT count(DISTINCT listing_id)::int FROM distinct_pairs) AS "listingsWithSku"
      `) as { rows?: Array<{ uniqueSkus: number; skuListingPairs: number; listingsWithSku: number }> };
      const skuSummary = skuSummaryResult.rows?.[0];
      catalog.uniqueSkus = Number(skuSummary?.uniqueSkus ?? 0);
      catalog.averageListingsPerSku = catalog.uniqueSkus
        ? Math.round((Number(skuSummary?.skuListingPairs ?? 0) / catalog.uniqueSkus) * 100) / 100
        : 0;
      catalog.missingSkuListings = Math.max(0, catalog.totalListings - Number(skuSummary?.listingsWithSku ?? 0));

      const snapshotCounts = await db
        .select({
          accountId: productsTable.accountId,
          activeListings: sql<number>`cast(count(*) filter (where ${productsTable.status} = 'active') as int)`,
          pausedListings: sql<number>`cast(count(*) filter (where ${productsTable.status} = 'paused') as int)`,
          fullListings: sql<number>`cast(count(*) filter (where ${productsTable.status} = 'active' and ${productsTable.isFull}) as int)`,
          flexListings: sql<number>`cast(count(*) filter (where ${productsTable.status} = 'active' and ${productsTable.isFlex}) as int)`,
          totalListings: sql<number>`cast(count(*) as int)`,
        })
        .from(productsTable)
        .where(inArray(productsTable.accountId, scopedAccountIds))
        .groupBy(productsTable.accountId);

      const snapshotDate = todayInSaoPaulo();
      const countsByAccount = new Map(snapshotCounts.map((row) => [row.accountId, row]));
      await db
        .insert(marketplaceCatalogSnapshotsTable)
        .values(scopedAccountIds.map((id) => ({
          accountId: id,
          snapshotDate,
          activeListings: countsByAccount.get(id)?.activeListings ?? 0,
          pausedListings: countsByAccount.get(id)?.pausedListings ?? 0,
          fullListings: countsByAccount.get(id)?.fullListings ?? 0,
          flexListings: countsByAccount.get(id)?.flexListings ?? 0,
          totalListings: countsByAccount.get(id)?.totalListings ?? 0,
        })))
        .onConflictDoNothing({
          target: [
            marketplaceCatalogSnapshotsTable.accountId,
            marketplaceCatalogSnapshotsTable.snapshotDate,
          ],
        });

      const snapshotRows = await db
        .select({
          date: marketplaceCatalogSnapshotsTable.snapshotDate,
          activeListings: sql<number>`cast(sum(${marketplaceCatalogSnapshotsTable.activeListings}) as int)`,
          pausedListings: sql<number>`cast(sum(${marketplaceCatalogSnapshotsTable.pausedListings}) as int)`,
          fullListings: sql<number>`cast(sum(${marketplaceCatalogSnapshotsTable.fullListings}) as int)`,
          flexListings: sql<number>`cast(sum(${marketplaceCatalogSnapshotsTable.flexListings}) as int)`,
        })
        .from(marketplaceCatalogSnapshotsTable)
        .where(and(
          inArray(marketplaceCatalogSnapshotsTable.accountId, scopedAccountIds),
          sql`${marketplaceCatalogSnapshotsTable.snapshotDate} >= cast(${dateFrom} as date)`,
          sql`${marketplaceCatalogSnapshotsTable.snapshotDate} <= cast(${dateTo} as date)`,
        ))
        .groupBy(marketplaceCatalogSnapshotsTable.snapshotDate)
        .orderBy(marketplaceCatalogSnapshotsTable.snapshotDate);
      snapshots = snapshotRows;

      const paidRowsForRange = async (from: string, to: string): Promise<MarketplaceHealthSalesRow[]> => db
        .select({
          accountId: ordersTable.accountId,
          date: sql<string>`to_char(timezone('America/Sao_Paulo', coalesce(${ordersTable.dateClosed}, ${ordersTable.dateCreated})), 'YYYY-MM-DD')`,
          gmv: sql<number>`coalesce(sum(cast(${ordersTable.totalAmount} as numeric)), 0)::float8`,
          orders: sql<number>`cast(count(*) as int)`,
          units: itemUnitsExpression(),
        })
        .from(ordersTable)
        .where(and(
          inArray(ordersTable.accountId, scopedAccountIds),
          inArray(ordersTable.status, [...PAID_ORDER_STATUSES]),
          sql`${orderPaidLocalDateSp} >= cast(${from} as date)`,
          sql`${orderPaidLocalDateSp} <= cast(${to} as date)`,
        ))
        .groupBy(
          ordersTable.accountId,
          sql`to_char(timezone('America/Sao_Paulo', coalesce(${ordersTable.dateClosed}, ${ordersTable.dateCreated})), 'YYYY-MM-DD')`,
        )
        .orderBy(sql`to_char(timezone('America/Sao_Paulo', coalesce(${ordersTable.dateClosed}, ${ordersTable.dateCreated})), 'YYYY-MM-DD')`);

      const filteredPaidItemRowsForRange = async (from: string, to: string): Promise<MarketplaceHealthSalesRow[]> => {
        const statuses = sql.join(PAID_ORDER_STATUSES.map((status) => sql`${status}`), sql`, `);
        const result = await db.execute(sql`
          SELECT
            orders.account_id::text AS "accountId",
            to_char(timezone('America/Sao_Paulo', coalesce(orders.date_closed, orders.date_created)), 'YYYY-MM-DD') AS date,
            coalesce(sum(
              coalesce(nullif(items.item->>'price', '')::numeric, 0)
              * coalesce(nullif(items.item->>'quantity', '')::numeric, 0)
            ), 0)::float8 AS gmv,
            count(DISTINCT orders.id)::int AS orders,
            coalesce(sum(coalesce(nullif(items.item->>'quantity', '')::int, 0)), 0)::int AS units
          FROM orders
          CROSS JOIN LATERAL jsonb_array_elements(
            CASE
              WHEN jsonb_typeof(orders.items_json) = 'array' THEN orders.items_json
              ELSE '[]'::jsonb
            END
          ) AS items(item)
          LEFT JOIN products
            ON products.account_id = orders.account_id
            AND products.ml_item_id = items.item->>'item_id'
          WHERE orders.account_id IN (${sql.join(scopedAccountIds.map((id) => sql`${id}`), sql`, `)})
            AND orders.status IN (${statuses})
            AND timezone('America/Sao_Paulo', coalesce(orders.date_closed, orders.date_created))::date
              BETWEEN ${from}::date AND ${to}::date
            AND (${listingStatus} = 'all' OR products.status = ${listingStatus})
            AND (
              ${logisticType} = 'all'
              OR (${logisticType} = 'full' AND products.is_full = true)
              OR (${logisticType} = 'flex' AND products.is_flex = true)
              OR (${logisticType} = 'other' AND products.is_full = false AND products.is_flex = false)
            )
          GROUP BY orders.account_id, date
          ORDER BY date
        `) as { rows?: MarketplaceHealthSalesRow[] };
        return result.rows ?? [];
      };
      const salesRowsForRange = listingStatus === "all" && logisticType === "all"
        ? paidRowsForRange
        : filteredPaidItemRowsForRange;

      currentRows = await salesRowsForRange(dateFrom, dateTo);
      if (comparisonPeriod !== "none") {
        previousRows = await salesRowsForRange(comparisonDateFrom, comparisonDateTo);
      }
    }

    const currentAggregate = aggregateMarketplaceHealthRows(currentRows);
    const previousAggregate = aggregateMarketplaceHealthRows(previousRows);
    const dailySales = fillMarketplaceHealthDailySeries(dateFrom, dateTo, currentAggregate.byDate);
    const comparisonDailySales = comparisonPeriod === "none"
      ? []
      : fillMarketplaceHealthDailySeries(comparisonDateFrom, comparisonDateTo, previousAggregate.byDate);

    res.json({
      period: { dateFrom, dateTo },
      accounts: ownedMarketplaceAccounts.map((account) => ({
        id: account.id,
        name: accountNames.get(account.id),
        accountType: account.accountType,
        lastSyncAt: account.lastSyncAt,
      })),
      sales: currentAggregate.metrics,
      previousSales: previousAggregate.metrics,
      catalog: { ...catalog, snapshots },
      dailySales,
      comparisonDailySales,
      salesByAccount: ownedMarketplaceAccounts.map((account) => {
        const row = currentAggregate.byAccount.get(account.id) ?? { gmv: 0, orders: 0, units: 0 };
        return {
          accountId: account.id,
          accountName: accountNames.get(account.id),
          ...toMarketplaceHealthMetric(row.gmv, row.orders, row.units),
        };
      }),
      availability: {
        visits: false,
        conversionRate: false,
        listingQuality: false,
        snapshotHistory: snapshots.length > 1,
      },
    });
  } catch (err) {
    req.log.error({ err }, "Failed to get marketplace health summary");
    res.status(500).json({ error: { code: "INTERNAL_ERROR", message: "Internal server error" } });
  }
});

router.get("/marketplace-health/signals", ...auth, async (req, res) => {
  try {
    const {
      account_id: accountId,
      date_from: dateFrom,
      date_to: dateTo,
      listing_status: rawListingStatus,
      logistic_type: rawLogisticType,
      account_type: rawAccountType,
    } = req.query as Record<string, string>;
    const listingStatus = rawListingStatus || "all";
    const logisticType = rawLogisticType || "all";
    const accountType = rawAccountType || "all";

    if (!isValidDateOnly(dateFrom) || !isValidDateOnly(dateTo) || dateFrom > dateTo) {
      res.status(400).json({
        error: { code: "VALIDATION_ERROR", message: "Informe um intervalo de datas válido." },
      });
      return;
    }
    if (daysBetweenInclusive(dateFrom, dateTo) > MAX_RANGE_DAYS) {
      res.status(400).json({
        error: { code: "VALIDATION_ERROR", message: "O intervalo máximo é de 366 dias." },
      });
      return;
    }
    if (!["all", "active", "paused"].includes(listingStatus)
      || !["all", "full", "flex", "other"].includes(logisticType)
      || !["all", "owner", "prospect"].includes(accountType)) {
      res.status(400).json({
        error: { code: "VALIDATION_ERROR", message: "Um ou mais filtros são inválidos." },
      });
      return;
    }

    const db = getDb();
    const accountFilters = [
      eq(accountsTable.userId, req.user!.id),
      eq(accountsTable.platform, "mercadolivre"),
    ];
    if (accountId) accountFilters.push(eq(accountsTable.id, accountId));
    if (accountType !== "all") accountFilters.push(eq(accountsTable.accountType, accountType));
    const accounts = await db
      .select({
        id: accountsTable.id,
        nickname: accountsTable.mlNickname,
        mlUserId: accountsTable.mlUserId,
      })
      .from(accountsTable)
      .where(and(...accountFilters));

    const signals = await loadMarketplaceHealthSignals({
      accounts: accounts.map((account) => ({
        id: account.id,
        name: account.nickname || account.mlUserId || "Conta Mercado Livre",
        mlUserId: account.mlUserId,
      })),
      dateFrom,
      dateTo,
      listingStatus: listingStatus as "all" | "active" | "paused",
      logisticType: logisticType as "all" | "full" | "flex" | "other",
    });
    res.json(signals);
  } catch (err) {
    req.log.error({ err }, "Failed to get marketplace health signals");
    res.status(500).json({ error: { code: "INTERNAL_ERROR", message: "Internal server error" } });
  }
});

export default router;
