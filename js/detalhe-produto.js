import { db } from './firebase-config.js';
import { collection, getDocs, doc, runTransaction, serverTimestamp, getDoc, addDoc, query, where } from "https://www.gstatic.com/firebasejs/9.6.1/firebase-firestore.js";

document.addEventListener('DOMContentLoaded', async function() {
    // --- ELEMENTOS DO DOM ---
    const detailsContainer = document.getElementById('details-container');
    const codigoEl = document.getElementById('produto-codigo');
    const descricaoEl = document.getElementById('produto-descricao');
    const medidaEl = document.getElementById('produto-medida');
    const fornecedorEl = document.getElementById('produto-fornecedor');
    const corEl = document.getElementById('produto-cor');
    const imagemEl = document.getElementById('produto-imagem-detalhe');
    const descricaoDetalhadaEl = document.getElementById('produto-descricao-detalhada-detalhe');
    const locacaoCompletaEl = document.getElementById('locacao-completa');
    const locacaoEstoqueEl = document.getElementById('locacao-estoque');
    const estoqueTotalTextoEl = document.getElementById('estoque-total-texto');

    const btnAbrirModalBaixa = document.getElementById('btn-abrir-modal-baixa');
    const baixaModal = document.getElementById('baixa-modal');
    const closeModalBtn = document.getElementById('baixa-modal-close');
    const formBaixa = document.getElementById('form-baixa-estoque');

    const estoqueTotalModal = document.getElementById('estoque-total-modal');
    const estoqueTotalModalClose = document.getElementById('estoque-total-modal-close');
    const estoqueTotalModalBody = document.getElementById('estoque-total-modal-body');

    // Elementos para o novo modal de sobras
    const sobrasModal = document.getElementById('sobras-modal');
    const sobrasModalClose = document.getElementById('sobras-modal-close');
    const sobrasModalBody = document.getElementById('sobras-modal-body');
    const sobrasSearchInput = document.getElementById('sobra-search-input');
    const sobrasListContainer = document.getElementById('sobras-list-container');

    // Elementos Zoom Imagem
    const imagemZoomModal = document.getElementById('imagem-zoom-modal');
    const imagemZoomModalClose = document.getElementById('imagem-zoom-modal-close');
    const imagemZoomContent = document.getElementById('imagem-zoom-content');
    const btnZoomIn = document.getElementById('btn-zoom-in');
    const btnZoomOut = document.getElementById('btn-zoom-out');
    const zoomContainer = document.getElementById('zoom-container');

    let currentProduct = null;
    let currentLocacao = null;
    let configData = {};
    let sobrasData = []; // Para armazenar os dados das sobras e filtrar localmente

    // --- LÓGICA PRINCIPAL ---

    const getUrlParams = () => {
        const params = new URLSearchParams(window.location.search);
        const rawLocacaoId = params.get('locId');
        return {
            productId: params.get('id'),
            locacaoId: rawLocacaoId === '_EMPTY_' ? '' : rawLocacaoId,
            localId: params.get('localId'),
            hasLocacaoParam: params.has('locId')
        };
    };

    const fetchConfigData = async () => {
        const collectionsToFetch = {
            fornecedores: 'fornecedores',
            locais: 'locais',
            obras: 'obras',
            tipos_saida: 'tipos_saida'
        };
        for (const key in collectionsToFetch) {
            const snapshot = await getDocs(collection(db, collectionsToFetch[key]));
            configData[key] = snapshot.docs.reduce((acc, doc) => {
                acc[doc.id] = doc.data();
                return acc;
            }, {});
        }
    };

    async function loadProductDetails() {
        const { productId, locacaoId, localId, hasLocacaoParam } = getUrlParams();
        if (!productId) {
            detailsContainer.innerHTML = '<p style="color: red;">ID do produto não fornecido.</p>';
            return;
        }

        const productRef = doc(db, 'produtos', productId);
        const productSnap = await getDoc(productRef);
        if (!productSnap.exists()) {
            detailsContainer.innerHTML = '<p style="color: red;">Produto não encontrado.</p>';
            return;
        }

        currentProduct = { id: productSnap.id, ...productSnap.data() };

        const locacoesProduto = currentProduct.locacoes || [];

        // QR novo: identifica a origem pelo Local + Endereçamento, inclusive quando
        // o endereçamento está vazio (locId=_EMPTY_).
        if (localId) {
            currentLocacao = locacoesProduto.find(l => {
                if (l.localId !== localId) return false;
                if (!hasLocacaoParam) return true;
                return String(l.locacao || '') === String(locacaoId || '');
            }) || null;
        }

        // Compatibilidade com etiquetas antigas que carregavam apenas locId.
        if (!currentLocacao && !localId && hasLocacaoParam) {
            currentLocacao = locacoesProduto.find(
                l => String(l.locacao || '') === String(locacaoId || '')
            ) || null;
        }

        // Etiquetas antigas de produtos com endereçamento vazio não carregavam locId.
        // Só inferimos a origem quando existe uma única possibilidade segura.
        if (!currentLocacao && !localId && !hasLocacaoParam) {
            const locacoesComEstoque = locacoesProduto.filter(l => Number(l.estoque || 0) > 0);
            if (locacoesComEstoque.length === 1) {
                currentLocacao = locacoesComEstoque[0];
            } else if (locacoesProduto.length === 1) {
                currentLocacao = locacoesProduto[0];
            }
        }

        await renderDetails();
        setupModalForm();
    }

    async function renderDetails() {
        const pData = currentProduct;

        codigoEl.textContent = pData.codigo;
        descricaoEl.textContent = pData.descricao;
        descricaoEl.style.cursor = 'pointer';
        descricaoEl.title = 'Clique para ver as sobras deste produto';
        corEl.textContent = pData.cor || 'N/A';

        // Atualiza Imagem e Descrição Detalhada
        if (pData.imagem) {
            imagemEl.src = pData.imagem;
            imagemEl.style.display = 'inline-block';
        } else {
            imagemEl.style.display = 'none';
        }

        if (pData.descricao_detalhada) {
            descricaoDetalhadaEl.textContent = pData.descricao_detalhada;
            descricaoDetalhadaEl.style.display = 'block';
        } else {
            descricaoDetalhadaEl.style.display = 'none';
        }

        const fornecedorNome = configData.fornecedores[pData.fornecedorId]?.nome || 'Desconhecido';
        fornecedorEl.textContent = fornecedorNome;

        if (currentLocacao) {
            const localNome = configData.locais[currentLocacao.localId]?.nome || 'Desconhecido';
            const locacaoNome = String(currentLocacao.locacao || '').trim();
            locacaoCompletaEl.textContent = locacaoNome ? `${locacaoNome} (${localNome})` : localNome;
            locacaoEstoqueEl.textContent = `${currentLocacao.estoque || 0} ${pData.un}`;
        } else {
            locacaoCompletaEl.textContent = 'N/A';
            locacaoEstoqueEl.textContent = 'N/A';
        }

        const totalEstoqueLocacoes = pData.locacoes?.reduce((sum, loc) => sum + (loc.estoque || 0), 0) || 0;
        const estoqueSemOrigem = pData.estoque || 0;
        const estoqueTotal = totalEstoqueLocacoes + estoqueSemOrigem;
        estoqueTotalTextoEl.textContent = `${estoqueTotal} ${pData.un}`;

        // Lógica para buscar e exibir a medida
        if (pData.isSobra) {
            medidaEl.textContent = pData.medida_sobra ? `${pData.medida_sobra} ${pData.un}` : 'N/A';
        } else if (pData.conversaoId) {
            try {
                const conversaoRef = doc(db, 'conversoes', pData.conversaoId);
                const conversaoSnap = await getDoc(conversaoRef);
                if (conversaoSnap.exists()) {
                    const conversaoData = conversaoSnap.data();
                    medidaEl.textContent = conversaoData.fator_conversao_sobra || 'Padrão';
                } else {
                    medidaEl.textContent = 'Conversão não encontrada';
                }
            } catch (error) {
                console.error("Erro ao buscar conversão:", error);
                medidaEl.textContent = 'Erro ao buscar medida';
            }
        } else {
            medidaEl.textContent = 'Não aplicável';
        }
    }

    async function setupModalForm() {
        const formContainer = formBaixa.querySelector('.form-grid-4-col');
        const pData = currentProduct;
        const estoqueNaLocacao = currentLocacao?.estoque || 0;

        let tiposSaidaOptions = '<option value="">Selecione o Tipo de Saída...</option>';
        for(const [id, tipo] of Object.entries(configData.tipos_saida || {})) {
            tiposSaidaOptions += `<option value="${id}">${tipo.nome}</option>`;
        }

        let obrasOptions = '<option value="">Selecione a Obra...</option>';
        for(const [id, obra] of Object.entries(configData.obras || {})) {
            obrasOptions += `<option value="${id}">${obra.nome}</option>`;
        }

        const localNomeAtual = currentLocacao ? (configData.locais[currentLocacao.localId]?.nome || 'Desconhecido') : '';
        const locacaoNomeAtual = currentLocacao ? String(currentLocacao.locacao || '').trim() : '';
        const locacaoInfo = currentLocacao
            ? (locacaoNomeAtual ? `da locação ${locacaoNomeAtual} (${localNomeAtual})` : `do local ${localNomeAtual}`)
            : '';

        formContainer.innerHTML = `
            <div id="modal-product-info" style="grid-column: 1 / -1; margin-bottom: 15px; padding-bottom: 15px; border-bottom: 1px solid var(--border-color);">
                <p style="margin: 0 0 8px 0;"><strong>Produto:</strong> ${pData.descricao}</p>
                 <p style="margin: 0; font-size: 0.9em; color: var(--secondary-text-color);">
                    <strong>Estoque disponível ${locacaoInfo}:</strong> ${estoqueNaLocacao} ${pData.un}
                </p>
            </div>
            <input type="number" id="baixa-quantidade" placeholder="Quantidade (${pData.un})" max="${estoqueNaLocacao}" step="any" class="form-control" required>
            <input type="text" id="baixa-requisitante" placeholder="Requisitante" class="form-control">
            <select id="baixa-obra" class="form-control">${obrasOptions}</select>
            <select id="baixa-tipo-saida" class="form-control" required>${tiposSaidaOptions}</select>
            <input type="text" id="baixa-observacao" placeholder="Observação" class="form-control" style="grid-column: 1 / -1;">
        `;
    }

    // --- EVENT LISTENERS ---

    const renderSobras = (sobras) => {
        if (sobras.length === 0) {
            sobrasListContainer.innerHTML = '<p>Nenhuma sobra encontrada com o critério informado.</p>';
            return;
        }

        let html = '<ul style="list-style: none; padding: 0;">';
        sobras.forEach(sobra => {
            const medida = sobra.medida_sobra || 'N/A';

            let locacoesHtml = 'Sem locação definida';
            if (sobra.locacoes && sobra.locacoes.length > 0) {
                locacoesHtml = sobra.locacoes.map(loc => {
                    const localNome = configData.locais[loc.localId]?.nome || 'Desconhecido';
                    const estoque = loc.estoque || 0;
                    return `${loc.locacao} (${localNome}) - <strong>Estoque: ${estoque} ${sobra.un}</strong>`;
                }).join('<br>');
            }

            html += `<li style="padding: 10px 0; border-bottom: 1px solid var(--border-color);">
                        <strong>Código:</strong> ${sobra.codigo} <br>
                        <strong>Medida:</strong> ${medida} ${sobra.un} <br>
                        <strong>Locações:</strong><br>${locacoesHtml}
                     </li>`;
        });
        html += '</ul>';
        sobrasListContainer.innerHTML = html;
    };

    descricaoEl.addEventListener('click', async () => {
        if (!currentProduct || !currentProduct.id) return;

        sobrasSearchInput.value = '';
        sobrasModal.style.display = 'block';
        sobrasListContainer.innerHTML = '<p>Buscando sobras...</p>';

        try {
            // Determina qual ID de produto usar para a busca
            const isViewingSobra = currentProduct.isSobra && currentProduct.originalProductId;
            const productIdToSearch = isViewingSobra ? currentProduct.originalProductId : currentProduct.id;

            const q = query(collection(db, "produtos"), where("originalProductId", "==", productIdToSearch), where("isSobra", "==", true));
            const querySnapshot = await getDocs(q);

            let allSobras = querySnapshot.docs.map(doc => ({ id: doc.id, ...doc.data() }));

            // Se estiver vendo uma sobra, filtre-a da lista para mostrar apenas as "irmãs"
            if (isViewingSobra) {
                sobrasData = allSobras.filter(sobra => sobra.id !== currentProduct.id);
            } else {
                sobrasData = allSobras;
            }

            if (sobrasData.length === 0) {
                sobrasListContainer.innerHTML = '<p>Nenhuma outra sobra encontrada para este produto.</p>';
            } else {
                renderSobras(sobrasData);
            }

        } catch (error) {
            console.error("Erro ao buscar sobras:", error);
            sobrasListContainer.innerHTML = '<p style="color: red;">Ocorreu um erro ao buscar as sobras.</p>';
        }
    });

    sobrasSearchInput.addEventListener('input', (e) => {
        const searchTerm = e.target.value.toLowerCase();
        const filteredSobras = sobrasData.filter(sobra =>
            (sobra.medida_sobra || '').toLowerCase().includes(searchTerm)
        );
        renderSobras(filteredSobras);
    });

    sobrasModalClose.addEventListener('click', () => sobrasModal.style.display = 'none');

    // --- ZOOM LÓGICA ---
    let currentScale = 1;
    let isDragging = false;
    let startX, startY;
    let translateX = 0, translateY = 0;
    let initialDistance = null;
    let initialScale = 1;

    function updateZoom() {
        // Aplica translação e escala. A ordem importa.
        // translate primeiro permite mover a imagem, scale depois aumenta ela no lugar.
        imagemZoomContent.style.transform = `translate(${translateX}px, ${translateY}px) scale(${currentScale})`;
    }

    if (imagemEl) {
        imagemEl.addEventListener('click', () => {
            if (!imagemEl.src || imagemEl.style.display === 'none') return;
            imagemZoomContent.src = imagemEl.src;
            imagemZoomModal.style.display = 'block';

            // Reset zoom state
            currentScale = 1;
            translateX = 0;
            translateY = 0;
            updateZoom();
        });
    }

    imagemZoomModalClose.addEventListener('click', () => {
        imagemZoomModal.style.display = 'none';
    });

    btnZoomIn.addEventListener('click', (e) => {
        e.stopPropagation();
        currentScale += 0.5;
        updateZoom();
    });

    btnZoomOut.addEventListener('click', (e) => {
        e.stopPropagation();
        if (currentScale > 0.5) {
            currentScale -= 0.5;
            updateZoom();
        }
    });

    // Pinch Zoom & Pan
    zoomContainer.addEventListener('touchstart', (e) => {
        if (e.touches.length === 2) {
            // Pinch start
            e.preventDefault(); // Evita zoom da página inteira
            initialDistance = Math.hypot(
                e.touches[0].pageX - e.touches[1].pageX,
                e.touches[0].pageY - e.touches[1].pageY
            );
            initialScale = currentScale;
        } else if (e.touches.length === 1 && currentScale > 1) {
            // Drag start (apenas se estiver com zoom)
            isDragging = true;
            startX = e.touches[0].clientX - translateX;
            startY = e.touches[0].clientY - translateY;
        }
    });

    zoomContainer.addEventListener('touchmove', (e) => {
        if (e.touches.length === 2 && initialDistance) {
            // Pinch move
            e.preventDefault();
            const currentDistance = Math.hypot(
                e.touches[0].pageX - e.touches[1].pageX,
                e.touches[0].pageY - e.touches[1].pageY
            );
            const scaleChange = currentDistance / initialDistance;
            currentScale = initialScale * scaleChange;
            if (currentScale < 0.5) currentScale = 0.5;
            updateZoom();
        } else if (e.touches.length === 1 && isDragging) {
            // Drag move
            e.preventDefault();
            translateX = e.touches[0].clientX - startX;
            translateY = e.touches[0].clientY - startY;
            updateZoom();
        }
    });

    zoomContainer.addEventListener('touchend', () => {
        initialDistance = null;
        isDragging = false;
    });

    // Wheel Zoom (Mouse)
    zoomContainer.addEventListener('wheel', (e) => {
        e.preventDefault();
        if (e.deltaY < 0) {
            currentScale += 0.1;
        } else {
            if (currentScale > 0.5) currentScale -= 0.1;
        }
        updateZoom();
    });

    btnAbrirModalBaixa.addEventListener('click', () => {
        if (!currentLocacao) {
            alert("Não é possível dar baixa pois a origem específica do estoque não pôde ser identificada pela etiqueta.");
            return;
        }
        baixaModal.style.display = 'block';
    });
    closeModalBtn.addEventListener('click', () => baixaModal.style.display = 'none');

    estoqueTotalTextoEl.addEventListener('click', (e) => {
        e.preventDefault();
        let html = '<ul style="list-style: none; padding: 0;">';
        const pData = currentProduct;

        if (pData.locacoes && pData.locacoes.length > 0) {
            pData.locacoes.forEach(loc => {
                const localNome = configData.locais[loc.localId]?.nome || 'Desconhecido';
                html += `<li style="padding: 8px 0; border-bottom: 1px solid var(--border-color);"><strong>${loc.locacao} (${localNome}):</strong> ${loc.estoque || 0} ${pData.un}</li>`;
            });
        }

        if (pData.estoque > 0) {
            html += `<li style="padding: 8px 0; border-bottom: 1px solid var(--border-color);"><strong>Sem Origem:</strong> ${pData.estoque} ${pData.un}</li>`;
        }

        if (html === '<ul style="list-style: none; padding: 0;">') {
            html = '<p>Nenhum estoque registrado para este produto.</p>';
        } else {
            html += '</ul>';
        }

        estoqueTotalModalBody.innerHTML = html;
        estoqueTotalModal.style.display = 'block';
    });
    estoqueTotalModalClose.addEventListener('click', () => estoqueTotalModal.style.display = 'none');

    window.addEventListener('click', (event) => {
        if (event.target == baixaModal) baixaModal.style.display = 'none';
        if (event.target == estoqueTotalModal) estoqueTotalModal.style.display = 'none';
        if (event.target == sobrasModal) sobrasModal.style.display = 'none';
        if (event.target == imagemZoomModal) imagemZoomModal.style.display = 'none';
    });

    formBaixa.addEventListener('submit', async (e) => {
        e.preventDefault();
        const quantidade = parseFloat(document.getElementById('baixa-quantidade').value);

        if (isNaN(quantidade) || quantidade <= 0) {
            return alert('Por favor, insira uma quantidade válida.');
        }
        if (quantidade > currentLocacao.estoque) {
            const origemNome = String(currentLocacao.locacao || '').trim()
                || configData.locais[currentLocacao.localId]?.nome
                || 'selecionada';
            return alert(`Estoque insuficiente! A origem ${origemNome} possui apenas ${currentLocacao.estoque}.`);
        }

        try {
            await runTransaction(db, async (transaction) => {
                const productRef = doc(db, 'produtos', currentProduct.id);
                const productDoc = await transaction.get(productRef);
                if (!productDoc.exists()) throw new Error("Produto não encontrado!");

                const pData = productDoc.data();
                const locacoes = Array.isArray(pData.locacoes) ? pData.locacoes : [];
                const origemIndex = locacoes.findIndex(loc =>
                    loc.locacao === currentLocacao.locacao && loc.localId === currentLocacao.localId);
                if (origemIndex < 0) throw new Error('A locação não existe mais.');
                const saldo = Number(locacoes[origemIndex].estoque) || 0;
                if (quantidade > saldo + 1e-9) throw new Error('Estoque insuficiente na locação.');
                // Sempre lê o custo médio vigente do produto dentro da mesma transação.
                const custoMedioSaida = Number(pData.valorMedio);
                if (!Number.isFinite(custoMedioSaida) || custoMedioSaida <= 0) {
                    throw new Error('Produto sem custo médio válido. Revise o custo antes de registrar a saída.');
                }
                const updatedLocacoes = locacoes.map((loc, index) => index === origemIndex
                    ? { ...loc, estoque: Math.max(0, saldo - quantidade) } : loc);
                transaction.update(productRef, { locacoes: updatedLocacoes });

                const movementData = {
                    tipo: 'saida',
                    productId: currentProduct.id,
                    quantidade,
                    valorMedioHistorico: custoMedioSaida,
                    custoTotal: quantidade * custoMedioSaida,
                    data: serverTimestamp(),
                    localId: currentLocacao.localId,
                    locacao: currentLocacao.locacao,
                    tipo_saidaId: document.getElementById('baixa-tipo-saida').value,
                    requisitante: document.getElementById('baixa-requisitante').value,
                    obraId: document.getElementById('baixa-obra').value,
                    observacao: document.getElementById('baixa-observacao').value,
                };
                transaction.set(doc(collection(db, 'movimentacoes')), movementData);
            });
            alert('Saída registrada com sucesso!');
            baixaModal.style.display = 'none';
            formBaixa.reset();
            location.reload();
        } catch (error) {
            console.error("Erro na transação de saída:", error);
            alert(`Erro ao registrar saída: ${error.message}`);
        }
    });

    // --- INICIALIZAÇÃO ---
    await fetchConfigData();
    await loadProductDetails();
});
