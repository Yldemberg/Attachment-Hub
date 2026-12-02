---
name: ihub-ml-dashboard-ux
description: >-
  Reviews and designs iHub seller screens for Mercado Livre (MLB): dashboard
  hierarchy, actionable KPIs, and existing shadcn patterns. Use when the user
  mentions dashboard, UI, UX, tela, layout, Mercado Livre, anúncio, pergunta,
  Full, promoção, or iHub screens.
---

# UI do dashboard Mercado Livre (iHub)

O vendedor olha o iHub entre um envio e outro. A tela responde primeiro o que exige ação agora, depois o dinheiro, depois o catálogo.

## Quando usar

- Revisar ou alterar uma tela do iHub (`artifacts/ihub`)
- Desenhar tela, KPI, filtro ou fluxo de vendedor Mercado Livre
- Ajustar o dashboard, perguntas, pedidos, estoque, anúncios críticos, Full, Ads ou promoções

## Erro real

Antes de corrigir uma falha, ler `ihub_error_log` filtrando `area` (estoque, pergunta, pedido, anuncio, full, promocao, conta, outro) e, se for ativação de promoção, também `integration_error_log`. Se as duas estiverem vazias, a falha foi no app publicado: `GET /api/error-log` em `IHUB_PUBLIC_URL` ou `https://hub.yldemberg.replit.app`, com `Authorization: Bearer` igual a `N8N_WEBHOOK_SECRET`. As linhas trazem o corpo cru. O toast e o modo demo não substituem essas linhas. Não selecionar `access_token` nem `refresh_token`.

## Não fazer

- Não inventar métrica, status ou campo que a API do iHub não devolve
- Não abrir página nova se a rota dona do dado já existe — estender essa tela
- Não dump da documentação da API do Mercado Livre
- Não trocar o visual por outro design system

Mapa de rotas e o papel de cada tela: [reference.md](reference.md).

## Hierarquia

1. **Ação imediata** — perguntas sem resposta, pedidos pendentes, estoque crítico (`< 5`), anúncios com diagnóstico
2. **Dinheiro** — vendas do período, custos extras (Product Ads, frete Full, armazenagem), margem do relatório
3. **Catálogo** — produtos, modelos, promoções, inventário, Full, Ads

Número que pede ação leva `Link` para a rota dona do dado. Número só informativo não vira clique morto.

## Revisar

1. Ler a página e os hooks que ela chama. Não propor métrica fora desse contrato.
2. Dizer o que impede o vendedor de agir (dado sem destino, filtro de conta ausente, vazio sem próximo passo, ação destrutiva sem confirmação).
3. Alterar só isso. Manter copy, densidade e componentes da tela.
4. Passar no checklist e verificar no browser.

## Desenhar

1. Nomear a tarefa em uma frase: o que o vendedor faz em menos de dez segundos.
2. Encaixar na hierarquia. Se a tarefa já tem dono em [reference.md](reference.md), estender essa rota.
3. Tela nova entra em `navItems` de `artifacts/ihub/src/components/layout/AppLayout.tsx` e em `AppRoutes` de `artifacts/ihub/src/App.tsx`, dentro de `ProtectedRoute` + `AppLayout`.
4. Reutilizar `artifacts/ihub/src/components/ui` (shadcn new-york, variáveis CSS). Não criar primitivo paralelo.
5. Filtro de conta quando a query aceita `account_id`: `Select` com "Todas as contas" e `mlNickname`. Gestão Full exige uma conta; sem conta, o vazio manda para `/integrations`.
6. Passar no checklist e verificar no browser.

## Padrões

- Copy em pt-BR. Moeda com `formatCurrency` (`@/lib/utils`). Data de operação em `America/Sao_Paulo` quando o dado é de calendário do vendedor; o restante usa `formatDate` / `formatDateTime`.
- Estoque: `stockColor` / `stockBgColor` — `< 5` vermelho, `<= 20` âmbar, acima verde.
- Card de KPI: `bg-card border border-card-border rounded-xl p-4`. Rótulo `text-xs`, valor `text-2xl font-bold`, apoio `text-xs`. Ação rápida (resposta de pergunta) em `text-xs`.
- Título de página: `text-xl` ou `text-base font-bold` como a tela vizinha. Subtítulo `text-muted-foreground text-sm`.
- Tipos de anúncio MLB já rotulados em `MLB_LISTING_TYPES`: Clássico (`gold_special`), Premium (`gold_pro`), Diamante (`gold_premium`).
- Carregando: "—" no valor ou texto curto ("Carregando…"). Vazio: uma frase com o próximo passo, não um grid zerado mudo. Erro: mensagem da API, sem stack.
- Lista densa (produtos, inventário, Full) usa header sticky e `text-xs`. Visão geral (dashboard, Ads, relatório) usa `p-6 space-y-6` e grid que cai para 1–2 colunas no mobile.

## Checklist

- [ ] A primeira dobra responde o que fazer agora
- [ ] KPI acionável aponta para a rota dona
- [ ] Cada número existe num campo da API usada pela tela
- [ ] Filtro de conta ML onde os dados são por conta
- [ ] pt-BR, BRL, fuso de São Paulo no calendário do vendedor
- [ ] Loading, vazio e erro tratados
- [ ] Estoque usa os limiares de `@/lib/utils`
- [ ] Encerrar anúncio, espelhar estoque ou ativar promoção pede confirmação
- [ ] Filtros quebram linha no mobile; nada depende de hover

## Verificar no browser

Abrir a rota alterada e exercer o fluxo: filtrar conta, disparar o vazio (sem conta ou sem dados) e o estado de sucesso. Se o dado também aparece no dashboard ou noutra rota, abrir essa segunda tela e conferir se o número e o link continuam coerentes.
