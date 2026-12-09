# Definições das métricas

O diagnóstico lê, nesta ordem: alertas imediatos, resumo do período, curva A em 30 dias, Product Ads do período filtrado, catálogo com custos extras do mês e as limitações abaixo.

## Conta e período

- A conta começa em **Todas as contas** Mercado Livre. Pedidos, perguntas, estoque crítico e custos extras dessa visão pedem `platform=mercadolivre`, para não somar Amazon. A curva A e os envios Full exigem uma conta; se existir só uma, ela é usada sem trocar o filtro.
- O resumo (vendas, pedidos, unidades, ticket e variação) usa `date_from` / `date_to` de `/marketplace-health/summary`.
- A curva A pede `/full/overview` com `period_days=30`. Cobertura e estado só são calculados se a resposta confirmar 30 dias.
- Product Ads usa o mesmo intervalo. Se a API encurtar a janela, a nota mostra as datas devolvidas.
- Custos extras usam o mês calendário de `date_to` (`period_key` `YYYY-MM-01`), não o intervalo quando ele cruza dois meses.

## Curva A

- Uma linha por SKU Full (`/full/overview`), não por anúncio nem por família.
- Vendas 30d = `unitsSoldPeriod` de `/full/overview?period_days=30`. A origem é o pedido sincronizado: item com logística Full, status diferente de cancelado, `date_created` nos 30 dias anteriores a agora. Não é o dia civil de São Paulo nem só `paid`/`confirmed`. Estoque = `stockFull`. Estoque próprio (`localSaleQuantity`) só entra quando o Full é 0 e o snapshot envia o saldo.
- Cobertura = estoque Full ÷ (vendas 30d ÷ 30).
- Crítico: até 7 dias, ou Full 0 com venda. Atenção: 8 a 15. Vigilância: 16 a 30. Seguro: acima de 30. Parado: estoque Full acima de 20 e até 1 venda em 30 dias; a cobertura aparece como Excesso.
- Estoque ou venda ausentes aparecem como Indisponível.
- A tabela traz o 80/20 das unidades e também o SKU em risco fora da curva.

## Product Ads e custos

- Vendas atribuídas = `unitsQuantity` (`units_quantity`). Se a métrica não veio, Indisponível.
- ROAS só é exibido quando o investimento é maior que zero. ACOS = gasto ÷ faturamento, quando há faturamento. CTR = cliques ÷ impressões, quando há impressões.
- Custos extras (`productAds`, `fullShipping`, `fullStorage`, `totalExtraCosts`) são `null` quando a consulta da rubrica falha. Zero é custo realmente ausente. O total fica `null` se alguma rubrica falhou.

## Vendas

- **GMV:** soma do valor total dos pedidos com status `paid` ou `confirmed` no período. Pedidos cancelados e outros status não entram. Se status ou logística estiverem filtrados, considera apenas os itens correspondentes, pelo preço unitário multiplicado pela quantidade.
- **Pedidos:** quantidade de pedidos pagos; a tabela impede repetir o mesmo identificador de pedido dentro da mesma conta.
- **Unidades:** soma das quantidades dos itens registrados em cada pedido pago. Um pedido/pack é contado uma vez; cada linha contribui somente com sua quantidade.
- **Ticket médio:** GMV dividido pela quantidade de pedidos pagos. Sem pedidos, o valor é R$ 0,00.
- **Comparação:** compara com o intervalo anterior de igual duração, o mesmo intervalo no mês/ano anterior ou um intervalo personalizado. Sem comparação, variações são ocultadas.
- **Data:** usa a data de fechamento do pedido ou, se ausente, a data de criação, convertida para `America/Sao_Paulo`.

## Catálogo e logística

- **Ativos / pausados:** anúncios cujo status sincronizado é `active` / `paused`.
- **Full / Flex:** anúncios ativos marcados com a modalidade correspondente nos dados sincronizados do iHub. A tabela mostra a quantidade.
- **SKU único:** valores distintos de SKU do anúncio e das variações, após remover espaços e ignorar maiúsculas/minúsculas.
- **Anúncios por SKU, em média:** pares anúncio-SKU divididos pelo número de SKUs distintos. Anúncios sem SKU ficam fora desse cálculo e aparecem em separado.
- Os filtros de status e logística afetam o catálogo e também selecionam os itens correspondentes nos pedidos. Quando aplicados, o GMV usa preço unitário × quantidade desses itens; sem esses filtros, usa o total dos pedidos.
- **Histórico do catálogo:** registra uma fotografia por conta e dia quando o painel é consultado. Não há preenchimento retroativo; a série começa no primeiro dia observado.

## Limites dos dados

Visitas, taxa de conversão e qualidade do anúncio não são inferidas. Se o iHub não tiver esses dados disponíveis, o painel os identifica como indisponíveis.

O modo de demonstração usa valores sintéticos, fica claramente identificado e nunca é somado aos dados conectados.
