-- Custos de eventos/feiras para Dashboard DRE
-- Execute no Supabase: Dashboard > SQL Editor > New Query > Run.

CREATE TABLE IF NOT EXISTS public.custos_eventos (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  data_inicio date NOT NULL,
  data_fim date NOT NULL,
  nome text NOT NULL,
  custo_evento numeric(12,2) NOT NULL DEFAULT 0,
  custo_alimentacao numeric(12,2) NOT NULL DEFAULT 0,
  custo_deslocamento numeric(12,2) NOT NULL DEFAULT 0,
  custo_outros numeric(12,2) NOT NULL DEFAULT 0,
  outros_descricao text,
  created_at timestamptz NOT NULL DEFAULT now()
);

ALTER TABLE public.custos_eventos
  ADD COLUMN IF NOT EXISTS data_inicio date,
  ADD COLUMN IF NOT EXISTS data_fim date,
  ADD COLUMN IF NOT EXISTS nome text,
  ADD COLUMN IF NOT EXISTS custo_evento numeric(12,2) NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS custo_alimentacao numeric(12,2) NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS custo_deslocamento numeric(12,2) NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS custo_outros numeric(12,2) NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS outros_descricao text,
  ADD COLUMN IF NOT EXISTS created_at timestamptz NOT NULL DEFAULT now();

CREATE INDEX IF NOT EXISTS idx_custos_eventos_data_inicio ON public.custos_eventos (data_inicio);
CREATE INDEX IF NOT EXISTS idx_custos_eventos_nome ON public.custos_eventos (nome);

-- RLS simples (ajuste conforme seu padr?o de autentica??o)
ALTER TABLE public.custos_eventos ENABLE ROW LEVEL SECURITY;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_policies
    WHERE schemaname = 'public' AND tablename = 'custos_eventos' AND policyname = 'custos_eventos_select_auth'
  ) THEN
    CREATE POLICY custos_eventos_select_auth ON public.custos_eventos
      FOR SELECT TO authenticated USING (true);
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_policies
    WHERE schemaname = 'public' AND tablename = 'custos_eventos' AND policyname = 'custos_eventos_insert_auth'
  ) THEN
    CREATE POLICY custos_eventos_insert_auth ON public.custos_eventos
      FOR INSERT TO authenticated WITH CHECK (true);
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_policies
    WHERE schemaname = 'public' AND tablename = 'custos_eventos' AND policyname = 'custos_eventos_update_auth'
  ) THEN
    CREATE POLICY custos_eventos_update_auth ON public.custos_eventos
      FOR UPDATE TO authenticated USING (true) WITH CHECK (true);
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_policies
    WHERE schemaname = 'public' AND tablename = 'custos_eventos' AND policyname = 'custos_eventos_delete_auth'
  ) THEN
    CREATE POLICY custos_eventos_delete_auth ON public.custos_eventos
      FOR DELETE TO authenticated USING (true);
  END IF;
END $$;
