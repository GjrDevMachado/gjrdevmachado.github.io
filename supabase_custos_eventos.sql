-- =============================================================
-- CUSTOS DE EVENTOS + BALANÇO DETALHADO PARA O DRE
-- Execute no Supabase: Dashboard > SQL Editor > New Query > Run.
-- Pode ser executado mais de uma vez sem causar erro.
-- =============================================================

-- 1) TABELA BASE: custos por evento (totais por categoria)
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

-- 2) TABELA DE ITENS: cada custo individual do evento (balanço do DRE)
CREATE TABLE IF NOT EXISTS public.custos_eventos_itens (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  evento_id bigint NOT NULL REFERENCES public.custos_eventos(id) ON DELETE CASCADE,
  categoria text NOT NULL DEFAULT 'outros'
    CHECK (categoria IN ('evento', 'alimentacao', 'deslocamento', 'outros')),
  descricao text NOT NULL DEFAULT '',
  valor numeric(12,2) NOT NULL DEFAULT 0 CHECK (valor >= 0),
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_custos_eventos_itens_evento_id ON public.custos_eventos_itens (evento_id);

-- 3) VIEW DE BALANÇO: uma linha por custo de evento.
--    Usa os itens cadastrados; se o evento não tiver itens, abre os 4 totais.
CREATE OR REPLACE VIEW public.vw_balanco_custos_eventos AS
WITH custos_resumidos AS (
  SELECT e.id AS evento_id, e.data_inicio, e.nome, 'evento'::text AS categoria,
         'Custo do evento'::text AS descricao, e.custo_evento AS valor
  FROM public.custos_eventos e
  UNION ALL
  SELECT e.id, e.data_inicio, e.nome, 'alimentacao'::text,
         'Alimentação'::text, e.custo_alimentacao
  FROM public.custos_eventos e
  UNION ALL
  SELECT e.id, e.data_inicio, e.nome, 'deslocamento'::text,
         'Deslocamento'::text, e.custo_deslocamento
  FROM public.custos_eventos e
  UNION ALL
  SELECT e.id, e.data_inicio, e.nome, 'outros'::text,
         COALESCE(NULLIF(e.outros_descricao, ''), 'Outros'), e.custo_outros
  FROM public.custos_eventos e
), custos_itens AS (
  SELECT i.evento_id, e.data_inicio, e.nome, i.categoria, i.descricao, i.valor
  FROM public.custos_eventos_itens i
  JOIN public.custos_eventos e ON e.id = i.evento_id
)
SELECT evento_id, data_inicio, nome, categoria, descricao, valor FROM custos_itens
UNION ALL
SELECT r.evento_id, r.data_inicio, r.nome, r.categoria, r.descricao, r.valor
FROM custos_resumidos r
WHERE r.valor <> 0
  AND NOT EXISTS (SELECT 1 FROM custos_itens i WHERE i.evento_id = r.evento_id);

ALTER VIEW public.vw_balanco_custos_eventos SET (security_invoker = true);

-- 4) RLS e políticas (idempotente)
ALTER TABLE public.custos_eventos ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.custos_eventos_itens ENABLE ROW LEVEL SECURITY;

DO $$
DECLARE
  t text;
  p text;
  cmd text;
BEGIN
  FOREACH t IN ARRAY ARRAY['custos_eventos', 'custos_eventos_itens']
  LOOP
    FOREACH p IN ARRAY ARRAY['select', 'insert', 'update', 'delete']
    LOOP
      IF NOT EXISTS (
        SELECT 1 FROM pg_policies
        WHERE schemaname = 'public' AND tablename = t
          AND policyname = t || '_' || p || '_auth'
      ) THEN
        cmd := CASE p
          WHEN 'select' THEN format(
            'CREATE POLICY %I ON public.%I FOR SELECT TO authenticated USING (true)',
            t || '_select_auth', t)
          WHEN 'insert' THEN format(
            'CREATE POLICY %I ON public.%I FOR INSERT TO authenticated WITH CHECK (true)',
            t || '_insert_auth', t)
          WHEN 'update' THEN format(
            'CREATE POLICY %I ON public.%I FOR UPDATE TO authenticated USING (true) WITH CHECK (true)',
            t || '_update_auth', t)
          ELSE format(
            'CREATE POLICY %I ON public.%I FOR DELETE TO authenticated USING (true)',
            t || '_delete_auth', t)
        END;
        EXECUTE cmd;
      END IF;
    END LOOP;
  END LOOP;
END $$;
