# Mapa de telas do iHub

Rotas em `artifacts/ihub/src/App.tsx`. Navegação em `navItems` de `artifacts/ihub/src/components/layout/AppLayout.tsx`. Dados de vendedor Mercado Livre passam por `account_id` quando a query aceita conta.

## Ação imediata

| Rota | Tela | O que o vendedor faz |
| --- | --- | --- |
| `/questions` | Perguntas | Responder perguntas abertas. Sem resposta, o anúncio perde conversão. O dashboard lista as 3 mais recentes com resposta rápida e o KPI aponta para cá. |
| `/orders`, `/orders/:id` | Pedidos | Tratar pedidos pendentes. O id visível é o do Mercado Livre (`mlOrderId`). |
| `/critical-ads` | Anúncios Críticos | Corrigir diagnóstico do Mercado Livre, anúncio ativo sem venda há mais de 2 dias e pausado ou inativo com estoque. Busca por loja, título, MLB ou problema. Filtros: loja e dias sem venda (2 a 5, 6 a 10, a partir de 11). |
| `/products` | Produtos | Achar anúncio por MLB, SKU ou título. Estoque `< 5` é crítico; `<= 20` é baixo. O KPI de baixo estoque do dashboard aponta para cá. O atalho Relatório A4 abre o submenu Relatórios → Anúncios. |

## Dinheiro

| Rota | Tela | O que o vendedor faz |
| --- | --- | --- |
| `/dashboard` | Dashboard | Ver pedidos e vendas (hoje e mês), pendências, perguntas, estoque crítico, contas ativas, gráfico e custos extras do mês (Product Ads, frete Full, armazenagem). Filtro "Todas as contas". |
| `/reports/sales` | Relatório de vendas | No submenu Relatórios. Pedidos pagos e confirmados no horário de Brasília. Mostra tipo de anúncio, SKU, logística, frete/custo operacional, imposto, A Receber, Ads rateado em itens com Product Ads e margem (A Receber − imposto − preço de compra − Ads). |
| `/reports/listings` | Relatório de anúncios | No submenu Relatórios. Baixa e imprime em A4 o catálogo filtrado (foto, SKU, MLB, cor, família, loja em destaque, estoque Full e local, preço e situação). Filtros: loja ("Todas as contas"), situação (ativo/inativo), estoque, envio e tipo de anúncio. |
| `/ads` | Gestão Ads | Product Ads: gasto, faturamento, campanhas e alertas no período. |

## Catálogo e estoque

| Rota | Tela | O que o vendedor faz |
| --- | --- | --- |
| `/products/new`, `/products/:id`, `/products/:id/edit` | Criar / ver / editar anúncio | Publicar e manter o anúncio MLB. Criação em passos: conta e título, categoria, atributos, fotos e preço, revisão. |
| `/listing-templates`, `/listing-templates/:id` | Modelos de anúncio | Reusar ficha para publicar família ou anúncio sem preencher atributo do zero. |
| `/promotions`, `/promotions/:promotionId` | Promoções | Entrar em campanha ou criar desconto. Preço fora da faixa da campanha o Mercado Livre recusa. |
| `/inventory` | Inventário geral | Buscar por SKU, descrição ou MLB. Inclui anúncio Full e não Full (ML e Amazon). Estoque mandatário espelha nos anúncios locais e no estoque do depósito dos anúncios Full que também vendem estoque local (mesmo SKU). O saldo do centro Full não muda. Aba de histórico: entradas e saídas. |
| `/full` | Gestão Full | Evitar ruptura e estoque parado no Full: cobertura em dias, quanto enviar, alertas. Sem conta Mercado Livre, a tela manda conectar em Integrações. |
| `/anuncios-full` | Anúncios Full | Decidir a família: 80/20 do período, ruptura, data de envio, promoções e a variação lenta que trava a caixa fechada. O envio em si continua em Gestão Full. |

## Conta

| Rota | Tela | O que o vendedor faz |
| --- | --- | --- |
| `/integrations` | Integrações | Conectar a conta Mercado Livre. Sem conta, dashboard e Full ficam vazios de propósito. |
| `/notifications` | Notificações | Ler avisos. O sino do layout mostra contagem. |
| `/profile` | Perfil | Dados da conta iHub e trial. |

`/` redireciona para `/dashboard`.
