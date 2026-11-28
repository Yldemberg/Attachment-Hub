export type MarketplaceHealthSalesRow = {
  accountId: string;
  date: string;
  gmv: number;
  orders: number;
  units: number;
};

export type MarketplaceHealthMetric = {
  gmv: number;
  orders: number;
  units: number;
  averageOrderValue: number;
};

export function toMarketplaceHealthMetric(
  gmv: number,
  orders: number,
  units: number,
): MarketplaceHealthMetric {
  return {
    gmv: Math.round(gmv * 100) / 100,
    orders,
    units,
    averageOrderValue: orders ? Math.round((gmv / orders) * 100) / 100 : 0,
  };
}

export function aggregateMarketplaceHealthRows(rows: MarketplaceHealthSalesRow[]) {
  const byDate = new Map<string, { gmv: number; orders: number; units: number }>();
  const byAccount = new Map<string, { gmv: number; orders: number; units: number }>();
  let gmv = 0;
  let orders = 0;
  let units = 0;

  for (const row of rows) {
    const rowGmv = Number(row.gmv || 0);
    const rowOrders = Number(row.orders || 0);
    const rowUnits = Number(row.units || 0);
    gmv += rowGmv;
    orders += rowOrders;
    units += rowUnits;

    const dateTotal = byDate.get(row.date) ?? { gmv: 0, orders: 0, units: 0 };
    dateTotal.gmv += rowGmv;
    dateTotal.orders += rowOrders;
    dateTotal.units += rowUnits;
    byDate.set(row.date, dateTotal);

    const accountTotal = byAccount.get(row.accountId) ?? { gmv: 0, orders: 0, units: 0 };
    accountTotal.gmv += rowGmv;
    accountTotal.orders += rowOrders;
    accountTotal.units += rowUnits;
    byAccount.set(row.accountId, accountTotal);
  }

  return {
    metrics: toMarketplaceHealthMetric(gmv, orders, units),
    byDate,
    byAccount,
  };
}

function shiftDate(value: string, days: number): string {
  const date = new Date(`${value}T00:00:00.000Z`);
  date.setUTCDate(date.getUTCDate() + days);
  return date.toISOString().slice(0, 10);
}

export function fillMarketplaceHealthDailySeries(
  from: string,
  to: string,
  byDate: Map<string, { gmv: number; orders: number; units: number }>,
) {
  const dates: Array<{ date: string; gmv: number; orders: number; units: number }> = [];
  for (let current = from; current <= to; current = shiftDate(current, 1)) {
    const row = byDate.get(current) ?? { gmv: 0, orders: 0, units: 0 };
    dates.push({
      date: current,
      gmv: Math.round(row.gmv * 100) / 100,
      orders: row.orders,
      units: row.units,
    });
  }
  return dates;
}
