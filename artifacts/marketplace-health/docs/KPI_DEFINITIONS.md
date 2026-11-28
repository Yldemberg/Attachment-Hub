# Definições das métricas

## Vendas

- **GMV:** soma do valor total dos pedidos com status `paid` ou `confirmed` no período. Pedidos cancelados e outros status não entram. Se status ou logística estiverem filtrados, considera apenas os itens correspondentes, pelo preço unitário multiplicado pela quantidade.
- **Pedidos:** quantidade de pedidos pagos; a tabela impede repetir o mesmo identificador de pedido dentro da mesma conta.
- **Unidades:** soma das quantidades dos itens registrados em cada pedido pago. Um pedido/pack é contado uma vez; cada linha contribui somente com sua quantidade.
- **Ticket médio:** GMV dividido pela quantidade de pedidos pagos. Sem pedidos, o valor é R$ 0,00.
- **Comparação:** compara com o intervalo anterior de igual duração, o mesmo intervalo no mês/ano anterior ou um intervalo personalizado. Sem comparação, variações são ocultadas.
- **Data:** usa a data de fechamento do pedido ou, se ausente, a data de criação, convertida para `America/Sao_Paulo`.

## Catálogo e logística

- **Ativos / pausados:** anúncios cujo status sincronizado é `active` / `paused`.
- **Full / Flex:** anúncios ativos marcados com a modalidade correspondente nos dados sincronizados do iHub; a porcentagem é calculada sobre os anúncios ativos.
- **SKU único:** valores distintos de SKU do anúncio e das variações, após remover espaços e ignorar maiúsculas/minúsculas.
- **Anúncios por SKU, em média:** pares anúncio-SKU divididos pelo número de SKUs distintos. Anúncios sem SKU ficam fora desse cálculo e aparecem em separado.
- Os filtros de status e logística afetam o catálogo e também selecionam os itens correspondentes nos pedidos. Quando aplicados, o GMV usa preço unitário × quantidade desses itens; sem esses filtros, usa o total dos pedidos.
- **Histórico do catálogo:** registra uma fotografia por conta e dia quando o painel é consultado. Não há preenchimento retroativo; a série começa no primeiro dia observado.

## Limites dos dados

Visitas, taxa de conversão e qualidade do anúncio não são inferidas. Se o iHub não tiver esses dados disponíveis, o painel os identifica como indisponíveis.

O modo de demonstração usa valores sintéticos, fica claramente identificado e nunca é somado aos dados conectados.
