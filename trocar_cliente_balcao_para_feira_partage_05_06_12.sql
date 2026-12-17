-- Troca transações do cliente "Balcão" para "Feira Partage" nos dias 05/12/2026 e 06/12/2026.
-- Execute no Supabase: Dashboard > SQL Editor > New Query > Run.

BEGIN;

-- 1) Conferência: confirma os IDs dos clientes
SELECT 'BALCAO' AS tipo, id, nome FROM clientes WHERE nome ILIKE '%balc%'
UNION ALL
SELECT 'FEIRA_PARTAGE' AS tipo, id, nome FROM clientes WHERE nome ILIKE '%feira%partage%';

-- 2) Conferência: transações que serão alteradas
SELECT t.id, t.data_venda, t.valor_total, c.nome AS cliente_atual
FROM transacoes t
JOIN clientes c ON c.id = t.cliente_id
WHERE c.nome ILIKE '%balc%'
  AND (t.data_venda AT TIME ZONE 'America/Sao_Paulo')::date IN (DATE '2026-12-05', DATE '2026-12-06')
ORDER BY t.data_venda, t.id;

-- 3) Aplica a troca (só afeta Balcão nos dias 05/12 e 06/12/2026)
UPDATE transacoes t
SET cliente_id = feira.id
FROM
  (SELECT id FROM clientes WHERE nome ILIKE '%feira%partage%' ORDER BY id LIMIT 1) AS feira,
  (SELECT id FROM clientes WHERE nome ILIKE '%balc%' ORDER BY id LIMIT 1) AS balcao
WHERE t.cliente_id = balcao.id
  AND (t.data_venda AT TIME ZONE 'America/Sao_Paulo')::date IN (DATE '2026-12-05', DATE '2026-12-06');

-- 4) Conferência final
SELECT t.id, t.data_venda, t.valor_total, c.nome AS cliente_novo
FROM transacoes t
JOIN clientes c ON c.id = t.cliente_id
WHERE c.nome ILIKE '%feira%partage%'
  AND (t.data_venda AT TIME ZONE 'America/Sao_Paulo')::date IN (DATE '2026-12-05', DATE '2026-12-06')
ORDER BY t.data_venda, t.id;

COMMIT;
-- Se algo estiver errado antes de executar, troque COMMIT; por ROLLBACK;
