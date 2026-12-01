import { db } from './firebase-config.js';
import {
    collection,
    doc,
    getDoc,
    getDocs,
    query,
    where,
    runTransaction,
    writeBatch,
    serverTimestamp
} from "https://www.gstatic.com/firebasejs/9.6.1/firebase-firestore.js";
import {
    normalizarTexto,
    obterDataEfetivaMovimento,
    obterTimestampMillis, calcularCustoMedioMovel, obterIdsInventario
} from './custo-medio.js';

const EDITOR_ID = 'movimentacao-editor-integrado';
const EPSILON = 1e-9;

let cache = {
    produtos: {},
    obras: {},
    tiposEntrada: {},
    tiposSaida: {},
    locais: {},
    conversoes: {}
};
let cacheCarregadoEm = 0;
let movimentoAtual = null;
let produtoAtual = null;
let modal = null;
let style = null;

function numero(valor) {
    const n = Number(String(valor ?? '').replace(',', '.'));
    return Number.isFinite(n) ? n : 0;
}

function numeroPositivo(valor) {
    const n = numero(valor);
    return n > 0 ? n : 0;
}

function quaseIgual(a, b, tolerancia = 1e-6) {
    return Math.abs(numero(a) - numero(b)) <= tolerancia;
}

function texto(valor) {
    return String(valor ?? '').trim();
}

function escapeHtml(valor) {
    return String(valor ?? '')
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;')
        .replace(/'/g, '&#039;');
}

function movimentoTemConversaoReal(mov, produto = null) {
    if (!mov || mov.tipo !== 'entrada' || entradaEhInventario(mov)) return false;

    const produtoMov = produto || cache.produtos[mov.productId] || {};
    const conversaoId = texto(produtoMov.conversaoId);
    if (!conversaoId) return false;

    const regra = cache.conversoes?.[conversaoId];
    if (!regra) return false;

    const qtdCompraMov = numeroPositivo(mov.quantidade_compra);
    const qtdEstoqueMov = numeroPositivo(mov.quantidade);
    const qtdCompraRegra = numeroPositivo(regra.qtd_compra);
    const qtdPadraoRegra = numeroPositivo(regra.qtd_padrao);
    if (!qtdCompraMov || !qtdEstoqueMov || !qtdCompraRegra || !qtdPadraoRegra) return false;

    const unCompraMov = texto(mov.un_compra).toLowerCase();
    const unCompraRegra = texto(regra.medida_compra).toLowerCase();
    const unEstoqueProduto = texto(produtoMov.un).toLowerCase();
    const unPadraoRegra = texto(regra.medida_padrao).toLowerCase();

    if (unCompraMov && unCompraRegra && unCompraMov !== unCompraRegra) return false;
    if (unEstoqueProduto && unPadraoRegra && unEstoqueProduto !== unPadraoRegra) return false;

    // Apenas reconhece a conversão que já existia na movimentação.
    // O editor NÃO usa essa fórmula para recalcular uma nova quantidade.
    const esperadoNoEstoque = (qtdCompraMov / qtdCompraRegra) * qtdPadraoRegra;
    const tolerancia = Math.max(1e-6, Math.abs(qtdEstoqueMov) * 1e-6);
    return quaseIgual(esperadoNoEstoque, qtdEstoqueMov, tolerancia);
}

function formatarDataMovimento(mov) {
    const millis = obterTimestampMillis(obterDataEfetivaMovimento(mov));
    return millis ? new Date(millis).toLocaleString('pt-BR') : '';
}

function tipoVisual(tipo) {
    if (tipo === 'reserva_cancelada') return 'RESERVA CANCELADA';
    return String(tipo || '').toUpperCase();
}

async function carregarCache(forcar = false) {
    if (!forcar && Date.now() - cacheCarregadoEm < 30000 && Object.keys(cache.produtos).length) return;

    const [produtosSnap, obrasSnap, entradasSnap, saidasSnap, locaisSnap, conversoesSnap] = await Promise.all([
        getDocs(collection(db, 'produtos')),
        getDocs(collection(db, 'obras')),
        getDocs(collection(db, 'tipos_entrada')),
        getDocs(collection(db, 'tipos_saida')),
        getDocs(collection(db, 'locais')),
        getDocs(collection(db, 'conversoes'))
    ]);

    cache = { produtos: {}, obras: {}, tiposEntrada: {}, tiposSaida: {}, locais: {}, conversoes: {} };
    produtosSnap.forEach(item => { cache.produtos[item.id] = { id: item.id, ...item.data() }; });
    obrasSnap.forEach(item => { cache.obras[item.id] = { id: item.id, ...item.data() }; });
    entradasSnap.forEach(item => { cache.tiposEntrada[item.id] = { id: item.id, ...item.data() }; });
    saidasSnap.forEach(item => { cache.tiposSaida[item.id] = { id: item.id, ...item.data() }; });
    locaisSnap.forEach(item => { cache.locais[item.id] = { id: item.id, ...item.data() }; });
    conversoesSnap.forEach(item => { cache.conversoes[item.id] = { id: item.id, ...item.data() }; });
    cacheCarregadoEm = Date.now();
}

function instalarEstilo() {
    if (style) return;
    style = document.createElement('style');
    style.id = `${EDITOR_ID}-style`;
    style.textContent = `
        #table-movimentacoes tbody tr[data-editavel-mov="1"] { cursor: pointer; }
        #table-movimentacoes tbody tr[data-editavel-mov="1"]:hover { background: #eef6ff !important; }
        #${EDITOR_ID} .editor-grid { display:grid; grid-template-columns:repeat(2,minmax(0,1fr)); gap:14px; }
        #${EDITOR_ID} .editor-full { grid-column:1/-1; }
        #${EDITOR_ID} label { display:block; font-size:.82rem; font-weight:700; color:#4b5563; margin-bottom:5px; }
        #${EDITOR_ID} .editor-input { width:100%; padding:10px 12px; border:1px solid #cbd5e1; border-radius:7px; background:#fff; color:#111827; font-size:16px; }
        #${EDITOR_ID} .editor-input:disabled { background:#f1f5f9; color:#64748b; }
        #${EDITOR_ID} .editor-resumo { padding:12px; border-radius:8px; background:#f8fafc; border:1px solid #e2e8f0; margin-bottom:14px; }
        #${EDITOR_ID} .editor-aviso { padding:10px 12px; border-radius:8px; background:#fff7ed; border:1px solid #fed7aa; color:#9a3412; margin-bottom:14px; }
        #${EDITOR_ID} .editor-ok { padding:10px 12px; border-radius:8px; background:#ecfdf5; border:1px solid #a7f3d0; color:#065f46; margin-bottom:14px; }
        #${EDITOR_ID} .editor-actions { display:flex; justify-content:flex-end; gap:10px; margin-top:18px; }
        #${EDITOR_ID} .editor-btn { border:0; border-radius:7px; padding:10px 16px; font-weight:700; cursor:pointer; }
        #${EDITOR_ID} .editor-cancelar { background:#e5e7eb; color:#111827; }
        #${EDITOR_ID} .editor-salvar { background:#2563eb; color:#fff; }
        #${EDITOR_ID} .editor-excluir { background:#dc2626; color:#fff; margin-right:auto; }
        #${EDITOR_ID} .editor-excluir:hover { background:#b91c1c; }
        #${EDITOR_ID} .editor-salvar:disabled,
        #${EDITOR_ID} .editor-excluir:disabled { opacity:.6; cursor:not-allowed; }
        #${EDITOR_ID} .editor-modal-content { max-width:850px; width:94%; max-height:92%; overflow:auto; }
        #${EDITOR_ID} .editor-subtitle { font-size:.78rem; color:#64748b; margin-top:3px; }
        @media (max-width:700px) {
            #${EDITOR_ID} .editor-grid { grid-template-columns:1fr; }
            #${EDITOR_ID} .editor-full { grid-column:1; }
            #${EDITOR_ID} .editor-modal-content { width:96%; }
        }
    `;
    document.head.appendChild(style);
}

function garantirModal() {
    if (modal) return modal;
    instalarEstilo();
    modal = document.createElement('div');
    modal.id = EDITOR_ID;
    modal.className = 'modal';
    modal.style.display = 'none';
    modal.innerHTML = `
        <div class="modal-content editor-modal-content">
            <div class="modal-header">
                <div>
                    <h3>Editar movimentação</h3>
                    <div class="editor-subtitle">A alteração recalcula estoque, custo médio e custos históricos dependentes.</div>
                </div>
                <span class="close-button" data-editor-fechar>&times;</span>
            </div>
            <div class="modal-body">
                <div id="editor-mov-resumo" class="editor-resumo"></div>
                <div id="editor-mov-mensagem"></div>
                <form id="editor-mov-form">
                    <div class="editor-grid">
                        <div>
                            <label>Produto</label>
                            <input class="editor-input" id="editor-produto" disabled>
                        </div>
                        <div>
                            <label>Tipo principal</label>
                            <input class="editor-input" id="editor-tipo" disabled>
                        </div>
                        <div>
                            <label>Subtipo</label>
                            <select class="editor-input" id="editor-subtipo"></select>
                        </div>
                        <div>
                            <label>Local / locação</label>
                            <select class="editor-input" id="editor-locacao"></select>
                        </div>
                        <div>
                            <label id="editor-quantidade-label">Quantidade no estoque</label>
                            <input class="editor-input" id="editor-quantidade" type="number" min="0.0000001" step="any" required>
                        </div>
                        <div id="editor-qtd-compra-wrap">
                            <label>Quantidade de compra</label>
                            <input class="editor-input" id="editor-quantidade-compra" type="number" min="0.0000001" step="any">
                        </div>
                        <div class="editor-full" id="editor-corrigir-inventario-wrap" style="display:none;">
                            <label style="display:flex;align-items:center;gap:8px;font-size:.9rem;">
                                <input type="checkbox" id="editor-corrigir-inventario">
                                Corrigir também o custo desta entrada de inventário
                            </label>
                            <small>Use somente para corrigir um valor histórico errado. O custo informado será preservado nos recálculos futuros.</small>
                        </div>
                        <div id="editor-total-wrap">
                            <label>Custo total da entrada</label>
                            <input class="editor-input" id="editor-custo-total" type="number" min="0" step="any">
                        </div>
                        <div id="editor-unitario-wrap">
                            <label>Valor unitário da entrada</label>
                            <input class="editor-input" id="editor-valor-unitario" type="number" min="0" step="any">
                        </div>
                        <div id="editor-icms-wrap">
                            <label>ICMS total</label>
                            <input class="editor-input" id="editor-icms" type="number" min="0" step="0.01">
                        </div>
                        <div id="editor-ipi-wrap">
                            <label>IPI total</label>
                            <input class="editor-input" id="editor-ipi" type="number" min="0" step="0.01">
                        </div>
                        <div id="editor-frete-wrap">
                            <label>Frete total</label>
                            <input class="editor-input" id="editor-frete" type="number" min="0" step="0.01">
                        </div>
                        <div id="editor-nf-wrap">
                            <label>Nº NF</label>
                            <input class="editor-input" id="editor-nf" type="text">
                        </div>
                        <div id="editor-requisitante-wrap">
                            <label>Requisitante</label>
                            <input class="editor-input" id="editor-requisitante" type="text">
                        </div>
                        <div id="editor-obra-wrap">
                            <label>Obra</label>
                            <select class="editor-input" id="editor-obra"></select>
                        </div>
                        <div class="editor-full">
                            <label>Observação</label>
                            <input class="editor-input" id="editor-observacao" type="text">
                        </div>
                    </div>
                    <div class="editor-actions">
                        <button type="button" class="editor-btn editor-excluir" id="editor-mov-excluir">Apagar movimentação</button>
                        <button type="button" class="editor-btn editor-cancelar" data-editor-fechar>Cancelar</button>
                        <button type="submit" class="editor-btn editor-salvar" id="editor-mov-salvar">Salvar e recalcular tudo</button>
                    </div>
                </form>
            </div>
        </div>
    `;
    document.body.appendChild(modal);

    modal.querySelectorAll('[data-editor-fechar]').forEach(el => el.addEventListener('click', fecharModal));
    modal.addEventListener('click', event => {
        if (event.target === modal) fecharModal();
    });
    modal.querySelector('#editor-mov-form').addEventListener('submit', salvarEdicao);
    modal.querySelector('#editor-mov-excluir').addEventListener('click', excluirMovimentacaoAtual);

    const total = modal.querySelector('#editor-custo-total');
    const unitario = modal.querySelector('#editor-valor-unitario');
    const qtdEstoque = modal.querySelector('#editor-quantidade');
    const qtdCompra = modal.querySelector('#editor-quantidade-compra');
    const icms = modal.querySelector('#editor-icms');
    const ipi = modal.querySelector('#editor-ipi');
    const frete = modal.querySelector('#editor-frete');

    const recalcularTotal = () => {
        if (!movimentoAtual || movimentoAtual.tipo !== 'entrada') return;
        const qtd = numeroPositivo(qtdCompra.value);
        const valor = numero(unitario.value);
        const adicionais = numero(icms.value) + numero(ipi.value) + numero(frete.value);
        total.value = String(Math.max(0, qtd * valor + adicionais));
    };
    const recalcularUnitario = () => {
        if (!movimentoAtual || movimentoAtual.tipo !== 'entrada') return;
        const qtd = numeroPositivo(qtdCompra.value);
        if (qtd <= 0) return;
        const adicionais = numero(icms.value) + numero(ipi.value) + numero(frete.value);
        unitario.value = String(Math.max(0, (numero(total.value) - adicionais) / qtd));
    };

    [unitario, qtdCompra, icms, ipi, frete].forEach(el => el.addEventListener('input', recalcularTotal));

    // Em uma entrada sem conversão histórica real, existe uma única quantidade.
    // Ao corrigir a quantidade no estoque, mantém quantidade_compra idêntica e
    // recalcula apenas o custo pelos valores digitados — nunca por regra de conversão.
    qtdEstoque.addEventListener('input', () => {
        if (!movimentoAtual || movimentoAtual.tipo !== 'entrada') return;
        if (modal.dataset.conversaoReal === '1') return;
        qtdCompra.value = qtdEstoque.value;
        recalcularTotal();
    });

    total.addEventListener('input', recalcularUnitario);
    modal.querySelector('#editor-corrigir-inventario').addEventListener('change', () => {
        if (movimentoAtual) configurarCamposPorTipo(movimentoAtual);
    });

    return modal;
}

function fecharModal() {
    if (modal) modal.style.display = 'none';
    movimentoAtual = null;
    produtoAtual = null;
}

function mostrarMensagem(msg, tipo = 'aviso') {
    const box = garantirModal().querySelector('#editor-mov-mensagem');
    box.innerHTML = msg ? `<div class="${tipo === 'ok' ? 'editor-ok' : 'editor-aviso'}">${escapeHtml(msg)}</div>` : '';
}

function preencherSubtipos(mov) {
    const select = modal.querySelector('#editor-subtipo');
    select.innerHTML = '';
    const mapa = mov.tipo === 'entrada' ? cache.tiposEntrada : cache.tiposSaida;

    if (mov.tipo === 'reserva' || mov.tipo === 'reserva_cancelada') {
        const atual = cache.tiposSaida[mov.tipo_saidaId];
        const option = document.createElement('option');
        option.value = mov.tipo_saidaId || '';
        option.textContent = atual?.nome || 'Reserva';
        select.appendChild(option);
        select.disabled = true;
        return;
    }

    Object.values(mapa)
        .sort((a, b) => texto(a.nome).localeCompare(texto(b.nome), 'pt-BR'))
        .forEach(item => {
            const option = document.createElement('option');
            option.value = item.id;
            option.textContent = item.nome || item.id;
            select.appendChild(option);
        });
    select.value = mov.tipo === 'entrada' ? (mov.tipo_entradaId || '') : (mov.tipo_saidaId || '');
    select.disabled = mov.tipo === 'entrada' && entradaEhInventario(mov);
    // Não trocar uma compra por inventário nesta correção: são regras contábeis distintas.
    if (mov.tipo === 'entrada' && !entradaEhInventario(mov)) {
        for (const option of select.options) {
            if (normalizarTexto(cache.tiposEntrada[option.value]?.nome) === 'inventario') option.disabled = true;
        }
    }
}

function localKey(localId, locacao) {
    return `${localId || ''}|||${locacao ?? ''}`;
}

function parseLocalKey(valor) {
    if (valor === '__GERAL__') return { tipo: 'geral', localId: '', locacao: '' };
    const [localId = '', locacao = ''] = String(valor || '').split('|||');
    return { tipo: 'locacao', localId, locacao };
}

function resolverLocalMovimento(produto, mov) {
    const locacoes = Array.isArray(produto?.locacoes) ? produto.locacoes : [];
    const locacaoMov = mov?.locacao ?? '';
    const localIdMov = mov?.localId || '';

    if (localIdMov) {
        const exato = locacoes.find(l => l.localId === localIdMov && (l.locacao ?? '') === locacaoMov);
        if (exato) return { tipo: 'locacao', localId: exato.localId || '', locacao: exato.locacao ?? '', ambiguo: false };
    }

    const candidatos = locacoes.filter(l => (l.locacao ?? '') === locacaoMov);
    if (candidatos.length === 1) {
        return { tipo: 'locacao', localId: candidatos[0].localId || '', locacao: candidatos[0].locacao ?? '', ambiguo: false };
    }
    if (candidatos.length > 1) {
        return { tipo: 'locacao', localId: '', locacao: locacaoMov, ambiguo: true };
    }
    if (!locacoes.length || mov?.locacao === undefined || mov?.locacao === null) {
        return { tipo: 'geral', localId: '', locacao: '', ambiguo: false };
    }
    return { tipo: 'locacao', localId: '', locacao: locacaoMov, ambiguo: true };
}

function preencherLocacoes(produto, mov) {
    const select = modal.querySelector('#editor-locacao');
    select.innerHTML = '';
    const locacoes = Array.isArray(produto?.locacoes) ? produto.locacoes : [];
    const atual = resolverLocalMovimento(produto, mov);

    if (!locacoes.length) {
        const opt = document.createElement('option');
        opt.value = '__GERAL__';
        opt.textContent = 'Estoque geral (sem locação)';
        select.appendChild(opt);
        select.value = '__GERAL__';
        return atual;
    }

    locacoes.forEach(loc => {
        const opt = document.createElement('option');
        opt.value = localKey(loc.localId || '', loc.locacao ?? '');
        const nomeLocal = cache.locais[loc.localId]?.nome || loc.localId || 'Local';
        const endereco = loc.locacao ? loc.locacao : '(sem endereçamento)';
        opt.textContent = `${nomeLocal} — ${endereco} — estoque atual: ${numero(loc.estoque).toLocaleString('pt-BR')}`;
        select.appendChild(opt);
    });

    if (!atual.ambiguo) {
        select.value = localKey(atual.localId, atual.locacao);
    } else {
        const opt = document.createElement('option');
        opt.value = '';
        opt.textContent = 'Selecione a locação correta para este histórico';
        opt.selected = true;
        opt.disabled = true;
        select.prepend(opt);
    }
    return atual;
}

function preencherObras(mov) {
    const select = modal.querySelector('#editor-obra');
    select.innerHTML = '<option value="">Sem obra</option>';
    Object.values(cache.obras)
        .sort((a, b) => texto(a.nome).localeCompare(texto(b.nome), 'pt-BR'))
        .forEach(obra => {
            const opt = document.createElement('option');
            opt.value = obra.id;
            opt.textContent = obra.nome || obra.id;
            select.appendChild(opt);
        });
    select.value = mov.obraId || '';
}

function entradaEhInventario(movOuDados) {
    const id = movOuDados?.tipo_entradaId;
    const tipo = cache.tiposEntrada[id];
    return movOuDados?.ajuste_inventario === true ||
        movOuDados?.preserva_custo_medio === true ||
        normalizarTexto(tipo?.nome) === 'inventario';
}

function efeitoEstoque(mov) {
    if (!mov) return 0;
    if (mov.tipo === 'entrada') {
        return cache.tiposEntrada[mov.tipo_entradaId]?.movimenta_estoque === true ? 1 : 0;
    }
    if (mov.tipo === 'saida') {
        if (mov.reserva_confirmada === true) return -1;
        return cache.tiposSaida[mov.tipo_saidaId]?.movimenta_estoque === true ? -1 : 0;
    }
    return 0;
}

function configurarCamposPorTipo(mov) {
    const entrada = mov.tipo === 'entrada';
    const saidaOuReserva = ['saida', 'reserva', 'reserva_cancelada'].includes(mov.tipo);
    const inventario = entrada && entradaEhInventario(mov);
    const manual = inventario && modal.querySelector('#editor-corrigir-inventario').checked;
    modal.querySelector('#editor-corrigir-inventario-wrap').style.display = inventario ? '' : 'none';
    const conversaoReal = entrada && movimentoTemConversaoReal(mov, produtoAtual);

    modal.dataset.conversaoReal = conversaoReal ? '1' : '0';

    modal.querySelector('#editor-qtd-compra-wrap').style.display = entrada && conversaoReal ? '' : 'none';
    ['editor-total-wrap','editor-unitario-wrap','editor-icms-wrap','editor-ipi-wrap','editor-frete-wrap','editor-nf-wrap']
        .forEach(id => modal.querySelector(`#${id}`).style.display = entrada ? '' : 'none');
    ['editor-requisitante-wrap','editor-obra-wrap']
        .forEach(id => modal.querySelector(`#${id}`).style.display = saidaOuReserva ? '' : 'none');

    const qtdCompra = modal.querySelector('#editor-quantidade-compra');
    const total = modal.querySelector('#editor-custo-total');
    const unit = modal.querySelector('#editor-valor-unitario');
    const icms = modal.querySelector('#editor-icms');
    const ipi = modal.querySelector('#editor-ipi');
    const frete = modal.querySelector('#editor-frete');

    qtdCompra.disabled = entrada && !conversaoReal;
    [total, unit, icms, ipi, frete].forEach(el => el.disabled = inventario && !manual);
    if (inventario) {
        const regra = cache.conversoes[produtoAtual?.conversaoId];
        const compra = numeroPositivo(regra?.qtd_compra);
        const padrao = numeroPositivo(regra?.qtd_padrao);
        const dica = compra && padrao && regra.medida_compra && regra.medida_padrao
            ? ` Conversão cadastrada: ${compra} ${regra.medida_compra} = ${padrao} ${regra.medida_padrao}. Informe a quantidade na unidade do estoque.` : '';
        mostrarMensagem((manual
            ? 'Correção financeira ativada. Informe o custo total correto ou o valor unitário na unidade do estoque. A cadeia de custos será recalculada.'
            : 'Inventário: o custo é herdado do histórico. Para corrigir um custo errado, ative a opção de correção financeira.') + dica);
    } else if (entrada && conversaoReal) {
        mostrarMensagem('Esta movimentação já possui uma conversão real registrada. O editor preserva as quantidades históricas informadas e não executa novamente nenhuma fórmula de conversão.');
    } else if (entrada) {
        mostrarMensagem('Esta entrada não possui conversão. Ao editar a quantidade, a quantidade de compra será mantida igual à quantidade no estoque para preservar histórico, custos e consultas.');
    } else {
        mostrarMensagem('O tipo principal e o produto não podem ser trocados por segurança. Quantidade, subtipo, locação, obra e observações são reconciliados com as telas dependentes.');
    }
}

async function abrirEditor(mov) {
    await carregarCache(true);
    garantirModal();

    const movSnap = await getDoc(doc(db, 'movimentacoes', mov.id));
    if (!movSnap.exists()) throw new Error('A movimentação não existe mais.');
    movimentoAtual = { id: movSnap.id, ...movSnap.data() };

    if (movimentoAtual.tipo === 'transferencia') {
        throw new Error('Transferências agrupadas não são editadas por este modal, porque possuem origem/destinos encadeados. Corrigir uma transferência isoladamente poderia desbalancear o estoque.');
    }

    produtoAtual = cache.produtos[movimentoAtual.productId];
    if (!produtoAtual) throw new Error('Produto da movimentação não encontrado.');

    modal.querySelector('#editor-produto').value = `${produtoAtual.codigo || ''} - ${produtoAtual.descricao || ''}`;
    modal.querySelector('#editor-tipo').value = tipoVisual(movimentoAtual.tipo);
    modal.querySelector('#editor-corrigir-inventario').checked = movimentoAtual.custo_inventario_corrigido_manualmente === true;
    modal.querySelector('#editor-quantidade-label').textContent = `Quantidade no estoque (${produtoAtual.un || 'UN'})`;
    const quantidadeAtual = numeroPositivo(movimentoAtual.quantidade);
    const conversaoReal = movimentoTemConversaoReal(movimentoAtual, produtoAtual);
    modal.querySelector('#editor-quantidade').value = quantidadeAtual || '';
    modal.querySelector('#editor-quantidade-compra').value = conversaoReal
        ? (numeroPositivo(movimentoAtual.quantidade_compra) || quantidadeAtual || '')
        : (quantidadeAtual || '');
    modal.querySelector('#editor-valor-unitario').value = numero(movimentoAtual.valor_unitario) || 0;
    modal.querySelector('#editor-icms').value = numero(movimentoAtual.icms) || 0;
    modal.querySelector('#editor-ipi').value = numero(movimentoAtual.ipi) || 0;
    modal.querySelector('#editor-frete').value = numero(movimentoAtual.frete) || 0;
    const qtdCompra = numeroPositivo(movimentoAtual.quantidade_compra) || numeroPositivo(movimentoAtual.quantidade);
    const custoTotalSalvo = numeroPositivo(movimentoAtual.custo_total_entrada);
    const custoCalculado = qtdCompra * numero(movimentoAtual.valor_unitario) + numero(movimentoAtual.icms) + numero(movimentoAtual.ipi) + numero(movimentoAtual.frete);
    modal.querySelector('#editor-custo-total').value = String(custoTotalSalvo || custoCalculado || 0);
    modal.querySelector('#editor-nf').value = movimentoAtual.nf || '';
    modal.querySelector('#editor-requisitante').value = movimentoAtual.requisitante || '';
    modal.querySelector('#editor-observacao').value = movimentoAtual.observacao || '';

    preencherSubtipos(movimentoAtual);
    const localAtual = preencherLocacoes(produtoAtual, movimentoAtual);
    preencherObras(movimentoAtual);
    configurarCamposPorTipo(movimentoAtual);

    const botaoExcluir = modal.querySelector('#editor-mov-excluir');
    const botaoSalvar = modal.querySelector('#editor-mov-salvar');
    botaoExcluir.disabled = false;
    botaoExcluir.textContent = 'Apagar movimentação';
    botaoSalvar.disabled = false;
    botaoSalvar.textContent = 'Salvar e recalcular tudo';

    const resumo = modal.querySelector('#editor-mov-resumo');
    resumo.innerHTML = `<strong>${escapeHtml(formatarDataMovimento(movimentoAtual))}</strong><br>${escapeHtml(tipoVisual(movimentoAtual.tipo))} · ID ${escapeHtml(movimentoAtual.id)}${localAtual.ambiguo ? '<br><span style="color:#b45309">A locação histórica é ambígua; selecione a correta antes de alterar quantidade ou locação.</span>' : ''}`;

    modal.style.display = 'block';
}

function localizarProdutoPorCodigo(codigo) {
    const alvo = texto(codigo).toLowerCase();
    return Object.values(cache.produtos).find(p => texto(p.codigo).toLowerCase() === alvo) || null;
}

function campoTexto(row, indice) {
    return texto(row.cells?.[indice]?.textContent);
}

async function identificarMovimentoDaLinha(row) {
    await carregarCache();
    const codigo = campoTexto(row, 3);
    const produto = localizarProdutoPorCodigo(codigo);
    if (!produto) throw new Error(`Produto ${codigo || '(sem código)'} não encontrado.`);

    const snap = await getDocs(query(collection(db, 'movimentacoes'), where('productId', '==', produto.id)));
    const movimentos = snap.docs.map(item => ({ id: item.id, ...item.data() }));
    const tipoLinha = campoTexto(row, 1).toUpperCase();
    const dataLinha = campoTexto(row, 0);
    const nfLinha = campoTexto(row, 7);
    const reqLinha = campoTexto(row, 15);
    const obraLinha = campoTexto(row, 16);
    const obsLinha = campoTexto(row, 17);

    let candidatos = movimentos.filter(m => tipoVisual(m.tipo) === tipoLinha && formatarDataMovimento(m) === dataLinha);
    if (!candidatos.length) {
        candidatos = movimentos.filter(m => tipoVisual(m.tipo) === tipoLinha);
    }

    const refinar = (lista, predicado) => {
        const filtrados = lista.filter(predicado);
        return filtrados.length ? filtrados : lista;
    };

    if (nfLinha && nfLinha !== '-') candidatos = refinar(candidatos, m => texto(m.nf) === nfLinha);
    if (reqLinha && reqLinha !== '-') candidatos = refinar(candidatos, m => texto(m.requisitante) === reqLinha);
    if (obraLinha && obraLinha !== '-') candidatos = refinar(candidatos, m => texto(cache.obras[m.obraId]?.nome) === obraLinha);
    if (obsLinha && obsLinha !== '-') candidatos = refinar(candidatos, m => texto(m.observacao) === obsLinha);

    if (candidatos.length === 1) return candidatos[0];
    if (!candidatos.length) throw new Error('Não foi possível localizar a movimentação correspondente a esta linha.');

    const qtdTexto = campoTexto(row, 6);
    const qtdNumeros = qtdTexto.match(/[\d.,]+/g) || [];
    const qtdPrimeira = numero(qtdNumeros[0]);
    if (qtdPrimeira > 0) {
        const porQtd = candidatos.filter(m => quaseIgual(m.quantidade_compra || m.quantidade, qtdPrimeira, 1e-3));
        if (porQtd.length === 1) return porQtd[0];
    }

    throw new Error(`Foram encontradas ${candidatos.length} movimentações muito parecidas. Refine os filtros (por NF, data ou observação) e clique novamente.`);
}

function aplicarDeltaEstoque(produtoData, local, delta) {
    if (Math.abs(delta) <= EPSILON) return;

    if (local.tipo === 'geral') {
        const atual = numero(produtoData.estoque);
        const novo = atual + delta;
        if (novo < -EPSILON) throw new Error(`A correção deixaria o estoque geral negativo (${novo.toFixed(3)}). Ajuste a quantidade/locação antes de salvar.`);
        produtoData.estoque = Math.max(0, novo);
        return;
    }

    const locacoes = Array.isArray(produtoData.locacoes) ? produtoData.locacoes : [];
    let indice = -1;
    if (local.localId) {
        indice = locacoes.findIndex(l => l.localId === local.localId && (l.locacao ?? '') === (local.locacao ?? ''));
    }
    if (indice === -1) {
        const candidatos = locacoes
            .map((l, i) => ({ l, i }))
            .filter(item => (item.l.locacao ?? '') === (local.locacao ?? ''));
        if (candidatos.length === 1) indice = candidatos[0].i;
    }
    if (indice === -1) throw new Error(`Não foi possível reconciliar a locação "${local.locacao || '(vazia)'}" no cadastro atual do produto.`);

    const atual = numero(locacoes[indice].estoque);
    const novo = atual + delta;
    if (novo < -EPSILON) throw new Error(`A correção deixaria a locação ${local.locacao || '(sem endereçamento)'} com estoque negativo (${novo.toFixed(3)}).`);
    locacoes[indice].estoque = Math.max(0, novo);
    produtoData.locacoes = locacoes;
}

function snapshotEdicao(mov) {
    return {
        tipo: mov.tipo || '',
        tipo_entradaId: mov.tipo_entradaId || '',
        tipo_saidaId: mov.tipo_saidaId || '',
        productId: mov.productId || '',
        locacao: mov.locacao ?? '',
        localId: mov.localId || '',
        quantidade: numero(mov.quantidade),
        quantidade_compra: numero(mov.quantidade_compra),
        valor_unitario: numero(mov.valor_unitario),
        icms: numero(mov.icms),
        ipi: numero(mov.ipi),
        frete: numero(mov.frete),
        custo_total_entrada: numero(mov.custo_total_entrada),
        custo_inventario_corrigido_manualmente: mov.custo_inventario_corrigido_manualmente === true,
        valorMedioHistorico: numero(mov.valorMedioHistorico),
        custoTotal: numero(mov.custoTotal),
        nf: mov.nf || '',
        requisitante: mov.requisitante || '',
        obraId: mov.obraId || '',
        observacao: mov.observacao || ''
    };
}

function camposDoFormulario(mov) {
    const quantidade = numeroPositivo(modal.querySelector('#editor-quantidade').value);
    if (quantidade <= 0) throw new Error('A quantidade precisa ser maior que zero.');

    const selecionado = parseLocalKey(modal.querySelector('#editor-locacao').value);
    if (!modal.querySelector('#editor-locacao').value) throw new Error('Selecione a locação correta.');

    if (mov.tipo === 'entrada') {
        const produtoMov = cache.produtos[mov.productId] || produtoAtual || {};
        const conversaoReal = movimentoTemConversaoReal(mov, produtoMov);
        const quantidadeCompra = conversaoReal
            ? (numeroPositivo(modal.querySelector('#editor-quantidade-compra').value) || numeroPositivo(mov.quantidade_compra) || quantidade)
            : quantidade;
        const icms = numero(modal.querySelector('#editor-icms').value);
        const ipi = numero(modal.querySelector('#editor-ipi').value);
        const frete = numero(modal.querySelector('#editor-frete').value);
        const custoTotal = numero(modal.querySelector('#editor-custo-total').value);
        const inventario = entradaEhInventario(mov);
        const manual = inventario && modal.querySelector('#editor-corrigir-inventario').checked;
        const valorUnitario = inventario && !manual ? numero(mov.valor_unitario) : numero(modal.querySelector('#editor-valor-unitario').value);
        if (manual && (!(custoTotal > 0) || valorUnitario < 0 || icms < 0 || ipi < 0 || frete < 0 ||
            Math.abs(custoTotal - (quantidade * valorUnitario + icms + ipi + frete)) > 0.005)) {
            throw new Error('Informe um custo total positivo e coerente com a quantidade, valor unitário, impostos e frete.');
        }
        if (custoTotal < 0) throw new Error('O custo total não pode ser negativo.');
        return {
            quantidade,
            quantidade_compra: quantidadeCompra,
            tipo_entradaId: modal.querySelector('#editor-subtipo').value,
            locacao: selecionado.locacao,
            localId: selecionado.localId,
            valor_unitario: valorUnitario,
            icms,
            ipi,
            frete,
            custo_total_entrada: inventario && !manual ? numero(mov.custo_total_entrada) : custoTotal,
            ...(inventario ? {
                custo_inventario_corrigido_manualmente: manual,
                preserva_custo_medio: !manual,
                ajuste_inventario: true,
                ...(manual ? { valorMedioHistorico: custoTotal / quantidade } : {})
            } : {}),
            nf: modal.querySelector('#editor-nf').value.trim(),
            observacao: modal.querySelector('#editor-observacao').value.trim()
        };
    }

    return {
        quantidade,
        tipo_saidaId: modal.querySelector('#editor-subtipo').value || mov.tipo_saidaId || '',
        locacao: selecionado.locacao,
        localId: selecionado.localId,
        requisitante: modal.querySelector('#editor-requisitante').value.trim(),
        obraId: modal.querySelector('#editor-obra').value,
        observacao: modal.querySelector('#editor-observacao').value.trim()
    };
}

function planejarCadeiaProduto(produto, movimentos, desdeMovimentoId = null) {
    const calculo = calcularCustoMedioMovel(movimentos, {
        idsInventarioEntrada: obterIdsInventario(cache.tiposEntrada),
        idsInventarioSaida: obterIdsInventario(cache.tiposSaida),
        reconciliarHistorico: true, desdeMovimentoId
    });
    const porId = new Map(movimentos.map(m => [m.id, m]));
    const correcoes = calculo.correcoesMovimentos.filter(({id, dados}) => {
        const anterior = porId.get(id);
        return anterior && Object.entries(dados).some(([campo, valor]) =>
            campo !== 'custoRecalculadoPorEdicao' && anterior[campo] !== valor);
    });
    return { custoFinal: calculo.custoMedio || calculo.ultimoCustoMedioValido || numeroPositivo(produto.valorMedio), correcoes, alertas: calculo.alertas };
}

async function reconciliarEdicao(movId, novosDados) {
    const movRef = doc(db, 'movimentacoes', movId);
    const resultado = await runTransaction(db, async transaction => {
        const movSnap = await transaction.get(movRef);
        if (!movSnap.exists()) throw new Error('A movimentação foi removida por outro usuário.');
        const atual = { id: movSnap.id, ...movSnap.data() };
        if (atual.tipo === 'transferencia') throw new Error('Transferências não podem ser editadas por este modal.');
        if (atual.productId !== movimentoAtual.productId || atual.tipo !== movimentoAtual.tipo) {
            throw new Error('A movimentação foi alterada por outro usuário. Reabra o editor e tente novamente.');
        }

        const productId = atual.productId;
        if (JSON.stringify(snapshotEdicao(atual)) !== JSON.stringify(snapshotEdicao(movimentoAtual))) {
            throw new Error('A movimentação mudou desde a abertura. Reabra o editor.');
        }
        const productRef = doc(db, 'produtos', productId);
        const productSnap = await transaction.get(productRef);
        if (!productSnap.exists()) throw new Error('Produto não encontrado.');
        const historicoSnap = await getDocs(query(collection(db, 'movimentacoes'), where('productId', '==', productId)));
        const historico = await Promise.all(historicoSnap.docs.filter(d => d.id !== movId).map(d => transaction.get(d.ref)));
        const movimentos = historico.filter(d => d.exists()).map(d => ({ id: d.id, ...d.data() }));
        const productData = { ...productSnap.data() };
        if (Array.isArray(productData.locacoes)) {
            productData.locacoes = productData.locacoes.map(l => ({ ...l }));
        }

        // O editor corrige os valores armazenados; ele nunca reaplica conversão.
        // Se a movimentação original não representa uma conversão real já registrada,
        // quantidade e quantidade_compra devem permanecer iguais.
        const dadosEfetivos = { ...novosDados };
        const conversaoRealOriginal = movimentoTemConversaoReal(atual, productData);
        if (atual.tipo === 'entrada' && !conversaoRealOriginal) {
            dadosEfetivos.quantidade_compra = numeroPositivo(dadosEfetivos.quantidade);
            dadosEfetivos.un_compra = productData.un || atual.un_compra || '';
        }

        const antigoLocal = resolverLocalMovimento(productData, atual);
        const novoLocal = dadosEfetivos.localId || dadosEfetivos.locacao !== undefined
            ? { tipo: Array.isArray(productData.locacoes) && productData.locacoes.length ? 'locacao' : 'geral', localId: dadosEfetivos.localId || '', locacao: dadosEfetivos.locacao ?? '' }
            : antigoLocal;

        const movNovo = { ...atual, ...dadosEfetivos };
        const efeitoAntigo = efeitoEstoque(atual);
        const efeitoNovo = efeitoEstoque(movNovo);
        const qtdAntiga = numeroPositivo(atual.quantidade);
        const qtdNova = numeroPositivo(dadosEfetivos.quantidade);
        const mexeEstoque = efeitoAntigo !== 0 || efeitoNovo !== 0;
        const localMudou = antigoLocal.tipo !== novoLocal.tipo || antigoLocal.localId !== novoLocal.localId || antigoLocal.locacao !== novoLocal.locacao;
        const qtdMudou = Math.abs(qtdAntiga - qtdNova) > EPSILON;
        const efeitoMudou = efeitoAntigo !== efeitoNovo;

        if (mexeEstoque && (qtdMudou || localMudou || efeitoMudou) && antigoLocal.ambiguo) {
            throw new Error('A locação original desta movimentação é ambígua no cadastro atual. Não é seguro alterar quantidade, subtipo ou locação sem identificar a origem exata.');
        }

        if (mexeEstoque && (qtdMudou || localMudou || efeitoMudou)) {
            if (!localMudou) aplicarDeltaEstoque(productData, antigoLocal, efeitoNovo * qtdNova - efeitoAntigo * qtdAntiga);
            else {
                aplicarDeltaEstoque(productData, antigoLocal, -efeitoAntigo * qtdAntiga);
                aplicarDeltaEstoque(productData, novoLocal, efeitoNovo * qtdNova);
            }
        }

        const plano = planejarCadeiaProduto(productData, [...movimentos, movNovo], movId);
        const alertasAnteriores = new Set(planejarCadeiaProduto(productData, [...movimentos, atual], movId).alertas
            .map(a => a.tipo + ':' + a.movimentoId));
        if (plano.alertas.some(a => !alertasAnteriores.has(a.tipo + ':' + a.movimentoId))) {
            throw new Error('A correção criaria uma inconsistência no histórico de estoque ou custo. Confira a quantidade e os movimentos anteriores.');
        }
        if (plano.correcoes.length > 450) throw new Error('Histórico muito extenso para uma correção atômica. Nenhuma alteração foi gravada.');
        const correcaoAlvo = plano.correcoes.find(c => c.id === movId);
        if (correcaoAlvo) Object.assign(dadosEfetivos, correcaoAlvo.dados);
        const updateProduto = { valorMedio: plano.custoFinal, custoMedioRecalculadoEm: new Date().toISOString(), custoMedioRecalculadoPorEdicao: true };
        if (Array.isArray(productData.locacoes)) updateProduto.locacoes = productData.locacoes;
        if (productData.estoque !== undefined) updateProduto.estoque = productData.estoque;
        transaction.update(productRef, updateProduto);
        for (const correcao of plano.correcoes) {
            if (correcao.id !== movId) transaction.update(doc(db, 'movimentacoes', correcao.id), correcao.dados);
        }
        const antes = snapshotEdicao(atual);
        const depoisPrevisto = snapshotEdicao({ ...atual, ...dadosEfetivos });
        transaction.update(movRef, {
            ...dadosEfetivos,
            editadoEm: serverTimestamp(),
            editadoPorEditorIntegrado: true
        });

        const auditoriaRef = doc(collection(db, 'movimentacoes_edicoes'));
        transaction.set(auditoriaRef, {
            movimentacaoId: movId,
            productId,
            data: serverTimestamp(),
            antes,
            depois: depoisPrevisto
        });
        return { custoFinal: plano.custoFinal, movimentosRecalculados: plano.correcoes.length };
    });

    return resultado;
}


async function reconciliarExclusao(movId) {
    const movRef = doc(db, 'movimentacoes', movId);
    let productId = null;

    await runTransaction(db, async transaction => {
        const movSnap = await transaction.get(movRef);
        if (!movSnap.exists()) throw new Error('A movimentação já foi removida por outro usuário.');

        const atual = { id: movSnap.id, ...movSnap.data() };
        if (atual.tipo === 'transferencia') {
            throw new Error('Transferências não podem ser apagadas por este editor porque o registro atual não guarda origem e destinos de forma estruturada o suficiente para uma reversão segura.');
        }
        if (!movimentoAtual || atual.productId !== movimentoAtual.productId || atual.tipo !== movimentoAtual.tipo) {
            throw new Error('A movimentação foi alterada por outro usuário. Feche e abra novamente antes de apagar.');
        }

        productId = atual.productId;
        const productRef = doc(db, 'produtos', productId);
        const productSnap = await transaction.get(productRef);
        if (!productSnap.exists()) throw new Error('Produto da movimentação não encontrado.');

        const productData = { ...productSnap.data() };
        if (Array.isArray(productData.locacoes)) {
            productData.locacoes = productData.locacoes.map(l => ({ ...l }));
        }

        const efeito = efeitoEstoque(atual);
        const quantidade = numeroPositivo(atual.quantidade);
        const local = resolverLocalMovimento(productData, atual);

        if (efeito !== 0 && local.ambiguo) {
            throw new Error('A locação histórica desta movimentação é ambígua no cadastro atual. Não é seguro apagar sem identificar exatamente de qual local o estoque deve ser devolvido ou retirado.');
        }

        if (efeito !== 0 && quantidade > 0) {
            // Apagar precisa desfazer exatamente o efeito que a movimentação teve:
            // entrada (+) vira retirada; saída (-) vira devolução.
            aplicarDeltaEstoque(productData, local, -efeito * quantidade);

            const updateProduto = {};
            if (Array.isArray(productData.locacoes)) updateProduto.locacoes = productData.locacoes;
            if (productData.estoque !== undefined) updateProduto.estoque = productData.estoque;
            transaction.update(productRef, updateProduto);
        }

        // Mantém uma trilha fora da coleção principal. As telas do sistema continuam
        // lendo somente "movimentacoes", portanto a exclusão não deixa registros
        // fantasmas em Consultas, Obras ou Reservas.
        const auditoriaRef = doc(collection(db, 'movimentacoes_edicoes'));
        transaction.set(auditoriaRef, {
            acao: 'exclusao',
            movimentacaoId: movId,
            productId,
            data: serverTimestamp(),
            antes: snapshotEdicao(atual),
            antesCompleto: movSnap.data(),
            depois: null,
            efeitoEstoqueRevertido: efeito !== 0,
            quantidadeRevertida: efeito !== 0 ? quantidade : 0,
            exclusaoPeloEditorIntegrado: true
        });

        transaction.delete(movRef);
    });

    return productId;
}

async function excluirMovimentacaoAtual() {
    if (!movimentoAtual || !modal) return;

    if (movimentoAtual.tipo === 'transferencia') {
        mostrarMensagem('Transferências não podem ser apagadas por este editor porque a reversão segura exige origem e destinos estruturados.');
        return;
    }

    const produto = produtoAtual || cache.produtos[movimentoAtual.productId] || {};
    const descricao = [produto.codigo, produto.descricao].filter(Boolean).join(' - ') || movimentoAtual.productId;
    const quantidade = numeroPositivo(movimentoAtual.quantidade).toLocaleString('pt-BR');
    const confirmado = window.confirm(
        'APAGAR ESTA MOVIMENTAÇÃO?\n\n' +
        `${tipoVisual(movimentoAtual.tipo)} | ${descricao}\nQuantidade: ${quantidade}\nData: ${formatarDataMovimento(movimentoAtual)}\n\n` +
        'O sistema vai desfazer o efeito no estoque, remover a movimentação das consultas/obras/reservas e recalcular o custo médio, valor médio e custos históricos dependentes.\n\n' +
        'Esta ação não pode ser desfeita pela tela.'
    );
    if (!confirmado) return;

    const botaoExcluir = modal.querySelector('#editor-mov-excluir');
    const botaoSalvar = modal.querySelector('#editor-mov-salvar');
    botaoExcluir.disabled = true;
    botaoSalvar.disabled = true;
    botaoExcluir.textContent = 'Apagando e recalculando...';
    mostrarMensagem('Revertendo o efeito da movimentação no estoque e recalculando toda a cadeia de custos. Não feche esta janela.');

    let productIdExcluido = null;

    try {
        await carregarCache(true);
        produtoAtual = cache.produtos[movimentoAtual.productId] || produtoAtual;

        productIdExcluido = await reconciliarExclusao(movimentoAtual.id);

        let resultado;
        try {
            resultado = await recalcularCadeiaProduto(productIdExcluido);
        } catch (primeiroErro) {
            console.warn('[Editor de movimentação] Primeira tentativa de recálculo após exclusão falhou; tentando novamente.', primeiroErro);
            await carregarCache(true);
            resultado = await recalcularCadeiaProduto(productIdExcluido);
        }

        await carregarCache(true);
        mostrarMensagem(
            `Movimentação apagada com segurança. Estoque reconciliado e custo médio atual recalculado para ${resultado.custoFinal.toLocaleString('pt-BR', { minimumFractionDigits: 3, maximumFractionDigits: 3 })}. ${resultado.movimentosRecalculados} movimentação(ões) dependente(s) foi/foram atualizada(s).`,
            'ok'
        );
        botaoExcluir.textContent = 'Movimentação apagada';
        setTimeout(fecharModal, 1600);
    } catch (error) {
        console.error('[Editor de movimentação] Falha ao excluir:', error);

        if (productIdExcluido) {
            mostrarMensagem(
                'A movimentação já foi removida e o estoque foi revertido, mas o recálculo de custos não conseguiu terminar após duas tentativas. Abra novamente o histórico deste produto e faça uma edição para forçar o recálculo antes de continuar movimentando este item. Erro: ' + error.message
            );
            botaoExcluir.textContent = 'Movimentação apagada';
            botaoExcluir.disabled = true;
        } else {
            mostrarMensagem(`Não foi possível apagar a movimentação: ${error.message}`);
            botaoExcluir.textContent = 'Apagar movimentação';
            botaoExcluir.disabled = false;
            botaoSalvar.disabled = false;
        }
    }
}

async function recalcularCadeiaProduto(productId) {
    await carregarCache(true);
    const [produtoSnap, movimentosSnap] = await Promise.all([
        getDoc(doc(db, 'produtos', productId)),
        getDocs(query(collection(db, 'movimentacoes'), where('productId', '==', productId)))
    ]);
    if (!produtoSnap.exists()) throw new Error('Produto não encontrado durante o recálculo.');

    const produto = produtoSnap.data();
    const movimentos = movimentosSnap.docs.map(item => ({ id: item.id, ...item.data() }));
    movimentos.sort((a, b) => obterTimestampMillis(obterDataEfetivaMovimento(a)) - obterTimestampMillis(obterDataEfetivaMovimento(b)));

    const { custoFinal, correcoes } = planejarCadeiaProduto(produto, movimentos);

    for (let i = 0; i < correcoes.length; i += 400) {
        const lote = writeBatch(db);
        correcoes.slice(i, i + 400).forEach(item => {
            lote.update(doc(db, 'movimentacoes', item.id), item.dados);
        });
        await lote.commit();
    }

    const produtoBatch = writeBatch(db);
    produtoBatch.update(doc(db, 'produtos', productId), {
        valorMedio: custoFinal,
        custoMedioRecalculadoEm: new Date().toISOString(),
        custoMedioRecalculadoPorEdicao: true
    });
    await produtoBatch.commit();

    return { custoFinal, movimentosRecalculados: correcoes.length };
}

async function salvarEdicao(event) {
    event.preventDefault();
    if (!movimentoAtual) return;
    const botao = modal.querySelector('#editor-mov-salvar');
    botao.disabled = true;
    botao.textContent = 'Salvando e recalculando...';
    mostrarMensagem('Aplicando alteração e recalculando a cadeia de custos. Não feche esta janela.');

    try {
        await carregarCache(true);
        produtoAtual = cache.produtos[movimentoAtual.productId] || produtoAtual;
        const dados = camposDoFormulario(movimentoAtual);
        if (dados.custo_inventario_corrigido_manualmente === true &&
            !window.confirm('Confirmar a correção financeira deste inventário? O custo médio e os custos históricos dependentes serão recalculados.')) {
            botao.disabled = false;
            botao.textContent = 'Salvar e recalcular tudo';
            configurarCamposPorTipo(movimentoAtual);
            return;
        }
        const resultado = await reconciliarEdicao(movimentoAtual.id, dados);
        await carregarCache(true);
        mostrarMensagem(`Correção concluída. Custo médio atual: ${resultado.custoFinal.toLocaleString('pt-BR', { minimumFractionDigits: 3, maximumFractionDigits: 3 })}. ${resultado.movimentosRecalculados} movimentação(ões) dependente(s) foi/foram reconciliada(s).`, 'ok');
        botao.textContent = 'Concluído';
        setTimeout(fecharModal, 1400);
    } catch (error) {
        console.error('[Editor de movimentação] Falha:', error);
        mostrarMensagem(`Não foi possível concluir a edição: ${error.message}`);
        botao.disabled = false;
        botao.textContent = 'Salvar e recalcular tudo';
    }
}

function prepararTabela() {
    const tabela = document.getElementById('table-movimentacoes');
    if (!tabela) return false;
    const tbody = tabela.querySelector('tbody');
    if (!tbody || tbody.dataset.editorMovimentacaoLigado === '1') return true;

    tbody.dataset.editorMovimentacaoLigado = '1';
    tbody.addEventListener('click', async event => {
        const row = event.target.closest('tr');
        if (!row || !tbody.contains(row)) return;
        if (event.target.closest('button, a, input, select, textarea')) return;
        try {
            const mov = await identificarMovimentoDaLinha(row);
            await abrirEditor(mov);
        } catch (error) {
            console.error('[Editor de movimentação] Identificação:', error);
            alert(error.message);
        }
    });

    const marcar = () => {
        tbody.querySelectorAll('tr').forEach(row => {
            if (row.cells.length >= 10) {
                row.dataset.editavelMov = '1';
                row.title = 'Clique para editar esta movimentação';
            }
        });
    };
    marcar();
    new MutationObserver(marcar).observe(tbody, { childList: true });
    return true;
}

function iniciar() {
    instalarEstilo();
    if (prepararTabela()) return;
    const observer = new MutationObserver(() => {
        if (prepararTabela()) observer.disconnect();
    });
    observer.observe(document.documentElement, { childList: true, subtree: true });
    setTimeout(() => observer.disconnect(), 15000);
}

iniciar();
