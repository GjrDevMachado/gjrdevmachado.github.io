# Plano: Importar Vendas em Lote via Planilha Excel

## Objetivo
Adicionar na sidebar a opção **"Importar Vendas (Excel)"** que abre um modal onde o usuário baixa um modelo `.xlsx`, preenche e sobe a planilha; as vendas são validadas, pré-visualizadas e gravadas em lote no Supabase (`transacoes` + `itens_transacao`), criando clientes novos automaticamente e somando vendas "Pago" ao caixa.

## Definições acordadas
- **Entrada:** novo item na sidebar (abre modal via `data-modal-id` + classe `open-modal-btn` — mesmo padrão do botão Relatórios, `index.html:120`; não exige registro em `switchView`).
- **Planilha:** 1 linha = 1 venda inteira.
- **Caixa:** vendas com status `Pago` somam no saldo (`cashBalance`) e sincronizam via `syncCashBalanceToSupabase()` (`script.js:234`).
- **Cliente inexistente:** criado automaticamente em `clientes`.

## Colunas do modelo (e do parse)
| Coluna | Obrigatória | Observação |
|---|---|---|
| Data | sim | aceita `dd/mm/aaaa`, `yyyy-mm-dd` ou data nativa do Excel (`cellDates:true`) |
| Cliente | sim | nome ou id; se não existir → cria (ex.: nome novo vai p/ `clientes`) |
| Produto | não | código de barras, nome ou id; se vazio → venda sem item (só valor) |
| Quantidade | sim | nº > 0, padrão 1 |
| Preço Unitário | não | se vazio e produto encontrado → `product.price` |
| Desconto | não | valor fixo em R$, padrão 0 → `desconto_geral` |
| Forma de Pagamento | não | Dinheiro/Pix/Crédito/Débito/NaoPago (padrão `Dinheiro`) → JSON `[{"method",...,"amount","installments"}]` |
| Parcelas | não | padrão 1 → coluna `parcelas` (máx. do método) |
| Status | não | `Pago` (padrão) ou `NaoPago` (aceita "Não Pago"/"Fiado") |
| Observação | não | entra na descrição quando não há produto |

Cálculo: `valor_total = (preço × qtd) − desconto`; `custo_total = product.cost × qtd` (0 sem produto); `modo_calculo` = `product.modoCalculo` (senão null).

## Alterações por arquivo

### 1. `index.html`
- **CDN (linha ~1876):** adicionar `<script src="https://cdnjs.cloudflare.com/ajax/libs/xlsx/0.18.5/xlsx.full.min.js"></script>` (URL verificada: HTTP 200) antes de `script.js`. Hoje não há lib de planilha no projeto.
- **Sidebar (após linha 126, antes de "Sair"):**
  `<li><button data-modal-id="modal-importar-vendas" class="open-modal-btn sidebar-item ..."><i class="fas fa-file-excel w-4"></i> Importar Vendas (Excel)</button></li>`
- **Reescrever `#modal-importar-vendas` (linhas 1540–1549)** — hoje é um stub sem estilo e sem botão que o abra:
  - Título "Importar Vendas em Lote (Excel)" + `close-modal-btn`, `max-w-3xl` (z-index 110 já tratado em `index.html:62`).
  - Texto explicativo das colunas + aviso "vendas Pagas entram no caixa".
  - Botão `#download-template-btn` "Baixar modelo (.xlsx)".
  - `<input type="file" id="xlsx-file-input" accept=".xlsx,.xls,.csv">` dentro de `#import-sales-form` (mantém o id do form já ligado em `script.js:5354`).
  - Área de pré-visualização: tabela com as primeiras linhas, contadores (válidas / erros / clientes a criar) e `#import-log` com erros por linha.
  - Botões: Cancelar + **Importar** (submit, habilitado só com linhas válidas).

### 2. `script.js`
- **Substituir `handleImportSales` (2870–2900)** — versão atual é ingênua (`split(',')`), não persiste no Supabase e perde os dados no reload. Novas funções:
  - `downloadSalesTemplate()` — gera e baixa modelo `.xlsx` com SheetJS (cabeçalhos + 2 linhas de exemplo).
  - `handleSalesFilePreview(e)` — lê arquivo com `XLSX.read(..., {type:'array', cellDates:true})`, mapeia cabeçalhos com normalização (sem acento/maiúsculas + apelidos: "valor"/"preço unitário", "forma de pagamento"/"pagamento", "código de barras"→produto), valida linha a linha (data válida, qtd>0, produto conhecido se informado) e preenche contadores/`#import-log`; guarda o resultado em `pendingImportSales`.
  - `handleImportSales(e)` (submit) — `openConfirmationModal(...)` e, no callback:
    1. `toggleLoading(true)`;
    2. insere clientes novos em `clientes` (`.insert().select()` p/ obter ids);
    3. monta `transacoes` com ids únicos (`Date.now() + i` livres de colisão) e insere em lotes de 50 com `await`, logando falhas em `#import-log`;
    4. insere `itens_transacao` apenas das linhas com produto;
    5. soma vendas `Pago` → `cashBalance += total; saveData()` (já chama `syncCashBalanceToSupabase`, `script.js:230`);
    6. `await loadDataFromSupabase(); renderDashboard();` toast com resumo, limpa input/preview e `closeModal('modal-importar-vendas')`.
    - Formato dos registros segue o insert de venda única (`script.js:1850–1880`) e o upsert do backup (`script.js:3308–3341`).
- **Listeners (junto a `script.js:5354`):**
  - manter `safeAddListener('import-sales-form', 'submit', handleImportSales)`;
  - adicionar `xlsx-file-input` → `change` = preview;
  - adicionar `download-template-btn` → `click` = `downloadSalesTemplate`.

## Fora de escopo
- Alterar `switchView`/nova view, alterar schema SQL, importação de itens multi-linha por venda (formato escolhido é 1 venda/linha).

## Verificação
1. `node --check script.js` (sintaxe) — se `node` indisponível, revisão manual.
2. Teste manual no navegador (`index.html`):
   - Sidebar mostra o novo item e abre o modal;
   - "Baixar modelo" gera `.xlsx` válido;
   - importar planilha com: venda Pago com produto conhecido, venda sem produto, cliente novo, linha com data inválida (deve aparecer como erro e não ser importada);
   - conferir no Supabase (`transacoes`, `itens_transacao`, `clientes`), no relatório de vendas e no saldo do caixa (+ soma das Pagas);
   - recarregar a página e confirmar que as vendas persistem (bug atual do CSV era sumir no reload).
