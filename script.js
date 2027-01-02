// ===================================================================================
// CONFIGURAÇÕES GLOBAIS E BANCO DE DADOS (SUPABASE)
// ===================================================================================
const supabaseUrl = 'https://rtshjmbfiivpyotnhynr.supabase.co';
const supabaseKey = 'sb_publishable_kOanAOaHTzdck06LzPAn_A_xB5OjeCT';

// MUDAMOS O NOME AQUI PARA NÃO DAR CONFLITO
const supabaseClient = window.supabase.createClient(supabaseUrl, supabaseKey);

// --- DADOS EM MEMÓRIA ---
let products = [];
let customers = [];
let transactions = [];
let cashBalance = 0.00;
let rawMaterials = [];
let categories = [];
let cart = { items: [], generalDiscount: { type: 'fixed', value: 0 } };
let salesChart;
let dashboardSalesChart;
let dashboardBudgetChart;
let dashboardSalesTypeChart;
let dashboardSalesCategoryChart;
let dreCostChart = null;
let feiraCosts = [];
let currentReportPeriod = 'daily';
let reportFilters = {
    dateFrom: null,
    dateTo: null,
    customerId: '',
    paymentMethod: '',
    categoryId: '',
    includeServices: true,
    includeResale: true
};
let confirmCallback = null;
let areEventListenersAdded = false;
let productSalesReportData = null;
let pendingImportSales = null;
let batchSales = [];
let batchSaleKey = 0;
const BATCH_PAYMENT_METHODS = ['Dinheiro', 'Pix', 'Cartão de Crédito', 'Cartão de Débito'];

let orders = [];
const ORDERS_STORAGE_KEY = 'pdv_orders_v1';
const FEIRA_COSTS_STORAGE_KEY = 'gestaoPapelariaFeiraCosts_v1';

function loadOrdersFromLocal() {
    try {
        const raw = localStorage.getItem(ORDERS_STORAGE_KEY);
        orders = raw ? JSON.parse(raw) : [];
        if (!Array.isArray(orders)) orders = [];
    } catch (e) {
        orders = [];
    }
}

function saveOrders() {
    localStorage.setItem(ORDERS_STORAGE_KEY, JSON.stringify(orders));
}

function normalizeFeiraCostItem(item) {
    return {
        id: item?.id,
        categoria: ['evento', 'alimentacao', 'deslocamento', 'outros'].includes(item?.categoria) ? item.categoria : 'outros',
        descricao: String(item?.descricao || '').trim(),
        valor: parseFloat(item?.valor) || 0
    };
}

function normalizeFeiraCost(row) {
    return {
        id: row.id,
        date: row.date || row.data_inicio || row.dataInicio || '',
        endDate: row.endDate || row.data_fim || row.dataFim || (row.date || row.data_inicio || ''),
        nome: row.nome || row.name || '',
        pagamento: parseFloat(row.pagamento ?? row.custo_evento ?? row.custoEvento ?? 0) || 0,
        alimentacao: parseFloat(row.alimentacao ?? row.custo_alimentacao ?? 0) || 0,
        deslocamento: parseFloat(row.deslocamento ?? row.custo_deslocamento ?? 0) || 0,
        outros: parseFloat(row.outros ?? row.custo_outros ?? 0) || 0,
        outrosDescricao: row.outrosDescricao || row.outros_descricao || row.descricao_outros || '',
        itens: Array.isArray(row.itens) ? row.itens.map(normalizeFeiraCostItem) : []
    };
}

function loadFeiraCostsFromLocal() {
    try {
        const raw = localStorage.getItem(FEIRA_COSTS_STORAGE_KEY);
        const arr = raw ? JSON.parse(raw) : [];
        feiraCosts = Array.isArray(arr) ? arr.map(normalizeFeiraCost) : [];
    } catch (e) {
        feiraCosts = [];
    }
}

async function loadFeiraCosts() {
    // carrega do banco; fallback local se tabela não existir
    try {
        const { data, error } = await supabaseClient.from('custos_eventos').select('*').order('data_inicio', { ascending: false }).order('id', { ascending: false });
        if (error) throw error;
        const events = (data || []).map(normalizeFeiraCost);
        const byId = new Map(events.map(ev => [String(ev.id), ev]));
        try {
            const { data: itensData, error: itensError } = await supabaseClient
                .from('custos_eventos_itens')
                .select('*')
                .order('id', { ascending: true });
            if (!itensError && Array.isArray(itensData)) {
                itensData.forEach(item => {
                    const ev = byId.get(String(item.evento_id));
                    if (ev) ev.itens.push(normalizeFeiraCostItem(item));
                });
            }
        } catch (itemErr) {
            console.warn('Itens de custos de eventos indisponíveis.', itemErr?.message || itemErr);
        }
        feiraCosts = events;
        localStorage.setItem(FEIRA_COSTS_STORAGE_KEY, JSON.stringify(feiraCosts));
        return;
    } catch (e) {
        console.warn('Custos de eventos: usando cache local (tabela ausente ou sem acesso).', e?.message || e);
        loadFeiraCostsFromLocal();
    }
}

function saveFeiraCosts() {
    localStorage.setItem(FEIRA_COSTS_STORAGE_KEY, JSON.stringify(feiraCosts));
}

function normalizeOrder(row) {
    return {
        id: row.id,
        customerId: row.cliente_id ?? row.customerId ?? null,
        entryDate: row.data_entrada ?? row.entryDate ?? '',
        deliveryDate: row.data_entrega ?? row.deliveryDate ?? '',
        budgetDeliveryDate: row.data_entrega_orcamento ?? row.budgetDeliveryDate ?? row.deliveryDateOrcamento ?? '',
        description: row.descricao ?? row.description ?? '',
        status: row.status || 'espera',
        createdAt: row.created_at ? new Date(row.created_at).getTime() : (row.createdAt || Date.now()),
        updatedAt: row.updated_at ? new Date(row.updated_at).getTime() : (row.updatedAt || Date.now()),
        deliveredAt: row.entregue_em ? new Date(row.entregue_em).getTime() : (row.deliveredAt || null)
    };
}

async function loadOrders() {
    loadOrdersFromLocal();
    try {
        const { data, error } = await supabaseClient.from('pedidos').select('*').order('created_at', { ascending: false });
        if (error) throw error;
        if (Array.isArray(data)) {
            orders = data.map(normalizeOrder);
            saveOrders();
        }
    } catch (e) {
        console.warn('Pedidos: usando cache local (Supabase indisponível ou tabela ausente).', e.message || e);
    }
}

async function persistOrderToSupabase(order) {
    try {
        const payload = {
            id: order.id,
            cliente_id: order.customerId ? Number(order.customerId) : null,
            data_entrada: order.entryDate || null,
            data_entrega: order.deliveryDate || null,
            data_entrega_orcamento: order.budgetDeliveryDate || null,
            descricao: order.description,
            status: order.status || 'espera',
            created_at: new Date(order.createdAt || Date.now()).toISOString(),
            updated_at: new Date(order.updatedAt || Date.now()).toISOString()
        };
        if (order.deliveredAt) payload.entregue_em = new Date(order.deliveredAt).toISOString();
        let { error } = await supabaseClient.from('pedidos').upsert(payload, { onConflict: 'id' });
        if (error && payload.entregue_em && (error.message || '').includes('entregue_em')) {
            delete payload.entregue_em;
            ({ error } = await supabaseClient.from('pedidos').upsert(payload, { onConflict: 'id' }));
        }
        if (error && payload.data_entrega_orcamento && (error.message || '').includes('data_entrega_orcamento')) {
            delete payload.data_entrega_orcamento;
            ({ error } = await supabaseClient.from('pedidos').upsert(payload, { onConflict: 'id' }));
        }
        if (error) throw error;
        return true;
    } catch (e) {
        console.warn('Pedido salvo localmente; falha ao sincronizar com Supabase.', e.message || e);
        showToast('Pedido salvo localmente (sem conexão com Supabase).', 'error');
        return false;
    }
}

async function deleteOrderFromSupabase(orderId) {
    try {
        const { error } = await supabaseClient.from('pedidos').delete().eq('id', orderId);
        if (error) throw error;
        return true;
    } catch (e) {
        console.warn('Falha ao excluir pedido no Supabase.', e.message || e);
        return false;
    }
}

function getOrderCustomerName(customerId) {
    const c = customers.find(x => String(x.id) === String(customerId));
    return c ? c.name : 'Cliente não informado';
}

function escapeHtml(str) {
    return String(str ?? '')
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;')
        .replace(/'/g, '&#39;');
}

function formatDateBR(dateStr) {
    if (!dateStr) return '-';
    const d = new Date(dateStr + 'T00:00:00');
    if (isNaN(d.getTime())) return dateStr;
    return d.toLocaleDateString('pt-BR');
}

function renderOrders() {
    const cols = {
        espera: document.getElementById('orders-col-espera'),
        producao: document.getElementById('orders-col-producao'),
        pronto: document.getElementById('orders-col-pronto')
    };
    if (!cols.espera) return;
    Object.values(cols).forEach(col => col.innerHTML = '');

    const counts = { espera: 0, producao: 0, pronto: 0 };
    const sorted = [...orders].sort((a, b) => {
        const da = a.entryDate || '9999-12-31';
        const db = b.entryDate || '9999-12-31';
        if (da !== db) return da.localeCompare(db);
        return (a.createdAt || 0) - (b.createdAt || 0);
    });

    sorted.forEach(order => {
        if (order.status === 'entregue') return;
        const status = cols[order.status] ? order.status : 'espera';
        counts[status]++;
        const card = document.createElement('div');
        card.className = 'order-card bg-white rounded-xl shadow border border-gray-200 p-3 cursor-grab active:cursor-grabbing';
        card.draggable = true;
        card.dataset.id = order.id;
        const borderColor = status === 'espera' ? 'border-l-4 border-l-red-500' : status === 'producao' ? 'border-l-4 border-l-yellow-500' : 'border-l-4 border-l-green-500';
        card.className += ' ' + borderColor;
        if (order._justMoved) { card.className += ' just-moved'; delete order._justMoved; }
        const delivery = order.deliveryDate ? formatDateBR(order.deliveryDate) : 'Sem data';
        const budgetDelivery = order.budgetDeliveryDate ? formatDateBR(order.budgetDeliveryDate) : 'Sem data';
        const entry = order.entryDate ? formatDateBR(order.entryDate) : '-';
        const statusLabel = status === 'espera' ? 'Em espera' : status === 'producao' ? 'Em produção' : 'Pronto';
        const statusBadge = status === 'espera' ? 'bg-red-100 text-red-700' : status === 'producao' ? 'bg-yellow-100 text-yellow-800' : 'bg-green-100 text-green-700';
        card.innerHTML = `
            <div class="flex items-start justify-between gap-2">
                <p class="font-bold text-[15px] text-gray-800 leading-snug break-words">${escapeHtml(order.description)}</p>
                <div class="flex items-center gap-1 shrink-0">
                    <button type="button" class="edit-order-btn text-gray-400 hover:text-blue-600 p-1" data-id="${order.id}" title="Editar"><i class="fas fa-pen"></i></button>
                    <button type="button" class="delete-order-btn text-gray-400 hover:text-red-600 p-1" data-id="${order.id}" title="Excluir"><i class="fas fa-trash-alt"></i></button>
                </div>
            </div>
            <div class="mt-2 flex flex-wrap items-center gap-2">
                <span class="inline-flex items-center px-2 py-0.5 rounded-full text-[11px] font-semibold ${statusBadge}">${statusLabel}</span>
            </div>
            <div class="mt-2 text-[13px] text-gray-600 space-y-1.5 font-medium">
                <p><i class="fas fa-user w-4 mr-1 text-gray-400"></i>${escapeHtml(getOrderCustomerName(order.customerId))}</p>
                <p><i class="fas fa-sign-in-alt w-4 mr-1 text-gray-400"></i>Entrada: <span class="text-gray-800">${entry}</span></p>
                <p><i class="fas fa-truck w-4 mr-1 text-gray-400"></i>Entrega: <span class="font-semibold ${order.deliveryDate ? 'text-gray-900' : 'text-gray-400'}">${delivery}</span></p>
                <p><i class="fas fa-file-invoice w-4 mr-1 text-gray-400"></i>Entrega Orç.: <span class="font-semibold ${order.budgetDeliveryDate ? 'text-gray-900' : 'text-gray-400'}">${budgetDelivery}</span></p>
            </div>
            <div class="mt-3 pt-2 border-t border-gray-100 flex items-center justify-between gap-2">
                <span class="text-[11px] text-gray-400"><i class="fas fa-eye mr-1"></i>Clique para ver descrição</span>
                ${status === 'pronto' ? `
                <button type="button" class="deliver-order-btn inline-flex items-center gap-2 rounded bg-green-600 hover:bg-green-700 text-white text-[13px] font-bold px-3 py-2 shadow-sm" data-id="${order.id}" title="Pedido Entregue">
                    <i class="fas fa-check-double"></i> Pedido Entregue
                </button>
                ` : ''}
            </div>
        `;
        cols[status].appendChild(card);
    });

    ['espera','producao','pronto'].forEach(s => {
        const el = document.getElementById('count-' + s);
        if (el) el.textContent = counts[s];
        if (cols[s] && counts[s] === 0) {
            cols[s].innerHTML = '<p class="text-center text-sm text-[var(--text-secondary)] py-6">Nenhum pedido</p>';
        }
    });

    renderDeliveredOrders();
}

let _ordersKanbanReady = false;
function setupOrdersKanban() {
    if (_ordersKanbanReady) return;
    _ordersKanbanReady = true;
    const cols = document.querySelectorAll('.orders-column');
    cols.forEach(col => {
        col.addEventListener('dragover', (e) => {
            e.preventDefault();
            col.classList.add('drag-over');
        });
        col.addEventListener('dragleave', (e) => {
            if (!col.contains(e.relatedTarget)) col.classList.remove('drag-over');
        });
        col.addEventListener('drop', async (e) => {
            e.preventDefault();
            col.classList.remove('drag-over');
            const id = e.dataTransfer.getData('text/order-id');
            const order = orders.find(o => String(o.id) === String(id));
            if (!order) return;
            const newStatus = col.dataset.status;
            if (!newStatus || order.status === newStatus) return;
            order.status = newStatus;
            order.updatedAt = Date.now();
            order._justMoved = true;
            saveOrders();
            renderOrders();
            await persistOrderToSupabase(order);
        });
    });

    document.addEventListener('dragstart', (e) => {
        if (e.target.closest('button')) { e.preventDefault(); return; }
        const card = e.target.closest('.order-card');
        if (!card) return;
        e.dataTransfer.setData('text/order-id', card.dataset.id);
        e.dataTransfer.effectAllowed = 'move';
        card.classList.add('dragging');
    });
    document.addEventListener('dragend', (e) => {
        const card = e.target.closest('.order-card');
        if (card) card.classList.remove('dragging');
    });
}

function renderOrderCustomerSelect() {
    const sel = document.getElementById('order-customer-select');
    if (!sel) return;
    const current = sel.value;
    sel.innerHTML = '<option value="">Selecione...</option>';
    customers.forEach(c => {
        const opt = document.createElement('option');
        opt.value = c.id;
        opt.textContent = c.name;
        sel.appendChild(opt);
    });
    if (current) sel.value = current;
}

let editingOrderId = null;
let isResettingOrderForm = false;

function resetOrderForm() {
    if (isResettingOrderForm) return;
    isResettingOrderForm = true;
    try {
        editingOrderId = null;
        const form = document.getElementById('order-form');
        if (form) form.reset();
        const entry = document.getElementById('order-entry-date');
        if (entry) entry.value = new Date().toISOString().slice(0,10);
        const submitBtn = document.getElementById('order-submit-btn');
        if (submitBtn) submitBtn.innerHTML = '<i class="fas fa-save mr-1"></i>Salvar Pedido';
        const cancelBtn = document.getElementById('order-cancel-edit-btn');
        if (cancelBtn) cancelBtn.classList.add('hidden');
        const title = document.getElementById('order-form-title');
        if (title) title.innerHTML = '<i class="fas fa-plus-circle text-[var(--primary-600)] mr-2"></i>Novo Pedido / Orçamento';
    } finally {
        isResettingOrderForm = false;
    }
}

function openEditOrder(orderId) {
    const order = orders.find(o => String(o.id) === String(orderId));
    if (!order) return;
    editingOrderId = order.id;
    document.getElementById('order-customer-select').value = order.customerId ?? '';
    document.getElementById('order-entry-date').value = order.entryDate || '';
    document.getElementById('order-delivery-date').value = order.deliveryDate || '';
    const budgetDelivery = document.getElementById('order-budget-delivery-date');
    if (budgetDelivery) budgetDelivery.value = order.budgetDeliveryDate || '';
    document.getElementById('order-description').value = order.description || '';
    const submitBtn = document.getElementById('order-submit-btn');
    if (submitBtn) submitBtn.innerHTML = '<i class="fas fa-save mr-1"></i>Salvar Alterações';
    const cancelBtn = document.getElementById('order-cancel-edit-btn');
    if (cancelBtn) cancelBtn.classList.remove('hidden');
    const title = document.getElementById('order-form-title');
    if (title) title.innerHTML = '<i class="fas fa-pen text-[var(--primary-600)] mr-2"></i>Editar Pedido / Orçamento';
    const view = document.getElementById('pedidos-view');
    if (view) view.scrollIntoView({ behavior: 'smooth', block: 'start' });
}

async function handleOrderFormSubmit(e) {
    e.preventDefault();
    const customerId = document.getElementById('order-customer-select').value;
    const entryDate = document.getElementById('order-entry-date').value;
    const deliveryDate = document.getElementById('order-delivery-date').value;
    const budgetDeliveryDate = document.getElementById('order-budget-delivery-date')?.value || '';
    const description = document.getElementById('order-description').value.trim();
    if (!description) { showToast('Informe a descrição do pedido.', 'error'); return; }
    if (!entryDate) { showToast('Informe a data de entrada.', 'error'); return; }

    if (editingOrderId) {
        const order = orders.find(o => String(o.id) === String(editingOrderId));
        if (!order) { resetOrderForm(); return; }
        order.customerId = customerId ? (isNaN(Number(customerId)) ? customerId : Number(customerId)) : null;
        order.entryDate = entryDate;
        order.deliveryDate = deliveryDate || '';
        order.budgetDeliveryDate = budgetDeliveryDate || '';
        order.description = description;
        order.updatedAt = Date.now();
        order._justMoved = true;
        saveOrders();
        renderOrders();
        await persistOrderToSupabase(order);
        resetOrderForm();
        showToast('Pedido atualizado com sucesso!', 'success');
        return;
    }

    const order = {
        id: Date.now(),
        customerId: customerId ? (isNaN(Number(customerId)) ? customerId : Number(customerId)) : null,
        entryDate,
        deliveryDate: deliveryDate || '',
        budgetDeliveryDate: budgetDeliveryDate || '',
        description,
        status: 'espera',
        createdAt: Date.now(),
        updatedAt: Date.now(),
        _justMoved: true
    };
    orders.push(order);
    saveOrders();
    renderOrders();
    await persistOrderToSupabase(order);
    resetOrderForm();
    showToast('Pedido salvo com sucesso!', 'success');
}

function openOrderDetails(orderId) {
    const order = orders.find(o => String(o.id) === String(orderId));
    if (!order) return;
    const statusLabel = order.status === 'espera' ? 'Em espera' : order.status === 'producao' ? 'Em produção' : order.status === 'pronto' ? 'Pronto' : 'Entregue';
    const statusBadge = order.status === 'espera' ? 'bg-red-100 text-red-700' : order.status === 'producao' ? 'bg-yellow-100 text-yellow-800' : order.status === 'pronto' ? 'bg-green-100 text-green-700' : 'bg-emerald-100 text-emerald-700';
    let modal = document.getElementById('modal-order-details');
    if (!modal) {
        modal = document.createElement('div');
        modal.id = 'modal-order-details';
        modal.className = 'fixed inset-0 z-[200] hidden items-center justify-center bg-black/50 p-4';
        modal.innerHTML = `
            <div class="bg-white w-full max-w-lg rounded-xl shadow-xl overflow-hidden">
                <div class="px-5 py-4 border-b border-gray-200 flex items-center justify-between">
                    <h2 class="text-lg font-bold text-gray-800"><i class="fas fa-clipboard-list mr-2 text-[var(--primary-600)]"></i>Detalhes do Pedido</h2>
                    <button type="button" class="close-order-details text-gray-400 hover:text-gray-700 text-xl leading-none" title="Fechar">&times;</button>
                </div>
                <div id="order-details-body" class="p-5"></div>
                <div class="px-5 py-3 bg-gray-50 border-t border-gray-200 flex justify-end">
                    <button type="button" class="close-order-details px-4 py-2 rounded bg-gray-200 text-gray-800 text-sm font-semibold hover:bg-gray-300">Fechar</button>
                </div>
            </div>
        `;
        document.body.appendChild(modal);
        modal.addEventListener('click', (e) => {
            if (e.target === modal || e.target.closest('.close-order-details')) closeModal('modal-order-details');
        });
    }
    const deliveredDate = order.deliveredAt ? new Date(order.deliveredAt).toLocaleDateString('pt-BR') : '';
    document.getElementById('order-details-body').innerHTML = `
        <div class="flex items-center gap-2 mb-4">
            <span class="inline-flex items-center px-2.5 py-1 rounded-full text-xs font-bold ${statusBadge}">${statusLabel}</span>
            <span class="text-xs text-gray-400">Pedido #${escapeHtml(order.id)}</span>
        </div>
        <div class="space-y-3 text-sm">
            <div>
                <p class="text-xs font-semibold uppercase tracking-wide text-gray-400 mb-1">Cliente</p>
                <p class="text-gray-800 font-medium">${escapeHtml(getOrderCustomerName(order.customerId))}</p>
            </div>
            <div class="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                    <p class="text-xs font-semibold uppercase tracking-wide text-gray-400 mb-1">Data de entrada</p>
                    <p class="text-gray-800 font-medium">${formatDateBR(order.entryDate)}</p>
                </div>
                <div>
                    <p class="text-xs font-semibold uppercase tracking-wide text-gray-400 mb-1">Data de entrega</p>
                    <p class="text-gray-800 font-medium">${formatDateBR(order.deliveryDate)}</p>
                </div>
                <div>
                    <p class="text-xs font-semibold uppercase tracking-wide text-gray-400 mb-1">Data entrega orçamento</p>
                    <p class="text-gray-800 font-medium">${formatDateBR(order.budgetDeliveryDate)}</p>
                </div>
            </div>
            ${deliveredDate ? `
            <div>
                <p class="text-xs font-semibold uppercase tracking-wide text-gray-400 mb-1">Entregue em</p>
                <p class="text-gray-800 font-medium">${deliveredDate}</p>
            </div>
            ` : ''}
            <div>
                <p class="text-xs font-semibold uppercase tracking-wide text-gray-400 mb-1">Descrição</p>
                <div class="rounded-lg bg-gray-50 border border-gray-200 p-3 text-gray-800 whitespace-pre-wrap break-words">${escapeHtml(order.description)}</div>
            </div>
        </div>
    `;
    openModal('modal-order-details');
}

function deleteOrder(orderId) {
    openConfirmationModal('Excluir Pedido', 'Tem certeza que deseja excluir este pedido?', async () => {
        orders = orders.filter(o => String(o.id) !== String(orderId));
        saveOrders();
        renderOrders();
        await deleteOrderFromSupabase(orderId);
        if (String(editingOrderId) === String(orderId)) resetOrderForm();
        showToast('Pedido excluído.', 'success');
    });
}

async function markOrderDelivered(orderId) {
    const order = orders.find(o => String(o.id) === String(orderId));
    if (!order || order.status !== 'pronto') return;
    order.status = 'entregue';
    order.deliveredAt = Date.now();
    order.updatedAt = Date.now();
    order._justMoved = true;
    saveOrders();
    renderOrders();
    await persistOrderToSupabase(order);
    showToast('Pedido marcado como entregue!', 'success');
}

function getDeliveredDate(order) {
    if (order.deliveredAt) return new Date(order.deliveredAt);
    if (order.deliveryDate) return new Date(order.deliveryDate + 'T00:00:00');
    if (order.updatedAt) return new Date(order.updatedAt);
    return null;
}

function populateDeliveredFilters() {
    const monthSelect = document.getElementById('delivered-month-filter');
    const yearSelect = document.getElementById('delivered-year-filter');
    if (!monthSelect || !yearSelect) return;
    const selectedMonth = monthSelect.value;
    const selectedYear = yearSelect.value;
    const monthNames = ["Janeiro", "Fevereiro", "Março", "Abril", "Maio", "Junho", "Julho", "Agosto", "Setembro", "Outubro", "Novembro", "Dezembro"];
    monthSelect.innerHTML = '<option value="">Todos os meses</option>' + monthNames.map((m, i) => `<option value="${i}">${m}</option>`).join('');
    const years = new Set();
    const currentYear = new Date().getFullYear();
    for (let y = currentYear; y >= 2020; y--) years.add(y);
    orders.filter(o => o.status === 'entregue').forEach(o => {
        const d = getDeliveredDate(o);
        if (d && !isNaN(d.getTime())) years.add(d.getFullYear());
    });
    yearSelect.innerHTML = '<option value="">Todos os anos</option>' + [...years].sort((a, b) => b - a).map(y => `<option value="${y}">${y}</option>`).join('');
    monthSelect.value = selectedMonth;
    yearSelect.value = selectedYear;
}

function renderDeliveredOrders() {
    const list = document.getElementById('delivered-orders-list');
    const countEl = document.getElementById('count-entregue');
    if (!list) return;
    populateDeliveredFilters();
    const monthValue = document.getElementById('delivered-month-filter')?.value || '';
    const yearValue = document.getElementById('delivered-year-filter')?.value || '';
    const filterMonth = monthValue !== '' ? parseInt(monthValue, 10) : null;
    const filterYear = yearValue !== '' ? parseInt(yearValue, 10) : null;
    const allDelivered = orders.filter(o => o.status === 'entregue');
    const delivered = allDelivered
        .filter(o => {
            const d = getDeliveredDate(o);
            if (!d || isNaN(d.getTime())) return filterMonth === null && filterYear === null;
            if (filterMonth !== null && d.getMonth() !== filterMonth) return false;
            if (filterYear !== null && d.getFullYear() !== filterYear) return false;
            return true;
        })
        .sort((a, b) => {
            const da = getDeliveredDate(a);
            const db = getDeliveredDate(b);
            return (db ? db.getTime() : 0) - (da ? da.getTime() : 0);
        });
    if (countEl) countEl.textContent = delivered.length;
    if (delivered.length === 0) {
        const message = allDelivered.length === 0
            ? 'Nenhum pedido entregue ainda.'
            : 'Nenhum pedido entregue para o filtro selecionado.';
        list.innerHTML = `<p class="text-center text-sm text-[var(--text-secondary)] py-4">${message}</p>`;
        return;
    }
    list.innerHTML = '';
    delivered.forEach(order => {
        const item = document.createElement('div');
        item.className = 'delivered-order-item cursor-pointer bg-white rounded-lg border border-slate-200 border-l-4 border-l-emerald-500 p-3 flex flex-col sm:flex-row sm:items-start sm:justify-between gap-3';
        item.dataset.id = order.id;
        if (order._justMoved) { item.className += ' just-moved'; delete order._justMoved; }
        const deliveredDateObj = getDeliveredDate(order);
        const deliveredDate = deliveredDateObj && !isNaN(deliveredDateObj.getTime()) ? deliveredDateObj.toLocaleDateString('pt-BR') : '-';
        item.innerHTML = `
            <div class="min-w-0">
                <div class="flex items-center gap-2 flex-wrap">
                    <p class="font-bold text-[15px] text-gray-800 break-words">${escapeHtml(order.description)}</p>
                    <span class="inline-flex items-center px-2 py-0.5 rounded-full text-[11px] font-semibold bg-emerald-100 text-emerald-700">Entregue</span>
                </div>
                <div class="mt-1.5 text-[13px] text-gray-600 space-y-1 font-medium">
                    <p><i class="fas fa-user w-4 mr-1 text-gray-400"></i>${escapeHtml(getOrderCustomerName(order.customerId))}</p>
                    <p><i class="fas fa-calendar-check w-4 mr-1 text-gray-400"></i>Entregue em: <span class="text-gray-800">${deliveredDate}</span>
                    <span class="mx-2 text-gray-300">|</span>
                    <i class="fas fa-sign-in-alt mr-1 text-gray-400"></i>Entrada: <span class="text-gray-800">${formatDateBR(order.entryDate)}</span></p>
                </div>
            </div>
            <div class="flex items-center gap-2 shrink-0 self-end sm:self-start">
                <button type="button" class="delete-order-btn text-gray-400 hover:text-red-600 p-1" data-id="${order.id}" title="Excluir"><i class="fas fa-trash-alt"></i></button>
            </div>
        `;
        list.appendChild(item);
    });
}

// --- MÓDULO DE SERVIÇOS ---
let serviceCategories = [];
let services = [];
let serviceTransactions = [];

// --- MÓDULO DE PRODUTOS DE COMPRA E VENDA ---
let productCategories = [];
let resaleProducts = [];
let productTransactions = [];

let currentSaleDetails = null;
let rascunhos = [];
let backupInterval = null;
const BACKUP_INTERVAL_MINUTES = 60;

// --- FUNÇÃO PARA CARREGAR MÁQUINAS, INSUMOS E ORÇAMENTOS DO SUPABASE ---
async function loadOrcamentoDataFromSupabase() {
    try {
        const { data: maquinasData } = await supabaseClient.from('maquinas').select('*');
        if (maquinasData && maquinasData.length > 0) {
            machines = maquinasData.map(m => ({
                id: m.id, name: m.nome, power: parseFloat(m.potencia),
                electricityPrice: parseFloat(m.preco_luz), machineValue: parseFloat(m.valor_maquina),
                yearsOfUse: parseFloat(m.anos_uso), hoursPerDay: parseFloat(m.horas_dia),
                depreciation: parseFloat(m.depreciacao) || 0, costPerHour: parseFloat(m.custo_hora)
            }));
            orcamentoMachinesFromDB = true;
        }

        const { data: insumosData } = await supabaseClient.from('insumos_orcamento').select('*');
        if (insumosData && insumosData.length > 0) {
            supplyCatalog = insumosData.map(s => ({
                id: s.id, name: s.nome, packagePrice: parseFloat(s.preco_pacote),
                packageQuantity: parseFloat(s.qtd_pacote), unitCost: parseFloat(s.custo_unitario)
            }));
            orcamentoSuppliesFromDB = true;
        }

        const { data: filamentosData } = await supabaseClient.from('filamentos').select('*');
        if (filamentosData && filamentosData.length > 0) {
            filamentCatalog = filamentosData.map(f => ({
                id: f.id, name: f.nome, priceKg: parseFloat(f.preco_kg)
            }));
            orcamentoFilamentsFromDB = true;
        } else {
            const saved = localStorage.getItem('orcamentoFilaments');
            if (saved) {
                try { filamentCatalog = JSON.parse(saved); } catch (e) {}
            }
        }

        const { data: orcamentosData } = await supabaseClient.from('orcamentos').select('*');
        if (orcamentosData && orcamentosData.length > 0) {
            savedBudgets = orcamentosData.map(b => ({
                id: b.id, date: b.data,
                deliveryDate: b.data_entrega || '',
                budgetDeliveryDate: b.data_entrega_orcamento || '',
                clienteName: b.cliente_nome,
                clienteId: b.cliente_id ? String(b.cliente_id) : '',
                produto: b.produto, quantidade: parseFloat(b.quantidade),
                custoTotal: parseFloat(b.custo_total), precoSugerido: parseFloat(b.preco_sugerido),
                precoFinal: parseFloat(b.preco_final), lucro: parseFloat(b.lucro),
                margem: parseFloat(b.margem), taxa: parseFloat(b.taxa_plataforma),
                taxaFixa: parseFloat(b.taxa_fixa),
                custoMarketplace: b.custo_marketplace ? parseFloat(b.custo_marketplace) : null,
                valorRecebido: b.valor_recebido ? parseFloat(b.valor_recebido) : null,
                tempoGasto: parseFloat(b.tempo_gasto),
                valorHora: parseFloat(b.valor_hora),
                materials: b.materiais_json ? JSON.parse(b.materiais_json) : [],
                machines: b.maquinas_json ? JSON.parse(b.maquinas_json) : [],
                filamentos: b.filamentos_json ? JSON.parse(b.filamentos_json) : [],
                custoMateriais: parseFloat(b.custo_materiais) || 0,
                custoMaquinas: parseFloat(b.custo_maquinas) || 0,
                custoMO: parseFloat(b.custo_mo) || 0,
                custoFixo: parseFloat(b.custo_fixo) || 0,
                modoCalculo: b.modo_calculo || 'grafica',
                peso: parseFloat(b.peso) || 0, filamentoId: b.filamento_id ? parseInt(b.filamento_id) : 0,
                tempoImpressao: parseFloat(b.tempo_impressao) || 0,
                falhas: parseFloat(b.falhas) || 10, acabamento: parseFloat(b.acabamento) || 10,
                fixacao: parseFloat(b.fixacao) || 0.10, roiMeses: parseFloat(b.roi_meses) || 12,
                maquinasAtivas: parseFloat(b.maquinas_ativas) || 1,
                aluguel: 0, internet: 0, mei: 0, outros: 0, horasDia: 1, diasMes: 1,
                status: b.status || 'rascunho', createdAt: b.created_at || b.data,
                isKit: b.is_kit || false, precoKit: parseFloat(b.preco_kit) || 0,
                produtoId: b.produto_id ? parseInt(b.produto_id) : null
            }));
            const fixosData = orcamentosData.map(b => {
                if (b.custos_fixos_json) {
                    try { return JSON.parse(b.custos_fixos_json); } catch(e) {}
                }
                return {};
            });
            savedBudgets.forEach((b, i) => {
                const f = fixosData[i] || {};
                b.aluguel = parseFloat(f.aluguel) || 0;
                b.internet = parseFloat(f.internet) || 0;
                b.mei = parseFloat(f.mei) || 0;
                b.outros = parseFloat(f.outros) || 0;
                b.horasDia = parseFloat(f.horas_dia) || 1;
                b.diasMes = parseFloat(f.dias_mes) || 1;
                b.custoFixo3D = parseFloat(f.custo_fixo_3d) || 0;
                b.precoLuz = parseFloat(f.preco_luz) || 0;
                b.horasDia3d = parseFloat(f.horas_dia_3d) || 8;
                b.diasMes3d = parseFloat(f.dias_mes_3d) || 22;
                b.canalVenda = normalizarCanalVenda(f.venda_lojista);
            });
            orcamentoBudgetsFromDB = true;
        }
        orcamentoLoadFromDBSuccess = true;
    } catch (error) {
        console.error("Erro ao carregar dados de orçamento do Supabase:", error);
    }
    await loadRascunhosFromSupabase();
    saveOrcamentoData();
    cleanupOldDrafts();
    // Envia para a nuvem qualquer dado que ainda esteja apenas neste aparelho
    if (orcamentoLoadFromDBSuccess) {
        await mergeLocalOrcamentoToSupabase();
    }
}

async function loadRascunhosFromSupabase() {
    try {
        const { data: rascunhosData } = await supabaseClient.from('rascunhos').select('*');
        if (rascunhosData && rascunhosData.length > 0) {
            rascunhos = rascunhosData.map(r => ({
                id: r.id, date: r.data || '', clienteName: r.cliente_nome || '',
                clienteId: r.cliente_id ? String(r.cliente_id) : '',
                produto: r.produto || '', quantidade: parseFloat(r.quantidade) || 1,
                tempoGasto: parseFloat(r.tempo_gasto) || 0,
                valorHora: parseFloat(r.valor_hora) || 0,
                margem: parseFloat(r.margem) || 0,
                taxa: parseFloat(r.taxa_plataforma) || 0,
                taxaFixa: parseFloat(r.taxa_fixa) || 0,
                aluguel: parseFloat(r.aluguel) || 0,
                internet: parseFloat(r.internet) || 0,
                mei: parseFloat(r.mei) || 0,
                outros: parseFloat(r.outros) || 0,
                horasDia: parseFloat(r.horas_dia) || 1,
                diasMes: parseFloat(r.dias_mes) || 1,
                modoCalculo: r.modo_calculo || 'grafica',
                peso: parseFloat(r.peso) || 0,
                filamentoId: r.filamento_id ? parseInt(r.filamento_id) : 0,
                filamentos: r.filamentos_json ? JSON.parse(r.filamentos_json) : [],
                tempoImpressao: parseFloat(r.tempo_impressao) || 0,
                falhas: parseFloat(r.falhas) || 10,
                acabamento: parseFloat(r.acabamento) || 10,
                fixacao: parseFloat(r.fixacao) || 0.10,
                roiMeses: parseFloat(r.roi_meses) || 12,
                maquinasAtivas: parseFloat(r.maquinas_ativas) || 1,
                custoFixo3D: parseFloat(r.custo_fixo_3d) || 0,
                precoLuz: parseFloat(r.preco_luz) || 0,
                horasDia3d: parseFloat(r.horas_dia_3d) || 8,
                diasMes3d: parseFloat(r.dias_mes_3d) || 22,
                materials: r.materiais_json ? JSON.parse(r.materiais_json) : [],
                machines: r.maquinas_json ? JSON.parse(r.maquinas_json) : [],
                isKit: r.is_kit || false,
                precoKit: parseFloat(r.preco_kit) || 0,
                produtoId: r.produto_id ? parseInt(r.produto_id) : null,
                createdAt: r.created_at
            }));
            const fixosData = rascunhosData.map(r => {
                if (r.custos_fixos_json) {
                    try { return JSON.parse(r.custos_fixos_json); } catch(e) {}
                }
                return {};
            });
            rascunhos.forEach((r, i) => {
                const f = fixosData[i] || {};
                if (f.aluguel !== undefined) r.aluguel = parseFloat(f.aluguel);
                if (f.internet !== undefined) r.internet = parseFloat(f.internet);
                if (f.mei !== undefined) r.mei = parseFloat(f.mei);
                if (f.outros !== undefined) r.outros = parseFloat(f.outros);
                if (f.horas_dia !== undefined) r.horasDia = parseFloat(f.horas_dia);
                if (f.dias_mes !== undefined) r.diasMes = parseFloat(f.dias_mes);
                if (f.custo_fixo_3d !== undefined) r.custoFixo3D = parseFloat(f.custo_fixo_3d);
                if (f.preco_luz !== undefined) r.precoLuz = parseFloat(f.preco_luz);
                if (f.horas_dia_3d !== undefined) r.horasDia3d = parseFloat(f.horas_dia_3d);
                if (f.dias_mes_3d !== undefined) r.diasMes3d = parseFloat(f.dias_mes_3d);
                r.canalVenda = normalizarCanalVenda(f.venda_lojista);
            });
            orcamentoRascunhosFromDB = true;
        }
    } catch (error) {
        console.error("Erro ao carregar rascunhos do Supabase:", error);
    }
}

// --- FUNÇÃO PARA SALVAR LOCALMENTE (Para o Caixa e Tema) ---
function saveData() {
    try {
        localStorage.setItem('cashBalance', JSON.stringify(cashBalance));
        localStorage.setItem('theme', document.documentElement.getAttribute('data-theme'));
    } catch (error) {
        console.error("Erro ao guardar dados:", error);
    }
    syncCashBalanceToSupabase();
}

// --- SALVAR O SALDO DO CAIXA NO SUPABASE (compartilhado entre aparelhos) ---
async function syncCashBalanceToSupabase() {
    try {
        const { error } = await supabaseClient.from('caixa').upsert({
            id: 1,
            saldo: cashBalance,
            updated_at: new Date().toISOString()
        }, { onConflict: 'id' });
        if (error) throw error;
        return true;
    } catch (e) {
        console.error('Erro ao sincronizar o caixa com o Supabase:', e.message || e);
        return false;
    }
}

// --- CARREGAR DADOS DO SUPABASE ---
async function loadDataFromSupabase() {
    toggleLoading(true);
    try {
        const { data: categoriasData } = await supabaseClient.from('categorias').select('*');
        categories = (categoriasData && categoriasData.length > 0) ? categoriasData.map(c => ({ id: c.id, name: c.nome })) : [{ id: 1, name: 'Sem Categoria' }];

        const { data: produtosData } = await supabaseClient.from('produtos').select('*');
        products = (produtosData || []).map(p => ({ id: p.id, name: p.nome, price: parseFloat(p.preco), cost: parseFloat(p.custo), categoryId: p.categoria_id, barcode: p.codigo_barras, sku: p.sku != null ? p.sku : null, modoCalculo: p.modo_calculo || 'grafica' }));

        // Carrega os dados de orçamento dos produtos (compartilhado entre aparelhos)
        try {
            const { data: produtoBudgetData } = await supabaseClient.from('produto_budget').select('*');
            if (produtoBudgetData && produtoBudgetData.length > 0) {
                const budgetMap = {};
                produtoBudgetData.forEach(rb => {
                    budgetMap[String(rb.produto_id)] = rb.budget_json;
                });
                products.forEach(p => {
                    const stored = budgetMap[String(p.id)];
                    if (stored) {
                        p.budgetData = (typeof stored === 'string') ? JSON.parse(stored) : stored;
                    }
                });
            }
        } catch (e) {
            console.error('Erro ao carregar dados de orçamento dos produtos:', e);
        }

        const { data: clientesData } = await supabaseClient.from('clientes').select('*');
        customers = (clientesData && clientesData.length > 0) ? clientesData.map(c => ({ id: c.id, name: c.nome, contact: c.contato || '' })) : [{ id: 1, name: 'Cliente Balcão', contact: '' }];

        const { data: insumosData } = await supabaseClient.from('insumos').select('*');
        rawMaterials = (insumosData || []).map(rm => ({ id: rm.id, name: rm.nome, supplier: rm.fornecedor || '', stock: parseFloat(rm.estoque), unit: rm.unidade, totalCost: parseFloat(rm.custo_total), receiptDate: rm.data_recebimento ? rm.data_recebimento.split('T')[0] : '' }));

        const { data: transacoesData, error: transacoesError } = await supabaseClient.from('transacoes').select('*');
        const { data: itensData, error: itensError } = await supabaseClient.from('itens_transacao').select('*');
        if (transacoesError) console.error('Erro ao carregar transacoes:', transacoesError);
        if (itensError) console.error('Erro ao carregar itens_transacao:', itensError);

        transactions = (transacoesData || []).map(t => {
            let itensDestaTransacao = (itensData || []).filter(item => String(item.transacao_id) === String(t.id));
            
            let itemsFormatados;
            if (itensDestaTransacao.length > 0) {
                itemsFormatados = itensDestaTransacao.map(item => {
                    const produtoOriginal = products.find(p => String(p.id) === String(item.produto_id)) || {};
                    return { 
                        id: item.produto_id, 
                        name: produtoOriginal.name || 'Produto Excluído', 
                        price: parseFloat(item.preco_unitario), 
                        quantity: parseInt(item.quantidade), 
                        cost: parseFloat(produtoOriginal.cost || 0), 
                        discount: { type: 'fixed', value: parseFloat(item.desconto_item) || 0 } 
                    };
                });
            } else if (t.descricao && t.tipo === 'venda') {
                try {
                    const parsed = JSON.parse(t.descricao);
                    if (Array.isArray(parsed) && parsed.length > 0) {
                        itemsFormatados = parsed.map(item => ({
                            id: item.id,
                            name: item.name || 'Produto',
                            price: parseFloat(item.price),
                            quantity: parseInt(item.quantity),
                            cost: parseFloat(item.cost || 0),
                            discount: item.discount || { type: 'fixed', value: 0 }
                        }));
                    } else {
                        itemsFormatados = [];
                    }
                } catch (e) {
                    itemsFormatados = [];
                }
            } else {
                itemsFormatados = [];
            }
            
            const quantidadeTotal = itemsFormatados.reduce((sum, i) => sum + i.quantity, 0);

            return { 
                id: t.id, 
                type: t.tipo, 
                amount: parseFloat(t.valor_total), 
                cost: parseFloat(t.custo_total || 0), 
                discount: parseFloat(t.desconto_geral || 0), 
                description: t.tipo === 'venda' ? `Venda de ${quantidadeTotal} item(s)` : (t.descricao || t.tipo),
                date: new Date(t.data_venda).getTime(), 
                customerId: t.cliente_id, 
                method: t.metodo_pagamento, 
                installments: t.parcelas, 
                status: t.status, 
                reversed: t.estornada || false, 
                items: itemsFormatados,
                modoCalculo: t.modo_calculo || null
            };
        });

        transactions.sort((a, b) => a.date - b.date);

        // Carrega o saldo do caixa do Supabase (compartilhado entre aparelhos)
        try {
            const { data: caixaData } = await supabaseClient.from('caixa').select('*').eq('id', 1).maybeSingle();
            if (caixaData && caixaData.saldo != null) {
                cashBalance = parseFloat(caixaData.saldo) || 0.00;
            } else {
                cashBalance = JSON.parse(localStorage.getItem('cashBalance')) || 0.00;
            }
        } catch (e) {
            console.error("Erro ao carregar caixa do Supabase:", e);
            cashBalance = JSON.parse(localStorage.getItem('cashBalance')) || 0.00;
        }
        localStorage.setItem('cashBalance', JSON.stringify(cashBalance));
        syncCashBalanceToSupabase();

        const savedTheme = localStorage.getItem('theme') || 'light';
        applyTheme(savedTheme);

        // Carrega os dados de serviços do Supabase
        try {
            const { data: servCategoriasData } = await supabaseClient.from('servico_categorias').select('*');
            serviceCategories = (servCategoriasData && servCategoriasData.length > 0) ? servCategoriasData.map(c => ({ id: c.id, name: c.nome })) : [];

            const { data: servicosData } = await supabaseClient.from('servicos').select('*');
            services = (servicosData || []).map(s => ({
                id: s.id, name: s.nome, categoryId: s.categoria_id,
                baseValue: parseFloat(s.valor_base || 0),
                costs: typeof s.custos_json === 'string' ? JSON.parse(s.custos_json) : (s.custos_json || [])
            }));

            const { data: servTransData } = await supabaseClient.from('servico_transacoes').select('*');
            serviceTransactions = (servTransData || []).map(st => ({
                id: st.id, serviceId: st.servico_id,
                date: st.data ? new Date(st.data).getTime() : Date.now(),
                received: parseFloat(st.valor_recebido || 0),
                costs: typeof st.custos_json === 'string' ? JSON.parse(st.custos_json) : (st.custos_json || []),
                lucro: parseFloat(st.lucro || 0),
                description: st.descricao || ''
            })).sort((a, b) => a.date - b.date);
        } catch (e) {
            console.error("Erro ao carregar serviços do Supabase:", e);
        }

        // Carrega os dados de produtos de compra e venda do Supabase
        try {
            const { data: prodCategoriasData } = await supabaseClient.from('produto_categorias').select('*');
            productCategories = (prodCategoriasData && prodCategoriasData.length > 0) ? prodCategoriasData.map(c => ({ id: c.id, name: c.nome })) : [];

            const { data: produtosRevendaData } = await supabaseClient.from('produtos_revenda').select('*');
            resaleProducts = (produtosRevendaData || []).map(p => ({
                id: p.id, name: p.nome, categoryId: p.categoria_id,
                buyPrice: parseFloat(p.preco_compra || 0),
                sellPrice: parseFloat(p.preco_venda || 0),
                quantity: parseFloat(p.quantidade || 0),
                costs: typeof p.custos_json === 'string' ? JSON.parse(p.custos_json) : (p.custos_json || []),
                purchaseDate: p.data_compra || null
            }));

            const { data: prodTransData } = await supabaseClient.from('produto_transacoes').select('*');
            productTransactions = (prodTransData || []).map(t => ({
                id: t.id, productId: t.produto_id, tipo: t.tipo || 'venda',
                date: t.data ? new Date(t.data).getTime() : Date.now(),
                quantity: parseFloat(t.quantidade || 1),
                valor: parseFloat(t.valor_total || 0),
                costs: typeof t.custos_json === 'string' ? JSON.parse(t.custos_json) : (t.custos_json || []),
                lucro: parseFloat(t.lucro || 0),
                description: t.descricao || ''
            })).sort((a, b) => a.date - b.date);
        } catch (e) {
            console.error("Erro ao carregar produtos de compra e venda do Supabase:", e);
        }

        await loadOrcamentoDataFromSupabase();

    } catch (error) {
        console.error("Erro ao conectar com o Supabase:", error);
    } finally {
        initializeAppUI();
        loadOrcamentoAdvancedConfig();
        toggleLoading(false);
    }
}

// --- LÓGICA DE LOGIN E SESSÃO ---
window.onload = async function() {
    toggleLoading(true);
    const { data: { session } } = await supabaseClient.auth.getSession();
    
    if (session) {
        showApp();
    } else {
        showLogin();
    }
};

function showApp() {
    document.getElementById('login-view').style.display = 'none';
    document.getElementById('app-layout').style.display = 'block';
    loadOrcamentoAdvancedConfig();
    loadDataFromSupabase();
}

function showLogin() {
    document.getElementById('login-view').style.display = 'flex';
    document.getElementById('app-layout').style.display = 'none';
    toggleLoading(false);
}

async function logout() {
    toggleLoading(true);
    await supabaseClient.auth.signOut();
    window.location.reload();
}

document.getElementById('login-form')?.addEventListener('submit', async (e) => {
    e.preventDefault();
    toggleLoading(true);
    
    const email = document.getElementById('login-email').value;
    const password = document.getElementById('login-password').value;
    
    const { data, error } = await supabaseClient.auth.signInWithPassword({
        email: email,
        password: password,
    });

    if (error) {
        showToast("E-mail ou senha incorretos!", "error");
        toggleLoading(false);
    } else {
        showToast("Login efetuado com sucesso!", "success");
        showApp();
    }
});

function initializeAppUI() {
    switchView('dashboard-view');
    loadLogo();
    renderProducts();
    renderCart();
    updateCashBalance();
    renderCustomers();
    renderCategoryFilters();
    loadFeiraCosts();
    loadOrders().then(renderOrders);
    setupOrdersKanban();

    if (!areEventListenersAdded) {
        addEventListeners();
        areEventListenersAdded = true;
    }
    
    startBackupTimer();
}

// --- FUNÇÕES DE LÓGICA PRINCIPAL ---
async function addProduct(name, price, cost, categoryId, barcode, modoCalculo, sku) {
    if (products.some(p => p.name.toLowerCase() === name.toLowerCase())) {
        showToast('Produto com este nome já está registado!', 'error');
        return;
    }
    if (barcode && products.some(p => p.barcode === barcode)) {
        showToast('Este código de barras já está associado a outro produto!', 'error');
        return;
    }

    toggleLoading(true);
    try {
        const novoProduto = {
            id: Date.now(),
            nome: name,
            preco: parseFloat(price),
            custo: parseFloat(cost),
            categoria_id: parseInt(categoryId) || 1,
            codigo_barras: barcode ? barcode.trim() : null,
            modo_calculo: modoCalculo || 'grafica'
        };

        const skuNum = (sku != null && String(sku).trim() !== '') ? parseInt(sku, 10) : null;
        if (skuNum != null && isFinite(skuNum)) novoProduto.sku = skuNum;

        try {
            const { error } = await supabaseClient.from('produtos').insert([novoProduto]);
            if (error) throw error;
        } catch (e) {
            if (e.code === '42703' || e.message?.includes('modo_calculo') || e.message?.includes('sku')) {
                delete novoProduto.modo_calculo;
                delete novoProduto.sku;
                const { error } = await supabaseClient.from('produtos').insert([novoProduto]);
                if (error) throw error;
            } else {
                throw e;
            }
        }

        showToast('Novo produto adicionado na nuvem!');
        await loadDataFromSupabase(); 
        
    } catch (error) {
        console.error("Erro ao salvar produto:", error);
        showToast('Erro ao salvar produto no banco.', 'error');
    } finally {
        toggleLoading(false);
    }
}

function addByBarcode(barcode) {
    if (!barcode) return;
    const product = products.find(p => p.barcode && p.barcode === barcode);
    if (product) {
        addToCart(product.id);
    } else {
        showToast(`Produto com código de barras "${barcode}" não encontrado.`, 'error');
    }
}

// --- FUNÇÕES DE RENDERIZAÇÃO E UI ---
function formatCurrency(value) { return (value || 0).toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' }); }

function localISOString(date) {
    const d = date || new Date();
    const pad = (n) => String(n).padStart(2, '0');
    return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
}

function localISOStringWithOffset(date) {
    const d = date || new Date();
    const offsetMinutes = -d.getTimezoneOffset();
    const sign = offsetMinutes >= 0 ? '+' : '-';
    const abs = Math.abs(offsetMinutes);
    const pad = (n) => String(n).padStart(2, '0');
    return `${localISOString(d)}${sign}${pad(Math.floor(abs / 60))}:${pad(abs % 60)}`;
}

function localDateString(date) {
    const d = date || new Date();
    return d.toLocaleDateString('en-CA');
}

function toggleLoading(isLoading) { document.getElementById('loading-overlay').classList.toggle('hidden', !isLoading); }

function renderProducts(filter = '', categoryId = 'all') {
    const productGrid = document.getElementById('product-grid');
    if(!productGrid) return;
    productGrid.innerHTML = '';

    const term = filter.toLowerCase().trim();
    let filteredProducts = products.filter(p =>
        p.name.toLowerCase().includes(term) ||
        (p.sku != null && String(p.sku).toLowerCase().includes(term))
    );
    if (categoryId !== 'all') {
        filteredProducts = filteredProducts.filter(p => p.categoryId == categoryId);
    }

    if (filteredProducts.length === 0) {
        productGrid.innerHTML = `<p class="col-span-full text-center text-gray-500 mt-8">Nenhum produto encontrado.</p>`;
        return;
    }

    filteredProducts.forEach(product => {
        const card = document.createElement('div');
        card.className = `product-card relative flex flex-col p-4 rounded-lg shadow cursor-pointer hover:bg-[var(--bg-secondary)]`;
        card.setAttribute('title', product.name);

        const bd = product.budgetData;
        const isMpCard = bd && bd.taxa && bd.taxa > 0;
        const valorRecebidoCard = isMpCard ? (bd.valorRecebido || bd.precoFinal) : null;

        card.innerHTML = `
            <div class="flex flex-col flex-1" data-action="add-to-cart" data-id="${product.id}">
                <h3 class="font-bold truncate mb-1">${product.name}</h3>
                ${product.sku != null ? `<p class="text-xs text-[var(--text-tertiary)]">SKU: ${product.sku}</p>` : ''}
                <div class="mt-auto">
                    <p class="text-[var(--primary-600)] font-semibold">${formatCurrency(product.price)}</p>
                    <p class="text-xs text-red-500/80">Custo: ${formatCurrency(product.cost)}</p>
                    ${product.price > 0 ? `<p class="text-xs text-green-600">Margem: ${(((product.price - product.cost) / product.price) * 100).toFixed(1)}%</p>` : ''}
                    ${isMpCard ? `<p class="text-xs text-purple-600">Venda: ${formatCurrency(bd.precoFinal)} | Recebido: ${formatCurrency(valorRecebidoCard)}</p>` : ''}
                </div>
            </div>
            <div class="flex justify-end gap-1 pt-2 border-t border-[var(--border-color)]" data-no-action>
                <button data-id="${product.id}" class="edit-product-btn text-blue-500 hover:text-blue-700 p-1 transition-colors" title="Editar ${product.name}"><i class="fas fa-edit"></i></button>
                <button data-id="${product.id}" class="view-product-budget-btn text-yellow-600 hover:text-yellow-800 p-1 transition-colors" title="Detalhes"><i class="fas fa-clipboard-list"></i></button>
                <button data-id="${product.id}" class="view-linked-budgets-btn text-purple-600 hover:text-purple-800 p-1 transition-colors" title="Ver orçamentos vinculados"><i class="fas fa-file-invoice"></i></button>
            </div>
        `;
        productGrid.appendChild(card);
    });
}

function updateVincularUI() {
    const produtoId = document.getElementById('orc-produto-id').value;
    const produtoNome = document.getElementById('orc-produto').value;
    const info = document.getElementById('produto-vinculado-info');
    const nomeSpan = document.getElementById('produto-vinculado-nome');
    const btnVincular = document.getElementById('btn-vincular-produto');
    const btnDesvincular = document.getElementById('btn-desvincular-produto');
    if (produtoId) {
        info.classList.remove('hidden');
        nomeSpan.textContent = produtoNome;
        btnVincular.classList.add('hidden');
        btnDesvincular.classList.remove('hidden');
    } else {
        info.classList.add('hidden');
        btnVincular.classList.remove('hidden');
        btnDesvincular.classList.add('hidden');
    }
}

function renderSelectProductList(filter = '') {
    const container = document.getElementById('select-product-list-container');
    if (!container) return;
    container.innerHTML = '';

    const filtered = products.filter(p => p.name.toLowerCase().includes(filter.toLowerCase()));

    if (filtered.length === 0) {
        container.innerHTML = '<p class="text-center text-gray-500 mt-4">Nenhum produto encontrado.</p>';
        return;
    }

    let html = '<table class="w-full text-left text-sm"><thead><tr class="border-b"><th class="p-2">Produto</th><th class="p-2">SKU</th><th class="p-2 text-right">Preço</th><th class="p-2 text-right">Custo</th><th class="p-2 text-center">Selecionar</th></tr></thead><tbody>';
    filtered.forEach(p => {
        html += `<tr class="border-b hover:bg-[var(--bg-tertiary)]">
            <td class="p-2 font-medium">${p.name}</td>
            <td class="p-2">${p.sku != null ? p.sku : '—'}</td>
            <td class="p-2 text-right">${formatCurrency(p.price)}</td>
            <td class="p-2 text-right text-red-500">${formatCurrency(p.cost)}</td>
            <td class="p-2 text-center">
                <button data-id="${p.id}" data-name="${p.name}" class="select-product-btn text-green-600 hover:text-green-800 p-1" title="Selecionar ${p.name}"><i class="fas fa-check-circle"></i> Vincular</button>
            </td>
        </tr>`;
    });
    html += '</tbody></table>';
    container.innerHTML = html;
}

function openProductSelector() {
    renderSelectProductList('');
    openModal('modal-selecionar-produto');
}

function selectProduto(id, name) {
    document.getElementById('orc-produto').value = name;
    document.getElementById('orc-produto-id').value = id;
    const product = products.find(p => p.id === id);
    if (product && product.modoCalculo) {
        document.getElementById('orc-modo-calculo').value = product.modoCalculo;
        toggleOrcamentoMode();
    }
    updateVincularUI();
    closeModal('modal-selecionar-produto');
}

function clearProdutoVinculo() {
    document.getElementById('orc-produto-id').value = '';
    updateVincularUI();
}

function renderProductEditList(filter = '') {
    const container = document.getElementById('edit-product-list-container');
    if(!container) return;
    container.innerHTML = '';

    const filtered = products.filter(p => p.name.toLowerCase().includes(filter.toLowerCase()));

    if (filtered.length === 0) {
        container.innerHTML = `<p class="text-center text-gray-500 mt-4">Nenhum produto encontrado.</p>`;
        return;
    }

    let tableHTML = `<table class="w-full text-left text-sm">
        <thead>
            <tr class="border-b">
                <th class="p-2">Produto</th>
                <th class="p-2">SKU</th>
                <th class="p-2">Categoria</th>
                <th class="p-2 text-right">Preço</th>
                <th class="p-2 text-right">Custo</th>
                <th class="p-2 text-center">Ações</th>
            </tr>
        </thead>
        <tbody>`;

    filtered.forEach(p => {
        const categoryName = categories.find(c => c.id == p.categoryId)?.name || 'N/A';
        tableHTML += `
            <tr class="border-b hover:bg-[var(--bg-tertiary)]">
                <td class="p-2 font-medium">${p.name}</td>
                <td class="p-2">${p.sku != null ? p.sku : '—'}</td>
                <td class="p-2">${categoryName}</td>
                <td class="p-2 text-right">${formatCurrency(p.price)}</td>
                <td class="p-2 text-right text-red-500">${formatCurrency(p.cost)}</td>
                <td class="p-2 text-center whitespace-nowrap">
                    <button data-id="${p.id}" class="edit-product-btn text-blue-500 p-1" title="Editar ${p.name}"><i class="fas fa-edit"></i></button>
                    <button data-id="${p.id}" class="view-product-budget-btn text-yellow-600 p-1" title="Detalhes"><i class="fas fa-clipboard-list"></i></button>
                </td>
            </tr>`;
    });

    tableHTML += `</tbody></table>`;
    container.innerHTML = tableHTML;
}

function renderCart() {
    const cartItems = document.getElementById('cart-items');
    if (!cartItems) return;
    if (cart.items.length === 0) { cartItems.innerHTML = '<p class="text-center text-[var(--text-secondary)] mt-8">O caixa está vazio.</p>'; }
    else {
        cartItems.innerHTML = '';
        cart.items.forEach((item, index) => {
            const salePrice = getItemSalePrice(item);
            const itemTotal = salePrice * item.quantity;
            let discountText = '';
            if (item.discount.value > 0) {
                const discountValue = item.discount.type === 'percentage' ? (itemTotal * item.discount.value / 100) : item.discount.value;
                discountText = `<span class="text-xs text-red-500">(-${formatCurrency(discountValue)})</span>`;
            }
            const customBox = item.customPricing
                ? `<div class="mt-2 grid grid-cols-2 gap-2 text-xs">
                        <label class="flex flex-col gap-1"><span class="text-[var(--text-secondary)]">Valor venda (R$)</span><input type="number" min="0" step="0.01" data-index="${index}" class="cart-custom-price w-full border rounded p-1 bg-[var(--bg-secondary)]" value="${parseFloat(item.customPrice) || 0}"></label>
                        <label class="flex flex-col gap-1"><span class="text-[var(--text-secondary)]">Custo (R$)</span><input type="number" min="0" step="0.01" data-index="${index}" class="cart-custom-cost w-full border rounded p-1 bg-[var(--bg-secondary)]" value="${parseFloat(item.customCost) || 0}"></label>
                   </div>`
                : '';
            cartItems.innerHTML += `<div class="bg-[var(--bg-tertiary)] p-3 rounded-lg">
                <div class="flex justify-between items-start gap-2">
                    <div class="min-w-0">
                        <p class="font-semibold">${item.name} ${discountText}</p>
                        <p class="text-sm text-[var(--text-secondary)]" data-role="cart-item-price">${item.quantity} x ${formatCurrency(salePrice)}</p>
                        <label class="inline-flex items-center gap-2 mt-1 text-xs text-[var(--text-secondary)] cursor-pointer select-none">
                            <input type="checkbox" data-index="${index}" class="toggle-custom-pricing rounded border-gray-300" ${item.customPricing ? 'checked' : ''}>
                            <span>Personalizar valores</span>
                        </label>
                    </div>
                    <div class="flex items-center gap-3 shrink-0">
                        <button data-index="${index}" class="apply-item-discount-btn text-blue-500 hover:text-blue-700" title="Desconto"><i class="fas fa-tag"></i></button>
                        <button data-index="${index}" class="decrease-qty-btn w-6 h-6 bg-gray-200 rounded-full font-bold">-</button>
                        <span>${item.quantity}</span>
                        <button data-index="${index}" class="increase-qty-btn w-6 h-6 bg-gray-200 rounded-full font-bold">+</button>
                        <button data-index="${index}" class="remove-from-cart-btn text-[var(--danger-500)] hover:text-[var(--danger-600)] ml-2" title="Remover"><i class="fas fa-trash-alt"></i></button>
                    </div>
                </div>
                ${customBox}
            </div>`;
        });
    }
    const checkoutButton = document.getElementById('checkout-button');
    if (checkoutButton) {
        checkoutButton.disabled = cart.items.length === 0;
    }
    updateTotals();
}

function renderRawMaterials() {
    const list = document.getElementById('raw-materials-list');
    if(!list) return;
    list.innerHTML = '';
    if (rawMaterials.length === 0) { list.innerHTML = `<p class="text-center text-gray-500 mt-4">Nenhum item de estoque registado.</p>`; return; }
    list.innerHTML = `<div class="grid grid-cols-7 items-center p-2 border-b font-bold text-sm text-[var(--text-secondary)]"><p class="col-span-2">Nome</p><p>Fornecedor</p><p>Data</p><p>Qtd.</p><p>Custo Unit.</p><p class="text-right">Ações</p></div>`;
    rawMaterials.forEach(rm => {
        const unitCost = (rm.totalCost && rm.stock > 0) ? rm.totalCost / rm.stock : 0;
        list.innerHTML += `<div class="grid grid-cols-7 items-center p-2 border-b border-[var(--border-color)] text-sm"><p class="col-span-2 font-medium">${rm.name}</p><p>${rm.supplier || 'N/A'}</p><p>${rm.receiptDate ? new Date(rm.receiptDate + 'T00:00:00').toLocaleDateString('pt-BR') : 'N/A'}</p><p>${rm.stock} ${rm.unit}</p><p class="font-semibold">${formatCurrency(unitCost)}</p><div class="justify-self-end"><button data-id="${rm.id}" class="edit-stock-item-btn text-blue-500 hover:text-blue-700 p-1"><i class="fas fa-edit"></i></button><button data-id="${rm.id}" class="delete-stock-item-btn text-red-500 hover:text-red-700 p-1"><i class="fas fa-trash"></i></button></div></div>`;
    });
}

function renderCustomers(filter = '') {
    const customersList = document.getElementById('customers-list');
    const customerSelect = document.getElementById('customer-select');
    if(!customersList || !customerSelect) return;
    customersList.innerHTML = '';
    customerSelect.innerHTML = '<option value="">Nenhum cliente selecionado</option>';
    const orderCustomerSelect = document.getElementById('order-customer-select');
    const orderCustomerPrev = orderCustomerSelect ? orderCustomerSelect.value : '';
    if (orderCustomerSelect) orderCustomerSelect.innerHTML = '<option value="">Selecione...</option>';
    const sorted = [...customers].sort((a, b) => a.name.localeCompare(b.name));
    const filtered = filter ? sorted.filter(c => c.name.toLowerCase().includes(filter.toLowerCase())) : sorted;
    filtered.forEach(customer => {
        customersList.innerHTML += `<div class="flex justify-between items-center p-2 border-b border-[var(--border-color)]"><p>${customer.name} <span class="text-sm text-[var(--text-secondary)]">${customer.contact || ''}</span></p><div><button data-id="${customer.id}" class="edit-customer-btn text-blue-500 hover:text-blue-700 p-1"><i class="fas fa-edit"></i></button><button data-id="${customer.id}" class="delete-customer-btn text-red-500 hover:text-red-700 p-1"><i class="fas fa-trash"></i></button></div></div>`;
        customerSelect.innerHTML += `<option value="${customer.id}">${customer.name}</option>`;
        if (orderCustomerSelect) orderCustomerSelect.innerHTML += `<option value="${customer.id}">${customer.name}</option>`;
    });
    if (orderCustomerSelect && orderCustomerPrev) orderCustomerSelect.value = orderCustomerPrev;
    renderOrders();
}

function getReportDateRange(period, month, year) {
    const now = new Date();
    let startDate;
    let endDate = new Date();

    if (reportFilters.dateFrom && reportFilters.dateTo) {
        startDate = new Date(reportFilters.dateFrom);
        startDate.setHours(0, 0, 0, 0);
        endDate = new Date(reportFilters.dateTo);
        endDate.setHours(23, 59, 59, 999);
    } else if (period === 'annual') {
        const selectedYear = parseInt(year) || now.getFullYear();
        startDate = new Date(selectedYear, 0, 1);
        endDate = new Date(selectedYear, 11, 31, 23, 59, 59, 999);
    } else if (period === 'monthly') {
        const selectedYear = parseInt(year) || now.getFullYear();
        const selectedMonth = parseInt(month) ?? now.getMonth();
        startDate = new Date(selectedYear, selectedMonth, 1);
        endDate = new Date(selectedYear, selectedMonth + 1, 0);
        endDate.setHours(23, 59, 59, 999);
    } else {
        switch(period) {
            case 'daily':
                startDate = new Date(now.getFullYear(), now.getMonth(), now.getDate());
                break;
            case 'weekly':
                startDate = new Date(now.getFullYear(), now.getMonth(), now.getDate());
                const dayOfWeek = startDate.getDay();
                const daysToMonday = dayOfWeek === 0 ? 6 : dayOfWeek - 1;
                startDate.setDate(startDate.getDate() - daysToMonday);
                startDate.setHours(0, 0, 0, 0);

                endDate = new Date(startDate);
                endDate.setDate(endDate.getDate() + 6);
                endDate.setHours(23, 59, 59, 999);
                break;
            default:
                startDate = new Date();
                startDate.setDate(startDate.getDate() - 7);
                startDate.setHours(0, 0, 0, 0);
                break;
        }
    }

    return { startDate, endDate };
}

function applyReportTransactionFilters(t) {
    if (reportFilters.customerId) {
        const cid = parseInt(reportFilters.customerId);
        if (t.type === 'venda') {
            if ((t.customerId || null) !== cid) return false;
        } else if (t.type === 'recebimento') {
            const match = t.description && t.description.match(/#(\d+)/);
            const saleId = match ? parseInt(match[1]) : null;
            const sale = saleId != null ? transactions.find(x => x.id === saleId) : null;
            if (!sale || (sale.customerId || null) !== cid) return false;
        } else {
            return false;
        }
    }

    if (reportFilters.paymentMethod) {
        if (reportFilters.paymentMethod === 'NaoPago') {
            if (t.status !== 'Não Pago') return false;
        } else {
            const methods = parsePaymentMethods(t.method);
            if (!methods.some(m => m.method === reportFilters.paymentMethod)) return false;
        }
    }

    if (reportFilters.categoryId) {
        if (t.type !== 'venda' || !t.items) return false;
        const catId = reportFilters.categoryId;
        const matches = t.items.some(item => {
            const product = products.find(p => String(p.id) === String(item.id));
            const pCat = product && product.categoryId != null ? String(product.categoryId) : 'unknown';
            return pCat === catId;
        });
        if (!matches) return false;
    }

    return true;
}

function getFilteredTransactions(period, month, year, source) {
    const data = source || transactions;
    const { startDate, endDate } = getReportDateRange(period, month, year);

    const filtered = data.filter(t => {
        const transactionDate = new Date(t.date);
        return transactionDate >= startDate && transactionDate <= endDate;
    });

    if (!source) {
        return filtered.filter(t => applyReportTransactionFilters(t));
    }
    return filtered;
}

function populateReportFilters() {
    const customerSelect = document.getElementById('report-filter-customer');
    if (customerSelect) {
        const current = customerSelect.value;
        customerSelect.innerHTML = '<option value="">Todos</option>';
        const sorted = [...customers].sort((a, b) => a.name.localeCompare(b.name));
        sorted.forEach(c => {
            customerSelect.innerHTML += `<option value="${c.id}">${c.name}</option>`;
        });
        customerSelect.value = current;
    }

    const categorySelect = document.getElementById('report-filter-category');
    if (categorySelect) {
        const current = categorySelect.value;
        categorySelect.innerHTML = '<option value="">Todas</option>';
        categories.forEach(cat => {
            categorySelect.innerHTML += `<option value="${cat.id}">${cat.name}</option>`;
        });
        categorySelect.innerHTML += '<option value="unknown">Sem Categoria</option>';
        categorySelect.value = current;
    }
}

function rerenderActiveReportTab() {
    const activeTabButton = document.querySelector('.tab-button.active');
    const activeTab = activeTabButton ? activeTabButton.dataset.tab : 'vendas';
    if (activeTab === 'vendas' || activeTab === 'recebimentos' || activeTab === 'vendas-cliente') {
        setReportPeriod(currentReportPeriod);
    } else if (activeTab === 'desempenho-produtos') {
        renderProductPerformanceReport();
    } else if (activeTab === 'vendas-produto') {
        displayProductSalesReport(
            document.getElementById('sales-report-product-select')?.value,
            document.getElementById('sales-report-customer-search')?.value
        );
    }
}

function applyReportFilters() {
    const dateFrom = document.getElementById('report-date-from');
    const dateTo = document.getElementById('report-date-to');
    reportFilters.dateFrom = dateFrom && dateFrom.value ? new Date(dateFrom.value + 'T00:00:00') : null;
    reportFilters.dateTo = dateTo && dateTo.value ? new Date(dateTo.value + 'T00:00:00') : null;
    reportFilters.customerId = document.getElementById('report-filter-customer')?.value || '';
    reportFilters.paymentMethod = document.getElementById('report-filter-payment')?.value || '';
    reportFilters.categoryId = document.getElementById('report-filter-category')?.value || '';
    reportFilters.includeServices = document.getElementById('report-include-services')?.checked ?? true;
    reportFilters.includeResale = document.getElementById('report-include-resale')?.checked ?? true;

    rerenderActiveReportTab();
}

function clearReportFilters() {
    const from = document.getElementById('report-date-from');
    const to = document.getElementById('report-date-to');
    const customer = document.getElementById('report-filter-customer');
    const payment = document.getElementById('report-filter-payment');
    const category = document.getElementById('report-filter-category');
    const services = document.getElementById('report-include-services');
    const resale = document.getElementById('report-include-resale');
    if (from) from.value = '';
    if (to) to.value = '';
    if (customer) customer.value = '';
    if (payment) payment.value = '';
    if (category) category.value = '';
    if (services) services.checked = true;
    if (resale) resale.checked = true;
    reportFilters.dateFrom = null;
    reportFilters.dateTo = null;
    reportFilters.customerId = '';
    reportFilters.paymentMethod = '';
    reportFilters.categoryId = '';
    reportFilters.includeServices = true;
    reportFilters.includeResale = true;
    rerenderActiveReportTab();
}

function switchTab(tabName) {
    document.querySelectorAll('.tab-content').forEach(tab => tab.classList.add('hidden'));
    document.querySelectorAll('.tab-button').forEach(btn => btn.classList.remove('active'));
    document.getElementById(`tab-${tabName}`).classList.remove('hidden');
    document.querySelector(`.tab-button[data-tab="${tabName}"]`).classList.add('active');
    
    if (tabName === 'vendas' || tabName === 'recebimentos' || tabName === 'vendas-cliente') {
        setReportPeriod(currentReportPeriod);
    } else if (tabName === 'desempenho-produtos') {
        renderProductPerformanceReport();
    } else if (tabName === 'vendas-produto') {
        initializeProductSalesReport();
    }
}

function renderReports(period = currentReportPeriod, month, year) {
    try {
        const filteredTransactions = getFilteredTransactions(period, month, year);
        const annualSummaryTable = document.getElementById('annual-summary-table');
        const transactionsList = document.getElementById('transactions-list');
        const useCustomRange = reportFilters.dateFrom && reportFilters.dateTo;

        if(transactionsList) transactionsList.classList.toggle('hidden', period === 'annual' && !useCustomRange);
        if(annualSummaryTable) annualSummaryTable.classList.toggle('hidden', period !== 'annual' || useCustomRange);

        const salesSummary = document.getElementById('sales-summary');
        const salesTransactions = filteredTransactions.filter(t => t.type === 'venda' && !t.reversed);

        const saleEffectiveAmount = (sale) => {
            const recebimentos = transactions.filter(t =>
                t.type === 'recebimento' && t.description && t.description.includes(`#${sale.id}`)
            );
            const totalRecebido = recebimentos.reduce((s, r) => s + r.amount, 0);
            return sale.amount + totalRecebido;
        };

        const filteredServices = reportFilters.includeServices ? getFilteredTransactions(period, month, year, serviceTransactions) : [];
        const serviceRevenue = filteredServices.reduce((s, st) => s + (parseFloat(st.received) || 0), 0);
        const serviceCost = filteredServices.reduce((s, st) => s + getServiceCostTotal(st), 0);

        const { startDate: rangeStart, endDate: rangeEnd } = getReportDateRange(period, month, year);
        const filteredProductSales = reportFilters.includeResale ? productTransactions.filter(pt =>
            pt.tipo === 'venda' && pt.date >= rangeStart.getTime() && pt.date <= rangeEnd.getTime()
        ) : [];
        const resaleRevenue = filteredProductSales.reduce((s, pt) => s + (parseFloat(pt.valor) || 0), 0);
        const resaleCost = filteredProductSales.reduce((s, pt) => s + ((parseFloat(pt.valor) || 0) - (parseFloat(pt.lucro) || 0)), 0);

        const productRevenue = salesTransactions.reduce((s, t) => s + saleEffectiveAmount(t), 0);
        const totalDiscounts = salesTransactions.reduce((s, t) => s + (t.discount || 0), 0);
        const grossRevenue = productRevenue + serviceRevenue + resaleRevenue; 
        const totalCost = salesTransactions.reduce((s, t) => s + (t.cost || 0), 0) + serviceCost + resaleCost;
        const profit = grossRevenue - totalCost;

        if(salesSummary) {
            salesSummary.className = "grid grid-cols-2 md:grid-cols-3 xl:grid-cols-7 gap-4 text-center mb-4";
            salesSummary.innerHTML = `
                <div class="p-2 bg-[var(--bg-tertiary)] rounded-lg">
                    <p class="text-sm text-[var(--text-secondary)]">Faturamento Total (Produtos + Serviços + Revenda)</p>
                    <p class="text-lg font-bold">${formatCurrency(grossRevenue)}</p>
                </div>
                <div class="p-2 bg-[var(--bg-tertiary)] rounded-lg">
                    <p class="text-sm text-[var(--text-secondary)]">Receita Serviços</p>
                    <p class="text-lg font-bold text-teal-600">${formatCurrency(serviceRevenue)}</p>
                </div>
                <div class="p-2 bg-[var(--bg-tertiary)] rounded-lg">
                    <p class="text-sm text-[var(--text-secondary)]">Receita Revenda</p>
                    <p class="text-lg font-bold text-blue-600">${formatCurrency(resaleRevenue)}</p>
                </div>
                <div class="p-2 bg-[var(--bg-tertiary)] rounded-lg">
                    <p class="text-sm text-[var(--text-secondary)]">Total Descontos</p>
                    <p class="text-lg font-bold text-red-500">${formatCurrency(totalDiscounts)}</p>
                </div>
                <div class="p-2 bg-[var(--bg-tertiary)] rounded-lg">
                    <p class="text-sm text-[var(--text-secondary)]">Custo Total</p>
                    <p class="text-lg font-bold text-[var(--danger-600)]">${formatCurrency(totalCost)}</p>
                </div>
                <div class="p-2 bg-[var(--bg-tertiary)] rounded-lg">
                    <p class="text-sm text-[var(--text-secondary)]">Lucro Líquido</p>
                    <p class="text-lg font-bold text-[var(--secondary-600)]">${formatCurrency(profit)}</p>
                </div>
                <div class="p-2 bg-[var(--bg-tertiary)] rounded-lg">
                    <p class="text-sm text-[var(--text-secondary)]">Margem de Lucro</p>
                    <p class="text-lg font-bold text-[var(--secondary-600)]">${(grossRevenue > 0 ? (profit / grossRevenue) * 100 : 0).toFixed(2)}%</p>
                </div>
            `;
        }

        const paymentMethodSummary = document.getElementById('payment-method-summary');
        if (paymentMethodSummary) {
            const totals = { 'Dinheiro': 0, 'Pix': 0, 'Cartão de Crédito': 0, 'Cartão de Débito': 0 };
            salesTransactions.forEach(t => {
                const effectiveAmount = saleEffectiveAmount(t);
                const methods = parsePaymentMethods(t.method);
                if (methods.length > 1) {
                    methods.forEach(m => {
                        if (totals.hasOwnProperty(m.method)) totals[m.method] += m.amount;
                    });
                } else if (methods.length === 1 && totals.hasOwnProperty(methods[0].method)) {
                    totals[methods[0].method] += effectiveAmount;
                }
            });
            const totalGeral = Object.values(totals).reduce((a, b) => a + b, 0);
            paymentMethodSummary.innerHTML = `
                <div class="p-2 bg-green-50 dark:bg-green-900/20 rounded-lg border border-green-200 dark:border-green-800">
                    <p class="text-sm text-green-700 dark:text-green-300 font-medium">Dinheiro</p>
                    <p class="text-lg font-bold text-green-600">${formatCurrency(totals['Dinheiro'])}</p>
                </div>
                <div class="p-2 bg-cyan-50 dark:bg-cyan-900/20 rounded-lg border border-cyan-200 dark:border-cyan-800">
                    <p class="text-sm text-cyan-700 dark:text-cyan-300 font-medium">Pix</p>
                    <p class="text-lg font-bold text-cyan-600">${formatCurrency(totals['Pix'])}</p>
                </div>
                <div class="p-2 bg-blue-50 dark:bg-blue-900/20 rounded-lg border border-blue-200 dark:border-blue-800">
                    <p class="text-sm text-blue-700 dark:text-blue-300 font-medium">Cartão de Crédito</p>
                    <p class="text-lg font-bold text-blue-600">${formatCurrency(totals['Cartão de Crédito'])}</p>
                </div>
                <div class="p-2 bg-violet-50 dark:bg-violet-900/20 rounded-lg border border-violet-200 dark:border-violet-800">
                    <p class="text-sm text-violet-700 dark:text-violet-300 font-medium">Cartão de Débito</p>
                    <p class="text-lg font-bold text-violet-600">${formatCurrency(totals['Cartão de Débito'])}</p>
                </div>
            `;
        }

        if (period !== 'annual' || useCustomRange) {
            renderTransactionList(transactionsList, filteredTransactions, reportFilters.includeServices ? filteredServices : [], reportFilters.includeResale ? filteredProductSales : []);
        }

        const salesData = { labels: [], datasets: [ { label: 'Vendas Pagas', data: [], backgroundColor: 'rgba(5, 150, 105, 0.6)' }, { label: 'Vendas Não Pagas', data: [], backgroundColor: 'rgba(220, 38, 38, 0.6)' } ] };
        
        if (period === 'annual' && !useCustomRange) {
            const monthNames = ["Jan", "Fev", "Mar", "Abr", "Mai", "Jun", "Jul", "Ago", "Set", "Out", "Nov", "Dez"];
            const monthlyData = Array(12).fill(0).map(() => ({ paid: 0, unpaid: 0, cost: 0, discount: 0 }));

            salesTransactions.forEach(t => {
                const month = new Date(t.date).getMonth();
                const effectiveAmount = saleEffectiveAmount(t);
                if (t.status === 'Não Pago') monthlyData[month].unpaid += effectiveAmount;
                else monthlyData[month].paid += effectiveAmount;
                monthlyData[month].cost += (t.cost || 0);
                monthlyData[month].discount += (t.discount || 0);
            });
            filteredServices.forEach(st => {
                const month = new Date(st.date).getMonth();
                monthlyData[month].paid += (parseFloat(st.received) || 0);
                monthlyData[month].cost += getServiceCostTotal(st);
            });
            filteredProductSales.forEach(pt => {
                const month = new Date(pt.date).getMonth();
                monthlyData[month].paid += (parseFloat(pt.valor) || 0);
                monthlyData[month].cost += (parseFloat(pt.valor) || 0) - (parseFloat(pt.lucro) || 0);
            });

            salesData.labels = monthNames;
            salesData.datasets[0].data = monthlyData.map(m => m.paid);
            salesData.datasets[1].data = monthlyData.map(m => m.unpaid);

            if(annualSummaryTable) {
                annualSummaryTable.innerHTML = `<table class="w-full text-left text-sm"><thead><tr class="border-b border-[var(--border-color)]"><th class="p-2">Mês</th><th class="text-right">Faturamento</th><th class="text-right">Descontos</th><th class="text-right">Custo</th><th class="text-right">Lucro Líquido</th><th class="text-right">Margem %</th></tr></thead><tbody></tbody></table>`;
                const annualTbody = annualSummaryTable.querySelector('tbody');
                monthlyData.forEach((monthData, index) => {
                    const totalPaidAndUnpaid = monthData.paid + monthData.unpaid;
                    const grossMonthRevenue = totalPaidAndUnpaid; 
                    const profit = totalPaidAndUnpaid - monthData.cost;
                    const profitPercentage = grossMonthRevenue > 0 ? (profit / grossMonthRevenue) * 100 : 0;
                    
                    annualTbody.innerHTML += `<tr><td class="p-2 font-semibold">${monthNames[index]}</td><td class="text-right">${formatCurrency(grossMonthRevenue)}</td><td class="text-right text-red-600">${formatCurrency(monthData.discount)}</td><td class="text-right">${formatCurrency(monthData.cost)}</td><td class="text-right ${profit >= 0 ? 'text-green-600' : 'text-red-600'}">${formatCurrency(profit)}</td><td class="text-right ${profit >= 0 ? 'text-green-600' : 'text-red-600'}">${profitPercentage.toFixed(2)}%</td></tr>`;
                });
            }
        } else {
            const salesByDate = {};
            let startDateForLoop = new Date();
            let endDateForLoop = new Date();
            
            if (period === 'weekly') {
                startDateForLoop = new Date();
                const dayOfWeek = startDateForLoop.getDay();
                const daysToMonday = dayOfWeek === 0 ? 6 : dayOfWeek - 1;
                startDateForLoop.setDate(startDateForLoop.getDate() - daysToMonday);
                startDateForLoop.setHours(0,0,0,0);
                
                endDateForLoop = new Date(startDateForLoop);
                endDateForLoop.setDate(endDateForLoop.getDate() + 6);
                endDateForLoop.setHours(23,59,59,999);
            } else if (period === 'daily') {
                startDateForLoop.setHours(0,0,0,0);
                endDateForLoop.setHours(23,59,59,999);
            } else if (period === 'monthly') {
                const selectedYear = parseInt(year) || new Date().getFullYear();
                const selectedMonth = parseInt(month) ?? new Date().getMonth();
                startDateForLoop = new Date(selectedYear, selectedMonth, 1);
                endDateForLoop = new Date(selectedYear, selectedMonth + 1, 0);
                endDateForLoop.setHours(23,59,59,999);
            } else if (useCustomRange) {
                const range = getReportDateRange(period, month, year);
                startDateForLoop = new Date(range.startDate);
                endDateForLoop = new Date(range.endDate);
            }

            let loopDate = new Date(startDateForLoop);
            loopDate.setHours(0,0,0,0);

            while(loopDate <= endDateForLoop) {
                   salesByDate[loopDate.toLocaleDateString('en-CA')] = { paid: 0, unpaid: 0 };
                   loopDate.setDate(loopDate.getDate() + 1);
            }

            salesTransactions.forEach(t => {
                const key = new Date(t.date).toLocaleDateString('en-CA');
                const effectiveAmount = saleEffectiveAmount(t);
                if(salesByDate[key]) {
                    if (t.status === 'Não Pago') salesByDate[key].unpaid += effectiveAmount;
                    else salesByDate[key].paid += effectiveAmount;
                }
            });

            filteredServices.forEach(st => {
                const key = new Date(st.date).toLocaleDateString('en-CA');
                if (salesByDate[key]) salesByDate[key].paid += (parseFloat(st.received) || 0);
            });

            filteredProductSales.forEach(pt => {
                const key = new Date(pt.date).toLocaleDateString('en-CA');
                if (salesByDate[key]) salesByDate[key].paid += (parseFloat(pt.valor) || 0);
            });

            if (period === 'daily') {
                salesData.labels.push('Hoje');
                const dailyTotals = Object.values(salesByDate).reduce((acc, curr) => ({ paid: acc.paid + curr.paid, unpaid: acc.unpaid + curr.unpaid }), { paid: 0, unpaid: 0 });
                salesData.datasets[0].data.push(dailyTotals.paid);
                salesData.datasets[1].data.push(dailyTotals.unpaid);
            } else {
                for(const [day, totals] of Object.entries(salesByDate)) {
                    let dateLabel = new Date(day + 'T00:00:00').toLocaleDateString('pt-BR', {day: '2-digit', month: '2-digit'});
                    if (period === 'weekly') {
                        const dayName = new Date(day + 'T00:00:00').toLocaleDateString('pt-BR', {weekday: 'short'});
                        dateLabel = dayName + ' (' + dateLabel + ')';
                    }
                    salesData.labels.push(dateLabel);
                    salesData.datasets[0].data.push(totals.paid);
                    salesData.datasets[1].data.push(totals.unpaid);
                }
            }
        }

        const canvas = document.getElementById('salesChart');
        if (canvas) {
            const ctx = canvas.getContext('2d');
            if (salesChart) salesChart.destroy();
            salesChart = new Chart(ctx, { type: 'bar', data: salesData, options: { scales: { x: { stacked: true }, y: { stacked: true, beginAtZero: true } } } });
        }

    } catch (error) {
        console.error("Erro ao renderizar relatórios:", error);
        showToast("Ocorreu un erro ao Gerar o informe.", "error");
    }
}

function renderRecebimentosReport(period = currentReportPeriod, month, year) {
    const container = document.getElementById('tab-recebimentos');
    if (!container) return;

    const filteredTransactions = getFilteredTransactions(period, month, year);

    const paidLaterSaleIds = new Set();
    transactions.forEach(t => {
        if (t.type === 'recebimento' && t.description.includes('Recebimento da venda #')) {
            const saleId = parseInt(t.description.split('#')[1]);
            if (!isNaN(saleId)) {
                paidLaterSaleIds.add(saleId);
            }
        }
    });

    const recebimentos = filteredTransactions.filter(t => {
        if (t.type === 'recebimento') {
            return true;
        }
        if (t.type === 'venda' && t.status === 'Pago' && !t.reversed) {
            return !paidLaterSaleIds.has(t.id);
        }
        return false;
    });

    const filteredServices = reportFilters.includeServices !== false ? getFilteredTransactions(period, month, year, serviceTransactions) : [];
    const { startDate: rStart, endDate: rEnd } = getReportDateRange(period, month, year);
    const filteredProductSales = reportFilters.includeResale !== false ? productTransactions.filter(pt =>
        pt.tipo === 'venda' && pt.date >= rStart.getTime() && pt.date <= rEnd.getTime()
    ) : [];
    const servicesTotal = filteredServices.reduce((s, st) => s + (parseFloat(st.received) || 0), 0);
    const resaleTotal = filteredProductSales.reduce((s, pt) => s + (parseFloat(pt.valor) || 0), 0);

    const totalsByMethod = { 'Dinheiro': 0, 'Pix': 0, 'Cartão de Crédito': 0, 'Cartão de Débito': 0, 'total': 0 };
    
    recebimentos.forEach(t => {
        const methods = parsePaymentMethods(t.method);
        if (methods.length > 1) {
            methods.forEach(m => {
                if (totalsByMethod.hasOwnProperty(m.method)) {
                    totalsByMethod[m.method] += m.amount;
                }
            });
        } else if (methods.length === 1) {
            const m = methods[0];
            if (totalsByMethod.hasOwnProperty(m.method)) {
                totalsByMethod[m.method] += m.amount;
            }
        }
        totalsByMethod.total += t.amount;
    });
    totalsByMethod.total += servicesTotal + resaleTotal;
    
    let summaryHtml = `
        <div class="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-6 gap-4 mb-6">
            <div class="p-4 bg-green-100 rounded-lg text-center shadow">
                <p class="text-sm font-medium text-green-800">Total Dinheiro</p>
                <p class="text-2xl font-bold text-green-900">${formatCurrency(totalsByMethod['Dinheiro'])}</p>
            </div>
            <div class="p-4 bg-cyan-100 rounded-lg text-center shadow">
                <p class="text-sm font-medium text-cyan-800">Total Pix</p>
                <p class="text-2xl font-bold text-cyan-900">${formatCurrency(totalsByMethod['Pix'])}</p>
            </div>
            <div class="p-4 bg-blue-100 rounded-lg text-center shadow">
                <p class="text-sm font-medium text-blue-800">Total Crédito</p>
                <p class="text-2xl font-bold text-blue-900">${formatCurrency(totalsByMethod['Cartão de Crédito'])}</p>
            </div>
            <div class="p-4 bg-violet-100 rounded-lg text-center shadow">
                <p class="text-sm font-medium text-violet-800">Total Débito</p>
                <p class="text-2xl font-bold text-violet-900">${formatCurrency(totalsByMethod['Cartão de Débito'])}</p>
            </div>
            <div class="p-4 bg-teal-100 rounded-lg text-center shadow">
                <p class="text-sm font-medium text-teal-800">Serviços + Revenda</p>
                <p class="text-2xl font-bold text-teal-900">${formatCurrency(servicesTotal + resaleTotal)}</p>
            </div>
            <div class="p-4 bg-gray-200 rounded-lg text-center shadow">
                <p class="text-sm font-medium text-gray-800">Total Geral Recebido</p>
                <p class="text-2xl font-bold text-gray-900">${formatCurrency(totalsByMethod.total)}</p>
            </div>
        </div>
    `;
    
    let tableHtml = `<div class="overflow-x-auto"><table class="w-full text-left text-sm">
        <thead>
            <tr class="border-b">
                <th class="p-2">Data</th>
                <th class="p-2">Descrição</th>
                <th class="p-2">Método</th>
                <th class="p-2 text-right">Valor</th>
            </tr>
        </thead>
        <tbody>`;
        
    if (recebimentos.length === 0 && filteredServices.length === 0 && filteredProductSales.length === 0) {
        tableHtml += '<tr><td colspan="4" class="text-center p-4 text-gray-500">Nenhum recebimento no período.</td></tr>';
    } else {
        recebimentos.sort((a, b) => b.date - a.date).forEach(t => {
            const methodDisplay = formatPaymentMethods(t.method, t.installments);
            let badgeClass = '';
            let methodText = methodDisplay;
            const methods = parsePaymentMethods(t.method);
            const firstMethod = methods.length > 0 ? methods[0].method : (t.method || '');
            switch (firstMethod) {
                case 'Dinheiro': badgeClass = 'badge-dinheiro'; break;
                case 'Pix': badgeClass = 'badge-pix'; break;
                case 'Cartão de Crédito': badgeClass = 'badge-credito'; break;
                case 'Cartão de Débito': badgeClass = 'badge-debito'; break;
                default: badgeClass = ''; break;
            }

            tableHtml += `
                <tr class="border-b hover:bg-[var(--bg-tertiary)]">
                    <td class="p-2">${new Date(t.date).toLocaleString('pt-BR')}</td>
                    <td class="p-2">${t.description}</td>
                    <td class="p-2"><span class="payment-badge ${badgeClass}">${methodText}</span></td>
                    <td class="p-2 text-right font-semibold text-green-600">${formatCurrency(t.amount)}</td>
                </tr>
            `;
        });

        filteredServices.sort((a, b) => b.date - a.date).forEach(st => {
            const svc = services.find(s => s.id === st.serviceId);
            const serviceName = svc ? svc.name : (st.description || 'Serviço');
            tableHtml += `
                <tr class="border-b hover:bg-[var(--bg-tertiary)]">
                    <td class="p-2">${new Date(st.date).toLocaleString('pt-BR')}</td>
                    <td class="p-2">${serviceName} <span class="text-xs font-semibold text-teal-600 ml-1">SERVIÇO</span></td>
                    <td class="p-2">—</td>
                    <td class="p-2 text-right font-semibold text-teal-600">${formatCurrency(parseFloat(st.received) || 0)}</td>
                </tr>
            `;
        });

        filteredProductSales.sort((a, b) => b.date - a.date).forEach(pt => {
            const prod = resaleProducts.find(p => p.id === pt.productId);
            const prodName = prod ? prod.name : 'Produto Excluído';
            const purchaseDateStr = prod && prod.purchaseDate ? new Date(prod.purchaseDate + 'T00:00:00').toLocaleDateString('pt-BR') : '';
            tableHtml += `
                <tr class="border-b hover:bg-[var(--bg-tertiary)]">
                    <td class="p-2">${new Date(pt.date).toLocaleString('pt-BR')}</td>
                    <td class="p-2">${prodName} <span class="text-xs font-semibold text-blue-600 ml-1">REVENDA</span>${purchaseDateStr ? ' <span class="text-xs text-gray-500 ml-1">(Compra: ' + purchaseDateStr + ')</span>' : ''}</td>
                    <td class="p-2">—</td>
                    <td class="p-2 text-right font-semibold text-blue-600">${formatCurrency(parseFloat(pt.valor) || 0)}</td>
                </tr>
            `;
        });
    }

    tableHtml += `</tbody></table></div>`;
    container.innerHTML = summaryHtml + tableHtml;
}


function renderSalesByCustomerReport(period = currentReportPeriod, month, year) {
    const container = document.getElementById('sales-by-customer-container');
    if(!container) return;

    const filteredTransactions = getFilteredTransactions(period, month, year);

    const salesByCustomer = filteredTransactions.filter(t => t.type === 'venda' && !t.reversed).reduce((acc, sale) => {
        const customerId = sale.customerId || 'unknown';
        if (!acc[customerId]) {
            acc[customerId] = {
                paid: 0,
                unpaid: 0,
                total: 0,
                count: 0,
                customerName: customers.find(c => c.id == customerId)?.name || 'Cliente Não Identificado'
            };
        }
        acc[customerId].total += sale.amount;
        acc[customerId].count++;
        if (sale.status === 'Não Pago') {
            acc[customerId].unpaid += sale.amount;
        } else {
            acc[customerId].paid += sale.amount;
        }
        return acc;
    }, {});

    const { startDate: custStart, endDate: custEnd } = getReportDateRange(period, month, year);
    const resaleSalesForCustomer = productTransactions.filter(pt =>
        pt.tipo === 'venda' && pt.date >= custStart.getTime() && pt.date <= custEnd.getTime()
    );
    if (resaleSalesForCustomer.length > 0) {
        const resaleTotal = resaleSalesForCustomer.reduce((s, pt) => s + (parseFloat(pt.valor) || 0), 0);
        salesByCustomer['revenda'] = {
            paid: resaleTotal,
            unpaid: 0,
            total: resaleTotal,
            count: resaleSalesForCustomer.length,
            customerName: 'Revenda (Produtos)'
        };
    }

    let tableHtml = `<table class="w-full text-left mt-4"><thead><tr class="border-b"><th class="p-2">Cliente</th><th class="text-right">Total Comprado</th><th class="text-right">Total Pago</th><th class="text-right">Total Devido</th><th class="text-center">Nº de Vendas</th></tr></thead><tbody>`;
    
    if (Object.keys(salesByCustomer).length === 0) {
        tableHtml += '<tr><td colspan="5" class="text-center p-4 text-gray-500">Nenhuma venda para clientes neste período.</td></tr>';
    } else {
        Object.entries(salesByCustomer).sort(([,a],[,b]) => b.total - a.total).forEach(([customerId, data]) => {
            const rowClass = customerId === 'revenda' ? 'hover:bg-[var(--bg-secondary)]' : 'hover:bg-[var(--bg-secondary)] cursor-pointer customer-details-row';
            tableHtml += `<tr class="${rowClass}" data-customer-id="${customerId}"><td class="p-2 font-semibold">${data.customerName}</td><td class="text-right">${formatCurrency(data.total)}</td><td class="text-right text-green-600">${formatCurrency(data.paid)}</td><td class="text-right text-red-600">${formatCurrency(data.unpaid)}</td><td class="text-center">${data.count}</td></tr>`;
        });
    }
    
    container.innerHTML = tableHtml + '</tbody></table>';
}

function renderCashClosingReport() {
    const cashClosingSummary = document.getElementById('cash-closing-summary');
    if(!cashClosingSummary) return;
    const today = new Date(); today.setHours(0,0,0,0);
    const todaysTransactions = transactions.filter(t => new Date(t.date) >= today);
    const summary = { totalSales: 0, totalCost: 0, byMethod: { 'Dinheiro': 0, 'Pix': 0, 'Cartão de Crédito': 0, 'Cartão de Débito': 0 } };
    todaysTransactions.filter(t => t.type === 'venda' && t.status !== 'Não Pago' && !t.reversed).forEach(sale => {
        summary.totalSales += sale.amount;
        summary.totalCost += sale.cost || 0;
        const methods = parsePaymentMethods(sale.method);
        if (methods.length > 1) {
            methods.forEach(m => { if (summary.byMethod.hasOwnProperty(m.method)) summary.byMethod[m.method] += m.amount; });
        } else if (sale.method && summary.byMethod.hasOwnProperty(sale.method)) {
            summary.byMethod[sale.method] += sale.amount;
        }
    });
    todaysTransactions.filter(t => t.type === 'recebimento').forEach(receipt => {
        summary.totalSales += receipt.amount;
        const methods = parsePaymentMethods(receipt.method);
        if (methods.length > 1) {
            methods.forEach(m => { if (summary.byMethod.hasOwnProperty(m.method)) summary.byMethod[m.method] += m.amount; });
        } else if (receipt.method && summary.byMethod.hasOwnProperty(receipt.method)) {
            summary.byMethod[receipt.method] += receipt.amount;
        }
    });
    serviceTransactions.filter(st => new Date(st.date) >= today).forEach(st => {
        summary.totalSales += parseFloat(st.received) || 0;
        summary.totalCost += getServiceCostTotal(st);
    });
    productTransactions.filter(pt => pt.tipo === 'venda' && new Date(pt.date) >= today).forEach(pt => {
        const valor = parseFloat(pt.valor) || 0;
        const lucro = parseFloat(pt.lucro) || 0;
        summary.totalSales += valor;
        summary.totalCost += valor - lucro;
    });
    cashClosingSummary.innerHTML = `<div class="flex justify-between border-b pb-2 border-[var(--border-color)]"><span class="font-semibold">Total de Vendas Pagas do Dia:</span><span class="font-bold text-[var(--primary-600)]">${formatCurrency(summary.totalSales)}</span></div><div class="flex justify-between"><span class="text-sm">Lucro Líquido (de vendas pagas hoje):</span><span class="text-sm font-semibold text-[var(--secondary-600)]">${formatCurrency(summary.totalSales - summary.totalCost)}</span></div><div class="pt-4 mt-4 border-t border-[var(--border-color)]"><h4 class="font-semibold mb-2">Recebimentos por Forma de Pagamento:</h4><div class="flex justify-between text-sm"><span>Dinheiro:</span><span>${formatCurrency(summary.byMethod['Dinheiro'])}</span></div><div class="flex justify-between text-sm"><span>Pix:</span><span>${formatCurrency(summary.byMethod['Pix'])}</span></div><div class="flex justify-between text-sm"><span>Cartão de Crédito:</span><span>${formatCurrency(summary.byMethod['Cartão de Crédito'])}</span></div><div class="flex justify-between text-sm"><span>Cartão de Débito:</span><span>${formatCurrency(summary.byMethod['Cartão de Débito'])}</span></div></div>`;
}

function renderProductPerformanceReport() {
    const container = document.getElementById('tab-desempenho-produtos');
    if(!container) return;
    const productPerformance = {};

    const monthSelect = document.getElementById('report-month-select');
    const yearSelect = document.getElementById('report-year-select');
    const filteredSales = getFilteredTransactions(
        currentReportPeriod,
        monthSelect ? monthSelect.value : undefined,
        yearSelect ? yearSelect.value : undefined
    );

    filteredSales.filter(t => t.type === 'venda' && !t.reversed).forEach(sale => {
        sale.items.forEach(item => {
            if (!productPerformance[item.id]) {
                productPerformance[item.id] = {
                    name: item.name,
                    quantitySold: 0,
                    totalRevenue: 0,
                    totalCost: 0,
                    totalProfit: 0
                };
            }
            const performance = productPerformance[item.id];
            performance.quantitySold += item.quantity;
            const revenue = item.price * item.quantity;
            const cost = item.cost * item.quantity;
            performance.totalRevenue += revenue;
            performance.totalCost += cost;
            performance.totalProfit += revenue - cost;
        });
    });

    const { startDate: perfStart, endDate: perfEnd } = getReportDateRange(
        currentReportPeriod,
        monthSelect ? monthSelect.value : undefined,
        yearSelect ? yearSelect.value : undefined
    );

    productTransactions.forEach(pt => {
        if (pt.tipo !== 'venda') return;
        if (pt.date < perfStart.getTime() || pt.date > perfEnd.getTime()) return;
        const key = 'resale_' + pt.productId;
        if (!productPerformance[key]) {
            const prod = resaleProducts.find(p => p.id === pt.productId);
            productPerformance[key] = {
                name: (prod ? prod.name : 'Produto Excluído') + ' (Revenda)',
                quantitySold: 0,
                totalRevenue: 0,
                totalCost: 0,
                totalProfit: 0
            };
        }
        const performance = productPerformance[key];
        const revenue = parseFloat(pt.valor) || 0;
        const profit = parseFloat(pt.lucro) || 0;
        performance.quantitySold += parseFloat(pt.quantity) || 0;
        performance.totalRevenue += revenue;
        performance.totalCost += revenue - profit;
        performance.totalProfit += profit;
    });

    const performanceArray = Object.values(productPerformance);
    const allProducts = [
        ...products.map(p => ({
            name: p.name,
            quantitySold: productPerformance[p.id]?.quantitySold || 0,
            totalRevenue: productPerformance[p.id]?.totalRevenue || 0,
            totalProfit: productPerformance[p.id]?.totalProfit || 0
        })),
        ...resaleProducts.map(p => {
            const perf = productPerformance['resale_' + p.id];
            return {
                name: p.name + ' (Revenda)',
                quantitySold: perf?.quantitySold || 0,
                totalRevenue: perf?.totalRevenue || 0,
                totalProfit: perf?.totalProfit || 0
            };
        })
    ];

    const mostSold = [...allProducts].sort((a, b) => b.quantitySold - a.quantitySold).slice(0, 5);
    const mostProfitable = [...allProducts].sort((a, b) => b.totalProfit - a.totalProfit).slice(0, 5);
    const unsold = [
        ...products.filter(p => !productPerformance[p.id]).map(p => ({ name: p.name })),
        ...resaleProducts.filter(p => !productPerformance['resale_' + p.id]).map(p => ({ name: p.name + ' (Revenda)' }))
    ];

    container.innerHTML = `
        <div class="grid grid-cols-1 md:grid-cols-2 gap-8 mt-4">
            <div>
                <h3 class="text-xl font-semibold mb-3">Top 5 Produtos Mais Vendidos</h3>
                ${createPerformanceTable(mostSold, ['#', 'Produto', 'Qtd. Vendida', 'Receita Total'], ['quantitySold', 'totalRevenue'])}
            </div>
            <div>
                <h3 class="text-xl font-semibold mb-3">Top 5 Produtos Mais Lucrativos</h3>
                ${createPerformanceTable(mostProfitable, ['#', 'Produto', 'Lucro Total', 'Receita Total'], ['totalProfit', 'totalRevenue'])}
            </div>
        </div>
        <div class="mt-8">
            <h3 class="text-xl font-semibold mb-3">Produtos Sem Vendas</h3>
            ${createPerformanceTable(unsold, ['Produto'], [], false)}
        </div>
    `;
}

function createPerformanceTable(data, headers, dataKeys, includeRank = true) {
    if (data.length === 0) return '<p class="text-gray-500">Nenhum dado disponível.</p>';
    let table = '<table class="w-full text-left text-sm"><thead><tr class="border-b">';
    headers.forEach(h => table += `<th class="p-2">${h}</th>`);
    table += '</tr></thead><tbody>';
    data.forEach((item, index) => {
        table += '<tr class="border-b">';
        if (includeRank) table += `<td class="p-2">${index + 1}</td>`;
        table += `<td class="p-2 font-medium">${item.name}</td>`;
        dataKeys.forEach(key => {
            table += `<td class="p-2">${typeof item[key] === 'number' ? formatCurrency(item[key]) : item[key]}</td>`;
        });
        table += '</tr>';
    });
    table += '</tbody></table>';
    return table;
}

function initializeProductSalesReport() {
    const select = document.getElementById('sales-report-product-select');
    const container = document.getElementById('sales-report-details-container');
    const searchInput = document.getElementById('sales-report-customer-search');
    if (!select || !container || !searchInput) return;

    container.innerHTML = `<p class="text-center text-gray-500">Selecione um produto para ver os detalhes das vendas.</p>`;
    searchInput.value = '';
    searchInput.disabled = true;

    if (products.length > 0 || resaleProducts.length > 0) {
        select.innerHTML = '<option value="">Selecione um produto</option>';
        products.sort((a, b) => a.name.localeCompare(b.name)).forEach(product => {
            select.innerHTML += `<option value="${product.id}">${product.name}</option>`;
        });
        resaleProducts.sort((a, b) => (a.name || '').localeCompare(b.name || '')).forEach(product => {
            select.innerHTML += `<option value="resale_${product.id}">${product.name} (Revenda)</option>`;
        });
    } else {
        select.innerHTML = '<option value="">Nenhum produto encontrado</option>';
        return;
    }

    productSalesReportData = generateClientSideSalesReport();
}

function generateClientSideSalesReport() {
    const salesReport = {};
    const customerMap = customers.reduce((map, customer) => {
        map[customer.id] = customer.name;
        return map;
    }, {});

    transactions.forEach(transaction => {
        if (transaction.type !== 'venda' || transaction.reversed === true) {
            return;
        }

        const customerName = customerMap[transaction.customerId] || 'Cliente Balcão';
        const items = transaction.items || [];

        items.forEach(item => {
            const productId = item.id;

            if (!salesReport[productId]) {
                salesReport[productId] = {
                    productName: item.name,
                    totalSold: 0,
                    salesDetails: []
                };
            }

            const reportProduct = salesReport[productId];
            const itemTotal = item.price * item.quantity;

            let itemDiscountValue = 0;
            if (item.discount && item.discount.value > 0) {
                   itemDiscountValue = item.discount.type === 'percentage'
                    ? (itemTotal * item.discount.value / 100)
                    : item.discount.value;
            }

            const totalItemDiscountsInTransaction = (transaction.items.reduce((sum, i) => {
                const iTotal = i.price * i.quantity;
                const dVal = (i.discount && i.discount.value > 0) ? (i.discount.type === 'percentage' ? (iTotal * i.discount.value / 100) : i.discount.value) : 0;
                return sum + dVal;
            }, 0));

            const generalDiscountAmount = (transaction.discount || 0) - totalItemDiscountsInTransaction;
            if (generalDiscountAmount > 0) {
                const transactionSubtotal = transaction.items.reduce((sum, i) => sum + (i.price * i.quantity), 0);
                if (transactionSubtotal > 0) {
                    const itemProportion = itemTotal / transactionSubtotal;
                    itemDiscountValue += generalDiscountAmount * itemProportion;
                }
            }

            reportProduct.totalSold += item.quantity;
            reportProduct.salesDetails.push({
                customerName: customerName,
                transactionId: transaction.id,
                quantity: item.quantity,
                date: new Date(transaction.date).toLocaleDateString('pt-BR'),
                totalValue: itemTotal,
                discountValue: itemDiscountValue,
                finalValue: itemTotal - itemDiscountValue
            });
        });
    });

    productTransactions.forEach(pt => {
        if (pt.tipo !== 'venda') return;
        const key = 'resale_' + pt.productId;
        const prod = resaleProducts.find(p => p.id === pt.productId);
        if (!salesReport[key]) {
            salesReport[key] = {
                productName: (prod ? prod.name : 'Produto Excluído') + ' (Revenda)',
                totalSold: 0,
                isResale: true,
                salesDetails: []
            };
        }
        const reportProduct = salesReport[key];
        const valor = parseFloat(pt.valor) || 0;
        reportProduct.totalSold += parseFloat(pt.quantity) || 0;
        reportProduct.salesDetails.push({
            customerName: 'Revenda',
            transactionId: pt.id,
            isResale: true,
            quantity: parseFloat(pt.quantity) || 0,
            date: new Date(pt.date).toLocaleDateString('pt-BR'),
            totalValue: valor,
            discountValue: 0,
            finalValue: valor
        });
    });
    return salesReport;
}

function displayProductSalesReport(productId, customerFilter = '') {
    const container = document.getElementById('sales-report-details-container');
    const searchInput = document.getElementById('sales-report-customer-search');
    if (!container || !searchInput) return;

    searchInput.value = customerFilter;

    if (!productId) {
        container.innerHTML = `<p class="text-center text-gray-500">Selecione um produto para ver os detalhes das vendas.</p>`;
        searchInput.disabled = true;
        searchInput.value = '';
        return;
    }

    searchInput.disabled = false;

    if (productSalesReportData === null) {
        container.innerHTML = `<p class="text-center text-red-500 mt-4">Os dados do relatório não estão disponíveis. Tente reabrir a janela.</p>`;
        return;
    }

    const productData = productSalesReportData[productId];

    if (!productData || productData.salesDetails.length === 0) {
        const isResale = String(productId).startsWith('resale_');
        const resaleId = isResale ? parseInt(String(productId).replace('resale_', '')) : null;
        const selectedProduct = isResale
            ? resaleProducts.find(p => p.id == resaleId)
            : products.find(p => p.id == productId);
        container.innerHTML = `
            <div class="bg-gray-100 p-4 rounded-lg mb-4">
                <h4 class="text-lg font-bold">${selectedProduct ? selectedProduct.name : 'Produto'}${isResale ? ' (Revenda)' : ''}</h4>
                <p><strong>Total de Unidades Vendidas:</strong> 0</p>
            </div>
            <p class="text-center text-gray-500 mt-4">Nenhuma venda encontrada para este produto.</p>
        `;
        return;
    }

    const filteredSales = productData.salesDetails.filter(sale =>
        sale.customerName.toLowerCase().includes(customerFilter.toLowerCase())
    );

    if (filteredSales.length === 0) {
        container.innerHTML = `
             <div class="bg-gray-100 p-4 rounded-lg mb-4">
                <h4 class="text-lg font-bold">${productData.productName}</h4>
                <p><strong>Total de Unidades Vendidas:</strong> ${productData.totalSold}</p>
            </div>
            <p class="text-center text-gray-500 mt-4">Nenhuma venda encontrada para o cliente "${customerFilter}".</p>
        `;
        return;
    }

    let tableHtml = `
        <div class="bg-gray-100 p-4 rounded-lg mb-4">
            <h4 class="text-lg font-bold">${productData.productName}</h4>
            <p><strong>Total de Unidades Vendidas:</strong> ${productData.totalSold}</p>
        </div>
        <div class="overflow-x-auto">
            <table class="w-full text-left text-sm">
                <thead>
                    <tr class="border-b">
                        <th class="p-2">Data</th>
                        <th class="p-2">Cliente</th>
                        <th class="p-2 text-center">Qtd.</th>
                        <th class="p-2 text-right">Valor Bruto</th>
                        <th class="p-2 text-right">Descontos</th>
                        <th class="p-2 text-right">Valor Final</th>
                        <th class="p-2 text-center">Ações</th>
                    </tr>
                </thead>
                <tbody>
    `;

    filteredSales.forEach(sale => {
        tableHtml += `
            <tr class="border-b hover:bg-gray-50">
                <td class="p-2">${sale.date}</td>
                <td class="p-2 font-medium">${sale.customerName}</td>
                <td class="p-2 text-center">${sale.quantity}</td>
                <td class="p-2 text-right">${formatCurrency(sale.totalValue)}</td>
                <td class="p-2 text-right text-red-500">${sale.discountValue > 0 ? `-${formatCurrency(sale.discountValue)}` : formatCurrency(0)}</td>
                <td class="p-2 text-right font-semibold">${formatCurrency(sale.finalValue)}</td>
                <td class="p-2 text-center">
                    ${sale.isResale
                        ? `<button data-id="${sale.transactionId || sale.id}" class="edit-produto-transacao-btn text-xs text-purple-600 hover:underline">Editar</button>`
                        : `<button data-id="${sale.transactionId || sale.id}" class="edit-sale-btn text-xs text-purple-600 hover:underline">Editar</button>`}
                </td>
            </tr>
        `;
    });

    tableHtml += `</tbody></table></div>`;
    container.innerHTML = tableHtml;
}

function setReportPeriod(period) {
    currentReportPeriod = period;
    document.querySelectorAll('#report-period-buttons .period-button').forEach(btn => btn.classList.remove('active'));
    document.querySelector(`#report-period-buttons .period-button[data-period="${period}"]`).classList.add('active');
    
    const activeTabButton = document.querySelector('.tab-button.active');
    if (!activeTabButton) return; 
    const activeTab = activeTabButton.dataset.tab;

    const monthYearSelector = document.getElementById('month-year-selector');
    const monthSelect = document.getElementById('report-month-select');
    const yearSelect = document.getElementById('report-year-select');

    if (monthYearSelector && monthSelect && yearSelect) {
        if (period === 'monthly') {
            monthYearSelector.classList.remove('hidden');
            monthSelect.classList.remove('hidden');
            yearSelect.classList.remove('hidden');
        } else if (period === 'annual') {
            monthYearSelector.classList.remove('hidden');
            monthSelect.classList.add('hidden'); 
            yearSelect.classList.remove('hidden'); 
        } else {
            monthYearSelector.classList.add('hidden');
        }
    }

    let month = monthSelect ? monthSelect.value : new Date().getMonth();
    let year = yearSelect ? yearSelect.value : new Date().getFullYear();
    
    if (activeTab === 'vendas') {
        renderReports(period, month, year);
    } else if (activeTab === 'recebimentos') {
        renderRecebimentosReport(period, month, year);
    } else if (activeTab === 'vendas-cliente') {
        renderSalesByCustomerReport(period, month, year);
    }
}

function getItemSalePrice(item) {
    if (item.customPricing) {
        const v = parseFloat(item.customPrice);
        return isNaN(v) ? 0 : v;
    }
    return parseFloat(item.price) || 0;
}

function getItemCost(item) {
    if (item.customPricing) {
        const v = parseFloat(item.customCost);
        return isNaN(v) ? 0 : v;
    }
    return parseFloat(item.cost) || 0;
}

function updateTotals() {
    const subtotalEl = document.getElementById('subtotal');
    const discountsTotalEl = document.getElementById('discounts-total');
    const totalEl = document.getElementById('total');

    if (!subtotalEl || !discountsTotalEl || !totalEl) return;

    const subtotal = cart.items.reduce((sum, item) => sum + (getItemSalePrice(item) * item.quantity), 0);
    let totalDiscount = cart.items.reduce((sum, item) => {
        const itemTotal = getItemSalePrice(item) * item.quantity;
        if (item.discount.value > 0) {
            return sum + (item.discount.type === 'percentage' ? (itemTotal * item.discount.value / 100) : item.discount.value);
        }
        return sum;
    }, 0);
    if (cart.generalDiscount.value > 0) {
        totalDiscount += cart.generalDiscount.type === 'percentage' ? ((subtotal - totalDiscount) * cart.generalDiscount.value / 100) : cart.generalDiscount.value;
    }
    const total = subtotal - totalDiscount;

    subtotalEl.textContent = formatCurrency(subtotal);
    discountsTotalEl.textContent = formatCurrency(-totalDiscount);
    totalEl.textContent = formatCurrency(total);
}

function updateCashBalance() {
    const cashBalanceElement = document.getElementById('cash-balance');
    if (cashBalanceElement) {
        cashBalanceElement.textContent = formatCurrency(cashBalance);
    }
}

function addToCart(productId) {
    const product = products.find(p => p.id === productId);
    if (product) {
        const cartItem = cart.items.find(item => item.id === productId);
        if (cartItem) {
            cartItem.quantity++;
        } else {
            cart.items.push({ ...product, quantity: 1, discount: { type: 'fixed', value: 0 }, basePrice: product.price, baseCost: product.cost, customPricing: false, customPrice: product.price, customCost: product.cost });
        }
        renderCart();
        showToast(`'${product.name}' adicionado.`);
    }
}

function increaseCartItemQuantity(index) {
    cart.items[index].quantity++;
    renderCart();
}

function decreaseCartItemQuantity(index) {
    cart.items[index].quantity--;
    if (cart.items[index].quantity === 0) cart.items.splice(index, 1);
    renderCart();
}

function removeFromCart(index) {
    cart.items.splice(index, 1);
    renderCart();
}

function clearCart() {
    cart.items = [];
    cart.generalDiscount = { type: 'fixed', value: 0 };
    renderCart();
}

async function processSale(paymentDetails) {
    if (cart.items.length === 0) return;
    
    toggleLoading(true);
    try {
        const subtotal = cart.items.reduce((sum, item) => sum + (getItemSalePrice(item) * item.quantity), 0);
        let totalDiscount = cart.items.reduce((sum, item) => {
            const itemTotal = getItemSalePrice(item) * item.quantity;
            return sum + (item.discount.type === 'percentage' ? (itemTotal * item.discount.value / 100) : item.discount.value);
        }, 0);
        
        let generalDiscountAmount = 0;
        if (cart.generalDiscount.value > 0) {
            generalDiscountAmount = cart.generalDiscount.type === 'percentage' ? ((subtotal - totalDiscount) * cart.generalDiscount.value / 100) : cart.generalDiscount.value;
            totalDiscount += generalDiscountAmount;
        }
        
        const total = subtotal - totalDiscount;
        
        let totalCost = cart.items.reduce((sum, item) => sum + (getItemCost(item) * item.quantity), 0);

        if (paymentDetails.netReceived !== null && paymentDetails.netReceived !== undefined && !isNaN(paymentDetails.netReceived)) {
            if (paymentDetails.netReceived < total && paymentDetails.netReceived >= 0) {
                const taxaEmReais = total - paymentDetails.netReceived;
                totalCost += taxaEmReais;
            }
        }

        const customerId = document.getElementById('customer-select').value || 1;

        const saleDate = paymentDetails.isRetroactive && paymentDetails.date ? localISOStringWithOffset(new Date(`${paymentDetails.date}T00:00:00`)) : localISOStringWithOffset();
        const transacaoId = Date.now(); 

        const itensParaDescricao = cart.items.map(item => ({
            id: item.id, name: item.name, price: getItemSalePrice(item),
            quantity: item.quantity, cost: getItemCost(item), discount: item.discount,
            customPricing: !!item.customPricing
        }));

        const methodsStr = JSON.stringify(paymentDetails.methods || [{ method: 'Dinheiro', amount: total, installments: 1 }]);
        const maxInstallments = (paymentDetails.methods || []).reduce((max, m) => Math.max(max, m.installments || 1), 1);
        const uniqueModes = [...new Set(cart.items.map(item => item.modoCalculo || 'grafica'))];
        const modoCalculo = uniqueModes.length === 1 ? uniqueModes[0] : 'misto';

        const novaTransacao = {
            id: transacaoId, 
            tipo: 'venda',
            cliente_id: parseInt(customerId),
            valor_total: total,
            custo_total: totalCost,
            desconto_geral: generalDiscountAmount,
            descricao: JSON.stringify(itensParaDescricao),
            metodo_pagamento: methodsStr,
            parcelas: maxInstallments,
            status: paymentDetails.status,
            data_venda: saleDate,
            modo_calculo: modoCalculo
        };

        const { error: transacaoError } = await supabaseClient.from('transacoes').insert([novaTransacao]);
        if (transacaoError) throw transacaoError;

        const itensParaInserir = cart.items.map(item => {
            const salePrice = getItemSalePrice(item);
            const itemTotal = salePrice * item.quantity;
            const descontoItem = item.discount.value > 0 ? (item.discount.type === 'percentage' ? (itemTotal * item.discount.value / 100) : item.discount.value) : 0;
            return {
                transacao_id: transacaoId,
                produto_id: item.id,
                quantidade: item.quantity,
                preco_unitario: salePrice,
                desconto_item: descontoItem
            };
        });

        const { error: itensError } = await supabaseClient.from('itens_transacao').insert(itensParaInserir);
        if (itensError) throw itensError;

        if (paymentDetails.status === 'Pago' && !paymentDetails.isRetroactive) {
            cashBalance += total;
            saveData(); 
        }

        showToast('Venda registada com sucesso na nuvem!', 'success');
        
        if (paymentDetails.status === 'Pago') {
            const reciboItems = cart.items.map(item => ({ ...item, price: getItemSalePrice(item), cost: getItemCost(item) }));
            const transacaoRecibo = {
                id: transacaoId, amount: total, discount: totalDiscount, method: methodsStr,
                installments: maxInstallments, date: new Date(saleDate).getTime(), items: reciboItems
            };
            showReceipt(transacaoRecibo);
        }

        document.getElementById('customer-select').value = "";
        displayCustomerSummary(null);
        clearCart();
        
        await loadDataFromSupabase();

    } catch (error) {
        console.error("Erro ao processar venda:", error);
        showToast("Erro ao registar venda no banco.", "error");
    } finally {
        toggleLoading(false);
    }
}

function processPaidSale(e) {
    e.preventDefault();
    const form = document.getElementById('payment-form');
    const methods = collectPaymentMethods();
    const isRetroactive = form.elements.retroactiveSale.checked;
    const retroactiveDate = form.elements.retroactiveDate.value;
    const total = parseFloat(document.getElementById('payment-total').textContent.replace(/[^0-9,]/g, '').replace(',', '.')) || 0;

    if (methods.length === 0) { showToast('Adicione pelo menos uma forma de pagamento.', 'error'); return; }
    const sum = methods.reduce((s, m) => s + m.amount, 0);
    if (Math.abs(sum - total) > 0.01) { showToast('A soma dos valores não confere com o total da venda.', 'error'); return; }

    const totalReceived = methods.reduce((s, m) => s + (m.received || m.amount), 0);
    const netReceived = totalReceived < total ? totalReceived : (methods.some(m => m.method === 'Cartão de Crédito') ? total : null);

    processSale({ 
        methods: methods,
        status: 'Pago', 
        isRetroactive, 
        date: retroactiveDate,
        netReceived: netReceived 
    });
    closeModal('modal-payment');
}

function processSaleAsUnpaid() {
    const form = document.getElementById('payment-form');
    const customerId = document.getElementById('customer-select').value;
    if (!customerId || parseInt(customerId) === 1) { showToast('Selecione um cliente válido (não "Cliente Balcão") para guardar como não pago.', 'error'); return; }
    const isRetroactive = form.elements.retroactiveSale.checked;
    const retroactiveDate = form.elements.retroactiveDate.value;
    processSale({ methods: [{ method: 'A Prazo', amount: 0, installments: 1 }], status: 'Não Pago', isRetroactive, date: retroactiveDate });
    closeModal('modal-payment');
}

function parseBatchNumber(value) {
    return parseFloat(String(value == null ? '' : value).replace(',', '.')) || 0;
}

function formatBatchNumber(value) {
    return (Number(value) || 0).toFixed(2).replace('.', ',');
}

function normalizeBatchSearch(value) {
    return String(value == null ? '' : value).normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().trim();
}

function createBatchSaleItem(productId = null, price = 0) {
    return { productId, quantity: 1, price, discountType: 'fixed', discount: 0, search: '' };
}

function createBatchPayment(method = 'Dinheiro', amount = 0) {
    return { method, amount, installments: 1, received: amount, fee: 0 };
}

function createBatchSale() {
    const firstProduct = [...products].sort((a, b) => (a.name || '').localeCompare(b.name || ''))[0];
    const sale = {
        key: ++batchSaleKey,
        items: [createBatchSaleItem(firstProduct ? firstProduct.id : null, firstProduct ? firstProduct.price : 0)],
        payments: [createBatchPayment('Dinheiro', 0)]
    };
    batchEnsurePaymentAmount(sale, sale.payments[0], null);
    return sale;
}

function batchProductOptions(selectedId, search = '') {
    const term = normalizeBatchSearch(search);
    let html = '<option value="">Selecione o produto</option>';
    [...products].sort((a, b) => (a.name || '').localeCompare(b.name || ''))
        .filter(p => !term || normalizeBatchSearch(p.name).includes(term) || String(p.id) === String(selectedId))
        .forEach(p => {
            html += `<option value="${p.id}" ${String(p.id) === String(selectedId) ? 'selected' : ''}>${escapeImportHtml(p.name)}</option>`;
        });
    return html;
}

function batchProductSuggestions(item) {
    const term = normalizeBatchSearch(item.search || '');
    if (!term) return '';
    return [...products]
        .filter(p => normalizeBatchSearch(p.name).includes(term))
        .sort((a, b) => (a.name || '').localeCompare(b.name || ''))
        .slice(0, 50)
        .map(p => `<button type="button" class="bs-product-option w-full text-left px-2 py-1 text-sm hover:bg-[var(--bg-secondary)]" data-id="${p.id}">${escapeImportHtml(p.name)}</button>`)
        .join('');
}

function batchMethodOptions(selectedMethod) {
    return BATCH_PAYMENT_METHODS.map(m => `<option value="${m}" ${m === selectedMethod ? 'selected' : ''}>${m}</option>`).join('');
}

function batchCustomerOptions(selectedId) {
    const sorted = [...customers].sort((a, b) => {
        if (a.id === 1) return -1;
        if (b.id === 1) return 1;
        return (a.name || '').localeCompare(b.name || '');
    });
    let html = sorted.map(c => `<option value="${c.id}" ${String(c.id) === String(selectedId) ? 'selected' : ''}>${escapeImportHtml(c.name)}</option>`).join('');
    if (!sorted.some(c => c.id === 1)) {
        html = `<option value="1" ${String(selectedId) === '1' ? 'selected' : ''}>Cliente Balcão</option>` + html;
    }
    return html;
}

function batchFindSale(key) {
    return batchSales.find(s => String(s.key) === String(key));
}

function batchSaleTotals(sale) {
    let subtotal = 0;
    let discount = 0;
    let cost = 0;
    const modes = new Set();
    sale.items.forEach(item => {
        const itemTotal = item.price * item.quantity;
        const itemDiscount = item.discountType === 'percentage' ? itemTotal * item.discount / 100 : item.discount;
        const prod = products.find(p => String(p.id) === String(item.productId));
        subtotal += itemTotal;
        discount += Math.max(0, Math.min(itemTotal, itemDiscount));
        cost += (prod ? parseFloat(prod.cost) || 0 : 0) * item.quantity;
        if (prod) modes.add(prod.modoCalculo || 'grafica');
    });
    discount = Math.min(discount, subtotal);
    return { subtotal, discount, total: Math.max(0, subtotal - discount), cost, modes: [...modes] };
}

function batchEnsurePaymentAmount(sale, payment, card) {
    if (payment.amount > 0) return;
    const others = sale.payments.reduce((sum, p) => sum + (p === payment ? 0 : p.amount), 0);
    payment.amount = Math.max(0, batchSaleTotals(sale).total - others);
    const index = sale.payments.indexOf(payment);
    const row = card && index >= 0 ? card.querySelector(`.bs-payment-row[data-row="${index}"]`) : null;
    const amountInput = row ? row.querySelector('.bs-pay-amount') : null;
    if (amountInput) amountInput.value = formatBatchNumber(payment.amount);
}

function batchSyncPayment(payment, row, source) {
    if (!isCardMethod(payment.method)) {
        payment.received = payment.amount;
        payment.fee = 0;
    } else if (source === 'fee') {
        payment.received = Math.max(0, payment.amount - payment.fee);
    } else {
        payment.fee = Math.max(0, payment.amount - payment.received);
    }
    const receivedInput = row ? row.querySelector('.bs-pay-received') : null;
    if (receivedInput && source !== 'received') receivedInput.value = formatBatchNumber(payment.received);
    const feeInput = row ? row.querySelector('.bs-pay-fee') : null;
    if (feeInput && source !== 'fee') feeInput.value = formatBatchNumber(payment.fee);
}

function batchAutoFillPayment(sale, card) {
    if (sale.payments.length !== 1) return;
    const payment = sale.payments[0];
    payment.amount = batchSaleTotals(sale).total;
    const amountInput = card ? card.querySelector('.bs-pay-amount') : null;
    if (amountInput) amountInput.value = formatBatchNumber(payment.amount);
    batchSyncPayment(payment, card ? card.querySelector('.bs-payment-row') : null, 'amount');
}

function updateBatchSaleTotals(key) {
    const card = document.querySelector(`.batch-sale-card[data-key="${key}"]`);
    const sale = batchFindSale(key);
    if (!card || !sale) return;
    const total = batchSaleTotals(sale).total;
    const totalEl = card.querySelector('.bs-total');
    if (totalEl) totalEl.textContent = formatCurrency(total);
    const sumEl = card.querySelector('.bs-payment-sum');
    if (sumEl) {
        const sum = sale.payments.reduce((s, p) => s + p.amount, 0);
        if (Math.abs(sum - total) > 0.01) {
            sumEl.textContent = `Pagos: ${formatCurrency(sum)} (difere do total)`;
            sumEl.className = 'bs-payment-sum text-xs text-red-500';
        } else {
            sumEl.textContent = `Pagos: ${formatCurrency(sum)}`;
            sumEl.className = 'bs-payment-sum text-xs text-[var(--text-secondary)]';
        }
    }
    const feeEl = card.querySelector('.bs-fee-sum');
    if (feeEl) {
        const fees = sale.payments.reduce((s, p) => s + (isCardMethod(p.method) ? Math.max(0, p.amount - p.received) : 0), 0);
        feeEl.textContent = `Taxas: ${formatCurrency(fees)} | Líquido: ${formatCurrency(Math.max(0, total - fees))}`;
    }
}

function renderBatchSales() {
    const container = document.getElementById('batch-sales-list');
    if (!container) return;
    if (batchSales.length === 0) {
        container.innerHTML = '<p class="text-center text-[var(--text-secondary)] py-4">Nenhuma venda adicionada.</p>';
        return;
    }

    container.innerHTML = batchSales.map((sale, index) => {
        const itemsHtml = sale.items.map((item, row) => `
            <div class="bs-product-row flex flex-col gap-1 p-2 border border-[var(--border-color)] rounded bg-[var(--bg-primary)]" data-row="${row}">
                <div class="flex flex-wrap gap-2 items-center">
                    <div class="relative flex-1 min-w-[140px]">
                        <input type="text" class="bs-product-search w-full border rounded p-1 text-sm bg-[var(--bg-secondary)]" value="${escapeImportHtml(item.search || '')}" placeholder="Pesquisar produto..." title="Pesquisar produto" autocomplete="off">
                        <div class="bs-product-suggestions hidden absolute z-20 left-0 right-0 top-full mt-1 max-h-48 overflow-y-auto border rounded bg-[var(--bg-primary)] shadow-lg">${batchProductSuggestions(item)}</div>
                        <select class="bs-product w-full mt-1 border rounded p-1 text-sm bg-[var(--bg-secondary)]">${batchProductOptions(item.productId, item.search)}</select>
                    </div>
                    <input type="number" min="1" class="bs-qty w-16 border rounded p-1 text-sm text-right bg-[var(--bg-secondary)]" value="${item.quantity}" title="Quantidade">
                    <input type="text" inputmode="decimal" class="bs-price w-24 border rounded p-1 text-sm text-right bg-[var(--bg-secondary)]" value="${formatBatchNumber(item.price)}" title="Preço unitário">
                    <select class="bs-discount-type w-20 border rounded p-1 text-sm bg-[var(--bg-secondary)]" title="Tipo de desconto">
                        <option value="fixed" ${item.discountType === 'fixed' ? 'selected' : ''}>R$</option>
                        <option value="percentage" ${item.discountType === 'percentage' ? 'selected' : ''}>%</option>
                    </select>
                    <input type="text" inputmode="decimal" class="bs-discount w-20 border rounded p-1 text-sm text-right bg-[var(--bg-secondary)]" value="${formatBatchNumber(item.discount)}" title="Valor do desconto">
                    <button type="button" class="bs-remove-product text-[var(--danger-500)] hover:text-[var(--danger-600)] w-6" title="Remover produto"><i class="fas fa-times"></i></button>
                </div>
            </div>`).join('');

        const paymentsHtml = sale.payments.map((payment, row) => `
            <div class="bs-payment-row flex flex-col gap-1 p-2 border border-[var(--border-color)] rounded bg-[var(--bg-primary)]" data-row="${row}">
                <div class="flex gap-2 items-center">
                    <select class="bs-pay-method flex-1 border rounded p-1 text-sm bg-[var(--bg-secondary)]">${batchMethodOptions(payment.method)}</select>
                    <input type="text" inputmode="decimal" class="bs-pay-amount w-24 border rounded p-1 text-sm text-right bg-[var(--bg-secondary)]" value="${formatBatchNumber(payment.amount)}" title="Valor do pagamento">
                    <button type="button" class="bs-remove-payment text-[var(--danger-500)] hover:text-[var(--danger-600)] p-1" title="Remover forma de pagamento"><i class="fas fa-times"></i></button>
                </div>
                <div class="bs-pay-extras flex flex-wrap gap-3 pl-1 text-xs ${isCardMethod(payment.method) ? '' : 'hidden'}">
                    <label class="flex items-center gap-1"><span class="text-[var(--text-secondary)]">Parcelas:</span><input type="number" min="1" class="bs-pay-installments w-14 border rounded p-1 bg-[var(--bg-secondary)]" value="${payment.installments}"></label>
                    <label class="flex items-center gap-1"><span class="text-[var(--text-secondary)]">Valor Final R$:</span><input type="text" inputmode="decimal" class="bs-pay-received w-24 border rounded p-1 text-right bg-[var(--bg-secondary)]" value="${formatBatchNumber(payment.received)}"></label>
                    <label class="flex items-center gap-1"><span class="text-[var(--text-secondary)]">Taxa R$:</span><input type="text" inputmode="decimal" class="bs-pay-fee w-20 border rounded p-1 text-right bg-[var(--bg-secondary)]" value="${formatBatchNumber(payment.fee)}"></label>
                </div>
            </div>`).join('');

        return `
            <div class="batch-sale-card border border-[var(--border-color)] rounded-lg p-3 bg-[var(--bg-tertiary)] space-y-2" data-key="${sale.key}">
                <div class="flex justify-between items-center">
                    <h4 class="font-bold text-sm">Venda ${index + 1}</h4>
                    <button type="button" class="bs-remove-sale text-[var(--danger-500)] hover:text-[var(--danger-600)] text-sm" title="Remover venda"><i class="fas fa-trash-alt"></i> Remover</button>
                </div>
                <div>
                    <div class="flex justify-between items-center mb-1">
                        <span class="text-xs font-semibold text-[var(--text-secondary)]">Produtos</span>
                        <button type="button" class="bs-add-product text-xs text-[var(--primary-600)] hover:underline"><i class="fas fa-plus"></i> Produto</button>
                    </div>
                    <div class="flex gap-2 text-[10px] text-[var(--text-tertiary)] pl-1">
                        <span class="flex-1">Produto / Pesquisar</span><span class="w-16 text-center">Qtd</span><span class="w-24 text-right">Preço</span><span class="w-20 text-center">Tipo</span><span class="w-20 text-right">Desc.</span><span class="w-6"></span>
                    </div>
                    <div class="bs-products space-y-1">${itemsHtml}</div>
                </div>
                <div>
                    <div class="flex justify-between items-center mb-1">
                        <span class="text-xs font-semibold text-[var(--text-secondary)]">Formas de Pagamento</span>
                        <button type="button" class="bs-add-payment text-xs text-[var(--primary-600)] hover:underline"><i class="fas fa-plus"></i> Pagamento</button>
                    </div>
                    <div class="bs-payments space-y-1">${paymentsHtml}</div>
                    <p class="bs-payment-sum text-xs text-[var(--text-secondary)] mt-1"></p>
                    <p class="bs-fee-sum text-xs text-[var(--text-secondary)]"></p>
                </div>
                <div class="flex justify-between font-bold border-t border-[var(--border-color)] pt-2">
                    <span>Total da Venda</span><span class="bs-total"></span>
                </div>
            </div>`;
    }).join('');

    batchSales.forEach(sale => updateBatchSaleTotals(sale.key));
}

function openBatchSalesModal() {
    batchSales = [createBatchSale()];
    const dateInput = document.getElementById('batch-sale-date');
    if (dateInput) dateInput.value = localDateString();
    const customerSelect = document.getElementById('batch-customer-select');
    if (customerSelect) customerSelect.innerHTML = batchCustomerOptions(1);
    renderBatchSales();
    openModal('modal-venda-em-lote');
}

function handleBatchSalesClick(e) {
    const card = e.target.closest('.batch-sale-card');
    if (!card) return;
    const sale = batchFindSale(card.dataset.key);
    if (!sale) return;

    const productOption = e.target.closest('.bs-product-option');
    if (productOption) {
        const productRow = productOption.closest('[data-row]');
        const item = productRow ? sale.items[parseInt(productRow.dataset.row, 10)] : null;
        const prod = products.find(p => String(p.id) === String(productOption.dataset.id));
        if (item && prod) {
            item.productId = prod.id;
            item.price = parseFloat(prod.price) || 0;
            item.search = prod.name;
            batchAutoFillPayment(sale, card);
            renderBatchSales();
        }
        return;
    }

    if (e.target.closest('.bs-add-product')) {
        const firstProduct = [...products].sort((a, b) => (a.name || '').localeCompare(b.name || ''))[0];
        sale.items.push(createBatchSaleItem(firstProduct ? firstProduct.id : null, firstProduct ? firstProduct.price : 0));
        batchAutoFillPayment(sale, card);
        renderBatchSales();
    } else if (e.target.closest('.bs-remove-product')) {
        if (sale.items.length > 1) {
            const row = e.target.closest('[data-row]');
            sale.items.splice(parseInt(row.dataset.row, 10), 1);
            batchAutoFillPayment(sale, card);
            renderBatchSales();
        }
    } else if (e.target.closest('.bs-add-payment')) {
        const others = sale.payments.reduce((sum, p) => sum + p.amount, 0);
        const amount = Math.max(0, batchSaleTotals(sale).total - others);
        sale.payments.push(createBatchPayment('Pix', amount));
        renderBatchSales();
    } else if (e.target.closest('.bs-remove-payment')) {
        const row = e.target.closest('[data-row]');
        const index = parseInt(row.dataset.row, 10);
        if (sale.payments.length > 1) {
            sale.payments.splice(index, 1);
        } else {
            sale.payments[index] = createBatchPayment('Dinheiro', 0);
            batchEnsurePaymentAmount(sale, sale.payments[index], null);
        }
        renderBatchSales();
    } else if (e.target.closest('.bs-remove-sale')) {
        batchSales = batchSales.filter(s => s.key !== sale.key);
        renderBatchSales();
    }
}

function handleBatchSalesInput(e) {
    const target = e.target;
    const card = target.closest('.batch-sale-card');
    if (!card) return;
    const sale = batchFindSale(card.dataset.key);
    if (!sale) return;
    const row = target.closest('[data-row]');
    const rowIndex = row ? parseInt(row.dataset.row, 10) : -1;

    if (target.classList.contains('bs-product-search')) {
        const item = sale.items[rowIndex];
        if (!item) return;
        item.search = target.value;
        const select = row ? row.querySelector('.bs-product') : null;
        if (select) {
            const term = normalizeBatchSearch(item.search);
            Array.from(select.options).forEach(option => {
                option.hidden = !!term && !normalizeBatchSearch(option.textContent).includes(term) && option.value !== String(item.productId);
            });
        }
        const suggestions = row ? row.querySelector('.bs-product-suggestions') : null;
        if (suggestions) {
            suggestions.innerHTML = batchProductSuggestions(item);
            suggestions.classList.toggle('hidden', !suggestions.innerHTML);
        }
        return;
    }

    if (target.classList.contains('bs-qty')) {
        const item = sale.items[rowIndex];
        if (item) item.quantity = Math.max(1, parseInt(target.value, 10) || 1);
        batchAutoFillPayment(sale, card);
    } else if (target.classList.contains('bs-price')) {
        const item = sale.items[rowIndex];
        if (item) item.price = Math.max(0, parseBatchNumber(target.value));
        batchAutoFillPayment(sale, card);
    } else if (target.classList.contains('bs-discount')) {
        const item = sale.items[rowIndex];
        if (item) item.discount = Math.max(0, parseBatchNumber(target.value));
        batchAutoFillPayment(sale, card);
    } else if (target.classList.contains('bs-pay-amount')) {
        const payment = sale.payments[rowIndex];
        if (payment) {
            payment.amount = Math.max(0, parseBatchNumber(target.value));
            batchSyncPayment(payment, row, 'amount');
        }
    } else if (target.classList.contains('bs-pay-received')) {
        const payment = sale.payments[rowIndex];
        if (payment) {
            batchEnsurePaymentAmount(sale, payment, card);
            payment.received = Math.max(0, parseBatchNumber(target.value));
            batchSyncPayment(payment, row, 'received');
        }
    } else if (target.classList.contains('bs-pay-fee')) {
        const payment = sale.payments[rowIndex];
        if (payment) {
            batchEnsurePaymentAmount(sale, payment, card);
            payment.fee = Math.max(0, parseBatchNumber(target.value));
            batchSyncPayment(payment, row, 'fee');
        }
    } else if (target.classList.contains('bs-pay-installments')) {
        const payment = sale.payments[rowIndex];
        if (payment) payment.installments = Math.max(1, parseInt(target.value, 10) || 1);
    } else {
        return;
    }
    updateBatchSaleTotals(sale.key);
}

function handleBatchSalesChange(e) {
    const target = e.target;
    const card = target.closest('.batch-sale-card');
    if (!card) return;
    const sale = batchFindSale(card.dataset.key);
    if (!sale) return;
    const row = target.closest('[data-row]');
    const rowIndex = row ? parseInt(row.dataset.row, 10) : -1;

    if (target.classList.contains('bs-product')) {
        const item = sale.items[rowIndex];
        const prod = products.find(p => String(p.id) === String(target.value));
        if (item) {
            item.productId = prod ? prod.id : null;
            item.price = prod ? parseFloat(prod.price) || 0 : 0;
        }
        batchAutoFillPayment(sale, card);
        renderBatchSales();
    } else if (target.classList.contains('bs-discount-type')) {
        const item = sale.items[rowIndex];
        if (item) item.discountType = target.value;
        updateBatchSaleTotals(sale.key);
    } else if (target.classList.contains('bs-pay-method')) {
        const payment = sale.payments[rowIndex];
        if (payment) {
            payment.method = target.value;
            batchEnsurePaymentAmount(sale, payment, card);
            payment.received = payment.amount;
            payment.fee = 0;
        }
        renderBatchSales();
    }
}

function handleBatchSalesFocusOut(e) {
    if (!e.target.classList || !e.target.classList.contains('bs-product-search')) return;
    const row = e.target.closest('[data-row]');
    const suggestions = row ? row.querySelector('.bs-product-suggestions') : null;
    if (suggestions) setTimeout(() => suggestions.classList.add('hidden'), 150);
}

function collectBatchSales() {
    const dateInput = document.getElementById('batch-sale-date');
    const customerSelect = document.getElementById('batch-customer-select');
    const date = dateInput ? dateInput.value : '';
    const customerId = parseInt(customerSelect ? customerSelect.value : '1', 10) || 1;
    const errors = [];
    if (!date) errors.push('Informe a data das vendas.');
    if (batchSales.length === 0) errors.push('Adicione pelo menos uma venda.');
    const sales = [];

    batchSales.forEach((sale, index) => {
        const totals = batchSaleTotals(sale);
        const items = sale.items.filter(item => item.productId && products.some(p => String(p.id) === String(item.productId)) && item.quantity > 0);
        if (items.length === 0) errors.push(`Venda ${index + 1}: selecione pelo menos um produto.`);
        if (totals.total <= 0) errors.push(`Venda ${index + 1}: o total deve ser maior que zero.`);

        const methods = sale.payments.filter(payment => payment.amount > 0).map(payment => {
            const amount = payment.amount;
            const isCard = isCardMethod(payment.method);
            const received = isCard ? Math.max(0, Math.min(amount, payment.received)) : amount;
            const fee = isCard ? Math.max(0, amount - received) : 0;
            return {
                method: payment.method,
                amount,
                installments: isCard ? Math.max(1, parseInt(payment.installments, 10) || 1) : 1,
                received,
                fee,
                feePct: amount > 0 ? fee / amount * 100 : 0
            };
        });
        if (methods.length === 0) errors.push(`Venda ${index + 1}: informe pelo menos uma forma de pagamento com valor.`);
        const paidTotal = methods.reduce((sum, m) => sum + m.amount, 0);
        if (Math.abs(paidTotal - totals.total) > 0.01) {
            errors.push(`Venda ${index + 1}: a soma dos pagamentos (${formatCurrency(paidTotal)}) difere do total (${formatCurrency(totals.total)}).`);
        }
        sales.push({ date, customerId, items, totals, methods });
    });

    return { sales, errors };
}

async function saveBatchSales() {
    const { sales, errors } = collectBatchSales();
    if (errors.length > 0) {
        showToast(errors[0], 'error');
        return;
    }

    toggleLoading(true);
    try {
        const usedIds = new Set(transactions.map(t => t.id));
        let baseId = Date.now();
        const nextId = () => {
            let id;
            do { id = ++baseId; } while (usedIds.has(id));
            usedIds.add(id);
            return id;
        };

        const transacoesRows = [];
        const itensRows = [];
        const saleDate = localISOStringWithOffset(new Date(`${sales[0].date}T00:00:00`));

        sales.forEach(sale => {
            const transacaoId = nextId();
            let subtotal = 0;
            let totalDiscount = 0;
            let totalCost = 0;
            const descricaoItens = [];
            const modes = new Set();

            sale.items.forEach(item => {
                const prod = products.find(p => String(p.id) === String(item.productId));
                const itemTotal = item.price * item.quantity;
                const rawDiscount = item.discountType === 'percentage' ? itemTotal * item.discount / 100 : item.discount;
                const discountValue = Math.max(0, Math.min(itemTotal, rawDiscount));
                const itemCost = parseFloat(prod.cost) || 0;
                subtotal += itemTotal;
                totalDiscount += discountValue;
                totalCost += itemCost * item.quantity;
                modes.add(prod.modoCalculo || 'grafica');
                descricaoItens.push({
                    id: prod.id, name: prod.name, price: item.price, quantity: item.quantity,
                    cost: itemCost, discount: { type: item.discountType, value: item.discount }
                });
                itensRows.push({
                    transacao_id: transacaoId, produto_id: prod.id, quantidade: item.quantity,
                    preco_unitario: item.price, desconto_item: discountValue
                });
            });

            const total = Math.max(0, subtotal - totalDiscount);
            sale.methods.forEach(method => {
                if (method.received < method.amount) totalCost += method.amount - method.received;
            });

            transacoesRows.push({
                id: transacaoId,
                tipo: 'venda',
                cliente_id: sale.customerId || 1,
                valor_total: total,
                custo_total: totalCost,
                desconto_geral: 0,
                descricao: JSON.stringify(descricaoItens),
                metodo_pagamento: JSON.stringify(sale.methods),
                parcelas: Math.max(...sale.methods.map(m => m.installments), 1),
                status: 'Pago',
                data_venda: saleDate,
                modo_calculo: modes.size === 1 ? [...modes][0] : 'misto'
            });
        });

        const CHUNK = 50;
        for (let i = 0; i < transacoesRows.length; i += CHUNK) {
            const { error } = await supabaseClient.from('transacoes').insert(transacoesRows.slice(i, i + CHUNK));
            if (error) throw error;
        }
        for (let i = 0; i < itensRows.length; i += CHUNK) {
            const { error } = await supabaseClient.from('itens_transacao').insert(itensRows.slice(i, i + CHUNK));
            if (error) throw error;
        }

        await loadDataFromSupabase();
        renderDashboard();
        updateCashBalance();

        const savedDate = sales[0].date;
        const dateFromInput = document.getElementById('report-date-from');
        const dateToInput = document.getElementById('report-date-to');
        if (dateFromInput) dateFromInput.value = savedDate;
        if (dateToInput) dateToInput.value = savedDate;
        reportFilters.dateFrom = new Date(`${savedDate}T00:00:00`);
        reportFilters.dateTo = new Date(`${savedDate}T23:59:59`);

        batchSales = [];
        renderBatchSales();
        closeModal('modal-venda-em-lote');
        showToast(`${transacoesRows.length} venda(s) em lote registada(s). Filtro do relatório ajustado para ${savedDate}.`, 'success');
    } catch (error) {
        console.error('Erro ao salvar venda em lote:', error);
        showToast('Erro ao gravar as vendas no banco.', 'error');
    } finally {
        toggleLoading(false);
    }
}

function addRawMaterial(name, stock, unit, totalCost, supplier, receiptDate) {
    if (rawMaterials.some(rm => rm.name.toLowerCase() === name.toLowerCase())) { showToast('Insumo já registado!', 'error'); return; }
    rawMaterials.push({ id: Date.now(), name, stock: parseFloat(stock), unit, totalCost: parseFloat(totalCost), supplier, receiptDate });
    renderRawMaterials(); showToast('Insumo adicionado!'); saveData();
}

async function addCustomer(name, contact) {
    if (customers.some(c => c.name.toLowerCase() === name.toLowerCase())) { 
        showToast('Cliente com este nome já existe.', 'error'); 
        return null;
    }
    
    toggleLoading(true);
    try {
        const { data, error } = await supabaseClient
            .from('clientes')
            .insert([{ 
                id: Date.now(), 
                nome: name, 
                contato: contact 
            }])
            .select();

        if (error) throw error;

        showToast('Novo cliente adicionado na nuvem!'); 
        await loadDataFromSupabase();
        return data[0];
    } catch (error) {
        console.error("Erro ao salvar cliente:", error);
        showToast('Erro ao salvar cliente no banco.', 'error');
        return null;
    } finally {
        toggleLoading(false);
    }
}

function handleCashFlow(type, amount, description) {
    if (type === 'saida' && amount > cashBalance) { showToast('Saldo insuficiente para esta saída!', 'error'); return; }
    cashBalance += (type === 'entrada' ? amount : -amount);
    transactions.push({ id: Date.now(), type, amount, description, date: Date.now() });
    showToast(`Movimentação registada.`); saveData();
}

function deleteProduct() {
    const productId = parseInt(document.getElementById('edit-product-form').elements.productId.value);
    openConfirmationModal('Excluir Produto', 'Tem a certeza de que deseja excluir este produto? Esta ação não pode ser desfeita.', async () => {
        toggleLoading(true);
        try {
            const { error } = await supabaseClient.from('produtos').delete().eq('id', productId);
            if (error) throw error;
            
            closeModal('modal-edit-produto'); 
            showToast('Produto excluído com sucesso na nuvem!', 'success'); 
            await loadDataFromSupabase(); 
        } catch (error) {
            console.error("Erro ao excluir produto:", error);
            showToast('Erro ao excluir produto no banco.', 'error');
        } finally {
            toggleLoading(false);
        }
    });
}

function deleteRawMaterial(materialId) {
    openConfirmationModal('Excluir Insumo', 'Tem a certeza de que deseja excluir este insumo?', async () => {
        toggleLoading(true);
        try {
            const { error } = await supabaseClient.from('insumos').delete().eq('id', materialId);
            if (error) throw error;
            
            showToast('Insumo excluído com sucesso na nuvem!', 'success'); 
            await loadDataFromSupabase();
        } catch (error) {
            console.error("Erro ao excluir insumo:", error);
            showToast('Erro ao excluir insumo no banco.', 'error');
        } finally {
            toggleLoading(false);
        }
    });
}

function deleteCustomer(customerId) {
    if (customerId === 1) { showToast('Não é possível excluir o cliente padrão.', 'error'); return; }
    if (transactions.some(t => t.customerId == customerId)) { showToast('Cliente não pode ser excluído pois está associado a vendas.', 'error'); return; }
    
    openConfirmationModal('Excluir Cliente', 'Tem a certeza de que deseja excluir este cliente?', async () => {
        toggleLoading(true);
        try {
            const { error } = await supabaseClient.from('clientes').delete().eq('id', customerId);
            if (error) throw error;
            
            showToast('Cliente excluído com sucesso na nuvem!', 'success'); 
            await loadDataFromSupabase();
        } catch (error) {
            console.error("Erro ao excluir cliente:", error);
            showToast('Erro ao excluir cliente no banco.', 'error');
        } finally {
            toggleLoading(false);
        }
    });
}

function deleteCategory(categoryId) {
    if (categoryId === 1) { showToast('Não pode excluir a categoria padrão.', 'error'); return; }
    
    openConfirmationModal('Excluir Categoria?', 'Os produtos nesta categoria serão movidos para "Sem Categoria". Deseja continuar?', async () => {
        toggleLoading(true);
        try {
            await supabaseClient.from('produtos').update({ categoria_id: 1 }).eq('categoria_id', categoryId);
            
            const { error } = await supabaseClient.from('categorias').delete().eq('id', categoryId);
            if (error) throw error;
            
            showToast('Categoria excluída com sucesso.', 'success');
            await loadDataFromSupabase();
        } catch (error) {
            console.error("Erro ao excluir categoria:", error);
            showToast('Erro ao excluir categoria no banco.', 'error');
        } finally {
            toggleLoading(false);
        }
    });
}

function cancelSale(transactionId) {
    const sale = transactions.find(t => t.id === transactionId);
    if (!sale || sale.reversed) return;
    
    openConfirmationModal('Estornar Venda', 'Tem a certeza de que deseja estornar esta venda?', async () => {
        toggleLoading(true);
        try {
            await supabaseClient.from('transacoes').update({ estornada: true }).eq('id', transactionId);

            await supabaseClient.from('transacoes').insert([{
                id: Date.now(),
                tipo: 'estorno',
                valor_total: -sale.amount,
                descricao: `Estorno da venda #${sale.id}`,
                status: 'Pago',
                data_venda: localISOStringWithOffset()
            }]);

            if (sale.status !== 'Não Pago') cashBalance -= sale.amount;
            saveData();
            showToast('Venda estornada com sucesso!'); 
            await loadDataFromSupabase();
        } catch (error) {
            showToast("Erro ao estornar no banco.", "error");
        } finally {
            toggleLoading(false);
        }
    });
}

function deleteTransaction(transactionId) {
    openConfirmationModal('Excluir Venda Permanentemente?', 'Esta ação é irreversível e não pode ser desfeita. A venda será apagada do histórico. Deseja continuar?', async () => {
        toggleLoading(true);
        try {
            const { error } = await supabaseClient.from('transacoes').delete().eq('id', transactionId);
            if (error) throw error;

            const { error: itensError } = await supabaseClient.from('itens_transacao').delete().eq('transacao_id', transactionId);
            if (itensError) console.error('Erro ao excluir itens da venda:', itensError);

            const sale = transactions.find(t => t.id === transactionId);
            if (sale && sale.status !== 'Não Pago' && !sale.reversed) {
                cashBalance -= sale.amount;
                saveData();
            }

            const clienteModal = document.getElementById('modal-cliente-detalhes');
            if (clienteModal && !clienteModal.classList.contains('hidden')) closeModal('modal-cliente-detalhes');

            showToast('Venda excluída com sucesso.', 'success');
            await loadDataFromSupabase();
        } catch (error) {
            showToast("Erro ao excluir no banco.", "error");
        } finally {
            toggleLoading(false);
        }
    });
}

function resetSystem() {
    openConfirmationModal('Zerar Todo o Sistema', 'Esta ação é irreversível e apagará TODOS os dados. Deseja continuar?', () => {
        localStorage.clear();
        products = []; rawMaterials = []; customers = [{ id: 1, name: 'Cliente Balcão', contact: '' }];
        categories = [{ id: 1, name: 'Sem Categoria' }];
        transactions = [];
        serviceCategories = []; services = []; serviceTransactions = [];
        productCategories = []; resaleProducts = []; productTransactions = [];
        cashBalance = 0;
        initializeAppUI();
        showToast('Sistema zerado com sucesso!', 'success');
        closeModal('modal-settings');
        saveData();
    });
}

function openModal(modalId) {
    const modal = document.getElementById(modalId);
    if (!modal) {
        console.error(`Modal com ID "${modalId}" não encontrado.`);
        return;
    }

    modal.classList.remove('hidden');
    modal.classList.add('flex');

    if (modalId === 'modal-relatorios') {
        populateMonthYearSelectors();
        populateReportFilters();
        switchTab('vendas');
        setReportPeriod('daily');
    } else if (modalId === 'modal-contas-receber') {
        renderUnpaidSales();
    } else if (modalId === 'modal-materiaprima') {
        renderRawMaterials();
    } else if (modalId === 'modal-clientes') {
        renderCustomers();
    } else if (modalId === 'modal-categorias') {
        renderCategoriesManagement();
    } else if (modalId === 'modal-servico-categorias') {
        renderServiceCategoriesManagement();
    } else if (modalId === 'modal-produto-categorias') {
        renderProductCategoriesManagement();
    } else if (modalId === 'modal-produto-cadastro') {
        const form = document.getElementById('produto-form');
        const isEditing = form && form.elements.produtoId.value !== '';
        if (isEditing) {
            document.getElementById('produto-modal-title').textContent = 'Editar Produto';
        } else {
            populateProductCategorySelects();
            document.getElementById('produto-modal-title').textContent = 'Novo Produto';
            form.reset();
            form.elements.produtoId.value = '';
            const container = document.getElementById('produto-custos-container');
            container.innerHTML = '';
            addServiceCostRow('produto-custos-container');
        }
    } else if (modalId === 'modal-servico') {
        const form = document.getElementById('servico-form');
        const isEditing = form && form.elements.servicoId.value !== '';
        if (isEditing) {
            document.getElementById('servico-modal-title').textContent = 'Editar Serviço';
        } else {
            populateServiceCategorySelects();
            document.getElementById('servico-modal-title').textContent = 'Novo Serviço';
            form.reset();
            form.elements.servicoId.value = '';
            const container = document.getElementById('servico-custos-container');
            container.innerHTML = '';
            addServiceCostRow('servico-custos-container');
        }
    } else if (modalId === 'modal-servico-transacao') {
        const form = document.getElementById('servico-transacao-form');
        const isEditing = form && form.elements.transacaoId.value !== '';
        if (!isEditing) openNewServiceTransactionModal();
    } else if (modalId === 'modal-fechamento') {
        renderCashClosingReport();
    } else if (modalId === 'modal-produto' || modalId === 'modal-edit-produto') {
        populateCategoryDropdowns();
    } else if (modalId === 'modal-maquinas') {
        renderOrcamentoMachinesList();
    } else if (modalId === 'modal-insumos') {
        renderOrcamentoSuppliesList();
    } else if (modalId === 'modal-historico-orcamentos') {
        selectedOrcamentos.clear();
        updateSelectedOrcamentosCount();
        switchHistoricoAba('todos');
    } else if (modalId === 'modal-rascunhos') {
        renderRascunhos();
    } else if (modalId === 'modal-selecionar-cliente-orcamento') {
        const select = document.getElementById('select-cliente-comprovante');
        if (select) {
            select.innerHTML = '<option value="">Selecione um cliente...</option>';
            const sorted = [...customers].sort((a, b) => a.name.localeCompare(b.name));
            sorted.forEach(c => {
                select.innerHTML += `<option value="${c.name}">${c.name}</option>`;
            });
        }
        renderComprovanteProdutoQuintidades();
    }
}

function renderComprovanteProdutoQuintidades() {
    const container = document.getElementById('comprovante-produtos-quantidades');
    if (!container) return;
    const list = _budgetComprovanteList;
    if (!list || list.length === 0) {
        container.innerHTML = '<p class="text-sm text-[var(--text-secondary)]">Nenhum orçamento selecionado.</p>';
        return;
    }
    container.innerHTML = list.map((b, idx) => {
        const isKit = b.isKit || (b.produto || '').startsWith('KIT - ');
        const qtdDefault = isKit ? 1 : (b.quantidade || 1);
        const valorUnit = b.precoFinal / (isKit ? 1 : (b.quantidade || 1));
        return `
            <div class="flex items-center gap-2 py-1.5 border-b border-[var(--border-color)] last:border-b-0">
                <span class="flex-1 text-sm truncate">${b.produto}${isKit ? ' <span class="text-xs bg-yellow-200 text-yellow-800 px-1.5 py-0.5 rounded font-bold">KIT</span>' : ''}</span>
                <span class="text-xs text-[var(--text-secondary)] whitespace-nowrap">${formatCurrency(valorUnit)}/un</span>
                <label class="flex items-center gap-1 text-xs text-[var(--text-secondary)]">
                    Qtd:
                    <input type="number" min="1" value="${qtdDefault}" ${isKit ? 'disabled' : ''}
                        data-comprovante-qtd="${idx}"
                        class="comprovante-qtd-input w-16 border rounded p-1 bg-[var(--bg-secondary)] text-sm text-right">
                </label>
            </div>`;
    }).join('');
}

function closeModal(modalId) { const modal = typeof modalId === 'string' ? document.getElementById(modalId) : modalId; if (modal) { modal.classList.add('hidden'); modal.classList.remove('flex'); } if (modalId === 'modal-servico') { const f = document.getElementById('servico-form'); if (f) f.elements.servicoId.value = ''; } else if (modalId === 'modal-servico-transacao') { const f = document.getElementById('servico-transacao-form'); if (f) f.elements.transacaoId.value = ''; } else if (modalId === 'modal-produto-cadastro') { const f = document.getElementById('produto-form'); if (f) f.elements.produtoId.value = ''; } else if (modalId === 'modal-produto-transacao') { const f = document.getElementById('produto-transacao-form'); if (f) f.elements.transacaoId.value = ''; } if (modalId === 'modal-relatorios') { switchView('dashboard-view'); renderDashboard(); } }

function openEditProductModal(productId) {
    const product = products.find(p => p.id === productId); if (!product) return;
    const form = document.getElementById('edit-product-form');
    form.elements.productId.value = product.id;
    form.elements.productName.value = product.name;
    form.elements.productPrice.value = product.price;
    form.elements.productCost.value = product.cost;
    form.elements.productBarcode.value = product.barcode || '';
    if (form.elements.productSku) form.elements.productSku.value = product.sku != null ? product.sku : '';
    populateCategoryDropdowns();
    form.elements.editProductCategory.value = product.categoryId;
    form.elements.editProductModoCalculo.value = product.modoCalculo || 'grafica';
    openModal('modal-edit-produto');
}

function openEditRawMaterialModal(materialId) {
    const material = rawMaterials.find(rm => rm.id === materialId); if (!material) return;
    const form = document.getElementById('edit-raw-material-form');
    form.elements.rawMaterialId.value = material.id;
    form.elements.rawMaterialName.value = material.name;
    form.elements.rawMaterialSupplier.value = material.supplier || '';
    form.elements.rawMaterialStock.value = material.stock;
    form.elements.rawMaterialUnit.value = material.unit;
    form.elements.rawMaterialTotalCost.value = material.totalCost;
    form.elements.rawMaterialReceiptDate.value = material.receiptDate ? new Date(material.receiptDate).toISOString().slice(0, 10) : '';
    openModal('modal-edit-materiaprima');
}

function openEditCustomerModal(customerId) {
    const customer = customers.find(c => c.id === customerId); if (!customer) return;
    const form = document.getElementById('edit-customer-form');
    form.elements.customerId.value = customer.id; form.elements.customerName.value = customer.name; form.elements.customerContact.value = customer.contact;
    openModal('modal-edit-cliente');
}

function openConfirmationModal(title, message, onConfirm) { document.getElementById('confirm-title').textContent = title; document.getElementById('confirm-message').textContent = message; confirmCallback = onConfirm; openModal('modal-confirm'); }

function isCardMethod(method) {
    return method === 'Cartão de Crédito' || method === 'Cartão de Débito';
}

function parsePaymentMethods(method) {
    if (!method) return [];
    if (typeof method === 'string') {
        try { const parsed = JSON.parse(method); if (Array.isArray(parsed)) return parsed; } catch(e) {}
        const installmentsMatch = method.match(/^CRÉDITO\s*\((\d+)x\)$/);
        if (installmentsMatch) return [{ method: 'Cartão de Crédito', amount: 0, installments: parseInt(installmentsMatch[1]) }];
        return [{ method: method, amount: 0 }];
    }
    if (Array.isArray(method)) return method;
    return [];
}

function formatPaymentMethods(method, installments) {
    const methods = parsePaymentMethods(method);
    if (methods.length === 0) return method || 'N/A';
    if (methods.length === 1) {
        const m = methods[0];
        const inst = m.installments || installments || 1;
        if (m.method === 'Cartão de Crédito') return `CRÉDITO${inst > 1 ? ` (${inst}x)` : ''}`;
        if (m.method === 'Cartão de Débito') return 'DÉBITO';
        return m.method;
    }
    return methods.map(m => {
        if (m.method === 'Cartão de Crédito') {
            const inst = m.installments || 1;
            return `CRÉDITO${inst > 1 ? ` (${inst}x)` : ''}`;
        }
        if (m.method === 'Cartão de Débito') return 'DÉBITO';
        return m.method;
    }).join(' + ');
}

function addPaymentMethodRow(method, amount) {
    const container = document.getElementById('payment-methods-container');
    if (!container) return;
    const total = parseFloat(document.getElementById('payment-total').textContent.replace(/[^0-9,]/g, '').replace(',', '.')) || 0;
    const idx = container.children.length;
    const row = document.createElement('div');
    row.className = 'payment-method-row flex flex-col gap-1 p-2 border border-[var(--border-color)] rounded-lg';
    row.innerHTML = `
        <div class="flex gap-2 items-start">
            <select class="pm-method flex-1 border rounded p-2 bg-[var(--bg-secondary)] text-sm">
                <option value="Dinheiro">Dinheiro</option>
                <option value="Pix">Pix</option>
                <option value="Cartão de Crédito">Cartão de Crédito</option>
                <option value="Cartão de Débito">Cartão de Débito</option>
            </select>
            <input type="text" inputmode="decimal" class="pm-amount w-24 border rounded p-2 bg-[var(--bg-secondary)] text-sm text-right" value="${amount.toFixed(2)}">
            <button type="button" class="pm-remove text-red-500 hover:text-red-700 p-2" title="Remover"><i class="fas fa-times"></i></button>
        </div>
        <div class="pm-extras hidden flex flex-col gap-1 ml-1 text-sm">
            <div class="flex items-center gap-3 flex-wrap">
                <label class="flex items-center gap-1">
                    <span class="text-[var(--text-secondary)]">Parcelas:</span>
                    <input type="number" class="pm-installments w-14 border rounded p-1 bg-[var(--bg-secondary)] text-sm" value="1" min="1">
                </label>
                <label class="flex items-center gap-1">
                    <span class="text-[var(--text-secondary)]">Valor Final R$:</span>
                    <input type="text" inputmode="decimal" class="pm-received w-24 border rounded p-1 bg-[var(--bg-secondary)] text-sm text-right" value="${amount.toFixed(2).replace('.', ',')}">
                </label>
                <label class="flex items-center gap-1">
                    <span class="text-[var(--text-secondary)]">Taxa R$:</span>
                    <input type="text" inputmode="decimal" class="pm-fee-input w-20 border rounded p-1 bg-[var(--bg-secondary)] text-sm text-right" value="0,00">
                </label>
            </div>
        </div>
    `;
    const select = row.querySelector('.pm-method');
    select.value = method || 'Dinheiro';
    const extras = row.querySelector('.pm-extras');
    const installmentsInput = row.querySelector('.pm-installments');
    const receivedInput = row.querySelector('.pm-received');
    const taxaInput = row.querySelector('.pm-fee-input');

    const fmtVal = v => v.toFixed(2).replace('.', ',');
    const parseVal = el => parseFloat(el.value.replace(',', '.')) || 0;

    const syncFromReceived = () => {
        const amt = parseVal(row.querySelector('.pm-amount'));
        const received = parseVal(receivedInput);
        taxaInput.value = fmtVal(Math.max(0, amt - received));
        updatePaymentMethodsTotal();
    };

    const syncFromTaxa = () => {
        const amt = parseVal(row.querySelector('.pm-amount'));
        const taxa = Math.max(0, parseVal(taxaInput));
        receivedInput.value = fmtVal(Math.max(0, amt - taxa));
        updatePaymentMethodsTotal();
    };

    const toggleExtras = () => {
        const isCard = isCardMethod(select.value);
        extras.classList.toggle('hidden', !isCard);
        if (isCard && !installmentsInput.value) installmentsInput.value = '1';
        if (!isCard) {
            receivedInput.value = '0,00';
            taxaInput.value = '0,00';
        }
    };

    row.querySelector('.pm-amount').addEventListener('input', syncFromReceived);

    receivedInput.addEventListener('input', syncFromReceived);

    taxaInput.addEventListener('input', syncFromTaxa);

    select.addEventListener('change', () => {
        toggleExtras();
        updatePaymentMethodsTotal();
    });

    toggleExtras();
    row.querySelector('.pm-installments').addEventListener('input', updatePaymentMethodsTotal);
    row.querySelector('.pm-remove').addEventListener('click', function() {
        row.remove();
        updatePaymentMethodsTotal();
        if (container.children.length === 0) addPaymentMethodRow('Dinheiro', total);
    });
    container.appendChild(row);
    updatePaymentMethodsTotal();
}

function updatePaymentMethodsTotal() {
    const total = parseFloat(document.getElementById('payment-total').textContent.replace(/[^0-9,]/g, '').replace(',', '.')) || 0;
    const rows = document.querySelectorAll('.payment-method-row');
    const sum = Array.from(rows).reduce((s, row) => {
        const val = parseFloat(row.querySelector('.pm-amount').value.replace(',', '.')) || 0;
        return s + val;
    }, 0);
    const el = document.getElementById('payment-methods-total');
    if (el) {
        if (Math.abs(sum - total) > 0.01) {
            el.textContent = formatCurrency(sum) + ' (difere do total)';
            el.style.color = 'red';
        } else {
            el.textContent = formatCurrency(sum);
            el.style.color = '';
        }
    }
}

function collectPaymentMethods() {
    const rows = document.querySelectorAll('.payment-method-row');
    const methods = [];
    let totalCalculated = 0;
    rows.forEach(row => {
        const method = row.querySelector('.pm-method').value;
        const amount = parseFloat(row.querySelector('.pm-amount').value.replace(',', '.')) || 0;
        const installments = isCardMethod(method) ? parseInt(row.querySelector('.pm-installments').value) || 1 : 1;
        if (amount > 0) {
            const received = isCardMethod(method) ? parseFloat(row.querySelector('.pm-received').value.replace(',', '.')) || amount : amount;
            const fee = isCardMethod(method) ? Math.max(0, amount - received) : 0;
            const feePct = amount > 0 ? ((fee / amount) * 100) : 0;
            methods.push({ method, amount, installments, received, fee, feePct });
            totalCalculated += amount;
        }
    });
    return methods;
}

function openPaymentModal() {
    const customerId = document.getElementById('customer-select').value;
    if (!customerId) { showToast('Por favor, selecione um cliente para continuar.', 'error'); return; }
    const subtotal = cart.items.reduce((sum, item) => sum + (getItemSalePrice(item) * item.quantity), 0);
    let totalDiscount = cart.items.reduce((sum, item) => {
        const itemTotal = getItemSalePrice(item) * item.quantity;
        return sum + (item.discount.type === 'percentage' ? (itemTotal * item.discount.value / 100) : item.discount.value);
    }, 0);
    if (cart.generalDiscount.value > 0) {
        totalDiscount += cart.generalDiscount.type === 'percentage' ? ((subtotal - totalDiscount) * cart.generalDiscount.value / 100) : cart.generalDiscount.value;
    }
    const total = subtotal - totalDiscount;
    document.getElementById('payment-total').textContent = formatCurrency(total);
    document.getElementById('retroactive-sale-toggle').checked = false;
    document.getElementById('retroactive-date-group').classList.add('hidden');
    document.getElementById('payment-retroactive-date').value = '';
    const container = document.getElementById('payment-methods-container');
    if (container) container.innerHTML = '';
    addPaymentMethodRow('Dinheiro', total);
    openModal('modal-payment');
}

function showToast(message, type = 'success') {
    const toast = document.getElementById('toast');
    toast.children[0].textContent = message;
    toast.className = `fixed bottom-5 right-5 text-white px-6 py-3 rounded-lg shadow-lg transition-all duration-300 z-[200] ${type === 'success' ? 'bg-green-500' : 'bg-red-500'}`;
    toast.classList.remove('opacity-0', 'translate-y-10');
    setTimeout(() => { toast.classList.add('opacity-0', 'translate-y-10'); }, 3000);
}

function showReceipt(transaction) {
    currentSaleDetails = transaction;
    const receiptDetails = document.getElementById('receipt-details');
    receiptDetails.innerHTML = '';
    let subtotal = 0;
    transaction.items.forEach(item => {
        const itemTotal = item.price * item.quantity;
        subtotal += itemTotal;
        receiptDetails.innerHTML += `<div class="flex justify-between"><span>${item.quantity}x ${item.name}</span><span>${formatCurrency(itemTotal)}</span></div>`;
        if (item.discount && item.discount.value > 0) {
            const discountValue = item.discount.type === 'percentage' ? (itemTotal * item.discount.value / 100) : item.discount.value;
            receiptDetails.innerHTML += `<div class="flex justify-between text-xs text-red-500 pl-4"><span>&nbsp;&nbsp;Desconto</span><span>-${formatCurrency(discountValue)}</span></div>`;
        }
    });
    
    receiptDetails.innerHTML += `<div class="mt-2 pt-2 border-t flex justify-between"><span>Subtotal</span><span>${formatCurrency(subtotal)}</span></div>`;
    receiptDetails.innerHTML += `<div class="flex justify-between text-red-500"><span>Descontos</span><span>-${formatCurrency(transaction.discount)}</span></div>`;
    receiptDetails.innerHTML += `<div class="font-semibold mt-2 pt-2 border-t border-[var(--border-color)]"><span>Forma de Pagamento:</span><span> ${formatPaymentMethods(transaction.method, transaction.installments)}</span></div>`;
    document.getElementById('receipt-total').textContent = `TOTAL: ${formatCurrency(transaction.amount)}`;
    document.getElementById('receipt-date').textContent = new Date(transaction.date).toLocaleString('pt-BR');
    openModal('receipt-modal');
}

function generateReceiptImage() {
    const sale = currentSaleDetails;
    if (!sale) { showToast('Nenhuma venda selecionada.', 'error'); return; }
    captureReceiptAsPNG(sale, 'comprovante-venda');
}

function generateSaleDetailsImage() {
    const sale = currentSaleDetails;
    if (!sale) { showToast('Nenhuma venda selecionada.', 'error'); return; }
    captureReceiptAsPNG(sale, 'detalhes-venda');
}

function captureReceiptAsPNG(sale, prefix) {
    toggleLoading(true);

    const logoImg = localStorage.getItem('companyLogo');
    const subtotal = sale.items.reduce((sum, item) => sum + (item.price * item.quantity), 0);
    const discountValue = subtotal - sale.amount;
    const methods = parsePaymentMethods(sale.method);
    const methodStr = methods.map(m => m.method).join(' | ') || (sale.method || 'N/A');

    const receiptHTML = `
        <div style="width:380px;padding:24px;background:#fff;font-family:Arial,sans-serif;color:#000;">
            <div style="text-align:center;margin-bottom:12px;">
                ${logoImg ? `<img src="${logoImg}" style="max-width:120px;max-height:60px;margin:0 auto 8px;display:block;">` : ''}
                <h2 style="font-size:16px;font-weight:700;margin:0;">COMPROVANTE DE VENDA</h2>
                <p style="font-size:12px;color:#666;margin:4px 0;">${new Date(sale.date).toLocaleString('pt-BR')}</p>
                <p style="font-size:11px;color:#999;">#${sale.id}</p>
            </div>
            <p style="font-size:13px;margin:4px 0;"><strong>Cliente:</strong> ${customers.find(c => c.id == sale.customerId)?.name || 'Não identificado'}</p>
            <hr style="border:none;border-top:1px dashed #ccc;margin:8px 0;">
            <table style="width:100%;font-size:12px;border-collapse:collapse;">
                <thead>
                    <tr style="border-bottom:2px solid #333;">
                        <th style="text-align:left;padding:4px 0;">Item</th>
                        <th style="text-align:center;padding:4px 0;">Qtd</th>
                        <th style="text-align:right;padding:4px 0;">Valor</th>
                    </tr>
                </thead>
                <tbody>
                    ${sale.items.map(item => `
                        <tr style="border-bottom:1px solid #eee;">
                            <td style="padding:4px 0;">${item.name}</td>
                            <td style="text-align:center;padding:4px 0;">${item.quantity}</td>
                            <td style="text-align:right;padding:4px 0;">${formatCurrency(item.price * item.quantity)}</td>
                        </tr>
                    `).join('')}
                </tbody>
            </table>
            <hr style="border:none;border-top:1px dashed #ccc;margin:8px 0;">
            <div style="display:flex;justify-content:space-between;font-size:12px;">
                <span>Subtotal:</span><span>${formatCurrency(subtotal)}</span>
            </div>
            ${discountValue > 0 ? `<div style="display:flex;justify-content:space-between;font-size:12px;color:#dc2626;">
                <span>Descontos:</span><span>-${formatCurrency(discountValue)}</span>
            </div>` : ''}
            <hr style="border:none;border-top:1px solid #333;margin:8px 0;">
            <div style="display:flex;justify-content:space-between;font-size:16px;font-weight:bold;">
                <span>TOTAL:</span><span>${formatCurrency(sale.amount)}</span>
            </div>
            <hr style="border:none;border-top:1px dashed #ccc;margin:12px 0;">
            <div style="text-align:center;font-size:11px;color:#999;">
                Obrigado pela preferência!<br>
                MOLDART 3D
            </div>
        </div>
    `;

    const tempDiv = document.createElement('div');
    tempDiv.style.cssText = 'position:fixed;top:0;left:0;z-index:99999;';
    tempDiv.innerHTML = receiptHTML;
    document.body.appendChild(tempDiv);

    html2canvas(tempDiv.firstElementChild, {
        scale: 2,
        backgroundColor: '#ffffff',
        useCORS: true,
        allowTaint: false,
        logging: false
    }).then(canvas => {
        const link = document.createElement('a');
        link.download = `${prefix}-${Date.now()}.png`;
        link.href = canvas.toDataURL('image/png');
        document.body.appendChild(link);
        link.click();
        document.body.removeChild(link);
        showToast('Imagem gerada com sucesso!', 'success');
    }).catch(err => {
        console.error('Erro ao gerar imagem:', err);
        showToast('Erro ao gerar imagem.', 'error');
    }).finally(() => {
        document.body.removeChild(tempDiv);
        toggleLoading(false);
    });
}

function applyTheme(themeName) {
    document.documentElement.setAttribute('data-theme', themeName);
    localStorage.setItem('theme', themeName);
    document.querySelectorAll('#theme-selector .theme-button').forEach(btn => btn.classList.remove('active'));
    const activeBtn = document.querySelector(`#theme-selector .theme-button[data-theme="${themeName}"]`);
    if(activeBtn) activeBtn.classList.add('active');
}

function applyLogoToUI(logoData) {
    const logoContainer = document.getElementById('sidebar-logo-container');
    const logoImg = document.getElementById('sidebar-logo');
    const brandText = document.getElementById('sidebar-brand-text');
    if (logoData && logoImg && logoContainer) {
        logoImg.src = logoData;
        logoContainer.classList.remove('hidden');
        if (brandText) brandText.classList.add('hidden');
    } else {
        if (logoContainer) logoContainer.classList.add('hidden');
        if (brandText) brandText.classList.remove('hidden');
    }
    const preview = document.getElementById('logo-preview');
    const previewContainer = document.getElementById('logo-preview-container');
    const removeBtn = document.getElementById('remove-logo-btn');
    if (logoData && preview && previewContainer && removeBtn) {
        preview.src = logoData;
        previewContainer.classList.remove('hidden');
        removeBtn.classList.remove('hidden');
    } else {
        if (previewContainer) previewContainer.classList.add('hidden');
        if (removeBtn) removeBtn.classList.add('hidden');
    }
}

async function loadLogo() {
    const cached = localStorage.getItem('companyLogo');
    if (cached) applyLogoToUI(cached);
    try {
        const { data, error } = await supabaseClient.from('empresa').select('logo').eq('id', 1).single();
        if (!error && data && data.logo) {
            if (data.logo !== cached) {
                localStorage.setItem('companyLogo', data.logo);
                applyLogoToUI(data.logo);
            }
        } else if (!error && data && !data.logo) {
            localStorage.removeItem('companyLogo');
            applyLogoToUI(null);
        }
    } catch (e) {
        console.error('Erro ao carregar logo do Supabase:', e);
    }
}

async function saveLogoToSupabase(dataUrl) {
    try {
        const { error } = await supabaseClient.from('empresa').upsert({ id: 1, logo: dataUrl, updated_at: new Date().toISOString() });
        if (error) throw error;
        localStorage.setItem('companyLogo', dataUrl);
        applyLogoToUI(dataUrl);
        showToast('Logo atualizada com sucesso!', 'success');
    } catch (e) {
        console.error('Erro ao salvar logo no Supabase:', e);
        showToast('Erro ao salvar logo no servidor!', 'error');
    }
}

async function removeLogoFromSupabase() {
    try {
        const { error } = await supabaseClient.from('empresa').upsert({ id: 1, logo: null, updated_at: new Date().toISOString() });
        if (error) throw error;
        localStorage.removeItem('companyLogo');
        applyLogoToUI(null);
        showToast('Logo removida!', 'success');
    } catch (e) {
        console.error('Erro ao remover logo do Supabase:', e);
        showToast('Erro ao remover logo do servidor!', 'error');
    }
}

function renderUnpaidSales() {
    const list = document.getElementById('unpaid-sales-list');
    const unpaidSales = transactions.filter(t => t.type === 'venda' && t.status === 'Não Pago' && !t.reversed);
    if (unpaidSales.length === 0) { list.innerHTML = '<p class="text-center text-[var(--text-secondary)] mt-4">Nenhuma conta pendente.</p>'; return; }
    list.innerHTML = '';
    unpaidSales.forEach(sale => {
        const customer = customers.find(c => c.id == sale.customerId);
        const recebimentos = transactions.filter(t => t.type === 'recebimento' && t.description && t.description.includes(`#${sale.id}`));
        const totalPago = recebimentos.reduce((s, t) => s + t.amount, 0);
        const saldoOriginal = sale.amount + totalPago;
        const temParcial = totalPago > 0;
        list.innerHTML += `<div class="flex justify-between items-center p-3 border-b border-[var(--border-color)]">
            <div>
                <p class="font-bold">${customer ? customer.name : 'Cliente desconhecido'}</p>
                <p class="text-sm text-[var(--text-secondary)]">Venda de ${new Date(sale.date).toLocaleDateString('pt-BR')}${temParcial ? '' : ''}</p>
                ${temParcial ? `<p class="text-xs text-blue-600">Valor original: ${formatCurrency(saldoOriginal)}</p>` : ''}
            </div>
            <div class="text-right">
                <p class="font-bold text-lg text-red-500">${formatCurrency(sale.amount)}</p>
                ${temParcial ? `<p class="text-xs text-green-600">Pago: ${formatCurrency(totalPago)}</p>` : ''}
                <button data-id="${sale.id}" class="receive-payment-btn text-sm text-green-600 hover:underline">${temParcial ? 'Receber Restante' : 'Receber Pagamento'}</button>
            </div>
        </div>`;
    });
}

function openReceivePaymentModal(transactionId) {
    const sale = transactions.find(t => t.id === transactionId); if (!sale) return;
    const form = document.getElementById('receive-payment-form');
    form.elements.transactionId.value = sale.id;
    document.getElementById('receive-payment-total').textContent = formatCurrency(sale.amount);
    const amountInput = document.getElementById('receive-payment-amount');
    if (amountInput) {
        amountInput.value = sale.amount.toFixed(2);
        amountInput.max = sale.amount;
    }
    const receivedInput = document.getElementById('receive-payment-received');
    const feeInput = document.getElementById('receive-payment-fee');
    receivedInput.value = amountInput ? amountInput.value.replace('.', ',') : '';
    feeInput.value = '0,00';
    updateReceiveCardFields();
    openModal('modal-receber-pagamento');
}

function updateReceiveCardFields() {
    const methodSelect = document.getElementById('receive-payment-method');
    const amountInput = document.getElementById('receive-payment-amount');
    const receivedInput = document.getElementById('receive-payment-received');
    const feeInput = document.getElementById('receive-payment-fee');
    const isCard = isCardMethod(methodSelect.value);
    document.getElementById('receive-installments-group').classList.toggle('hidden', !isCard);
    document.getElementById('receive-taxa-group').classList.toggle('hidden', !isCard);
    document.getElementById('receive-taxa-fee-group').classList.toggle('hidden', !isCard);

    const parseVal = el => parseFloat(el.value.replace(',', '.')) || 0;
    const fmtVal = v => v.toFixed(2).replace('.', ',');
    const syncFromReceived = () => {
        const amt = parseVal(amountInput);
        const received = parseVal(receivedInput);
        feeInput.value = fmtVal(Math.max(0, amt - received));
    };
    const syncFromTaxa = () => {
        const amt = parseVal(amountInput);
        const taxa = Math.max(0, parseVal(feeInput));
        receivedInput.value = fmtVal(Math.max(0, amt - taxa));
    };
    receivedInput.oninput = syncFromReceived;
    feeInput.oninput = syncFromTaxa;

    if (!isCard) {
        receivedInput.value = '0,00';
        feeInput.value = '0,00';
    } else if (parseVal(amountInput) > 0 && parseVal(receivedInput) === 0 && feeInput.value.replace(',', '.') === '0.00') {
        receivedInput.value = amountInput.value.replace('.', ',');
    }
}

async function handleReceivedPayment(e) {
    e.preventDefault();
    const form = document.getElementById('receive-payment-form');
    const saleId = parseInt(form.elements.transactionId.value);
    const sale = transactions.find(t => t.id === saleId);
    
    if (!sale) return;

    const valorRecebido = parseFloat(form.elements.paymentAmount?.value.replace(',', '.') || '0');
    if (!valorRecebido || valorRecebido <= 0) {
        showToast('Informe um valor válido para receber!', 'error');
        return;
    }
    if (valorRecebido > sale.amount) {
        showToast('Valor não pode ser maior que o saldo devedor!', 'error');
        return;
    }

    toggleLoading(true);
    try {
        const novoMetodo = form.elements.paymentMethod.value;
        const novasParcelas = novoMetodo === 'Cartão de Crédito' ? parseInt(form.elements.paymentInstallments.value) : 1;
        let received = valorRecebido;
        let fee = 0;
        if (isCardMethod(novoMetodo)) {
            const receivedInput = form.elements.paymentReceived;
            const feeInput = form.elements.paymentFee;
            const feeVal = feeInput ? Math.max(0, parseFloat(feeInput.value.replace(',', '.')) || 0) : 0;
            received = Math.max(0, valorRecebido - feeVal);
            fee = Math.max(0, valorRecebido - received);
        }
        const feePct = valorRecebido > 0 ? ((fee / valorRecebido) * 100) : 0;
        const methodsStr = JSON.stringify([{ method: novoMetodo, amount: valorRecebido, installments: novasParcelas, received, fee, feePct }]);
        const novoSaldo = sale.amount - valorRecebido;
        const isQuitado = novoSaldo <= 0.005;

        if (isQuitado) {
            const { error: updateError } = await supabaseClient
                .from('transacoes')
                .update({ status: 'Pago', valor_total: 0, metodo_pagamento: methodsStr, parcelas: novasParcelas })
                .eq('id', saleId);
            if (updateError) throw updateError;
        } else {
            const { error: updateError } = await supabaseClient
                .from('transacoes')
                .update({ valor_total: parseFloat(novoSaldo.toFixed(2)) })
                .eq('id', saleId);
            if (updateError) throw updateError;
        }

        const { error: insertError } = await supabaseClient
            .from('transacoes')
            .insert([{
                id: Date.now(),
                tipo: 'recebimento',
                cliente_id: sale.customerId || 1,
                valor_total: valorRecebido,
                metodo_pagamento: methodsStr,
                parcelas: novasParcelas,
                status: 'Pago',
                descricao: `Recebimento da venda #${sale.id}${isQuitado ? '' : ' (parcial)'}`,
                data_venda: localISOStringWithOffset()
            }]);
        if (insertError) throw insertError;

        if (isQuitado) {
            sale.status = 'Pago';
            sale.amount = 0;
        } else {
            sale.amount = parseFloat(novoSaldo.toFixed(2));
        }
        cashBalance += valorRecebido;

        transactions.push({
            id: Date.now(),
            type: 'recebimento',
            amount: valorRecebido,
            cost: 0,
            discount: 0,
            description: `Recebimento da venda #${sale.id}${isQuitado ? '' : ' (parcial)'}`,
            date: new Date().getTime(),
            customerId: sale.customerId,
            method: methodsStr,
            status: 'Pago',
            reversed: false,
            items: []
        });

        saveData();
        renderUnpaidSales();
        renderDashboard();
        updateCashBalance();

        showToast(isQuitado ? 'Pagamento recebido com sucesso!' : `Pagamento parcial de ${formatCurrency(valorRecebido)} recebido. Restam ${formatCurrency(novoSaldo)}.`, 'success');
        closeModal('modal-receber-pagamento');

    } catch (error) {
        console.error("Erro ao receber pagamento:", error);
        showToast("Erro ao processar pagamento no banco.", "error");
    } finally {
        toggleLoading(false);
    }
}

// ===================================================================================
// IMPORTAÇÃO DE VENDAS EM LOTE (PLANILHA EXCEL) — GRAVA TUDO NO SUPABASE
// ===================================================================================
const SALES_IMPORT_COLUMNS = {
    data: ['data', 'date', 'data da venda', 'data venda'],
    cliente: ['cliente', 'customer', 'nome do cliente', 'cliente nome'],
    produto: ['produto', 'product', 'codigo de barras', 'codigo barras', 'codigo', 'cod', 'sku', 'id produto', 'produto id'],
    quantidade: ['quantidade', 'qtd', 'quantity', 'qty', 'unidades', 'un'],
    preco: ['preco unitario', 'preco', 'price', 'valor unitario', 'valor'],
    desconto: ['desconto', 'discount'],
    pagamento: ['forma de pagamento', 'pagamento', 'payment', 'metodo', 'metodo de pagamento', 'metodo pagamento'],
    parcelas: ['parcelas', 'parcela', 'installments'],
    status: ['status', 'situacao'],
    observacao: ['observacao', 'obs', 'descricao', 'description', 'nota', 'observacoes']
};

function escapeImportHtml(value) {
    return String(value == null ? '' : value)
        .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

function normalizeImportHeader(value) {
    return String(value == null ? '' : value)
        .normalize('NFD').replace(/[\u0300-\u036f]/g, '')
        .toLowerCase().replace(/\s+/g, ' ').trim();
}

function parseImportDate(value) {
    if (value instanceof Date && !isNaN(value)) {
        return new Date(value.getFullYear(), value.getMonth(), value.getDate(), value.getHours(), value.getMinutes());
    }
    if (typeof value === 'number' && isFinite(value) && value > 0) {
        const d = new Date(Date.UTC(1899, 11, 30) + Math.round(value * 86400000));
        return new Date(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate(), d.getUTCHours(), d.getUTCMinutes());
    }
    const s = String(value == null ? '' : value).trim();
    if (!s) return null;
    let m = s.match(/^(\d{1,2})[\/\-.](\d{1,2})[\/\-.](\d{2,4})(?:[ ,T]+(\d{1,2}):(\d{1,2}))?/);
    if (m) {
        let year = parseInt(m[3], 10);
        if (year < 100) year += 2000;
        const d = new Date(year, parseInt(m[2], 10) - 1, parseInt(m[1], 10), parseInt(m[4] || '0', 10), parseInt(m[5] || '0', 10));
        return isNaN(d) ? null : d;
    }
    m = s.match(/^(\d{4})-(\d{1,2})-(\d{1,2})(?:[T ](\d{1,2}):(\d{1,2}))?/);
    if (m) {
        const d = new Date(parseInt(m[1], 10), parseInt(m[2], 10) - 1, parseInt(m[3], 10), parseInt(m[4] || '0', 10), parseInt(m[5] || '0', 10));
        return isNaN(d) ? null : d;
    }
    const fallback = new Date(s);
    return isNaN(fallback) ? null : fallback;
}

function parseImportNumber(value) {
    if (typeof value === 'number' && isFinite(value)) return value;
    let s = String(value == null ? '' : value).trim();
    if (!s) return null;
    s = s.replace(/[R$\s]/g, '');
    if (s.includes(',')) s = s.replace(/\./g, '').replace(',', '.');
    const n = parseFloat(s);
    return isFinite(n) ? n : null;
}

function normalizeImportStatus(value) {
    const s = normalizeImportHeader(value);
    if (!s) return 'Pago';
    if (['pago', 'paga', 'quitado', 'quitada', 'concluido', 'concluida', 'finalizado', 'finalizada', 'sim'].includes(s)) return 'Pago';
    if (['nao pago', 'fiado', 'pendente', 'em aberto', 'atrasado', 'a prazo', 'parcelado'].includes(s)) return 'Não Pago';
    return null;
}

function normalizeImportPayment(value, status) {
    const s = normalizeImportHeader(value);
    if (!s) return status === 'Não Pago' ? 'A Prazo' : 'Dinheiro';
    if (['dinheiro', 'din', 'cash'].includes(s)) return 'Dinheiro';
    if (s === 'pix') return 'Pix';
    if (['cartao de credito', 'cartao credito', 'credito', 'cred', 'cc', 'visa', 'mastercard'].includes(s)) return 'Cartão de Crédito';
    if (['cartao de debito', 'cartao debito', 'debito', 'deb', 'cd'].includes(s)) return 'Cartão de Débito';
    if (['a prazo', 'fiado', 'prazo', 'parcelado'].includes(s)) return 'A Prazo';
    if (s === 'boleto') return 'Boleto';
    if (s === 'transferencia') return 'Transferência';
    if (s === 'cheque') return 'Cheque';
    return null;
}

function findImportProduct(value) {
    const s = String(value == null ? '' : value).trim();
    if (!s) return null;
    const lower = s.toLowerCase();
    let match = products.find(p => String(p.id) === s);
    if (match) return match;
    match = products.find(p => p.barcode != null && p.barcode !== '' && String(p.barcode).trim() === s);
    if (match) return match;
    match = products.find(p => p.name && p.name.toLowerCase() === lower);
    if (match) return match;
    return products.find(p => p.name && p.name.toLowerCase().includes(lower)) || null;
}

function mapImportColumns(headerRow) {
    const cols = {};
    headerRow.forEach((cell, idx) => {
        const norm = normalizeImportHeader(cell);
        if (!norm) return;
        for (const field in SALES_IMPORT_COLUMNS) {
            if (cols[field] != null) continue;
            if (SALES_IMPORT_COLUMNS[field].includes(norm)) { cols[field] = idx; break; }
        }
    });
    return cols;
}

function downloadSalesTemplate() {
    if (typeof XLSX === 'undefined') { showToast('Biblioteca de planilhas não carregada. Recarregue a página.', 'error'); return; }
    const headers = ['Data', 'Cliente', 'Produto', 'Quantidade', 'Preço Unitário', 'Desconto', 'Forma de Pagamento', 'Parcelas', 'Status', 'Observação'];
    const rows = [
        headers,
        ['15/10/2026', 'Maria Silva', 'Caneta Azul', 2, 5, 0, 'Pix', 1, 'Pago', 'Venda de balcão'],
        ['16/10/2026', 'João Souza', '', 1, 150, 10, 'Cartão de Crédito', 3, 'Não Pago', 'Serviço sem produto cadastrado']
    ];
    const ws = XLSX.utils.aoa_to_sheet(rows);
    ws['!cols'] = headers.map(h => ({ wch: Math.max(h.length + 3, 16) }));
    const wb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(wb, ws, 'Vendas');
    XLSX.writeFile(wb, 'modelo-importacao-vendas.xlsx');
    showToast('Modelo descarregado! Preencha e volte a subir aqui.', 'success');
}

function roundImportMoney(value) {
    return Math.round((Number(value) || 0) * 100) / 100;
}

function parseMaquininhaDate(value) {
    if (value instanceof Date && !isNaN(value)) return value;
    if (typeof value === 'number' && isFinite(value) && value > 0) {
        const d = new Date(Date.UTC(1899, 11, 30) + Math.round(value * 86400000));
        return new Date(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate(), d.getUTCHours(), d.getUTCMinutes());
    }
    const s = String(value == null ? '' : value).trim();
    if (!s) return null;
    const meses = { jan: 0, fev: 1, mar: 2, abr: 3, mai: 4, jun: 5, jul: 6, ago: 7, set: 8, out: 9, nov: 10, dez: 11 };
    const m = s.match(/(\d{1,2})\s+de\s+([a-zç]{3,})\.?\s+(?:de\s+)?(\d{2,4})(?:[ ,T]+(\d{1,2}):(\d{1,2}))?/i);
    if (m) {
        const mon = m[2].toLowerCase().slice(0, 3);
        if (meses[mon] != null) {
            let year = parseInt(m[3], 10);
            if (year < 100) year += 2000;
            const d = new Date(year, meses[mon], parseInt(m[1], 10), parseInt(m[4] || '0', 10), parseInt(m[5] || '0', 10));
            if (!isNaN(d)) return d;
        }
    }
    return parseImportDate(s);
}

function parseMaquininhaPayment(value) {
    const s = normalizeImportHeader(value);
    if (!s) return null;
    if (s.includes('credito')) return 'Cartão de Crédito';
    if (s.includes('debito')) return 'Cartão de Débito';
    if (s.includes('pix')) return 'Pix';
    return normalizeImportPayment(value, 'Pago');
}

function findImportProductBySku(value) {
    const s = String(value == null ? '' : value).trim();
    if (!s) return null;
    let match = products.find(p => p.sku != null && String(p.sku).trim() === s);
    if (match) return match;
    const num = parseFloat(s.replace(',', '.'));
    if (isFinite(num)) {
        match = products.find(p => p.sku != null && Number(p.sku) === num);
        if (match) return match;
    }
    return findImportProduct(s);
}

function maquininhaGroupKey(date) {
    const pad = (n) => String(n).padStart(2, '0');
    return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

function formatImportDateTime(date) {
    return date.toLocaleString('pt-BR', { day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit' });
}

function renderImportPreview(groups, errors) {
    const previewDiv = document.getElementById('import-preview');
    const table = document.getElementById('preview-table');
    const logDiv = document.getElementById('import-log');
    const submitBtn = document.getElementById('import-sales-submit');
    if (!previewDiv || !table) return;

    const total = groups.reduce((sum, g) => sum + g.total, 0);
    const setTxt = (id, txt) => { const el = document.getElementById(id); if (el) el.textContent = txt; };
    setTxt('preview-valid-count', groups.length);
    setTxt('preview-error-count', errors.length);
    setTxt('preview-total-amount', formatCurrency(total));
    previewDiv.classList.toggle('hidden', groups.length === 0);

    table.innerHTML = `
        <thead class="bg-[var(--bg-tertiary)] sticky top-0">
            <tr class="text-left uppercase text-[10px] text-[var(--text-secondary)]">
                <th class="p-1.5">Data</th><th class="p-1.5">Pagamento</th><th class="p-1.5">Itens</th>
                <th class="p-1.5 text-right">Qtd</th><th class="p-1.5 text-right">Valor</th><th class="p-1.5 text-right">Taxa</th>
            </tr>
        </thead>
        <tbody>${groups.map(g => {
            const qty = g.items.reduce((s, it) => s + it.quantity, 0);
            const names = g.items.map(it => it.product.name).join(', ');
            return `<tr class="border-t">
                <td class="p-1.5 whitespace-nowrap">${escapeImportHtml(formatImportDateTime(g.date))}</td>
                <td class="p-1.5 whitespace-nowrap">${escapeImportHtml(g.method)}</td>
                <td class="p-1.5">${escapeImportHtml(names)}</td>
                <td class="p-1.5 text-right">${qty}</td>
                <td class="p-1.5 text-right whitespace-nowrap">${formatCurrency(g.total)}</td>
                <td class="p-1.5 text-right whitespace-nowrap">${formatCurrency(g.fee)}</td>
            </tr>`;
        }).join('')}
        </tbody>`;

    if (groups.length > 15) {
        table.innerHTML += `<tfoot><tr><td colspan="6" class="p-1.5 text-center text-[var(--text-tertiary)]">${groups.length} venda(s) listada(s) abaixo.</td></tr></tfoot>`;
    }

    if (logDiv) {
        const parts = [];
        errors.slice(0, 50).forEach(err => parts.push(`<p class="text-red-500">Linha ${err.line}: ${err.messages.map(escapeImportHtml).join('; ')}</p>`));
        if (errors.length > 50) parts.push(`<p class="text-red-400">... e mais ${errors.length - 50} linha(s) com erro.</p>`);
        if (groups.length > 0) parts.push(`<p class="text-green-600 font-medium">${groups.length} venda(s) pronta(s) para gravar no banco. Clique em Importar.</p>`);
        logDiv.innerHTML = parts.join('');
    }
    if (submitBtn) submitBtn.disabled = groups.length === 0;
}

function resetSalesImportModal() {
    pendingImportSales = null;
    const input = document.getElementById('xlsx-file-input');
    if (input) input.value = '';
    const fileNameSpan = document.getElementById('selected-file-name');
    if (fileNameSpan) fileNameSpan.textContent = '';
    const previewDiv = document.getElementById('import-preview');
    if (previewDiv) previewDiv.classList.add('hidden');
    const logDiv = document.getElementById('import-log');
    if (logDiv) logDiv.innerHTML = '';
    const submitBtn = document.getElementById('import-sales-submit');
    if (submitBtn) submitBtn.disabled = true;
    ['preview-valid-count', 'preview-error-count'].forEach(id => {
        const el = document.getElementById(id);
        if (el) el.textContent = '0';
    });
    const totalEl = document.getElementById('preview-total-amount');
    if (totalEl) totalEl.textContent = formatCurrency(0);
}

function openMaquininhaImportModal() {
    resetSalesImportModal();
    const sel = document.getElementById('import-customer-select');
    if (sel) {
        sel.innerHTML = '';
        customers.slice().sort((a, b) => (a.name || '').localeCompare(b.name || '')).forEach(c => {
            const opt = document.createElement('option');
            opt.value = c.id;
            opt.textContent = c.name;
            sel.appendChild(opt);
        });
        const balcao = customers.find(c => c.name && c.name.toLowerCase() === 'cliente balcão');
        if (balcao) sel.value = String(balcao.id);
        else if (customers.length > 0) sel.value = String(customers[0].id);
    }
    openModal('modal-importar-vendas');
}

async function handleSalesFilePreview(e) {
    const file = e.target.files[0];
    const logDiv = document.getElementById('import-log');
    const previewDiv = document.getElementById('import-preview');
    const fileNameSpan = document.getElementById('selected-file-name');
    const submitBtn = document.getElementById('import-sales-submit');
    pendingImportSales = null;
    if (previewDiv) previewDiv.classList.add('hidden');
    if (logDiv) logDiv.innerHTML = '';
    if (submitBtn) submitBtn.disabled = true;
    if (fileNameSpan) fileNameSpan.textContent = '';
    if (!file) return;

    if (typeof XLSX === 'undefined') {
        showToast('Biblioteca de leitura de planilhas não carregada. Recarregue a página.', 'error');
        return;
    }
    if (fileNameSpan) fileNameSpan.textContent = file.name;

    try {
        const buffer = await file.arrayBuffer();
        const wb = XLSX.read(new Uint8Array(buffer), { type: 'array', cellDates: true });
        const ws = wb.Sheets[wb.SheetNames[0]];
        if (!ws) throw new Error('A folha está vazia.');
        const rows = XLSX.utils.sheet_to_json(ws, { header: 1, raw: true, defval: '' });
        if (!rows || rows.length === 0) throw new Error('A folha está vazia.');

        let headerIdx = rows.findIndex(r => normalizeImportHeader(r[0]) === 'data');
        if (headerIdx === -1) headerIdx = rows.findIndex(r => r.some(c => normalizeImportHeader(c) === 'sku'));
        if (headerIdx === -1) headerIdx = 0;

        const COL = { data: 0, pagamento: 3, quantidade: 4, sku: 6, desconto: 8, preco: 9, taxa: 10 };
        const groupsMap = new Map();
        const errors = [];
        let lastDate = null;
        let lastMethod = null;

        for (let i = headerIdx + 1; i < rows.length; i++) {
            const row = rows[i] || [];
            const lineNum = i + 1;
            if (row.every(c => String(c == null ? '' : c).trim() === '')) continue;
            const rowErrors = [];

            const parsedDate = parseMaquininhaDate(row[COL.data]);
            if (parsedDate) lastDate = parsedDate;
            const date = parsedDate || lastDate;
            if (!date) rowErrors.push('Data inválida');

            const parsedMethod = parseMaquininhaPayment(row[COL.pagamento]);
            if (parsedMethod) lastMethod = parsedMethod;
            const method = parsedMethod || lastMethod;
            if (!method) rowErrors.push('Forma de pagamento desconhecida');

            let quantity = parseImportNumber(row[COL.quantidade]);
            if (quantity == null) quantity = 1;
            if (quantity <= 0) rowErrors.push('Quantidade deve ser maior que 0');

            const skuRaw = row[COL.sku] == null ? '' : String(row[COL.sku]).trim();
            const product = findImportProductBySku(skuRaw);
            if (!product) rowErrors.push(skuRaw ? `SKU "${skuRaw}" não encontrado` : 'SKU vazio');

            const discountRaw = parseImportNumber(row[COL.desconto]);
            const discount = discountRaw == null ? 0 : discountRaw;
            if (discount < 0) rowErrors.push('Desconto inválido');

            const lineTotal = parseImportNumber(row[COL.preco]);
            if (lineTotal == null || lineTotal < 0) rowErrors.push('Preço inválido');

            const taxaRaw = parseImportNumber(row[COL.taxa]);
            const fee = taxaRaw == null ? 0 : taxaRaw;
            if (fee < 0) rowErrors.push('Taxa inválida');

            if (rowErrors.length > 0) { errors.push({ line: lineNum, messages: rowErrors }); continue; }

            const gross = roundImportMoney(lineTotal + discount);
            const unitPrice = gross / quantity;

            const key = `${maquininhaGroupKey(date)}|${method}`;
            let group = groupsMap.get(key);
            if (!group) {
                group = { date, method, items: [], total: 0, fee: 0, discount: 0, cost: 0 };
                groupsMap.set(key, group);
            }
            group.items.push({ product, quantity, unitPrice, lineDiscount: discount, lineTotal: roundImportMoney(lineTotal) });
            group.total = roundImportMoney(group.total + lineTotal);
            group.fee = roundImportMoney(group.fee + fee);
            group.discount = roundImportMoney(group.discount + discount);
            group.cost = roundImportMoney(group.cost + (product.cost || 0) * quantity);
        }

        const groups = [...groupsMap.values()];
        pendingImportSales = { fileName: file.name, groups, errors };
        renderImportPreview(groups, errors);
        if (groups.length === 0 && errors.length > 0) showToast('Nenhuma venda válida. Verifique os erros.', 'error');
    } catch (error) {
        console.error('Erro ao ler planilha:', error);
        pendingImportSales = null;
        if (logDiv) logDiv.innerHTML = `<p class="text-red-500">Erro ao ler o ficheiro: ${escapeImportHtml(error.message)}</p>`;
        showToast('Não foi possível ler a planilha.', 'error');
    }
}

function handleImportSales(e) {
    if (e) e.preventDefault();
    if (!pendingImportSales || pendingImportSales.groups.length === 0) {
        showToast('Selecione uma planilha com vendas válidas primeiro.', 'error');
        return;
    }
    const sel = document.getElementById('import-customer-select');
    if (!sel || !sel.value) {
        showToast('Selecione um cliente antes de importar.', 'error');
        return;
    }
    const customerId = parseInt(sel.value, 10);
    const customer = customers.find(c => c.id === customerId);
    const n = pendingImportSales.groups.length;
    const total = pendingImportSales.groups.reduce((s, g) => s + g.total, 0);
    openConfirmationModal(
        'Importar vendas da maquininha?',
        `Serão gravadas ${n} venda(s) no banco de dados (nuvem), somando ${formatCurrency(total)}, para o cliente "${customer ? customer.name : 'selecionado'}". O saldo do caixa não será alterado.`,
        importSalesBatch
    );
}

async function importSalesBatch() {
    if (!pendingImportSales || pendingImportSales.groups.length === 0) return;
    const sel = document.getElementById('import-customer-select');
    const customerId = sel && sel.value ? parseInt(sel.value, 10) : 1;
    const batch = pendingImportSales;
    toggleLoading(true);
    const logDiv = document.getElementById('import-log');
    try {
        const usedIds = new Set(transactions.map(t => t.id));
        let baseId = Date.now();
        const nextId = () => {
            let id;
            do { id = ++baseId; } while (usedIds.has(id));
            usedIds.add(id);
            return id;
        };

        const transacoesRows = [];
        const itensRows = [];

        batch.groups.forEach(group => {
            const transacaoId = nextId();
            const valor = roundImportMoney(group.total);
            const fee = roundImportMoney(group.fee);
            const received = roundImportMoney(Math.max(0, valor - fee));
            const feePct = valor > 0 ? (fee / valor) * 100 : 0;

            const methodsStr = JSON.stringify([{ method: group.method, amount: valor, installments: 1, received, fee, feePct }]);
            const descricaoItems = group.items.map(it => ({
                id: it.product.id, name: it.product.name, price: roundImportMoney(it.unitPrice),
                quantity: it.quantity, cost: it.product.cost || 0,
                discount: { type: 'fixed', value: roundImportMoney(it.lineDiscount) }
            }));
            const custoTotal = roundImportMoney(group.cost + fee);
            const modes = [...new Set(group.items.map(it => it.product.modoCalculo || 'grafica'))];
            const modoCalculo = modes.length === 1 ? modes[0] : 'misto';

            transacoesRows.push({
                id: transacaoId,
                tipo: 'venda',
                cliente_id: customerId,
                valor_total: valor,
                custo_total: custoTotal,
                desconto_geral: 0,
                descricao: JSON.stringify(descricaoItems),
                metodo_pagamento: methodsStr,
                parcelas: 1,
                status: 'Pago',
                data_venda: localISOStringWithOffset(group.date),
                modo_calculo: modoCalculo
            });

            group.items.forEach(it => {
                itensRows.push({
                    transacao_id: transacaoId,
                    produto_id: it.product.id,
                    quantidade: it.quantity,
                    preco_unitario: roundImportMoney(it.unitPrice),
                    desconto_item: roundImportMoney(it.lineDiscount)
                });
            });
        });

        const CHUNK = 50;
        let inserted = 0;
        for (let i = 0; i < transacoesRows.length; i += CHUNK) {
            const chunk = transacoesRows.slice(i, i + CHUNK);
            const { error } = await supabaseClient.from('transacoes').insert(chunk);
            if (error) throw new Error(`Falha ao gravar vendas (lote ${Math.floor(i / CHUNK) + 1}): ${error.message}`);
            inserted += chunk.length;
        }
        for (let i = 0; i < itensRows.length; i += CHUNK) {
            const chunk = itensRows.slice(i, i + CHUNK);
            const { error } = await supabaseClient.from('itens_transacao').insert(chunk);
            if (error) throw new Error(`Falha ao gravar itens da venda (lote ${Math.floor(i / CHUNK) + 1}): ${error.message}`);
        }

        await loadDataFromSupabase();
        renderDashboard();
        updateCashBalance();
        try { renderUnpaidSales(); } catch (e) { /* ok se não existir na view atual */ }

        showToast(`${inserted} venda(s) importada(s) com sucesso para a nuvem!`, 'success');
        resetSalesImportModal();
        closeModal('modal-importar-vendas');
    } catch (error) {
        console.error('Erro ao importar vendas:', error);
        if (logDiv) logDiv.innerHTML += `<p class="text-red-500">Erro: ${escapeImportHtml(error.message)}</p>`;
        showToast('Erro ao gravar vendas no banco. Verifique o log.', 'error');
        try { await loadDataFromSupabase(); renderDashboard(); } catch (e) { /* ignore */ }
    } finally {
        toggleLoading(false);
    }
}

function openSaleDetailsModal(transactionId) {
    const sale = transactions.find(t => t.id === transactionId);
    if (!sale) {
        showToast("Venda não encontrada.", "error");
        return;
    }
    currentSaleDetails = sale;

    const contentDiv = document.getElementById('sale-details-content');
    if (!contentDiv) {
        console.error("Elemento 'sale-details-content' não foi encontrado no modal.");
        return;
    }

    let itemsHtml = `
        <table class="w-full text-sm my-4">
            <thead>
                <tr class="border-b">
                    <th class="text-left p-1">Item</th>
                    <th class="text-center p-1">Qtd.</th>
                    <th class="text-right p-1">Preço Unit.</th>
                    <th class="text-right p-1">Total</th>
                </tr>
            </thead>
            <tbody>
    `;
    sale.items.forEach(item => {
        const prod = products.find(p => p.name.toLowerCase() === item.name.toLowerCase());
        const bd = prod ? prod.budgetData : null;
        let budgetInfo = '';
        if (bd && bd.materiais && bd.materiais.length > 0) {
            budgetInfo += `<div class="mt-1 pt-1 border-t border-dashed text-xs text-[var(--text-secondary)] internal-only">`;
            budgetInfo += bd.materiais.map(m => `<div class="ml-1">- ${m.name}: ${formatCurrency(m.unitCost)}/un</div>`).join('');
            const isMpSale = bd.taxa && bd.taxa > 0;
            if (isMpSale) {
                const rec = bd.valorRecebido || bd.precoFinal;
                budgetInfo += `<div class="mt-1"><span>Custo Un.: ${formatCurrency(prod.cost)} | Venda: ${formatCurrency(bd.precoFinal)} | Recebido: ${formatCurrency(rec)}</span></div>`;
            } else {
                budgetInfo += `<div class="mt-1"><span>Custo Un.: ${formatCurrency(prod.cost)} | Venda Un.: ${formatCurrency(prod.price)}</span></div>`;
            }
            budgetInfo += `</div>`;
        }
        itemsHtml += `
            <tr>
                <td class="p-1">${item.name}${budgetInfo}</td>
                <td class="p-2 text-center">${item.quantity}</td>
                <td class="p-2 text-right">${formatCurrency(item.price)}</td>
                <td class="p-2 text-right">${formatCurrency(item.price * item.quantity)}</td>
            </tr>
        `;
    });
    itemsHtml += '</tbody></table>';

    const subtotal = sale.items.reduce((sum, item) => sum + (item.price * item.quantity), 0);
    const profit = sale.amount - sale.cost;
    const discountValue = subtotal - sale.amount;

    contentDiv.innerHTML = `
        <div class="space-y-2 text-sm mb-4">
            <p><strong>ID da Venda:</strong> ${sale.id}</p>
            <p><strong>Data:</strong> ${new Date(sale.date).toLocaleString('pt-BR')}</p>
            <p><strong>Cliente:</strong> ${customers.find(c => c.id == sale.customerId)?.name || 'Não identificado'}</p>
        </div>
        ${itemsHtml}
        <div class="space-y-1 text-sm border-t pt-2">
            <div class="flex justify-between">
                <span>Subtotal:</span>
                <span>${formatCurrency(subtotal)}</span>
            </div>
            <div class="flex justify-between text-red-600">
                <span>Descontos:</span>
                <span>-${formatCurrency(discountValue)}</span>
            </div>
                <div class="border-t pt-2 mt-2 space-y-1 text-sm">
                    <p class="font-semibold mb-1">Pagamento:</p>
                    ${(() => {
                        const methods = parsePaymentMethods(sale.method);
                        let html = '';
                        methods.forEach(m => {
                            const label = isCardMethod(m.method) && m.method === 'Cartão de Crédito' ? 'Cartão de Crédito' + (m.installments > 1 ? ` (${m.installments}x)` : '') : m.method;
                            const value = methods.length > 1 ? m.amount : sale.amount;
                            html += `<div class="flex justify-between"><span>${label}:</span><span>${formatCurrency(value)}</span></div>`;
                            if (isCardMethod(m.method) && m.received !== undefined && m.received !== null && m.received < value) {
                                const feePct = m.feePct || (((value - m.received) / value) * 100).toFixed(1);
                                html += `<div class="flex justify-between text-xs text-[var(--text-secondary)] pl-4"><span>Taxa máquina (${feePct}%):</span><span class="text-red-500">-${formatCurrency(value - m.received)}</span></div>`;
                                html += `<div class="flex justify-between text-xs text-green-600 pl-4"><span>Líquido recebido:</span><span>${formatCurrency(m.received)}</span></div>`;
                            }
                        });
                        if (methods.length === 0) {
                            const methodName = sale.method || 'N/A';
                            html += `<div class="flex justify-between"><span>${methodName}:</span><span class="font-semibold">${formatCurrency(sale.amount)}</span></div>`;
                        }
                        return html;
                    })()}
                </div>
                <div class="flex justify-between font-bold text-lg border-t pt-2 mt-2">
                    <span>TOTAL PAGO:</span>
                    <span>${formatCurrency(sale.amount)}</span>
                </div>
                <div class="mt-4 pt-4 border-t border-[var(--border-color)] space-y-1 text-sm internal-only">
                <div class="flex justify-between">
                    <span>Custo Total:</span>
                    <span class="text-red-600">-${formatCurrency(sale.cost)}</span>
                </div>
                <div class="flex justify-between font-bold">
                    <span>Lucro Líquido:</span>
                    <span class="text-green-600">${formatCurrency(profit)}</span>
                </div>
            </div>
        </div>
    `;

    const receiptDiv = document.getElementById('customer-receipt-content');
    const logoImg = localStorage.getItem('companyLogo');
    const methods = parsePaymentMethods(sale.method);
    const methodStr = methods.map(m => m.method).join('\n') || (sale.method || 'N/A');

    receiptDiv.innerHTML = `
        <div class="receipt-image" id="receipt-capture">
            <div class="header">
                ${logoImg ? `<img src="${logoImg}" style="max-width:120px;max-height:60px;margin:0 auto 8px;display:block;">` : ''}
                <h2>COMPROVANTE DE VENDA</h2>
                <p>${new Date(sale.date).toLocaleString('pt-BR')}</p>
                <p>#${sale.id}</p>
            </div>
            <div class="divider"></div>
            <p style="margin:4px 0;"><strong>Cliente:</strong> ${customers.find(c => c.id == sale.customerId)?.name || 'Não identificado'}</p>
            <div class="divider"></div>
            <table>
                <thead>
                    <tr><th style="width:50%">Item</th><th style="text-align:center">Qtd</th><th style="text-align:right">Valor</th></tr>
                </thead>
                <tbody>
                    ${sale.items.map(item => `
                        <tr>
                            <td>${item.name}</td>
                            <td style="text-align:center">${item.quantity}</td>
                            <td style="text-align:right">${formatCurrency(item.price * item.quantity)}</td>
                        </tr>
                    `).join('')}
                </tbody>
            </table>
            <div class="divider"></div>
            <div style="display:flex;justify-content:space-between;font-size:12px;">
                <span>Subtotal:</span><span>${formatCurrency(subtotal)}</span>
            </div>
            ${discountValue > 0 ? `<div style="display:flex;justify-content:space-between;font-size:12px;color:#dc2626;">
                <span>Descontos:</span><span>-${formatCurrency(discountValue)}</span>
            </div>` : ''}
            <div class="divider"></div>
            <div style="display:flex;justify-content:space-between;font-size:14px;font-weight:bold;">
                <span>TOTAL:</span><span>${formatCurrency(sale.amount)}</span>
            </div>
            <div class="footer">
                Obrigado pela preferência!<br>
                MOLDART 3D
            </div>
        </div>
    `;

    openModal('modal-venda-detalhes');
}

function openCustomerDetailsModal(customerId) {
    const customer = customers.find(c => c.id == customerId);
    if (!customer) { showToast("Cliente não encontrado.", "error"); return; }
    document.getElementById('modal-cliente-detalhes').dataset.customerId = customerId;
    document.getElementById('details-customer-name').textContent = customer.name;
    const customerSales = transactions.filter(t => t.customerId == customerId);
    const listContainer = document.getElementById('details-customer-sales-list');
    renderTransactionList(listContainer, customerSales);
    openModal('modal-cliente-detalhes');
}

function populateMonthYearSelectors() {
    const monthSelect = document.getElementById('report-month-select');
    const yearSelect = document.getElementById('report-year-select');
    if (!monthSelect || !yearSelect) return;
    
    if (monthSelect.options.length === 0) {
        const monthNames = ["Janeiro", "Fevereiro", "Março", "Abril", "Maio", "Junho", "Julho", "Agosto", "Setembro", "Outubro", "Novembro", "Dezembro"];
        monthSelect.innerHTML = monthNames.map((m, i) => `<option value="${i}">${m}</option>`).join('');
    }
    if (yearSelect.options.length === 0) {
        const currentYear = new Date().getFullYear();
        for (let y = currentYear; y >= 2020; y--) {
            yearSelect.innerHTML += `<option value="${y}">${y}</option>`;
        }
    }
    const now = new Date();
    monthSelect.value = now.getMonth();
    yearSelect.value = now.getFullYear();
}

function renderTransactionList(container, transactionList, serviceList, productList) {
    if (!container) return;
    container.innerHTML = '';
    const serviceTrans = serviceList || [];
    const productTrans = productList || [];
    if (transactionList.length === 0 && serviceTrans.length === 0 && productTrans.length === 0) {
        container.innerHTML = `<p class="text-center text-gray-500 mt-4">Nenhuma transação encontrada para este período.</p>`;
        return;
    }
    const listEffectiveAmount = (s) => {
        if (s.type !== 'venda') return s.amount;
        const recebimentos = transactions.filter(r =>
            r.type === 'recebimento' && r.description && r.description.includes(`#${s.id}`)
        );
        const totalRecebido = recebimentos.reduce((sum, r) => sum + r.amount, 0);
        return s.amount + totalRecebido;
    };
    [...transactionList].reverse().forEach(t => {
        let color = '', icon = 'fa-question-circle', profitHtml = '', actionsHtml = '', paymentInfo = '', rowClass = '', discountHtml = '';
        let displayAmount = t.amount;
        if (t.type === 'venda') {
            displayAmount = listEffectiveAmount(t);
            icon = 'fa-shopping-cart';
            const profit = displayAmount - (t.cost || 0);
            profitHtml = `<span class="text-xs ${profit >= 0 ? 'text-green-500' : 'text-red-500'}">Lucro: ${formatCurrency(profit)}</span>`;

            if (t.discount > 0) {
                discountHtml = `<div class="text-xs text-red-500">Desconto: ${formatCurrency(t.discount)}</div>`;
            }

            actionsHtml = `<button data-id="${t.id}" class="open-sale-details-btn text-xs text-blue-600 hover:underline mr-2">Detalhes</button>`;
            if (t.reversed) {
                actionsHtml += `<span class="text-xs text-gray-400 mr-2">Estornada</span>`;
            }
            actionsHtml += `<button data-id="${t.id}" class="edit-sale-btn text-xs text-purple-600 hover:underline mr-2">Editar</button>`;
            actionsHtml += `<button data-id="${t.id}" class="delete-sale-btn text-xs text-red-600 hover:underline">Excluir</button>`;
            if (t.status === 'Não Pago') {
                paymentInfo = ` &middot; <span class="font-bold">NÃO PAGO</span>`;
                rowClass = 'bg-red-50 text-red-800';
                color = 'text-red-600';
            } else {
                color = 'text-[var(--secondary-600)]';
                if (t.method) {
                    const methodDisplay = formatPaymentMethods(t.method, t.installments);
                    let badgeClass = '';
                    const methods = parsePaymentMethods(t.method);
                    const firstMethod = methods.length > 0 ? methods[0].method : (t.method || '');
                    switch (firstMethod) {
                        case 'Dinheiro': badgeClass = 'badge-dinheiro'; break;
                        case 'Pix': badgeClass = 'badge-pix'; break;
                        case 'Cartão de Crédito': badgeClass = 'badge-credito'; break;
                        case 'Cartão de Débito': badgeClass = 'badge-debito'; break;
                    }
                    paymentInfo = `<span class="payment-badge ${badgeClass}">${methodDisplay}</span>`;
                }
            }
        }
        if (t.type === 'entrada' || t.type === 'recebimento') { color = 'text-blue-600'; icon = 'fa-arrow-down'; }
        if (t.type === 'saida') { color = 'text-red-600'; icon = 'fa-arrow-up'; }
        if (t.type === 'estorno') { color = 'text-yellow-600'; icon = 'fa-undo'; }
        container.innerHTML += `<div class="flex justify-between items-center p-2 border-b border-[var(--border-color)] ${rowClass}"><div class="flex items-center gap-3"><i class="fas ${icon} ${color}"></i><div><p class="font-semibold capitalize">${t.description}</p><p class="text-sm flex items-center">${new Date(t.date).toLocaleString('pt-BR')}${paymentInfo}</p></div></div><div class="text-right"><div><p class="font-bold ${color}">${formatCurrency(displayAmount)}</p>${profitHtml}${discountHtml}</div><div class="mt-1">${actionsHtml}</div></div></div>`;
    });
    [...serviceTrans].reverse().forEach(st => {
        const received = parseFloat(st.received) || 0;
        const profit = getServiceProfit(st);
        const costTotal = getServiceCostTotal(st);
        const svc = services.find(s => s.id === st.serviceId);
        const serviceName = svc ? svc.name : (st.description || 'Serviço');
        const profitHtml = `<span class="text-xs ${profit >= 0 ? 'text-green-500' : 'text-red-500'}">Lucro: ${formatCurrency(profit)}</span>`;
        const costHtml = costTotal > 0 ? `<span class="text-xs text-gray-500">Custos: ${formatCurrency(costTotal)}</span>` : '';
        container.innerHTML += `<div class="flex justify-between items-center p-2 border-b border-[var(--border-color)]"><div class="flex items-center gap-3"><i class="fas fa-briefcase text-teal-600"></i><div><p class="font-semibold">${serviceName}${st.description && st.description !== serviceName ? ' - ' + st.description : ''}</p><p class="text-sm flex items-center">${new Date(st.date).toLocaleString('pt-BR')} &middot; <span class="text-teal-600 ml-1">SERVIÇO</span></p></div></div><div class="text-right"><div><p class="font-bold text-teal-600">${formatCurrency(received)}</p>${profitHtml}</div><div class="mt-1 text-xs">${costHtml}</div></div></div>`;
    });
    [...productTrans].reverse().forEach(pt => {
        const valor = parseFloat(pt.valor) || 0;
        const lucro = parseFloat(pt.lucro) || 0;
        const prod = resaleProducts.find(p => p.id === pt.productId);
        const prodName = prod ? prod.name : 'Produto Excluído';
        const purchaseDateStr = prod && prod.purchaseDate ? new Date(prod.purchaseDate + 'T00:00:00').toLocaleDateString('pt-BR') : '';
        const profitHtml = `<span class="text-xs ${lucro >= 0 ? 'text-green-500' : 'text-red-500'}">Lucro: ${formatCurrency(lucro)}</span>`;
        container.innerHTML += `<div class="flex justify-between items-center p-2 border-b border-[var(--border-color)]"><div class="flex items-center gap-3"><i class="fas fa-box text-blue-600"></i><div><p class="font-semibold">${prodName}${pt.description ? ' - ' + pt.description : ''}</p><p class="text-sm flex items-center">${new Date(pt.date).toLocaleString('pt-BR')} &middot; <span class="text-blue-600 ml-1">REVENDA</span>${purchaseDateStr ? ' &middot; <span class="text-xs text-gray-500 ml-1">Compra: ' + purchaseDateStr + '</span>' : ''}</p></div></div><div class="text-right"><div><p class="font-bold text-blue-600">${formatCurrency(valor)}</p>${profitHtml}</div></div></div>`;
    });
}

function renderCategoryFilters() {
    const container = document.getElementById('category-filters');
    if (!container) return;
    container.innerHTML = `<button data-category-id="all" class="category-filter-btn active px-3 py-1 text-sm border rounded-full border-[var(--border-color)]">Todas</button>`;
    categories.forEach(cat => {
        container.innerHTML += `<button data-category-id="${cat.id}" class="category-filter-btn px-3 py-1 text-sm border rounded-full border-[var(--border-color)]">${cat.name}</button>`;
    });
}

function renderCategoriesManagement() {
    const list = document.getElementById('categories-list');
    if (!list) return;
    list.innerHTML = '';
    categories.forEach(cat => {
        const productCount = products.filter(p => p.categoryId === cat.id).length;
        list.innerHTML += `<div class="flex justify-between items-center p-2 border-b border-[var(--border-color)]"><p>${cat.name} <span class="text-sm text-[var(--text-secondary)]">(${productCount} produtos)</span></p><div><button data-id="${cat.id}" class="edit-category-btn text-blue-500 hover:text-blue-700 p-1"><i class="fas fa-edit"></i></button><button data-id="${cat.id}" class="delete-category-btn text-red-500 hover:text-red-700 p-1 ${cat.id === 1 ? 'hidden' : ''}"><i class="fas fa-trash"></i></button></div></div>`;
    });
}

function populateCategoryDropdowns() {
    const addSelect = document.getElementById('add-product-category');
    const editSelect = document.getElementById('edit-product-category');
    if (!addSelect || !editSelect) return;
    addSelect.innerHTML = '';
    editSelect.innerHTML = '';
    categories.forEach(cat => {
        addSelect.innerHTML += `<option value="${cat.id}">${cat.name}</option>`;
        editSelect.innerHTML += `<option value="${cat.id}">${cat.name}</option>`;
    });
}

function addCategory(name) {
    if (!name.trim()) { showToast('O nome da categoria não pode estar vazio.', 'error'); return; }
    if (categories.some(c => c.name.toLowerCase() === name.toLowerCase())) { showToast('Categoria já existe.', 'error'); return; }
    categories.push({ id: Date.now(), name });
    renderCategoriesManagement();
    renderCategoryFilters();
    showToast('Categoria adicionada!', 'success');
    saveData();
}

function openEditCategoryModal(categoryId) {
    const category = categories.find(c => c.id === categoryId); if (!category) return;
    const form = document.getElementById('edit-category-form');
    form.elements.categoryId.value = category.id;
    form.elements.categoryName.value = category.name;
    openModal('modal-edit-categoria');
}

async function handleEditCategory(e) {
    e.preventDefault();
    const form = e.target;
    const categoryId = parseInt(form.elements.categoryId.value);
    const newName = form.elements.categoryName.value;

    toggleLoading(true);
    try {
        const { error } = await supabaseClient
            .from('categorias')
            .update({ nome: newName })
            .eq('id', categoryId);
        
        if (error) throw error;
        
        showToast('Categoria atualizada na nuvem!', 'success');
        closeModal('modal-edit-categoria');
        await loadDataFromSupabase(); 
    } catch (error) {
        console.error("Erro ao editar categoria:", error);
        showToast("Erro ao atualizar categoria.", "error");
    } finally {
        toggleLoading(false);
    }
}

function exportAllData() {
    const allData = {
        products, customers, transactions, cashBalance, rawMaterials, categories,
        machines, supplyCatalog, filamentCatalog, savedBudgets, rascunhos,
        serviceCategories, services, serviceTransactions,
        productCategories, resaleProducts, productTransactions,
        theme: document.documentElement.getAttribute('data-theme'),
        backupDate: new Date().toISOString()
    };
    const dataStr = JSON.stringify(allData, null, 2);
    const dataBlob = new Blob([dataStr], { type: 'application/json' });
    const url = URL.createObjectURL(dataBlob); const a = document.createElement('a');
    a.href = url; a.download = `backup-sistema-papelaria-${new Date().toISOString().slice(0, 10)}.json`;
    document.body.appendChild(a); a.click(); document.body.removeChild(a);
    URL.revokeObjectURL(url); showToast("Backup exportado com sucesso!", "success");
}

async function importAllData(event) {
    const file = event.target.files[0]; 
    if (!file) return;
    
    const reader = new FileReader();
    reader.onload = async function(e) {
        try {
            const importedData = JSON.parse(e.target.result);
            
            openConfirmationModal('Migrar para a Nuvem?', 'Isto pegará todos os dados do seu backup e enviará para o banco de dados online. Deseja continuar?', async () => {
                toggleLoading(true);
                
                try {
                    let cats = (importedData.categories || []).map(c => ({ id: c.id, nome: c.name }));
                    if (!cats.some(c => c.id === 1)) cats.push({ id: 1, nome: 'Sem Categoria' });
                    await supabaseClient.from('categorias').upsert(cats);

                    let clis = (importedData.customers || []).map(c => ({ id: c.id, nome: c.name, contato: c.contact || '' }));
                    if (!clis.some(c => c.id === 1)) clis.push({ id: 1, nome: 'Cliente Balcão', contato: '' });
                    await supabaseClient.from('clientes').upsert(clis);

                    if (importedData.products && importedData.products.length > 0) {
                        const prods = importedData.products.map(p => ({
                            id: p.id, nome: p.name, preco: p.price, custo: p.cost || 0,
                            categoria_id: p.categoryId || 1, codigo_barras: p.barcode || null
                        }));
                        await supabaseClient.from('produtos').upsert(prods);
                    }

                    if (importedData.rawMaterials && importedData.rawMaterials.length > 0) {
                        const ins = importedData.rawMaterials.map(r => ({
                            id: r.id, nome: r.name, fornecedor: r.supplier || '', estoque: r.stock,
                            unidade: r.unit, custo_total: r.totalCost, data_recebimento: r.receiptDate || null
                        }));
                        await supabaseClient.from('insumos').upsert(ins);
                    }

                    if (importedData.transactions && importedData.transactions.length > 0) {
                        const transacoes = [];
                        const itens = [];
                        
                        importedData.transactions.forEach(t => {
                            const descricaoItens = (t.items && t.items.length > 0)
                                ? JSON.stringify(t.items.map(item => ({
                                    id: item.id, name: item.name, price: item.price,
                                    quantity: item.quantity, cost: item.cost,
                                    discount: item.discount || { type: 'fixed', value: 0 }
                                  })))
                                : null;

                            transacoes.push({
                                id: t.id, tipo: t.type,
                                cliente_id: t.customerId || 1,
                                valor_total: t.amount, custo_total: t.cost || 0, desconto_geral: t.discount || 0,
                                descricao: t.type === 'venda' ? descricaoItens : t.description || null,
                                metodo_pagamento: t.method || null, parcelas: t.installments || 1, status: t.status || 'Pago',
                                data_venda: localISOStringWithOffset(new Date(t.date))
                            });
                            
                            if (t.items && t.items.length > 0) {
                                t.items.forEach(item => {
                                    itens.push({
                                        transacao_id: t.id, produto_id: item.id, quantidade: item.quantity, preco_unitario: item.price,
                                        desconto_item: item.discount ? (item.discount.type === 'fixed' ? item.discount.value : (item.price * item.quantity * item.discount.value / 100)) : 0
                                    });
                                });
                            }
                        });
                        
                        await supabaseClient.from('transacoes').upsert(transacoes);
                        if (itens.length > 0) await supabaseClient.from('itens_transacao').upsert(itens);
                    }

                    if (importedData.cashBalance) {
                        localStorage.setItem('cashBalance', JSON.stringify(importedData.cashBalance));
                        cashBalance = importedData.cashBalance;
                        await syncCashBalanceToSupabase();
                    }

                    if (importedData.machines && importedData.machines.length > 0) {
                        const maqs = importedData.machines.map(m => ({
                            id: m.id, nome: m.name, potencia: m.power,
                            preco_luz: m.electricityPrice, valor_maquina: m.machineValue,
                            anos_uso: m.yearsOfUse, horas_dia: m.hoursPerDay,
                            depreciacao: m.depreciation || null, custo_hora: m.costPerHour
                        }));
                        await supabaseClient.from('maquinas').upsert(maqs);
                    }

                    if (importedData.supplyCatalog && importedData.supplyCatalog.length > 0) {
                        const insumos = importedData.supplyCatalog.map(s => ({
                            id: s.id, nome: s.name, preco_pacote: s.packagePrice,
                            qtd_pacote: s.packageQuantity, custo_unitario: s.unitCost
                        }));
                        await supabaseClient.from('insumos_orcamento').upsert(insumos);
                    }

                    if (importedData.savedBudgets && importedData.savedBudgets.length > 0) {
                        const orcs = importedData.savedBudgets.map(b => ({
                            id: b.id, data: b.date, cliente_nome: b.clienteName,
                            cliente_id: b.clienteId ? parseInt(b.clienteId) : null,
                            produto: b.produto, quantidade: b.quantidade,
                            custo_total: b.custoTotal, preco_sugerido: b.precoSugerido,
                            preco_final: b.precoFinal, lucro: b.lucro, margem: b.margem,
                            taxa_plataforma: b.taxa, taxa_fixa: b.taxaFixa || 0,
                            tempo_gasto: b.tempoGasto, valor_hora: b.valorHora,
                            materiais_json: JSON.stringify(b.materials || []),
                            maquinas_json: JSON.stringify(b.machines || []),
                            filamentos_json: JSON.stringify(b.filamentos || []),
                            custos_fixos_json: JSON.stringify({
                                aluguel: b.aluguel, internet: b.internet, mei: b.mei, outros: b.outros,
                                horas_dia: b.horasDia, dias_mes: b.diasMes,
                                custo_fixo_3d: b.custoFixo3D || 0, preco_luz: b.precoLuz || 0,
                                horas_dia_3d: b.horasDia3d || 8, dias_mes_3d: b.diasMes3d || 22
                            }),
                            modo_calculo: b.modoCalculo || 'grafica',
                            is_kit: b.isKit || false, preco_kit: b.precoKit || 0,
                            produto_id: b.produtoId || null, status: b.status || 'rascunho',
                            created_at: b.createdAt
                        }));
                        await supabaseClient.from('orcamentos').upsert(orcs);
                    }

                    if (importedData.rascunhos && importedData.rascunhos.length > 0) {
                        const rasc = importedData.rascunhos.map(r => ({
                            id: r.id, data: r.date || '', cliente_nome: r.clienteName || '',
                            cliente_id: r.clienteId ? parseInt(r.clienteId) : null,
                            produto: r.produto || '', quantidade: r.quantidade || 1,
                            tempo_gasto: r.tempoGasto || 0, valor_hora: r.valorHora || 0,
                            margem: r.margem || 0, taxa_plataforma: r.taxa || 0, taxa_fixa: r.taxaFixa || 0,
                            aluguel: r.aluguel || 0, internet: r.internet || 0, mei: r.mei || 0, outros: r.outros || 0,
                            horas_dia: r.horasDia || 1, dias_mes: r.diasMes || 1,
                            modo_calculo: r.modoCalculo || 'grafica',
                            peso: r.peso || 0, filamento_id: r.filamentoId || null,
                            filamentos_json: JSON.stringify(r.filamentos || []),
                            tempo_impressao: r.tempoImpressao || 0,
                            falhas: r.falhas || 10, acabamento: r.acabamento || 10,
                            fixacao: r.fixacao || 0.10, roi_meses: r.roiMeses || 12,
                            maquinas_ativas: r.maquinasAtivas || 1,
                            custo_fixo_3d: r.custoFixo3D || 0, preco_luz: r.precoLuz || 0,
                            horas_dia_3d: r.horasDia3d || 8, dias_mes_3d: r.diasMes3d || 22,
                            materiais_json: JSON.stringify(r.materials || []),
                            maquinas_json: JSON.stringify(r.machines || []),
                            custos_fixos_json: JSON.stringify({
                                aluguel: r.aluguel, internet: r.internet, mei: r.mei, outros: r.outros,
                                horas_dia: r.horasDia, dias_mes: r.diasMes,
                                custo_fixo_3d: r.custoFixo3D || 0, preco_luz: r.precoLuz || 0,
                                horas_dia_3d: r.horasDia3d || 8, dias_mes_3d: r.diasMes3d || 22
                            }),
                            is_kit: r.isKit || false, preco_kit: r.precoKit || 0,
                            produto_id: r.produtoId || null, created_at: r.createdAt
                        }));
                        await supabaseClient.from('rascunhos').upsert(rasc);
                    }

                    if (importedData.serviceCategories && importedData.serviceCategories.length > 0) {
                        const servCats = importedData.serviceCategories.map(c => ({ id: c.id, nome: c.name }));
                        await supabaseClient.from('servico_categorias').upsert(servCats);
                    }

                    if (importedData.services && importedData.services.length > 0) {
                        const servs = importedData.services.map(s => ({
                            id: s.id, nome: s.name, categoria_id: s.categoryId || null,
                            valor_base: s.baseValue || 0, custos_json: JSON.stringify(s.costs || [])
                        }));
                        await supabaseClient.from('servicos').upsert(servs);
                    }

                    if (importedData.serviceTransactions && importedData.serviceTransactions.length > 0) {
                        const servTrans = importedData.serviceTransactions.map(st => ({
                            id: st.id, servico_id: st.serviceId,
                            data: new Date(st.date).toISOString(),
                            valor_recebido: st.received || 0,
                            custos_json: JSON.stringify(st.costs || []),
                            lucro: st.lucro || ((st.received || 0) - (st.costs || []).reduce((s, c) => s + (parseFloat(c.value) || 0), 0)),
                            descricao: st.description || ''
                        }));
                        await supabaseClient.from('servico_transacoes').upsert(servTrans);
                    }

                    if (importedData.productCategories && importedData.productCategories.length > 0) {
                        const prodCats = importedData.productCategories.map(c => ({ id: c.id, nome: c.name }));
                        await supabaseClient.from('produto_categorias').upsert(prodCats);
                    }

                    if (importedData.resaleProducts && importedData.resaleProducts.length > 0) {
                        const prodsRev = importedData.resaleProducts.map(p => ({
                            id: p.id, nome: p.name, categoria_id: p.categoryId || null,
                            preco_compra: p.buyPrice || 0, preco_venda: p.sellPrice || 0,
                            quantidade: p.quantity || 0, custos_json: JSON.stringify(p.costs || []),
                            data_compra: p.purchaseDate || null
                        }));
                        await supabaseClient.from('produtos_revenda').upsert(prodsRev);
                    }

                    if (importedData.productTransactions && importedData.productTransactions.length > 0) {
                        const prodTrans = importedData.productTransactions.map(pt => ({
                            id: pt.id, produto_id: pt.productId, tipo: pt.tipo || 'venda',
                            data: new Date(pt.date).toISOString(),
                            quantidade: pt.quantity || 0, valor_total: pt.valor || 0,
                            custos_json: JSON.stringify(pt.costs || []),
                            lucro: pt.lucro || 0, descricao: pt.description || ''
                        }));
                        await supabaseClient.from('produto_transacoes').upsert(prodTrans);
                    }

                    if (importedData.filamentCatalog) {
                        localStorage.setItem('orcamentoFilaments', JSON.stringify(importedData.filamentCatalog));
                        if (importedData.filamentCatalog.length > 0) {
                            const fils = importedData.filamentCatalog.map(f => ({
                                id: f.id, nome: f.name, preco_kg: f.priceKg
                            }));
                            await supabaseClient.from('filamentos').upsert(fils);
                        }
                    }
                    if (importedData.machines) {
                        localStorage.setItem('orcamentoMachines', JSON.stringify(importedData.machines));
                    }
                    if (importedData.supplyCatalog) {
                        localStorage.setItem('orcamentoSupplies', JSON.stringify(importedData.supplyCatalog));
                    }
                    if (importedData.savedBudgets) {
                        localStorage.setItem('orcamentoBudgets', JSON.stringify(importedData.savedBudgets));
                    }
                    if (importedData.rascunhos) {
                        localStorage.setItem('orcamentoRascunhos', JSON.stringify(importedData.rascunhos));
                    }

                    showToast("Backup migrado para a nuvem com sucesso!", "success");
                    closeModal('modal-settings');
                    
                    setTimeout(() => window.location.reload(), 2000);

                } catch (dbError) {
                    console.error("Erro na migração:", dbError);
                    showToast("Erro ao enviar dados: " + dbError.message, "error");
                } finally {
                    toggleLoading(false);
                }
            });
        } catch (error) { 
            showToast("Erro ao ler o ficheiro de backup.", "error"); 
        } finally { 
            event.target.value = ''; 
        }
    };
    reader.readAsText(file);
}

function openEditSaleModal(transactionId) {
    const sale = transactions.find(t => t.id === transactionId);
    if (!sale) {
        showToast("Venda não encontrada.", "error");
        return;
    }

    const form = document.getElementById('edit-sale-form');
    form.elements.transactionId.value = sale.id;
    document.getElementById('edit-sale-total').textContent = formatCurrency(sale.amount);

    const customerSelect = form.elements.saleCustomer;
    customerSelect.innerHTML = '<option value="">Nenhum cliente selecionado</option>';
    [...customers].sort((a, b) => (a.name || '').localeCompare(b.name || '')).forEach(c => {
        customerSelect.innerHTML += `<option value="${c.id}">${c.name}</option>`;
    });
    const saleCustomerId = sale.customerId != null ? String(sale.customerId) : '';
    const customerExists = [...customerSelect.options].some(o => o.value === saleCustomerId);
    customerSelect.value = customerExists ? saleCustomerId : '';

    const saleDateInput = form.elements.saleDate;
    const saleDate = new Date(sale.date);
    const pad = (n) => String(n).padStart(2, '0');
    saleDateInput.value = isNaN(saleDate.getTime()) ? '' :
        `${saleDate.getFullYear()}-${pad(saleDate.getMonth() + 1)}-${pad(saleDate.getDate())}T${pad(saleDate.getHours())}:${pad(saleDate.getMinutes())}`;

    form.elements.saleStatus.value = sale.status;
    const methodDisplay = formatPaymentMethods(sale.method, sale.installments);
    const parsed = parsePaymentMethods(sale.method);
    const firstMethod = parsed.length > 0 ? parsed[0].method : (sale.method || 'A Prazo');
    if (['A Prazo', 'Dinheiro', 'Pix', 'Cartão de Crédito', 'Cartão de Débito'].includes(firstMethod)) {
        form.elements.paymentMethod.value = firstMethod;
    } else {
        form.elements.paymentMethod.value = 'A Prazo';
    }
    form.elements.paymentInstallments.value = sale.installments || 1;

    const installmentsGroup = document.getElementById('edit-installments-group');
    installmentsGroup.classList.toggle('hidden', form.elements.paymentMethod.value !== 'Cartão de Crédito');

    openModal('modal-edit-venda');
}

async function handleEditSale(e) {
    e.preventDefault();
    const form = document.getElementById('edit-sale-form');
    const transactionId = parseInt(form.elements.transactionId.value);
    const sale = transactions.find(t => t.id === transactionId);

    if (!sale) return;

    toggleLoading(true);
    try {
        const newStatus = form.elements.saleStatus.value;
        const newMethod = form.elements.paymentMethod.value;
        const newInstallments = parseInt(form.elements.paymentInstallments.value) || 1;
        const methodsStr = JSON.stringify([{ method: newMethod, amount: sale.amount, installments: newInstallments }]);

        const newCustomerValue = form.elements.saleCustomer.value;
        const newCustomerId = newCustomerValue ? parseInt(newCustomerValue) : null;

        const dateValue = form.elements.saleDate.value;
        const parsedDate = dateValue ? new Date(dateValue) : null;
        const newSaleDate = (parsedDate && !isNaN(parsedDate.getTime())) ? localISOStringWithOffset(parsedDate) : localISOStringWithOffset(new Date(sale.date));

        const updateFields = { status: newStatus, metodo_pagamento: methodsStr, parcelas: newInstallments, data_venda: newSaleDate };
        if (newCustomerId !== null) {
            updateFields.cliente_id = newCustomerId;
        }

        const { error } = await supabaseClient
            .from('transacoes')
            .update(updateFields)
            .eq('id', transactionId);

        if (error) throw error;

        if (sale.status === 'Não Pago' && newStatus === 'Pago') { cashBalance += sale.amount; } 
        else if (sale.status === 'Pago' && newStatus === 'Não Pago') { cashBalance -= sale.amount; }
        saveData();

        showToast("Venda atualizada com sucesso!", "success");
        closeModal('modal-edit-venda');
        await loadDataFromSupabase();
    } catch (error) {
        showToast("Erro ao editar venda no banco.", "error");
    } finally {
        toggleLoading(false);
    }
}

function switchView(viewId) {
    stopAutoSave();
    ['dashboard-view', 'pos-view', 'pedidos-view', 'entregues-view', 'orcamento-view', 'maquinas-view', 'insumos-view', 'filamentos-view', 'produtos-view', 'servicos-view'].forEach(id => {
        const el = document.getElementById(id);
        if (el) el.classList.add('hidden');
    });
    document.getElementById(viewId).classList.remove('hidden');
    document.querySelectorAll('.sidebar-item').forEach(btn => {
        btn.classList.remove('active');
        if (btn.dataset.view === viewId) {
            btn.classList.add('active');
        }
    });
    if (viewId === 'dashboard-view') {
        renderDashboard();
    }
    if (viewId === 'pos-view') {
        renderCategoryFilters();
        renderProducts();
    }
    if (viewId === 'pedidos-view') {
        renderOrderCustomerSelect();
        const entry = document.getElementById('order-entry-date');
        if (entry && !entry.value) entry.value = new Date().toISOString().slice(0,10);
        loadOrders().then(renderOrders);
    }
    if (viewId === 'entregues-view') {
        loadOrders().then(renderDeliveredOrders);
    }
    if (viewId === 'orcamento-view') {
        initOrcamentoModule();
        startAutoSave();
    }
    if (viewId === 'maquinas-view') {
        renderMaquinasView();
    }
    if (viewId === 'insumos-view') {
        renderInsumosView();
    }
    if (viewId === 'filamentos-view') {
        renderFilamentosView();
    }
    if (viewId === 'servicos-view') {
        renderServicesView();
    }
    if (viewId === 'produtos-view') {
        renderProductsView();
    }
}

// ===================================================================================
// DASHBOARD DRE (separado do dashboard original)
// ===================================================================================

function getDreMonthRange(month, year) {
    const m = parseInt(month);
    const y = parseInt(year);
    const startDate = new Date(y, m, 1, 0, 0, 0, 0);
    const endDate = new Date(y, m + 1, 0, 23, 59, 59, 999);
    return { startDate, endDate };
}

function getDreSelectedRange() {
    const monthSel = document.getElementById('dre-month-select');
    const yearSel = document.getElementById('dre-year-select');
    const fromInput = document.getElementById('dre-date-from');
    const toInput = document.getElementById('dre-date-to');
    const feiraFilter = document.getElementById('dre-feira-filter');
    const clienteFilter = document.getElementById('dre-cliente-filter');
    const now = new Date();
    const month = monthSel && monthSel.value !== '' ? parseInt(monthSel.value) : now.getMonth();
    const year = yearSel && yearSel.value !== '' ? parseInt(yearSel.value) : now.getFullYear();

    let startDate;
    let endDate;
    const fromVal = fromInput?.value || '';
    const toVal = toInput?.value || '';
    if (fromVal && toVal) {
        startDate = new Date(fromVal + 'T00:00:00');
        endDate = new Date(toVal + 'T23:59:59');
    } else {
        const range = getDreMonthRange(month, year);
        startDate = range.startDate;
        endDate = range.endDate;
    }
    return {
        month, year, startDate, endDate,
        feiraFilter: feiraFilter?.value || '',
        clienteFilter: clienteFilter?.value || '',
        customRange: Boolean(fromVal && toVal)
    };
}

function populateDrePeriodSelectors() {
    const monthSel = document.getElementById('dre-month-select');
    const yearSel = document.getElementById('dre-year-select');
    if (!monthSel || !yearSel) return;

    const now = new Date();
    const currentMonth = now.getMonth();
    const currentYear = now.getFullYear();
    const prevMonth = monthSel.value;
    const prevYear = yearSel.value;

    const monthNames = ['Janeiro','Fevereiro','Março','Abril','Maio','Junho','Julho','Agosto','Setembro','Outubro','Novembro','Dezembro'];
    monthSel.innerHTML = monthNames.map((n, i) => `<option value="${i}">${n}</option>`).join('');

    const years = new Set([currentYear, currentYear - 1, currentYear + 1]);
    transactions.forEach(t => { if (t && t.date) years.add(new Date(t.date).getFullYear()); });
    serviceTransactions.forEach(t => { if (t && t.date) years.add(new Date(t.date).getFullYear()); });
    productTransactions.forEach(t => { if (t && t.date) years.add(new Date(t.date).getFullYear()); });
    feiraCosts.forEach(f => {
        const r = getFeiraDateRange(f);
        if (r) { years.add(r.start.getFullYear()); years.add(r.end.getFullYear()); }
    });

    const sortedYears = Array.from(years).filter(y => isFinite(y)).sort((a,b) => b-a);
    yearSel.innerHTML = sortedYears.map(y => `<option value="${y}">${y}</option>`).join('');

    monthSel.value = prevMonth !== '' && prevMonth != null ? prevMonth : String(currentMonth);
    yearSel.value = prevYear !== '' && prevYear != null ? prevYear : String(sortedYears.includes(currentYear) ? currentYear : sortedYears[0]);
}

function getFeiraCostTotal(entry) {
    return (parseFloat(entry.pagamento) || 0)
        + (parseFloat(entry.alimentacao) || 0)
        + (parseFloat(entry.deslocamento) || 0)
        + (parseFloat(entry.outros) || 0);
}

function getFeiraDateRange(entry) {
    const startStr = entry?.date || entry?.dataInicio || entry?.data_inicio || '';
    const endStr = entry?.endDate || entry?.dataFim || entry?.data_fim || startStr;
    const start = startStr ? new Date(startStr + 'T00:00:00') : null;
    const end = endStr ? new Date(endStr + 'T23:59:59') : null;
    if (!start || isNaN(start.getTime())) return null;
    const safeEnd = end && !isNaN(end.getTime()) ? end : new Date(startStr + 'T23:59:59');
    return { start, end: safeEnd < start ? new Date(startStr + 'T23:59:59') : safeEnd };
}

function formatFeiraDateLabel(entry) {
    const range = getFeiraDateRange(entry);
    if (!range) return '-';
    const s = range.start.toLocaleDateString('pt-BR');
    const e = range.end.toLocaleDateString('pt-BR');
    return s === e ? s : `${s} a ${e}`;
}

function getFeiraCostsInRange(startDate, endDate) {
    const start = new Date(startDate); start.setHours(0,0,0,0);
    const end = new Date(endDate); end.setHours(23,59,59,999);
    return (feiraCosts || []).filter(f => {
        const range = getFeiraDateRange(f);
        if (!range) return false;
        return range.start <= end && range.end >= start; // overlap
    }).sort((a,b) => {
        const ra = getFeiraDateRange(a); const rb = getFeiraDateRange(b);
        const da = ra ? ra.start.getTime() : 0;
        const db = rb ? rb.start.getTime() : 0;
        return da - db || (a.id||0)-(b.id||0);
    });
}

function renderDREFeiraList(rangeStart, rangeEnd, feiraFilter = '') {
    const tbody = document.getElementById('dre-feiras-list');
    if (!tbody) return;
    let items = getFeiraCostsInRange(rangeStart, rangeEnd);
    if (feiraFilter) items = items.filter(f => String(f.nome || '').trim().toLowerCase() === String(feiraFilter).trim().toLowerCase());
    if (items.length === 0) {
        tbody.innerHTML = '<tr><td colspan="10" class="p-3 text-center text-gray-500">Nenhum custo de evento lançado no período/filtro.</td></tr>';
        return;
    }
    tbody.innerHTML = items.map(f => {
        const total = getFeiraCostTotal(f);
        const range = getFeiraDateRange(f);
        const inicio = range ? range.start.toLocaleDateString('pt-BR') : '-';
        const fim = range ? range.end.toLocaleDateString('pt-BR') : '-';
        const nome = String(f.nome || '').replace(/</g,'&lt;').replace(/>/g,'&gt;');
        const outrosDesc = String(f.outrosDescricao || f.outros_descricao || '').replace(/</g,'&lt;').replace(/>/g,'&gt;');
        return `<tr class="border-b hover:bg-[var(--bg-primary)]">
            <td class="p-2">${inicio}</td>
            <td class="p-2">${fim}</td>
            <td class="p-2 font-medium">${nome}</td>
            <td class="p-2 text-right">${formatCurrency(f.pagamento || 0)}</td>
            <td class="p-2 text-right">${formatCurrency(f.alimentacao || 0)}</td>
            <td class="p-2 text-right">${formatCurrency(f.deslocamento || 0)}</td>
            <td class="p-2 text-right">${formatCurrency(f.outros || 0)}</td>
            <td class="p-2 text-xs text-[var(--text-secondary)]">${outrosDesc || '-'}</td>
            <td class="p-2 text-right font-semibold text-amber-700">${formatCurrency(total)}</td>
            <td class="p-2 text-center"><button data-id="${f.id}" class="delete-feira-cost-btn text-red-500 hover:text-red-700 p-1" title="Excluir"><i class="fas fa-trash"></i></button></td>
        </tr>`;
    }).join('');
}

function populateDreFeiraFilterOptions(selectedValue = '') {
    const sel = document.getElementById('dre-feira-filter');
    if (!sel) return;
    const current = selectedValue || sel.value || '';
    const names = Array.from(new Set((feiraCosts || [])
        .map(f => String(f.nome || '').trim())
        .filter(Boolean)))
        .sort((a,b) => a.localeCompare(b, 'pt-BR'));
    sel.innerHTML = '<option value="">Todos</option>' + names.map(n => `<option value="${n.replace(/"/g,'&quot;')}">${n.replace(/</g,'&lt;').replace(/>/g,'&gt;')}</option>`).join('');
    if (current && names.includes(current)) sel.value = current;
}

function populateDreClienteFilterOptions(selectedValue = '') {
    const sel = document.getElementById('dre-cliente-filter');
    if (!sel) return;
    const current = selectedValue || sel.value || '';
    const sorted = [...customers].sort((a,b) => String(a.name||'').localeCompare(String(b.name||''), 'pt-BR'));
    sel.innerHTML = '<option value="">Todos</option>' + sorted.map(c => {
        const name = String(c.name || `Cliente ${c.id}`).replace(/</g,'&lt;').replace(/>/g,'&gt;');
        return `<option value="${c.id}">${name}</option>`;
    }).join('');
    if (current && sorted.some(c => String(c.id) === String(current))) sel.value = String(current);
}

function getSelectedDreEvento() {
    const feiraFilter = document.getElementById('dre-feira-filter')?.value || '';
    if (!feiraFilter) return null;
    return (feiraCosts || []).find(f => String(f.nome || '').trim().toLowerCase() === String(feiraFilter).trim().toLowerCase()) || null;
}

function applyDreEventoDateRange() {
    const ev = getSelectedDreEvento();
    if (!ev) return;
    const range = getFeiraDateRange(ev);
    if (!range) return;
    const from = document.getElementById('dre-date-from');
    const to = document.getElementById('dre-date-to');
    if (from) from.value = range.start.toISOString().slice(0,10);
    if (to) to.value = range.end.toISOString().slice(0,10);
}

async function openDREDashboardModal() {
    await loadFeiraCosts();
    populateDrePeriodSelectors();
    populateDreFeiraFilterOptions();
    populateDreClienteFilterOptions();
    const dateInput = document.getElementById('dre-feira-data');
    if (dateInput && !dateInput.value) dateInput.value = new Date().toISOString().slice(0,10);
    const endDateInput = document.getElementById('dre-feira-data-fim');
    if (endDateInput && !endDateInput.value) endDateInput.value = dateInput ? dateInput.value : '';
    const itensContainer = document.getElementById('dre-feira-itens-container');
    if (itensContainer && itensContainer.children.length === 0) addFeiraCostItemRow();
    renderDREDashboard();
    openModal('modal-dre-dashboard');
}

const DRE_FEIRA_CATEGORIAS = {
    evento: 'Custo do evento',
    alimentacao: 'Alimentação',
    deslocamento: 'Deslocamento',
    outros: 'Outros'
};

function addFeiraCostItemRow(categoria = 'evento', descricao = '', valor = 0) {
    const container = document.getElementById('dre-feira-itens-container');
    if (!container) return;
    const safeDesc = String(descricao).replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
    const row = document.createElement('div');
    row.className = 'feira-item-row grid grid-cols-1 sm:grid-cols-12 gap-2 items-center';
    row.innerHTML = `
        <div class="sm:col-span-3">
            <select class="feira-item-categoria w-full border rounded p-2 bg-[var(--bg-secondary)] text-sm">
                ${Object.entries(DRE_FEIRA_CATEGORIAS).map(([key, label]) => `<option value="${key}" ${key === categoria ? 'selected' : ''}>${label}</option>`).join('')}
            </select>
        </div>
        <div class="sm:col-span-6">
            <input type="text" class="feira-item-descricao w-full border rounded p-2 bg-[var(--bg-secondary)] text-sm" placeholder="Descrição do custo" value="${safeDesc}">
        </div>
        <div class="sm:col-span-2">
            <input type="number" step="0.01" min="0" class="feira-item-valor w-full border rounded p-2 bg-[var(--bg-secondary)] text-sm" placeholder="0,00" value="${valor > 0 ? Number(valor) : ''}">
        </div>
        <div class="sm:col-span-1 text-right">
            <button type="button" class="remove-feira-item-btn text-red-500 hover:text-red-700 p-1" title="Remover item"><i class="fas fa-trash"></i></button>
        </div>`;
    container.appendChild(row);
}

function getFeiraFormItens() {
    const rows = Array.from(document.querySelectorAll('#dre-feira-itens-container .feira-item-row'));
    return rows.map(row => ({
        categoria: row.querySelector('.feira-item-categoria')?.value || 'outros',
        descricao: (row.querySelector('.feira-item-descricao')?.value || '').trim(),
        valor: parseFloat(row.querySelector('.feira-item-valor')?.value) || 0
    })).filter(item => item.valor > 0);
}

function clearFeiraFormItens() {
    const container = document.getElementById('dre-feira-itens-container');
    if (container) container.innerHTML = '';
}

async function handleAddFeiraCost(e) {
    e.preventDefault();
    const date = document.getElementById('dre-feira-data')?.value;
    const endDate = document.getElementById('dre-feira-data-fim')?.value || date;
    const nome = (document.getElementById('dre-feira-nome')?.value || '').trim();
    let pagamento = parseFloat(document.getElementById('dre-feira-pagamento')?.value) || 0;
    let alimentacao = parseFloat(document.getElementById('dre-feira-alimentacao')?.value) || 0;
    let deslocamento = parseFloat(document.getElementById('dre-feira-deslocamento')?.value) || 0;
    let outros = parseFloat(document.getElementById('dre-feira-outros')?.value) || 0;
    const outrosDescricao = (document.getElementById('dre-feira-outros-descricao')?.value || '').trim();
    const itens = getFeiraFormItens();
    if (itens.length > 0) {
        const sumBy = cat => itens.filter(i => i.categoria === cat).reduce((s, i) => s + i.valor, 0);
        pagamento = sumBy('evento');
        alimentacao = sumBy('alimentacao');
        deslocamento = sumBy('deslocamento');
        outros = sumBy('outros');
    }
    if (!date || !nome) { showToast('Informe data inicial e nome do evento.', 'error'); return; }
    if (endDate && endDate < date) { showToast('Data fim não pode ser menor que a data início.', 'error'); return; }
    if ([pagamento, alimentacao, deslocamento, outros].some(v => v < 0)) { showToast('Valores inválidos.', 'error'); return; }
    if ((pagamento + alimentacao + deslocamento + outros) <= 0) { showToast('Informe ao menos um custo do evento.', 'error'); return; }

    const payload = {
        data_inicio: date,
        data_fim: endDate,
        nome,
        custo_evento: pagamento,
        custo_alimentacao: alimentacao,
        custo_deslocamento: deslocamento,
        custo_outros: outros,
        outros_descricao: outrosDescricao
    };

    toggleLoading(true);
    try {
        const { data, error } = await supabaseClient.from('custos_eventos').insert([payload]).select('*').single();
        if (error) throw error;
        const savedEvent = data || { ...payload, id: Date.now() };
        let savedItens = [];
        if (itens.length > 0) {
            try {
                const { data: itensSaved, error: itensError } = await supabaseClient
                    .from('custos_eventos_itens')
                    .insert(itens.map(i => ({
                        evento_id: savedEvent.id,
                        categoria: i.categoria,
                        descricao: i.descricao,
                        valor: i.valor
                    })))
                    .select('*');
                if (itensError) throw itensError;
                savedItens = (itensSaved || []).map(normalizeFeiraCostItem);
            } catch (itemErr) {
                console.error('Erro ao salvar itens de custo de evento:', itemErr);
                savedItens = itens.map((i, idx) => ({ ...i, id: `local-${Date.now()}-${idx}` }));
                showToast('Evento salvo, mas os itens detalhados não foram gravados no banco.', 'error');
            }
        }
        const saved = normalizeFeiraCost({ ...savedEvent, itens: savedItens });
        feiraCosts.unshift(saved);
        saveFeiraCosts();
        const form = document.getElementById('dre-feira-form');
        if (form) {
            form.reset();
            const di = document.getElementById('dre-feira-data');
            if (di) di.value = date;
            const df = document.getElementById('dre-feira-data-fim');
            if (df) df.value = endDate;
        }
        clearFeiraFormItens();
        showToast('Custo de evento salvo no banco!', 'success');
        renderDREDashboard();
    } catch (err) {
        console.error('Erro ao salvar custo de evento:', err);
        showToast('Erro ao salvar no banco. Verifique se a tabela custos_eventos existe.', 'error');
    } finally {
        toggleLoading(false);
    }
}

async function deleteFeiraCost(id) {
    if (!confirm('Excluir este custo de evento?')) return;
    toggleLoading(true);
    try {
        const { error } = await supabaseClient.from('custos_eventos').delete().eq('id', id);
        if (error) throw error;
        feiraCosts = (feiraCosts || []).filter(f => String(f.id) !== String(id));
        saveFeiraCosts();
        renderDREDashboard();
        showToast('Custo de evento excluído.', 'success');
    } catch (err) {
        console.error('Erro ao excluir custo de evento:', err);
        showToast('Erro ao excluir no banco.', 'error');
    } finally {
        toggleLoading(false);
    }
}

function renderDREDashboard() {
    populateDreFeiraFilterOptions(document.getElementById('dre-feira-filter')?.value || '');
    populateDreClienteFilterOptions(document.getElementById('dre-cliente-filter')?.value || '');
    const { month, year, startDate, endDate, feiraFilter, clienteFilter, customRange } = getDreSelectedRange();
    const monthNames = ['Janeiro','Fevereiro','Março','Abril','Maio','Junho','Julho','Agosto','Setembro','Outubro','Novembro','Dezembro'];
    const periodLabel = document.getElementById('dre-period-label');
    if (periodLabel) {
        const base = customRange
            ? `${startDate.toLocaleDateString('pt-BR')} a ${endDate.toLocaleDateString('pt-BR')}`
            : `${monthNames[month]}/${year}`;
        const clienteNome = clienteFilter ? (customers.find(c => String(c.id) === String(clienteFilter))?.name || 'Cliente') : '';
        periodLabel.textContent = [base, feiraFilter || null, clienteNome || null].filter(Boolean).join(' • ');
    }

    const inRange = (dateValue) => {
        const d = new Date(dateValue);
        return d >= startDate && d <= endDate;
    };

    let sales = transactions.filter(t => t && t.type === 'venda' && !t.reversed && inRange(t.date));
    if (clienteFilter) sales = sales.filter(t => String(t.customerId || '') === String(clienteFilter));
    const servicesInRange = clienteFilter ? [] : serviceTransactions.filter(st => st && inRange(st.date));
    const resaleSalesInRange = clienteFilter ? [] : productTransactions.filter(pt => pt && pt.tipo === 'venda' && inRange(pt.date));
    let feiraInRange = getFeiraCostsInRange(startDate, endDate);
    if (feiraFilter) {
        feiraInRange = feiraInRange.filter(f => String(f.nome || '').trim().toLowerCase() === String(feiraFilter).trim().toLowerCase());
    }

    const saleEffectiveAmount = (sale) => {
        const recebimentos = transactions.filter(t => t.type === 'recebimento' && t.description && t.description.includes(`#${sale.id}`));
        const totalRecebido = recebimentos.reduce((s, r) => s + (parseFloat(r.amount) || 0), 0);
        return (parseFloat(sale.amount) || 0) + totalRecebido;
    };
    const receitaPdv = sales.reduce((s, t) => s + saleEffectiveAmount(t), 0);
    const receitaServicos = servicesInRange.reduce((s, st) => s + (parseFloat(st.received) || 0), 0);
    const receitaRevenda = resaleSalesInRange.reduce((s, pt) => s + (parseFloat(pt.valor) || 0), 0);
    const receitaBruta = receitaPdv + receitaServicos + receitaRevenda;

    const custoProdutosVendidos = sales.reduce((s, t) => s + (parseFloat(t.cost) || 0), 0);
    const custoServicos = servicesInRange.reduce((s, st) => s + getServiceCostTotal(st), 0);
    const custoRevenda = resaleSalesInRange.reduce((s, pt) => s + ((parseFloat(pt.valor) || 0) - (parseFloat(pt.lucro) || 0)), 0);
    const despesaFeirasPagamento = feiraInRange.reduce((s, f) => s + (parseFloat(f.pagamento) || 0), 0);
    const despesaFeirasAlimentacao = feiraInRange.reduce((s, f) => s + (parseFloat(f.alimentacao) || 0), 0);
    const despesaFeirasDeslocamento = feiraInRange.reduce((s, f) => s + (parseFloat(f.deslocamento) || 0), 0);
    const despesaFeirasOutros = feiraInRange.reduce((s, f) => s + (parseFloat(f.outros) || 0), 0);
    const despesaFeirasTotal = despesaFeirasPagamento + despesaFeirasAlimentacao + despesaFeirasDeslocamento + despesaFeirasOutros;

    const custosTotais = custoProdutosVendidos + custoServicos + custoRevenda + despesaFeirasTotal;
    const lucroLiquido = receitaBruta - custosTotais;
    const margem = receitaBruta > 0 ? (lucroLiquido / receitaBruta) * 100 : 0;

    const setText = (id, value) => { const el = document.getElementById(id); if (el) el.textContent = value; };
    setText('dre-receita-bruta', formatCurrency(receitaBruta));
    setText('dre-receita-detalhe', clienteFilter
        ? `PDV ${formatCurrency(receitaPdv)} (filtro por cliente; serviços/revenda sem vínculo de cliente ocultos)`
        : `PDV ${formatCurrency(receitaPdv)} • Serviços ${formatCurrency(receitaServicos)} • Revenda ${formatCurrency(receitaRevenda)}`);
    setText('dre-custos-totais', formatCurrency(custosTotais));
    setText('dre-custos-detalhe', clienteFilter
        ? `Produtos ${formatCurrency(custoProdutosVendidos)} • Eventos ${formatCurrency(despesaFeirasTotal)} • Serviços/Revenda ocultos no filtro por cliente`
        : `Produtos ${formatCurrency(custoProdutosVendidos)} • Serviços ${formatCurrency(custoServicos)} • Revenda ${formatCurrency(custoRevenda)} • Eventos ${formatCurrency(despesaFeirasTotal)}`);
    const lucroEl = document.getElementById('dre-lucro-liquido');
    if (lucroEl) {
        lucroEl.textContent = formatCurrency(lucroLiquido);
        lucroEl.className = `text-2xl font-bold ${lucroLiquido >= 0 ? 'text-green-600' : 'text-red-600'}`;
    }
    setText('dre-margem-liquida', `Margem: ${margem.toFixed(1)}%`);
    setText('dre-feiras-total', formatCurrency(despesaFeirasTotal));
    setText('dre-feiras-detalhe', `Evento ${formatCurrency(despesaFeirasPagamento)} • Alimentação ${formatCurrency(despesaFeirasAlimentacao)} • Deslocamento ${formatCurrency(despesaFeirasDeslocamento)} • Outros ${formatCurrency(despesaFeirasOutros)}`);
    setText('dre-feiras-total-inline', formatCurrency(despesaFeirasTotal));

    const rows = [
        ['Receita Bruta (PDV + Serviços + Revenda)', receitaBruta, 'text-blue-700 font-semibold'],
        ['(-) Custo dos produtos vendidos (PDV)', -custoProdutosVendidos, 'text-red-600'],
        ['(-) Custos de serviços realizados', -custoServicos, 'text-red-600'],
        ['(-) Custo das vendas de revenda', -custoRevenda, 'text-red-600'],
        ['(-) Despesas de eventos (custo do evento)', -despesaFeirasPagamento, 'text-red-600'],
        ['(-) Despesas de eventos (alimentação)', -despesaFeirasAlimentacao, 'text-red-600'],
        ['(-) Despesas de eventos (deslocamento)', -despesaFeirasDeslocamento, 'text-red-600'],
        ['(-) Despesas de eventos (outros)', -despesaFeirasOutros, 'text-red-600'],
        ['(=) Resultado Líquido', lucroLiquido, lucroLiquido >= 0 ? 'text-green-700 font-bold' : 'text-red-700 font-bold']
    ];
    const tbody = document.getElementById('dre-table-body');
    if (tbody) {
        tbody.innerHTML = rows.map(([label, val, cls]) => `
            <tr class="border-b border-[var(--border-color)]">
                <td class="py-2 pr-2">${label}</td>
                <td class="py-2 text-right ${cls}">${formatCurrency(val)}</td>
            </tr>`).join('');
    }

    renderDREFeiraList(startDate, endDate, feiraFilter);
    renderDREClienteComparativo(sales);
    renderDRECostChart({
        'Produtos PDV': custoProdutosVendidos,
        'Serviços': custoServicos,
        'Revenda': custoRevenda,
        'Evento - Custo': despesaFeirasPagamento,
        'Evento - Alimentação': despesaFeirasAlimentacao,
        'Evento - Deslocamento': despesaFeirasDeslocamento,
        'Evento - Outros': despesaFeirasOutros
    });
    renderDREBalanco({
        sales,
        servicesInRange,
        resaleSalesInRange,
        feiraInRange,
        receitaBruta,
        custosTotais,
        lucroLiquido
    });
}

function renderDREClienteComparativo(sales) {
    const tbody = document.getElementById('dre-client-compare-body');
    const note = document.getElementById('dre-client-compare-note');
    if (!tbody) return;

    const saleEffectiveAmount = (sale) => {
        const recebimentos = transactions.filter(t => t.type === 'recebimento' && t.description && t.description.includes(`#${sale.id}`));
        const totalRecebido = recebimentos.reduce((s, r) => s + (parseFloat(r.amount) || 0), 0);
        return (parseFloat(sale.amount) || 0) + totalRecebido;
    };

    const map = new Map();
    sales.forEach(sale => {
        const id = sale.customerId != null && String(sale.customerId) !== '' ? String(sale.customerId) : 'sem-cliente';
        const nome = id === 'sem-cliente'
            ? 'Sem cliente / não identificado'
            : (customers.find(c => String(c.id) === id)?.name || `Cliente ${id}`);
        const cur = map.get(id) || { nome, faturamento: 0, custo: 0 };
        cur.faturamento += saleEffectiveAmount(sale);
        cur.custo += (parseFloat(sale.cost) || 0);
        map.set(id, cur);
    });

    const rows = Array.from(map.values()).map(r => {
        const lucro = r.faturamento - r.custo;
        const margem = r.faturamento > 0 ? (lucro / r.faturamento) * 100 : 0;
        return { ...r, lucro, margem };
    }).sort((a,b) => b.faturamento - a.faturamento);

    if (note) {
        const totalFat = rows.reduce((s,r)=>s+r.faturamento,0);
        const totalCusto = rows.reduce((s,r)=>s+r.custo,0);
        const totalLucro = totalFat - totalCusto;
        note.textContent = rows.length ? `Total: Fat. ${formatCurrency(totalFat)} | Custo ${formatCurrency(totalCusto)} | Lucro ${formatCurrency(totalLucro)}` : '';
    }

    if (rows.length === 0) {
        tbody.innerHTML = '<tr><td colspan="5" class="p-3 text-center text-gray-500">Sem dados no período.</td></tr>';
        return;
    }

    tbody.innerHTML = rows.map(r => `
        <tr class="border-b border-[var(--border-color)]">
            <td class="p-2">${String(r.nome).replace(/</g,'&lt;').replace(/>/g,'&gt;')}</td>
            <td class="p-2 text-right text-blue-700 font-medium">${formatCurrency(r.faturamento)}</td>
            <td class="p-2 text-right text-red-600">${formatCurrency(r.custo)}</td>
            <td class="p-2 text-right ${r.lucro >= 0 ? 'text-green-700' : 'text-red-700'} font-semibold">${formatCurrency(r.lucro)}</td>
            <td class="p-2 text-right">${r.margem.toFixed(1)}%</td>
        </tr>`).join('');
}

function renderDRECostChart(costMap) {
    const canvas = document.getElementById('dre-cost-chart');
    if (!canvas || typeof Chart === 'undefined') return;
    if (dreCostChart) { dreCostChart.destroy(); dreCostChart = null; }

    const labels = Object.keys(costMap);
    const values = Object.values(costMap).map(v => Number(v) || 0);
    const total = values.reduce((s, v) => s + v, 0);
    const colors = ['#ef4444', '#f97316', '#eab308', '#8b5cf6', '#14b8a6', '#06b6d4', '#a855f7'];
    const ctx = canvas.getContext('2d');

    if (total <= 0) {
        dreCostChart = new Chart(ctx, {
            type: 'doughnut',
            data: { labels: ['Sem custos no período'], datasets: [{ data: [1], backgroundColor: ['#e5e7eb'], borderWidth: 0 }] },
            options: { responsive: true, maintainAspectRatio: false, plugins: { legend: { position: 'bottom' }, tooltip: { enabled: false } } }
        });
        return;
    }

    dreCostChart = new Chart(ctx, {
        type: 'doughnut',
        data: { labels, datasets: [{ data: values, backgroundColor: colors.slice(0, labels.length), borderWidth: 2, borderColor: '#fff' }] },
        options: {
            responsive: true,
            maintainAspectRatio: false,
            plugins: {
                legend: { position: 'bottom' },
                tooltip: { callbacks: { label: (c) => `${c.label}: ${formatCurrency(c.parsed)}` } }
            }
        }
    });
}

function dreBalancoDateLabel(value) {
    if (value == null || value === '') return '-';
    const d = value instanceof Date ? value : (typeof value === 'number' ? new Date(value) : new Date(String(value) + 'T00:00:00'));
    if (isNaN(d.getTime())) return '-';
    return d.toLocaleDateString('pt-BR');
}

function dreBalancoSortKey(value) {
    if (value == null || value === '') return 0;
    const d = value instanceof Date ? value : (typeof value === 'number' ? new Date(value) : new Date(String(value) + 'T00:00:00'));
    return isNaN(d.getTime()) ? 0 : d.getTime();
}

function renderDREBalanco({ sales, servicesInRange, resaleSalesInRange, feiraInRange, receitaBruta, custosTotais, lucroLiquido }) {
    const tbody = document.getElementById('dre-balanco-body');
    if (!tbody) return;

    const escapeHtml = (str) => String(str == null ? '' : str)
        .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
    const lines = [];
    const push = (sortKey, date, origem, categoria, descricao, valor) => {
        lines.push({ sortKey, date, origem, categoria, descricao, valor: Number(valor) || 0 });
    };

    (sales || []).forEach(sale => {
        const date = dreBalancoDateLabel(sale.date);
        const sortKey = dreBalancoSortKey(sale.date);
        const items = Array.isArray(sale.items) ? sale.items : [];
        if (items.length > 0) {
            let sumItems = 0;
            items.forEach(item => {
                const qty = parseFloat(item.quantity) || 1;
                const valor = (parseFloat(item.cost) || 0) * qty;
                sumItems += valor;
                push(sortKey, date, 'PDV', 'Produtos PDV',
                    `${item.name || 'Produto'}${qty !== 1 ? ` (${qty}x)` : ''}`, valor);
            });
            const diff = (parseFloat(sale.cost) || 0) - sumItems;
            if (Math.abs(diff) > 0.005) {
                push(sortKey, date, 'PDV', 'Produtos PDV', 'Taxa / ajuste de venda', diff);
            }
        } else {
            push(sortKey, date, 'PDV', 'Produtos PDV', `Venda #${sale.id || '-'}`, parseFloat(sale.cost) || 0);
        }
    });

    (servicesInRange || []).forEach(st => {
        const date = dreBalancoDateLabel(st.date);
        const sortKey = dreBalancoSortKey(st.date);
        const svcName = services.find(s => String(s.id) === String(st.serviceId))?.name || st.description || 'Serviço';
        (Array.isArray(st.costs) ? st.costs : []).forEach(c => {
            push(sortKey, date, 'Serviços', 'Serviços', `${svcName} — ${c.name || 'Custo'}`, parseFloat(c.value) || 0);
        });
    });

    (resaleSalesInRange || []).forEach(pt => {
        const date = dreBalancoDateLabel(pt.date);
        const sortKey = dreBalancoSortKey(pt.date);
        const expected = (parseFloat(pt.valor) || 0) - (parseFloat(pt.lucro) || 0);
        const prodName = resaleProducts.find(p => String(p.id) === String(pt.productId))?.name || pt.description || 'Revenda';
        const costs = Array.isArray(pt.costs) ? pt.costs : [];
        if (costs.length > 0) {
            let sumCosts = 0;
            costs.forEach(c => {
                const valor = parseFloat(c.value) || 0;
                sumCosts += valor;
                push(sortKey, date, 'Revenda', 'Revenda', `${prodName} — ${c.name || 'Custo'}`, valor);
            });
            const diff = expected - sumCosts;
            if (Math.abs(diff) > 0.005) {
                push(sortKey, date, 'Revenda', 'Revenda', `${prodName} — Ajuste de custo`, diff);
            }
        } else {
            push(sortKey, date, 'Revenda', 'Revenda', prodName, expected);
        }
    });

    (feiraInRange || []).forEach(f => {
        const range = getFeiraDateRange(f);
        const date = formatFeiraDateLabel(f);
        const sortKey = range ? range.start.getTime() : 0;
        const nome = f.nome || 'Evento';
        const itens = Array.isArray(f.itens) ? f.itens.filter(i => (parseFloat(i.valor) || 0) > 0) : [];
        if (itens.length > 0) {
            itens.forEach(item => {
                const cat = DRE_FEIRA_CATEGORIAS[item.categoria] || 'Outros';
                const desc = [nome, item.descricao || cat].filter(Boolean).join(' — ');
                push(sortKey, date, 'Eventos', cat, desc, parseFloat(item.valor) || 0);
            });
            const diff = getFeiraCostTotal(f) - itens.reduce((s, i) => s + (parseFloat(i.valor) || 0), 0);
            if (Math.abs(diff) > 0.005) {
                push(sortKey, date, 'Eventos', 'Eventos', `${nome} — Ajuste de totais`, diff);
            }
        } else {
            const cats = [
                ['evento', parseFloat(f.pagamento) || 0],
                ['alimentacao', parseFloat(f.alimentacao) || 0],
                ['deslocamento', parseFloat(f.deslocamento) || 0],
                ['outros', parseFloat(f.outros) || 0]
            ];
            cats.forEach(([cat, valor]) => {
                if (valor > 0) push(sortKey, date, 'Eventos', DRE_FEIRA_CATEGORIAS[cat], nome, valor);
            });
        }
    });

    lines.sort((a, b) => a.sortKey - b.sortKey || a.origem.localeCompare(b.origem, 'pt-BR'));
    const totalDetalhado = lines.reduce((s, l) => s + l.valor, 0);
    const setText = (id, value) => { const el = document.getElementById(id); if (el) el.textContent = value; };
    setText('dre-balanco-total', formatCurrency(totalDetalhado));

    const resumoEl = document.getElementById('dre-balanco-resumo');
    if (resumoEl) {
        const origens = ['PDV', 'Serviços', 'Revenda', 'Eventos'];
        resumoEl.innerHTML = origens.map(o => {
            const sub = lines.filter(l => l.origem === o).reduce((s, l) => s + l.valor, 0);
            return `<span class="text-xs px-2 py-1 rounded bg-[var(--bg-secondary)] border border-[var(--border-color)]">${o}: <strong>${formatCurrency(sub)}</strong></span>`;
        }).join('');
    }

    if (lines.length === 0) {
        tbody.innerHTML = '<tr><td colspan="6" class="p-3 text-center text-gray-500">Sem custos no período.</td></tr>';
    } else {
        tbody.innerHTML = lines.map(l => {
            const pct = totalDetalhado > 0 ? (l.valor / totalDetalhado) * 100 : 0;
            return `<tr class="border-b border-[var(--border-color)] hover:bg-[var(--bg-primary)]">
                <td class="p-2 whitespace-nowrap">${escapeHtml(l.date)}</td>
                <td class="p-2">${escapeHtml(l.origem)}</td>
                <td class="p-2">${escapeHtml(l.categoria)}</td>
                <td class="p-2 text-[var(--text-secondary)]">${escapeHtml(l.descricao)}</td>
                <td class="p-2 text-right ${l.valor < 0 ? 'text-amber-600' : 'text-red-600'} font-medium">${formatCurrency(l.valor)}</td>
                <td class="p-2 text-right text-[var(--text-secondary)]">${pct.toFixed(1)}%</td>
            </tr>`;
        }).join('');
    }

    const diff = totalDetalhado - custosTotais;
    const ok = Math.abs(diff) < 0.01;
    const confEl = document.getElementById('dre-balanco-conferencia');
    if (confEl) {
        confEl.className = `text-xs mt-3 ${ok ? 'text-green-700' : 'text-red-600 font-semibold'}`;
        confEl.textContent = `Conferência: ${formatCurrency(totalDetalhado)} (itens) - ${formatCurrency(custosTotais)} (Custos Totais do DRE) = ${formatCurrency(diff)} | Receita Bruta ${formatCurrency(receitaBruta)} - Custos ${formatCurrency(custosTotais)} = Resultado Líquido ${formatCurrency(lucroLiquido)}`;
    }
}

// ===================================================================================
// DASHBOARD - Gr\u01edficos e m\u01f8tricas
// ===================================================================================

function renderDashboard() {
    const startOfToday = new Date();
    startOfToday.setHours(0, 0, 0, 0);
    const endOfToday = new Date();
    endOfToday.setHours(23, 59, 59, 999);

    const now = new Date();
    const startOfMonth = new Date(now.getFullYear(), now.getMonth(), 1);

    const todaysTransactions = transactions.filter(t =>
        t.date >= startOfToday.getTime() &&
        t.date <= endOfToday.getTime() &&
        t.type === 'venda' && !t.reversed
    );

    const monthTransactions = transactions.filter(t =>
        t.date >= startOfMonth.getTime() &&
        t.date <= endOfToday.getTime() &&
        t.type === 'venda' && !t.reversed
    );

    const todaysServices = serviceTransactions.filter(st =>
        st.date >= startOfToday.getTime() && st.date <= endOfToday.getTime()
    );

    const monthServices = serviceTransactions.filter(st =>
        st.date >= startOfMonth.getTime() && st.date <= endOfToday.getTime()
    );

    const todaysResale = productTransactions.filter(pt =>
        pt.tipo === 'venda' && pt.date >= startOfToday.getTime() && pt.date <= endOfToday.getTime()
    );

    const monthResale = productTransactions.filter(pt =>
        pt.tipo === 'venda' && pt.date >= startOfMonth.getTime() && pt.date <= endOfToday.getTime()
    );

    const resaleAmountToday = todaysResale.reduce((sum, pt) => sum + (parseFloat(pt.valor) || 0), 0);
    const resaleProfitToday = todaysResale.reduce((sum, pt) => sum + (parseFloat(pt.lucro) || 0), 0);
    const resaleAmountMonth = monthResale.reduce((sum, pt) => sum + (parseFloat(pt.valor) || 0), 0);
    const resaleProfitMonth = monthResale.reduce((sum, pt) => sum + (parseFloat(pt.lucro) || 0), 0);
    const resaleCostMonth = monthResale.reduce((sum, pt) => sum + ((parseFloat(pt.valor) || 0) - (parseFloat(pt.lucro) || 0)), 0);
    const resaleQtyMonth = monthResale.reduce((sum, pt) => sum + (parseFloat(pt.quantity) || 0), 0);

    const serviceAmountToday = todaysServices.reduce((sum, st) => sum + (parseFloat(st.received) || 0), 0);
    const serviceProfitToday = todaysServices.reduce((sum, st) => sum + getServiceProfit(st), 0);
    const serviceAmountMonth = monthServices.reduce((sum, st) => sum + (parseFloat(st.received) || 0), 0);
    const serviceProfitMonth = monthServices.reduce((sum, st) => sum + getServiceProfit(st), 0);
    const serviceCostMonth = monthServices.reduce((sum, st) => sum + getServiceCostTotal(st), 0);

    const saleEffectiveAmount = (s) => {
        if (s.type !== 'venda') return s.amount;
        const recebimentos = transactions.filter(r =>
            r.type === 'recebimento' && r.description && r.description.includes(`#${s.id}`)
        );
        const totalRecebido = recebimentos.reduce((sum, r) => sum + (r.amount || 0), 0);
        return (s.amount || 0) + totalRecebido;
    };

    const salesToday = todaysTransactions.reduce((sum, t) => sum + saleEffectiveAmount(t), 0) + serviceAmountToday + resaleAmountToday;
    const profitToday = todaysTransactions.reduce((sum, t) => sum + (saleEffectiveAmount(t) - (t.cost || 0)), 0) + serviceProfitToday + resaleProfitToday;
    const unpaidAmount = transactions.filter(t => t.status === 'Não Pago' && !t.reversed).reduce((sum, t) => sum + (t.amount || 0), 0);
    const salesCountToday = todaysTransactions.length + todaysServices.length + todaysResale.length;
    const averageTicket = salesCountToday > 0 ? salesToday / salesCountToday : 0;

    const productSalesMonth = monthTransactions.reduce((sum, t) => sum + saleEffectiveAmount(t), 0) + resaleAmountMonth;
    const productProfitMonth = monthTransactions.reduce((sum, t) => sum + (saleEffectiveAmount(t) - (t.cost || 0)), 0) + resaleProfitMonth;
    const productCostMonth = monthTransactions.reduce((sum, t) => sum + (t.cost || 0), 0) + resaleCostMonth;
    const salesMonth = productSalesMonth + serviceAmountMonth;
    const profitMonth = productProfitMonth + serviceProfitMonth;
    const costMonth = productCostMonth + serviceCostMonth;
    const salesCountMonth = monthTransactions.length + monthServices.length + monthResale.length;
    const avgTicketMonth = salesCountMonth > 0 ? salesMonth / salesCountMonth : 0;
    const productsSoldMonth = monthTransactions.reduce((sum, t) => sum + (t.items ? t.items.reduce((s, i) => s + i.quantity, 0) : 0), 0) + resaleQtyMonth;
    const markupMonth = productCostMonth > 0 ? (productProfitMonth / productCostMonth) * 100 : 0;
    const marginMonth = salesMonth > 0 ? (profitMonth / salesMonth) * 100 : 0;

    const budgetsThisMonth = savedBudgets.filter(b => {
        if (!b.date) return false;
        const d = new Date(b.date + 'T00:00:00');
        return d >= startOfMonth && d <= endOfToday;
    });

    document.getElementById('kpi-sales-today').textContent = formatCurrency(salesToday);
    document.getElementById('kpi-profit-today').textContent = formatCurrency(profitToday);
    document.getElementById('kpi-unpaid').textContent = formatCurrency(unpaidAmount);
    document.getElementById('kpi-avg-ticket').textContent = formatCurrency(averageTicket);
    document.getElementById('kpi-sales-month').textContent = formatCurrency(salesMonth);
    document.getElementById('kpi-profit-month').textContent = formatCurrency(profitMonth);
    document.getElementById('kpi-avg-ticket-month').textContent = formatCurrency(avgTicketMonth);
    document.getElementById('kpi-products-sold-month').textContent = productsSoldMonth;
    document.getElementById('kpi-services-month').textContent = monthServices.length;
    document.getElementById('kpi-markup-month').textContent = markupMonth.toFixed(2) + '%';
    document.getElementById('kpi-margin-month').textContent = marginMonth.toFixed(2) + '%';
    document.getElementById('kpi-budgets-month').textContent = budgetsThisMonth.length;
    document.getElementById('kpi-drafts-pending').textContent = rascunhos.length;

    const recentTransactionsList = document.getElementById('recent-transactions-list');
    if (recentTransactionsList) {
        const recentActivities = [
            ...transactions.map(t => ({ date: t.date, kind: 't', data: t })),
            ...serviceTransactions.map(st => ({ date: st.date, kind: 's', data: st })),
            ...productTransactions.map(pt => ({ date: pt.date, kind: 'p', data: pt }))
        ].sort((a, b) => b.date - a.date).slice(0, 5);
        renderTransactionList(recentTransactionsList,
            recentActivities.filter(a => a.kind === 't').map(a => a.data),
            recentActivities.filter(a => a.kind === 's').map(a => a.data),
            recentActivities.filter(a => a.kind === 'p').map(a => a.data));
    }

    renderSalesTrendChart(monthTransactions, monthServices, monthResale);
    renderBudgetTypeChart(budgetsThisMonth);
    renderSalesTypeChart(monthTransactions);
    renderSalesCategoryChart(monthTransactions);
    renderTopProducts(monthTransactions, monthResale);
}

function renderSalesTrendChart(monthTransactions, monthServices, monthResale) {
    const canvas = document.getElementById('chart-sales-trend');
    if (!canvas) return;
    if (dashboardSalesChart) { dashboardSalesChart.destroy(); dashboardSalesChart = null; }

    const now = new Date();
    const daysInMonth = new Date(now.getFullYear(), now.getMonth() + 1, 0).getDate();
    const dailySales = {};
    for (let d = 1; d <= daysInMonth; d++) {
        dailySales[d] = 0;
    }
    monthTransactions.forEach(t => {
        const d = new Date(t.date);
        const day = d.getDate();
        dailySales[day] = (dailySales[day] || 0) + t.amount;
    });
    (monthServices || []).forEach(st => {
        const d = new Date(st.date);
        const day = d.getDate();
        dailySales[day] = (dailySales[day] || 0) + (parseFloat(st.received) || 0);
    });
    (monthResale || []).forEach(pt => {
        const d = new Date(pt.date);
        const day = d.getDate();
        dailySales[day] = (dailySales[day] || 0) + (parseFloat(pt.valor) || 0);
    });

    const labels = Object.keys(dailySales).map(d => parseInt(d));
    const values = labels.map(d => dailySales[d]);

    const ctx = canvas.getContext('2d');
    dashboardSalesChart = new Chart(ctx, {
        type: 'bar',
        data: {
            labels: labels.map(d => d.toString()),
            datasets: [{
                label: 'Vendas (R$)',
                data: values,
                backgroundColor: 'rgba(59, 130, 246, 0.6)',
                borderColor: 'rgba(59, 130, 246, 1)',
                borderWidth: 1,
                borderRadius: 4
            }]
        },
        options: {
            responsive: true,
            maintainAspectRatio: false,
            plugins: {
                legend: { display: false },
                tooltip: {
                    callbacks: {
                        label: ctx => 'R$ ' + ctx.parsed.y.toFixed(2)
                    }
                }
            },
            scales: {
                x: { title: { display: true, text: 'Dia do Mês' } },
                y: { beginAtZero: true, title: { display: true, text: 'Valor (R$)' } }
            }
        }
    });
}

function renderBudgetTypeChart(budgetsThisMonth) {
    const canvas = document.getElementById('chart-budget-types');
    if (!canvas) return;
    if (dashboardBudgetChart) { dashboardBudgetChart.destroy(); dashboardBudgetChart = null; }

    const counts = {
        grafica: 0, impressao3d: 0, misto: 0,
        grafica_marketplace: 0, impressao3d_marketplace: 0, misto_marketplace: 0
    };
    budgetsThisMonth.forEach(b => {
        const modo = b.modoCalculo || 'grafica';
        if (counts[modo] !== undefined) counts[modo]++;
    });

    const hasData = Object.values(counts).some(v => v > 0);
    if (!hasData) {
        const ctx = canvas.getContext('2d');
        dashboardBudgetChart = new Chart(ctx, {
            type: 'doughnut',
            data: {
                labels: ['Gráfica', 'Impressão 3D', 'Misto'],
                datasets: [{ data: [1], backgroundColor: ['#e5e7eb'], borderWidth: 0 }]
            },
            options: {
                responsive: true,
                maintainAspectRatio: false,
                plugins: {
                    legend: { position: 'bottom' },
                    tooltip: { enabled: false }
                }
            }
        });
        return;
    }

    const labels = ['Gráfica', 'Impressão 3D', 'Misto', 'Gráfica+MP', '3D+MP', 'Misto+MP'];
    const data = [
        counts.grafica, counts.impressao3d, counts.misto,
        counts.grafica_marketplace, counts.impressao3d_marketplace, counts.misto_marketplace
    ];
    const colors = ['#3b82f6', '#a855f7', '#22c55e', '#f59e0b', '#ec4899', '#14b8a6'];

    const ctx = canvas.getContext('2d');
    dashboardBudgetChart = new Chart(ctx, {
        type: 'doughnut',
        data: {
            labels,
            datasets: [{
                data,
                backgroundColor: colors,
                borderWidth: 2,
                borderColor: '#fff'
            }]
        },
        options: {
            responsive: true,
            maintainAspectRatio: false,
            plugins: {
                legend: { position: 'bottom' },
                tooltip: {
                    callbacks: {
                        label: ctx => ctx.label + ': ' + ctx.parsed + ' orçamentos'
                    }
                }
            }
        }
    });
}

function renderSalesTypeChart(monthTransactions) {
    const canvas = document.getElementById('chart-sales-types');
    if (!canvas) return;
    if (dashboardSalesTypeChart) { dashboardSalesTypeChart.destroy(); dashboardSalesTypeChart = null; }

    const amounts = {
        grafica: 0, impressao3d: 0, misto: 0,
        grafica_marketplace: 0, impressao3d_marketplace: 0, misto_marketplace: 0
    };
    monthTransactions.forEach(t => {
        const modo = t.modoCalculo || 'grafica';
        if (amounts[modo] !== undefined) amounts[modo] += t.amount;
    });

    const hasData = Object.values(amounts).some(v => v > 0);
    if (!hasData) {
        const ctx = canvas.getContext('2d');
        dashboardSalesTypeChart = new Chart(ctx, {
            type: 'doughnut',
            data: {
                labels: ['Gráfica', 'Impressão 3D', 'Misto'],
                datasets: [{ data: [1], backgroundColor: ['#e5e7eb'], borderWidth: 0 }]
            },
            options: {
                responsive: true, maintainAspectRatio: false,
                plugins: { legend: { position: 'bottom' }, tooltip: { enabled: false } }
            }
        });
        return;
    }

    const labelsSales = ['Gráfica', 'Impressão 3D', 'Misto', 'Gráfica+MP', '3D+MP', 'Misto+MP'];
    const dataSales = [
        amounts.grafica, amounts.impressao3d, amounts.misto,
        amounts.grafica_marketplace, amounts.impressao3d_marketplace, amounts.misto_marketplace
    ];
    const colorsSales = ['#3b82f6', '#a855f7', '#22c55e', '#f59e0b', '#ec4899', '#14b8a6'];

    const ctx = canvas.getContext('2d');
    dashboardSalesTypeChart = new Chart(ctx, {
        type: 'doughnut',
        data: {
            labels: labelsSales,
            datasets: [{
                data: dataSales,
                backgroundColor: colorsSales,
                borderWidth: 2, borderColor: '#fff'
            }]
        },
        options: {
            responsive: true, maintainAspectRatio: false,
            plugins: {
                legend: { position: 'bottom' },
                tooltip: {
                    callbacks: {
                        label: ctx => ctx.label + ': ' + formatCurrency(ctx.parsed)
                    }
                }
            }
        }
    });
}

function renderTopProducts(monthTransactions, monthResale) {
    const container = document.getElementById('top-products-list');
    if (!container) return;

    const productCount = {};
    const productRevenue = {};

    monthTransactions.forEach(t => {
        if (t.items) {
            t.items.forEach(item => {
                const name = item.name || item.productName || 'Desconhecido';
                productCount[name] = (productCount[name] || 0) + (item.quantity || 1);
                const itemTotal = (item.price || 0) * (item.quantity || 1);
                productRevenue[name] = (productRevenue[name] || 0) + itemTotal;
            });
        }
    });

    (monthResale || []).forEach(pt => {
        const prod = resaleProducts.find(p => p.id === pt.productId);
        const name = (prod ? prod.name : 'Produto Excluído') + ' (Revenda)';
        productCount[name] = (productCount[name] || 0) + (parseFloat(pt.quantity) || 0);
        productRevenue[name] = (productRevenue[name] || 0) + (parseFloat(pt.valor) || 0);
    });

    const sorted = Object.keys(productCount).sort((a, b) => productRevenue[b] - productRevenue[a]);
    const top5 = sorted.slice(0, 5);

    if (top5.length === 0) {
        container.innerHTML = '<p class="text-center text-gray-500 mt-4">Nenhuma venda neste período.</p>';
        return;
    }

    let html = `<table class="w-full text-sm">
        <thead><tr class="border-b text-[var(--text-secondary)]">
            <th class="p-2 text-left">Produto</th>
            <th class="p-2 text-right">Qtd</th>
            <th class="p-2 text-right">Receita</th>
        </tr></thead><tbody>`;
    top5.forEach(name => {
        html += `<tr class="border-b hover:bg-[var(--bg-tertiary)]">
            <td class="p-2 font-medium">${name}</td>
            <td class="p-2 text-right">${productCount[name]}</td>
            <td class="p-2 text-right text-green-600 font-semibold">${formatCurrency(productRevenue[name])}</td>
        </tr>`;
    });
    html += '</tbody></table>';
    container.innerHTML = html;
}

// ===================================================================================
// MÓDULO DE SERVIÇOS (Uber, Bicos, etc.) + GRÁFICO DE PIZZA POR CATEGORIA
// ===================================================================================

function getServiceCostTotal(st) {
    return (st.costs || []).reduce((sum, c) => sum + (parseFloat(c.value) || 0), 0);
}

function getServiceProfit(st) {
    return (parseFloat(st.received) || 0) - getServiceCostTotal(st);
}

function getServiceCategoryName(catId) {
    const c = serviceCategories.find(c => c.id === catId);
    return c ? c.name : 'Sem Categoria';
}

function renderSalesCategoryChart(monthTransactions) {
    const canvas = document.getElementById('chart-sales-category');
    if (!canvas) return;
    if (dashboardSalesCategoryChart) { dashboardSalesCategoryChart.destroy(); dashboardSalesCategoryChart = null; }

    const colors = ['#3b82f6', '#a855f7', '#22c55e', '#f59e0b', '#ec4899', '#14b8a6', '#6366f1', '#ef4444', '#10b981', '#f97316'];
    const labels = [];
    const data = [];
    const bgColors = [];
    let colorIndex = 0;

    const startOfMonth = new Date();
    startOfMonth.setDate(1);
    startOfMonth.setHours(0, 0, 0, 0);
    const endOfToday = new Date();
    endOfToday.setHours(23, 59, 59, 999);
    const periodStart = startOfMonth.getTime();
    const periodEnd = endOfToday.getTime();

    const byCat = {};
    monthTransactions.forEach(t => {
        if (!t.items) return;
        t.items.forEach(item => {
            const product = products.find(p => String(p.id) === String(item.id));
            const catId = product && product.categoryId != null ? product.categoryId : 'unknown';
            const itemTotal = (parseFloat(item.price) || 0) * (parseFloat(item.quantity) || 1);
            byCat[catId] = (byCat[catId] || 0) + itemTotal;
        });
    });

    Object.keys(byCat).forEach(catId => {
        const value = byCat[catId];
        if (value > 0) {
            const cat = categories.find(c => c.id == catId);
            labels.push(cat ? cat.name : 'Sem Categoria');
            data.push(value);
            bgColors.push(colors[colorIndex++ % colors.length]);
        }
    });

    const produtosResale = productTransactions
        .filter(pt => pt.tipo === 'venda' && pt.date >= periodStart && pt.date <= periodEnd)
        .reduce((s, pt) => s + (parseFloat(pt.valor) || 0), 0);
    if (produtosResale > 0) {
        labels.push('Produtos');
        data.push(produtosResale);
        bgColors.push(colors[colorIndex++ % colors.length]);
    }

    const servicos = serviceTransactions
        .filter(st => st.date >= periodStart && st.date <= periodEnd)
        .reduce((s, st) => s + (parseFloat(st.received) || 0), 0);
    if (servicos > 0) {
        labels.push('Serviços');
        data.push(servicos);
        bgColors.push(colors[colorIndex++ % colors.length]);
    }

    if (data.length === 0) {
        const ctx = canvas.getContext('2d');
        dashboardSalesCategoryChart = new Chart(ctx, {
            type: 'doughnut',
            data: {
                labels: ['Vendas'],
                datasets: [{ data: [1], backgroundColor: ['#e5e7eb'], borderWidth: 0 }]
            },
            options: {
                responsive: true, maintainAspectRatio: false,
                plugins: { legend: { position: 'bottom' }, tooltip: { enabled: false } }
            }
        });
        return;
    }

    const ctx = canvas.getContext('2d');
    dashboardSalesCategoryChart = new Chart(ctx, {
        type: 'doughnut',
        data: {
            labels,
            datasets: [{
                data,
                backgroundColor: bgColors,
                borderWidth: 2, borderColor: '#fff'
            }]
        },
        options: {
            responsive: true, maintainAspectRatio: false,
            plugins: {
                legend: { position: 'bottom' },
                tooltip: {
                    callbacks: {
                        label: ctx => ctx.label + ': ' + formatCurrency(ctx.parsed)
                    }
                }
            }
        }
    });
}

// --- CATEGORIAS DE SERVIÇOS ---

function renderServiceCategoriesManagement() {
    const list = document.getElementById('servico-categorias-list');
    if (!list) return;
    list.innerHTML = '';
    if (serviceCategories.length === 0) {
        list.innerHTML = '<p class="text-center text-gray-500 py-2">Nenhuma categoria cadastrada.</p>';
        return;
    }
    serviceCategories.forEach(cat => {
        const serviceCount = services.filter(s => s.categoryId === cat.id).length;
        list.innerHTML += `<div class="flex justify-between items-center p-2 border-b border-[var(--border-color)]"><p>${cat.name} <span class="text-sm text-[var(--text-secondary)]">(${serviceCount} serviços)</span></p><div><button data-id="${cat.id}" class="edit-servico-categoria-btn text-blue-500 hover:text-blue-700 p-1"><i class="fas fa-edit"></i></button><button data-id="${cat.id}" class="delete-servico-categoria-btn text-red-500 hover:text-red-700 p-1"><i class="fas fa-trash"></i></button></div></div>`;
    });
}

function populateServiceCategorySelects() {
    const selects = ['servicoCategoria'];
    selects.forEach(name => {
        const select = document.querySelector(`#servico-form select[name="${name}"]`);
        if (!select) return;
        select.innerHTML = '<option value="">Sem Categoria</option>';
        serviceCategories.forEach(cat => {
            select.innerHTML += `<option value="${cat.id}">${cat.name}</option>`;
        });
    });
}

async function addServiceCategory(name) {
    if (!name.trim()) { showToast('O nome da categoria não pode estar vazio.', 'error'); return; }
    if (serviceCategories.some(c => c.name.toLowerCase() === name.toLowerCase())) { showToast('Categoria já existe.', 'error'); return; }

    toggleLoading(true);
    try {
        const { error } = await supabaseClient.from('servico_categorias').insert([{ id: Date.now(), nome: name.trim() }]);
        if (error) throw error;
        showToast('Categoria adicionada!', 'success');
        await loadDataFromSupabase();
        renderServiceCategoriesManagement();
    } catch (error) {
        console.error("Erro ao salvar categoria de serviço:", error);
        showToast('Erro ao salvar categoria no banco.', 'error');
    } finally {
        toggleLoading(false);
    }
}

function openEditServiceCategoryModal(categoryId) {
    const category = serviceCategories.find(c => c.id === categoryId);
    if (!category) return;
    const form = document.getElementById('edit-servico-categoria-form');
    form.elements.servicoCategoryId.value = category.id;
    form.elements.servicoCategoryName.value = category.name;
    openModal('modal-edit-servico-categoria');
}

async function handleEditServiceCategory(e) {
    e.preventDefault();
    const form = e.target;
    const categoryId = parseInt(form.elements.servicoCategoryId.value);
    const newName = form.elements.servicoCategoryName.value;

    toggleLoading(true);
    try {
        const { error } = await supabaseClient
            .from('servico_categorias')
            .update({ nome: newName })
            .eq('id', categoryId);
        if (error) throw error;
        showToast('Categoria atualizada!', 'success');
        closeModal('modal-edit-servico-categoria');
        await loadDataFromSupabase();
        renderServiceCategoriesManagement();
    } catch (error) {
        console.error("Erro ao editar categoria de serviço:", error);
        showToast("Erro ao atualizar categoria.", "error");
    } finally {
        toggleLoading(false);
    }
}

function deleteServiceCategory(categoryId) {
    openConfirmationModal('Excluir Categoria de Serviço?', 'Os serviços desta categoria ficarão sem categoria. Deseja continuar?', async () => {
        toggleLoading(true);
        try {
            await supabaseClient.from('servicos').update({ categoria_id: null }).eq('categoria_id', categoryId);
            const { error } = await supabaseClient.from('servico_categorias').delete().eq('id', categoryId);
            if (error) throw error;
            showToast('Categoria excluída com sucesso.', 'success');
            await loadDataFromSupabase();
            renderServiceCategoriesManagement();
        } catch (error) {
            console.error("Erro ao excluir categoria de serviço:", error);
            showToast('Erro ao excluir categoria no banco.', 'error');
        } finally {
            toggleLoading(false);
        }
    });
}

// --- CUSTOS (linhas dinâmicas) ---

function addServiceCostRow(containerId, name = '', value = '') {
    const container = document.getElementById(containerId);
    if (!container) return;
    const row = document.createElement('div');
    row.className = 'service-cost-row grid grid-cols-[1fr_1fr_auto] gap-2 items-center';
    row.innerHTML = `
        <input type="text" class="service-cost-name w-full border rounded p-1.5 text-sm bg-[var(--bg-secondary)]" placeholder="Custo (ex: Combustível)" value="${name}">
        <input type="number" class="service-cost-value w-full border rounded p-1.5 text-sm bg-[var(--bg-secondary)]" placeholder="Valor (R$)" step="0.01" min="0" value="${value}">
        <button type="button" class="remove-service-cost-btn text-red-500 hover:text-red-700 p-1" title="Remover custo"><i class="fas fa-times"></i></button>
    `;
    container.appendChild(row);
    updateServiceTransacaoSummary();
    updateProductTransacaoSummary();
}

function handleRemoveServiceCostRow(e) {
    const btn = e.target.closest('.remove-service-cost-btn');
    if (btn) btn.closest('.service-cost-row').remove();
    updateServiceTransacaoSummary();
    updateProductTransacaoSummary();
}

function collectServiceCostRows(containerId) {
    const container = document.getElementById(containerId);
    if (!container) return [];
    const costs = [];
    container.querySelectorAll('.service-cost-row').forEach(row => {
        const name = row.querySelector('.service-cost-name').value.trim();
        const value = parseFloat(row.querySelector('.service-cost-value').value) || 0;
        if (name) costs.push({ name, value });
        else if (value > 0) costs.push({ name: 'Custo', value });
    });
    return costs;
}

function updateServiceTransacaoSummary() {
    const totalCostsEl = document.getElementById('transacao-total-custos');
    if (!totalCostsEl) return;
    const costs = collectServiceCostRows('transacao-custos-container');
    const totalCosts = costs.reduce((s, c) => s + c.value, 0);
    const receivedInput = document.getElementById('transacao-valor-input');
    const received = receivedInput ? (parseFloat(receivedInput.value) || 0) : 0;
    const lucroEl = document.getElementById('transacao-total-lucro');
    const receivedEl = document.getElementById('transacao-total-recebido');
    totalCostsEl.textContent = formatCurrency(totalCosts);
    if (receivedEl) receivedEl.textContent = formatCurrency(received);
    if (lucroEl) lucroEl.textContent = formatCurrency(received - totalCosts);
}

// --- SERVIÇOS (CRUD) ---

async function addService(name, categoryId, baseValue, costs) {
    if (!name.trim()) { showToast('Informe o nome do serviço.', 'error'); return; }

    toggleLoading(true);
    try {
        const { error } = await supabaseClient.from('servicos').insert([{
            id: Date.now(),
            nome: name.trim(),
            categoria_id: categoryId ? parseInt(categoryId) : null,
            valor_base: parseFloat(baseValue) || 0,
            custos_json: JSON.stringify(costs || [])
        }]);
        if (error) throw error;
        showToast('Serviço adicionado!', 'success');
        closeModal('modal-servico');
        await loadDataFromSupabase();
        renderServicesView();
    } catch (error) {
        console.error("Erro ao salvar serviço:", error);
        showToast('Erro ao salvar serviço no banco.', 'error');
    } finally {
        toggleLoading(false);
    }
}

async function editService(id, name, categoryId, baseValue, costs) {
    if (!name.trim()) { showToast('Informe o nome do serviço.', 'error'); return; }

    toggleLoading(true);
    try {
        const { error } = await supabaseClient.from('servicos')
            .update({
                nome: name.trim(),
                categoria_id: categoryId ? parseInt(categoryId) : null,
                valor_base: parseFloat(baseValue) || 0,
                custos_json: JSON.stringify(costs || [])
            })
            .eq('id', id);
        if (error) throw error;
        showToast('Serviço atualizado!', 'success');
        closeModal('modal-servico');
        await loadDataFromSupabase();
        renderServicesView();
    } catch (error) {
        console.error("Erro ao editar serviço:", error);
        showToast('Erro ao atualizar serviço no banco.', 'error');
    } finally {
        toggleLoading(false);
    }
}

function openEditServiceModal(serviceId) {
    const service = services.find(s => s.id === serviceId);
    if (!service) return;
    const form = document.getElementById('servico-form');
    form.reset();
    form.elements.servicoId.value = service.id;
    document.getElementById('servico-modal-title').textContent = 'Editar Serviço';
    form.elements.servicoNome.value = service.name;
    populateServiceCategorySelects();
    form.elements.servicoCategoria.value = service.categoryId || '';
    form.elements.servicoValorBase.value = service.baseValue || '';
    const container = document.getElementById('servico-custos-container');
    container.innerHTML = '';
    if (service.costs && service.costs.length > 0) {
        service.costs.forEach(c => addServiceCostRow('servico-custos-container', c.name, c.value));
    } else {
        addServiceCostRow('servico-custos-container');
    }
    openModal('modal-servico');
}

function deleteService(serviceId) {
    openConfirmationModal('Excluir Serviço?', 'O serviço será removido. Os serviços realizados vinculados serão mantidos como "Serviço Excluído". Deseja continuar?', async () => {
        toggleLoading(true);
        try {
            const { error } = await supabaseClient.from('servicos').delete().eq('id', serviceId);
            if (error) throw error;
            showToast('Serviço excluído com sucesso.', 'success');
            await loadDataFromSupabase();
            renderServicesView();
        } catch (error) {
            console.error("Erro ao excluir serviço:", error);
            showToast('Erro ao excluir serviço no banco.', 'error');
        } finally {
            toggleLoading(false);
        }
    });
}

// --- SERVIÇOS REALIZADOS (transações) ---

function renderServicesView() {
    renderServicesList();
    renderServiceTransactionsList();
}

function renderServicesList() {
    const list = document.getElementById('servicos-list');
    if (!list) return;
    if (services.length === 0) {
        list.innerHTML = '<p class="text-center text-gray-500 py-4">Nenhum serviço cadastrado.</p>';
        return;
    }
    let html = `<table class="w-full text-left text-sm"><thead><tr class="border-b">
        <th class="p-2">Serviço</th><th class="p-2">Categoria</th>
        <th class="p-2 text-right">Valor Base</th><th class="p-2 text-right">Custos Padrão</th>
        <th class="p-2 text-right">Lucro Base</th><th class="p-2 text-center">Ações</th>
    </tr></thead><tbody>`;
    services.forEach(s => {
        const totalCosts = (s.costs || []).reduce((sum, c) => sum + (parseFloat(c.value) || 0), 0);
        const baseLucro = (parseFloat(s.baseValue) || 0) - totalCosts;
        const costNames = (s.costs || []).map(c => c.name).join(', ');
        html += `<tr class="border-b hover:bg-[var(--bg-tertiary)]">
            <td class="p-2 font-medium">${s.name}</td>
            <td class="p-2">${getServiceCategoryName(s.categoryId)}</td>
            <td class="p-2 text-right">${formatCurrency(s.baseValue)}</td>
            <td class="p-2 text-right text-red-500">${formatCurrency(totalCosts)} ${costNames ? `<span class="text-xs text-[var(--text-tertiary)]">(${costNames})</span>` : ''}</td>
            <td class="p-2 text-right ${baseLucro >= 0 ? 'text-green-600' : 'text-red-600'}">${formatCurrency(baseLucro)}</td>
            <td class="p-2 text-center whitespace-nowrap">
                <button data-id="${s.id}" class="edit-servico-btn text-blue-500 p-1" title="Editar"><i class="fas fa-edit"></i></button>
                <button data-id="${s.id}" class="delete-servico-btn text-red-500 p-1" title="Excluir"><i class="fas fa-trash"></i></button>
            </td></tr>`;
    });
    html += '</tbody></table>';
    list.innerHTML = html;
}

function renderServiceTransactionsList() {
    const list = document.getElementById('servico-transacoes-list');
    if (!list) return;
    const sorted = [...serviceTransactions].sort((a, b) => b.date - a.date);
    if (sorted.length === 0) {
        list.innerHTML = '<p class="text-center text-gray-500 py-4">Nenhum serviço realizado registrado.</p>';
        return;
    }
    let totalRecebido = 0, totalCustos = 0, totalLucro = 0;
    let html = `<table class="w-full text-left text-sm"><thead><tr class="border-b">
        <th class="p-2">Data</th><th class="p-2">Serviço</th><th class="p-2">Categoria</th>
        <th class="p-2 text-right">Recebido</th><th class="p-2 text-right">Custos</th>
        <th class="p-2 text-right">Lucro</th><th class="p-2 text-center">Ações</th>
    </tr></thead><tbody>`;
    sorted.forEach(st => {
        const svc = services.find(s => s.id === st.serviceId);
        const totalCosts = (st.costs || []).reduce((sum, c) => sum + (parseFloat(c.value) || 0), 0);
        const lucro = (parseFloat(st.received) || 0) - totalCosts;
        totalRecebido += parseFloat(st.received) || 0;
        totalCustos += totalCosts;
        totalLucro += lucro;
        html += `<tr class="border-b hover:bg-[var(--bg-tertiary)]">
            <td class="p-2">${new Date(st.date).toLocaleString('pt-BR')}</td>
            <td class="p-2 font-medium">${svc ? svc.name : 'Serviço Excluído'}</td>
            <td class="p-2">${svc ? getServiceCategoryName(svc.categoryId) : '-'}</td>
            <td class="p-2 text-right text-blue-600">${formatCurrency(st.received)}</td>
            <td class="p-2 text-right text-red-500">${formatCurrency(totalCosts)}</td>
            <td class="p-2 text-right font-semibold ${lucro >= 0 ? 'text-green-600' : 'text-red-600'}">${formatCurrency(lucro)}</td>
            <td class="p-2 text-center whitespace-nowrap">
                <button data-id="${st.id}" class="edit-servico-transacao-btn text-blue-500 p-1" title="Editar"><i class="fas fa-edit"></i></button>
                <button data-id="${st.id}" class="delete-servico-transacao-btn text-red-500 p-1" title="Excluir"><i class="fas fa-trash"></i></button>
            </td></tr>`;
    });
    html += `</tbody><tfoot><tr class="border-t-2 font-bold">
        <td class="p-2" colspan="3">Total</td>
        <td class="p-2 text-right text-blue-600">${formatCurrency(totalRecebido)}</td>
        <td class="p-2 text-right text-red-500">${formatCurrency(totalCustos)}</td>
        <td class="p-2 text-right ${totalLucro >= 0 ? 'text-green-600' : 'text-red-600'}">${formatCurrency(totalLucro)}</td>
        <td class="p-2"></td>
    </tr></tfoot></table>`;
    list.innerHTML = html;
}

function populateServiceTransactionSelects() {
    const select = document.getElementById('transacao-servico-select');
    if (!select) return;
    select.innerHTML = '<option value="">Selecione um serviço...</option>';
    services.forEach(s => {
        select.innerHTML += `<option value="${s.id}">${s.name} (${getServiceCategoryName(s.categoryId)})</option>`;
    });
}

function prefillServiceTransactionForm(serviceId) {
    const svc = services.find(s => s.id == serviceId);
    const container = document.getElementById('transacao-custos-container');
    if (!container) return;
    container.innerHTML = '';
    if (svc && svc.costs && svc.costs.length > 0) {
        svc.costs.forEach(c => addServiceCostRow('transacao-custos-container', c.name, c.value));
    } else {
        addServiceCostRow('transacao-custos-container');
    }
    const valorInput = document.getElementById('transacao-valor-input');
    if (valorInput && !valorInput.value) valorInput.value = svc ? (svc.baseValue || '') : '';
    updateServiceTransacaoSummary();
}

function openNewServiceTransactionModal() {
    populateServiceTransactionSelects();
    const form = document.getElementById('servico-transacao-form');
    form.reset();
    form.elements.transacaoId.value = '';
    document.getElementById('transacao-custos-container').innerHTML = '';
    addServiceCostRow('transacao-custos-container');
    const dataInput = document.getElementById('transacao-data-input');
    if (dataInput) dataInput.value = localISOString();
    updateServiceTransacaoSummary();
}

function openEditServiceTransactionModal(transactionId) {
    const st = serviceTransactions.find(x => x.id === transactionId);
    if (!st) return;
    populateServiceTransactionSelects();
    const form = document.getElementById('servico-transacao-form');
    form.reset();
    form.elements.transacaoId.value = st.id;
    form.elements.transacaoServico.value = st.serviceId || '';
    const dataInput = document.getElementById('transacao-data-input');
    if (dataInput) dataInput.value = localISOString(new Date(st.date));
    const valorInput = document.getElementById('transacao-valor-input');
    if (valorInput) valorInput.value = st.received || '';
    form.elements.transacaoDescricao.value = st.description || '';
    const container = document.getElementById('transacao-custos-container');
    container.innerHTML = '';
    if (st.costs && st.costs.length > 0) {
        st.costs.forEach(c => addServiceCostRow('transacao-custos-container', c.name, c.value));
    } else {
        addServiceCostRow('transacao-custos-container');
    }
    updateServiceTransacaoSummary();
    openModal('modal-servico-transacao');
}

async function saveServiceTransaction(data) {
    const totalCosts = (data.costs || []).reduce((s, c) => s + (parseFloat(c.value) || 0), 0);
    const received = parseFloat(data.received) || 0;
    const lucro = received - totalCosts;
    const payload = {
        servico_id: parseInt(data.serviceId),
        data: data.date ? new Date(data.date).toISOString() : new Date().toISOString(),
        valor_recebido: received,
        custos_json: JSON.stringify(data.costs || []),
        lucro,
        descricao: (data.description || '').trim()
    };

    toggleLoading(true);
    try {
        if (data.id) {
            const { error } = await supabaseClient.from('servico_transacoes').update(payload).eq('id', data.id);
            if (error) throw error;
        } else {
            payload.id = Date.now();
            const { error } = await supabaseClient.from('servico_transacoes').insert([payload]);
            if (error) throw error;
        }
        showToast('Serviço registrado com sucesso!', 'success');
        closeModal('modal-servico-transacao');
        await loadDataFromSupabase();
        renderServicesView();
    } catch (error) {
        console.error("Erro ao salvar serviço realizado:", error);
        showToast('Erro ao salvar serviço no banco.', 'error');
    } finally {
        toggleLoading(false);
    }
}

function deleteServiceTransaction(transactionId) {
    openConfirmationModal('Excluir Registro de Serviço?', 'Esta ação é irreversível. Deseja continuar?', async () => {
        toggleLoading(true);
        try {
            const { error } = await supabaseClient.from('servico_transacoes').delete().eq('id', transactionId);
            if (error) throw error;
            showToast('Registro excluído com sucesso.', 'success');
            await loadDataFromSupabase();
            renderServicesView();
        } catch (error) {
            console.error("Erro ao excluir registro de serviço:", error);
            showToast('Erro ao excluir registro no banco.', 'error');
        } finally {
            toggleLoading(false);
        }
    });
}

// ===================================================================================
// MÓDULO DE PRODUTOS DE COMPRA E VENDA (Revenda)
// ===================================================================================

function getProductCategoryName(catId) {
    const c = productCategories.find(c => c.id === catId);
    return c ? c.name : 'Sem Categoria';
}

function getProductTotalCosts(product) {
    return (product.costs || []).reduce((sum, c) => sum + (parseFloat(c.value) || 0), 0);
}

// --- CATEGORIAS DE PRODUTOS ---

function renderProductCategoriesManagement() {
    const list = document.getElementById('produto-categorias-list');
    if (!list) return;
    list.innerHTML = '';
    if (productCategories.length === 0) {
        list.innerHTML = '<p class="text-center text-gray-500 py-2">Nenhuma categoria cadastrada.</p>';
        return;
    }
    productCategories.forEach(cat => {
        const productCount = resaleProducts.filter(p => p.categoryId === cat.id).length;
        list.innerHTML += `<div class="flex justify-between items-center p-2 border-b border-[var(--border-color)]"><p>${cat.name} <span class="text-sm text-[var(--text-secondary)]">(${productCount} produtos)</span></p><div><button data-id="${cat.id}" class="edit-produto-categoria-btn text-blue-500 hover:text-blue-700 p-1"><i class="fas fa-edit"></i></button><button data-id="${cat.id}" class="delete-produto-categoria-btn text-red-500 hover:text-red-700 p-1"><i class="fas fa-trash"></i></button></div></div>`;
    });
}

function populateProductCategorySelects() {
    const select = document.querySelector('#produto-form select[name="produtoCategoria"]');
    if (!select) return;
    select.innerHTML = '<option value="">Sem Categoria</option>';
    productCategories.forEach(cat => {
        select.innerHTML += `<option value="${cat.id}">${cat.name}</option>`;
    });
}

async function addProductCategory(name) {
    if (!name.trim()) { showToast('O nome da categoria não pode estar vazio.', 'error'); return; }
    if (productCategories.some(c => c.name.toLowerCase() === name.toLowerCase())) { showToast('Categoria já existe.', 'error'); return; }

    toggleLoading(true);
    try {
        const { error } = await supabaseClient.from('produto_categorias').insert([{ id: Date.now(), nome: name.trim() }]);
        if (error) throw error;
        showToast('Categoria adicionada!', 'success');
        await loadDataFromSupabase();
        renderProductCategoriesManagement();
    } catch (error) {
        console.error("Erro ao salvar categoria de produto:", error);
        showToast('Erro ao salvar categoria no banco.', 'error');
    } finally {
        toggleLoading(false);
    }
}

function openEditProductCategoryModal(categoryId) {
    const category = productCategories.find(c => c.id === categoryId);
    if (!category) return;
    const form = document.getElementById('edit-produto-categoria-form');
    form.elements.produtoCategoryId.value = category.id;
    form.elements.produtoCategoryName.value = category.name;
    openModal('modal-edit-produto-categoria');
}

async function handleEditProductCategory(e) {
    e.preventDefault();
    const form = e.target;
    const categoryId = parseInt(form.elements.produtoCategoryId.value);
    const newName = form.elements.produtoCategoryName.value;

    toggleLoading(true);
    try {
        const { error } = await supabaseClient
            .from('produto_categorias')
            .update({ nome: newName })
            .eq('id', categoryId);
        if (error) throw error;
        showToast('Categoria atualizada!', 'success');
        closeModal('modal-edit-produto-categoria');
        await loadDataFromSupabase();
        renderProductCategoriesManagement();
    } catch (error) {
        console.error("Erro ao editar categoria de produto:", error);
        showToast("Erro ao atualizar categoria.", "error");
    } finally {
        toggleLoading(false);
    }
}

function deleteProductCategory(categoryId) {
    openConfirmationModal('Excluir Categoria de Produto?', 'Os produtos desta categoria ficarão sem categoria. Deseja continuar?', async () => {
        toggleLoading(true);
        try {
            await supabaseClient.from('produtos_revenda').update({ categoria_id: null }).eq('categoria_id', categoryId);
            const { error } = await supabaseClient.from('produto_categorias').delete().eq('id', categoryId);
            if (error) throw error;
            showToast('Categoria excluída com sucesso.', 'success');
            await loadDataFromSupabase();
            renderProductCategoriesManagement();
        } catch (error) {
            console.error("Erro ao excluir categoria de produto:", error);
            showToast('Erro ao excluir categoria no banco.', 'error');
        } finally {
            toggleLoading(false);
        }
    });
}

// --- PRODUTOS (CRUD) ---

async function addProductResale(name, categoryId, buyPrice, sellPrice, quantity, costs, purchaseDate) {
    if (!name.trim()) { showToast('Informe o nome do produto.', 'error'); return; }

    toggleLoading(true);
    try {
        const { error } = await supabaseClient.from('produtos_revenda').insert([{
            id: Date.now(),
            nome: name.trim(),
            categoria_id: categoryId ? parseInt(categoryId) : null,
            preco_compra: parseFloat(buyPrice) || 0,
            preco_venda: parseFloat(sellPrice) || 0,
            quantidade: parseFloat(quantity) || 0,
            custos_json: JSON.stringify(costs || []),
            data_compra: purchaseDate || null
        }]);
        if (error) throw error;
        showToast('Produto adicionado!', 'success');
        closeModal('modal-produto-cadastro');
        await loadDataFromSupabase();
        renderProductsView();
    } catch (error) {
        console.error("Erro ao salvar produto:", error);
        showToast('Erro ao salvar produto no banco.', 'error');
    } finally {
        toggleLoading(false);
    }
}

async function editProductResale(id, name, categoryId, buyPrice, sellPrice, quantity, costs, purchaseDate) {
    if (!name.trim()) { showToast('Informe o nome do produto.', 'error'); return; }

    toggleLoading(true);
    try {
        const { error } = await supabaseClient.from('produtos_revenda')
            .update({
                nome: name.trim(),
                categoria_id: categoryId ? parseInt(categoryId) : null,
                preco_compra: parseFloat(buyPrice) || 0,
                preco_venda: parseFloat(sellPrice) || 0,
                quantidade: parseFloat(quantity) || 0,
                custos_json: JSON.stringify(costs || []),
                data_compra: purchaseDate || null
            })
            .eq('id', id);
        if (error) throw error;
        showToast('Produto atualizado!', 'success');
        closeModal('modal-produto-cadastro');
        await loadDataFromSupabase();
        renderProductsView();
    } catch (error) {
        console.error("Erro ao editar produto:", error);
        showToast('Erro ao atualizar produto no banco.', 'error');
    } finally {
        toggleLoading(false);
    }
}

function openEditProductResaleModal(productId) {
    const product = resaleProducts.find(p => p.id === productId);
    if (!product) return;
    const form = document.getElementById('produto-form');
    form.reset();
    form.elements.produtoId.value = product.id;
    document.getElementById('produto-modal-title').textContent = 'Editar Produto';
    form.elements.produtoNome.value = product.name;
    populateProductCategorySelects();
    form.elements.produtoCategoria.value = product.categoryId || '';
    form.elements.produtoQuantidade.value = product.quantity || 0;
    form.elements.produtoPrecoCompra.value = product.buyPrice || '';
    form.elements.produtoPrecoVenda.value = product.sellPrice || '';
    form.elements.produtoDataCompra.value = product.purchaseDate || '';
    const container = document.getElementById('produto-custos-container');
    container.innerHTML = '';
    if (product.costs && product.costs.length > 0) {
        product.costs.forEach(c => addServiceCostRow('produto-custos-container', c.name, c.value));
    } else {
        addServiceCostRow('produto-custos-container');
    }
    openModal('modal-produto-cadastro');
}

function deleteProductResale(productId) {
    openConfirmationModal('Excluir Produto?', 'O produto será removido. As compras e vendas vinculadas serão mantidas como "Produto Excluído". Deseja continuar?', async () => {
        toggleLoading(true);
        try {
            const { error } = await supabaseClient.from('produtos_revenda').delete().eq('id', productId);
            if (error) throw error;
            showToast('Produto excluído com sucesso.', 'success');
            await loadDataFromSupabase();
            renderProductsView();
        } catch (error) {
            console.error("Erro ao excluir produto:", error);
            showToast('Erro ao excluir produto no banco.', 'error');
        } finally {
            toggleLoading(false);
        }
    });
}

// --- COMPRAS E VENDAS (transações) ---

function renderProductsView() {
    renderProductsList();
    renderProductTransactionsList();
}

function renderProductsList() {
    const list = document.getElementById('produtos-list');
    if (!list) return;
    if (resaleProducts.length === 0) {
        list.innerHTML = '<p class="text-center text-gray-500 py-4">Nenhum produto cadastrado.</p>';
        return;
    }
    let totalEstoque = 0, totalInvestido = 0;
    let html = `<table class="w-full text-left text-sm"><thead><tr class="border-b">
        <th class="p-2">Produto</th><th class="p-2">Categoria</th>
        <th class="p-2">Data Compra</th>
        <th class="p-2 text-right">Preço Compra</th><th class="p-2 text-right">Preço Venda</th>
        <th class="p-2 text-right">Estoque</th><th class="p-2 text-right">Valor em Estoque</th>
        <th class="p-2 text-center">Ações</th>
    </tr></thead><tbody>`;
    resaleProducts.forEach(p => {
        const estoqueValor = (parseFloat(p.quantity) || 0) * (parseFloat(p.buyPrice) || 0);
        totalEstoque += parseFloat(p.quantity) || 0;
        totalInvestido += estoqueValor;
        const dataCompraStr = p.purchaseDate ? new Date(p.purchaseDate + 'T00:00:00').toLocaleDateString('pt-BR') : '—';
        html += `<tr class="border-b hover:bg-[var(--bg-tertiary)]">
            <td class="p-2 font-medium">${p.name}</td>
            <td class="p-2">${getProductCategoryName(p.categoryId)}</td>
            <td class="p-2">${dataCompraStr}</td>
            <td class="p-2 text-right">${formatCurrency(p.buyPrice)}</td>
            <td class="p-2 text-right">${formatCurrency(p.sellPrice)}</td>
            <td class="p-2 text-right font-semibold">${p.quantity}</td>
            <td class="p-2 text-right text-amber-600">${formatCurrency(estoqueValor)}</td>
            <td class="p-2 text-center whitespace-nowrap">
                <button data-id="${p.id}" class="edit-produto-btn text-blue-500 p-1" title="Editar"><i class="fas fa-edit"></i></button>
                <button data-id="${p.id}" class="delete-produto-btn text-red-500 p-1" title="Excluir"><i class="fas fa-trash"></i></button>
            </td></tr>`;
    });
    html += `</tbody><tfoot><tr class="border-t-2 font-bold">
        <td class="p-2" colspan="5">Total</td>
        <td class="p-2 text-right">${totalEstoque}</td>
        <td class="p-2 text-right text-amber-600">${formatCurrency(totalInvestido)}</td>
        <td class="p-2"></td>
    </tr></tfoot></table>`;
    list.innerHTML = html;
}

function renderProductTransactionsList() {
    const list = document.getElementById('produto-transacoes-list');
    if (!list) return;
    const sorted = [...productTransactions].sort((a, b) => b.date - a.date);
    if (sorted.length === 0) {
        list.innerHTML = '<p class="text-center text-gray-500 py-4">Nenhuma compra ou venda registrada.</p>';
        return;
    }
    let totalCompras = 0, totalVendas = 0, totalCustos = 0, totalLucro = 0;
    let html = `<table class="w-full text-left text-sm"><thead><tr class="border-b">
        <th class="p-2">Data</th><th class="p-2">Tipo</th><th class="p-2">Produto</th>
        <th class="p-2 text-right">Qtd</th><th class="p-2 text-right">Valor</th>
        <th class="p-2 text-right">Custos</th><th class="p-2 text-right">Lucro</th>
        <th class="p-2 text-center">Ações</th>
    </tr></thead><tbody>`;
    sorted.forEach(t => {
        const prod = resaleProducts.find(p => p.id === t.productId);
        const prodName = prod ? prod.name : 'Produto Excluído';
        const totalCosts = (t.costs || []).reduce((sum, c) => sum + (parseFloat(c.value) || 0), 0);
        const isCompra = t.tipo === 'compra';
        if (isCompra) totalCompras += parseFloat(t.valor) || 0;
        else totalVendas += parseFloat(t.valor) || 0;
        totalCustos += totalCosts;
        totalLucro += parseFloat(t.lucro) || 0;
        const tipoBadge = isCompra
            ? '<span class="bg-amber-100 text-amber-800 px-2 py-0.5 rounded text-xs font-semibold">COMPRA</span>'
            : '<span class="bg-green-100 text-green-800 px-2 py-0.5 rounded text-xs font-semibold">VENDA</span>';
        const valorClass = isCompra ? 'text-amber-600' : 'text-blue-600';
        const lucroHtml = isCompra ? '<span class="text-gray-400">-</span>' : `<span class="${parseFloat(t.lucro) >= 0 ? 'text-green-600' : 'text-red-600'}">${formatCurrency(t.lucro)}</span>`;
        html += `<tr class="border-b hover:bg-[var(--bg-tertiary)]">
            <td class="p-2">${new Date(t.date).toLocaleString('pt-BR')}</td>
            <td class="p-2">${tipoBadge}</td>
            <td class="p-2 font-medium">${prodName}</td>
            <td class="p-2 text-right">${t.quantity}</td>
            <td class="p-2 text-right ${valorClass}">${formatCurrency(t.valor)}</td>
            <td class="p-2 text-right text-red-500">${formatCurrency(totalCosts)}</td>
            <td class="p-2 text-right">${lucroHtml}</td>
            <td class="p-2 text-center whitespace-nowrap">
                <button data-id="${t.id}" class="edit-produto-transacao-btn text-blue-500 p-1" title="Editar"><i class="fas fa-edit"></i></button>
                <button data-id="${t.id}" class="delete-produto-transacao-btn text-red-500 p-1" title="Excluir"><i class="fas fa-trash"></i></button>
            </td></tr>`;
    });
    html += `</tbody><tfoot><tr class="border-t-2 font-bold">
        <td class="p-2" colspan="3">Total</td>
        <td class="p-2"></td>
        <td class="p-2 text-right"><span class="text-amber-600">C ${formatCurrency(totalCompras)}</span> / <span class="text-blue-600">V ${formatCurrency(totalVendas)}</span></td>
        <td class="p-2 text-right text-red-500">${formatCurrency(totalCustos)}</td>
        <td class="p-2 text-right ${totalLucro >= 0 ? 'text-green-600' : 'text-red-600'}">${formatCurrency(totalLucro)}</td>
        <td class="p-2"></td>
    </tr></tfoot></table>`;
    list.innerHTML = html;
}

function populateProductTransactionSelects() {
    const select = document.getElementById('produto-transacao-produto-select');
    if (!select) return;
    select.innerHTML = '<option value="">Selecione um produto...</option>';
    resaleProducts.forEach(p => {
        select.innerHTML += `<option value="${p.id}">${p.name} (${getProductCategoryName(p.categoryId)})</option>`;
    });
}

function prefillProductTransactionForm(productId) {
    const prod = resaleProducts.find(p => p.id == productId);
    const form = document.getElementById('produto-transacao-form');
    const container = document.getElementById('produto-transacao-custos-container');
    const estoqueInfo = document.getElementById('produto-transacao-estoque-info');
    if (container) {
        container.innerHTML = '';
        if (prod && prod.costs && prod.costs.length > 0) {
            prod.costs.forEach(c => addServiceCostRow('produto-transacao-custos-container', c.name, c.value));
        } else {
            addServiceCostRow('produto-transacao-custos-container');
        }
    }
    if (estoqueInfo) estoqueInfo.textContent = prod ? (prod.quantity + ' un') : '-';
    const valorInput = document.getElementById('produto-transacao-valor-input');
    const tipo = form ? form.elements.transacaoTipo.value : 'venda';
    if (valorInput && !valorInput.value) {
        valorInput.value = prod ? (tipo === 'compra' ? (prod.buyPrice || '') : (prod.sellPrice || '')) : '';
    }
    updateProductTransacaoSummary();
}

function updateProductTransacaoSummary() {
    const totalCustosEl = document.getElementById('produto-transacao-total-custos');
    if (!totalCustosEl) return;
    const form = document.getElementById('produto-transacao-form');
    const tipo = (form && form.elements.transacaoTipo.value) || 'venda';
    const costs = collectServiceCostRows('produto-transacao-custos-container');
    const totalCosts = costs.reduce((s, c) => s + c.value, 0);
    const valorInput = document.getElementById('produto-transacao-valor-input');
    const valor = valorInput ? (parseFloat(valorInput.value) || 0) : 0;
    const qtdInput = document.getElementById('produto-transacao-quantidade-input');
    const qtd = qtdInput ? (parseFloat(qtdInput.value) || 0) : 0;
    const select = document.getElementById('produto-transacao-produto-select');
    const prod = resaleProducts.find(p => p.id == (select ? select.value : ''));
    const valorEl = document.getElementById('produto-transacao-total-valor');
    const resultadoEl = document.getElementById('produto-transacao-total-resultado');
    const resultadoLabel = document.getElementById('produto-transacao-resultado-label');
    const valorLabel = document.getElementById('produto-transacao-valor-label');
    const hint = document.getElementById('produto-transacao-hint');

    totalCustosEl.textContent = formatCurrency(totalCosts);
    if (valorEl) valorEl.textContent = formatCurrency(valor);

    if (tipo === 'compra') {
        if (valorLabel) valorLabel.textContent = 'Valor Gasto (R$)';
        if (resultadoLabel) resultadoLabel.firstChild.textContent = 'Total Investido: ';
        if (resultadoEl) { resultadoEl.textContent = formatCurrency(valor + totalCosts); resultadoEl.className = 'text-amber-600'; }
        if (hint) hint.textContent = 'A compra adiciona a quantidade ao estoque. O total investido é o valor gasto mais os custos extras.';
    } else {
        if (valorLabel) valorLabel.textContent = 'Valor Recebido (R$)';
        if (resultadoLabel) resultadoLabel.firstChild.textContent = 'Lucro: ';
        const custoMercadoria = (prod ? (parseFloat(prod.buyPrice) || 0) : 0) * qtd;
        const lucro = valor - custoMercadoria - totalCosts;
        if (resultadoEl) { resultadoEl.textContent = formatCurrency(lucro); resultadoEl.className = lucro >= 0 ? 'text-green-600' : 'text-red-600'; }
        if (hint) hint.textContent = 'O lucro da venda já desconta o custo de compra (quantidade x preço de compra) e os custos extras.';
    }
}

function openNewProductTransactionModal(tipo) {
    populateProductTransactionSelects();
    const form = document.getElementById('produto-transacao-form');
    form.reset();
    form.elements.transacaoId.value = '';
    form.elements.transacaoTipo.value = tipo === 'compra' ? 'compra' : 'venda';
    document.getElementById('produto-transacao-modal-title').textContent = tipo === 'compra' ? 'Registrar Compra' : 'Registrar Venda';
    document.getElementById('produto-transacao-custos-container').innerHTML = '';
    addServiceCostRow('produto-transacao-custos-container');
    const estoqueInfo = document.getElementById('produto-transacao-estoque-info');
    if (estoqueInfo) estoqueInfo.textContent = '-';
    const qtdInput = document.getElementById('produto-transacao-quantidade-input');
    if (qtdInput) qtdInput.value = 1;
    const dataInput = document.getElementById('produto-transacao-data-input');
    if (dataInput) dataInput.value = localISOString();
    updateProductTransacaoSummary();
    openModal('modal-produto-transacao');
}

function openEditProductTransactionModal(transactionId) {
    const tx = productTransactions.find(x => x.id === transactionId);
    if (!tx) return;
    populateProductTransactionSelects();
    const form = document.getElementById('produto-transacao-form');
    form.reset();
    form.elements.transacaoId.value = tx.id;
    form.elements.transacaoTipo.value = tx.tipo || 'venda';
    form.elements.transacaoProduto.value = tx.productId || '';
    document.getElementById('produto-transacao-modal-title').textContent = (tx.tipo === 'compra') ? 'Editar Compra' : 'Editar Venda';
    const dataInput = document.getElementById('produto-transacao-data-input');
    if (dataInput) dataInput.value = localISOString(new Date(tx.date));
    const qtdInput = document.getElementById('produto-transacao-quantidade-input');
    if (qtdInput) qtdInput.value = tx.quantity || 1;
    const valorInput = document.getElementById('produto-transacao-valor-input');
    if (valorInput) valorInput.value = tx.valor || '';
    form.elements.transacaoDescricao.value = tx.description || '';
    const container = document.getElementById('produto-transacao-custos-container');
    container.innerHTML = '';
    if (tx.costs && tx.costs.length > 0) {
        tx.costs.forEach(c => addServiceCostRow('produto-transacao-custos-container', c.name, c.value));
    } else {
        addServiceCostRow('produto-transacao-custos-container');
    }
    const estoqueInfo = document.getElementById('produto-transacao-estoque-info');
    if (estoqueInfo) {
        const prod = resaleProducts.find(p => p.id === tx.productId);
        estoqueInfo.textContent = prod ? (prod.quantity + ' un') : '-';
    }
    updateProductTransacaoSummary();
    openModal('modal-produto-transacao');
}

async function saveProductTransaction(data) {
    const tipo = data.tipo || 'venda';
    const produtoId = parseInt(data.produtoId);
    const prod = resaleProducts.find(p => p.id === produtoId);
    if (!prod) { showToast('Selecione um produto.', 'error'); return; }
    const qtd = parseFloat(data.quantity) || 0;
    if (qtd <= 0) { showToast('Informe uma quantidade válida.', 'error'); return; }
    const valor = parseFloat(data.valor) || 0;
    const costs = data.costs || [];
    const totalCosts = costs.reduce((s, c) => s + (parseFloat(c.value) || 0), 0);

    const delta = tipo === 'compra' ? qtd : -qtd;
    let baseQtd = parseFloat(prod.quantity) || 0;
    if (data.id) {
        const old = productTransactions.find(x => x.id === data.id);
        if (old) {
            const oldDelta = old.tipo === 'compra' ? (parseFloat(old.quantity) || 0) : -(parseFloat(old.quantity) || 0);
            baseQtd = baseQtd - oldDelta;
        }
    }
    if (tipo === 'venda' && qtd > baseQtd) {
        showToast(`Estoque insuficiente. Disponível: ${baseQtd} un`, 'error');
        return;
    }
    const newQtd = Math.max(0, baseQtd + delta);
    const custoMercadoria = tipo === 'venda' ? (parseFloat(prod.buyPrice) || 0) * qtd : 0;
    const lucro = tipo === 'venda' ? (valor - custoMercadoria - totalCosts) : 0;

    const payload = {
        produto_id: produtoId,
        tipo,
        data: data.date ? new Date(data.date).toISOString() : new Date().toISOString(),
        quantidade: qtd,
        valor_total: valor,
        custos_json: JSON.stringify(costs),
        lucro,
        descricao: (data.description || '').trim()
    };

    toggleLoading(true);
    try {
        if (data.id) {
            const old = productTransactions.find(x => x.id === data.id);
            if (old && old.productId !== produtoId) {
                const oldProd = resaleProducts.find(p => p.id === old.productId);
                if (oldProd) {
                    const oldDelta = old.tipo === 'compra' ? (parseFloat(old.quantity) || 0) : -(parseFloat(old.quantity) || 0);
                    const revertedQtd = Math.max(0, (parseFloat(oldProd.quantity) || 0) - oldDelta);
                    await supabaseClient.from('produtos_revenda').update({ quantidade: revertedQtd }).eq('id', old.productId);
                }
            }
            const { error } = await supabaseClient.from('produto_transacoes').update(payload).eq('id', data.id);
            if (error) throw error;
            await supabaseClient.from('produtos_revenda').update({ quantidade: newQtd }).eq('id', produtoId);
        } else {
            payload.id = Date.now();
            const { error } = await supabaseClient.from('produto_transacoes').insert([payload]);
            if (error) throw error;
            await supabaseClient.from('produtos_revenda').update({ quantidade: newQtd }).eq('id', produtoId);
        }
        showToast(tipo === 'compra' ? 'Compra registrada!' : 'Venda registrada!', 'success');
        closeModal('modal-produto-transacao');
        await loadDataFromSupabase();
        renderProductsView();
    } catch (error) {
        console.error("Erro ao salvar transação de produto:", error);
        showToast('Erro ao salvar transação no banco.', 'error');
    } finally {
        toggleLoading(false);
    }
}

function deleteProductTransaction(transactionId) {
    openConfirmationModal('Excluir Transação?', 'A transação será removida e o estoque do produto será ajustado. Deseja continuar?', async () => {
        toggleLoading(true);
        try {
            const tx = productTransactions.find(x => x.id === transactionId);
            if (tx) {
                const prod = resaleProducts.find(p => p.id === tx.productId);
                if (prod) {
                    const delta = tx.tipo === 'compra' ? (parseFloat(tx.quantity) || 0) : -(parseFloat(tx.quantity) || 0);
                    const newQtd = Math.max(0, (parseFloat(prod.quantity) || 0) - delta);
                    await supabaseClient.from('produtos_revenda').update({ quantidade: newQtd }).eq('id', tx.productId);
                }
            }
            const { error } = await supabaseClient.from('produto_transacoes').delete().eq('id', transactionId);
            if (error) throw error;
            showToast('Transação excluída com sucesso.', 'success');
            await loadDataFromSupabase();
            renderProductsView();
        } catch (error) {
            console.error("Erro ao excluir transação:", error);
            showToast('Erro ao excluir transação no banco.', 'error');
        } finally {
            toggleLoading(false);
        }
    });
}

function openDiscountModal(itemIndex) {
    const form = document.getElementById('discount-form');
    form.reset();
    const title = document.getElementById('discount-modal-title');
    form.elements.itemIndex.value = itemIndex !== undefined ? itemIndex : '';
    if (itemIndex !== undefined) {
        title.textContent = `Desconto em ${cart.items[itemIndex].name}`;
        const currentDiscount = cart.items[itemIndex].discount;
        form.elements.discountType.value = currentDiscount.type;
        form.elements.discountValue.value = currentDiscount.value > 0 ? currentDiscount.value : '';
    } else {
        title.textContent = 'Desconto Geral na Venda';
        const currentDiscount = cart.generalDiscount;
        form.elements.discountType.value = currentDiscount.type;
        form.elements.discountValue.value = currentDiscount.value > 0 ? currentDiscount.value : '';
    }
    openModal('modal-desconto');
}

function handleDiscountForm(e) {
    e.preventDefault();
    const form = e.target;
    const itemIndex = form.elements.itemIndex.value;
    const type = form.elements.discountType.value;
    const value = parseFloat(form.elements.discountValue.value) || 0;

    if (itemIndex !== '') {
        cart.items[parseInt(itemIndex)].discount = { type, value };
    } else {
        cart.generalDiscount = { type, value };
    }
    renderCart();
    closeModal('modal-desconto');
}

function displayCustomerSummary(customerId) {
    const summaryDiv = document.getElementById('customer-info-summary');
    if (!customerId) {
        summaryDiv.classList.add('hidden');
        return;
    }
    const customer = customers.find(c => c.id == customerId);
    if (!customer || customer.id === 1) {
        summaryDiv.classList.add('hidden');
        return;
    }
    const customerSales = transactions.filter(t => t.customerId == customerId && !t.reversed);
    const totalSpent = customerSales.reduce((sum, t) => sum + t.amount, 0);
    const totalUnpaid = customerSales.filter(t => t.status === 'Não Pago').reduce((sum, t) => sum + t.amount, 0);

    summaryDiv.innerHTML = `
        <p><strong>Cliente:</strong> ${customer.name}</p>
        <p><strong>Total Comprado:</strong> ${formatCurrency(totalSpent)}</p>
        <p class="font-bold ${totalUnpaid > 0 ? 'text-red-600' : 'text-green-600'}"><strong>Saldo Devedor:</strong> ${formatCurrency(totalUnpaid)}</p>
    `;
    summaryDiv.classList.remove('hidden');
}

function showBackupReminder() {
    console.log("Mostrando lembrete de backup...");
    openModal('modal-backup-reminder');
}

function startBackupTimer() {
    if (backupInterval) {
        clearInterval(backupInterval);
    }
    const intervalMilliseconds = BACKUP_INTERVAL_MINUTES * 60 * 1000;
    backupInterval = setInterval(showBackupReminder, intervalMilliseconds);
    console.log(`Lembrete de backup configurado para cada ${BACKUP_INTERVAL_MINUTES} minutos.`);
}

// --- CENTRAL DE EVENT LISTENERS ---
function addEventListeners() {
    const safeAddListener = (id, event, handler) => {
        const element = document.getElementById(id);
        if (element) {
            element.addEventListener(event, handler);
        } else {
            console.warn(`Elemento com ID "${id}" não encontrado para adicionar evento.`);
        }
    };

    safeAddListener('customer-select', 'change', (e) => {
        displayCustomerSummary(e.target.value);
    });
    
    safeAddListener('add-product-form', 'submit', function(e) {
        e.preventDefault();
        addProduct(this.elements.productName.value, this.elements.productPrice.value, this.elements.productCost.value, this.elements.productCategory.value, this.elements.productBarcode.value, this.elements.productModoCalculo.value, this.elements.productSku.value);
        this.reset();
        closeModal('modal-produto');
    });

    safeAddListener('edit-product-form', 'submit', async function(e) {
        e.preventDefault();
        const productId = parseInt(this.elements.productId.value);
        const newName = this.elements.productName.value;
        const newPrice = parseFloat(this.elements.productPrice.value);
        const newCost = parseFloat(this.elements.productCost.value);
        const newCategoryId = parseInt(this.elements.editProductCategory.value);
        const newBarcode = this.elements.productBarcode.value.trim() || null;
        const newSkuRaw = this.elements.productSku ? this.elements.productSku.value.trim() : '';
        const newSku = newSkuRaw === '' ? null : parseInt(newSkuRaw, 10);

        if (newBarcode && products.some(prod => prod.barcode === newBarcode && prod.id !== productId)) {
            showToast('Este código de barras já está associado a outro produto!', 'error');
            return;
        }

        if (newSku != null && (!isFinite(newSku) || newSku < 1)) {
            showToast('Informe um SKU válido (número inteiro maior que 0).', 'error');
            return;
        }

        if (newSku != null && products.some(prod => Number(prod.sku) === newSku && prod.id !== productId)) {
            showToast('Este SKU já está associado a outro produto!', 'error');
            return;
        }

        toggleLoading(true);
        try {
            const newModoCalculo = this.elements.editProductModoCalculo?.value || 'grafica';
            const updateData = {
                nome: newName,
                preco: newPrice,
                custo: newCost,
                categoria_id: newCategoryId,
                codigo_barras: newBarcode
            };
            updateData.sku = newSku;
            try {
                updateData.modo_calculo = newModoCalculo;
                const { error } = await supabaseClient.from('produtos')
                    .update(updateData)
                    .eq('id', productId);
                if (error) throw error;
            } catch (e) {
                if (e.code === '42703' || e.message?.includes('modo_calculo') || e.message?.includes('sku')) {
                    delete updateData.modo_calculo;
                    delete updateData.sku;
                    const { error } = await supabaseClient.from('produtos')
                        .update(updateData)
                        .eq('id', productId);
                    if (error) throw error;
                } else {
                    throw e;
                }
            }
            
            showToast('Produto atualizado na nuvem!', 'success');
            closeModal('modal-edit-produto');
            await loadDataFromSupabase();
        } catch (error) {
            console.error("Erro ao editar produto:", error);
            showToast("Erro ao atualizar produto no banco.", "error");
        } finally {
            toggleLoading(false);
        }
    });

    safeAddListener('add-category-form', 'submit', function(e) { e.preventDefault(); addCategory(this.elements.categoryName.value); this.reset(); });
    safeAddListener('edit-category-form', 'submit', handleEditCategory);

    safeAddListener('add-servico-categoria-form', 'submit', function(e) { e.preventDefault(); addServiceCategory(this.elements.servicoCategoryName.value); this.reset(); });
    safeAddListener('edit-servico-categoria-form', 'submit', handleEditServiceCategory);
    safeAddListener('servico-form', 'submit', function(e) {
        e.preventDefault();
        const id = this.elements.servicoId.value;
        const nome = this.elements.servicoNome.value;
        const categoria = this.elements.servicoCategoria.value;
        const valorBase = this.elements.servicoValorBase.value;
        const costs = collectServiceCostRows('servico-custos-container');
        if (id) editService(parseInt(id), nome, categoria, valorBase, costs);
        else addService(nome, categoria, valorBase, costs);
    });
    safeAddListener('servico-transacao-form', 'submit', function(e) {
        e.preventDefault();
        const id = this.elements.transacaoId.value;
        const serviceId = this.elements.transacaoServico.value;
        if (!serviceId) { showToast('Selecione um serviço.', 'error'); return; }
        const date = this.elements.transacaoData.value;
        const received = this.elements.transacaoValor.value;
        const costs = collectServiceCostRows('transacao-custos-container');
        const description = this.elements.transacaoDescricao.value;
        saveServiceTransaction({ id: id ? parseInt(id) : null, serviceId, date, received, costs, description });
    });
    safeAddListener('add-servico-custo-btn', 'click', () => addServiceCostRow('servico-custos-container'));
    safeAddListener('add-transacao-custo-btn', 'click', () => addServiceCostRow('transacao-custos-container'));
    safeAddListener('servico-custos-container', 'click', handleRemoveServiceCostRow);
    safeAddListener('transacao-custos-container', 'click', handleRemoveServiceCostRow);
    safeAddListener('transacao-custos-container', 'input', updateServiceTransacaoSummary);
    safeAddListener('transacao-servico-select', 'change', (e) => prefillServiceTransactionForm(e.target.value));
    safeAddListener('transacao-valor-input', 'input', updateServiceTransacaoSummary);

    safeAddListener('add-produto-categoria-form', 'submit', function(e) { e.preventDefault(); addProductCategory(this.elements.produtoCategoryName.value); this.reset(); });
    safeAddListener('edit-produto-categoria-form', 'submit', handleEditProductCategory);
safeAddListener('produto-form', 'submit', function(e) {
    e.preventDefault();
    const id = this.elements.produtoId.value;
    const nome = this.elements.produtoNome.value;
    const categoria = this.elements.produtoCategoria.value;
    const buyPrice = this.elements.produtoPrecoCompra.value;
    const sellPrice = this.elements.produtoPrecoVenda.value;
    const quantity = this.elements.produtoQuantidade.value;
    const costs = collectServiceCostRows('produto-custos-container');
    const purchaseDate = this.elements.produtoDataCompra.value;
    if (id) editProductResale(parseInt(id), nome, categoria, buyPrice, sellPrice, quantity, costs, purchaseDate);
    else addProductResale(nome, categoria, buyPrice, sellPrice, quantity, costs, purchaseDate);
});
    safeAddListener('produto-transacao-form', 'submit', function(e) {
        e.preventDefault();
        const id = this.elements.transacaoId.value;
        const tipo = this.elements.transacaoTipo.value;
        const produtoId = this.elements.transacaoProduto.value;
        if (!produtoId) { showToast('Selecione um produto.', 'error'); return; }
        const date = this.elements.transacaoData.value;
        const quantity = this.elements.transacaoQuantidade.value;
        const valor = this.elements.transacaoValor.value;
        const costs = collectServiceCostRows('produto-transacao-custos-container');
        const description = this.elements.transacaoDescricao.value;
        saveProductTransaction({ id: id ? parseInt(id) : null, tipo, produtoId, date, quantity, valor, costs, description });
    });
    safeAddListener('add-produto-custo-btn', 'click', () => addServiceCostRow('produto-custos-container'));
    safeAddListener('add-produto-transacao-custo-btn', 'click', () => addServiceCostRow('produto-transacao-custos-container'));
    safeAddListener('produto-custos-container', 'click', handleRemoveServiceCostRow);
    safeAddListener('produto-transacao-custos-container', 'click', handleRemoveServiceCostRow);
    safeAddListener('produto-transacao-custos-container', 'input', updateProductTransacaoSummary);
    safeAddListener('produto-transacao-produto-select', 'change', (e) => prefillProductTransactionForm(e.target.value));
    safeAddListener('produto-transacao-valor-input', 'input', updateProductTransacaoSummary);
    safeAddListener('produto-transacao-quantidade-input', 'input', updateProductTransacaoSummary);

    safeAddListener('add-raw-material-form', 'submit', function(e) { e.preventDefault(); addRawMaterial(this.elements.rawMaterialName.value, this.elements.rawMaterialStock.value, this.elements.rawMaterialUnit.value, this.elements.rawMaterialTotalCost.value, this.elements.rawMaterialSupplier.value, this.elements.rawMaterialReceiptDate.value); this.reset(); });
    
    safeAddListener('edit-raw-material-form', 'submit', async function(e) {
        e.preventDefault();
        const materialId = parseInt(this.elements.rawMaterialId.value);
        
        toggleLoading(true);
        try {
            const { error } = await supabaseClient.from('insumos')
                .update({
                    nome: this.elements.rawMaterialName.value,
                    fornecedor: this.elements.rawMaterialSupplier.value,
                    estoque: parseFloat(this.elements.rawMaterialStock.value),
                    unidade: this.elements.rawMaterialUnit.value,
                    custo_total: parseFloat(this.elements.rawMaterialTotalCost.value),
                    data_recebimento: this.elements.rawMaterialReceiptDate.value || null
                })
                .eq('id', materialId);
            
            if (error) throw error;
            
            showToast('Item de estoque atualizado!', 'success');
            closeModal('modal-edit-materiaprima');
            await loadDataFromSupabase();
        } catch (error) {
            console.error("Erro ao editar insumo:", error);
            showToast("Erro ao atualizar insumo no banco.", "error");
        } finally {
            toggleLoading(false);
        }
    });
    
    safeAddListener('add-customer-form', 'submit', async function(e) { 
        e.preventDefault(); 
        const created = await addCustomer(this.elements.customerName.value, this.elements.customerContact.value); 
        if (created) {
            this.reset();
            if (window._orderCustomerPending) {
                const sel = document.getElementById('order-customer-select');
                if (sel) sel.value = created.id;
                window._orderCustomerPending = false;
            }
        }
    });
    safeAddListener('order-form', 'submit', handleOrderFormSubmit);
    safeAddListener('order-form', 'reset', resetOrderForm);
    safeAddListener('order-cancel-edit-btn', 'click', resetOrderForm);
    safeAddListener('delivered-month-filter', 'change', renderDeliveredOrders);
    safeAddListener('delivered-year-filter', 'change', renderDeliveredOrders);
    safeAddListener('delivered-filter-clear', 'click', () => {
        const monthSelect = document.getElementById('delivered-month-filter');
        const yearSelect = document.getElementById('delivered-year-filter');
        if (monthSelect) monthSelect.value = '';
        if (yearSelect) yearSelect.value = '';
        renderDeliveredOrders();
    });
    safeAddListener('order-new-customer-btn', 'click', () => {
        window._orderCustomerPending = true;
        openModal('modal-clientes');
    });
    
    safeAddListener('client-search-input', 'input', (e) => renderCustomers(e.target.value));
    
    safeAddListener('edit-customer-form', 'submit', async function(e) {
        e.preventDefault();
        const customerId = parseInt(this.elements.customerId.value);
        
        toggleLoading(true);
        try {
            const { error } = await supabaseClient.from('clientes')
                .update({ 
                    nome: this.elements.customerName.value, 
                    contato: this.elements.customerContact.value 
                })
                .eq('id', customerId);
            
            if (error) throw error;
            
            showToast('Cliente atualizado na nuvem!', 'success');
            closeModal('modal-edit-cliente');
            await loadDataFromSupabase();
        } catch (error) {
            console.error("Erro ao editar cliente:", error);
            showToast("Erro ao atualizar cliente no banco.", "error");
        } finally {
            toggleLoading(false);
        }
    });
    
    safeAddListener('payment-form', 'submit', processPaidSale);
    safeAddListener('receive-payment-form', 'submit', handleReceivedPayment);
    safeAddListener('edit-sale-form', 'submit', handleEditSale);
    safeAddListener('discount-form', 'submit', handleDiscountForm);
    safeAddListener('import-sales-form', 'submit', handleImportSales);
    safeAddListener('xlsx-file-input', 'change', handleSalesFilePreview);
    safeAddListener('open-maquininha-import-btn', 'click', openMaquininhaImportModal);
    safeAddListener('download-template-btn', 'click', downloadSalesTemplate);

    safeAddListener('search-barcode', 'change', function(e) {
        const barcode = e.target.value.trim();
        addByBarcode(barcode);
        e.target.value = '';
    });
    safeAddListener('checkout-button', 'click', openPaymentModal);
    safeAddListener('clear-cart-button', 'click', clearCart);
    safeAddListener('search-product', 'input', (e) => {
        const activeCategory = document.querySelector('.category-filter-btn.active');
        renderProducts(e.target.value, activeCategory ? activeCategory.dataset.categoryId : 'all');
    });
    safeAddListener('open-settings-modal-btn', 'click', () => openModal('modal-settings'));
    safeAddListener('open-dre-dashboard-btn', 'click', openDREDashboardModal);
    safeAddListener('dre-apply-btn', 'click', renderDREDashboard);
    safeAddListener('dre-month-select', 'change', renderDREDashboard);
    safeAddListener('dre-year-select', 'change', renderDREDashboard);
    safeAddListener('dre-date-from', 'change', renderDREDashboard);
    safeAddListener('dre-date-to', 'change', renderDREDashboard);
    safeAddListener('dre-feira-filter', 'change', () => {
        applyDreEventoDateRange();
        renderDREDashboard();
    });
    safeAddListener('dre-cliente-filter', 'change', renderDREDashboard);
    safeAddListener('dre-clear-filters-btn', 'click', () => {
        const from = document.getElementById('dre-date-from');
        const to = document.getElementById('dre-date-to');
        const feira = document.getElementById('dre-feira-filter');
        const cliente = document.getElementById('dre-cliente-filter');
        if (from) from.value = '';
        if (to) to.value = '';
        if (feira) feira.value = '';
        if (cliente) cliente.value = '';
        renderDREDashboard();
    });
    safeAddListener('dre-feira-form', 'submit', handleAddFeiraCost);
    safeAddListener('dre-feira-add-item-btn', 'click', () => addFeiraCostItemRow());
    safeAddListener('dre-feira-itens-container', 'click', (e) => {
        const btn = e.target.closest('.remove-feira-item-btn');
        if (!btn) return;
        btn.closest('.feira-item-row')?.remove();
    });
    safeAddListener('dre-feiras-list', 'click', (e) => {
        const btn = e.target.closest('.delete-feira-cost-btn');
        if (!btn) return;
        deleteFeiraCost(Number(btn.dataset.id));
    });
    safeAddListener('kpi-card-unpaid', 'click', () => openModal('modal-contas-receber'));
    safeAddListener('search-edit-product', 'input', function(e) { renderProductEditList(e.target.value); });

    safeAddListener('btn-vincular-produto', 'click', openProductSelector);

    safeAddListener('btn-desvincular-produto', 'click', clearProdutoVinculo);

    safeAddListener('select-product-list-container', 'click', function(e) {
        const btn = e.target.closest('.select-product-btn');
        if (btn) {
            const id = parseInt(btn.dataset.id);
            const name = btn.dataset.name;
            selectProduto(id, name);
        }
    });

    safeAddListener('product-grid', 'click', function(e) {
        const target = e.target;
        const editButton = target.closest('.edit-product-btn');
        if (editButton) {
            e.stopPropagation();
            const productId = parseInt(editButton.dataset.id);
            if (productId) openEditProductModal(productId);
            return;
        }
        const detailsButton = target.closest('.view-product-budget-btn');
        if (detailsButton) {
            e.stopPropagation();
            const p = products.find(x => x.id === parseInt(detailsButton.dataset.id));
            if (p) showProductBudgetDetails(p);
            return;
        }
        const linkedButton = target.closest('.view-linked-budgets-btn');
        if (linkedButton) {
            e.stopPropagation();
            const productId = parseInt(linkedButton.dataset.id);
            if (productId) showLinkedBudgets(productId);
            return;
        }
        const cardAction = target.closest('[data-action="add-to-cart"]');
        if (cardAction) {
            const productId = parseInt(cardAction.dataset.id);
            if (productId) addToCart(productId);
        }
    });

    document.querySelectorAll('.open-modal-btn').forEach(btn => btn.addEventListener('click', () => openModal(btn.dataset.modalId)));
    document.querySelectorAll('.close-modal-btn').forEach(btn => btn.addEventListener('click', (e) => closeModal(e.target.closest('.modal-backdrop').id)));

    safeAddListener('confirm-cancel-btn', 'click', () => closeModal('modal-confirm'));
    safeAddListener('confirm-confirm-btn', 'click', () => { if (typeof confirmCallback === 'function') confirmCallback(); closeModal('modal-confirm'); });
    safeAddListener('reset-system-btn', 'click', resetSystem);
    safeAddListener('theme-selector', 'click', (e) => { const btn = e.target.closest('.theme-button'); if (btn) applyTheme(btn.dataset.theme); });
    safeAddListener('export-data-btn', 'click', exportAllData);

    safeAddListener('import-file-input', 'change', importAllData);
    safeAddListener('sync-data-btn', 'click', syncAllToSupabase);
    
    safeAddListener('execute-backup-btn', 'click', () => {
        exportAllData();
        closeModal('modal-backup-reminder');
        startBackupTimer(); 
    });

    safeAddListener('add-payment-method-btn', 'click', function() {
        const total = parseFloat(document.getElementById('payment-total').textContent.replace(/[^0-9,]/g, '').replace(',', '.')) || 0;
        addPaymentMethodRow('Pix', 0);
    });
    
    safeAddListener('receive-payment-method', 'change', function() { updateReceiveCardFields(); });
    safeAddListener('edit-sale-method', 'change', function() { document.getElementById('edit-installments-group').classList.toggle('hidden', this.value !== 'Cartão de Crédito'); });
    safeAddListener('process-unpaid-sale-btn', 'click', processSaleAsUnpaid);
    safeAddListener('apply-general-discount-btn', 'click', () => openDiscountModal());
    safeAddListener('retroactive-sale-toggle', 'change', function() { document.getElementById('retroactive-date-group').classList.toggle('hidden', !this.checked); });
    safeAddListener('open-batch-sales-btn', 'click', openBatchSalesModal);
    safeAddListener('batch-add-sale-btn', 'click', () => { batchSales.push(createBatchSale()); renderBatchSales(); });
    safeAddListener('batch-save-btn', 'click', saveBatchSales);
    safeAddListener('batch-sales-list', 'click', handleBatchSalesClick);
    safeAddListener('batch-sales-list', 'input', handleBatchSalesInput);
    safeAddListener('batch-sales-list', 'change', handleBatchSalesChange);
    safeAddListener('batch-sales-list', 'focusout', handleBatchSalesFocusOut);
    safeAddListener('print-receipt-btn', 'click', window.print);
    safeAddListener('print-details-btn', 'click', window.print);
    safeAddListener('generate-img-btn', 'click', generateReceiptImage);
    safeAddListener('generate-details-img-btn', 'click', generateSaleDetailsImage);
    
    const handleMonthYearChange = () => {
        setReportPeriod(currentReportPeriod);
    };
    safeAddListener('report-month-select', 'change', handleMonthYearChange);
    safeAddListener('report-year-select', 'change', handleMonthYearChange);

    safeAddListener('report-date-from', 'change', applyReportFilters);
    safeAddListener('report-date-to', 'change', applyReportFilters);
    safeAddListener('report-filter-customer', 'change', applyReportFilters);
    safeAddListener('report-filter-payment', 'change', applyReportFilters);
    safeAddListener('report-filter-category', 'change', applyReportFilters);
    safeAddListener('report-include-services', 'change', applyReportFilters);
    safeAddListener('report-include-resale', 'change', applyReportFilters);
    safeAddListener('clear-report-filters', 'click', clearReportFilters);
    
    safeAddListener('sales-report-product-select', 'change', (e) => {
        document.getElementById('sales-report-customer-search').value = '';
        displayProductSalesReport(e.target.value);
    });
    safeAddListener('sales-report-customer-search', 'input', (e) => {
        const selectedProductId = document.getElementById('sales-report-product-select').value;
        displayProductSalesReport(selectedProductId, e.target.value);
    });

    safeAddListener('insumo-search-input', 'input', (e) => renderOrcamentoSuppliesList(e.target.value));

    safeAddListener('cart-items', 'change', (e) => {
        const t = e.target;
        if (t.classList.contains('toggle-custom-pricing')) {
            const index = parseInt(t.dataset.index);
            const item = cart.items[index];
            if (!item) return;
            item.customPricing = t.checked;
            if (item.customPricing) {
                if (item.customPrice === undefined || item.customPrice === null || item.customPrice === '') item.customPrice = (item.basePrice ?? item.price);
                if (item.customCost === undefined || item.customCost === null || item.customCost === '') item.customCost = (item.baseCost ?? item.cost);
            }
            renderCart();
        }
    });

    safeAddListener('cart-items', 'input', (e) => {
        const t = e.target;
        const index = parseInt(t.dataset.index);
        const item = cart.items[index];
        if (!item) return;
        if (t.classList.contains('cart-custom-price')) {
            item.customPrice = t.value === '' ? 0 : parseFloat(t.value);
            updateTotals();
            const line = t.closest('.p-3')?.querySelector('[data-role="cart-item-price"]');
            if (line) line.textContent = `${item.quantity} x ${formatCurrency(getItemSalePrice(item))}`;
        } else if (t.classList.contains('cart-custom-cost')) {
            item.customCost = t.value === '' ? 0 : parseFloat(t.value);
        }
    });

    document.body.addEventListener('click', e => {
        const target = e.target.closest('button, tr, div.sidebar-item, .order-card, .delivered-order-item');
        if (!target) return;

        const classList = target.classList;
        const dataset = target.dataset;

        if (classList.contains('edit-product-btn') && !target.closest('.product-card')) {
            openEditProductModal(parseInt(dataset.id));
        } else if (classList.contains('increase-qty-btn')) {
            increaseCartItemQuantity(dataset.index);
        } else if (classList.contains('decrease-qty-btn')) {
            decreaseCartItemQuantity(dataset.index);
        } else if (classList.contains('remove-from-cart-btn')) {
            removeFromCart(dataset.index);
        } else if (target.id === 'delete-product-btn') {
            deleteProduct();
        } else if (classList.contains('edit-category-btn')) {
            openEditCategoryModal(parseInt(dataset.id));
        } else if (classList.contains('delete-category-btn')) {
            deleteCategory(parseInt(dataset.id));
        } else if (classList.contains('edit-servico-categoria-btn')) {
            openEditServiceCategoryModal(parseInt(dataset.id));
        } else if (classList.contains('delete-servico-categoria-btn')) {
            deleteServiceCategory(parseInt(dataset.id));
        } else if (classList.contains('edit-servico-btn')) {
            openEditServiceModal(parseInt(dataset.id));
        } else if (classList.contains('delete-servico-btn')) {
            deleteService(parseInt(dataset.id));
        } else if (classList.contains('edit-servico-transacao-btn')) {
            openEditServiceTransactionModal(parseInt(dataset.id));
        } else if (classList.contains('delete-servico-transacao-btn')) {
            deleteServiceTransaction(parseInt(dataset.id));
        } else if (classList.contains('edit-produto-categoria-btn')) {
            openEditProductCategoryModal(parseInt(dataset.id));
        } else if (classList.contains('delete-produto-categoria-btn')) {
            deleteProductCategory(parseInt(dataset.id));
        } else if (classList.contains('edit-produto-btn')) {
            openEditProductResaleModal(parseInt(dataset.id));
        } else if (classList.contains('delete-produto-btn')) {
            deleteProductResale(parseInt(dataset.id));
        } else if (classList.contains('edit-produto-transacao-btn')) {
            openEditProductTransactionModal(parseInt(dataset.id));
        } else if (classList.contains('delete-produto-transacao-btn')) {
            deleteProductTransaction(parseInt(dataset.id));
        } else if (classList.contains('edit-stock-item-btn')) {
            openEditRawMaterialModal(parseInt(dataset.id));
        } else if (classList.contains('delete-stock-item-btn')) {
            deleteRawMaterial(parseInt(dataset.id));
        } else if (classList.contains('edit-customer-btn')) {
            openEditCustomerModal(parseInt(dataset.id));
        } else if (classList.contains('delete-customer-btn')) {
            deleteCustomer(parseInt(dataset.id));
        } else if (classList.contains('delete-order-btn') || target.closest('.delete-order-btn')) {
            const btn = target.closest('.delete-order-btn') || target;
            deleteOrder(btn.dataset.id);
        } else if (classList.contains('edit-order-btn') || target.closest('.edit-order-btn')) {
            const btn = target.closest('.edit-order-btn') || target;
            openEditOrder(btn.dataset.id);
        } else if (classList.contains('deliver-order-btn') || target.closest('.deliver-order-btn')) {
            const btn = target.closest('.deliver-order-btn') || target;
            markOrderDelivered(btn.dataset.id);
        } else if (target.closest('.order-card') || target.closest('.delivered-order-item')) {
            const card = target.closest('.order-card') || target.closest('.delivered-order-item');
            if (card && card.dataset.id) openOrderDetails(card.dataset.id);
        } else if (classList.contains('open-sale-details-btn')) {
            openSaleDetailsModal(parseInt(dataset.id));
        } else if (classList.contains('cancel-sale-btn')) {
            cancelSale(parseInt(dataset.id));
        } else if (classList.contains('delete-sale-btn')) {
            deleteTransaction(parseInt(dataset.id));
        } else if (classList.contains('edit-sale-btn')) {
            openEditSaleModal(parseInt(dataset.id));
        } else if (classList.contains('receive-payment-btn')) {
            openReceivePaymentModal(parseInt(dataset.id));
        } else if (classList.contains('tab-button')) {
            switchTab(dataset.tab);
        } else if (classList.contains('period-button')) {
            const fromInput = document.getElementById('report-date-from');
            const toInput = document.getElementById('report-date-to');
            if (fromInput) fromInput.value = '';
            if (toInput) toInput.value = '';
            reportFilters.dateFrom = null;
            reportFilters.dateTo = null;
            setReportPeriod(dataset.period);
        } else if (classList.contains('customer-details-row')) {
            openCustomerDetailsModal(dataset.customerId);
        } else if ((classList.contains('sidebar-item') || classList.contains('quick-action-btn')) && dataset.view) {
            switchView(dataset.view);
        } else if (classList.contains('apply-item-discount-btn')) {
            openDiscountModal(parseInt(dataset.index));
        } else if (classList.contains('category-filter-btn')) {
            document.querySelectorAll('.category-filter-btn').forEach(btn => btn.classList.remove('active'));
            target.classList.add('active');
            renderProducts(document.getElementById('search-product').value, dataset.categoryId);
        } else if (classList.contains('edit-maquina-btn')) {
            const id = parseInt(dataset.id);
            const m = machines.find(x => x.id === id);
            if (!m) return;
            const form = document.getElementById('edit-maquina-form');
            form.elements.maquinaId.value = m.id;
            form.elements.maquinaNome.value = m.name;
            form.elements.maquinaPotencia.value = m.power;
            form.elements.maquinaPrecoLuz.value = m.electricityPrice;
            form.elements.maquinaValor.value = m.machineValue;
            form.elements.maquinaAnos.value = m.yearsOfUse;
            form.elements.maquinaHorasDia.value = m.hoursPerDay;
            form.elements.maquinaDepreciacao.value = m.depreciation || '';
            openModal('modal-edit-maquina');
        } else if (classList.contains('delete-maquina-btn')) {
            deleteMachine(parseInt(dataset.id));
        } else if (classList.contains('edit-insumo-btn')) {
            const id = parseInt(dataset.id);
            const s = supplyCatalog.find(x => x.id === id);
            if (!s) return;
            const form = document.getElementById('edit-insumo-form');
            form.elements.insumoId.value = s.id;
            form.elements.insumoNome.value = s.name;
            form.elements.insumoPrecoPacote.value = s.packagePrice;
            form.elements.insumoQtdPacote.value = s.packageQuantity;
            openModal('modal-edit-insumo');
        } else if (classList.contains('delete-insumo-btn')) {
            deleteSupply(parseInt(dataset.id));
        } else if (classList.contains('remove-material-btn')) {
            currentBudgetMaterials.splice(parseInt(dataset.index), 1);
            renderOrcamentoMaterials();
            calculateBudget();
        } else if (classList.contains('remove-machine-btn')) {
            currentBudgetMachines.splice(parseInt(dataset.index), 1);
            renderOrcamentoMachines();
            calculateBudget();
        } else if (classList.contains('remove-filamento-btn')) {
            currentBudgetFilaments.splice(parseInt(dataset.index), 1);
            renderOrcamentoFilamentos();
            calculateBudget();
        } else if (classList.contains('load-orcamento-btn')) {
            loadBudget(parseInt(dataset.id));
        } else if (classList.contains('edit-orcamento-btn')) {
            loadBudget(parseInt(dataset.id));
            editingBudgetId = parseInt(dataset.id);
            document.getElementById('salvar-orcamento-btn').textContent = 'Atualizar Orçamento';
        } else if (classList.contains('copy-orcamento-btn')) {
            copyBudget(parseInt(dataset.id));
        } else if (classList.contains('view-orcamento-btn')) {
            viewOrcamentoDetails(parseInt(dataset.id));
        } else if (classList.contains('delete-orcamento-btn')) {
            deleteBudget(parseInt(dataset.id));
        } else if (classList.contains('load-rascunho-btn')) {
            loadRascunho(parseInt(dataset.id));
        } else if (classList.contains('delete-rascunho-btn')) {
            deleteRascunho(parseInt(dataset.id));
        } else if (classList.contains('save-produto-btn')) {
            const b = savedBudgets.find(x => x.id === parseInt(dataset.id));
            if (b) {
                (async () => {
                    const exists = products.some(p => p.name.toLowerCase() === b.produto.toLowerCase());
                    if (exists) {
                        showToast('Produto "' + b.produto + '" já existe no catálogo!', 'error');
                        return;
                    }
                    const isKit = b.isKit || b.produto?.startsWith('KIT - ');
                    const qtd = isKit ? 1 : (b.quantidade || 1);
                    const precoProd = isKit ? b.precoFinal : (b.precoFinal / qtd);
                    const custoMpTotal = isMarketplaceMode(b.modoCalculo) ? ((b.precoFinal * (b.taxa || 0) / 100) + (b.taxaFixa || 0)) : 0;
                    const custoComTaxaTotal = b.custoTotal + custoMpTotal;
                    const custoProd = isKit ? custoComTaxaTotal : (custoComTaxaTotal / qtd);
                    await addProduct(b.produto, precoProd, custoProd, 1, '', b.modoCalculo);
                    const novo = products.find(p => p.name.toLowerCase() === b.produto.toLowerCase());
                    if (novo) {
                        novo.modoCalculo = b.modoCalculo || 'grafica';
                        try {
                            await supabaseClient.from('produtos').update({ modo_calculo: novo.modoCalculo }).eq('id', novo.id);
                        } catch (e) {
                            console.error('Erro ao atualizar modo_calculo do produto:', e);
                        }
                        novo.budgetData = {
                            materiais: b.materials || [],
                            maquinas: b.machines || [],
                            tempoGasto: b.tempoGasto,
                            valorHora: b.valorHora,
                            margem: b.margem,
                            taxa: b.taxa,
                            taxaFixa: b.taxaFixa || 0,
                            custoMateriais: b.custoMateriais,
                            custoMaquinas: b.custoMaquinas,
                            custoMO: b.custoMO,
                            custoFixo: b.custoFixo,
                            custoTotal: b.custoTotal,
                            custoMarketplace: b.custoMarketplace != null ? b.custoMarketplace : (isMarketplaceMode(b.modoCalculo) ? (b.precoFinal * (b.taxa || 0) / 100 + (b.taxaFixa || 0)) : 0),
                            valorRecebido: b.valorRecebido ?? (isMarketplaceMode(b.modoCalculo) ? (b.precoFinal - (b.custoMarketplace != null ? b.custoMarketplace : 0)) : b.precoFinal),
                            quantidade: b.quantidade,
                            modoCalculo: b.modoCalculo,
                            peso: b.peso,
                            tempoImpressao: b.tempoImpressao,
                            falhas: b.falhas,
                            acabamento: b.acabamento,
                            fixacao: b.fixacao,
                            roiMeses: b.roiMeses,
                            maquinasAtivas: b.maquinasAtivas,
                            filamentoId: b.filamentoId,
                            precoFinal: b.precoFinal,
                            lucro: b.lucro
                        };
                        persistProdutoBudget(novo.id, novo.budgetData);
                        // Vincula o orçamento ao produto criado
                        const budgetToLink = savedBudgets.find(x => x.id === b.id) || b;
                        budgetToLink.produtoId = novo.id;
                        try {
                            await supabaseClient.from('orcamentos').update({ produto_id: novo.id }).eq('id', b.id);
                        } catch (e) {
                            console.error('Erro ao vincular orçamento ao produto:', e);
                        }
                        saveOrcamentoData();
                    }
                })();
            }
        } else if (classList.contains('view-product-budget-btn')) {
            const p = products.find(x => x.id === parseInt(dataset.id));
            if (p) showProductBudgetDetails(p);
        }
    });

    const sidebar = document.getElementById('sidebar');
    const overlay = document.getElementById('sidebar-overlay');

    const openSidebar = () => {
        sidebar.classList.remove('-translate-x-full');
        overlay.classList.remove('hidden');
    };

    const closeSidebar = () => {
        sidebar.classList.add('-translate-x-full');
        overlay.classList.add('hidden');
    };

    safeAddListener('hamburger-btn', 'click', openSidebar);
    safeAddListener('sidebar-overlay', 'click', closeSidebar);

    if (sidebar) sidebar.addEventListener('click', (e) => {
        if (e.target.closest('.sidebar-item')) {
            if (!overlay.classList.contains('hidden')) {
                closeSidebar();
            }
        }
    });

    addOrcamentoEventListeners();
}

// ===================================================================================
// MÓDULO DE ORÇAMENTO E PRECIFICAÇÃO (CALCULADORA_PAPELARIA)
// ===================================================================================
let machines = [];
let supplyCatalog = [];
let filamentCatalog = [
    { id: 1, name: 'PLA', priceKg: 125 },
    { id: 2, name: 'PETG', priceKg: 75 },
    { id: 3, name: 'ABS', priceKg: 90 },
    { id: 4, name: 'ABS Comum', priceKg: 60 },
    { id: 5, name: 'ABS Barato', priceKg: 45 },
    { id: 6, name: 'Nylon', priceKg: 150 },
    { id: 7, name: 'ABS Wood', priceKg: 110 },
    { id: 8, name: 'PLA Silk', priceKg: 150 },
    { id: 9, name: 'TPU', priceKg: 160 },
    { id: 10, name: 'PC', priceKg: 180 },
    { id: 11, name: 'Outro...', priceKg: 0 }
];
let orcamentoMachinesFromDB = false;
let orcamentoSuppliesFromDB = false;
let orcamentoFilamentsFromDB = false;
let orcamentoBudgetsFromDB = false;
let orcamentoRascunhosFromDB = false;
let orcamentoLoadFromDBSuccess = false;
let savedBudgets = [];
let currentBudgetMaterials = [];
let currentBudgetMachines = [];
let editingBudgetId = null;
let currentBudgetFilaments = [];
let orcamentoSelectType = '';
let orcamentoSelectData = null;
let orcPrecoFinalChanged = false;
let selectedOrcamentos = new Set();
let orcamentoSelectChecked = new Set();

function loadOrcamentoData() {
    try {
        if (!orcamentoMachinesFromDB) {
            const saved = localStorage.getItem('orcamentoMachines');
            if (saved) machines = JSON.parse(saved);
        }
        if (!orcamentoSuppliesFromDB) {
            const saved2 = localStorage.getItem('orcamentoSupplies');
            if (saved2) supplyCatalog = JSON.parse(saved2);
        }
        if (!orcamentoFilamentsFromDB) {
            const saved3 = localStorage.getItem('orcamentoFilaments');
            if (saved3) filamentCatalog = JSON.parse(saved3);
        }
        if (!orcamentoBudgetsFromDB) {
            const saved4 = localStorage.getItem('orcamentoBudgets');
            if (saved4) savedBudgets = JSON.parse(saved4);
        }
        if (!orcamentoRascunhosFromDB) {
            const saved5 = localStorage.getItem('orcamentoRascunhos');
            if (saved5 && rascunhos.length === 0) rascunhos = JSON.parse(saved5);
        }
    } catch (e) { console.error(e); }
}

const ORC_CONFIG_KEYS = [
    'orc-quantidade', 'orc-tempo-gasto', 'orc-margem', 'orc-valor-hora',
    'orc-taxa-plataforma', 'orc-taxa-fixa',
    'orc-aluguel', 'orc-internet', 'orc-mei', 'orc-outros',
    'orc-horas-dia', 'orc-dias-mes',
    'orc-falhas', 'orc-acabamento', 'orc-fixacao',
    'orc-roi-meses', 'orc-maquinas-ativas',
    'orc-custo-fixo-3d', 'orc-preco-luz', 'orc-horas-dia-3d', 'orc-dias-mes-3d',
    'orc-vl-margem-venda-direta', 'orc-vl-margem-consignacao', 'orc-vl-qtd-minima'
];

const VENDA_LOJISTA_PADRAO = { margemVendaDireta: 30, margemConsignacao: 20, qtdMinima: 20 };
const VENDA_LOJISTA_CONFIGS = [
    { id: 'orc-vl-margem-venda-direta', chave: 'margemVendaDireta', padrao: VENDA_LOJISTA_PADRAO.margemVendaDireta },
    { id: 'orc-vl-margem-consignacao', chave: 'margemConsignacao', padrao: VENDA_LOJISTA_PADRAO.margemConsignacao },
    { id: 'orc-vl-qtd-minima', chave: 'qtdMinima', padrao: VENDA_LOJISTA_PADRAO.qtdMinima }
];

function getMargemPadraoCanal(canal) {
    const inlineId = canal === 'consignacao' ? 'orc-b2b-margem-consignacao' : 'orc-b2b-margem-venda-direta';
    const inlineEl = document.getElementById(inlineId);
    const inline = inlineEl ? parseFloat(inlineEl.value) : NaN;
    if (!isNaN(inline) && inline >= 0 && inline < 100) return inline;
    const id = canal === 'consignacao' ? 'orc-vl-margem-consignacao' : 'orc-vl-margem-venda-direta';
    const el = document.getElementById(id);
    const valor = el ? parseFloat(el.value) : NaN;
    return isNaN(valor) ? (canal === 'consignacao' ? VENDA_LOJISTA_PADRAO.margemConsignacao : VENDA_LOJISTA_PADRAO.margemVendaDireta) : valor;
}

function getQtdMinimaPadrao() {
    const el = document.getElementById('orc-vl-qtd-minima');
    const valor = el ? parseFloat(el.value) : NaN;
    return isNaN(valor) || valor < 1 ? VENDA_LOJISTA_PADRAO.qtdMinima : valor;
}

function getQtdMinimaVendaLojista(fallback = 1) {
    const min = Math.ceil(parseFloat(document.getElementById('orc-qtd-min-lojista')?.value) || 0);
    return min >= 1 ? min : (fallback || 1);
}

function getCanalVendaAtual() {
    const canal = document.getElementById('orc-canal-venda')?.value;
    return canal === 'consignacao' ? 'consignacao' : 'venda_direta';
}

function getMargemCanalInput() {
    const margem = parseFloat(document.getElementById('orc-margem-canal')?.value);
    return isNaN(margem) ? getMargemPadraoCanal(getCanalVendaAtual()) : margem;
}

function getCustoLoja(canal) {
    const id = canal === 'consignacao' ? 'orc-b2b-custo-loja-consignacao' : 'orc-b2b-custo-loja-venda-direta';
    const raw = String(document.getElementById(id)?.value || '').replace(',', '.').trim();
    const valor = parseFloat(raw);
    return isNaN(valor) || valor <= 0 ? 0 : valor;
}

function getPrecoFinalLojista() {
    return getCustoLoja('venda_direta');
}

function getCanalVendaFormData() {
    return {
        canal: 'venda_direta',
        vendaLojista: !!document.getElementById('orc-venda-lojista-check')?.checked,
        qtdMin: 0,
        margemCanal: getMargemPadraoCanal('venda_direta'),
        precoFinalLojista: getCustoLoja('venda_direta'),
        custoLojaConsignacao: getCustoLoja('consignacao'),
        custoLojaVendaDireta: getCustoLoja('venda_direta'),
        margemVendaDireta: getMargemPadraoCanal('venda_direta'),
        margemConsignacao: getMargemPadraoCanal('consignacao')
    };
}

function normalizarCanalVenda(canalVenda) {
    const cv = canalVenda || {};
    const canal = cv.canal === 'consignacao' ? 'consignacao' : 'venda_direta';
    return {
        canal,
        vendaLojista: !!cv.vendaLojista,
        qtdMin: parseFloat(cv.qtdMin) || 0,
        margemCanal: parseFloat(cv.margemCanal) || getMargemPadraoCanal(canal),
        precoFinalLojista: parseFloat(cv.precoFinalLojista) || parseFloat(cv.custoLojaVendaDireta) || 0,
        custoLojaConsignacao: parseFloat(cv.custoLojaConsignacao) || 0,
        custoLojaVendaDireta: parseFloat(cv.custoLojaVendaDireta) || parseFloat(cv.precoFinalLojista) || 0,
        margemVendaDireta: parseFloat(cv.margemVendaDireta) || getMargemPadraoCanal('venda_direta'),
        margemConsignacao: parseFloat(cv.margemConsignacao) || getMargemPadraoCanal('consignacao')
    };
}

function canalVendaBadge(canal) {
    if (canal === 'consignacao') {
        return '<span class="text-xs bg-fuchsia-100 text-fuchsia-800 dark:bg-fuchsia-900 dark:text-fuchsia-200 px-1.5 py-0.5 rounded font-bold whitespace-nowrap">CONSIGNAÇÃO</span>';
    }
    return '<span class="text-xs bg-emerald-100 text-emerald-800 dark:bg-emerald-900 dark:text-emerald-200 px-1.5 py-0.5 rounded font-bold whitespace-nowrap">VENDA DIRETA</span>';
}

let orcMargemCanalManual = false;
let orcBaseCalculoLojista = null;
let orcPrecoFinalLojistaChanged = false;

function setBaseCalculoLojista(base) {
    orcBaseCalculoLojista = base;
    renderResultadoVendaLojista();
}

function renderResultadoVendaLojista() {
    const box = document.getElementById('orc-lojista-resultados');
    if (!box) return;
    const ativo = !!document.getElementById('orc-venda-lojista-check')?.checked;
    const base = orcBaseCalculoLojista;
    box.classList.toggle('hidden', !ativo || !base);
    if (!ativo || !base) return;

    const meuCusto = Math.max(0, base.custoExibido != null ? base.custoExibido : base.custoTotal);
    const valorVenda = Math.max(0, base.precoExibido > 0 ? base.precoExibido : (base.precoSugerido || 0));

    const renderCenario = (canal, ids) => {
        const margem = Math.min(99, Math.max(0, getMargemPadraoCanal(canal)));
        const sugestao = meuCusto / (1 - margem / 100);
        const inputId = canal === 'consignacao' ? 'orc-b2b-custo-loja-consignacao' : 'orc-b2b-custo-loja-venda-direta';
        const input = document.getElementById(inputId);
        const autoId = canal === 'consignacao' ? '_orcB2BAutoConsignacao' : '_orcB2BAutoVendaDireta';
        if (input) {
            input.placeholder = formatCurrency(sugestao);
            const digitado = parseFloat(String(input.value || '').replace(',', '.'));
            const isManual = input._orcB2BManual === true;
            if (!isManual) input.value = sugestao.toFixed(2);
        }
        const custoLoja = getCustoLoja(canal) || sugestao;

        const lucroLoja = valorVenda - custoLoja;
        const percentualLoja = valorVenda > 0 ? (lucroLoja / valorVenda) * 100 : 0;
        const meuLucro = custoLoja - meuCusto;
        const percentualMeuLucro = custoLoja > 0 ? (meuLucro / custoLoja) * 100 : 0;

        const set = (id, valor) => { const el = document.getElementById(id); if (el) el.textContent = valor; };
        set(ids.custo, formatCurrency(meuCusto));
        set(ids.venda, formatCurrency(valorVenda));
        set(ids.lucro, formatCurrency(lucroLoja));
        set(ids.percentual, percentualLoja.toFixed(2).replace('.', ',') + '%');
        set(ids.meuLucro, formatCurrency(meuLucro));
        set(ids.percentualMeuLucro, percentualMeuLucro.toFixed(2).replace('.', ',') + '%');
    };

    renderCenario('consignacao', {
        custo: 'orc-b2b-custo-consignacao',
        venda: 'orc-b2b-venda-consignacao',
        lucro: 'orc-b2b-lucro-consignacao',
        percentual: 'orc-b2b-percentual-consignacao',
        meuLucro: 'orc-b2b-meu-lucro-consignacao',
        percentualMeuLucro: 'orc-b2b-percentual-meu-lucro-consignacao'
    });
    renderCenario('venda_direta', {
        custo: 'orc-b2b-custo-venda-direta',
        venda: 'orc-b2b-venda-venda-direta',
        lucro: 'orc-b2b-lucro-venda-direta',
        percentual: 'orc-b2b-percentual-venda-direta',
        meuLucro: 'orc-b2b-meu-lucro-venda-direta',
        percentualMeuLucro: 'orc-b2b-percentual-meu-lucro-venda-direta'
    });
}

function updateHintMargemCanal() {
    const hint = document.getElementById('orc-margem-canal-hint');
    if (!hint) return;
    const canal = getCanalVendaAtual();
    const nomeCanal = canal === 'consignacao' ? 'Consignação' : 'Venda Direta';
    const origem = orcMargemCanalManual ? ' (editada manualmente)' : ' (padrão configurado)';
    hint.textContent = `Margem ${nomeCanal}: ${getMargemPadraoCanal(canal).toFixed(1).replace('.', ',')}%${origem}`;
    renderResultadoVendaLojista();
}

function aplicarMargemCanalPadrao(forcar = false) {
    const input = document.getElementById('orc-margem-canal');
    if (!input) return;
    if (orcMargemCanalManual && !forcar) { updateHintMargemCanal(); return; }
    input.value = getMargemPadraoCanal(getCanalVendaAtual());
    updateHintMargemCanal();
}

function toggleVendaLojistaUI() {
    const check = document.getElementById('orc-venda-lojista-check');
    const margens = document.getElementById('orc-b2b-margens');
    if (!check) return;
    if (margens) margens.classList.toggle('hidden', !check.checked);
    renderResultadoVendaLojista();
}

function restaurarPadroesVendaLojista() {
    VENDA_LOJISTA_CONFIGS.forEach(cfg => {
        const el = document.getElementById(cfg.id);
        if (el) el.value = cfg.padrao;
    });
    const consignacao = document.getElementById('orc-b2b-margem-consignacao');
    if (consignacao) consignacao.value = VENDA_LOJISTA_PADRAO.margemConsignacao;
    const direta = document.getElementById('orc-b2b-margem-venda-direta');
    if (direta) direta.value = VENDA_LOJISTA_PADRAO.margemVendaDireta;
    orcMargemCanalManual = false;
    renderResultadoVendaLojista();
    saveOrcamentoAdvancedConfig();
    showToast('Margens B2B restauradas!');
}

function aplicarCanalVendaNoFormulario(canalVenda) {
    const cv = normalizarCanalVenda(canalVenda);
    const check = document.getElementById('orc-venda-lojista-check');
    if (check) check.checked = cv.vendaLojista;
    const margemConsignacao = document.getElementById('orc-b2b-margem-consignacao');
    if (margemConsignacao) margemConsignacao.value = cv.margemConsignacao;
    const margemVendaDireta = document.getElementById('orc-b2b-margem-venda-direta');
    if (margemVendaDireta) margemVendaDireta.value = cv.margemVendaDireta;
    const custoLojaConsignacao = document.getElementById('orc-b2b-custo-loja-consignacao');
    if (custoLojaConsignacao) custoLojaConsignacao.value = cv.custoLojaConsignacao > 0 ? cv.custoLojaConsignacao.toFixed(2) : '';
    const custoLojaVendaDireta = document.getElementById('orc-b2b-custo-loja-venda-direta');
    if (custoLojaVendaDireta) custoLojaVendaDireta.value = cv.custoLojaVendaDireta > 0 ? cv.custoLojaVendaDireta.toFixed(2) : '';
    orcPrecoFinalLojistaChanged = cv.custoLojaVendaDireta > 0;
    orcMargemCanalManual = false;
    orcBaseCalculoLojista = null;
    toggleVendaLojistaUI();
}

function saveOrcamentoAdvancedConfig() {
    const config = {};
    ORC_CONFIG_KEYS.forEach(id => {
        const el = document.getElementById(id);
        if (el) config[id] = el.value;
    });
    try {
        localStorage.setItem('orcamentoAdvancedConfig', JSON.stringify(config));
    } catch (e) { console.error(e); }
    aplicarMargemCanalPadrao();
    updateHintMargemCanal();
    syncConfigToSupabase();
}

function loadOrcamentoAdvancedConfig() {
    try {
        const saved = localStorage.getItem('orcamentoAdvancedConfig');
        if (saved) {
            const config = JSON.parse(saved);
            ORC_CONFIG_KEYS.forEach(id => {
                const el = document.getElementById(id);
                if (el && config[id] !== undefined) el.value = config[id];
            });
        }
    } catch (e) { console.error(e); }
    aplicarMargemCanalPadrao();
    loadConfigFromSupabase();
}

async function syncConfigToSupabase() {
    const config = {};
    ORC_CONFIG_KEYS.forEach(id => {
        const el = document.getElementById(id);
        if (el) config[id] = el.value;
    });
    try {
        const { data: { user } } = await supabaseClient.auth.getUser();
        if (!user) return;
        const { error } = await supabaseClient.from('user_settings').upsert({
            user_id: user.id,
            settings_json: config,
            updated_at: new Date().toISOString()
        }, { onConflict: 'user_id' });
        if (error) throw error;
    } catch (e) {
        console.error('Erro ao salvar config no Supabase:', e);
        showToast('Erro ao salvar configuracoes: ' + (e.message || e), 'error');
    }
}

async function loadConfigFromSupabase() {
    try {
        const { data: { user } } = await supabaseClient.auth.getUser();
        if (!user) return;
        const { data, error } = await supabaseClient.from('user_settings').select('settings_json').eq('user_id', user.id).maybeSingle();
        if (error) throw error;
        if (data && data.settings_json) {
            const config = typeof data.settings_json === 'string' ? JSON.parse(data.settings_json) : data.settings_json;
            ORC_CONFIG_KEYS.forEach(id => {
                const el = document.getElementById(id);
                if (el && config[id] !== undefined) el.value = config[id];
            });
            aplicarMargemCanalPadrao();
            updateHintMargemCanal();
        }
    } catch (e) {
        console.error('Erro ao carregar config do Supabase:', e);
    }
}

function saveOrcamentoFilaments() {
    try {
        localStorage.setItem('orcamentoFilaments', JSON.stringify(filamentCatalog));
    } catch (e) { console.error(e); }
}

function populateFilamentoSelect() {}


function getTempoImpressaoMin() {
    return currentBudgetFilaments.reduce((sum, f) => sum + (f.selectedTimeMinutes || 0), 0);
}

function getOrcamento3DDefaultPower() {
    const powers = machines.map(m => parseFloat(m.power)).filter(p => p > 0);
    if (!powers.length) return 200;
    return powers.reduce((sum, p) => sum + p, 0) / powers.length;
}

function getOrcamento3DEnergyCost(tempoImpressao) {
    const precoLuz = parseFloat(document.getElementById('orc-preco-luz')?.value) || 0;
    if (precoLuz <= 0 || tempoImpressao <= 0) return 0;
    const withTime = currentBudgetMachines.reduce((sum, m) => {
        const machineObj = m.machineIndex !== undefined ? machines[m.machineIndex] : machines.find(mac => mac.name === m.name);
        const power = parseFloat(machineObj?.power) || 0;
        return power > 0 && (m.timeMinutes || 0) > 0 ? sum + (power / 1000) * precoLuz * (m.timeMinutes / 60) : sum;
    }, 0);
    if (withTime > 0) return withTime;
    return (getOrcamento3DDefaultPower() / 1000) * precoLuz * (tempoImpressao / 60);
}

function addFilamento(name, priceKg) {
    if (!name || !priceKg) return;
    const maxId = filamentCatalog.reduce((max, f) => Math.max(max, f.id), 0);
    filamentCatalog.push({ id: maxId + 1, name, priceKg: parseFloat(priceKg) });
    saveOrcamentoFilaments();
    syncFilamentosToSupabase();
    populateFilamentoSelect();
}

function editFilamento(id, name, priceKg) {
    const idx = filamentCatalog.findIndex(f => f.id === id);
    if (idx === -1) return;
    filamentCatalog[idx] = { id, name, priceKg: parseFloat(priceKg) };
    saveOrcamentoFilaments();
    syncFilamentosToSupabase();
    populateFilamentoSelect();
}

function deleteFilamento(id) {
    filamentCatalog = filamentCatalog.filter(f => f.id !== id);
    saveOrcamentoFilaments();
    syncFilamentosToSupabase();
    populateFilamentoSelect();
}

function saveOrcamentoData() {
    try {
        localStorage.setItem('orcamentoMachines', JSON.stringify(machines));
        localStorage.setItem('orcamentoSupplies', JSON.stringify(supplyCatalog));
        localStorage.setItem('orcamentoFilaments', JSON.stringify(filamentCatalog));
        localStorage.setItem('orcamentoBudgets', JSON.stringify(savedBudgets));
        localStorage.setItem('orcamentoRascunhos', JSON.stringify(rascunhos));
    } catch (e) { console.error(e); }
}

async function syncMachinesToSupabase() {
    try {
        const { error: delError } = await supabaseClient.from('maquinas').delete().neq('id', 0);
        if (delError) {
            showToast('Erro SQL (maquinas): ' + delError.message, 'error');
            return false;
        }
        for (const m of machines) {
            const { error } = await supabaseClient.from('maquinas').insert([{
                id: m.id,
                nome: m.name,
                potencia: m.power,
                preco_luz: m.electricityPrice,
                valor_maquina: m.machineValue,
                anos_uso: m.yearsOfUse,
                horas_dia: m.hoursPerDay,
                depreciacao: m.depreciation || null,
                custo_hora: m.costPerHour
            }]);
            if (error) {
                showToast('Erro SQL (maquinas insert): ' + error.message, 'error');
                return false;
            }
        }
        return true;
    } catch (e) {
        showToast('Erro sync maquinas: ' + e.message, 'error');
        return false;
    }
}

async function syncBudgetsToSupabase() {
    try {
        const { error: delError } = await supabaseClient.from('orcamentos').delete().neq('id', 0);
        if (delError) {
            showToast('Erro SQL (orcamentos): ' + delError.message, 'error');
            return false;
        }
        for (const b of savedBudgets) {
            const { error } = await supabaseClient.from('orcamentos').insert([{
                id: b.id,
                data: b.date,
                cliente_nome: b.clienteName,
                cliente_id: b.clienteId ? parseInt(b.clienteId) : null,
                produto: b.produto,
                quantidade: b.quantidade,
                custo_total: b.custoTotal,
                preco_sugerido: b.precoSugerido,
                preco_final: b.precoFinal,
                lucro: b.lucro,
                margem: b.margem,
                taxa_plataforma: b.taxa,
                taxa_fixa: b.taxaFixa || 0,
                tempo_gasto: b.tempoGasto,
                valor_hora: b.valorHora,
                materiais_json: JSON.stringify(b.materials || []),
                maquinas_json: JSON.stringify(b.machines || []),
                filamentos_json: JSON.stringify(b.filamentos || []),
                custos_fixos_json: JSON.stringify({
                    aluguel: b.aluguel, internet: b.internet, mei: b.mei, outros: b.outros,
                    horas_dia: b.horasDia, dias_mes: b.diasMes,
                    custo_fixo_3d: b.custoFixo3D || 0, preco_luz: b.precoLuz || 0,
                    horas_dia_3d: b.horasDia3d || 8, dias_mes_3d: b.diasMes3d || 22,
                    venda_lojista: b.canalVenda || null
                }),
                modo_calculo: b.modoCalculo || 'grafica',
                is_kit: b.isKit || false,
                preco_kit: b.precoKit || 0,
                produto_id: b.produtoId || null,
                status: b.status || 'rascunho',
                created_at: b.createdAt
            }]);
            if (error) {
                showToast('Erro SQL (orcamentos insert): ' + error.message, 'error');
                return false;
            }
        }
        return true;
    } catch (e) {
        showToast('Erro sync orcamentos: ' + e.message, 'error');
        return false;
    }
}

async function syncSuppliesToSupabase() {
    try {
        const { error: delError } = await supabaseClient.from('insumos_orcamento').delete().neq('id', 0);
        if (delError) {
            showToast('Erro SQL (insumos_orcamento): ' + delError.message, 'error');
            return false;
        }
        for (const s of supplyCatalog) {
            const { error } = await supabaseClient.from('insumos_orcamento').insert([{
                id: s.id, nome: s.name, preco_pacote: s.packagePrice,
                qtd_pacote: s.packageQuantity, custo_unitario: s.unitCost
            }]);
            if (error) {
                showToast('Erro SQL (insumos_orcamento insert): ' + error.message, 'error');
                return false;
            }
        }
        return true;
    } catch (e) {
        showToast('Erro sync insumos: ' + e.message, 'error');
        return false;
    }
}

async function syncFilamentosToSupabase() {
    try {
        const { error: delError } = await supabaseClient.from('filamentos').delete().neq('id', 0);
        if (delError) {
            const msg = delError.message || '';
            if (delError.code === '42P01' || msg.includes('Could not find the table') || msg.includes('does not exist')) {
                console.warn('Tabela filamentos ainda não existe no Supabase. Execute supabase_rls_orcamento.sql no SQL Editor.');
                return false;
            }
            console.error('Erro ao limpar filamentos no Supabase:', delError.message);
            showToast('Erro SQL (filamentos): ' + delError.message, 'error');
            return false;
        }
        for (const f of filamentCatalog) {
            const { error } = await supabaseClient.from('filamentos').insert([{
                id: f.id, nome: f.name, preco_kg: f.priceKg
            }]);
            if (error) {
                console.error('Erro ao inserir filamento no Supabase:', error.message);
                showToast('Erro SQL (filamentos insert): ' + error.message, 'error');
                return false;
            }
        }
        return true;
    } catch (e) {
        console.error('Erro sync filamentos:', e.message);
        showToast('Erro sync filamentos: ' + e.message, 'error');
        return false;
    }
}

async function syncRascunhosToSupabase() {
    try {
        const { error: delError } = await supabaseClient.from('rascunhos').delete().neq('id', 0);
        if (delError) {
            showToast('Erro SQL (rascunhos): ' + delError.message, 'error');
            return false;
        }
        for (const r of rascunhos) {
            const { error } = await supabaseClient.from('rascunhos').insert([{
                id: r.id, data: r.date || '', cliente_nome: r.clienteName || '',
                cliente_id: r.clienteId ? parseInt(r.clienteId) : null,
                produto: r.produto || '', quantidade: r.quantidade || 1,
                tempo_gasto: r.tempoGasto || 0, valor_hora: r.valorHora || 0,
                margem: r.margem || 0, taxa_plataforma: r.taxa || 0, taxa_fixa: r.taxaFixa || 0,
                aluguel: r.aluguel || 0, internet: r.internet || 0, mei: r.mei || 0, outros: r.outros || 0,
                horas_dia: r.horasDia || 1, dias_mes: r.diasMes || 1,
                modo_calculo: r.modoCalculo || 'grafica',
                peso: r.peso || 0, filamento_id: r.filamentoId || null,
                filamentos_json: JSON.stringify(r.filamentos || []),
                tempo_impressao: r.tempoImpressao || 0,
                falhas: r.falhas || 10, acabamento: r.acabamento || 10,
                fixacao: r.fixacao || 0.10, roi_meses: r.roiMeses || 12,
                maquinas_ativas: r.maquinasAtivas || 1,
                custo_fixo_3d: r.custoFixo3D || 0, preco_luz: r.precoLuz || 0,
                horas_dia_3d: r.horasDia3d || 8, dias_mes_3d: r.diasMes3d || 22,
                materiais_json: JSON.stringify(r.materials || []),
                maquinas_json: JSON.stringify(r.machines || []),
                custos_fixos_json: JSON.stringify({
                    aluguel: r.aluguel, internet: r.internet, mei: r.mei, outros: r.outros,
                    horas_dia: r.horasDia, dias_mes: r.diasMes,
                    custo_fixo_3d: r.custoFixo3D || 0, preco_luz: r.precoLuz || 0,
                    horas_dia_3d: r.horasDia3d || 8, dias_mes_3d: r.diasMes3d || 22
                }),
                is_kit: r.isKit || false, preco_kit: r.precoKit || 0,
                produto_id: r.produtoId || null, created_at: r.createdAt
            }]);
            if (error) {
                showToast('Erro SQL (rascunhos insert): ' + error.message, 'error');
                return false;
            }
        }
        return true;
    } catch (e) {
        showToast('Erro sync rascunhos: ' + e.message, 'error');
        return false;
    }
}

// --- SALVAR OS DADOS DE ORÇAMENTO DE UM PRODUTO (local + Supabase) ---
function persistProdutoBudget(produtoId, budgetData) {
    try {
        localStorage.setItem('produtoBudgetData_' + produtoId, JSON.stringify(budgetData));
    } catch (e) { console.error(e); }
    supabaseClient.from('produto_budget').upsert({
        produto_id: produtoId,
        budget_json: budgetData,
        updated_at: new Date().toISOString()
    }, { onConflict: 'produto_id' })
    .then(({ error }) => {
        if (error) console.error('Erro ao sincronizar dados do produto:', error.message || error);
    })
    .catch(e => console.error('Erro ao sincronizar dados do produto:', e.message || e));
}

// --- ENVIAR TODOS OS DADOS DE ORÇAMENTO DOS PRODUTOS PARA O SUPABASE ---
async function syncProdutoBudgetToSupabase() {
    const rows = [];
    products.forEach(p => {
        if (p.budgetData) {
            rows.push({ produto_id: p.id, budget_json: p.budgetData, updated_at: new Date().toISOString() });
        }
    });
    for (let i = 0; i < localStorage.length; i++) {
        const key = localStorage.key(i);
        if (key && key.indexOf('produtoBudgetData_') === 0) {
            const id = parseInt(key.replace('produtoBudgetData_', ''), 10);
            if (!products.some(p => p.id === id)) {
                try {
                    rows.push({ produto_id: id, budget_json: JSON.parse(localStorage.getItem(key)), updated_at: new Date().toISOString() });
                } catch (e) { /* ignora itens invalidos */ }
            }
        }
    }
    if (rows.length === 0) return true;
    try {
        const { error } = await supabaseClient.from('produto_budget').upsert(rows, { onConflict: 'produto_id' });
        if (error) throw error;
        return true;
    } catch (e) {
        console.error('Erro ao sincronizar dados dos produtos:', e.message || e);
        return false;
    }
}

async function syncAllToSupabase(silent = false) {
    loadOrcamentoData();
    if (!silent) {
        console.log('Máquinas para sync:', machines.length);
        console.log('Insumos para sync:', supplyCatalog.length);
        console.log('Orçamentos para sync:', savedBudgets.length);
        console.log('Rascunhos para sync:', rascunhos.length);
    }
    const machinesOk = await syncMachinesToSupabase();
    const suppliesOk = await syncSuppliesToSupabase();
    const filamentosOk = await syncFilamentosToSupabase();
    const budgetsOk = await syncBudgetsToSupabase();
    const rascunhosOk = await syncRascunhosToSupabase();
    const caixaOk = await syncCashBalanceToSupabase();
    const produtosBudgetOk = await syncProdutoBudgetToSupabase();
    if (machinesOk && suppliesOk && filamentosOk && budgetsOk && rascunhosOk && produtosBudgetOk) {
        if (!silent) showToast('Dados sincronizados com a nuvem!', 'success');
    } else {
        if (!silent) showToast('Sincronização parcial. Execute o SQL no Supabase primeiro.', 'error');
    }
}

// --- MIGRAR DADOS LOCAIS (ainda não enviados) PARA O SUPABASE ---
async function mergeLocalOrcamentoToSupabase() {
    try {
        loadOrcamentoData();
        const hasLocalOnly =
            (!orcamentoMachinesFromDB && machines.length > 0) ||
            (!orcamentoSuppliesFromDB && supplyCatalog.length > 0) ||
            (!orcamentoFilamentsFromDB && filamentCatalog.length > 0) ||
            (!orcamentoBudgetsFromDB && savedBudgets.length > 0) ||
            (!orcamentoRascunhosFromDB && rascunhos.length > 0);
        if (hasLocalOnly) {
            await syncAllToSupabase(true);
        }
    } catch (e) {
        console.error('Erro ao migrar dados locais para a nuvem:', e.message || e);
    }
}

function isMarketplaceMode(modo) {
    return modo === 'grafica_marketplace' || modo === 'impressao3d_marketplace' || modo === 'misto_marketplace';
}

function getBaseMode(modo) {
    if (modo === 'grafica_marketplace') return 'grafica';
    if (modo === 'impressao3d_marketplace') return 'impressao3d';
    if (modo === 'misto_marketplace') return 'misto';
    return modo;
}

function calcPrecoSugerido(custo, margem, taxa, taxaFixa, isMp) {
    const markupPct = margem / 100;
    if (taxa >= 100) return 0;
    return (custo * (1 + markupPct) + taxaFixa) / (1 - taxa / 100);
}

function updateMarketplaceUI() {
    const modo = document.getElementById('orc-modo-calculo');
    const marketplaceCheck = document.getElementById('orc-marketplace-check');
    if (!modo || !marketplaceCheck) return;
    const isMp = isMarketplaceMode(modo.value);
    marketplaceCheck.checked = isMp;
    const taxaInput = document.getElementById('orc-taxa-plataforma');
    const taxaFixaInput = document.getElementById('orc-taxa-fixa');
    if (taxaInput) taxaInput.disabled = !isMp;
    if (taxaFixaInput) taxaFixaInput.disabled = !isMp;
    const mpFields = document.getElementById('orc-marketplace-fields');
    const valorField = document.getElementById('orc-valor-recebido-field');
    if (mpFields) mpFields.style.display = isMp ? '' : 'none';
    if (valorField) valorField.style.display = isMp ? '' : 'none';
}

function toggleOrcamentoMode() {
    const modo = document.getElementById('orc-modo-calculo');
    const marketplaceCheck = document.getElementById('orc-marketplace-check');
    const fields3d = document.getElementById('orc-3d-fields');
    if (!modo || !fields3d) return;
    const moRow = document.getElementById('orc-result-mo');
    const baseModo = getBaseMode(modo.value);
    const is3d = baseModo === 'impressao3d' || baseModo === 'misto';
    const isPure3d = baseModo === 'impressao3d';
    if (is3d) {
        fields3d.classList.remove('hidden');
    } else {
        fields3d.classList.add('hidden');
    }
    const filamentosSection = document.getElementById('orc-3d-filamentos-section');
    if (filamentosSection) {
        filamentosSection.style.display = is3d ? '' : 'none';
    }
    const margemLabel = document.getElementById('orc-margem-label');
    if (margemLabel) {
        margemLabel.textContent = 'Markup (%)';
    }
    if (moRow && moRow.parentElement) {
        moRow.parentElement.style.display = isPure3d ? 'none' : '';
    }
    const tempoGastoGroup = document.getElementById('orc-tempo-gasto-group');
    const valorHoraGroup = document.getElementById('orc-valor-hora-group');
    if (isPure3d) {
        if (tempoGastoGroup) tempoGastoGroup.style.display = 'none';
        if (valorHoraGroup) valorHoraGroup.style.display = 'none';
        document.getElementById('orc-tempo-gasto').value = '0';
    } else {
        if (tempoGastoGroup) tempoGastoGroup.style.display = '';
        if (valorHoraGroup) valorHoraGroup.style.display = '';
    }
    if (marketplaceCheck) {
        const isMp = isMarketplaceMode(modo.value);
        marketplaceCheck.checked = isMp;
        const taxaInput = document.getElementById('orc-taxa-plataforma');
        const taxaFixaInput = document.getElementById('orc-taxa-fixa');
        if (taxaInput) taxaInput.disabled = !isMp;
        if (taxaFixaInput) taxaFixaInput.disabled = !isMp;
    }
    calculateBudget();
}

function initOrcamentoModule() {
    addOrcamentoEventListeners();
    loadOrcamentoData();
    const clienteSelect = document.getElementById('orc-cliente');
    if (clienteSelect) {
        clienteSelect.innerHTML = '<option value="">Selecione um cliente</option>';
        const sorted = [...customers].sort((a, b) => a.name.localeCompare(b.name));
        sorted.forEach(c => {
            clienteSelect.innerHTML += `<option value="${c.id}">${c.name}</option>`;
        });
    }
    const dataInput = document.getElementById('orc-data');
    if (dataInput && !dataInput.value) {
        dataInput.value = localDateString();
    }
    renderOrcamentoMaterials();
    renderOrcamentoMachines();
    renderOrcamentoFilamentos();
    toggleVendaLojistaUI();
    toggleOrcamentoMode();
    calculateBudget();
}

function calculateMachineCostPerHour(m) {
    const energyCost = (m.power / 1000) * m.electricityPrice;
    const hoursLife = m.depreciation || (m.yearsOfUse * 12 * 22 * m.hoursPerDay);
    const depCost = hoursLife > 0 ? m.machineValue / hoursLife : 0;
    return energyCost + depCost;
}

async function addMachine(name, power, electricityPrice, machineValue, yearsOfUse, hoursPerDay, depreciation) {
    if (!name || !power || !machineValue) {
        showToast('Preencha os campos obrigatórios!', 'error');
        return;
    }
    const machine = {
        id: Date.now(),
        name, power: parseFloat(power),
        electricityPrice: parseFloat(electricityPrice),
        machineValue: parseFloat(machineValue),
        yearsOfUse: parseFloat(yearsOfUse),
        hoursPerDay: parseFloat(hoursPerDay),
        depreciation: depreciation ? parseFloat(depreciation) : 0
    };
    machine.costPerHour = calculateMachineCostPerHour(machine);
    machines.push(machine);
    saveOrcamentoData();
    const { error } = await supabaseClient.from('maquinas').insert([{
        id: machine.id, nome: machine.name, potencia: machine.power,
        preco_luz: machine.electricityPrice, valor_maquina: machine.machineValue,
        anos_uso: machine.yearsOfUse, horas_dia: machine.hoursPerDay,
        depreciacao: machine.depreciation || null, custo_hora: machine.costPerHour
    }]);
    if (error) console.error('Erro ao salvar máquina no Supabase:', error);
    renderOrcamentoMachinesList();
    showToast(`Máquina "${name}" adicionada!`);
}

async function editMachine(id, name, power, electricityPrice, machineValue, yearsOfUse, hoursPerDay, depreciation) {
    const idx = machines.findIndex(m => m.id === id);
    if (idx === -1) return;
    machines[idx] = {
        id, name, power: parseFloat(power),
        electricityPrice: parseFloat(electricityPrice),
        machineValue: parseFloat(machineValue),
        yearsOfUse: parseFloat(yearsOfUse),
        hoursPerDay: parseFloat(hoursPerDay),
        depreciation: depreciation ? parseFloat(depreciation) : 0
    };
    machines[idx].costPerHour = calculateMachineCostPerHour(machines[idx]);
    saveOrcamentoData();
    const { error } = await supabaseClient.from('maquinas').update({
        nome: name, potencia: parseFloat(power),
        preco_luz: parseFloat(electricityPrice), valor_maquina: parseFloat(machineValue),
        anos_uso: parseFloat(yearsOfUse), horas_dia: parseFloat(hoursPerDay),
        depreciacao: depreciation ? parseFloat(depreciation) : null,
        custo_hora: machines[idx].costPerHour
    }).eq('id', id);
    if (error) console.error('Erro ao atualizar máquina no Supabase:', error);
    renderOrcamentoMachinesList();
    showToast('Máquina atualizada!');
}

function deleteMachine(id) {
    openConfirmationModal('Excluir Máquina', 'Tem certeza?', () => {
        machines = machines.filter(m => m.id !== id);
        saveOrcamentoData();
        supabaseClient.from('maquinas').delete().eq('id', id)
            .then(({ error }) => { if (error) console.error('Erro ao excluir máquina no Supabase:', error); });
        renderOrcamentoMachinesList();
    });
}

async function addSupply(name, packagePrice, packageQuantity) {
    if (!name || !packagePrice || !packageQuantity) {
        showToast('Preencha todos os campos!', 'error');
        return;
    }
    const supply = {
        id: Date.now(),
        name,
        packagePrice: parseFloat(packagePrice),
        packageQuantity: parseFloat(packageQuantity),
        unitCost: parseFloat(packagePrice) / parseFloat(packageQuantity)
    };
    supplyCatalog.push(supply);
    saveOrcamentoData();
    const { error } = await supabaseClient.from('insumos_orcamento').insert([{
        id: supply.id, nome: supply.name, preco_pacote: supply.packagePrice,
        qtd_pacote: supply.packageQuantity, custo_unitario: supply.unitCost
    }]);
    if (error) console.error('Erro ao salvar insumo no Supabase:', error);
    renderOrcamentoSuppliesList();
    showToast(`Insumo "${name}" adicionado!`);
}

async function editSupply(id, name, packagePrice, packageQuantity) {
    const idx = supplyCatalog.findIndex(s => s.id === id);
    if (idx === -1) return;
    supplyCatalog[idx] = {
        id, name,
        packagePrice: parseFloat(packagePrice),
        packageQuantity: parseFloat(packageQuantity),
        unitCost: parseFloat(packagePrice) / parseFloat(packageQuantity)
    };
    saveOrcamentoData();
    const { error } = await supabaseClient.from('insumos_orcamento').update({
        nome: name, preco_pacote: parseFloat(packagePrice),
        qtd_pacote: parseFloat(packageQuantity), custo_unitario: parseFloat(packagePrice) / parseFloat(packageQuantity)
    }).eq('id', id);
    if (error) console.error('Erro ao atualizar insumo no Supabase:', error);
    renderOrcamentoSuppliesList();
    showToast('Insumo atualizado!');
}

function deleteSupply(id) {
    openConfirmationModal('Excluir Insumo', 'Tem certeza?', () => {
        supplyCatalog = supplyCatalog.filter(s => s.id !== id);
        saveOrcamentoData();
        supabaseClient.from('insumos_orcamento').delete().eq('id', id)
            .then(({ error }) => { if (error) console.error('Erro ao excluir insumo no Supabase:', error); });
        renderOrcamentoSuppliesList();
    });
}

function renderOrcamentoMachinesList() {
    const containers = ['maquinas-list', 'maquinas-list-view'];
    containers.forEach(id => {
        const list = document.getElementById(id);
        if (!list) return;
        list.innerHTML = '';
        if (machines.length === 0) {
            list.innerHTML = '<p class="text-center text-gray-500 py-4">Nenhuma máquina cadastrada.</p>';
            return;
        }
        let html = `<table class="w-full text-left text-sm"><thead><tr class="border-b">
            <th class="p-2">Máquina</th><th class="p-2 text-right">Potência</th>
            <th class="p-2 text-right">Valor</th><th class="p-2 text-right">Custo Hora</th>
            <th class="p-2 text-center">Ações</th></tr></thead><tbody>`;
        machines.forEach(m => {
            html += `<tr class="border-b hover:bg-[var(--bg-tertiary)]">
                <td class="p-2 font-medium">${m.name}</td>
                <td class="p-2 text-right">${m.power}W</td>
                <td class="p-2 text-right">${formatCurrency(m.machineValue)}</td>
                <td class="p-2 text-right font-bold text-blue-600">${formatCurrency(m.costPerHour)}</td>
                <td class="p-2 text-center">
                    <button data-id="${m.id}" class="edit-maquina-btn text-blue-500 hover:text-blue-700 p-1"><i class="fas fa-edit"></i></button>
                    <button data-id="${m.id}" class="delete-maquina-btn text-red-500 hover:text-red-700 p-1"><i class="fas fa-trash"></i></button>
                </td></tr>`;
        });
        html += '</tbody></table>';
        list.innerHTML = html;
    });
}

function renderOrcamentoSuppliesList(filter = '') {
    const containers = ['insumos-list', 'insumos-list-view'];
    containers.forEach(id => {
        const list = document.getElementById(id);
        if (!list) return;
        list.innerHTML = '';
        if (supplyCatalog.length === 0) {
            list.innerHTML = '<p class="text-center text-gray-500 py-4">Nenhum insumo cadastrado.</p>';
            return;
        }
        const sorted = [...supplyCatalog].sort((a, b) => a.name.localeCompare(b.name));
        const filtered = filter ? sorted.filter(s => s.name.toLowerCase().includes(filter.toLowerCase())) : sorted;
        let html = `<table class="w-full text-left text-sm"><thead><tr class="border-b">
            <th class="p-2">Insumo</th><th class="p-2 text-right">Preço Pacote</th>
            <th class="p-2 text-right">Qtd Pacote</th><th class="p-2 text-right">Custo Unit.</th>
            <th class="p-2 text-center">Ações</th></tr></thead><tbody>`;
        filtered.forEach(s => {
            html += `<tr class="border-b hover:bg-[var(--bg-tertiary)]">
                <td class="p-2 font-medium">${s.name}</td>
                <td class="p-2 text-right">${formatCurrency(s.packagePrice)}</td>
                <td class="p-2 text-right">${s.packageQuantity}</td>
                <td class="p-2 text-right font-semibold">${formatCurrency(s.unitCost)}</td>
                <td class="p-2 text-center">
                    <button data-id="${s.id}" class="edit-insumo-btn text-blue-500 hover:text-blue-700 p-1"><i class="fas fa-edit"></i></button>
                    <button data-id="${s.id}" class="delete-insumo-btn text-red-500 hover:text-red-700 p-1"><i class="fas fa-trash"></i></button>
                </td></tr>`;
        });
        html += '</tbody></table>';
        list.innerHTML = html;
    });
}

function renderOrcamentoMaterials() {
    const tbody = document.getElementById('orc-materiais-body');
    if (!tbody) return;
    tbody.innerHTML = '';
    if (currentBudgetMaterials.length === 0) {
        tbody.innerHTML = '<tr><td colspan="5" class="text-center text-gray-500 py-4">Nenhum material adicionado.</td></tr>';
        document.getElementById('orc-total-materiais').textContent = formatCurrency(0);
        return;
    }
    let total = 0;
    currentBudgetMaterials.forEach((mat, i) => {
        const subtotal = mat.quantity * mat.unitCost;
        total += subtotal;
        const zeroClass = (!mat.quantity || mat.quantity === 0) ? 'bg-red-100 dark:bg-red-900/20' : '';
        tbody.innerHTML += `<tr class="${zeroClass}">
            <td class="p-2">${mat.name}</td>
            <td class="p-2 text-center">
                <input type="number" value="${mat.quantity}" min="0" step="any"
                    data-index="${i}" data-type="material"
                    class="orc-qty-input w-16 text-center border rounded p-1 bg-[var(--bg-secondary)]">
            </td>
            <td class="p-2 text-right">${formatCurrency(mat.unitCost)}</td>
            <td class="p-2 text-right font-semibold orc-subtotal">${formatCurrency(subtotal)}</td>
            <td class="p-2 text-center">
                <button data-index="${i}" class="remove-material-btn text-red-500 hover:text-red-700"><i class="fas fa-times"></i></button>
            </td></tr>`;
    });
    document.getElementById('orc-total-materiais').textContent = formatCurrency(total);
    attachOrcamentoQtyListeners();
}

function renderOrcamentoMachines() {
    const tbody = document.getElementById('orc-maquinas-body');
    if (!tbody) return;
    tbody.innerHTML = '';
    if (currentBudgetMachines.length === 0) {
        tbody.innerHTML = '<tr><td colspan="5" class="text-center text-gray-500 py-4">Nenhuma máquina adicionada.</td></tr>';
        document.getElementById('orc-total-maquinas').textContent = formatCurrency(0);
        return;
    }
    let total = 0;
    currentBudgetMachines.forEach((mac, i) => {
        const cost = (mac.timeMinutes / 60) * mac.costPerHour;
        total += cost;
        const zeroClass = (!mac.timeMinutes || mac.timeMinutes === 0) ? 'bg-red-100 dark:bg-red-900/20' : '';
        tbody.innerHTML += `<tr class="${zeroClass}">
            <td class="p-2">${mac.name}</td>
            <td class="p-2 text-center">
                <input type="number" value="${mac.timeMinutes}" min="0" step="any"
                    data-index="${i}" data-type="machine"
                    class="orc-qty-input w-16 text-center border rounded p-1 bg-[var(--bg-secondary)]">
            </td>
            <td class="p-2 text-right">${formatCurrency(mac.costPerHour)}</td>
            <td class="p-2 text-right font-semibold orc-subtotal">${formatCurrency(cost)}</td>
            <td class="p-2 text-center">
                <button data-index="${i}" class="remove-machine-btn text-red-500 hover:text-red-700"><i class="fas fa-times"></i></button>
            </td></tr>`;
    });
    document.getElementById('orc-total-maquinas').textContent = formatCurrency(total);
    attachOrcamentoQtyListeners();
}

function renderOrcamentoFilamentos() {
    const tbody = document.getElementById('orc-filamentos-body');
    if (!tbody) return;
    tbody.innerHTML = '';
    if (currentBudgetFilaments.length === 0) {
        tbody.innerHTML = '<tr><td colspan="6" class="text-center text-gray-500 py-4">Nenhum filamento adicionado.</td></tr>';
        const totalEl = document.getElementById('orc-total-filamentos');
        if (totalEl) totalEl.textContent = formatCurrency(0);
        return;
    }
    let total = 0;
    currentBudgetFilaments.forEach((fil, i) => {
        const subtotal = (fil.weight / 1000) * fil.priceKg;
        total += subtotal;
        const zeroClass = (!fil.weight || fil.weight === 0) ? 'bg-red-100 dark:bg-red-900/20' : '';
        const totalMin = fil.selectedTimeMinutes || 0;
        const hours = Math.floor(totalMin / 60);
        const mins = totalMin % 60;
        const timeHtml =
            `<input type="number" value="${hours}" min="0" step="1"
                data-index="${i}" data-type="filamento-tempo-h"
                class="orc-tempo-h w-12 text-center border rounded p-1 bg-[var(--bg-secondary)]" placeholder="h">
            <span class="text-xs mx-0.5">h</span>
            <input type="number" value="${mins}" min="0" max="59" step="1"
                data-index="${i}" data-type="filamento-tempo-min"
                class="orc-tempo-min w-12 text-center border rounded p-1 bg-[var(--bg-secondary)]" placeholder="min">
            <span class="text-xs mx-0.5">min</span>`;
        tbody.innerHTML += `<tr class="${zeroClass}">
            <td class="p-2">${fil.name}</td>
            <td class="p-2 text-center">
                <input type="number" value="${fil.weight}" min="0" step="0.1"
                    data-index="${i}" data-type="filamento"
                    class="orc-qty-input w-16 text-center border rounded p-1 bg-[var(--bg-secondary)]">
            </td>
            <td class="p-2 text-center whitespace-nowrap">${timeHtml}</td>
            <td class="p-2 text-right">${formatCurrency(fil.priceKg)}</td>
            <td class="p-2 text-right font-semibold orc-subtotal">${formatCurrency(subtotal)}</td>
            <td class="p-2 text-center">
                <button data-index="${i}" class="remove-filamento-btn text-red-500 hover:text-red-700"><i class="fas fa-times"></i></button>
            </td></tr>`;
    });
    const totalEl = document.getElementById('orc-total-filamentos');
    if (totalEl) totalEl.textContent = formatCurrency(total);
    attachOrcamentoQtyListeners();
    attachOrcamentoTempoListeners();
}

function updateOrcamentoTotals() {
    const totalMateriais = currentBudgetMaterials.reduce((s, m) => s + m.quantity * m.unitCost, 0);
    const totalMaquinas = currentBudgetMachines.reduce((s, m) => s + (m.timeMinutes / 60) * m.costPerHour, 0);
    const totalFilamentos = currentBudgetFilaments.reduce((s, f) => s + (f.weight / 1000) * f.priceKg, 0);
    document.getElementById('orc-total-materiais').textContent = formatCurrency(totalMateriais);
    document.getElementById('orc-total-maquinas').textContent = formatCurrency(totalMaquinas);
    const totalFilamentosEl = document.getElementById('orc-total-filamentos');
    if (totalFilamentosEl) totalFilamentosEl.textContent = formatCurrency(totalFilamentos);
}

function attachOrcamentoQtyListeners() {
    document.querySelectorAll('.orc-qty-input').forEach(input => {
        input.removeEventListener('input', handleOrcamentoQtyChange);
        input.addEventListener('input', handleOrcamentoQtyChange);
    });
}

function attachOrcamentoTempoListeners() {
    document.querySelectorAll('.orc-tempo-h').forEach(input => {
        input.removeEventListener('input', handleOrcamentoTempoChange);
        input.addEventListener('input', handleOrcamentoTempoChange);
    });
    document.querySelectorAll('.orc-tempo-min').forEach(input => {
        input.removeEventListener('input', handleOrcamentoTempoChange);
        input.addEventListener('input', handleOrcamentoTempoChange);
    });

}

function handleOrcamentoTempoChange(e) {
    const el = e.target;
    const idx = parseInt(el.dataset.index);
    if (currentBudgetFilaments[idx] === undefined) return;
    const row = el.closest('tr');
    if (!row) return;
    const hEl = row.querySelector('.orc-tempo-h');
    const minEl = row.querySelector('.orc-tempo-min');
    const h = hEl ? parseInt(hEl.value) || 0 : 0;
    const m = minEl ? parseInt(minEl.value) || 0 : 0;
    currentBudgetFilaments[idx].selectedTimeMinutes = h * 60 + m;
    updateOrcamentoTotals();
    calculateBudget();
}

function handleOrcamentoQtyChange(e) {
    const input = e.target;
    const idx = parseInt(input.dataset.index);
    const type = input.dataset.type;
    const val = parseFloat(input.value);

    if (isNaN(val) || val < 0) return;

    const row = input.closest('tr');
    if (!row) return;

    if (type === 'material' && currentBudgetMaterials[idx]) {
        currentBudgetMaterials[idx].quantity = val;
        const subtotal = val * currentBudgetMaterials[idx].unitCost;
        const subtotalCell = row.querySelector('.orc-subtotal');
        if (subtotalCell) subtotalCell.textContent = formatCurrency(subtotal);
    } else if (type === 'machine' && currentBudgetMachines[idx]) {
        currentBudgetMachines[idx].timeMinutes = val;
        const cost = (val / 60) * currentBudgetMachines[idx].costPerHour;
        const costCell = row.querySelector('.orc-subtotal');
        if (costCell) costCell.textContent = formatCurrency(cost);
    } else if (type === 'filamento' && currentBudgetFilaments[idx]) {
        currentBudgetFilaments[idx].weight = val;
        const subtotal = (val / 1000) * currentBudgetFilaments[idx].priceKg;
        const subtotalCell = row.querySelector('.orc-subtotal');
        if (subtotalCell) subtotalCell.textContent = formatCurrency(subtotal);
    }

    if (val > 0) {
        row.classList.remove('bg-red-100', 'dark:bg-red-900/20');
    } else {
        row.classList.add('bg-red-100', 'dark:bg-red-900/20');
    }

    updateOrcamentoTotals();
    calculateBudget();
}

function calculateBudget() {
    const qtd = parseFloat(document.getElementById('orc-quantidade').value) || 1;
    const tempoGasto = parseFloat(document.getElementById('orc-tempo-gasto').value) || 0;
    const valorHora = parseFloat(document.getElementById('orc-valor-hora').value) || 0;
    const margem = parseFloat(document.getElementById('orc-margem').value) || 0;
    const modo = document.getElementById('orc-modo-calculo').value;
    const baseModoCalc = getBaseMode(modo);
    const isMp = isMarketplaceMode(modo);
    const taxa = isMp ? (parseFloat(document.getElementById('orc-taxa-plataforma').value) || 0) : 0;
    const taxaFixa = isMp ? (parseFloat(document.getElementById('orc-taxa-fixa').value) || 0) : 0;

    const aluguel = parseFloat(document.getElementById('orc-aluguel').value) || 0;
    const internet = parseFloat(document.getElementById('orc-internet').value) || 0;
    const mei = parseFloat(document.getElementById('orc-mei').value) || 0;
    const outros = parseFloat(document.getElementById('orc-outros').value) || 0;
    const horasDia = parseFloat(document.getElementById('orc-horas-dia').value) || 1;
    const diasMes = parseFloat(document.getElementById('orc-dias-mes').value) || 1;

    const totalFixos = aluguel + internet + mei + outros;
    const custoFixoHora = totalFixos / (horasDia * diasMes);
    const elTotal = document.getElementById('orc-total-custos-fixos');
    const elCustoHora = document.getElementById('orc-custo-fixo-hora');
    if (elTotal) elTotal.textContent = formatCurrency(totalFixos);
    if (elCustoHora) elCustoHora.textContent = formatCurrency(custoFixoHora);
    const modalTotal = document.getElementById('modal-total-custos-fixos');
    const modalCustoHora = document.getElementById('modal-custo-fixo-hora');
    if (modalTotal) modalTotal.textContent = formatCurrency(totalFixos);
    if (modalCustoHora) modalCustoHora.textContent = formatCurrency(custoFixoHora);

    const custoMaquinas = currentBudgetMachines.reduce((sum, m) => sum + (m.timeMinutes / 60) * m.costPerHour, 0);

    let custoMateriais, custoMO, custoTotal, precoSugerido, custoFixo, precoFinal;

    function calcGrafica() {
        custoMateriais = currentBudgetMaterials.reduce((sum, m) => sum + m.quantity * m.unitCost, 0);
        custoMO = (tempoGasto / 60) * valorHora;
        custoFixo = custoFixoHora * (tempoGasto / 60);
        return custoMateriais + custoMaquinas + custoMO + custoFixo;
    }

    function calc3d() {
        let custoFilamento = currentBudgetFilaments.reduce((sum, f) => sum + (f.weight / 1000) * f.priceKg, 0);
        const tempoImpressao = getTempoImpressaoMin();
        const taxaFalhas = parseFloat(document.getElementById('orc-falhas').value) || 0;
        const taxaAcabamento = parseFloat(document.getElementById('orc-acabamento').value) || 0;
        const custoFixacao = parseFloat(document.getElementById('orc-fixacao').value) || 0;
        const roiMeses = parseFloat(document.getElementById('orc-roi-meses').value) || 1;
        const maquinasAtivas = parseFloat(document.getElementById('orc-maquinas-ativas').value) || 1;
        const custoFixo3D = parseFloat(document.getElementById('orc-custo-fixo-3d').value) || 0;
        const horasDia3d = parseFloat(document.getElementById('orc-horas-dia-3d').value) || 8;
        const diasMes3d = parseFloat(document.getElementById('orc-dias-mes-3d').value) || 22;

        const custoFalhas = custoFilamento * (taxaFalhas / 100);
        const custoAcabamento = custoFilamento * (taxaAcabamento / 100);
        const custoFixacaoTotal = custoFixacao;

        let custoROI = 0;
        const horasMes3dCalc = horasDia3d * diasMes3d;
        if (roiMeses > 0 && maquinasAtivas > 0) {
            currentBudgetMachines.forEach(m => {
                const machineObj = m.machineIndex !== undefined ? machines[m.machineIndex] : machines.find(mac => mac.name === m.name);
                if (machineObj && machineObj.machineValue) {
                    const roiPorHora = machineObj.machineValue / (roiMeses * horasMes3dCalc / maquinasAtivas);
                    custoROI += roiPorHora * (m.timeMinutes / 60);
                }
            });
        }

        const custoFixoHora3d = horasMes3dCalc > 0 ? custoFixo3D / horasMes3dCalc : 0;
        const custoMateriaisInsumos = currentBudgetMaterials.reduce((sum, m) => sum + m.quantity * m.unitCost, 0);
        custoMateriais = custoFilamento + custoMateriaisInsumos;
        custoMO = 0;
        custoFixo = custoFixoHora3d * (tempoImpressao / 60) + getOrcamento3DEnergyCost(tempoImpressao);
        return custoMateriais + custoMaquinas + custoFalhas + custoAcabamento + custoFixacaoTotal + custoROI + custoFixo;
    }

    if (baseModoCalc === 'impressao3d') {
        const total3d = calc3d();
        custoTotal = total3d;
        precoSugerido = calcPrecoSugerido(total3d, margem, taxa, taxaFixa, isMp);
    } else if (baseModoCalc === 'misto') {
        const custoMateriaisGrafica = currentBudgetMaterials.reduce((sum, m) => sum + m.quantity * m.unitCost, 0);
        const custoMOGrafica = (tempoGasto / 60) * valorHora;
        const totalGrafica = custoMateriaisGrafica + custoMOGrafica;

        const tempoImpressao = getTempoImpressaoMin();
        const taxaFalhas = parseFloat(document.getElementById('orc-falhas').value) || 0;
        const taxaAcabamento = parseFloat(document.getElementById('orc-acabamento').value) || 0;
        const custoFixacao = parseFloat(document.getElementById('orc-fixacao').value) || 0;
        const roiMeses = parseFloat(document.getElementById('orc-roi-meses').value) || 1;
        const maquinasAtivas = parseFloat(document.getElementById('orc-maquinas-ativas').value) || 1;

        let custoFilamento = currentBudgetFilaments.reduce((sum, f) => sum + (f.weight / 1000) * f.priceKg, 0);
        const custoFalhas = custoFilamento * (taxaFalhas / 100);
        const custoAcabamento = custoFilamento * (taxaAcabamento / 100);
        const custoFixacaoTotal = custoFixacao;

        let custoROI = 0;
        const horasDia3dMisto = parseFloat(document.getElementById('orc-horas-dia-3d').value) || 8;
        const diasMes3dMisto = parseFloat(document.getElementById('orc-dias-mes-3d').value) || 22;
        const horasMes3dCalc = horasDia3dMisto * diasMes3dMisto;
        if (roiMeses > 0 && maquinasAtivas > 0) {
            currentBudgetMachines.forEach(m => {
                const machineObj = m.machineIndex !== undefined ? machines[m.machineIndex] : machines.find(mac => mac.name === m.name);
                if (machineObj && machineObj.machineValue) {
                    const roiPorHora = machineObj.machineValue / (roiMeses * horasMes3dCalc / maquinasAtivas);
                    custoROI += roiPorHora * (m.timeMinutes / 60);
                }
            });
        }

        const custoFixo3D = parseFloat(document.getElementById('orc-custo-fixo-3d').value) || 0;
        const custoFixoHora3d = horasMes3dCalc > 0 ? custoFixo3D / horasMes3dCalc : 0;
        const custoFixoGrafica = custoFixoHora * (tempoGasto / 60);
        const custoFixoImpressao = custoFixoHora3d * (tempoImpressao / 60) + getOrcamento3DEnergyCost(tempoImpressao);

        custoMateriais = custoFilamento + custoMateriaisGrafica;
        custoMO = custoMOGrafica;
        custoFixo = custoFixoGrafica + custoFixoImpressao;
        const totalMisto = custoMateriaisGrafica + custoMOGrafica + custoFilamento + custoMaquinas + custoFalhas + custoAcabamento + custoFixacaoTotal + custoROI + custoFixo;
        custoTotal = totalMisto;
        precoSugerido = calcPrecoSugerido(totalMisto, margem, taxa, taxaFixa, isMp);
    } else {
        const totalGrafica = calcGrafica();
        custoTotal = totalGrafica;
        precoSugerido = calcPrecoSugerido(totalGrafica, margem, taxa, taxaFixa, isMp);
    }

    const precoFinalInput = document.getElementById('orc-result-preco-final');
    const rawVal = precoFinalInput ? precoFinalInput.value.replace(',', '.') : '';
    if (orcPrecoFinalChanged && precoFinalInput && rawVal !== '' && !isNaN(parseFloat(rawVal))) {
        precoFinal = parseFloat(rawVal);
    } else {
        precoFinal = 0;
        if (precoFinalInput) precoFinalInput.value = '0';
    }
    const precoBaseMp = precoFinal > 0 ? precoFinal : precoSugerido;
    const custoMarketplace = isMp ? (precoBaseMp * taxa / 100 + taxaFixa) : 0;
    const custoComTaxa = custoTotal + custoMarketplace;
    const valorRecebido = precoBaseMp - custoMarketplace;
    const lucro = valorRecebido - custoTotal;
    const custoUnidade = custoComTaxa / qtd;
    const vendaUnidade = precoBaseMp / qtd;
    const lucroUnidade = lucro / qtd;
    const precoExibido = precoFinal > 0 ? precoFinal : precoSugerido;
    const markupFator = custoComTaxa > 0 ? (lucro / custoComTaxa) * 100 : 0;
    const margemLucro = precoBaseMp > 0 ? (lucro / precoBaseMp) * 100 : 0;

    document.getElementById('orc-result-materiais').textContent = formatCurrency(custoMateriais);
    document.getElementById('orc-result-maquinas').textContent = formatCurrency(custoMaquinas);
    document.getElementById('orc-result-mo').textContent = formatCurrency(custoMO);
    document.getElementById('orc-result-fixo').textContent = formatCurrency(custoFixo);
    document.getElementById('orc-result-marketplace').textContent = formatCurrency(custoMarketplace);
    document.getElementById('orc-result-custo-total').textContent = formatCurrency(custoComTaxa);
    document.getElementById('orc-result-preco-sugerido').textContent = formatCurrency(precoSugerido);
    document.getElementById('orc-result-valor-recebido').textContent = formatCurrency(valorRecebido);
    document.getElementById('orc-result-lucro').textContent = formatCurrency(lucro);
    document.getElementById('orc-result-custo-unidade').textContent = formatCurrency(custoUnidade);
    document.getElementById('orc-result-venda-unidade').textContent = formatCurrency(vendaUnidade);
    document.getElementById('orc-result-lucro-unidade').textContent = formatCurrency(lucroUnidade);
    document.getElementById('orc-result-markup').textContent = markupFator.toFixed(2) + '%';
    document.getElementById('orc-result-margem').textContent = margemLucro.toFixed(2) + '%';
    setBaseCalculoLojista({ qtd, custoTotal, custoExibido: custoComTaxa, precoExibido: precoExibido, precoSugerido, taxa, taxaFixa, isMp });
}

function renderOrcamentoSelectList(filter) {
    const list = document.getElementById('orcamento-select-list');
    if (!list) return;

    list.innerHTML = '';

    const items = orcamentoSelectType === 'material' ? supplyCatalog : (orcamentoSelectType === 'filamento' ? filamentCatalog : machines);

    const filtered = items.filter(item =>
        item.name.toLowerCase().includes(filter.toLowerCase())
    );

    if (filtered.length === 0) {
        list.innerHTML = '<p class="text-center text-gray-500 py-4">Nenhum item encontrado.</p>';
        return;
    }

    filtered.forEach(item => {
        const originalIdx = items.indexOf(item);
        const div = document.createElement('div');
        div.className = 'orcamento-select-item flex items-center gap-2 px-3 py-2 border-b border-[var(--border-color)] hover:bg-[var(--bg-secondary)]';
        div.dataset.index = originalIdx;

        const checkbox = document.createElement('input');
        checkbox.type = 'checkbox';
        checkbox.className = 'orcamento-select-checkbox w-4 h-4 cursor-pointer';
        checkbox.dataset.index = originalIdx;
        if (orcamentoSelectChecked.has(originalIdx)) checkbox.checked = true;

        const label = document.createElement('span');
        label.className = 'flex-1 cursor-pointer';
        if (orcamentoSelectType === 'material') {
            label.textContent = `${item.name} (${formatCurrency(item.unitCost)}/un)`;
        } else if (orcamentoSelectType === 'filamento') {
            label.textContent = `${item.name} (${formatCurrency(item.priceKg)}/kg)`;
        } else {
            label.textContent = `${item.name} (${formatCurrency(item.costPerHour)}/h)`;
        }

        const updateCheckedSet = () => {
            if (checkbox.checked) orcamentoSelectChecked.add(originalIdx);
            else orcamentoSelectChecked.delete(originalIdx);
        };

        div.appendChild(checkbox);
        div.appendChild(label);

        label.addEventListener('click', function() {
            checkbox.checked = !checkbox.checked;
            updateCheckedSet();
            updateOrcamentoSelectConfirm();
        });
        checkbox.addEventListener('change', function() {
            updateCheckedSet();
            updateOrcamentoSelectConfirm();
        });

        list.appendChild(div);
    });

    updateOrcamentoSelectConfirm();
}

function updateOrcamentoSelectConfirm() {
    const confirmBtn = document.getElementById('orcamento-select-confirm');
    if (!confirmBtn) return;
    if (orcamentoSelectChecked.size > 0) {
        confirmBtn.disabled = false;
        confirmBtn.className = 'px-4 py-2 rounded bg-[var(--primary-600)] text-white';
    } else {
        confirmBtn.disabled = true;
        confirmBtn.className = 'px-4 py-2 rounded bg-gray-400 text-white cursor-not-allowed';
    }
}

function openOrcamentoSelectModal(type) {
    const title = document.getElementById('orcamento-select-title');
    const label = document.getElementById('orcamento-select-label');
    const searchInput = document.getElementById('orcamento-select-search');

    orcamentoSelectType = type;
    orcamentoSelectData = null;
    orcamentoSelectChecked.clear();
    if (searchInput) searchInput.value = '';

    const qtyGroup = document.getElementById('orcamento-qty-group');
    const confirmBtn = document.getElementById('orcamento-select-confirm');
    if (qtyGroup) qtyGroup.classList.add('hidden');
    if (confirmBtn) {
        confirmBtn.disabled = true;
        confirmBtn.className = 'px-4 py-2 rounded bg-gray-400 text-white cursor-not-allowed';
    }

    if (type === 'material') {
        if (supplyCatalog.length === 0) {
            showToast('Cadastre insumos primeiro!', 'error');
            return;
        }
        title.textContent = 'Adicionar Material(is)';
        label.textContent = 'Selecione os insumos';
    } else if (type === 'machine') {
        if (machines.length === 0) {
            showToast('Cadastre máquinas primeiro!', 'error');
            return;
        }
        title.textContent = 'Adicionar Máquina(s)';
        label.textContent = 'Selecione as máquinas';
    } else if (type === 'filamento') {
        if (filamentCatalog.length === 0) {
            showToast('Cadastre filamentos primeiro!', 'error');
            return;
        }
        title.textContent = 'Adicionar Filamento(s)';
        label.textContent = 'Selecione os filamentos';
    }

    renderOrcamentoSelectList('');
    openModal('modal-orcamento-select');
}

document.getElementById('orcamento-select-confirm').addEventListener('click', function() {
    const items = orcamentoSelectType === 'material' ? supplyCatalog : (orcamentoSelectType === 'filamento' ? filamentCatalog : machines);

    if (orcamentoSelectChecked.size === 0) {
        showToast('Selecione ao menos um item!', 'error');
        return;
    }

    let count = 0;
    orcamentoSelectChecked.forEach(idx => {
        const item = items[idx];
        if (!item) return;

        if (orcamentoSelectType === 'material') {
            currentBudgetMaterials.push({
                supplyIndex: idx,
                name: item.name,
                quantity: 0,
                unitCost: item.unitCost,
                subtotal: 0
            });
        } else if (orcamentoSelectType === 'machine') {
            currentBudgetMachines.push({
                machineIndex: idx,
                name: item.name,
                timeMinutes: 0,
                costPerHour: item.costPerHour,
                costTotal: 0
            });
        } else if (orcamentoSelectType === 'filamento') {
            currentBudgetFilaments.push({
                filamentIndex: idx,
                filamentId: item.id,
                name: item.name,
                weight: 0,
                priceKg: item.priceKg,
                selectedTimeMinutes: 0
            });
        }
        count++;
    });

    if (orcamentoSelectType === 'material') renderOrcamentoMaterials();
    else if (orcamentoSelectType === 'machine') renderOrcamentoMachines();
    else if (orcamentoSelectType === 'filamento') renderOrcamentoFilamentos();
    calculateBudget();

    closeModal('modal-orcamento-select');
    showToast(`${count} item(ns) adicionado(s)!`, 'success');
});

let isSavingBudget = false;

async function saveBudget() {
    if (isSavingBudget) { showToast('Já está salvando...', 'warning'); return; }
    const produtoCheck = document.getElementById('orc-produto')?.value.trim();
    if (!produtoCheck) { showToast('Informe o nome do produto/serviço!', 'error'); return; }

    const zeroMaterials = currentBudgetMaterials.filter(m => !m.quantity || m.quantity === 0);
    const zeroMachines = currentBudgetMachines.filter(m => !m.timeMinutes || m.timeMinutes === 0);
    const zeroFilamentos = currentBudgetFilaments.filter(f => !f.weight || f.weight === 0);
    const zeroItems = [];
    zeroMaterials.forEach(m => zeroItems.push(`"${m.name}" (Material)`));
    zeroMachines.forEach(m => zeroItems.push(`"${m.name}" (Máquina)`));
    zeroFilamentos.forEach(f => zeroItems.push(`"${f.name}" (Filamento)`));
    if (zeroItems.length > 0) {
        showToast('ATENÇÃO: Itens com quantidade zero: ' + zeroItems.join(', '), 'warning');
    }

    isSavingBudget = true;
    const btn = document.getElementById('salvar-orcamento-btn');
    if (btn) btn.disabled = true;
    try {
    const clienteSelect = document.getElementById('orc-cliente');
    const clienteName = clienteSelect.value ? clienteSelect.options[clienteSelect.selectedIndex]?.text : 'Sem cliente';
    const produto = produtoCheck;

    const isKit = document.getElementById('orc-kit-check').checked;
    const precoFinalInput = document.getElementById('orc-result-preco-final');
    const precoFinalVal = precoFinalInput ? parseFloat(precoFinalInput.value.replace(',', '.')) || 0 : 0;
    const precoKit = isKit ? precoFinalVal : 0;
    const finalProduto = isKit ? 'KIT - ' + produto : produto;

    const qtd = parseFloat(document.getElementById('orc-quantidade').value) || 1;
    const data = document.getElementById('orc-data').value || localDateString();
    const tempoGasto = parseFloat(document.getElementById('orc-tempo-gasto').value) || 0;
    const valorHora = parseFloat(document.getElementById('orc-valor-hora').value) || 0;
    const margem = parseFloat(document.getElementById('orc-margem').value) || 0;
    const taxa = parseFloat(document.getElementById('orc-taxa-plataforma').value) || 0;
    const taxaFixa = parseFloat(document.getElementById('orc-taxa-fixa').value) || 0;
    const aluguel = parseFloat(document.getElementById('orc-aluguel').value) || 0;
    const internet = parseFloat(document.getElementById('orc-internet').value) || 0;
    const mei = parseFloat(document.getElementById('orc-mei').value) || 0;
    const outros = parseFloat(document.getElementById('orc-outros').value) || 0;
    const horasDia = parseFloat(document.getElementById('orc-horas-dia').value) || 1;
    const diasMes = parseFloat(document.getElementById('orc-dias-mes').value) || 1;

    const totalFixos = aluguel + internet + mei + outros;
    const custoFixoHora = totalFixos / (horasDia * diasMes);
    const modo = document.getElementById('orc-modo-calculo').value;
    const baseModoCalc2 = getBaseMode(modo);
    const isMp = isMarketplaceMode(modo);
    let custoMateriais, custoMaquinas, custoMO, custoFixo, custoTotal, precoSugerido;
    if (baseModoCalc2 === 'impressao3d') {
        const custoMaquinasLoc = currentBudgetMachines.reduce((sum, m) => sum + (m.timeMinutes / 60) * m.costPerHour, 0);
        const custoFilamento = currentBudgetFilaments.reduce((sum, f) => sum + (f.weight / 1000) * f.priceKg, 0);
        const tempoImpressao = getTempoImpressaoMin();
        const taxaFalhas = parseFloat(document.getElementById('orc-falhas').value) || 0;
        const taxaAcabamento = parseFloat(document.getElementById('orc-acabamento').value) || 0;
        const custoFixacao = parseFloat(document.getElementById('orc-fixacao').value) || 0;
        const roiMeses = parseFloat(document.getElementById('orc-roi-meses').value) || 1;
        const maquinasAtivas = parseFloat(document.getElementById('orc-maquinas-ativas').value) || 1;
        const custoFixo3D = parseFloat(document.getElementById('orc-custo-fixo-3d').value) || 0;
        const horasDia3d = parseFloat(document.getElementById('orc-horas-dia-3d').value) || 8;
        const diasMes3d = parseFloat(document.getElementById('orc-dias-mes-3d').value) || 22;
        const horasMes3dCalc = horasDia3d * diasMes3d;
        const custoFalhas = custoFilamento * (taxaFalhas / 100);
        const custoAcabamento = custoFilamento * (taxaAcabamento / 100);
        const custoFixacaoTotal = custoFixacao;
        let custoROI = 0;
        if (roiMeses > 0 && maquinasAtivas > 0) {
            currentBudgetMachines.forEach(m => {
                const machineObj = m.machineIndex !== undefined ? machines[m.machineIndex] : machines.find(mac => mac.name === m.name);
                if (machineObj && machineObj.machineValue) {
                    const roiPorHora = machineObj.machineValue / (roiMeses * horasMes3dCalc / maquinasAtivas);
                    custoROI += roiPorHora * (m.timeMinutes / 60);
                }
            });
        }
        const custoFixoHora3d = horasMes3dCalc > 0 ? custoFixo3D / horasMes3dCalc : 0;
        const custoMateriaisInsumos = currentBudgetMaterials.reduce((sum, m) => sum + m.quantity * m.unitCost, 0);
        custoMateriais = custoFilamento + custoMateriaisInsumos;
        custoMaquinas = custoMaquinasLoc;
        custoMO = 0;
        custoFixo = custoFixoHora3d * (tempoImpressao / 60) + getOrcamento3DEnergyCost(tempoImpressao);
        custoTotal = custoMateriais + custoMaquinas + custoFalhas + custoAcabamento + custoFixacaoTotal + custoROI + custoFixo;
        precoSugerido = taxa >= 100 ? 0 : (custoTotal * (1 + margem / 100) + taxaFixa) / (1 - taxa / 100);
    } else if (baseModoCalc2 === 'misto') {
        const custoMateriaisGrafica = currentBudgetMaterials.reduce((sum, m) => sum + m.quantity * m.unitCost, 0);
        const custoMOGrafica = (tempoGasto / 60) * valorHora;
        const custoFilamento = currentBudgetFilaments.reduce((sum, f) => sum + (f.weight / 1000) * f.priceKg, 0);
        const tempoImpressao = getTempoImpressaoMin();
        const taxaFalhas = parseFloat(document.getElementById('orc-falhas').value) || 0;
        const taxaAcabamento = parseFloat(document.getElementById('orc-acabamento').value) || 0;
        const custoFixacao = parseFloat(document.getElementById('orc-fixacao').value) || 0;
        const roiMeses = parseFloat(document.getElementById('orc-roi-meses').value) || 1;
        const maquinasAtivas = parseFloat(document.getElementById('orc-maquinas-ativas').value) || 1;
        const custoFixo3D = parseFloat(document.getElementById('orc-custo-fixo-3d').value) || 0;
        const horasDia3d = parseFloat(document.getElementById('orc-horas-dia-3d').value) || 8;
        const diasMes3d = parseFloat(document.getElementById('orc-dias-mes-3d').value) || 22;
        const horasMes3dCalc = horasDia3d * diasMes3d;
        const custoFalhas = custoFilamento * (taxaFalhas / 100);
        const custoAcabamento = custoFilamento * (taxaAcabamento / 100);
        const custoFixacaoTotal = custoFixacao;
        let custoROI = 0;
        if (roiMeses > 0 && maquinasAtivas > 0) {
            currentBudgetMachines.forEach(m => {
                const machineObj = m.machineIndex !== undefined ? machines[m.machineIndex] : machines.find(mac => mac.name === m.name);
                if (machineObj && machineObj.machineValue) {
                    const roiPorHora = machineObj.machineValue / (roiMeses * horasMes3dCalc / maquinasAtivas);
                    custoROI += roiPorHora * (m.timeMinutes / 60);
                }
            });
        }
        const custoFixoHora3d = horasMes3dCalc > 0 ? custoFixo3D / horasMes3dCalc : 0;
        const custoFixoGrafica = custoFixoHora * (tempoGasto / 60);
        const custoFixoImpressao = custoFixoHora3d * (tempoImpressao / 60) + getOrcamento3DEnergyCost(tempoImpressao);
        const custoMaquinasLoc = currentBudgetMachines.reduce((sum, m) => sum + (m.timeMinutes / 60) * m.costPerHour, 0);
        custoMateriais = custoFilamento + custoMateriaisGrafica;
        custoMaquinas = custoMaquinasLoc;
        custoMO = custoMOGrafica;
        custoFixo = custoFixoGrafica + custoFixoImpressao;
        custoTotal = custoMateriaisGrafica + custoMOGrafica + custoFilamento + custoMaquinas + custoFalhas + custoAcabamento + custoFixacaoTotal + custoROI + custoFixo;
        precoSugerido = calcPrecoSugerido(custoTotal, margem, taxa, taxaFixa, isMp);
    } else {
        custoMateriais = currentBudgetMaterials.reduce((sum, m) => sum + m.quantity * m.unitCost, 0);
        custoMaquinas = currentBudgetMachines.reduce((sum, m) => sum + (m.timeMinutes / 60) * m.costPerHour, 0);
        custoMO = (tempoGasto / 60) * valorHora;
        custoFixo = custoFixoHora * (tempoGasto / 60);
        custoTotal = custoMateriais + custoMaquinas + custoMO + custoFixo;
        precoSugerido = calcPrecoSugerido(custoTotal, margem, taxa, taxaFixa, isMp);
    }
    const rawVal = precoFinalInput ? precoFinalInput.value.replace(',', '.') : '';
    const precoFinalCalc = precoFinalInput && rawVal !== '' && !isNaN(parseFloat(rawVal)) ? parseFloat(rawVal) : precoSugerido;
    const precoFinal = isKit ? precoKit : precoFinalCalc;
    const precoBaseMp = precoFinal > 0 ? precoFinal : precoSugerido;
    const custoMarketplace = isMp ? (precoBaseMp * taxa / 100 + taxaFixa) : 0;
    const valorRecebido = precoBaseMp - custoMarketplace;
    const lucro = valorRecebido - custoTotal;

    const tempoImpressaoFinal = getTempoImpressaoMin();
    let tempoGastoFinal = tempoGasto;
    let valorHoraFinal = valorHora;
    if (baseModoCalc2 === 'impressao3d') {
        tempoGastoFinal = tempoImpressaoFinal;
        valorHoraFinal = valorHora;
    }
    const budgetId = editingBudgetId || Date.now();
    const produtoId = parseInt(document.getElementById('orc-produto-id').value) || null;
    const canalVenda = getCanalVendaFormData();
    const deliveryDate = document.getElementById('orc-data-entrega')?.value || '';
    const budgetDeliveryDate = document.getElementById('orc-data-entrega-orcamento')?.value || '';
    const budget = {
        id: budgetId,
        date: data,
        deliveryDate,
        budgetDeliveryDate,
        clienteId: clienteSelect.value || '',
        clienteName,
        produto: finalProduto,
        produtoId,
        isKit,
        precoKit,
        quantidade: qtd,
        canalVenda,
        tempoGasto: tempoGastoFinal, valorHora: valorHoraFinal, margem, taxa, taxaFixa,
        aluguel, internet, mei, outros, horasDia, diasMes,
        modoCalculo: document.getElementById('orc-modo-calculo').value,
        peso: currentBudgetFilaments.reduce((sum, f) => sum + f.weight, 0),
        filamentoId: currentBudgetFilaments.length > 0 ? currentBudgetFilaments[0].filamentoId || currentBudgetFilaments[0].filamentId : 0,
        filamentos: JSON.parse(JSON.stringify(currentBudgetFilaments)),
        tempoImpressao: tempoImpressaoFinal,
        falhas: parseFloat(document.getElementById('orc-falhas').value) || 0,
        acabamento: parseFloat(document.getElementById('orc-acabamento').value) || 0,
        fixacao: parseFloat(document.getElementById('orc-fixacao').value) || 0,
        roiMeses: parseFloat(document.getElementById('orc-roi-meses').value) || 12,
        maquinasAtivas: parseFloat(document.getElementById('orc-maquinas-ativas').value) || 1,
        custoFixo3D: parseFloat(document.getElementById('orc-custo-fixo-3d').value) || 0,
        precoLuz: parseFloat(document.getElementById('orc-preco-luz').value) || 0,
        horasDia3d: parseFloat(document.getElementById('orc-horas-dia-3d').value) || 8,
        diasMes3d: parseFloat(document.getElementById('orc-dias-mes-3d').value) || 22,
        materials: JSON.parse(JSON.stringify(currentBudgetMaterials)),
        machines: JSON.parse(JSON.stringify(currentBudgetMachines)),
        custoMateriais, custoMaquinas, custoMO, custoFixo, custoTotal,
        custoMarketplace, custoComTaxa: custoTotal + custoMarketplace,
        valorRecebido: precoFinal - custoMarketplace,
        precoSugerido, precoFinal, lucro,
        status: 'finalizado',
        createdAt: editingBudgetId ? (savedBudgets.find(b => b.id === editingBudgetId)?.createdAt || new Date().toISOString()) : new Date().toISOString()
    };

    let sbError;
    try {
        const { error } = await supabaseClient.from('orcamentos').upsert([{
            id: budget.id, data: budget.date, data_entrega: budget.deliveryDate || null, data_entrega_orcamento: budget.budgetDeliveryDate || null, cliente_nome: budget.clienteName,
            cliente_id: budget.clienteId ? parseInt(budget.clienteId) : null,
            produto: budget.produto, quantidade: budget.quantidade,
            custo_total: budget.custoTotal, preco_sugerido: budget.precoSugerido,
            preco_final: budget.precoFinal, lucro: budget.lucro, margem: budget.margem,
            taxa_plataforma: budget.taxa, taxa_fixa: budget.taxaFixa || 0,
            custo_marketplace: budget.custoMarketplace || 0,
            valor_recebido: budget.valorRecebido || 0,
            tempo_gasto: budget.tempoGasto, valor_hora: budget.valorHora,
            materiais_json: JSON.stringify(budget.materials || []),
            maquinas_json: JSON.stringify(budget.machines || []),
            filamentos_json: JSON.stringify(budget.filamentos || []),
            custos_fixos_json: JSON.stringify({
                aluguel: budget.aluguel, internet: budget.internet, mei: budget.mei, outros: budget.outros,
                horas_dia: budget.horasDia, dias_mes: budget.diasMes,
                custo_fixo_3d: budget.custoFixo3D || 0, preco_luz: budget.precoLuz || 0,
                horas_dia_3d: budget.horasDia3d || 8, dias_mes_3d: budget.diasMes3d || 22,
                venda_lojista: budget.canalVenda || null
            }),
            modo_calculo: budget.modoCalculo || 'grafica',
            peso: budget.peso || 0, filamento_id: budget.filamentoId || null,
            tempo_impressao: budget.tempoImpressao || 0,
            falhas: budget.falhas || 10, acabamento: budget.acabamento || 10,
            fixacao: budget.fixacao || 0.10, roi_meses: budget.roiMeses || 12,
            maquinas_ativas: budget.maquinasAtivas || 1,
            custo_materiais: budget.custoMateriais, custo_maquinas: budget.custoMaquinas,
            custo_mo: budget.custoMO, custo_fixo: budget.custoFixo || 0,
            status: budget.status,
            is_kit: budget.isKit || false,
            preco_kit: budget.precoKit || 0,
            produto_id: budget.produtoId || null,
            created_at: budget.createdAt || new Date().toISOString()
        }]);
        sbError = error;
    } catch (e) {
        sbError = e;
    }
    // Fallback: se colunas novas nao existirem, tenta sem elas
    if (sbError && (sbError.message?.includes('custo_marketplace') || sbError.message?.includes('valor_recebido') || sbError.message?.includes('data_entrega_orcamento') || sbError.message?.includes('data_entrega'))) {
        try {
            const { error } = await supabaseClient.from('orcamentos').upsert([{
                id: budget.id, data: budget.date, cliente_nome: budget.clienteName,
                cliente_id: budget.clienteId ? parseInt(budget.clienteId) : null,
                produto: budget.produto, quantidade: budget.quantidade,
                custo_total: budget.custoTotal, preco_sugerido: budget.precoSugerido,
                preco_final: budget.precoFinal, lucro: budget.lucro, margem: budget.margem,
                taxa_plataforma: budget.taxa, taxa_fixa: budget.taxaFixa || 0,
                tempo_gasto: budget.tempoGasto, valor_hora: budget.valorHora,
                materiais_json: JSON.stringify(budget.materials || []),
                maquinas_json: JSON.stringify(budget.machines || []),
                filamentos_json: JSON.stringify(budget.filamentos || []),
                custos_fixos_json: JSON.stringify({
                    aluguel: budget.aluguel, internet: budget.internet, mei: budget.mei, outros: budget.outros,
                    horas_dia: budget.horasDia, dias_mes: budget.diasMes,
                    custo_fixo_3d: budget.custoFixo3D || 0, preco_luz: budget.precoLuz || 0,
                    horas_dia_3d: budget.horasDia3d || 8, dias_mes_3d: budget.diasMes3d || 22
                }),
                modo_calculo: budget.modoCalculo || 'grafica',
                peso: budget.peso || 0, filamento_id: budget.filamentoId || null,
                tempo_impressao: budget.tempoImpressao || 0,
                falhas: budget.falhas || 10, acabamento: budget.acabamento || 10,
                fixacao: budget.fixacao || 0.10, roi_meses: budget.roiMeses || 12,
                maquinas_ativas: budget.maquinasAtivas || 1,
                custo_materiais: budget.custoMateriais, custo_maquinas: budget.custoMaquinas,
                custo_mo: budget.custoMO, custo_fixo: budget.custoFixo || 0,
                status: budget.status,
                is_kit: budget.isKit || false,
                preco_kit: budget.precoKit || 0,
                produto_id: budget.produtoId || null,
                created_at: budget.createdAt || new Date().toISOString()
            }]);
            sbError = error;
        } catch (e2) {
            sbError = e2;
        }
    }
    if (sbError) {
        console.error('Erro ao salvar orçamento no Supabase:', sbError);
        console.error('Detalhes completos:', JSON.stringify(sbError, null, 2));
        showToast('Erro ao salvar no banco: ' + (sbError.message || sbError.details || sbError.code || 'erro desconhecido'), 'error');
        // salva localmente mesmo com erro no banco
        if (editingBudgetId) {
            const idx = savedBudgets.findIndex(b => b.id === editingBudgetId);
            if (idx !== -1) savedBudgets[idx] = budget;
            else savedBudgets.push(budget);
        } else {
            savedBudgets.push(budget);
        }
        saveOrcamentoData();
        editingBudgetId = null;
        document.getElementById('salvar-orcamento-btn').textContent = 'Salvar Orçamento';
        resetBudgetForm();
        return;
    }

    // Atualiza o produto vinculado, se houver
    if (budget.produtoId) {
        const isKit = budget.isKit;
        const qtd = isKit ? 1 : (budget.quantidade || 1);
        const precoProd = parseFloat((budget.precoFinal / qtd).toFixed(2));
        const custoComTaxa = budget.custoTotal + (budget.custoMarketplace || 0);
        const custoProd = parseFloat((custoComTaxa / qtd).toFixed(2));
        try {
            const { error } = await supabaseClient.from('produtos').update({ preco: precoProd, custo: custoProd, modo_calculo: budget.modoCalculo }).eq('id', budget.produtoId);
            if (error) throw error;
            const prod = products.find(p => p.id === budget.produtoId);
            if (prod) {
                prod.price = precoProd;
                prod.cost = custoProd;
                prod.modoCalculo = budget.modoCalculo;
                const isMpProd = isMarketplaceMode(budget.modoCalculo);
                const mpFee = isMpProd ? (budget.precoFinal * budget.taxa / 100 + (budget.taxaFixa || 0)) : 0;
                prod.budgetData = {
                    materiais: budget.materials || [],
                    maquinas: budget.machines || [],
                    tempoGasto: budget.tempoGasto,
                    valorHora: budget.valorHora,
                    margem: budget.margem,
                    taxa: budget.taxa,
                    taxaFixa: budget.taxaFixa || 0,
                    custoMateriais: budget.custoMateriais,
                    custoMaquinas: budget.custoMaquinas,
                    custoMO: budget.custoMO,
                    custoFixo: budget.custoFixo,
                    custoTotal: budget.custoTotal,
                    custoMarketplace: mpFee,
                    valorRecebido: budget.valorRecebido || budget.precoFinal,
                    quantidade: budget.quantidade,
                    modoCalculo: budget.modoCalculo,
                    precoFinal: budget.precoFinal,
                    lucro: budget.lucro
                };
                persistProdutoBudget(prod.id, prod.budgetData);
            }
        } catch (e) {
            if (e.code === '42703' || e.message?.includes('modo_calculo')) {
                try {
                    const { error } = await supabaseClient.from('produtos').update({ preco: precoProd, custo: custoProd }).eq('id', budget.produtoId);
                    if (error) throw error;
                    const prod = products.find(p => p.id === budget.produtoId);
                    if (prod) {
                        prod.price = precoProd;
                        prod.cost = custoProd;
                    }
                } catch (e2) {
                    console.error('Erro ao atualizar produto vinculado (fallback):', e2);
                }
            } else {
                console.error('Erro ao atualizar produto vinculado:', e);
            }
        }
    }

    // Remove rascunho da tabela rascunhos se existir
    try {
        await supabaseClient.from('rascunhos').delete().eq('id', budget.id);
    } catch (e) {
        // silent - rascunho pode não existir
    }
    rascunhos = rascunhos.filter(r => r.id !== budget.id);

    const isEditing = !!editingBudgetId;
    if (editingBudgetId) {
        const idx = savedBudgets.findIndex(b => b.id === editingBudgetId);
        if (idx !== -1) {
            savedBudgets[idx] = budget;
        } else {
            savedBudgets.push(budget);
        }
        editingBudgetId = null;
        document.getElementById('salvar-orcamento-btn').textContent = 'Salvar Orçamento';
    } else {
        savedBudgets.push(budget);
    }
    saveOrcamentoData();

    stopAutoSave();
    lastAutoSaveState = '';

    showToast('Orçamento salvo com sucesso!');
    resetBudgetForm();
    startAutoSave();
    } finally {
        isSavingBudget = false;
        if (btn) btn.disabled = false;
    }
}

function resetBudgetForm() {
    stopAutoSave();
    const oldId = editingBudgetId;
    if (oldId) {
        supabaseClient.from('rascunhos').delete().eq('id', oldId).then(() => {});
        rascunhos = rascunhos.filter(r => r.id !== oldId);
    }
    document.getElementById('orc-produto').value = '';
    document.getElementById('orc-produto-id').value = '';
    updateVincularUI();
    document.getElementById('orc-kit-check').checked = false;
    document.getElementById('orc-cliente').value = '';
    const dataInput = document.getElementById('orc-data');
    if (dataInput) dataInput.value = localDateString();
    const dataEntregaInput = document.getElementById('orc-data-entrega');
    if (dataEntregaInput) dataEntregaInput.value = '';
    const dataEntregaOrcInput = document.getElementById('orc-data-entrega-orcamento');
    if (dataEntregaOrcInput) dataEntregaOrcInput.value = '';
    document.getElementById('orc-modo-calculo').value = 'grafica';
    const mpCheck = document.getElementById('orc-marketplace-check');
    if (mpCheck) mpCheck.checked = false;
    const taxaInput = document.getElementById('orc-taxa-plataforma');
    const taxaFixaInput = document.getElementById('orc-taxa-fixa');
    if (taxaInput) taxaInput.disabled = true;
    if (taxaFixaInput) taxaFixaInput.disabled = true;
    currentBudgetMaterials = [];
    currentBudgetMachines = [];
    currentBudgetFilaments = [];
    renderOrcamentoMaterials();
    renderOrcamentoMachines();
    renderOrcamentoFilamentos();
    const precoFinalInput = document.getElementById('orc-result-preco-final');
    if (precoFinalInput) precoFinalInput.value = '';
    orcPrecoFinalChanged = false;
    editingBudgetId = null;
    lastAutoSaveState = '';
    document.getElementById('salvar-orcamento-btn').textContent = 'Salvar Orçamento';
    loadOrcamentoAdvancedConfig();
    toggleOrcamentoMode();
    calculateBudget();
    const precoFinalInputReset = document.getElementById('orc-result-preco-final');
    if (precoFinalInputReset) precoFinalInputReset.value = '';
    aplicarCanalVendaNoFormulario({
        canal: 'venda_direta', vendaLojista: false, qtdMin: getQtdMinimaPadrao(),
        margemCanal: getMargemPadraoCanal('venda_direta')
    });
    showToast('Novo orçamento iniciado!');
    startAutoSave();
}

// ===================================================================================
// AUTO-SAVE DE RASCUNHOS
// ===================================================================================
let autoSaveInterval = null;
let autoSaveTimeout = null;
let lastAutoSaveState = '';

function getFormState() {
    const parts = [
        document.getElementById('orc-produto')?.value.trim() || '',
        document.getElementById('orc-cliente')?.value || '',
        document.getElementById('orc-data')?.value || '',
        document.getElementById('orc-data-entrega')?.value || '',
        document.getElementById('orc-data-entrega-orcamento')?.value || '',
        document.getElementById('orc-quantidade')?.value || '',
        document.getElementById('orc-modo-calculo')?.value || '',
        document.getElementById('orc-tempo-gasto')?.value || '',
        document.getElementById('orc-valor-hora')?.value || '',
        document.getElementById('orc-margem')?.value || '',
        document.getElementById('orc-taxa-plataforma')?.value || '',
        document.getElementById('orc-taxa-fixa')?.value || '',
        JSON.stringify(currentBudgetMaterials),
        JSON.stringify(currentBudgetMachines),
        JSON.stringify(currentBudgetFilaments),
        document.getElementById('orc-falhas')?.value || '',
        document.getElementById('orc-acabamento')?.value || '',
        document.getElementById('orc-fixacao')?.value || '',
        document.getElementById('orc-kit-check')?.checked || false,
        JSON.stringify(getCanalVendaFormData()),
    ];
    return parts.join('|');
}

let isAutoSaving = false;

async function autoSaveDraft() {
    if (isSavingBudget || isAutoSaving) return;
    const produto = document.getElementById('orc-produto')?.value.trim() || '';
    const clienteVal = document.getElementById('orc-cliente')?.value || '';
    const hasContent = produto || clienteVal || currentBudgetMaterials.length > 0 || currentBudgetMachines.length > 0 || currentBudgetFilaments.length > 0;
    if (!hasContent) return;

    const isKit = document.getElementById('orc-kit-check')?.checked || false;
    const precoFinalInput = document.getElementById('orc-result-preco-final');
    const precoFinalVal = precoFinalInput ? parseFloat(precoFinalInput.value.replace(',', '.')) || 0 : 0;
    const precoKit = isKit ? precoFinalVal : 0;
    const finalProduto = produto ? (isKit ? 'KIT - ' + produto : produto) : '';
    const state = getFormState();
    if (state === lastAutoSaveState) return;

    const indicator = document.getElementById('auto-save-indicator');
    if (indicator) indicator.classList.remove('hidden');

    const clienteSelect = document.getElementById('orc-cliente');
    const clienteName = clienteSelect.value ? clienteSelect.options[clienteSelect.selectedIndex]?.text : 'Sem cliente';
    const qtd = parseFloat(document.getElementById('orc-quantidade').value) || 1;
    const data = document.getElementById('orc-data').value || localDateString();
    const tempoGasto = parseFloat(document.getElementById('orc-tempo-gasto').value) || 0;
    const valorHora = parseFloat(document.getElementById('orc-valor-hora').value) || 0;
    const margem = parseFloat(document.getElementById('orc-margem').value) || 0;
    const taxa = parseFloat(document.getElementById('orc-taxa-plataforma').value) || 0;
    const taxaFixa = parseFloat(document.getElementById('orc-taxa-fixa').value) || 0;
    const aluguel = parseFloat(document.getElementById('orc-aluguel').value) || 0;
    const internet = parseFloat(document.getElementById('orc-internet').value) || 0;
    const mei = parseFloat(document.getElementById('orc-mei').value) || 0;
    const outros = parseFloat(document.getElementById('orc-outros').value) || 0;
    const horasDia = parseFloat(document.getElementById('orc-horas-dia').value) || 1;
    const diasMes = parseFloat(document.getElementById('orc-dias-mes').value) || 1;
    const modo = document.getElementById('orc-modo-calculo').value;

    const produtoId = parseInt(document.getElementById('orc-produto-id').value) || null;
    if (!editingBudgetId) editingBudgetId = Date.now();
    const budget = {
        id: editingBudgetId,
        date: data, deliveryDate: dataEntrega, budgetDeliveryDate: dataEntregaOrcamento,
        clienteId: clienteSelect.value || '', clienteName, produto: finalProduto, produtoId, isKit, precoKit, quantidade: qtd,
        canalVenda: getCanalVendaFormData(),
        tempoGasto, valorHora, margem, taxa, taxaFixa,
        aluguel, internet, mei, outros, horasDia, diasMes,
        modoCalculo: modo,
        peso: currentBudgetFilaments.reduce((sum, f) => sum + f.weight, 0),
        filamentoId: currentBudgetFilaments.length > 0 ? currentBudgetFilaments[0].filamentoId || currentBudgetFilaments[0].filamentId : 0,
        filamentos: JSON.parse(JSON.stringify(currentBudgetFilaments)),
        tempoImpressao: getTempoImpressaoMin(),
        falhas: parseFloat(document.getElementById('orc-falhas').value) || 0,
        acabamento: parseFloat(document.getElementById('orc-acabamento').value) || 0,
        fixacao: parseFloat(document.getElementById('orc-fixacao').value) || 0,
        roiMeses: parseFloat(document.getElementById('orc-roi-meses').value) || 12,
        maquinasAtivas: parseFloat(document.getElementById('orc-maquinas-ativas').value) || 1,
        custoFixo3D: parseFloat(document.getElementById('orc-custo-fixo-3d').value) || 0,
        precoLuz: parseFloat(document.getElementById('orc-preco-luz').value) || 0,
        horasDia3d: parseFloat(document.getElementById('orc-horas-dia-3d').value) || 8,
        diasMes3d: parseFloat(document.getElementById('orc-dias-mes-3d').value) || 22,
        materials: JSON.parse(JSON.stringify(currentBudgetMaterials)),
        machines: JSON.parse(JSON.stringify(currentBudgetMachines)),
        custoMateriais: 0, custoMaquinas: 0, custoMO: 0, custoFixo: 0,
        custoTotal: 0, precoSugerido: 0, precoFinal: 0, lucro: 0,
        status: 'rascunho',
        createdAt: editingBudgetId ? (rascunhos.find(r => r.id === editingBudgetId)?.createdAt || savedBudgets.find(b => b.id === editingBudgetId)?.createdAt || new Date().toISOString()) : new Date().toISOString()
    };

    isAutoSaving = true;
    try {
        const payload = {
            id: budget.id, data: budget.date, cliente_nome: budget.clienteName,
            cliente_id: budget.clienteId || null,
            produto: budget.produto, quantidade: budget.quantidade,
            tempo_gasto: budget.tempoGasto, valor_hora: budget.valorHora,
            margem: budget.margem, taxa_plataforma: budget.taxa, taxa_fixa: budget.taxaFixa || 0,
            aluguel: budget.aluguel, internet: budget.internet, mei: budget.mei, outros: budget.outros,
            horas_dia: budget.horasDia, dias_mes: budget.diasMes,
            modo_calculo: budget.modoCalculo,
            peso: budget.peso || 0, filamento_id: budget.filamentoId || null,
            filamentos_json: JSON.stringify(budget.filamentos || []),
            tempo_impressao: budget.tempoImpressao || 0,
            falhas: budget.falhas || 10, acabamento: budget.acabamento || 10,
            fixacao: budget.fixacao || 0.10, roi_meses: budget.roiMeses || 12,
            maquinas_ativas: budget.maquinasAtivas || 1,
            custo_fixo_3d: budget.custoFixo3D || 0, preco_luz: budget.precoLuz || 0,
            horas_dia_3d: budget.horasDia3d || 8, dias_mes_3d: budget.diasMes3d || 22,
            materiais_json: JSON.stringify(budget.materials || []),
            maquinas_json: JSON.stringify(budget.machines || []),
            custos_fixos_json: JSON.stringify({
                aluguel: budget.aluguel, internet: budget.internet, mei: budget.mei, outros: budget.outros,
                horas_dia: budget.horasDia, dias_mes: budget.diasMes,
                custo_fixo_3d: budget.custoFixo3D || 0, preco_luz: budget.precoLuz || 0,
                horas_dia_3d: budget.horasDia3d || 8, dias_mes_3d: budget.diasMes3d || 22,
                venda_lojista: budget.canalVenda || null
            }),
            is_kit: budget.isKit || false,
            preco_kit: budget.precoKit || 0,
            produto_id: budget.produtoId || null,
            created_at: budget.createdAt
        };
        const { error } = await supabaseClient.from('rascunhos').upsert([payload]);
        if (error) throw error;
    } catch (e) {
        console.error('Erro ao salvar rascunho no Supabase:', e);
    } finally {
        isAutoSaving = false;
        if (indicator) indicator.classList.add('hidden');
    }
    lastAutoSaveState = state;
    const idx = rascunhos.findIndex(r => r.id === budget.id);
    if (idx !== -1) {
        rascunhos[idx] = budget;
    } else {
        rascunhos.push(budget);
    }
    try { localStorage.setItem('orcamentoRascunhos', JSON.stringify(rascunhos)); } catch (err) { console.error(err); }
}

function startAutoSave() {
    stopAutoSave();
    lastAutoSaveState = '';
    autoSaveInterval = setInterval(autoSaveDraft, 30000);
}

function stopAutoSave() {
    if (autoSaveInterval) {
        clearInterval(autoSaveInterval);
        autoSaveInterval = null;
    }
    if (autoSaveTimeout) {
        clearTimeout(autoSaveTimeout);
        autoSaveTimeout = null;
    }
}

// ===================================================================================
// MODAL DE RASCUNHOS
// ===================================================================================
function renderRascunhos() {
    const container = document.getElementById('rascunhos-list');
    if (!container) return;

    const drafts = [...rascunhos].sort((a, b) => new Date(b.date + 'T00:00:00') - new Date(a.date + 'T00:00:00'));

    if (drafts.length === 0) {
        container.innerHTML = '<div class="text-center py-12 text-[var(--text-secondary)]"><i class="fas fa-file-pen text-4xl mb-3 opacity-50"></i><p>Nenhum rascunho salvo.</p></div>';
        return;
    }

    let html = `<table class="w-full text-sm">
        <thead><tr class="border-b text-left text-[var(--text-secondary)]">
            <th class="p-2">Data</th>
            <th class="p-2">Cliente</th>
            <th class="p-2">Produto</th>
            <th class="p-2 text-right">Ações</th>
        </tr></thead><tbody>`;

    drafts.forEach(d => {
        html += `<tr class="border-b hover:bg-[var(--bg-tertiary)]">
            <td class="p-2">${d.date || '-'}</td>
            <td class="p-2">${d.clienteName || '-'}</td>
            <td class="p-2 font-medium">${d.produto}</td>
            <td class="p-2 text-right whitespace-nowrap">
                <button data-id="${d.id}" class="load-rascunho-btn bg-blue-600 text-white px-3 py-1 rounded text-xs hover:bg-blue-700"><i class="fas fa-edit"></i> Editar</button>
                <button data-id="${d.id}" class="delete-rascunho-btn bg-red-500 text-white px-3 py-1 rounded text-xs hover:bg-red-600 ml-1"><i class="fas fa-trash"></i> Excluir</button>
            </td>
        </tr>`;
    });

    html += '</tbody></table>';
    container.innerHTML = html;
}

function loadRascunho(id) {
    stopAutoSave();
    lastAutoSaveState = '';
    if (editingBudgetId && editingBudgetId !== id) {
        const oldId = editingBudgetId;
        supabaseClient.from('rascunhos').delete().eq('id', oldId).then(() => {});
        rascunhos = rascunhos.filter(r => r.id !== oldId);
    }
    loadBudget(id);
    editingBudgetId = id;
    document.getElementById('salvar-orcamento-btn').textContent = 'Finalizar Orçamento';
    closeModal('modal-rascunhos');
    startAutoSave();
}

function deleteRascunho(id) {
    openConfirmationModal('Excluir Rascunho', 'Tem certeza que deseja excluir este rascunho?', async () => {
        try {
            const { error } = await supabaseClient.from('rascunhos').delete().eq('id', id);
            if (error) console.error('Erro ao excluir rascunho no Supabase:', error);
        } catch (e) {
            console.error('Erro ao excluir rascunho no Supabase:', e);
        }
        rascunhos = rascunhos.filter(r => r.id !== id);
        try { localStorage.setItem('orcamentoRascunhos', JSON.stringify(rascunhos)); } catch (e) { console.error(e); }
        if (editingBudgetId === id) {
            editingBudgetId = null;
            document.getElementById('salvar-orcamento-btn').textContent = 'Salvar Orçamento';
        }
        renderRascunhos();
    });
}

function loadBudget(id) {
    let budget = savedBudgets.find(b => b.id === id);
    if (!budget) budget = rascunhos.find(r => r.id === id);
    if (!budget) { showToast('Orçamento não encontrado!', 'error'); return; }
    document.getElementById('orc-data').value = budget.date;
    const orcEntrega = document.getElementById('orc-data-entrega');
    if (orcEntrega) orcEntrega.value = budget.deliveryDate || '';
    const orcEntregaOrc = document.getElementById('orc-data-entrega-orcamento');
    if (orcEntregaOrc) orcEntregaOrc.value = budget.budgetDeliveryDate || '';
    const clienteSelect = document.getElementById('orc-cliente');
    if (clienteSelect) clienteSelect.value = budget.clienteId || '';
    const kitCheck = document.getElementById('orc-kit-check');
    if (budget.isKit) {
        const originalProduto = budget.produto.startsWith('KIT - ') ? budget.produto.slice(5) : budget.produto;
        document.getElementById('orc-produto').value = originalProduto;
        kitCheck.checked = true;
    } else {
        document.getElementById('orc-produto').value = budget.produto;
        kitCheck.checked = false;
    }
    document.getElementById('orc-produto-id').value = budget.produtoId || '';
    updateVincularUI();
    document.getElementById('orc-quantidade').value = budget.quantidade;
    document.getElementById('orc-tempo-gasto').value = budget.tempoGasto;
    document.getElementById('orc-valor-hora').value = budget.valorHora;
    document.getElementById('orc-margem').value = budget.margem;
    document.getElementById('orc-taxa-plataforma').value = budget.taxa;
    document.getElementById('orc-taxa-fixa').value = budget.taxaFixa || 0;
    document.getElementById('orc-aluguel').value = budget.aluguel;
    document.getElementById('orc-internet').value = budget.internet;
    document.getElementById('orc-mei').value = budget.mei;
    document.getElementById('orc-outros').value = budget.outros;
    document.getElementById('orc-horas-dia').value = budget.horasDia;
    document.getElementById('orc-dias-mes').value = budget.diasMes;
    const savedMode = budget.modoCalculo === 'geral' ? 'grafica' : (budget.modoCalculo || 'grafica');
    document.getElementById('orc-modo-calculo').value = savedMode;
    document.getElementById('orc-falhas').value = budget.falhas || 10;
    document.getElementById('orc-acabamento').value = budget.acabamento || 10;
    document.getElementById('orc-fixacao').value = budget.fixacao || 0.10;
    document.getElementById('orc-roi-meses').value = budget.roiMeses || 12;
    document.getElementById('orc-maquinas-ativas').value = budget.maquinasAtivas || 1;
    if (budget.custoFixo3D !== undefined) document.getElementById('orc-custo-fixo-3d').value = budget.custoFixo3D;
    if (budget.precoLuz !== undefined) document.getElementById('orc-preco-luz').value = budget.precoLuz;
    if (budget.horasDia3d !== undefined) document.getElementById('orc-horas-dia-3d').value = budget.horasDia3d;
    if (budget.diasMes3d !== undefined) document.getElementById('orc-dias-mes-3d').value = budget.diasMes3d;
    currentBudgetMaterials = budget.materials ? JSON.parse(JSON.stringify(budget.materials)) : [];
    currentBudgetMachines = budget.machines ? JSON.parse(JSON.stringify(budget.machines)) : [];
    if (budget.filamentos && budget.filamentos.length > 0) {
        currentBudgetFilaments = JSON.parse(JSON.stringify(budget.filamentos));
    } else if (budget.peso && budget.filamentoId) {
        const fil = filamentCatalog.find(f => f.id === budget.filamentoId);
        currentBudgetFilaments = [{
            filamentId: budget.filamentoId,
            name: fil ? fil.name : 'Desconhecido',
            weight: budget.peso || 0,
            priceKg: fil ? fil.priceKg : 0,
            selectedTimeMinutes: 0
        }];
    } else {
        currentBudgetFilaments = [];
    }
    renderOrcamentoMaterials();
    renderOrcamentoMachines();
    renderOrcamentoFilamentos();
    aplicarCanalVendaNoFormulario(budget.canalVenda);
    toggleOrcamentoMode();
    calculateBudget();
    const precoFinalInput = document.getElementById('orc-result-preco-final');
    if (precoFinalInput) {
        precoFinalInput.value = budget.precoFinal > 0 ? budget.precoFinal.toFixed(2) : '0';
        orcPrecoFinalChanged = budget.precoFinal > 0;
    }
    if (orcPrecoFinalChanged) calculateBudget();
    closeModal('modal-historico-orcamentos');
    showToast('Orçamento carregado!');
}

function copyBudget(id) {
    let budget = savedBudgets.find(b => b.id === id);
    if (!budget) { showToast('Orçamento não encontrado!', 'error'); return; }
    resetBudgetForm();
    document.getElementById('orc-data').value = localDateString();
    const copyEntrega = document.getElementById('orc-data-entrega');
    if (copyEntrega) copyEntrega.value = budget.deliveryDate || '';
    const copyEntregaOrc = document.getElementById('orc-data-entrega-orcamento');
    if (copyEntregaOrc) copyEntregaOrc.value = budget.budgetDeliveryDate || '';
    const clienteSelect = document.getElementById('orc-cliente');
    if (clienteSelect) clienteSelect.value = budget.clienteId || '';
    const kitCheck = document.getElementById('orc-kit-check');
    if (budget.isKit) {
        const originalProduto = budget.produto.startsWith('KIT - ') ? budget.produto.slice(5) : budget.produto;
        document.getElementById('orc-produto').value = originalProduto;
        kitCheck.checked = true;
    } else {
        document.getElementById('orc-produto').value = budget.produto;
        kitCheck.checked = false;
    }
    document.getElementById('orc-produto-id').value = budget.produtoId || '';
    updateVincularUI();
    document.getElementById('orc-quantidade').value = budget.quantidade;
    document.getElementById('orc-tempo-gasto').value = budget.tempoGasto;
    document.getElementById('orc-valor-hora').value = budget.valorHora;
    document.getElementById('orc-margem').value = budget.margem;
    document.getElementById('orc-taxa-plataforma').value = budget.taxa;
    document.getElementById('orc-taxa-fixa').value = budget.taxaFixa || 0;
    document.getElementById('orc-aluguel').value = budget.aluguel;
    document.getElementById('orc-internet').value = budget.internet;
    document.getElementById('orc-mei').value = budget.mei;
    document.getElementById('orc-outros').value = budget.outros;
    document.getElementById('orc-horas-dia').value = budget.horasDia;
    document.getElementById('orc-dias-mes').value = budget.diasMes;
    const savedMode = budget.modoCalculo === 'geral' ? 'grafica' : (budget.modoCalculo || 'grafica');
    document.getElementById('orc-modo-calculo').value = savedMode;
    document.getElementById('orc-falhas').value = budget.falhas || 10;
    document.getElementById('orc-acabamento').value = budget.acabamento || 10;
    document.getElementById('orc-fixacao').value = budget.fixacao || 0.10;
    document.getElementById('orc-roi-meses').value = budget.roiMeses || 12;
    document.getElementById('orc-maquinas-ativas').value = budget.maquinasAtivas || 1;
    if (budget.custoFixo3D !== undefined) document.getElementById('orc-custo-fixo-3d').value = budget.custoFixo3D;
    if (budget.precoLuz !== undefined) document.getElementById('orc-preco-luz').value = budget.precoLuz;
    if (budget.horasDia3d !== undefined) document.getElementById('orc-horas-dia-3d').value = budget.horasDia3d;
    if (budget.diasMes3d !== undefined) document.getElementById('orc-dias-mes-3d').value = budget.diasMes3d;
    currentBudgetMaterials = budget.materials ? JSON.parse(JSON.stringify(budget.materials)) : [];
    currentBudgetMachines = budget.machines ? JSON.parse(JSON.stringify(budget.machines)) : [];
    if (budget.filamentos && budget.filamentos.length > 0) {
        currentBudgetFilaments = JSON.parse(JSON.stringify(budget.filamentos));
    } else if (budget.peso && budget.filamentoId) {
        const fil = filamentCatalog.find(f => f.id === budget.filamentoId);
        currentBudgetFilaments = [{
            filamentId: budget.filamentoId,
            name: fil ? fil.name : 'Desconhecido',
            weight: budget.peso || 0,
            priceKg: fil ? fil.priceKg : 0,
            selectedTimeMinutes: 0
        }];
    } else {
        currentBudgetFilaments = [];
    }
    renderOrcamentoMaterials();
    renderOrcamentoMachines();
    renderOrcamentoFilamentos();
    aplicarCanalVendaNoFormulario(budget.canalVenda);
    toggleOrcamentoMode();
    calculateBudget();
    editingBudgetId = null;
    document.getElementById('salvar-orcamento-btn').textContent = 'Salvar Orçamento';
    closeModal('modal-historico-orcamentos');
    showToast('Orçamento copiado! Edite e salve como novo.');
}

function deleteBudget(id) {
    openConfirmationModal('Excluir Orçamento', 'Tem certeza que deseja excluir este orçamento?', async () => {
        let sbError;
        try {
            const { error } = await supabaseClient.from('orcamentos').delete().eq('id', id);
            sbError = error;
        } catch (e) {
            sbError = e;
        }
        if (sbError) {
            console.error('Erro ao excluir orçamento no Supabase:', sbError);
            showToast('Erro ao excluir no banco de dados: ' + (sbError.message || sbError), 'error');
            return;
        }
        savedBudgets = savedBudgets.filter(b => b.id !== id);
        saveOrcamentoData();
        renderHistoricoOrcamentos();
    });
}

async function cleanupOldDrafts() {
    try {
        const seteDiasAtras = new Date();
        seteDiasAtras.setDate(seteDiasAtras.getDate() - 7);
        const dataLimite = seteDiasAtras.toISOString();

        const { data: oldDrafts, error: selectError } = await supabaseClient
            .from('rascunhos')
            .select('id')
            .lt('created_at', dataLimite);

        if (selectError) {
            console.error('Erro ao buscar rascunhos antigos:', selectError);
            return;
        }

        if (oldDrafts && oldDrafts.length > 0) {
            const ids = oldDrafts.map(d => d.id);
            const { error: deleteError } = await supabaseClient
                .from('rascunhos')
                .delete()
                .in('id', ids);

            if (deleteError) {
                console.error('Erro ao deletar rascunhos antigos:', deleteError);
                return;
            }

            rascunhos = rascunhos.filter(r => !ids.includes(r.id));
        }
    } catch (e) {
        console.error('Erro na limpeza de rascunhos:', e);
    }
}

function populateHistoricoMonthYear() {
    const mesSelect = document.getElementById('historico-mes-select');
    const anoSelect = document.getElementById('historico-ano-select');
    if (!mesSelect || !anoSelect) return;
    const meses = ['Janeiro','Fevereiro','Março','Abril','Maio','Junho','Julho','Agosto','Setembro','Outubro','Novembro','Dezembro'];
    if (mesSelect.options.length === 0) {
        mesSelect.innerHTML = '<option value="-1">Todos</option>' + meses.map((m, i) => `<option value="${i}">${m}</option>`).join('');
        mesSelect.value = '-1';
    }
    if (anoSelect.options.length === 0) {
        const currentYear = new Date().getFullYear();
        for (let y = currentYear; y >= 2024; y--) {
            anoSelect.innerHTML += `<option value="${y}">${y}</option>`;
        }
        anoSelect.value = currentYear;
    }
}

function modoBadge(modo) {
    const map = {
        grafica: '<span class="text-xs bg-blue-100 text-blue-800 dark:bg-blue-900 dark:text-blue-200 px-1.5 py-0.5 rounded font-bold">GRÁFICA</span>',
        impressao3d: '<span class="text-xs bg-purple-100 text-purple-800 dark:bg-purple-900 dark:text-purple-200 px-1.5 py-0.5 rounded font-bold">3D</span>',
        misto: '<span class="text-xs bg-green-100 text-green-800 dark:bg-green-900 dark:text-green-200 px-1.5 py-0.5 rounded font-bold">MISTO</span>',
        grafica_marketplace: '<span class="text-xs bg-orange-100 text-orange-800 dark:bg-orange-900 dark:text-orange-200 px-1.5 py-0.5 rounded font-bold">GRÁFICA+MP</span>',
        impressao3d_marketplace: '<span class="text-xs bg-pink-100 text-pink-800 dark:bg-pink-900 dark:text-pink-200 px-1.5 py-0.5 rounded font-bold">3D+MP</span>',
        misto_marketplace: '<span class="text-xs bg-teal-100 text-teal-800 dark:bg-teal-900 dark:text-teal-200 px-1.5 py-0.5 rounded font-bold">MISTO+MP</span>'
    };
    return map[modo] || '<span class="text-xs bg-gray-100 text-gray-600 px-1.5 py-0.5 rounded">—</span>';
}

let historicoAbaAtual = 'todos';

function switchHistoricoAba(aba) {
    historicoAbaAtual = aba === 'b2b' ? 'b2b' : 'todos';
    document.querySelectorAll('.historico-tab-btn').forEach(btn => {
        btn.classList.toggle('active', btn.dataset.aba === historicoAbaAtual);
    });
    renderHistoricoOrcamentos();
}

function getHistoricoOrcamentosFiltrados() {
    populateHistoricoMonthYear();

    const clienteSelect = document.getElementById('historico-cliente-select');
    if (clienteSelect && clienteSelect.options.length <= 1) {
        clienteSelect.innerHTML = '<option value="">Todos os clientes</option>';
        const uniqueClients = [...new Set(savedBudgets.map(b => b.clienteName).filter(Boolean))].sort();
        uniqueClients.forEach(name => {
            clienteSelect.innerHTML += `<option value="${name.replace(/"/g, '&quot;')}">${name}</option>`;
        });
    }

    const clienteFilter = clienteSelect?.value || '';
    const mes = parseInt(document.getElementById('historico-mes-select').value);
    const ano = parseInt(document.getElementById('historico-ano-select').value);
    const modoFilter = document.getElementById('historico-modo-select').value;
    const searchTerm = (document.getElementById('historico-search-input')?.value || '').toLowerCase().trim();

    let filtered = [...savedBudgets];
    if (clienteFilter) {
        filtered = filtered.filter(b => b.clienteName === clienteFilter);
    }
    if (modoFilter) {
        filtered = filtered.filter(b => (b.modoCalculo || 'grafica') === modoFilter);
    }
    if (mes >= 0 && !isNaN(ano)) {
        filtered = filtered.filter(b => {
            const d = new Date(b.date + 'T00:00:00');
            return d.getMonth() === mes && d.getFullYear() === ano;
        });
    }
    if (searchTerm) {
        filtered = filtered.filter(b => {
            const dataStr = new Date(b.date + 'T00:00:00').toLocaleDateString('pt-BR');
            const canal = normalizarCanalVenda(b.canalVenda);
            return (b.clienteName || '').toLowerCase().includes(searchTerm) ||
                   (b.produto || '').toLowerCase().includes(searchTerm) ||
                   canal.canal.includes(searchTerm) ||
                   dataStr.includes(searchTerm);
        });
    }
    filtered.sort((a, b) => new Date(b.date + 'T00:00:00') - new Date(a.date + 'T00:00:00'));
    return filtered;
}

function renderHistoricoOrcamentos() {
    const container = document.getElementById('historico-orcamentos-list');
    const summaryDiv = document.getElementById('historico-orcamentos-summary');
    if (!container) return;

    const filtered = getHistoricoOrcamentosFiltrados();
    if (historicoAbaAtual === 'b2b') {
        renderHistoricoB2B(container, summaryDiv, filtered);
        return;
    }

    container.innerHTML = '';
    if (filtered.length === 0) {
        container.innerHTML = '<p class="text-center text-gray-500 py-8">Nenhum orçamento encontrado.</p>';
        if (summaryDiv) summaryDiv.innerHTML = '';
        const selectAllGlobal = document.getElementById('select-all-orcamentos');
        if (selectAllGlobal) selectAllGlobal.checked = false;
        updateSelectedOrcamentosCount();
        return;
    }

    const totalCusto = filtered.reduce((s, b) => s + b.custoTotal + (isMarketplaceMode(b.modoCalculo) ? ((b.precoFinal * (b.taxa || 0) / 100) + (b.taxaFixa || 0)) : 0), 0);
    const totalVenda = filtered.reduce((s, b) => s + b.precoFinal, 0);
    const totalLucro = filtered.reduce((s, b) => s + b.lucro, 0);

    const allPageSelected = filtered.length > 0 && filtered.every(b => selectedOrcamentos.has(b.id));

    let html = `<table class="w-full text-left text-sm">
        <thead class="sticky top-0 bg-[var(--bg-primary)] z-10"><tr class="border-b text-[var(--text-secondary)]">
            <th class="p-2 text-center whitespace-nowrap w-10"><input type="checkbox" id="select-all-page-orcamentos" ${allPageSelected ? 'checked' : ''} class="w-4 h-4 text-[var(--primary-600)] border-gray-300 rounded focus:ring-[var(--primary-500)]"></th>
            <th class="p-2 whitespace-nowrap">Data</th>
            <th class="p-2 whitespace-nowrap">Cliente</th>
            <th class="p-2 whitespace-nowrap">Produto</th>
            <th class="p-2 text-center whitespace-nowrap">Tipo</th>
            <th class="p-2 text-right whitespace-nowrap">Custo Total</th>
            <th class="p-2 text-right whitespace-nowrap">Venda Total</th>
            <th class="p-2 text-right whitespace-nowrap">Lucro Total</th>
            <th class="p-2 text-right whitespace-nowrap">Custo Unit</th>
            <th class="p-2 text-right whitespace-nowrap">Venda Unit</th>
            <th class="p-2 text-right whitespace-nowrap">Lucro Unit</th>
            <th class="p-2 text-right whitespace-nowrap">Markup %</th>
            <th class="p-2 text-right whitespace-nowrap">Margem %</th>
            <th class="p-2 text-right whitespace-nowrap">Taxa Total</th>
            <th class="p-2 text-center whitespace-nowrap">Ações</th>
        </tr></thead><tbody>`;

    filtered.forEach(b => {
        const qtd = b.quantidade || 1;
        const canalVendaRow = normalizarCanalVenda(b.canalVenda);
        const custoMarketplace = isMarketplaceMode(b.modoCalculo) ? ((b.precoFinal * (b.taxa || 0) / 100) + (b.taxaFixa || 0)) : 0;
        const custoComTaxa = b.custoTotal + custoMarketplace;
        const lucroUnit = b.lucro / qtd;
        const markupPct = custoComTaxa > 0 ? (b.lucro / custoComTaxa) * 100 : 0;
        const margemPct = b.precoFinal > 0 ? (b.lucro / b.precoFinal) * 100 : 0;
        const taxaTotal = custoMarketplace;
        const lucroClass = b.lucro >= 0 ? 'text-green-600' : 'text-red-600';
        const checked = selectedOrcamentos.has(b.id) ? 'checked' : '';

        html += `<tr class="border-b hover:bg-[var(--bg-tertiary)]">
            <td class="p-2 text-center"><input type="checkbox" data-orc-id="${b.id}" class="select-orcamento-row w-4 h-4 text-[var(--primary-600)] border-gray-300 rounded focus:ring-[var(--primary-500)]" ${checked}></td>
            <td class="p-2 whitespace-nowrap">${new Date(b.date + 'T00:00:00').toLocaleDateString('pt-BR')}</td>
            <td class="p-2 whitespace-nowrap">${b.clienteName}</td>
            <td class="p-2 font-medium whitespace-nowrap">${b.produto}${b.isKit ? ' <span class="text-xs bg-yellow-200 text-yellow-800 px-1.5 py-0.5 rounded font-bold">KIT</span>' : ''}${b.produtoId ? ' <span class="text-xs bg-blue-200 text-blue-800 px-1.5 py-0.5 rounded font-bold"><i class="fas fa-link"></i></span>' : ''}${canalVendaRow.vendaLojista ? ' <span class="text-xs bg-purple-200 text-purple-800 px-1.5 py-0.5 rounded font-bold"><i class="fas fa-store"></i> LOJISTA</span>' : ''}</td>
            <td class="p-2 text-center">${modoBadge(b.modoCalculo)}</td>
            <td class="p-2 text-right text-red-600">${formatCurrency(custoComTaxa)}</td>
            <td class="p-2 text-right text-green-600 font-semibold">${formatCurrency(b.precoFinal)}</td>
            <td class="p-2 text-right ${lucroClass} font-semibold">${formatCurrency(b.lucro)}</td>
            <td class="p-2 text-right">${formatCurrency(custoComTaxa / qtd)}</td>
            <td class="p-2 text-right">${formatCurrency(b.precoFinal / qtd)}</td>
            <td class="p-2 text-right ${lucroClass}">${formatCurrency(lucroUnit)}</td>
            <td class="p-2 text-right">${markupPct.toFixed(2)}%</td>
            <td class="p-2 text-right">${margemPct.toFixed(2)}%</td>
            <td class="p-2 text-right text-purple-600">${formatCurrency(taxaTotal)}</td>
            <td class="p-2 text-center whitespace-nowrap">
                <button data-id="${b.id}" class="edit-orcamento-btn text-blue-500 hover:text-blue-700 p-1" title="Editar"><i class="fas fa-edit"></i></button>
                <button data-id="${b.id}" class="copy-orcamento-btn text-purple-500 hover:text-purple-700 p-1" title="Copiar"><i class="fas fa-copy"></i></button>
                <button data-id="${b.id}" class="view-orcamento-btn text-green-500 hover:text-green-700 p-1" title="Detalhes"><i class="fas fa-eye"></i></button>
                <button data-id="${b.id}" class="save-produto-btn text-yellow-600 hover:text-yellow-800 p-1" title="Salvar como Produto"><i class="fas fa-box"></i></button>
                <button data-id="${b.id}" class="delete-orcamento-btn text-red-500 hover:text-red-700 p-1" title="Excluir"><i class="fas fa-trash"></i></button>
            </td></tr>`;
    });

    // Summary row at the bottom
    const totalTaxa = filtered.reduce((s, b) => s + (isMarketplaceMode(b.modoCalculo) ? ((b.precoFinal * (b.taxa || 0) / 100) + (b.taxaFixa || 0)) : 0), 0);
    const margemTotal = totalVenda > 0 ? ((totalVenda - totalCusto) / totalVenda) * 100 : 0;
    html += `</tbody>
        <tfoot>
            <tr class="border-t-2 border-[var(--text-secondary)] font-bold">
                <td class="p-2"></td>
                <td class="p-2" colspan="3">Total (${filtered.length} orçamentos)</td>
                <td class="p-2 text-right text-red-600">${formatCurrency(totalCusto)}</td>
                <td class="p-2 text-right text-green-600">${formatCurrency(totalVenda)}</td>
                <td class="p-2 text-right ${totalLucro >= 0 ? 'text-green-600' : 'text-red-600'}">${formatCurrency(totalLucro)}</td>
                <td class="p-2"></td>
                <td class="p-2"></td>
                <td class="p-2"></td>
                <td class="p-2"></td>
                <td class="p-2 text-right">${margemTotal.toFixed(2)}%</td>
                <td class="p-2 text-right text-purple-600">${formatCurrency(totalTaxa)}</td>
                <td class="p-2 text-center"></td>
            </tr>
        </tfoot></table>`;
    container.innerHTML = html;
    if (summaryDiv) summaryDiv.innerHTML = '';

    const selectAllGlobal = document.getElementById('select-all-orcamentos');
    if (selectAllGlobal) selectAllGlobal.checked = allPageSelected;
    updateSelectedOrcamentosCount();
}

function getB2BCenario(b, canal) {
    const cv = normalizarCanalVenda(b.canalVenda);
    const custoMarketplace = isMarketplaceMode(b.modoCalculo) ? ((b.precoFinal * (b.taxa || 0) / 100) + (b.taxaFixa || 0)) : 0;
    const meuCusto = (b.custoTotal || 0) + custoMarketplace;
    const valorVenda = b.precoFinal || 0;
    const margem = Math.min(99, Math.max(0, canal === 'consignacao' ? cv.margemConsignacao : cv.margemVendaDireta));
    const sugestao = margem < 100 ? meuCusto / (1 - margem / 100) : meuCusto;
    const digitado = canal === 'consignacao' ? cv.custoLojaConsignacao : cv.custoLojaVendaDireta;
    const custoLoja = digitado > 0 ? digitado : sugestao;
    const lucroLoja = valorVenda - custoLoja;
    const meuLucro = custoLoja - meuCusto;
    return { cv, meuCusto, valorVenda, margem, custoLoja, lucroLoja, meuLucro };
}

function renderHistoricoB2B(container, summaryDiv, todosFiltrados) {
    const filtered = todosFiltrados.filter(b => normalizarCanalVenda(b.canalVenda).vendaLojista);

    container.innerHTML = '';
    if (summaryDiv) summaryDiv.innerHTML = '';

    const resumo = filtered.reduce((acc, b) => {
        const c = getB2BCenario(b, 'consignacao');
        const v = getB2BCenario(b, 'venda_direta');
        acc.custo += c.meuCusto; acc.venda += c.valorVenda; acc.lucroLoja += c.lucroLoja + v.lucroLoja; acc.meuLucro += c.meuLucro + v.meuLucro;
        return acc;
    }, { custo: 0, venda: 0, lucroLoja: 0, meuLucro: 0 });

    if (summaryDiv) {
        const cards = [
            { label: 'Orçamentos B2B', value: String(filtered.length), cor: 'text-purple-600' },
            { label: 'Custo Total', value: formatCurrency(resumo.custo), cor: 'text-red-600' },
            { label: 'Venda Total', value: formatCurrency(resumo.venda), cor: 'text-green-600' },
            { label: 'Lucro Loja', value: formatCurrency(resumo.lucroLoja), cor: resumo.lucroLoja >= 0 ? 'text-green-600' : 'text-red-600' },
            { label: 'Meu Lucro', value: formatCurrency(resumo.meuLucro), cor: resumo.meuLucro >= 0 ? 'text-green-600' : 'text-red-600' }
        ];
        summaryDiv.innerHTML = cards.map(c => `<div class="bg-[var(--bg-tertiary)] border border-[var(--border-color)] rounded-lg p-2 text-center"><p class="text-xs text-[var(--text-secondary)]">${c.label}</p><p class="text-lg font-bold ${c.cor}">${c.value}</p></div>`).join('');
    }

    if (filtered.length === 0) {
        container.innerHTML = '<p class="text-center text-gray-500 py-8">Nenhum orçamento B2B encontrado. Marque a opção <strong>B2B</strong> no orçamento.</p>';
        const selectAllGlobal = document.getElementById('select-all-orcamentos');
        if (selectAllGlobal) selectAllGlobal.checked = false;
        updateSelectedOrcamentosCount();
        return;
    }

    const allPageSelected = filtered.every(b => selectedOrcamentos.has(b.id));
    let html = `<table class="w-full text-left text-sm">
        <thead class="sticky top-0 bg-[var(--bg-primary)] z-10"><tr class="border-b text-[var(--text-secondary)]">
            <th class="p-2 text-center w-10"><input type="checkbox" id="select-all-page-orcamentos" ${allPageSelected ? 'checked' : ''} class="w-4 h-4 text-[var(--primary-600)] border-gray-300 rounded focus:ring-[var(--primary-500)]"></th>
            <th class="p-2">Data</th><th class="p-2">Cliente</th><th class="p-2">Produto</th><th class="p-2">Cenário</th>
            <th class="p-2 text-right">Meu Custo</th><th class="p-2 text-right">Venda</th><th class="p-2 text-right">Custo Loja</th>
            <th class="p-2 text-right">Lucro Loja</th><th class="p-2 text-right">Meu Lucro</th><th class="p-2 text-right">% Meu Lucro</th><th class="p-2 text-center">Ações</th>
        </tr></thead><tbody>`;

    filtered.forEach(b => {
        const checked = selectedOrcamentos.has(b.id) ? 'checked' : '';
        ['consignacao', 'venda_direta'].forEach((canal, idx) => {
            const c = getB2BCenario(b, canal);
            const pctMeu = c.custoLoja > 0 ? (c.meuLucro / c.custoLoja) * 100 : 0;
            const label = canal === 'consignacao' ? 'Consignação' : 'Venda Direta';
            html += `<tr class="border-b hover:bg-[var(--bg-tertiary)] ${idx === 0 ? '' : 'border-t-0'}">
                ${idx === 0 ? `<td class="p-2 text-center align-top" rowspan="2"><input type="checkbox" data-orc-id="${b.id}" class="select-orcamento-row w-4 h-4 text-[var(--primary-600)] border-gray-300 rounded focus:ring-[var(--primary-500)]" ${checked}></td>
                <td class="p-2 whitespace-nowrap align-top" rowspan="2">${new Date(b.date + 'T00:00:00').toLocaleDateString('pt-BR')}</td>
                <td class="p-2 whitespace-nowrap align-top" rowspan="2">${b.clienteName}</td>
                <td class="p-2 font-medium whitespace-nowrap align-top" rowspan="2">${b.produto}</td>` : ''}
                <td class="p-2 whitespace-nowrap">${label}</td>
                <td class="p-2 text-right text-red-600">${formatCurrency(c.meuCusto)}</td>
                <td class="p-2 text-right">${formatCurrency(c.valorVenda)}</td>
                <td class="p-2 text-right text-purple-600">${formatCurrency(c.custoLoja)}</td>
                <td class="p-2 text-right ${c.lucroLoja >= 0 ? 'text-green-600' : 'text-red-600'}">${formatCurrency(c.lucroLoja)}</td>
                <td class="p-2 text-right ${c.meuLucro >= 0 ? 'text-green-600' : 'text-red-600'}">${formatCurrency(c.meuLucro)}</td>
                <td class="p-2 text-right ${pctMeu >= 0 ? 'text-green-600' : 'text-red-600'}">${pctMeu.toFixed(2).replace('.', ',')}%</td>
                ${idx === 0 ? `<td class="p-2 text-center whitespace-nowrap align-top" rowspan="2">
                    <button data-id="${b.id}" class="edit-orcamento-btn text-blue-500 hover:text-blue-700 p-1" title="Editar"><i class="fas fa-edit"></i></button>
                    <button data-id="${b.id}" class="view-orcamento-btn text-green-500 hover:text-green-700 p-1" title="Detalhes"><i class="fas fa-eye"></i></button>
                    <button data-id="${b.id}" class="delete-orcamento-btn text-red-500 hover:text-red-700 p-1" title="Excluir"><i class="fas fa-trash"></i></button>
                </td>` : ''}
            </tr>`;
        });
    });

    html += `</tbody></table>`;
    container.innerHTML = html;
    const selectAllGlobal = document.getElementById('select-all-orcamentos');
    if (selectAllGlobal) selectAllGlobal.checked = allPageSelected;
    updateSelectedOrcamentosCount();
}

function renderHistoricoLojista(container, summaryDiv, todosFiltrados) {
    const escopo = document.getElementById('historico-lojista-escopo-select')?.value || 'lojista';
    const filtered = escopo === 'lojista'
        ? todosFiltrados.filter(b => normalizarCanalVenda(b.canalVenda).vendaLojista)
        : todosFiltrados;

    container.innerHTML = '';
    if (summaryDiv) summaryDiv.innerHTML = '';

    const totalPecas = filtered.reduce((s, b) => s + (b.quantidade || 1), 0);
    const totalVenda = filtered.reduce((s, b) => s + (b.precoFinal || 0), 0);
    const totalLucro = filtered.reduce((s, b) => s + (b.lucro || 0), 0);
    const margemMediaPct = totalVenda > 0 ? (totalLucro / totalVenda) * 100 : 0;
    const qtdLojista = filtered.filter(b => normalizarCanalVenda(b.canalVenda).vendaLojista).length;

    if (summaryDiv) {
        const cards = [
            { label: 'Orçamentos Lojista', value: String(qtdLojista), cor: 'text-purple-600' },
            { label: 'Peças (qtd total)', value: String(totalPecas), cor: 'text-blue-600' },
            { label: 'Venda Total', value: formatCurrency(totalVenda), cor: 'text-green-600' },
            { label: 'Lucro Total', value: formatCurrency(totalLucro), cor: totalLucro >= 0 ? 'text-green-600' : 'text-red-600' },
            { label: 'Margem Média', value: margemMediaPct.toFixed(2) + '%', cor: 'text-purple-600' }
        ];
        summaryDiv.innerHTML = cards.map(c => `
            <div class="bg-[var(--bg-tertiary)] border border-[var(--border-color)] rounded-lg p-2 text-center">
                <p class="text-xs text-[var(--text-secondary)]">${c.label}</p>
                <p class="text-lg font-bold ${c.cor}">${c.value}</p>
            </div>`).join('');
    }

    if (filtered.length === 0) {
        container.innerHTML = escopo === 'lojista'
            ? '<p class="text-center text-gray-500 py-8">Nenhuma venda para lojista encontrada. Marque a opção <strong>"Venda para Lojista"</strong> no orçamento ou use "Incluir todos os orçamentos".</p>'
            : '<p class="text-center text-gray-500 py-8">Nenhum orçamento encontrado.</p>';
        const selectAllGlobal = document.getElementById('select-all-orcamentos');
        if (selectAllGlobal) selectAllGlobal.checked = false;
        updateSelectedOrcamentosCount();
        return;
    }

    const allPageSelected = filtered.every(b => selectedOrcamentos.has(b.id));

    let html = `<table class="w-full text-left text-sm">
        <thead class="sticky top-0 bg-[var(--bg-primary)] z-10">
            <tr class="border-b text-[var(--text-secondary)]">
                <th rowspan="2" class="p-2 text-center whitespace-nowrap w-10"><input type="checkbox" id="select-all-page-orcamentos" ${allPageSelected ? 'checked' : ''} class="w-4 h-4 text-[var(--primary-600)] border-gray-300 rounded focus:ring-[var(--primary-500)]"></th>
                <th rowspan="2" class="p-2 whitespace-nowrap">Data</th>
                <th rowspan="2" class="p-2 whitespace-nowrap">Cliente</th>
                <th rowspan="2" class="p-2 whitespace-nowrap">Produto</th>
                <th rowspan="2" class="p-2 text-center whitespace-nowrap">Canal</th>
                <th rowspan="2" class="p-2 text-right whitespace-nowrap">Qtd</th>
                <th colspan="2" class="p-2 text-center whitespace-nowrap text-emerald-600 border-l border-[var(--border-color)]">Venda Direta</th>
                <th colspan="2" class="p-2 text-center whitespace-nowrap text-fuchsia-600 border-l border-[var(--border-color)]">Consignação</th>
                <th rowspan="2" class="p-2 text-right whitespace-nowrap">Custo Unit</th>
                <th rowspan="2" class="p-2 text-right whitespace-nowrap">Venda Unit</th>
                <th rowspan="2" class="p-2 text-right whitespace-nowrap">Lucro Unit</th>
                <th rowspan="2" class="p-2 text-center whitespace-nowrap">Ações</th>
            </tr>
            <tr class="border-b text-[var(--text-secondary)] text-xs">
                <th class="p-2 text-right whitespace-nowrap border-l border-[var(--border-color)]">Qtd Mín. Peças</th>
                <th class="p-2 text-right whitespace-nowrap">Margem %</th>
                <th class="p-2 text-right whitespace-nowrap border-l border-[var(--border-color)]">Margem %</th>
                <th class="p-2 text-right whitespace-nowrap">Margem Efetiva</th>
            </tr>
        </thead><tbody>`;

    filtered.forEach(b => {
        const cv = normalizarCanalVenda(b.canalVenda);
        const qtd = b.quantidade || 1;
        const custoMarketplace = isMarketplaceMode(b.modoCalculo) ? ((b.precoFinal * (b.taxa || 0) / 100) + (b.taxaFixa || 0)) : 0;
        const custoComTaxa = b.custoTotal + custoMarketplace;
        const margemEfetiva = cv.margemCanal || (b.margem || 0);
        const checked = selectedOrcamentos.has(b.id) ? 'checked' : '';
        const qtdMinBadge = cv.qtdMin > 0
            ? (qtd >= cv.qtdMin
                ? `<span class="text-emerald-600">${cv.qtdMin}</span>`
                : `<span class="text-red-600 font-bold">${cv.qtdMin}</span>`)
            : '—';
        const abaixoMinimo = cv.qtdMin > 0 && qtd < cv.qtdMin;

        html += `<tr class="border-b hover:bg-[var(--bg-tertiary)]">
            <td class="p-2 text-center"><input type="checkbox" data-orc-id="${b.id}" class="select-orcamento-row w-4 h-4 text-[var(--primary-600)] border-gray-300 rounded focus:ring-[var(--primary-500)]" ${checked}></td>
            <td class="p-2 whitespace-nowrap">${new Date(b.date + 'T00:00:00').toLocaleDateString('pt-BR')}</td>
            <td class="p-2 whitespace-nowrap">${b.clienteName}</td>
            <td class="p-2 font-medium whitespace-nowrap">${b.produto}${b.isKit ? ' <span class="text-xs bg-yellow-200 text-yellow-800 px-1.5 py-0.5 rounded font-bold">KIT</span>' : ''}${cv.vendaLojista ? ' <span class="text-xs bg-purple-200 text-purple-800 px-1.5 py-0.5 rounded font-bold"><i class="fas fa-store"></i> LOJISTA</span>' : ''}</td>
            <td class="p-2 text-center">${canalVendaBadge(cv.canal)}</td>
            <td class="p-2 text-right">${qtd}</td>
            <td class="p-2 text-right border-l border-[var(--border-color)]">${qtdMinBadge}${abaixoMinimo ? ' <i class="fas fa-exclamation-triangle text-red-500" title="Abaixo da quantidade minima"></i>' : ''}</td>
            <td class="p-2 text-right text-emerald-600">${cv.margemVendaDireta.toFixed(1).replace('.', ',')}%</td>
            <td class="p-2 text-right text-fuchsia-600 border-l border-[var(--border-color)]">${cv.margemConsignacao.toFixed(1).replace('.', ',')}%</td>
            <td class="p-2 text-right font-semibold">${margemEfetiva.toFixed(1).replace('.', ',')}%</td>
            <td class="p-2 text-right text-red-600">${formatCurrency(custoComTaxa / qtd)}</td>
            <td class="p-2 text-right text-green-600 font-semibold">${formatCurrency(b.precoFinal / qtd)}${cv.precoFinalLojista > 0 ? `<div class="text-xs text-purple-600 font-bold" title="Preco final da venda para lojista (lote de ${cv.qtdMin} p[cç]as)">${formatCurrency(cv.precoFinalLojista / (cv.qtdMin || qtd))}</div>` : ''}</td>
            <td class="p-2 text-right ${b.lucro >= 0 ? 'text-green-600' : 'text-red-600'}">${formatCurrency(b.lucro / qtd)}</td>
            <td class="p-2 text-center whitespace-nowrap">
                <button data-id="${b.id}" class="edit-orcamento-btn text-blue-500 hover:text-blue-700 p-1" title="Editar"><i class="fas fa-edit"></i></button>
                <button data-id="${b.id}" class="copy-orcamento-btn text-purple-500 hover:text-purple-700 p-1" title="Copiar"><i class="fas fa-copy"></i></button>
                <button data-id="${b.id}" class="view-orcamento-btn text-green-500 hover:text-green-700 p-1" title="Detalhes"><i class="fas fa-eye"></i></button>
                <button data-id="${b.id}" class="delete-orcamento-btn text-red-500 hover:text-red-700 p-1" title="Excluir"><i class="fas fa-trash"></i></button>
            </td></tr>`;
    });

    const margemMediaEfetiva = filtered.length > 0
        ? filtered.reduce((s, b) => {
            const cv = normalizarCanalVenda(b.canalVenda);
            return s + (cv.margemCanal || (b.margem || 0));
        }, 0) / filtered.length
        : 0;
    const qtdMinMedia = filtered.filter(b => normalizarCanalVenda(b.canalVenda).qtdMin > 0).length > 0
        ? filtered.reduce((s, b) => s + normalizarCanalVenda(b.canalVenda).qtdMin, 0) / filtered.filter(b => normalizarCanalVenda(b.canalVenda).qtdMin > 0).length
        : 0;
    const margemVdMedia = filtered.reduce((s, b) => s + normalizarCanalVenda(b.canalVenda).margemVendaDireta, 0) / filtered.length;
    const margemConsMedia = filtered.reduce((s, b) => s + normalizarCanalVenda(b.canalVenda).margemConsignacao, 0) / filtered.length;

    html += `</tbody>
        <tfoot>
            <tr class="border-t-2 border-[var(--text-secondary)] font-bold">
                <td class="p-2"></td>
                <td class="p-2" colspan="4">Total (${filtered.length} orçamentos)</td>
                <td class="p-2 text-right">${totalPecas}</td>
                <td class="p-2 text-right border-l border-[var(--border-color)]">${qtdMinMedia > 0 ? qtdMinMedia.toFixed(1).replace('.', ',') : '—'}</td>
                <td class="p-2 text-right text-emerald-600">${margemVdMedia.toFixed(1).replace('.', ',')}%</td>
                <td class="p-2 text-right text-fuchsia-600 border-l border-[var(--border-color)]">${margemConsMedia.toFixed(1).replace('.', ',')}%</td>
                <td class="p-2 text-right">${margemMediaEfetiva.toFixed(1).replace('.', ',')}%</td>
                <td class="p-2"></td>
                <td class="p-2"></td>
                <td class="p-2 text-right ${totalLucro >= 0 ? 'text-green-600' : 'text-red-600'}">${formatCurrency(totalLucro)}</td>
                <td class="p-2 text-center"></td>
            </tr>
        </tfoot></table>`;
    container.innerHTML = html;

    const selectAllGlobal = document.getElementById('select-all-orcamentos');
    if (selectAllGlobal) selectAllGlobal.checked = allPageSelected;
    updateSelectedOrcamentosCount();
}

function viewOrcamentoDetails(id) {
    const b = savedBudgets.find(x => x.id === id);
    if (!b) return;
    const content = document.getElementById('orcamento-detalhes-content');
    let html = `
        <div class="border-b pb-3 mb-3">
            <div class="grid grid-cols-2 gap-2">
                <p><strong>Data:</strong> ${new Date(b.date + 'T00:00:00').toLocaleDateString('pt-BR')}</p>
                <p><strong>Cliente:</strong> ${b.clienteName}</p>
                <p><strong>Produto:</strong> ${b.produto}${b.isKit ? ' <span class="inline-block bg-yellow-200 text-yellow-800 text-xs px-2 py-0.5 rounded font-bold">KIT</span>' : ''}${b.produtoId ? ' <span class="inline-block bg-blue-200 text-blue-800 text-xs px-2 py-0.5 rounded font-bold"><i class="fas fa-link"></i> Vinculado</span>' : ''}</p>
                <p><strong>Quantidade:</strong> ${b.quantidade}</p>
            </div>
        </div>`;
    const cvDetalhes = normalizarCanalVenda(b.canalVenda);
    html += `<div class="border-b pb-3 mb-3 bg-purple-50 dark:bg-purple-900/20 p-2 rounded space-y-1">
            <p class="flex justify-between items-center"><strong>Canal de Venda:</strong> ${canalVendaBadge(cvDetalhes.canal)}</p>
            <p class="flex justify-between"><strong>Venda para Lojista:</strong> <span>${cvDetalhes.vendaLojista ? 'Sim' : 'Não'}</span></p>
            <p class="flex justify-between"><strong>Qtd mínima de peças:</strong> <span>${cvDetalhes.qtdMin || '—'}</span></p>
            <p class="flex justify-between"><strong>Margem Venda Direta:</strong> <span class="text-emerald-600 font-semibold">${cvDetalhes.margemVendaDireta.toFixed(1).replace('.', ',')}%</span></p>
            <p class="flex justify-between"><strong>Margem Consignação:</strong> <span class="text-fuchsia-600 font-semibold">${cvDetalhes.margemConsignacao.toFixed(1).replace('.', ',')}%</span></p>
            <p class="flex justify-between"><strong>Margem Efetiva (canal):</strong> <span class="font-semibold">${(cvDetalhes.margemCanal || 0).toFixed(1).replace('.', ',')}%</span></p>
            <p class="flex justify-between"><strong>Preço Final Lojista (lote):</strong> <span class="text-purple-600 font-semibold">${cvDetalhes.precoFinalLojista > 0 ? formatCurrency(cvDetalhes.precoFinalLojista) : '-'}</span></p>
            <p class="flex justify-between"><strong>Preço Final Lojista (unidade):</strong> <span class="text-purple-600 font-semibold">${cvDetalhes.precoFinalLojista > 0 ? formatCurrency(cvDetalhes.precoFinalLojista / (cvDetalhes.qtdMin || 1)) : '-'}</span></p>
        </div>`;
    if (b.materials && b.materials.length > 0) {
        html += `<h4 class="font-bold mt-3 mb-1">Materiais:</h4><table class="w-full text-xs"><thead><tr class="border-b"><th class="p-1">Material</th><th class="p-1 text-center">Qtd</th><th class="p-1 text-right">Unit.</th><th class="p-1 text-right">Subtotal</th></tr></thead><tbody>`;
        b.materials.forEach(m => {
            html += `<tr><td class="p-1">${m.name}</td><td class="p-1 text-center">${m.quantity}</td><td class="p-1 text-right">${formatCurrency(m.unitCost)}</td><td class="p-1 text-right">${formatCurrency(m.quantity * m.unitCost)}</td></tr>`;
        });
        html += '</tbody></table>';
        if (b.materials.some(m => m.quantity === b.quantidade)) {
            html += `<div class="mt-2 text-xs text-[var(--text-secondary)]"><strong>Custo Unitário da Peça:</strong></div>`;
            html += `<div class="text-xs text-[var(--text-secondary)]">`;
            b.materials.filter(m => m.quantity === b.quantidade).forEach(m => {
                const unit = m.quantity === 1 ? `${formatCurrency(m.unitCost)}/un` : `${formatCurrency(m.unitCost)}/un (${m.quantity}x ${formatCurrency(m.unitCost)})`;
                html += `<div class="ml-2">- ${m.name}: ${formatCurrency(m.unitCost)}/un</div>`;
            });
            html += `</div>`;
        }
    }
    if (b.machines && b.machines.length > 0) {
        html += `<h4 class="font-bold mt-3 mb-1">Máquinas:</h4><table class="w-full text-xs"><thead><tr class="border-b"><th class="p-1">Máquina</th><th class="p-1 text-center">Tempo</th><th class="p-1 text-right">Custo</th></tr></thead><tbody>`;
        b.machines.forEach(m => {
            html += `<tr><td class="p-1">${m.name}</td><td class="p-1 text-center">${m.timeMinutes}min</td><td class="p-1 text-right">${formatCurrency((m.timeMinutes/60)*m.costPerHour)}</td></tr>`;
        });
        html += '</tbody></table>';
    }
    const bModo = b.modoCalculo || 'grafica';
    const bBase = getBaseMode(bModo);
    if (bBase === 'impressao3d' || bBase === 'misto') {
        const hrs = Math.floor((b.tempoImpressao || 0) / 60);
        const mins = Math.round((b.tempoImpressao || 0) % 60);
        html += `<div class="border-t pt-3 mt-3 space-y-1 bg-blue-50 dark:bg-blue-900/20 p-2 rounded">`;
        if (bBase === 'misto') {
            html += `<h4 class="font-semibold text-xs mb-1">IMPRESSÃO 3D</h4>`;
        }
        const filaments = b.filamentos && b.filamentos.length > 0 ? b.filamentos : (b.peso && b.filamentoId ? [{ name: 'Filamento', weight: b.peso, priceKg: 0 }] : []);
        if (filaments.length > 0) {
            html += `<h5 class="font-semibold text-xs mt-2 mb-1">Filamentos:</h5>`;
            filaments.forEach(f => {
                const custoFil = (f.weight / 1000) * (f.priceKg || 0);
                html += `<div class="flex justify-between text-xs"><span>${f.name}:</span><span>${f.weight}g ${custoFil > 0 ? ' - ' + formatCurrency(custoFil) : ''}</span></div>`;
            });
        }
        html += `
            <div class="flex justify-between"><span>Tempo Impressão:</span><span>${hrs}h${mins}min</span></div>
        </div>`;
    }
    const custoMpDetail = isMarketplaceMode(b.modoCalculo) ? ((b.precoFinal * (b.taxa||0) / 100) + (b.taxaFixa||0)) : (b.custoMarketplace || 0);
    const custoComTaxaDetail = b.custoTotal + custoMpDetail;
    const markupDetail = custoComTaxaDetail > 0 ? (b.lucro / custoComTaxaDetail) * 100 : 0;
    const margemDetail = b.precoFinal > 0 ? (b.lucro / b.precoFinal) * 100 : 0;
    html += `
        <div class="border-t pt-3 mt-3 space-y-1">
            <div class="flex justify-between"><span>Custo Materiais:</span><span>${formatCurrency(b.custoMateriais)}</span></div>
            <div class="flex justify-between"><span>Custo Máquinas:</span><span>${formatCurrency(b.custoMaquinas)}</span></div>`;
    if (bBase === 'grafica' || bBase === 'misto') {
        html += `<div class="flex justify-between"><span>Mão de Obra:</span><span>${formatCurrency(b.custoMO)}</span></div>`;
    }
    html += `
            <div class="flex justify-between"><span>Custo Fixo:</span><span>${formatCurrency(b.custoFixo)}</span></div>
            <div class="flex justify-between"><span>Custo Marketplace:</span><span>${formatCurrency(custoMpDetail)}</span></div>
            <div class="flex justify-between font-bold"><span>Custo Total (c/ taxa):</span><span class="text-red-600">${formatCurrency(custoComTaxaDetail)}</span></div>
            <div class="flex justify-between font-bold text-lg text-green-600 border-t pt-2 mt-2"><span>PREÇO FINAL:</span><span>${formatCurrency(b.precoFinal)}</span></div>
            <div class="flex justify-between text-green-700"><span>Valor Recebido:</span><span>${formatCurrency(b.valorRecebido ?? (b.precoFinal - custoMpDetail))}</span></div>
            <div class="flex justify-between text-green-600"><span>Lucro:</span><span>${formatCurrency(b.lucro)}</span></div>
            <div class="flex justify-between border-t pt-2 mt-2"><span>Custo Unitário:</span><span>${formatCurrency(custoComTaxaDetail / b.quantidade)}</span></div>
            <div class="flex justify-between"><span>Lucro Unitário:</span><span class="text-green-600">${formatCurrency(b.lucro / b.quantidade)}</span></div>
            <div class="flex justify-between"><span>Margem:</span><span>${margemDetail.toFixed(2)}%</span></div>
            <div class="flex justify-between"><span>Markup:</span><span>${markupDetail.toFixed(2)}%</span></div>
        </div>`;
    content.innerHTML = html;
    document.querySelector('#modal-orcamento-detalhes h3').textContent = 'Detalhes do Orçamento';
    openModal('modal-orcamento-detalhes');
}

function showLinkedBudgets(productId) {
    const linked = savedBudgets.filter(b => b.produtoId === productId);
    const product = products.find(p => p.id === productId);
    const content = document.getElementById('orcamento-detalhes-content');
    let html = `
        <div class="border-b pb-3 mb-3">
            <h4 class="text-lg font-bold">${product ? product.name : 'Produto'}</h4>
            <p class="text-sm text-[var(--text-secondary)]">Orçamentos vinculados: ${linked.length}</p>
        </div>`;
    if (linked.length === 0) {
        html += '<p class="text-center text-gray-500 py-4">Nenhum orçamento vinculado a este produto.</p>';
    } else {
        html += '<table class="w-full text-left text-sm"><thead><tr class="border-b text-[var(--text-secondary)]"><th class="p-2">Data</th><th class="p-2">Cliente</th><th class="p-2 text-right">Valor</th><th class="p-2 text-center">Ações</th></tr></thead><tbody>';
        linked.forEach(b => {
            html += `<tr class="border-b hover:bg-[var(--bg-tertiary)]">
                <td class="p-2">${new Date(b.date + 'T00:00:00').toLocaleDateString('pt-BR')}</td>
                <td class="p-2">${b.clienteName}</td>
                <td class="p-2 text-right font-semibold text-green-600">${formatCurrency(b.precoFinal)}</td>
                <td class="p-2 text-center">
                    <button data-id="${b.id}" class="view-orcamento-btn text-green-500 hover:text-green-700 p-1" title="Detalhes"><i class="fas fa-eye"></i></button>
                </td>
            </tr>`;
        });
        html += '</tbody></table>';
    }
    content.innerHTML = html;
    document.querySelector('#modal-orcamento-detalhes h3').textContent = 'Orçamentos Vinculados';
    openModal('modal-orcamento-detalhes');
}

function showProductBudgetDetails(p) {
    let d = p.budgetData;
    if (!d) {
        const stored = localStorage.getItem('produtoBudgetData_' + p.id);
        if (stored) {
            try { d = JSON.parse(stored); } catch(e) {}
        }
    }
    if (!d) {
        const linked = savedBudgets.filter(b => b.produtoId === p.id);
        if (linked.length > 0) {
            const last = linked[linked.length - 1];
            d = {
                materiais: last.materials || [],
                maquinas: last.machines || [],
                tempoGasto: last.tempoGasto,
                valorHora: last.valorHora,
                margem: last.margem,
                taxa: last.taxa,
                taxaFixa: last.taxaFixa || 0,
                custoMateriais: last.custoMateriais,
                custoMaquinas: last.custoMaquinas,
                custoMO: last.custoMO,
                custoFixo: last.custoFixo,
                custoTotal: last.custoTotal,
                custoMarketplace: last.custoMarketplace ?? (isMarketplaceMode(last.modoCalculo) ? (last.precoFinal * (last.taxa || 0) / 100 + (last.taxaFixa || 0)) : 0),
                valorRecebido: last.valorRecebido ?? (isMarketplaceMode(last.modoCalculo) ? (last.precoFinal - (last.custoMarketplace ?? 0)) : last.precoFinal),
                quantidade: last.quantidade,
                modoCalculo: last.modoCalculo,
                peso: last.peso || 0,
                tempoImpressao: last.tempoImpressao || 0,
                precoFinal: last.precoFinal,
                lucro: last.lucro
            };
        }
    }
    let html = `
        <div class="border-b pb-3 mb-3">
            <h4 class="text-lg font-bold">${p.name}</h4>
            <p class="text-sm text-[var(--text-secondary)]">Preço: ${formatCurrency(p.price)} | Custo: ${formatCurrency(p.cost)}</p>
            ${p.sku != null ? `<p class="text-xs text-[var(--text-secondary)]">SKU: ${p.sku}</p>` : ''}
            ${p.barcode ? `<p class="text-xs text-[var(--text-secondary)]">Cód. Barras: ${p.barcode}</p>` : ''}
        </div>`;
    if (!d) {
        html += `<p class="text-center text-gray-500 py-4">Nenhum dado de orçamento disponível para este produto.</p>`;
        if (p.cost > 0) {
            const margem = p.price > 0 ? ((p.price - p.cost) / p.price) * 100 : 0;
            html += `<div class="border-t pt-3 mt-3 space-y-1 text-sm">
                <div class="flex justify-between"><span>Margem de Lucro:</span><span class="text-green-600">${margem.toFixed(2)}%</span></div>
                <div class="flex justify-between"><span>Lucro:</span><span class="text-green-600">${formatCurrency(p.price - p.cost)}</span></div>
            </div>`;
        }
        const content = document.getElementById('orcamento-detalhes-content');
        content.innerHTML = html;
        document.querySelector('#modal-orcamento-detalhes h3').textContent = 'Budget do Produto';
        openModal('modal-orcamento-detalhes');
        return;
    }
    if (d.materiais && d.materiais.length > 0) {
        html += `<h4 class="font-bold mt-3 mb-1">Materiais:</h4><table class="w-full text-xs"><thead><tr class="border-b"><th class="p-1">Insumo</th><th class="p-1 text-center">Qtd</th><th class="p-1 text-right">Unit.</th><th class="p-1 text-right">Subtotal</th></tr></thead><tbody>`;
        d.materiais.forEach(m => {
            html += `<tr><td class="p-1">${m.name}</td><td class="p-1 text-center">${m.quantity}</td><td class="p-1 text-right">${formatCurrency(m.unitCost)}</td><td class="p-1 text-right">${formatCurrency(m.quantity * m.unitCost)}</td></tr>`;
        });
        html += '</tbody></table>';
        const qtdPeca = d.quantidade || 1;
        if (d.materiais.some(m => m.quantity === qtdPeca)) {
            html += `<div class="mt-2 text-xs text-[var(--text-secondary)]"><strong>Custo Unitário da Peça:</strong></div>`;
            html += `<div class="text-xs text-[var(--text-secondary)]">`;
            d.materiais.filter(m => m.quantity === qtdPeca).forEach(m => {
                html += `<div class="ml-2">- ${m.name}: ${formatCurrency(m.unitCost)}/un</div>`;
            });
            html += `</div>`;
        }
    }
    if (d.maquinas && d.maquinas.length > 0) {
        html += `<h4 class="font-bold mt-3 mb-1">Máquinas:</h4><table class="w-full text-xs"><thead><tr class="border-b"><th class="p-1">Máquina</th><th class="p-1 text-center">Tempo</th><th class="p-1 text-right">Custo</th></tr></thead><tbody>`;
        d.maquinas.forEach(m => {
            html += `<tr><td class="p-1">${m.name}</td><td class="p-1 text-center">${m.timeMinutes}min</td><td class="p-1 text-right">${formatCurrency((m.timeMinutes/60)*m.costPerHour)}</td></tr>`;
        });
        html += '</tbody></table>';
    }
    const custoMO = (d.tempoGasto / 60) * d.valorHora;
    const qtd = d.quantidade || 1;
    const custoTotal = d.custoTotal !== undefined ? d.custoTotal : (d.custoMateriais || 0) + (d.custoMaquinas || 0) + (custoMO || 0) + (d.custoFixo || 0);
    const precoFinal = d.precoFinal || p.price * qtd;
    const modo = d.modoCalculo || (d.tempoImpressao ? 'impressao3d' : 'grafica');
    const baseModoDetail = getBaseMode(modo);
    const isMpDetail = isMarketplaceMode(modo);
    const taxaDetail = d.taxa || 0;
    const taxaFixaDetail = d.taxaFixa || 0;
    const custoMp = isMpDetail ? (precoFinal * taxaDetail / 100 + taxaFixaDetail) : (d.custoMarketplace || 0);
    const valorRecebidoDetail = isMpDetail ? (precoFinal - custoMp) : (d.valorRecebido ?? precoFinal);
    const lucroTotal = d.lucro != null ? d.lucro : (precoFinal - custoTotal - (isMpDetail ? custoMp : 0));
    const custoComTaxaDetail = custoTotal + custoMp;
    if (baseModoDetail === 'impressao3d' || baseModoDetail === 'misto') {
        const hrs = Math.floor((d.tempoImpressao || 0) / 60);
        const mins = Math.round((d.tempoImpressao || 0) % 60);
        html += `<div class="border-t pt-3 mt-3 space-y-1 text-sm bg-blue-50 dark:bg-blue-900/20 p-2 rounded">`;
        if (baseModoDetail === 'misto') html += `<h4 class="font-semibold text-xs mb-1">IMPRESSÃO 3D</h4>`;
        html += `
            <div class="flex justify-between"><span>Peso:</span><span>${d.peso || 0}g</span></div>
            <div class="flex justify-between"><span>Tempo Impressão:</span><span>${hrs}h${mins}min</span></div>
        </div>`;
    }
    html += `
        <div class="border-t pt-3 mt-3 space-y-1 text-sm">
            <div class="flex justify-between"><span>Quantidade:</span><span>${qtd}</span></div>`;
    if (baseModoDetail === 'grafica' || baseModoDetail === 'misto') {
        if (baseModoDetail === 'misto') html += `<h4 class="font-semibold text-xs text-[var(--text-secondary)] mt-2 mb-1">GRÁFICA</h4>`;
        html += `
            <div class="flex justify-between"><span>Tempo Gasto:</span><span>${d.tempoGasto || 0} min</span></div>
            <div class="flex justify-between"><span>Valor Hora MO:</span><span>${formatCurrency(d.valorHora || 0)}</span></div>
            <div class="flex justify-between"><span>Custo Mão de Obra:</span><span>${formatCurrency(custoMO)}</span></div>`;
    }
    html += `
            <div class="flex justify-between"><span>Custo Materiais:</span><span>${formatCurrency(d.custoMateriais)}</span></div>
            <div class="flex justify-between"><span>Custo Máquinas:</span><span>${formatCurrency(d.custoMaquinas)}</span></div>
            <div class="flex justify-between"><span>Custo Fixo:</span><span>${formatCurrency(d.custoFixo || 0)}</span></div>
            <div class="flex justify-between"><span>Custo Marketplace:</span><span>${formatCurrency(custoMp)}</span></div>
            <div class="flex justify-between font-bold"><span>Custo Total:</span><span class="text-red-600">${formatCurrency(custoComTaxaDetail)}</span></div>
            <div class="flex justify-between font-bold text-green-600 border-t pt-2 mt-2"><span>PREÇO FINAL:</span><span>${formatCurrency(precoFinal)}</span></div>
            <div class="flex justify-between font-bold text-green-700"><span>Valor Recebido:</span><span>${formatCurrency(valorRecebidoDetail)}</span></div>
            <div class="flex justify-between text-green-600"><span>Lucro:</span><span>${formatCurrency(lucroTotal)}</span></div>
            <div class="flex justify-between border-t pt-2 mt-2"><span>Custo Unitário:</span><span>${formatCurrency(custoComTaxaDetail / qtd)}</span></div>
            <div class="flex justify-between"><span>Lucro Unitário:</span><span class="text-green-600">${formatCurrency(lucroTotal / qtd)}</span></div>
            <div class="flex justify-between"><span>Margem:</span><span>${precoFinal > 0 ? ((lucroTotal / precoFinal) * 100).toFixed(2) + '%' : '0%'}</span></div>
            <div class="flex justify-between"><span>Markup:</span><span>${custoComTaxaDetail > 0 ? ((lucroTotal / custoComTaxaDetail) * 100).toFixed(2) + '%' : '0%'}</span></div>
        </div>`;
    const linked = savedBudgets.filter(b => b.produtoId === p.id);
    if (linked.length > 0) {
        html += `<div class="border-t pt-3 mt-4"><h4 class="font-bold mb-2">Orçamentos Vinculados (${linked.length})</h4><table class="w-full text-xs"><thead><tr class="border-b text-[var(--text-secondary)]"><th class="p-1">Data</th><th class="p-1">Cliente</th><th class="p-1 text-right">Valor</th><th class="p-1 text-center">Ações</th></tr></thead><tbody>`;
        linked.forEach(b => {
            html += `<tr class="border-b hover:bg-[var(--bg-tertiary)]">
                <td class="p-1">${new Date(b.date + 'T00:00:00').toLocaleDateString('pt-BR')}</td>
                <td class="p-1">${b.clienteName}</td>
                <td class="p-1 text-right font-semibold text-green-600">${formatCurrency(b.precoFinal)}</td>
                <td class="p-1 text-center"><button data-id="${b.id}" class="view-orcamento-btn text-green-500 hover:text-green-700 p-1" title="Detalhes"><i class="fas fa-eye"></i></button></td>
            </tr>`;
        });
        html += '</tbody></table></div>';
    }
    const content = document.getElementById('orcamento-detalhes-content');
    content.innerHTML = html;
    document.querySelector('#modal-orcamento-detalhes h3').textContent = 'Budget do Produto';
    openModal('modal-orcamento-detalhes');
}

function printBudget() {
    const content = document.getElementById('orcamento-detalhes-content');
    if (!content) return;
    const b = savedBudgets[savedBudgets.length - 1];
    if (b) viewOrcamentoDetails(b.id);
    setTimeout(() => window.print(), 500);
}

let orcEventListenersAttached = false;
function addOrcamentoEventListeners() {
    if (orcEventListenersAttached) return;
    orcEventListenersAttached = true;
    const o = (id, event, handler) => {
        const el = document.getElementById(id);
        if (el) el.addEventListener(event, handler);
    };

    o('orc-quantidade', 'input', calculateBudget);
    o('orc-tempo-gasto', 'input', calculateBudget);
    o('orc-valor-hora', 'input', calculateBudget);
    o('orc-margem', 'input', calculateBudget);
    o('orc-taxa-plataforma', 'input', calculateBudget);
    o('orc-taxa-fixa', 'input', calculateBudget);
    o('orc-result-preco-final', 'input', function() {
        orcPrecoFinalChanged = true;
        calculateBudget();
    });
    o('orc-kit-check', 'change', function() {
        const checked = this.checked;
        if (checked) {
            orcPrecoFinalChanged = true;
        } else {
            orcPrecoFinalChanged = false;
        }
        calculateBudget();
    });
    o('orc-marketplace-check', 'change', function() {
        const modo = document.getElementById('orc-modo-calculo');
        const checked = this.checked;
        const currentMode = modo.value;
        const base = getBaseMode(currentMode);
        if (checked) {
            if (base === 'grafica') modo.value = 'grafica_marketplace';
            else if (base === 'impressao3d') modo.value = 'impressao3d_marketplace';
            else if (base === 'misto') modo.value = 'misto_marketplace';
        } else {
            modo.value = base;
        }
        const taxaInput = document.getElementById('orc-taxa-plataforma');
        const taxaFixaInput = document.getElementById('orc-taxa-fixa');
        if (taxaInput) taxaInput.disabled = !checked;
        if (taxaFixaInput) taxaFixaInput.disabled = !checked;
        toggleOrcamentoMode();
    });
    o('orc-modo-calculo', 'change', toggleOrcamentoMode);
    o('orc-falhas', 'input', calculateBudget);
    o('orc-acabamento', 'input', calculateBudget);
    o('orc-fixacao', 'input', calculateBudget);
    o('orc-roi-meses', 'input', calculateBudget);
    o('orc-maquinas-ativas', 'input', calculateBudget);

    o('orc-venda-lojista-check', 'change', toggleVendaLojistaUI);
    o('orc-b2b-margem-consignacao', 'input', function() { const el = document.getElementById('orc-b2b-custo-loja-consignacao'); if (el) el._orcB2BManual = false; renderResultadoVendaLojista(); });
    o('orc-b2b-margem-venda-direta', 'input', function() { const el = document.getElementById('orc-b2b-custo-loja-venda-direta'); if (el) el._orcB2BManual = false; renderResultadoVendaLojista(); });
    o('orc-b2b-custo-loja-consignacao', 'input', function() { this._orcB2BManual = true; renderResultadoVendaLojista(); });
    o('orc-b2b-custo-loja-venda-direta', 'input', function() { this._orcB2BManual = true; orcPrecoFinalLojistaChanged = true; renderResultadoVendaLojista(); });
    o('orc-vl-restaurar-padroes', 'click', restaurarPadroesVendaLojista);

    ['orc-aluguel', 'orc-internet', 'orc-mei', 'orc-outros', 'orc-horas-dia', 'orc-dias-mes'].forEach(id => {
        o(id, 'input', calculateBudget);
    });

    ['orc-custo-fixo-3d', 'orc-preco-luz', 'orc-horas-dia-3d', 'orc-dias-mes-3d'].forEach(id => {
        o(id, 'input', calculateBudget);
    });

    ORC_CONFIG_KEYS.forEach(id => {
        o(id, 'input', saveOrcamentoAdvancedConfig);
    });

    o('add-material-btn', 'click', () => {
        openOrcamentoSelectModal('material');
    });

    o('add-maquina-btn', 'click', () => {
        openOrcamentoSelectModal('machine');
    });

    o('add-filamento-btn', 'click', () => {
        openOrcamentoSelectModal('filamento');
    });

    o('orcamento-select-search', 'input', function() {
        renderOrcamentoSelectList(this.value);
    });
    o('orcamento-select-search', 'keydown', function(e) {
        if (e.key === 'Enter') {
            e.preventDefault();
            document.getElementById('orcamento-select-confirm')?.click();
        }
    });

    // Auto-save on any input change (debounced 2s)
    document.getElementById('orcamento-view')?.addEventListener('input', (e) => {
        if (autoSaveTimeout) clearTimeout(autoSaveTimeout);
        autoSaveTimeout = setTimeout(() => autoSaveDraft(), 2000);
    });

    // Auto-save on blur of key fields
    ['orc-produto', 'orc-cliente', 'orc-quantidade', 'orc-data', 'orc-tempo-gasto',
     'orc-valor-hora', 'orc-margem', 'orc-taxa-plataforma', 'orc-taxa-fixa'].forEach(id => {
        const el = document.getElementById(id);
        if (el) el.addEventListener('blur', () => autoSaveDraft());
    });

    o('salvar-orcamento-btn', 'click', saveBudget);
    o('limpar-orcamento-btn', 'click', resetBudgetForm);
    o('imprimir-orcamento-btn', 'click', printBudget);
    o('imprimir-orcamento-detalhes-btn', 'click', () => window.print());

    // Budget multi-select change handlers
    document.getElementById('modal-historico-orcamentos')?.addEventListener('change', function(e) {
        const target = e.target;
        if (target.classList.contains('select-orcamento-row')) {
            const id = parseInt(target.dataset.orcId);
            if (target.checked) {
                selectedOrcamentos.add(id);
            } else {
                selectedOrcamentos.delete(id);
            }
            updateSelectedOrcamentosCount();
        } else if (target.id === 'select-all-page-orcamentos') {
            const checkboxes = document.querySelectorAll('#historico-orcamentos-list .select-orcamento-row');
            checkboxes.forEach(cb => {
                cb.checked = target.checked;
                const id = parseInt(cb.dataset.orcId);
                if (target.checked) {
                    selectedOrcamentos.add(id);
                } else {
                    selectedOrcamentos.delete(id);
                }
            });
            updateSelectedOrcamentosCount();
        }
    });

    o('select-all-orcamentos', 'change', function() {
        const checked = this.checked;
        const pageCheckbox = document.getElementById('select-all-page-orcamentos');
        if (pageCheckbox) pageCheckbox.checked = checked;
        const checkboxes = document.querySelectorAll('#historico-orcamentos-list .select-orcamento-row');
        checkboxes.forEach(cb => {
            cb.checked = checked;
            const id = parseInt(cb.dataset.orcId);
            if (checked) {
                selectedOrcamentos.add(id);
            } else {
                selectedOrcamentos.delete(id);
            }
        });
        updateSelectedOrcamentosCount();
    });

    o('gerar-comprovante-orcamentos-btn', 'click', generateBudgetComprovante);
    o('gerar-relatorio-margem-btn', 'click', generateMargemReport);
    o('confirmar-cliente-comprovante-btn', 'click', confirmarClienteEProceed);

    o('historico-search-input', 'input', renderHistoricoOrcamentos);
    o('historico-cliente-select', 'change', renderHistoricoOrcamentos);
    o('historico-mes-select', 'change', renderHistoricoOrcamentos);
    o('historico-ano-select', 'change', renderHistoricoOrcamentos);
    o('historico-modo-select', 'change', renderHistoricoOrcamentos);
    o('historico-lojista-escopo-select', 'change', renderHistoricoOrcamentos);
    document.querySelectorAll('.historico-tab-btn').forEach(btn => {
        btn.addEventListener('click', () => switchHistoricoAba(btn.dataset.aba));
    });
    o('historico-todos-btn', 'click', () => {
        document.getElementById('historico-cliente-select').value = '';
        document.getElementById('historico-mes-select').value = '-1';
        document.getElementById('historico-ano-select').value = new Date().getFullYear();
        document.getElementById('historico-modo-select').value = '';
        document.getElementById('historico-search-input').value = '';
        renderHistoricoOrcamentos();
    });

    const addMaquinaForm = document.getElementById('add-maquina-form');
    if (addMaquinaForm) {
        addMaquinaForm.addEventListener('submit', function(e) {
            e.preventDefault();
            addMachine(
                this.elements.maquinaNome.value,
                this.elements.maquinaPotencia.value,
                this.elements.maquinaPrecoLuz.value,
                this.elements.maquinaValor.value,
                this.elements.maquinaAnos.value,
                this.elements.maquinaHorasDia.value,
                this.elements.maquinaDepreciacao.value
            );
            this.reset();
        });
    }

    const editMaquinaForm = document.getElementById('edit-maquina-form');
    if (editMaquinaForm) {
        editMaquinaForm.addEventListener('submit', function(e) {
            e.preventDefault();
            editMachine(
                parseInt(this.elements.maquinaId.value),
                this.elements.maquinaNome.value,
                this.elements.maquinaPotencia.value,
                this.elements.maquinaPrecoLuz.value,
                this.elements.maquinaValor.value,
                this.elements.maquinaAnos.value,
                this.elements.maquinaHorasDia.value,
                this.elements.maquinaDepreciacao.value
            );
            closeModal('modal-edit-maquina');
        });
    }

    const addInsumoForm = document.getElementById('add-insumo-form');
    if (addInsumoForm) {
        addInsumoForm.addEventListener('submit', function(e) {
            e.preventDefault();
            addSupply(
                this.elements.insumoNome.value,
                this.elements.insumoPrecoPacote.value,
                this.elements.insumoQtdPacote.value
            );
            this.reset();
        });
    }

    const editInsumoForm = document.getElementById('edit-insumo-form');
    if (editInsumoForm) {
        editInsumoForm.addEventListener('submit', function(e) {
            e.preventDefault();
            editSupply(
                parseInt(this.elements.insumoId.value),
                this.elements.insumoNome.value,
                this.elements.insumoPrecoPacote.value,
                this.elements.insumoQtdPacote.value
            );
            closeModal('modal-edit-insumo');
        });
    }

    const addMaquinaFormView = document.getElementById('add-maquina-form-view');
    if (addMaquinaFormView) {
        addMaquinaFormView.addEventListener('submit', function(e) {
            e.preventDefault();
            addMachine(
                this.elements.maquinaNome.value,
                this.elements.maquinaPotencia.value,
                this.elements.maquinaPrecoLuz.value,
                this.elements.maquinaValor.value,
                this.elements.maquinaAnos.value,
                this.elements.maquinaHorasDia.value,
                this.elements.maquinaDepreciacao.value
            );
            this.reset();
        });
    }

    const addInsumoFormView = document.getElementById('add-insumo-form-view');
    if (addInsumoFormView) {
        addInsumoFormView.addEventListener('submit', function(e) {
            e.preventDefault();
            addSupply(
                this.elements.insumoNome.value,
                this.elements.insumoPrecoPacote.value,
                this.elements.insumoQtdPacote.value
            );
            this.reset();
        });
    }

    const addFilamentoFormView = document.getElementById('add-filamento-form-view');
    if (addFilamentoFormView) {
        addFilamentoFormView.addEventListener('submit', function(e) {
            e.preventDefault();
            addFilamento(
                this.elements.filamentoNome.value,
                this.elements.filamentoPreco.value
            );
            this.reset();
            renderFilamentosList();
        });
    }

    const editFilamentoForm = document.getElementById('edit-filamento-form');
    if (editFilamentoForm) {
        editFilamentoForm.addEventListener('submit', function(e) {
            e.preventDefault();
            const id = parseInt(document.getElementById('edit-filamento-id').value);
            const nome = document.getElementById('edit-filamento-nome').value;
            const preco = document.getElementById('edit-filamento-preco').value;
            editFilamento(id, nome, preco);
            closeModal('modal-edit-filamento');
            renderFilamentosList();
        });
    }
}

function renderMaquinasView() {
    loadOrcamentoData();
    renderOrcamentoMachinesList();
}

function renderInsumosView() {
    loadOrcamentoData();
    renderOrcamentoSuppliesList();
}

function renderFilamentosView() {
    loadOrcamentoData();
    renderFilamentosList();
}

function renderFilamentosList() {
    const containers = ['filamentos-list', 'filamentos-list-view'];
    containers.forEach(id => {
        const list = document.getElementById(id);
        if (!list) return;
        list.innerHTML = '';
        if (filamentCatalog.length === 0) {
            list.innerHTML = '<p class="text-center text-gray-500 py-4">Nenhum filamento cadastrado.</p>';
            return;
        }
        let html = `<table class="w-full text-left text-sm"><thead><tr class="border-b">
            <th class="p-2">Filamento</th><th class="p-2 text-right">Preço/kg</th>
            <th class="p-2 text-center">Ações</th></tr></thead><tbody>`;
        filamentCatalog.forEach(f => {
            html += `<tr class="border-b hover:bg-[var(--bg-tertiary)]">
                <td class="p-2 font-medium">${f.name}</td>
                <td class="p-2 text-right font-semibold text-purple-600">${formatCurrency(f.priceKg)}</td>
                <td class="p-2 text-center">
                    <button data-id="${f.id}" class="edit-filamento-btn text-blue-500 hover:text-blue-700 p-1"><i class="fas fa-edit"></i></button>
                    <button data-id="${f.id}" class="delete-filamento-btn text-red-500 hover:text-red-700 p-1"><i class="fas fa-trash"></i></button>
                </td></tr>`;
        });
        html += '</tbody></table>';
        list.innerHTML = html;
    });

    document.querySelectorAll('.edit-filamento-btn').forEach(btn => {
        btn.addEventListener('click', function() {
            const id = parseInt(this.dataset.id);
            const f = filamentCatalog.find(fil => fil.id === id);
            if (!f) return;
            document.getElementById('edit-filamento-id').value = f.id;
            document.getElementById('edit-filamento-nome').value = f.name;
            document.getElementById('edit-filamento-preco').value = f.priceKg;
            openModal('modal-edit-filamento');
        });
    });

    document.querySelectorAll('.delete-filamento-btn').forEach(btn => {
        btn.addEventListener('click', function() {
            const id = parseInt(this.dataset.id);
            openConfirmationModal('Excluir Filamento', 'Tem certeza que deseja excluir este filamento?', () => {
                deleteFilamento(id);
                renderFilamentosList();
            });
        });
    });
}

function updateSelectedOrcamentosCount() {
    const count = selectedOrcamentos.size;
    const countEl = document.getElementById('selected-count-orcamentos');
    const btn = document.getElementById('gerar-comprovante-orcamentos-btn');
    const relBtn = document.getElementById('gerar-relatorio-margem-btn');
    if (countEl) countEl.textContent = `${count} selecionado${count !== 1 ? 's' : ''}`;
    if (btn) btn.disabled = count === 0;
    if (relBtn) relBtn.disabled = count === 0;
}

let _budgetComprovanteList = [];

function generateBudgetComprovante() {
    if (selectedOrcamentos.size === 0) {
        showToast('Selecione pelo menos um orçamento.', 'error');
        return;
    }
    const selected = savedBudgets.filter(b => selectedOrcamentos.has(b.id));
    if (selected.length === 0) {
        showToast('Orçamentos selecionados não encontrados.', 'error');
        return;
    }
    _budgetComprovanteList = selected;
    openModal('modal-selecionar-cliente-orcamento');
}

function generateMargemReport() {
    if (selectedOrcamentos.size === 0) {
        showToast('Selecione pelo menos um orçamento.', 'error');
        return;
    }
    const selected = savedBudgets.filter(b => selectedOrcamentos.has(b.id));
    if (selected.length === 0) {
        showToast('Orçamentos selecionados não encontrados.', 'error');
        return;
    }

    toggleLoading(true);

    const rowsHtml = selected.map(b => {
        const qtd = b.quantidade || 1;
        const custoMarketplace = isMarketplaceMode(b.modoCalculo) ? ((b.precoFinal * (b.taxa || 0) / 100) + (b.taxaFixa || 0)) : 0;
        const custoComTaxa = b.custoTotal + custoMarketplace;
        const lucroUnit = b.lucro / qtd;
        const custoUnit = custoComTaxa / qtd;
        const vendaUnit = b.precoFinal / qtd;
        const margemPct = vendaUnit > 0 ? (lucroUnit / vendaUnit) * 100 : 0;
        const descontoMaxPct = vendaUnit > 0 ? (lucroUnit / vendaUnit) * 100 : 0;
        const descontoMaxValor = (vendaUnit * descontoMaxPct) / 100;
        const breakEvenPct = vendaUnit > 0 ? ((vendaUnit - custoUnit) / vendaUnit) * 100 : 0;
        return `
            <tr style="border-bottom:1px solid #eee;">
                <td style="padding:8px 10px;font-size:12px;min-width:160px;">${b.produto || '—'}</td>
                <td style="padding:8px 10px;font-size:12px;text-align:center;">${new Date(b.date + 'T00:00:00').toLocaleDateString('pt-BR')}</td>
                <td style="padding:8px 10px;font-size:12px;text-align:right;">${formatCurrency(vendaUnit)}</td>
                <td style="padding:8px 10px;font-size:12px;text-align:right;">${formatCurrency(custoUnit)}</td>
                <td style="padding:8px 10px;font-size:12px;text-align:right;">${formatCurrency(lucroUnit)}</td>
                <td style="padding:8px 10px;font-size:12px;text-align:right;color:#b45309;">${descontoMaxPct.toFixed(1)}%</td>
                <td style="padding:8px 10px;font-size:12px;text-align:right;color:#b45309;">${formatCurrency(descontoMaxValor)}</td>
                <td style="padding:8px 10px;font-size:12px;text-align:right;">${margemPct.toFixed(1)}%</td>
                <td style="padding:8px 10px;font-size:12px;text-align:right;">${breakEvenPct.toFixed(1)}%</td>
            </tr>`;
    }).join('');

    const logoSrc = localStorage.getItem('companyLogo');
    const reportHTML = `
        <div style="width:760px;padding:28px;background:#fff;font-family:Arial,Helvetica,sans-serif;color:#111;">
            ${logoSrc ? `<div style="text-align:center;margin-bottom:12px;"><img src="${logoSrc}" style="max-width:140px;max-height:60px;display:inline-block;"></div>` : ''}
            <div style="text-align:center;font-size:17px;font-weight:700;text-transform:uppercase;letter-spacing:1px;">Relatório de Margem & Desconto</div>
            <div style="text-align:center;font-size:12px;color:#666;margin-top:4px;">Gerado em ${new Date().toLocaleDateString('pt-BR')} às ${new Date().toLocaleTimeString('pt-BR')} — ${selected.length} produto(s)</div>
            <table style="width:100%;border-collapse:collapse;margin-top:16px;">
                <thead>
                    <tr style="background:#f3f4f6;">
                        <th style="padding:8px 10px;font-size:11px;text-align:left;text-transform:uppercase;color:#666;">Produto</th>
                        <th style="padding:8px 10px;font-size:11px;text-align:center;text-transform:uppercase;color:#666;">Data</th>
                        <th style="padding:8px 10px;font-size:11px;text-align:right;text-transform:uppercase;color:#666;">Venda Unit</th>
                        <th style="padding:8px 10px;font-size:11px;text-align:right;text-transform:uppercase;color:#666;">Custo Unit</th>
                        <th style="padding:8px 10px;font-size:11px;text-align:right;text-transform:uppercase;color:#666;">Lucro Unit</th>
                        <th style="padding:8px 10px;font-size:11px;text-align:right;text-transform:uppercase;color:#b45309;">Desconto Máx %</th>
                        <th style="padding:8px 10px;font-size:11px;text-align:right;text-transform:uppercase;color:#b45309;">Desconto Máx R$</th>
                        <th style="padding:8px 10px;font-size:11px;text-align:right;text-transform:uppercase;color:#666;">Margem %</th>
                        <th style="padding:8px 10px;font-size:11px;text-align:right;text-transform:uppercase;color:#666;">Break-even %</th>
                    </tr>
                </thead>
                <tbody>${rowsHtml}</tbody>
            </table>
            <div style="font-size:11px;color:#888;margin-top:16px;border-top:1px dashed #ccc;padding-top:12px;">
                <strong>Desconto Máx %</strong>: maior desconto (sobre a venda) mantendo lucro = 0.&nbsp;&nbsp;<strong>Break-even %</strong>: margem mínima de desconto onde o preço se iguala ao custo.
            </div>
        </div>
    `;

    const tempDiv = document.createElement('div');
    tempDiv.style.cssText = 'position:fixed;top:0;left:-9999px;z-index:99999;';
    tempDiv.innerHTML = reportHTML;
    document.body.appendChild(tempDiv);

    const img = tempDiv.querySelector('img');
    const render = () => {
        html2canvas(tempDiv.firstElementChild, {
            scale: 2,
            backgroundColor: '#ffffff',
            useCORS: true,
            allowTaint: true,
            logging: false
        }).then(canvas => {
            const link = document.createElement('a');
            link.download = `relatorio-margem-${Date.now()}.png`;
            link.href = canvas.toDataURL('image/png');
            link.style.display = 'none';
            document.body.appendChild(link);
            link.click();
            document.body.removeChild(link);
            showToast('Relatório de margem gerado com sucesso!', 'success');
        }).catch(err => {
            console.error('Erro ao gerar relatório:', err);
            showToast('Erro ao gerar relatório.', 'error');
        }).finally(() => {
            document.body.removeChild(tempDiv);
            toggleLoading(false);
        });
    };

    if (img) {
        let done = false;
        const start = () => { if (!done) { done = true; render(); } };
        img.onload = start; img.onerror = start;
        if (img.complete) start();
    } else {
        render();
    }
}

function confirmarClienteEProceed() {
    const select = document.getElementById('select-cliente-comprovante');
    const clienteName = select?.value || '';
    if (!clienteName) {
        showToast('Selecione um cliente.', 'error');
        return;
    }
    closeModal('modal-selecionar-cliente-orcamento');
    toggleLoading(true);

    const logoImg = localStorage.getItem('companyLogo');
    let totalGeral = 0;
    const itemsHtml = _budgetComprovanteList.map((b, idx) => {
        const isKit = b.isKit || (b.produto || '').startsWith('KIT - ');
        const qtdBase = isKit ? 1 : (b.quantidade || 1);
        const qtdInput = document.querySelector(`.comprovante-qtd-input[data-comprovante-qtd="${idx}"]`);
        const qtd = qtdInput ? (parseInt(qtdInput.value) || 1) : qtdBase;
        const valorUnit = isKit ? b.precoFinal : (b.precoFinal / qtdBase);
        const valorTotal = valorUnit * qtd;
        totalGeral += valorTotal;
        return `
        <div style="display:flex;justify-content:space-between;font-size:14px;padding:8px 0;border-bottom:1px solid #eee;">
            <span>${b.produto}${!isKit && qtd > 0 ? ` <span style="color:#666;font-size:11px;">(x${qtd})</span>` : ''}</span>
            <div style="text-align:right;">
                <span style="font-weight:600;">${formatCurrency(valorTotal)}</span>
                ${!isKit ? `<div style="font-size:11px;color:#888;">${formatCurrency(valorUnit)}/un</div>` : ''}
            </div>
        </div>`;
    }).join('');

    const receiptHTML = `
        <div style="width:380px;padding:32px 24px;background:#fff;font-family:Arial,sans-serif;color:#000;">
            ${logoImg ? `<div style="text-align:center;"><img src="${logoImg}" style="max-width:140px;max-height:70px;margin:0 auto 12px;display:block;"></div>` : ''}
            <div style="text-align:center;font-size:12px;color:#555;margin-bottom:18px;">CNPJ: 58.968.179/0001-55</div>
            <div style="text-align:center;font-size:16px;font-weight:700;margin-bottom:20px;border-bottom:2px dashed #ccc;padding-bottom:12px;">COMPROVANTE DE ORÇAMENTO</div>
            <p style="font-size:13px;margin:4px 0 16px;"><strong>Cliente:</strong> ${clienteName}</p>
            ${itemsHtml}
            <div style="display:flex;justify-content:space-between;font-size:16px;font-weight:700;margin-top:16px;padding-top:12px;border-top:2px solid #333;">
                <span>TOTAL</span>
                <span>${formatCurrency(totalGeral)}</span>
            </div>
            <div style="text-align:center;font-size:11px;color:#999;margin-top:24px;border-top:1px dashed #ccc;padding-top:16px;">
                Obrigado pela preferência!
            </div>
        </div>
    `;

    const tempDiv = document.createElement('div');
    tempDiv.style.cssText = 'position:fixed;top:0;left:-9999px;z-index:99999;';
    tempDiv.innerHTML = receiptHTML;
    document.body.appendChild(tempDiv);

    const img = tempDiv.querySelector('img');
    if (img) {
        let done = false;
        const start = () => {
            if (done) return;
            done = true;
            renderComprovanteUnico(tempDiv);
        };
        img.onload = start;
        img.onerror = start;
        if (img.complete) start();
    } else {
        renderComprovanteUnico(tempDiv);
    }
}

function renderComprovanteUnico(tempDiv) {
    html2canvas(tempDiv.firstElementChild, {
        scale: 2,
        backgroundColor: '#ffffff',
        useCORS: true,
        allowTaint: true,
        logging: false
    }).then(canvas => {
        const link = document.createElement('a');
        link.download = `orcamentos-${Date.now()}.png`;
        link.href = canvas.toDataURL('image/png');
        link.style.display = 'none';
        document.body.appendChild(link);
        link.click();
        document.body.removeChild(link);
        showToast('Comprovante gerado com sucesso!', 'success');
    }).catch(err => {
        console.error('Erro ao gerar imagem:', err);
        showToast('Erro ao gerar imagem.', 'error');
    }).finally(() => {
        document.body.removeChild(tempDiv);
        toggleLoading(false);
    });
}