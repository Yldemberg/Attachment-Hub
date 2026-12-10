import type { ReactNode } from "react";
import type { MarketplaceHealthSignals } from "@workspace/api-client-react";
import {
  claimTypeLabel,
  delayLabel,
  dueLabel,
  returnLabel,
  slaLabel,
  visitsCount,
} from "@/lib/signals-copy";

const integer = (value: number) => new Intl.NumberFormat("pt-BR").format(value);

function ReportTable({ caption, children }: { caption: string; children: ReactNode }) {
  return (
    <div className="report-scroll">
      <table className="report-table">
        <caption className="sr-only">{caption}</caption>
        {children}
      </table>
    </div>
  );
}

function windowText(from: string | null | undefined, to: string | null | undefined): string {
  if (!from || !to) return "Janela indisponível";
  const label = (value: string) => {
    const [year, month, day] = value.split("-").map(Number);
    if (!year || !month || !day) return value;
    return new Date(year, month - 1, day).toLocaleDateString("pt-BR", { day: "2-digit", month: "short" }).replace(".", "");
  };
  return `${label(from)} a ${label(to)}`;
}

export const demoMarketplaceSignals: MarketplaceHealthSignals = {
  limits: {
    concurrency: 4,
    slaMax: 40,
    shipmentCandidatesMax: 400,
    claimsPageSize: 50,
    claimsMaxPages: 4,
    returnsMax: 40,
    itemVisitsMax: 80,
    visitsMaxDays: 150,
    visitsDelayHours: 48,
    adsMetricsMaxDays: 90,
  },
  reputations: [{
    accountId: "demo-vila",
    accountName: "Vila do Norte",
    available: true,
    reputationPresent: true,
    medal: "gold",
    medalKnown: true,
    levelId: "5_green",
    levelKnown: true,
    realLevel: "red",
    realLevelKnown: true,
    protectionEndDate: "2026-12-27T00:00:00.000-03:00",
    protectionKnown: true,
    claims: { period: "60 days", rate: 0, value: 0, excluded: { realRate: 0.012, realValue: 2 } },
    cancellations: { period: "60 days", rate: 0.004, value: 1, excluded: null },
    delayedHandlingTime: { period: "60 days", rate: 0, value: 0, excluded: null },
  }],
  shipments: {
    unavailableReason: null,
    truncated: false,
    pendingExact: true,
    consulted: 1,
    pendingNonFull: 1,
    skippedUnknownLogistic: 0,
    rows: [{
      accountId: "demo-vila",
      accountName: "Vila do Norte",
      orderId: "2000001",
      shipmentId: "43416180080",
      shippingStatus: "ready_to_ship",
      expectedDate: "2026-12-09T23:59:59-03:00",
      slaStatus: "delayed",
      service: "xd_same_day",
      delayTypes: ["sla_delayed"],
    }],
  },
  claims: {
    available: true,
    countComplete: true,
    truncated: false,
    returnsTruncated: false,
    openCount: 1,
    accountsFailed: 0,
    rows: [{
      accountId: "demo-vila",
      accountName: "Vila do Norte",
      claimId: "5298893830",
      type: "return",
      status: "opened",
      dueDate: "2026-12-12T18:00:00.000-03:00",
      dueDateKnown: true,
      returnStatus: "opened",
      returnShippingStatus: "ready_to_ship",
      returnFound: true,
    }],
  },
  visits: {
    capped: false,
    queriedLast: 30,
    ending: "2026-12-10",
    delayHours: 48,
    maxDays: 150,
    totalVisits: 1280,
    itemsTruncated: true,
    itemsConsulted: 1,
    itemsNotConsulted: 12,
    accounts: [{
      accountId: "demo-vila",
      accountName: "Vila do Norte",
      available: true,
      totalVisits: 1280,
      dateFrom: "2026-11-11",
      dateTo: "2026-12-10",
    }],
    items: [{
      accountId: "demo-vila",
      accountName: "Vila do Norte",
      itemId: "MLB1001",
      title: "Mochila urbana 20 L",
      totalVisits: 86,
      dateFrom: "2026-11-11",
      dateTo: "2026-12-10",
    }],
  },
};

export function isMarketplaceSignals(value: unknown): value is MarketplaceHealthSignals {
  if (!value || typeof value !== "object") return false;
  const row = value as MarketplaceHealthSignals;
  return Array.isArray(row.reputations)
    && row.shipments != null
    && row.claims != null
    && Array.isArray(row.visits?.accounts);
}

export function DiagnosisSignals({
  ownerView,
  data,
}: {
  ownerView: boolean;
  data: MarketplaceHealthSignals | null;
}) {
  if (!ownerView || !data) {
    return (
      <section className="report-section" aria-label="Sinais do Mercado Livre">
        <h2>Reputação, envios e visitas</h2>
        <p className="report-prose">Esses sinais ficam na visão de contas próprias do Mercado Livre.</p>
      </section>
    );
  }

  const several = data.reputations.length > 1 || data.visits.accounts.length > 1;
  const shipments = data.shipments;
  const claims = data.claims;
  const visits = data.visits;

  return (
    <>
      <section className="report-section" aria-label="Envios a despachar" data-testid="section-shipments">
        <h2>Envios a despachar</h2>
        <p className="report-kicker">Somente envios que não são Full, com prazo de GET /shipments/{"{id}"}/sla. Atrasado consulta também /delays. O horário é o de Brasília.</p>
        {shipments.unavailableReason === "full" ? <p className="report-prose">O filtro está em Full. O SLA de despacho não se aplica a envios Fulfillment.</p> : null}
        {shipments.unavailableReason !== "full" && shipments.rows.length === 0 ? <p className="report-prose" data-testid="shipments-empty">Nenhum envio não-Full pendente de despacho nesta leitura.</p> : null}
        {shipments.rows.length > 0 ? (
          <ReportTable caption="Envios não-Full pendentes, prazo e SLA">
            <thead>
              <tr>
                {several ? <th>Conta</th> : null}
                <th>Pedido</th>
                <th>Previsto</th>
                <th>SLA</th>
                <th>Atraso</th>
              </tr>
            </thead>
            <tbody>
              {shipments.rows.map((row) => (
                <tr key={`${row.accountId}-${row.shipmentId}`} data-testid={`shipment-row-${row.shipmentId}`}>
                  {several ? <td>{row.accountName}</td> : null}
                  <td className="name"><a href="/orders">{row.orderId}</a></td>
                  <td>{row.expectedDate ? dueLabel(row.expectedDate, true) : "Indisponível"}</td>
                  <td>{slaLabel(row.slaStatus ?? null, row.service ?? null)}</td>
                  <td>{delayLabel(row.slaStatus ?? null, row.delayTypes ?? null)}</td>
                </tr>
              ))}
            </tbody>
          </ReportTable>
        ) : null}
        {shipments.skippedUnknownLogistic > 0 ? <p className="report-note">{integer(shipments.skippedUnknownLogistic)} {shipments.skippedUnknownLogistic === 1 ? "envio pendente ficou de fora" : "envios pendentes ficaram de fora"}: o pedido não tem modalidade gravada, então o SLA não foi consultado.</p> : null}
        {shipments.truncated ? <p className="report-note">A consulta de SLA parou em {integer(shipments.consulted)} envios{shipments.pendingExact ? ` de ${integer(shipments.pendingNonFull)}` : ""}. O restante não entra como zero.</p> : null}
      </section>

      <section className="report-section" aria-label="Reclamações e devoluções" data-testid="section-claims">
        <h2>Reclamações e devoluções</h2>
        <p className="report-kicker">Abertas em GET /post-purchase/v1/claims/search. O prazo é o due_date do vendedor. A devolução vem de GET /post-purchase/v2/claims/{"{id}"}/returns quando o tipo ou related_entities indicam return.</p>
        {!claims.available ? <p className="report-prose" role="alert">Reclamações indisponíveis nesta consulta.</p> : null}
        {claims.available && claims.rows.length === 0 ? <p className="report-prose" data-testid="claims-empty">{claims.countComplete ? "Nenhuma reclamação aberta." : "A busca de reclamações não fechou. Nada aqui é zero."}</p> : null}
        {claims.rows.length > 0 ? (
          <ReportTable caption="Reclamações abertas, prazo e devolução">
            <thead>
              <tr>
                {several ? <th>Conta</th> : null}
                <th>Reclamação</th>
                <th>Tipo</th>
                <th>Prazo</th>
                <th>Devolução</th>
              </tr>
            </thead>
            <tbody>
              {claims.rows.map((row) => (
                <tr key={`${row.accountId}-${row.claimId}`} data-testid={`claim-row-${row.claimId}`}>
                  {several ? <td>{row.accountName}</td> : null}
                  <td className="name">{row.claimId}</td>
                  <td>{claimTypeLabel(row.type ?? null)}</td>
                  <td>{dueLabel(row.dueDate ?? null, row.dueDateKnown)}</td>
                  <td>{returnLabel(row.returnStatus ?? null, row.returnShippingStatus ?? null, row.returnFound ?? null)}</td>
                </tr>
              ))}
            </tbody>
          </ReportTable>
        ) : null}
        {claims.returnsTruncated ? <p className="report-note">A consulta de devoluções parou em {integer(data.limits.returnsMax)} reclamações. As demais ficam com devolução indisponível, não como ausência.</p> : null}
        {claims.truncated ? <p className="report-note">A busca de reclamações passou do teto de {integer(data.limits.claimsPageSize * data.limits.claimsMaxPages)} por conta.</p> : null}
      </section>

      <section className="report-section" aria-label="Visitas" data-testid="section-visits">
        <h2>Visitas</h2>
        <p className="report-kicker">
          Conta em GET /users/{"{id}"}/items_visits/time_window e anúncio em GET /items/{"{id}"}/visits/time_window.
          {" "}A API atrasa até {integer(visits.delayHours)} horas e aceita no máximo {integer(visits.maxDays)} dias.
          {" "}Esta abertura pediu os últimos {integer(visits.queriedLast)} dias até {windowText(visits.ending, visits.ending).split(" a ").at(-1)}.
          {visits.capped ? " O filtro era mais longo, então a janela foi cortada." : ""}
          {" "}Isso não é a conversão da Central do Vendedor.
        </p>
        {visits.accounts.length > 0 ? (
          <ReportTable caption="Visitas por conta na janela consultada">
            <thead>
              <tr><th>Conta</th><th className="num">Visitas</th><th>Janela</th></tr>
            </thead>
            <tbody>
              {visits.accounts.map((row) => (
                <tr key={row.accountId} data-testid={`visits-account-${row.accountId}`}>
                  <td>{row.accountName}</td>
                  <td className="num">{visitsCount(row.totalVisits, row.available)}</td>
                  <td>{windowText(row.dateFrom, row.dateTo)}</td>
                </tr>
              ))}
              {visits.totalVisits != null && visits.accounts.length > 1 ? (
                <tr>
                  <td>Total das contas lidas</td>
                  <td className="num">{integer(visits.totalVisits)}</td>
                  <td>{visits.capped ? "Janela cortada em 150 dias" : "Soma só das contas com leitura completa"}</td>
                </tr>
              ) : null}
            </tbody>
          </ReportTable>
        ) : <p className="report-prose">Nenhuma conta Mercado Livre nesta seleção.</p>}
        {visits.items.length > 0 ? (
          <div style={{ marginTop: 18 }}>
            <ReportTable caption="Visitas por anúncio na mesma janela">
              <thead>
                <tr>
                  {several ? <th>Conta</th> : null}
                  <th>Anúncio</th>
                  <th className="num">Visitas</th>
                  <th>Janela</th>
                </tr>
              </thead>
              <tbody>
                {visits.items.map((row) => (
                  <tr key={`${row.accountId}-${row.itemId}`}>
                    {several ? <td>{row.accountName}</td> : null}
                    <td className="name">{row.title?.trim() || row.itemId}</td>
                    <td className="num">{visitsCount(row.totalVisits)}</td>
                    <td>{windowText(row.dateFrom, row.dateTo)}</td>
                  </tr>
                ))}
              </tbody>
            </ReportTable>
          </div>
        ) : null}
        {visits.itemsTruncated ? <p className="report-note">A tabela de anúncios mostra {integer(visits.itemsConsulted)} de {integer(visits.itemsConsulted + visits.itemsNotConsulted)}, os de maior quantidade vendida já sincronizada. Os demais não aparecem como zero. O total da conta continua sendo o de items_visits.</p> : null}
      </section>
    </>
  );
}
