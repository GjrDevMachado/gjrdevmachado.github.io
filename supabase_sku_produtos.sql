-- =============================================================
-- SKU DOS PRODUTOS (PONTO DE VENDA)
-- Execute no painel do Supabase
-- (Supabase Dashboard > SQL Editor > New Query > Run)
--
-- Adiciona a coluna sku na tabela produtos, preenche os
-- produtos existentes com 1, 2, 3... e faz os novos produtos
-- receberem automaticamente o proximo numero. Pode ser
-- executado mais de uma vez sem causar erro.
-- =============================================================

-- 1) Coluna sku
ALTER TABLE produtos ADD COLUMN IF NOT EXISTS sku BIGINT;

-- 2) Sequence responsavel pelo proximo SKU
CREATE SEQUENCE IF NOT EXISTS produtos_sku_seq;

-- 3) Novos produtos sem sku recebem o proximo numero da sequence
ALTER TABLE produtos ALTER COLUMN sku SET DEFAULT nextval('produtos_sku_seq');

-- 4) Preenche os produtos existentes que ainda estao sem sku (1, 2, 3...)
DO $$
DECLARE
    r RECORD;
BEGIN
    FOR r IN SELECT id FROM produtos WHERE sku IS NULL ORDER BY id LOOP
        UPDATE produtos SET sku = nextval('produtos_sku_seq') WHERE id = r.id;
    END LOOP;
END $$;
