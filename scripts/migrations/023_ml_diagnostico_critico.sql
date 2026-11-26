-- Diagnóstico de anúncios críticos. A API também cria esta tabela em runtime.
-- Fica no Postgres da aplicação quando o projeto Supabase de
-- ML_DIAGNOSTICO_DATABASE_URL não existe.

CREATE TABLE IF NOT EXISTS ml_diagnostico_critico (
  item_id TEXT PRIMARY KEY,
  nome_loja TEXT,
  titulo TEXT,
  problemas JSONB,
  permalink TEXT,
  status_ml TEXT,
  tipo_envio TEXT,
  faltas_relevancia TEXT,
  dias_sem_venda TEXT,
  updated_at TIMESTAMPTZ
);
