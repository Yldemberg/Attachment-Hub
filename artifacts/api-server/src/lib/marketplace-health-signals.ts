import { and, desc, eq, inArray, sql } from "drizzle-orm";
import { ordersTable, productsTable } from "@workspace/db/schema";
import { getDb } from "./db";
import { ml } from "./mercadolivre";
import {
  ML_SIGNALS_LIMITS,
  claimIdOf,
  claimRowsFromSearch,
  claimText,
  httpStatusFromMlError,
  isDispatchShippingStatus,
  parseDelayTypes,
  parseReturnBody,
  parseSellerReputation,
  parseSlaBody,
  parseVisitsPayload,
  returnLookupPlan,
  sellerDeadline,
  shipmentLogisticKind,
  shipmentMatchesLogisticFilter,
  visitsQuery,
  type ParsedReputation,
  type VisitsQuery,
} from "./marketplace-health-ml";

export type SignalAccount = {
  id: string;
  name: string;
  mlUserId: string | null;
};

export type ReputationRow = ParsedReputation & {
  accountId: string;
  accountName: string;
  /** False quando o GET /users falhou. */
  available: boolean;
  /** False quando a resposta não trouxe seller_reputation. */
  reputationPresent: boolean;
};

export type ShipmentRow = {
  accountId: string;
  accountName: string;
  orderId: string;
  shipmentId: string;
  shippingStatus: string | null;
  expectedDate: string | null;
  slaStatus: string | null;
  service: string | null;
  delayTypes: string[] | null;
};

export type ShipmentReport = {
  unavailableReason: "full" | null;
  truncated: boolean;
  pendingExact: boolean;
  consulted: number;
  pendingNonFull: number;
  skippedUnknownLogistic: number;
  rows: ShipmentRow[];
};

export type ClaimRow = {
  accountId: string;
  accountName: string;
  claimId: string;
  type: string | null;
  status: string | null;
  dueDate: string | null;
  dueDateKnown: boolean;
  returnStatus: string | null;
  returnShippingStatus: string | null;
  /** false = 404 ou related_entities sem return; null = não consultado ou erro; true = corpo 200. */
  returnFound: boolean | null;
};

export type ClaimsReport = {
  available: boolean;
  countComplete: boolean;
  truncated: boolean;
  returnsTruncated: boolean;
  openCount: number | null;
  accountsFailed: number;
  rows: ClaimRow[];
};

export type VisitAccountRow = {
  accountId: string;
  accountName: string;
  available: boolean;
  totalVisits: number | null;
  dateFrom: string | null;
  dateTo: string | null;
};

export type VisitItemRow = {
  accountId: string;
  accountName: string;
  itemId: string;
  title: string | null;
  totalVisits: number | null;
  dateFrom: string | null;
  dateTo: string | null;
};

export type VisitsReport = {
  capped: boolean;
  queriedLast: number;
  ending: string;
  delayHours: number;
  maxDays: number;
  totalVisits: number | null;
  itemsTruncated: boolean;
  itemsConsulted: number;
  itemsNotConsulted: number;
  accounts: VisitAccountRow[];
  items: VisitItemRow[];
};

export type MarketplaceHealthSignals = {
  limits: typeof ML_SIGNALS_LIMITS;
  reputations: ReputationRow[];
  shipments: ShipmentReport;
  claims: ClaimsReport;
  visits: VisitsReport;
};

type MlRead<T> = { ok: true; data: T } | { ok: false; status: number | null };

function createLimiter(limit: number) {
  let active = 0;
  const queue: Array<() => void> = [];
  const acquire = () => new Promise<void>((resolve) => {
    if (active < limit) {
      active += 1;
      resolve();
      return;
    }
    queue.push(() => {
      active += 1;
      resolve();
    });
  });
  const release = () => {
    active -= 1;
    const next = queue.shift();
    if (next) next();
  };
  return async function limitRun<T>(task: () => Promise<T>): Promise<T> {
    await acquire();
    try {
      return await task();
    } finally {
      release();
    }
  };
}

async function readMl<T>(task: () => Promise<T>): Promise<MlRead<T>> {
  try {
    return { ok: true, data: await task() };
  } catch (error) {
    return { ok: false, status: httpStatusFromMlError(error) };
  }
}

function emptyReputation(account: SignalAccount, available: boolean): ReputationRow {
  return {
    accountId: account.id,
    accountName: account.name,
    available,
    reputationPresent: false,
    medal: null,
    medalKnown: false,
    levelId: null,
    levelKnown: false,
    realLevel: null,
    realLevelKnown: false,
    protectionEndDate: null,
    protectionKnown: false,
    claims: null,
    cancellations: null,
    delayedHandlingTime: null,
  };
}

async function loadReputation(
  account: SignalAccount,
  limitRun: <T>(task: () => Promise<T>) => Promise<T>,
): Promise<ReputationRow> {
  if (!account.mlUserId) return emptyReputation(account, false);
  const result = await limitRun(() => readMl(() => ml.get<unknown>(
    account.id,
    `/users/${encodeURIComponent(account.mlUserId!)}`,
  )));
  if (!result.ok) return emptyReputation(account, false);
  const parsed = parseSellerReputation(result.data);
  if (!parsed) return emptyReputation(account, true);
  return {
    accountId: account.id,
    accountName: account.name,
    available: true,
    reputationPresent: true,
    ...parsed,
  };
}

async function loadAccountVisits(
  account: SignalAccount,
  query: VisitsQuery,
  limitRun: <T>(task: () => Promise<T>) => Promise<T>,
): Promise<VisitAccountRow> {
  if (!account.mlUserId) {
    return {
      accountId: account.id,
      accountName: account.name,
      available: false,
      totalVisits: null,
      dateFrom: null,
      dateTo: null,
    };
  }
  const qs = new URLSearchParams({
    last: String(query.last),
    unit: "day",
    ending: query.ending,
  });
  const result = await limitRun(() => readMl(() => ml.get<unknown>(
    account.id,
    `/users/${encodeURIComponent(account.mlUserId!)}/items_visits/time_window?${qs.toString()}`,
  )));
  if (!result.ok) {
    return {
      accountId: account.id,
      accountName: account.name,
      available: false,
      totalVisits: null,
      dateFrom: null,
      dateTo: null,
    };
  }
  const parsed = parseVisitsPayload(result.data);
  return {
    accountId: account.id,
    accountName: account.name,
    available: true,
    totalVisits: parsed.total,
    dateFrom: parsed.dateFrom,
    dateTo: parsed.dateTo,
  };
}

async function loadShipments(
  accounts: SignalAccount[],
  logisticType: "all" | "full" | "flex" | "other",
  limitRun: <T>(task: () => Promise<T>) => Promise<T>,
): Promise<ShipmentReport> {
  const empty: ShipmentReport = {
    unavailableReason: logisticType === "full" ? "full" : null,
    truncated: false,
    pendingExact: true,
    consulted: 0,
    pendingNonFull: 0,
    skippedUnknownLogistic: 0,
    rows: [],
  };
  if (logisticType === "full" || accounts.length === 0) return empty;

  const db = getDb();
  const accountIds = accounts.map((account) => account.id);
  const names = new Map(accounts.map((account) => [account.id, account.name]));
  const where = and(
    inArray(ordersTable.accountId, accountIds),
    sql`${ordersTable.shippingId} is not null`,
    sql`lower(trim(coalesce(${ordersTable.shippingStatus}, ''))) in ('pending', 'handling', 'ready_to_ship')`,
    sql`lower(trim(coalesce(${ordersTable.status}, ''))) not in ('cancelled', 'canceled')`,
  );
  const [countRow, candidates] = await Promise.all([
    db.select({ count: sql<number>`cast(count(*) as int)` }).from(ordersTable).where(where),
    db.select({
      accountId: ordersTable.accountId,
      mlOrderId: ordersTable.mlOrderId,
      shippingId: ordersTable.shippingId,
      shippingStatus: ordersTable.shippingStatus,
      itemsJson: ordersTable.itemsJson,
    }).from(ordersTable).where(where)
      .orderBy(sql`${ordersTable.dateCreated} asc nulls last`)
      .limit(ML_SIGNALS_LIMITS.shipmentCandidatesMax),
  ]);
  const counted = Number(countRow[0]?.count ?? 0);
  const poolTruncated = counted > candidates.length;
  let skippedUnknownLogistic = 0;
  const eligible = candidates.filter((row) => {
    if (!isDispatchShippingStatus(row.shippingStatus) || row.shippingId == null) return false;
    const kind = shipmentLogisticKind(row.itemsJson);
    if (kind === "unknown") {
      skippedUnknownLogistic += 1;
      return false;
    }
    return shipmentMatchesLogisticFilter(kind, logisticType);
  });
  const consulted = eligible.slice(0, ML_SIGNALS_LIMITS.slaMax);
  const rows = await Promise.all(consulted.map(async (row) => {
    const shipmentId = String(row.shippingId);
    const sla = await limitRun(() => readMl(() => ml.get<unknown>(row.accountId, `/shipments/${shipmentId}/sla`)));
    const parsed = sla.ok ? parseSlaBody(sla.data) : { status: null, expectedDate: null, service: null };
    let delayTypes: string[] | null = null;
    if (sla.ok && parsed.status === "delayed") {
      const delays = await limitRun(() => readMl(() => ml.getWithHeaders<unknown>(
        row.accountId,
        `/shipments/${shipmentId}/delays`,
        { "x-format-new": "true" },
      )));
      if (!delays.ok && delays.status === 404) delayTypes = [];
      else if (!delays.ok) delayTypes = null;
      else delayTypes = parseDelayTypes(delays.data);
    } else if (sla.ok) {
      delayTypes = [];
    }
    return {
      accountId: row.accountId,
      accountName: names.get(row.accountId) ?? "Conta Mercado Livre",
      orderId: String(row.mlOrderId),
      shipmentId,
      shippingStatus: row.shippingStatus,
      expectedDate: parsed.expectedDate,
      slaStatus: parsed.status,
      service: parsed.service,
      delayTypes,
    } satisfies ShipmentRow;
  }));

  return {
    unavailableReason: null,
    truncated: poolTruncated || eligible.length > consulted.length,
    pendingExact: !poolTruncated,
    consulted: rows.length,
    pendingNonFull: eligible.length,
    skippedUnknownLogistic,
    rows,
  };
}

async function loadClaims(
  accounts: SignalAccount[],
  limitRun: <T>(task: () => Promise<T>) => Promise<T>,
): Promise<ClaimsReport> {
  if (accounts.length === 0) {
    return {
      available: true,
      countComplete: true,
      truncated: false,
      returnsTruncated: false,
      openCount: 0,
      accountsFailed: 0,
      rows: [],
    };
  }

  const parts = await Promise.all(accounts.map(async (account) => {
    if (!account.mlUserId) return { account, failed: true, truncated: false, total: null as number | null, claims: [] as unknown[] };
    const claims: unknown[] = [];
    let total: number | null = null;
    let truncated = false;
    for (let page = 0; page < ML_SIGNALS_LIMITS.claimsMaxPages; page += 1) {
      const qs = new URLSearchParams({
        status: "opened",
        limit: String(ML_SIGNALS_LIMITS.claimsPageSize),
        offset: String(page * ML_SIGNALS_LIMITS.claimsPageSize),
        sort: "last_updated:desc",
      });
      const result = await limitRun(() => readMl(() => ml.get<unknown>(
        account.id,
        `/post-purchase/v1/claims/search?${qs.toString()}`,
      )));
      if (!result.ok) {
        truncated = claims.length > 0;
        return { account, failed: claims.length === 0, truncated, total, claims };
      }
      const parsed = claimRowsFromSearch(result.data);
      if (!parsed.recognized) {
        truncated = claims.length > 0;
        return { account, failed: claims.length === 0, truncated, total, claims };
      }
      if (parsed.total != null) total = parsed.total;
      claims.push(...parsed.rows);
      const reached = total != null && claims.length >= total;
      if (parsed.rows.length < ML_SIGNALS_LIMITS.claimsPageSize || reached) {
        return { account, failed: false, truncated: false, total, claims };
      }
    }
    truncated = total == null || claims.length < total;
    return { account, failed: false, truncated, total, claims };
  }));

  const succeeded = parts.filter((part) => !part.failed);
  const fetchTargets = succeeded.flatMap((part) => part.claims.flatMap((claim) => {
    const claimId = claimIdOf(claim);
    if (!claimId || returnLookupPlan(claim) !== "fetch") return [];
    return [{ accountId: part.account.id, claimId }];
  }));
  const returnsTruncated = fetchTargets.length > ML_SIGNALS_LIMITS.returnsMax;
  const returnByClaim = new Map<string, { found: boolean | null; status: string | null; shippingStatus: string | null }>();
  await Promise.all(fetchTargets.slice(0, ML_SIGNALS_LIMITS.returnsMax).map(async (target) => {
    const result = await limitRun(() => readMl(() => ml.get<unknown>(
      target.accountId,
      `/post-purchase/v2/claims/${encodeURIComponent(target.claimId)}/returns`,
    )));
    const key = `${target.accountId}:${target.claimId}`;
    if (!result.ok && result.status === 404) {
      returnByClaim.set(key, { found: false, status: null, shippingStatus: null });
      return;
    }
    if (!result.ok) {
      returnByClaim.set(key, { found: null, status: null, shippingStatus: null });
      return;
    }
    const body = parseReturnBody(result.data);
    returnByClaim.set(key, { found: true, status: body.status, shippingStatus: body.shippingStatus });
  }));

  const rows: ClaimRow[] = [];
  for (const part of succeeded) {
    for (const claim of part.claims) {
      const claimId = claimIdOf(claim);
      if (!claimId) continue;
      const deadline = sellerDeadline(claim);
      const plan = returnLookupPlan(claim);
      const key = `${part.account.id}:${claimId}`;
      const lookedUp = returnByClaim.get(key);
      let returnFound: boolean | null = null;
      let returnStatus: string | null = null;
      let returnShippingStatus: string | null = null;
      if (plan === "absent") {
        returnFound = false;
      } else if (lookedUp) {
        returnFound = lookedUp.found;
        returnStatus = lookedUp.status;
        returnShippingStatus = lookedUp.shippingStatus;
      }
      rows.push({
        accountId: part.account.id,
        accountName: part.account.name,
        claimId,
        type: claimText(claim, "type"),
        status: claimText(claim, "status"),
        dueDate: deadline.dueDate,
        dueDateKnown: deadline.dueDateKnown,
        returnStatus,
        returnShippingStatus,
        returnFound,
      });
    }
  }

  const accountsFailed = parts.filter((part) => part.failed).length;
  const truncated = parts.some((part) => part.truncated);
  if (succeeded.length === 0) {
    return {
      available: false,
      countComplete: false,
      truncated,
      returnsTruncated,
      openCount: null,
      accountsFailed,
      rows: [],
    };
  }
  const openCount = succeeded.reduce((sum, part) => sum + (part.total ?? part.claims.length), 0);
  return {
    available: true,
    countComplete: accountsFailed === 0 && !parts.some((part) => part.truncated),
    truncated,
    returnsTruncated,
    openCount,
    accountsFailed,
    rows,
  };
}

async function loadItemVisits(
  accounts: SignalAccount[],
  listingStatus: "all" | "active" | "paused",
  query: VisitsQuery,
  limitRun: <T>(task: () => Promise<T>) => Promise<T>,
): Promise<{ items: VisitItemRow[]; itemsNotConsulted: number; itemsTruncated: boolean }> {
  if (accounts.length === 0) return { items: [], itemsNotConsulted: 0, itemsTruncated: false };
  const db = getDb();
  const names = new Map(accounts.map((account) => [account.id, account.name]));
  const filters = [
    inArray(productsTable.accountId, accounts.map((account) => account.id)),
    sql`${productsTable.mlItemId} is not null`,
    sql`trim(${productsTable.mlItemId}) <> ''`,
  ];
  if (listingStatus !== "all") filters.push(eq(productsTable.status, listingStatus));
  const where = and(...filters);
  const [countRow, selected] = await Promise.all([
    db.select({ count: sql<number>`cast(count(*) as int)` }).from(productsTable).where(where),
    db.select({
      accountId: productsTable.accountId,
      itemId: productsTable.mlItemId,
      title: productsTable.title,
    }).from(productsTable).where(where)
      .orderBy(desc(productsTable.soldQuantity))
      .limit(ML_SIGNALS_LIMITS.itemVisitsMax),
  ]);
  const total = Number(countRow[0]?.count ?? 0);
  const items = await Promise.all(selected.map(async (product) => {
    const itemId = product.itemId?.trim() || "";
    const qs = new URLSearchParams({
      last: String(query.last),
      unit: "day",
      ending: query.ending,
    });
    const result = itemId
      ? await limitRun(() => readMl(() => ml.get<unknown>(
        product.accountId,
        `/items/${encodeURIComponent(itemId)}/visits/time_window?${qs.toString()}`,
      )))
      : { ok: false as const, status: null };
    const parsed = result.ok ? parseVisitsPayload(result.data) : { total: null, dateFrom: null, dateTo: null };
    return {
      accountId: product.accountId,
      accountName: names.get(product.accountId) ?? "Conta Mercado Livre",
      itemId,
      title: product.title?.trim() || null,
      totalVisits: parsed.total,
      dateFrom: parsed.dateFrom,
      dateTo: parsed.dateTo,
    } satisfies VisitItemRow;
  }));
  return {
    items,
    itemsNotConsulted: Math.max(0, total - items.length),
    itemsTruncated: total > items.length,
  };
}

function visitsTotal(rows: VisitAccountRow[]): number | null {
  if (rows.length === 0) return null;
  let sum = 0;
  for (const row of rows) {
    if (!row.available || row.totalVisits == null) return null;
    sum += row.totalVisits;
  }
  return sum;
}

export async function loadMarketplaceHealthSignals(input: {
  accounts: SignalAccount[];
  dateFrom: string;
  dateTo: string;
  logisticType: "all" | "full" | "flex" | "other";
  listingStatus: "all" | "active" | "paused";
}): Promise<MarketplaceHealthSignals> {
  const limitRun = createLimiter(ML_SIGNALS_LIMITS.concurrency);
  const query = visitsQuery(input.dateFrom, input.dateTo);
  const [reputations, visitAccounts, shipments, claims, itemVisits] = await Promise.all([
    Promise.all(input.accounts.map((account) => loadReputation(account, limitRun))),
    Promise.all(input.accounts.map((account) => loadAccountVisits(account, query, limitRun))),
    loadShipments(input.accounts, input.logisticType, limitRun),
    loadClaims(input.accounts, limitRun),
    loadItemVisits(input.accounts, input.listingStatus, query, limitRun),
  ]);

  return {
    limits: ML_SIGNALS_LIMITS,
    reputations,
    shipments,
    claims,
    visits: {
      capped: query.capped,
      queriedLast: query.last,
      ending: query.ending,
      delayHours: ML_SIGNALS_LIMITS.visitsDelayHours,
      maxDays: ML_SIGNALS_LIMITS.visitsMaxDays,
      totalVisits: visitsTotal(visitAccounts),
      itemsTruncated: itemVisits.itemsTruncated,
      itemsConsulted: itemVisits.items.length,
      itemsNotConsulted: itemVisits.itemsNotConsulted,
      accounts: visitAccounts,
      items: itemVisits.items,
    },
  };
}
