-- Desmembramento dos custos por natureza para o Dashboard DRE
-- Execute no Supabase: Dashboard > SQL Editor > New Query > Run.

ALTER TABLE public.transacoes
  ADD COLUMN IF NOT EXISTS custos_natureza_json JSONB NOT NULL DEFAULT '{}'::jsonb;

CREATE INDEX IF NOT EXISTS idx_transacoes_custos_natureza_json ON public.transacoes USING GIN (custos_natureza_json);
