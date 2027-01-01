-- Tabela de Pedidos / Orçamentos (Kanban)
-- Execute no Supabase Dashboard > SQL Editor

CREATE TABLE IF NOT EXISTS pedidos (
    id BIGINT PRIMARY KEY,
    cliente_id BIGINT,
    data_entrada DATE,
    data_entrega DATE,
    data_entrega_orcamento DATE,
    descricao TEXT NOT NULL,
    status TEXT NOT NULL DEFAULT 'espera',
    created_at TIMESTAMPTZ DEFAULT now(),
    updated_at TIMESTAMPTZ DEFAULT now(),
    entregue_em TIMESTAMPTZ
);

ALTER TABLE pedidos ADD COLUMN IF NOT EXISTS entregue_em TIMESTAMPTZ;
ALTER TABLE pedidos ADD COLUMN IF NOT EXISTS data_entrega_orcamento DATE;

ALTER TABLE pedidos ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS pedidos_all ON pedidos;
CREATE POLICY pedidos_all ON pedidos FOR ALL USING (true) WITH CHECK (true);
