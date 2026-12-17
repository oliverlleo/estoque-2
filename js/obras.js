import { db } from './firebase-config.js';
import { collection, getDocs, doc, updateDoc } from "https://www.gstatic.com/firebasejs/9.6.1/firebase-firestore.js";

const camposFinanceiros = [
    ['orcado', 'Orçado'],
    ['negociado', 'Negociado'],
    ['vendido', 'Vendido'],
    ['custo', 'Custo'],
    ['retrabalho', 'Retrabalho'],
    ['reaproveitamento', 'Reaproveitamento'],
    ['rt', 'RT'],
    ['despComercial', 'DespComercial'],
    ['tercerizado', 'Tercerizado']
];

const camposPorGrupo = new Set(['orcado', 'negociado', 'vendido']);
const camposValorDireto = new Set(['rt', 'despComercial', 'tercerizado']);

function interpretarDespesa(texto) {
    const valor = String(texto).trim();
    if (!valor) return 0;
    // Aceita valor com vírgula decimal, com ou sem separador de milhares.
    const formatoBR = /^(?:\d+|\d{1,3}(?:\.\d{3})+)(?:,\d{1,2})?$/;
    const formatoDecimal = /^\d+(?:\.\d{1,2})?$/;
    const numero = formatoBR.test(valor)
        ? Number(valor.replace(/\./g, '').replace(',', '.'))
        : formatoDecimal.test(valor) ? Number(valor) : NaN;
    return Number.isFinite(numero) && numero >= 0 ? numero : null;
}

function numeroFinanceiro(valor) {
    const numero = Number(valor);
    return Number.isFinite(numero) ? numero : 0;
}

function normalizarTipoSaida(nome) {
    return String(nome || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().trim();
}

function somarValores(valores) {
    return Object.values(valores || {}).reduce((total, valor) => total + numeroFinanceiro(valor), 0);
}

function calcularFinanceiroObras(obrasDocs, movimentosDocs, tiposSaidaDocs) {
    // Obras antigas sem o campo "ativa" continuam ativas.
    const obrasAtivas = obrasDocs.filter(obraDoc => obraDoc.data().ativa !== false);
    const tiposSaida = new Map(tiposSaidaDocs.map(doc => [doc.id, normalizarTipoSaida(doc.data().nome)]));
    const porObra = new Map(obrasAtivas.map(obraDoc => {
        const obra = obraDoc.data();
        return [obraDoc.id, {
            orcado: somarValores(obra.orcado),
            negociado: somarValores(obra.negociado),
            vendido: somarValores(obra.vendido),
            custo: 0, retrabalho: 0, reaproveitamento: 0,
            rt: numeroFinanceiro(obra.rt),
            despComercial: numeroFinanceiro(obra.despComercial),
            tercerizado: numeroFinanceiro(obra.tercerizado)
        }];
    }));

    for (const movDoc of movimentosDocs) {
        const mov = movDoc.data();
        if (mov.tipo !== 'saida' || !porObra.has(mov.obraId)) continue;
        const valores = porObra.get(mov.obraId);
        // Preserva o cálculo de custo já usado nesta página.
        const valor = numeroFinanceiro(mov.quantidade) * numeroFinanceiro(mov.valorMedioHistorico);
        valores.custo += valor;
        const tipo = tiposSaida.get(mov.tipo_saidaId) || '';
        if (/\bretrabalhos?\b/.test(tipo)) valores.retrabalho += valor;
        if (/\breaproveitamentos?\b/.test(tipo)) valores.reaproveitamento += valor;
    }

    const consolidado = Object.fromEntries(camposFinanceiros.map(([campo]) => [campo, 0]));
    for (const valores of porObra.values()) {
        for (const [campo] of camposFinanceiros) consolidado[campo] += valores[campo];
    }
    return { obrasAtivas, porObra, consolidado };
}

function calcularResultado(valores) {
    return valores.vendido - valores.custo - valores.retrabalho + valores.reaproveitamento
        - valores.rt - valores.despComercial - valores.tercerizado;
}

function calcularPercentualCusto(valores) {
    return valores.vendido === 0 ? null : valores.custo / valores.vendido;
}

const formatarMoeda = valor => valor.toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' });

function renderFinanceiro(valores, editavel = false) {
    const percentual = calcularPercentualCusto(valores);
    const percentualTexto = percentual === null ? 'N/D' : percentual.toLocaleString('pt-BR', {
        style: 'percent', minimumFractionDigits: 2, maximumFractionDigits: 2
    });
    return `
        <div class="obra-resultado">
            <span class="obra-resultado-label">Resultado</span>
            <div class="obra-resultado-valores">
                <span class="obra-custo">${formatarMoeda(calcularResultado(valores))}</span>
                <span class="obra-percentual" title="Custo dividido pelo vendido">(${percentualTexto})</span>
            </div>
        </div>
        ${camposFinanceiros.map(([campo, label]) => {
            const podeEditar = editavel && (camposPorGrupo.has(campo) || camposValorDireto.has(campo));
            return `
                <div class="${podeEditar ? 'valor-coluna' : 'valor-financeiro'}"${podeEditar ? ` data-field="${campo}"` : ''}>
                    <strong>${label}:</strong> ${formatarMoeda(valores[campo])}
                    ${editavel && camposValorDireto.has(campo) ? '<button type="button" class="ml-1 text-blue-600 text-xs underline" aria-label="Editar ' + label + '">Editar</button>' : ''}
                </div>
            `;
        }).join('')}
    `;
}

document.addEventListener('DOMContentLoaded', () => {
    const obrasContainer = document.getElementById('obras-container');
    const modal = document.getElementById('valor-modal');
    const modalTitle = document.getElementById('modal-title');
    const modalFields = document.getElementById('modal-fields');
    const modalForm = document.getElementById('modal-form');
    const closeButton = document.querySelector('.close-button');

    let currentObraId = null;
    let currentField = '';
    let grupos = [];

    async function carregarGrupos() {
        const gruposSnap = await getDocs(collection(db, 'grupos'));
        grupos = gruposSnap.docs.map(doc => ({ id: doc.id, ...doc.data() }));
    }

    function openModal(obraId, field, title, valores) {
        currentObraId = obraId;
        currentField = field;
        modalTitle.textContent = title;
        modalFields.innerHTML = '';

        if (camposValorDireto.has(field)) {
            modalFields.innerHTML = `
                <div>
                    <label for="valor-despesa-obra">Valor (R$)</label>
                    <input type="text" inputmode="decimal" id="valor-despesa-obra" value="${numeroFinanceiro(valores).toLocaleString('pt-BR', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}" class="form-control" placeholder="0,00">
                </div>
            `;
            modal.style.display = 'block';
            modalFields.querySelector('#valor-despesa-obra').focus();
            return;
        }

        grupos.forEach(grupo => {
            const valor = valores[grupo.id] || '';
            modalFields.innerHTML += `
                <div>
                    <label>${grupo.nome}</label>
                    <input type="text" data-grupo-id="${grupo.id}" value="${String(valor).replace('.', ',')}" class="form-control">
                </div>
            `;
        });

        modal.style.display = 'block';
    }

    function closeModal() {
        modal.style.display = 'none';
    }

    closeButton.onclick = closeModal;
    window.onclick = function(event) {
        if (event.target == modal) {
            closeModal();
        }
    }

    modalForm.onsubmit = async function(event) {
        event.preventDefault();
        if (camposValorDireto.has(currentField)) {
            const input = modalFields.querySelector('#valor-despesa-obra');
            const valor = interpretarDespesa(input.value);
            if (valor === null) {
                alert('Informe um valor válido, maior ou igual a zero, com até duas casas decimais.');
                input.focus();
                return;
            }
            const submitButton = modalForm.querySelector('button[type="submit"]');
            if (submitButton?.disabled) return;
            if (submitButton) submitButton.disabled = true;
            try {
                await updateDoc(doc(db, 'obras', currentObraId), { [currentField]: valor });
                closeModal();
                await carregarDadosObras();
            } catch (error) {
                console.error('Erro ao salvar despesa da obra:', error);
                alert('Não foi possível salvar o valor. Tente novamente.');
            } finally {
                if (submitButton) submitButton.disabled = false;
            }
            return;
        }
        const inputs = modalFields.querySelectorAll('input[type="text"]');
        const valores = {};
        let total = 0;
        inputs.forEach(input => {
            const valor = parseFloat(input.value.replace(',', '.')) || 0;
            valores[input.dataset.grupoId] = valor;
            total += valor;
        });

        const obraRef = doc(db, 'obras', currentObraId);
        await updateDoc(obraRef, {
            [currentField]: valores
        });

        closeModal();
        carregarDadosObras();
    }

    async function carregarDadosObras() {
        if (!obrasContainer) return;

        obrasContainer.innerHTML = '<p>Calculando custos, por favor aguarde...</p>';

        try {
            await carregarGrupos();
            const [obrasSnap, movementsSnap, tiposSaidaSnap] = await Promise.all([
                getDocs(collection(db, 'obras')),
                getDocs(collection(db, 'movimentacoes')),
                getDocs(collection(db, 'tipos_saida'))
            ]);

            const { obrasAtivas, porObra, consolidado } = calcularFinanceiroObras(
                obrasSnap.docs, movementsSnap.docs, tiposSaidaSnap.docs
            );
            obrasContainer.innerHTML = '';

            const resumo = document.createElement('div');
            resumo.className = 'obra-card obra-card-consolidado';
            resumo.innerHTML = `
                <h4>Todas as obras ativas</h4>
                <p><strong>Obras:</strong> ${obrasAtivas.length}</p>
                ${renderFinanceiro(consolidado)}
            `;
            obrasContainer.appendChild(resumo);

            obrasAtivas.forEach(obraDoc => {
                const obra = obraDoc.data();
                const obraId = obraDoc.id;
                const card = document.createElement('div');
                card.className = 'obra-card';

                card.innerHTML = `
                    <h4>${obra.nome}</h4>
                    <p><strong>Código:</strong> ${obra.codigo || 'N/A'}</p>
                    ${renderFinanceiro(porObra.get(obraId), true)}
                    <a href="detalhe-obra.html?id=${obraId}" class="btn-ver-mais">Ver mais</a>
                `;

                card.querySelector('[data-field="orcado"]').onclick = () => openModal(obraId, 'orcado', 'Orçado', obra.orcado || {});
                card.querySelector('[data-field="negociado"]').onclick = () => openModal(obraId, 'negociado', 'Negociado', obra.negociado || {});
                card.querySelector('[data-field="vendido"]').onclick = () => openModal(obraId, 'vendido', 'Vendido', obra.vendido || {});
                for (const [campo, label] of camposFinanceiros) {
                    if (camposValorDireto.has(campo)) {
                        card.querySelector(`[data-field="${campo}"]`).onclick = () => openModal(obraId, campo, label, porObra.get(obraId)[campo]);
                    }
                }

                obrasContainer.appendChild(card);
            });

            if (obrasAtivas.length === 0) {
                const aviso = document.createElement('p');
                aviso.textContent = obrasSnap.empty
                    ? 'Nenhuma obra cadastrada.'
                    : 'Nenhuma obra ativa. Você pode reativar obras em Configurações.';
                obrasContainer.appendChild(aviso);
            }

        } catch (error) {
            console.error("Erro ao carregar e calcular custos das obras:", error);
            obrasContainer.innerHTML = '<p style="color: red;">Erro ao carregar os dados. Verifique o console.</p>';
        }
    }

    carregarDadosObras();
});
