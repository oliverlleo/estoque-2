function showInfoModal(message) {
    document.getElementById('info-modal-message').textContent = message;
    document.getElementById('info-modal').style.display = 'block';
}

import { db } from './firebase-config.js';
import { collection, addDoc, getDocs, onSnapshot, runTransaction, doc, serverTimestamp, query, where, getDoc, orderBy } from "https://www.gstatic.com/firebasejs/9.6.1/firebase-firestore.js";
import { calcularCustoMedioAposEntrada, normalizarTexto, obterDataEfetivaMovimento, obterTimestampMillis, recalcularCustoMedioProduto as recalcularCustoMedioProdutoCentral } from './custo-medio.js';

document.addEventListener('DOMContentLoaded', async function() {
    const loadingOverlay = document.getElementById('loading-overlay');
    // Lógica para fechar o modal de informação
    const infoModal = document.getElementById('info-modal');
    const infoModalClose = document.getElementById('info-modal-close');
    infoModalClose.onclick = () => infoModal.style.display = 'none';

    window.addEventListener('click', (event) => {
        if (event.target == infoModal) {
            infoModal.style.display = 'none';
        }
    });

    // --- DOM Elements ---
    const formMovimentacao = document.getElementById('form-movimentacao');
    const toggle = document.getElementById('movement-toggle');
    const btnMovimentacao = document.getElementById('btn-movimentacao');
    const btnExportarMovimentacoes = document.getElementById('btn-exportar-movimentacoes');
    const tableBody = document.querySelector('#table-movimentacoes tbody');

    // --- Elementos do Modal XML ---
    const xmlImportModal = document.getElementById('xml-import-modal');
    const btnImportarXml = document.getElementById('btn-importar-xml');
    const xmlModalClose = document.getElementById('xml-modal-close');
    const xmlFileInput = document.getElementById('xml-file-input');
    const xmlProductsTableBody = document.querySelector('#xml-products-table tbody');
    const btnConfirmarXmlImport = document.getElementById('btn-confirmar-xml-import');
    const inputNfeNumero = document.getElementById('xml-nfe-numero');

    // --- Elementos do Modal de Cadastro de Produto ---
    const cadastroProdutoModal = document.getElementById('cadastro-produto-modal');
    const formNovoProdutoModal = document.getElementById('form-novo-produto-modal');
    const btnFecharModalCadastro = document.getElementById('cadastro-produto-modal-close');
    let linhaAtualParaAtualizar = null; // Guarda a referência da linha da tabela
    let lastUsedValues = {}; // Objeto para armazenar os últimos valores

    // --- Campos do Formulário ---
    const entradaFields = [
        document.getElementById('entrada-fields-container')
    ];
    const saidaFields = [
        document.getElementById('saida-fields-container')
    ];

    // --- Data Stores ---
    let productsMap = {};
    let configData = {};
    let allMovements = [];
    let initialDataLoaded = false;

    // --- Table State ---
    let sortState = { column: 'data', direction: 'desc' };
    let filterState = {};
    let currentFilteredMovements = [];

    function normalizarCodigoProduto(codigo) {
        return String(codigo || '').trim().toUpperCase();
    }

    async function garantirCodigoProdutoUnicoNoBanco(codigo, ignorarProdutoId = '') {
        const codigoNormalizado = normalizarCodigoProduto(codigo);
        if (!codigoNormalizado) {
            throw new Error('O código do produto é obrigatório.');
        }

        // Consulta todos os produtos, inclusive arquivados, para não permitir
        // reutilização silenciosa do mesmo código por outra rota de cadastro.
        const snapshot = await getDocs(collection(db, 'produtos'));
        const duplicado = snapshot.docs.find(item => {
            if (item.id === ignorarProdutoId) return false;
            return normalizarCodigoProduto(item.data()?.codigo) === codigoNormalizado;
        });

        if (duplicado) {
            throw new Error(`O código "${codigoNormalizado}" já está cadastrado em outro produto.`);
        }

        return codigoNormalizado;
    }

    async function criarProdutoComCodigoUnicoNoBanco(dadosProduto) {
        const codigoNormalizado = await garantirCodigoProdutoUnicoNoBanco(dadosProduto.codigo);
        const productRef = doc(collection(db, 'produtos'));
        const codigoRef = doc(db, 'produto_codigos', encodeURIComponent(codigoNormalizado));

        await runTransaction(db, async transaction => {
            const codigoSnap = await transaction.get(codigoRef);
            if (codigoSnap.exists()) {
                throw new Error(`O código "${codigoNormalizado}" já está reservado para outro produto.`);
            }

            transaction.set(productRef, {
                ...dadosProduto,
                codigo: codigoNormalizado
            });
            transaction.set(codigoRef, {
                codigo: codigoNormalizado,
                productId: productRef.id
            });
        });

        return productRef;
    }

    function saveLembrarValues() {
        const checkbox = document.getElementById('lembrar-registro-mov');
        if (!checkbox.checked) {
            localStorage.removeItem('movimentacao_lembrar_config');
            return;
        }

        const isEntrada = toggle.checked;
        const data = {
            tipo: isEntrada ? 'entrada' : 'saida',
            checked: true
        };

        if (isEntrada) {
            data.tipoEntrada = document.getElementById('mov-tipo-entrada').value;
            data.observacao = document.getElementById('mov-observacao-entrada').value;
        } else {
            data.tipoSaida = document.getElementById('mov-tipo-saida').value;
            data.requisitante = document.getElementById('mov-requisitante').value;
            data.obra = document.getElementById('mov-obra').value;
            data.observacao = document.getElementById('mov-observacao-saida').value;
        }

        localStorage.setItem('movimentacao_lembrar_config', JSON.stringify(data));
    }

    function restoreLembrarValues() {
        const stored = localStorage.getItem('movimentacao_lembrar_config');
        if (!stored) return;

        const data = JSON.parse(stored);
        const checkbox = document.getElementById('lembrar-registro-mov');

        checkbox.checked = data.checked;

        const isEntrada = toggle.checked;
        if (isEntrada && data.tipo === 'entrada') {
             if(data.tipoEntrada) document.getElementById('mov-tipo-entrada').value = data.tipoEntrada;
             if(data.observacao) document.getElementById('mov-observacao-entrada').value = data.observacao;
             toggleValorUnitarioRequirement();
        } else if (!isEntrada && data.tipo === 'saida') {
             if(data.tipoSaida) document.getElementById('mov-tipo-saida').value = data.tipoSaida;
             if(data.requisitante) document.getElementById('mov-requisitante').value = data.requisitante;
             if(data.obra) document.getElementById('mov-obra').value = data.obra;
             if(data.observacao) document.getElementById('mov-observacao-saida').value = data.observacao;
             toggleObraRequirement();
        }
    }

    function toggleValorUnitarioRequirement() {
        const isEntrada = toggle.checked;
        const valorUnitarioInput = document.getElementById('mov-valor-unitario');

        if (isEntrada) {
            const tipoEntradaId = document.getElementById('mov-tipo-entrada').value;
            const tipoConfig = configData.tipos_entrada[tipoEntradaId];

            if (tipoConfig && tipoConfig.informa_valor_unitario === true) {
                valorUnitarioInput.required = true;
                valorUnitarioInput.classList.add('required-field-visual-input');
            } else {
                valorUnitarioInput.required = false;
                valorUnitarioInput.classList.remove('required-field-visual-input');
            }
        } else {
            valorUnitarioInput.required = false;
            valorUnitarioInput.classList.remove('required-field-visual-input');
        }
    }

    function toggleObraRequirement() {
        const isEntrada = toggle.checked;
        const obraSelect = document.getElementById('mov-obra');

        if (isEntrada) {
            obraSelect.required = false;
            obraSelect.parentElement.classList.remove('required-field-visual');
            return;
        }

        const tipoSaidaId = document.getElementById('mov-tipo-saida').value;
        const tipoConfig = configData.tipos_saida[tipoSaidaId];

        if (tipoConfig && tipoConfig.informa_obra === true) {
            obraSelect.required = true;
            obraSelect.parentElement.classList.add('required-field-visual');
        } else {
            obraSelect.required = false;
            obraSelect.parentElement.classList.remove('required-field-visual');
        }
    }

    const localSelect = document.getElementById('mov-local');
    const locacaoSelect = document.getElementById('mov-locacao');

    function updateLocacaoRequirement() {
        const localValue = localSelect.value;
        if (localValue) {
            locacaoSelect.required = false;
        } else {
            locacaoSelect.required = false;
        }
    }

    function populateLocacoes(product, selectedLocalId) {
        const isEntrada = document.getElementById('movement-toggle').checked;
        locacaoSelect.innerHTML = '<option value="">Carregando...</option>';

        if (product && selectedLocalId) {
            const locacoesFiltradas = (product.locacoes || []).filter(l => l.localId === selectedLocalId);
            locacaoSelect.innerHTML = '<option value="">Locação...</option>';
            locacoesFiltradas.forEach(loc => {
                const option = document.createElement('option');
                option.value = loc.locacao === "" ? "_EMPTY_" : loc.locacao;
                let text = loc.locacao;
                 if (!isEntrada) {
                    text += ` (Estoque: ${loc.estoque || 0})`;
                }
                option.textContent = text;
                locacaoSelect.appendChild(option);
            });
            locacaoSelect.disabled = false;
            // Pre-seleciona a primeira locação
            if (locacaoSelect.options.length > 1) {
                locacaoSelect.selectedIndex = 1;
            }
        } else {
            locacaoSelect.innerHTML = '<option value="">Selecione o Local...</option>';
            locacaoSelect.disabled = true;
        }
        updateLocacaoRequirement();
    }

    localSelect.addEventListener('change', () => {
        const productId = document.getElementById('mov-produto-id').value;
        const product = productsMap[productId];
        populateLocacoes(product, localSelect.value);
        updateLocacaoRequirement();
    });

    // Atualiza apenas os campos de endereço, sem limpar quantidade, NF ou custos.
    function populateMovementLocations(product, preferredLocalId = '', preferredLocacao = null) {
        localSelect.innerHTML = '<option value="">Local...</option>';
        localSelect.disabled = true;
        locacaoSelect.innerHTML = '<option value="">Locação...</option>';
        locacaoSelect.disabled = true;
        const locations = Array.isArray(product?.locacoes) ? product.locacoes : [];
        for (const localId of new Set(locations.map(l => l.localId).filter(Boolean))) {
            const option = document.createElement('option');
            option.value = localId;
            option.textContent = configData.locais?.[localId]?.nome || 'Desconhecido';
            localSelect.appendChild(option);
        }
        if (localSelect.options.length > 1) {
            localSelect.disabled = false;
            localSelect.selectedIndex = 1;
            if (preferredLocalId && Array.from(localSelect.options).some(o => o.value === preferredLocalId)) {
                localSelect.value = preferredLocalId;
            }
            populateLocacoes(product, localSelect.value);
            if (preferredLocacao !== null) {
                const value = preferredLocacao === '' ? '_EMPTY_' : preferredLocacao;
                if (Array.from(locacaoSelect.options).some(o => o.value === value)) {
                    locacaoSelect.value = value;
                }
            }
        }
        updateLocacaoRequirement();
    }

    const quickLocationActions = document.getElementById('mov-cadastro-locacao-actions');
    const quickLocationButton = document.getElementById('btn-mov-cadastrar-locacao');
    const quickLocationStatus = document.getElementById('mov-cadastro-locacao-status');
    const quickLocationModal = document.getElementById('mov-cadastro-locacao-modal');
    const quickLocationForm = document.getElementById('mov-cadastro-locacao-form');
    const quickLocationInput = document.getElementById('mov-cadastro-locacao-input');
    const quickLocationLocal = document.getElementById('mov-cadastro-locacao-local');
    const quickLocationError = document.getElementById('mov-cadastro-locacao-error');
    const quickLocationSave = document.getElementById('mov-cadastro-locacao-save');
    const quickLocationClose = document.getElementById('mov-cadastro-locacao-close');
    const quickLocationCancel = document.getElementById('mov-cadastro-locacao-cancel');
    let quickLocationProductId = '';
    let quickLocationSaving = false;

    // Mesma máscara e formatos parciais permitidos no cadastro de Produtos.
    const quickLocationDefinitions = { L: { mask: /[A-Z]/ } };
    const quickLocationMask = IMask(quickLocationInput, {
        mask: [
            { mask: '0' },
            { mask: '0-L', definitions: quickLocationDefinitions },
            { mask: '0-L-00', definitions: quickLocationDefinitions },
            { mask: '0-L-00-L', definitions: quickLocationDefinitions }
        ],
        prepare: str => str.toUpperCase()
    });
    const quickLocationPattern = /^[0-9](-[A-Z](-[0-9]{2}(-[A-Z])?)?)?$/;

    function selectedQuickLocationProduct() {
        const id = document.getElementById('mov-produto-id').value;
        const product = productsMap[id];
        const search = document.getElementById('mov-produto-search').value;
        return product && search === `${product.codigo} - ${product.descricao}` ? product : null;
    }

    function updateQuickLocationAction(product) {
        quickLocationActions.style.display = toggle.checked && product && selectedQuickLocationProduct() ? 'flex' : 'none';
        quickLocationStatus.textContent = '';
    }

    function closeQuickLocation() {
        if (quickLocationSaving) return;
        quickLocationModal.style.display = 'none';
        quickLocationProductId = '';
        quickLocationButton.focus();
    }

    quickLocationButton.addEventListener('click', () => {
        const product = selectedQuickLocationProduct();
        if (!toggle.checked || !product) return;
        quickLocationProductId = document.getElementById('mov-produto-id').value;
        quickLocationForm.reset();
        quickLocationMask.value = '';
        quickLocationError.textContent = '';
        quickLocationLocal.innerHTML = '<option value="">Selecione o Local...</option>';
        for (const [id, data] of Object.entries(configData.locais || {})) {
            const option = document.createElement('option');
            option.value = id;
            option.textContent = data.nome;
            quickLocationLocal.appendChild(option);
        }
        if (localSelect.value && configData.locais?.[localSelect.value]) {
            quickLocationLocal.value = localSelect.value;
        }
        document.getElementById('mov-cadastro-locacao-produto').textContent = `${product.codigo} - ${product.descricao}`;
        quickLocationSave.disabled = quickLocationLocal.options.length <= 1;
        if (quickLocationSave.disabled) quickLocationError.textContent = 'Nenhum Local cadastrado. Cadastre um Local em Configurações primeiro.';
        quickLocationModal.style.display = 'block';
        quickLocationInput.focus();
    });
    quickLocationClose.addEventListener('click', closeQuickLocation);
    quickLocationCancel.addEventListener('click', closeQuickLocation);
    quickLocationModal.addEventListener('click', event => {
        if (event.target === quickLocationModal) closeQuickLocation();
    });
    document.addEventListener('keydown', event => {
        if (event.key === 'Escape' && quickLocationModal.style.display === 'block') closeQuickLocation();
    });
    document.getElementById('mov-produto-search').addEventListener('input', () => {
        updateQuickLocationAction(selectedQuickLocationProduct());
    });

    quickLocationForm.addEventListener('submit', async event => {
        event.preventDefault();
        if (quickLocationSaving) return;
        const productId = quickLocationProductId;
        const selected = selectedQuickLocationProduct();
        const localId = quickLocationLocal.value;
        const locacao = quickLocationInput.value.trim().toUpperCase();
        if (!toggle.checked || !selected || document.getElementById('mov-produto-id').value !== productId) {
            quickLocationError.textContent = 'O produto da entrada mudou. Feche o cadastro e selecione o produto novamente.';
            return;
        }
        if (!localId || !configData.locais?.[localId]) {
            quickLocationError.textContent = 'Selecione um Local válido.';
            return;
        }
        // Assim como em Produtos, um Local pode ter endereço vazio.
        if (locacao && !quickLocationPattern.test(locacao)) {
            quickLocationError.textContent = 'Formato inválido. Use 1, 1-A, 1-A-01 ou 1-A-01-B.';
            return;
        }
        quickLocationSaving = true;
        quickLocationError.textContent = '';
        quickLocationSave.disabled = true;
        quickLocationClose.disabled = true;
        quickLocationCancel.disabled = true;
        quickLocationSave.textContent = 'Salvando...';
        quickLocationInput.disabled = true;
        quickLocationLocal.disabled = true;
        try {
            const productRef = doc(db, 'produtos', productId);
            const updatedProduct = await runTransaction(db, async transaction => {
                const productDoc = await transaction.get(productRef);
                const localDoc = await transaction.get(doc(db, 'locais', localId));
                if (!productDoc.exists() || productDoc.data().arquivado === true) {
                    throw new Error('Produto não encontrado ou arquivado.');
                }
                if (!localDoc.exists()) throw new Error('O Local selecionado não existe mais.');
                const data = productDoc.data();
                const locations = Array.isArray(data.locacoes) ? data.locacoes : [];
                if (locations.some(l => l.localId === localId && String(l.locacao || '').toUpperCase() === locacao)) {
                    throw new Error('Esta locação já está cadastrada para o produto neste Local.');
                }
                const locacoes = [...locations, { localId, locacao, estoque: 0 }];
                // Não altera estoque geral, saldos existentes, custos ou histórico.
                transaction.update(productRef, { locacoes });
                return { ...data, locacoes, id: productId };
            });
            productsMap[productId] = updatedProduct;
            if (toggle.checked && selectedQuickLocationProduct() && document.getElementById('mov-produto-id').value === productId) {
                populateMovementLocations(updatedProduct, localId, locacao);
                quickLocationStatus.textContent = 'Locação cadastrada e selecionada.';
            }
            quickLocationModal.style.display = 'none';
            quickLocationProductId = '';
            quickLocationButton.focus();
        } catch (error) {
            console.error('Erro ao cadastrar locação na entrada:', error);
            quickLocationError.textContent = error.message || 'Não foi possível salvar. Tente novamente.';
        } finally {
            quickLocationSaving = false;
            quickLocationSave.disabled = false;
            quickLocationClose.disabled = false;
            quickLocationCancel.disabled = false;
            quickLocationSave.textContent = 'Salvar Locação';
            quickLocationInput.disabled = false;
            quickLocationLocal.disabled = false;
        }
    });

    async function updateProductInfo() {
        const productId = document.getElementById('mov-produto-id').value;
        const product = productsMap[productId];
        const isEntrada = document.getElementById('movement-toggle').checked;
        const unitSelect = document.getElementById('mov-unidade-selecao');

        // Reset fields
        localSelect.innerHTML = '<option value="">Local...</option>';
        localSelect.disabled = true;
        locacaoSelect.innerHTML = '<option value="">Locação...</option>';
        locacaoSelect.disabled = true;
        unitSelect.innerHTML = '';
        unitSelect.style.display = 'none';
        document.getElementById('mov-estoque-display-wrapper').style.display = 'none';

        if (product) {
            document.getElementById('mov-codigo-display').textContent = product.codigo;
            document.getElementById('mov-descricao-display').textContent = product.descricao;
            document.getElementById('mov-un-display').textContent = product.un;

            populateMovementLocations(product);

            // --- Handle Unit Selection Dropdown ---
            if (isEntrada && product.conversaoId && configData.conversoes[product.conversaoId]) {
                const conversao = configData.conversoes[product.conversaoId];
                const purchaseUnit = conversao.medida_compra;
                const standardUnit = conversao.medida_padrao;

                if (purchaseUnit && standardUnit) {
                    unitSelect.innerHTML = `
                        <option value="${standardUnit}">${standardUnit}</option>
                        <option value="${purchaseUnit}">${purchaseUnit}</option>
                    `;
                    unitSelect.style.display = 'inline-block';
                }
            }
            // --- END OF NEW FEATURE ---

        } else {
            // Clear fields if no product is selected
            document.getElementById('mov-codigo-display').textContent = '-';
            document.getElementById('mov-descricao-display').textContent = '-';
            document.getElementById('mov-un-display').textContent = '-';
        }

        updateQuickLocationAction(product);
        const isSobra = product && product.isSobra === true;
        const costFields = ['mov-valor-unitario', 'mov-icms', 'mov-ipi', 'mov-frete'];
        const quantField = document.getElementById('mov-quantidade');
        const valorUnitarioInput = document.getElementById('mov-valor-unitario');

        if (isEntrada) {
            // Limpa os campos de custo para qualquer produto selecionado
            costFields.forEach(fieldId => {
                document.getElementById(fieldId).value = '';
            });

            if (isSobra) {
                // Para sobras, a quantidade é editável.
                quantField.value = '';
                quantField.disabled = false;
                quantField.placeholder = "Quantidade";

                // Os campos de custo NÃO são desabilitados.
                costFields.forEach(fieldId => {
                    document.getElementById(fieldId).disabled = false;
                });

                // Preenche o valor unitário com o novo cálculo proporcional.
                valorUnitarioInput.value = '...'; // Valor padrão enquanto calcula
                try {
                    const productRef = doc(db, "produtos", productId);
                    const productSnap = await getDoc(productRef);
                    const sobraData = productSnap.data();

                    if (productSnap.exists() && sobraData.originalProductId) {
                        const originalProductId = sobraData.originalProductId;
                        const originalProduct = productsMap[originalProductId];

                        if (!originalProduct) {
                            throw new Error(`Produto original com ID ${originalProductId} não encontrado no cache local.`);
                        }

                        const custoMedioOriginal = originalProduct.valorMedio || 0;

                        if (!originalProduct.conversaoId) {
                            throw new Error('O produto original não possui regra de conversão para determinar o tamanho total.');
                        }
                        const conversao = configData.conversoes[originalProduct.conversaoId];
                        if (!conversao) {
                            throw new Error(`Regra de conversão com ID ${originalProduct.conversaoId} não encontrada.`);
                        }

                        const tamanhoSobra = parseFloat(String(sobraData.medida_sobra).replace(',', '.'));
                        const tamanhoBarraInteira = parseFloat(String(conversao.fator_conversao_sobra).replace(',', '.'));

                        console.log('--- Cálculo Custo Sobra ---');
                        console.log('Tamanho da Sobra (medida_sobra):', tamanhoSobra);
                        console.log('Tamanho da Barra Inteira (fator_conversao_sobra):', tamanhoBarraInteira);
                        console.log('Custo Médio do Original:', custoMedioOriginal);

                        if (isNaN(tamanhoSobra) || isNaN(tamanhoBarraInteira) || tamanhoBarraInteira === 0) {
                             throw new Error('O "Fator Conversão Sobra" na regra de conversão é inválido ou não foi encontrado.');
                        }

                        const valorProporcional = (tamanhoSobra / tamanhoBarraInteira) * custoMedioOriginal;
                        valorUnitarioInput.value = valorProporcional.toFixed(3);

                    } else {
                        valorUnitarioInput.value = '0.000';
                        console.warn(`Sobra ${productId} não tem um originalProductId ou não foi encontrada.`);
                    }
                } catch (error) {
                    console.error("Erro ao calcular o custo proporcional da sobra:", error);
                    valorUnitarioInput.value = '0.00';
                    showInfoModal(`Não foi possível calcular o valor da sobra: ${error.message}`);
                }

            } else {
                // Para produtos normais, a quantidade é editável.
                quantField.value = '';
                quantField.disabled = false;
                quantField.placeholder = "Quantidade";
                costFields.forEach(fieldId => {
                    document.getElementById(fieldId).disabled = false;
                });
            }
        } else { // Se for Saída
            costFields.forEach(fieldId => document.getElementById(fieldId).disabled = false);
            quantField.disabled = false;
            quantField.placeholder = "Quantidade";
        }
    }

    function dataExcel(valor) {
        const millis = obterTimestampMillis(valor);
        return millis ? new Date(millis) : null;
    }

    function numeroExcel(valor) {
        if (valor === null || valor === undefined || valor === '') return null;
        const n = Number(valor);
        return Number.isFinite(n) ? n : null;
    }

    function resolverLocalExportacao(mov, product) {
        const locacao = mov.locacao ?? '';
        let localId = mov.localId || '';

        if (!localId && Array.isArray(product.locacoes)) {
            const candidatos = product.locacoes.filter(l => (l.locacao ?? '') === locacao);
            if (candidatos.length === 1) {
                localId = candidatos[0].localId || '';
            }
        }

        return {
            localId,
            localNome: localId ? (configData.locais?.[localId]?.nome || '') : '',
            locacao
        };
    }

    function custoTotalEntradaExportacao(mov) {
        if (mov.custo_total_entrada !== undefined && mov.custo_total_entrada !== null) {
            return numeroExcel(mov.custo_total_entrada) ?? 0;
        }

        const quantidadeCompra = numeroExcel(mov.quantidade_compra ?? mov.quantidade) ?? 0;
        const valorUnitario = numeroExcel(mov.valor_unitario) ?? 0;
        return (quantidadeCompra * valorUnitario)
            + (numeroExcel(mov.icms) ?? 0)
            + (numeroExcel(mov.ipi) ?? 0)
            + (numeroExcel(mov.frete) ?? 0);
    }

    function linhaBaseExportacao(mov) {
        const product = productsMap[mov.productId] || {};
        const local = resolverLocalExportacao(mov, product);
        const fornecedorId = product.fornecedorId || '';

        return {
            Data: mov._dataEfetivaDate || dataExcel(obterDataEfetivaMovimento(mov)),
            Código: product.codigo || '',
            Descrição: product.descricao || '',
            Local: local.localNome,
            Locação: local.locacao,
            Fornecedor: fornecedorId ? (configData.fornecedores?.[fornecedorId]?.nome || '') : '',
            Observação: mov.observacao || '',
            'ID movimentação': mov.id || '',
            'ID produto': mov.productId || '',
            'ID local': local.localId,
            'ID fornecedor': fornecedorId,
            'Editado em': dataExcel(mov.editadoEm),
            'Editado pelo editor integrado': mov.editadoPorEditorIntegrado ? 'Sim' : 'Não',
            'Ajuste de inventário': mov.ajuste_inventario ? 'Sim' : 'Não',
            'Preserva custo médio': mov.preserva_custo_medio ? 'Sim' : 'Não'
        };
    }

    function montarLinhaEntrada(mov) {
        const product = productsMap[mov.productId] || {};
        const base = linhaBaseExportacao(mov);

        return {
            Data: base.Data,
            Tipo: 'ENTRADA',
            Subtipo: mov._search_data?.subTipo || '',
            Código: base.Código,
            Descrição: base.Descrição,
            'Unidade de compra': mov.un_compra || product.un || '',
            'Quantidade de compra': numeroExcel(mov.quantidade_compra ?? mov.quantidade),
            'Unidade de estoque': product.un || mov._search_data?.un || '',
            'Quantidade no estoque': numeroExcel(mov.quantidade),
            Local: base.Local,
            Locação: base.Locação,
            Fornecedor: base.Fornecedor,
            'Nº NF': mov.nf || '',
            'Item NF-e': mov.nItem || '',
            'Valor unitário de entrada': numeroExcel(mov.valor_unitario),
            'Valor unitário no estoque': numeroExcel(mov.valorUnitEstoque),
            'ICMS total': numeroExcel(mov.icms),
            'IPI total': numeroExcel(mov.ipi),
            'Frete total': numeroExcel(mov.frete),
            'Custo total da entrada': custoTotalEntradaExportacao(mov),
            'Custo médio unitário': numeroExcel(mov.custoUnitario),
            'Custo total da movimentação': numeroExcel(mov.custoTotal),
            Observação: base.Observação,
            'ID movimentação': base['ID movimentação'],
            'ID produto': base['ID produto'],
            'ID local': base['ID local'],
            'ID fornecedor': base['ID fornecedor'],
            'ID subtipo': mov.tipo_entradaId || '',
            'Editado em': base['Editado em'],
            'Editado pelo editor integrado': base['Editado pelo editor integrado'],
            'Ajuste de inventário': base['Ajuste de inventário'],
            'Preserva custo médio': base['Preserva custo médio']
        };
    }

    function montarLinhaSaida(mov) {
        const product = productsMap[mov.productId] || {};
        const base = linhaBaseExportacao(mov);

        return {
            Data: base.Data,
            Tipo: 'SAÍDA',
            Subtipo: mov._search_data?.subTipo || '',
            Código: base.Código,
            Descrição: base.Descrição,
            Unidade: product.un || mov._search_data?.un || '',
            Quantidade: numeroExcel(mov.quantidade),
            Local: base.Local,
            Locação: base.Locação,
            Requisitante: mov.requisitante || '',
            Obra: mov._search_data?.obraId || '',
            'Custo médio unitário': numeroExcel(mov.custoUnitario),
            'Custo total da movimentação': numeroExcel(mov.custoTotal),
            Observação: base.Observação,
            'ID movimentação': base['ID movimentação'],
            'ID produto': base['ID produto'],
            'ID local': base['ID local'],
            'ID subtipo': mov.tipo_saidaId || '',
            'ID obra': mov.obraId || '',
            'Editado em': base['Editado em'],
            'Editado pelo editor integrado': base['Editado pelo editor integrado'],
            'Ajuste de inventário': base['Ajuste de inventário'],
            'Preserva custo médio': base['Preserva custo médio']
        };
    }

    function prepararAbaExcel(rows, larguras) {
        const worksheet = XLSX.utils.json_to_sheet(rows, { cellDates: true });

        if (worksheet['!ref']) {
            worksheet['!autofilter'] = { ref: worksheet['!ref'] };
            const range = XLSX.utils.decode_range(worksheet['!ref']);
            for (let row = 1; row <= range.e.r; row += 1) {
                const dataCell = worksheet[XLSX.utils.encode_cell({ r: row, c: 0 })];
                if (dataCell && dataCell.t === 'd') {
                    dataCell.z = 'dd/mm/yyyy hh:mm';
                }
            }
        }

        worksheet['!cols'] = larguras.map(wch => ({ wch }));
        return worksheet;
    }

    function exportarMovimentacoesExcel() {
        if (typeof XLSX === 'undefined') {
            showInfoModal('Não foi possível carregar o gerador de Excel. Atualize a página e tente novamente.');
            return;
        }

        const entradas = currentFilteredMovements
            .filter(mov => mov.tipo === 'entrada')
            .map(montarLinhaEntrada);

        const saidas = currentFilteredMovements
            .filter(mov => mov.tipo === 'saida')
            .map(montarLinhaSaida);

        if (!entradas.length && !saidas.length) {
            showInfoModal('Não há movimentações de entrada ou saída para exportar com os filtros atuais.');
            return;
        }

        const workbook = XLSX.utils.book_new();

        if (entradas.length) {
            const wsEntradas = prepararAbaExcel(
                entradas,
                [20, 11, 22, 16, 46, 18, 20, 18, 20, 22, 18, 26, 14, 12, 22, 22, 16, 16, 16, 22, 21, 24, 40, 24, 24, 22, 22, 22, 20, 26, 20, 20]
            );
            XLSX.utils.book_append_sheet(workbook, wsEntradas, 'Entradas');
        }

        if (saidas.length) {
            const wsSaidas = prepararAbaExcel(
                saidas,
                [20, 11, 22, 16, 46, 14, 14, 22, 18, 24, 26, 21, 24, 40, 24, 24, 22, 22, 22, 20, 26, 20, 20]
            );
            XLSX.utils.book_append_sheet(workbook, wsSaidas, 'Saídas');
        }

        const totalEntradas = entradas.reduce((acc, row) => acc + (row['Custo total da movimentação'] || 0), 0);
        const totalSaidas = saidas.reduce((acc, row) => acc + (row['Custo total da movimentação'] || 0), 0);
        const resumo = [
            { Indicador: 'Entradas exportadas', Valor: entradas.length },
            { Indicador: 'Saídas exportadas', Valor: saidas.length },
            { Indicador: 'Valor total das entradas', Valor: totalEntradas },
            { Indicador: 'Valor total das saídas', Valor: totalSaidas },
            { Indicador: 'Exportado em', Valor: new Date() }
        ];
        const wsResumo = XLSX.utils.json_to_sheet(resumo, { cellDates: true });
        wsResumo['!cols'] = [{ wch: 30 }, { wch: 24 }];
        XLSX.utils.book_append_sheet(workbook, wsResumo, 'Resumo');

        workbook.Props = {
            Title: 'Movimentações de estoque',
            Subject: 'Entradas e saídas filtradas na tela de Movimentações',
            Author: 'Sistema de Controle de Estoque',
            CreatedDate: new Date()
        };

        const agora = new Date();
        const stamp = [
            agora.getFullYear(),
            String(agora.getMonth() + 1).padStart(2, '0'),
            String(agora.getDate()).padStart(2, '0')
        ].join('-') + '_' + [
            String(agora.getHours()).padStart(2, '0'),
            String(agora.getMinutes()).padStart(2, '0')
        ].join('-');

        XLSX.writeFile(workbook, `movimentacoes_entrada_saida_${stamp}.xlsx`, {
            compression: true,
            cellDates: true
        });
    }

    if (btnExportarMovimentacoes) {
        btnExportarMovimentacoes.addEventListener('click', exportarMovimentacoesExcel);
    }

    // --- Lógica da Tabela de Histórico ---
    function updateTable() {
        let processedMovements = allMovements.map(mov => {
            const product = productsMap[mov.productId] || {};
            const dataEfetiva = obterDataEfetivaMovimento(mov);
            const dataEfetivaMillis = obterTimestampMillis(dataEfetiva);
            const dataEfetivaDate = dataEfetivaMillis ? new Date(dataEfetivaMillis) : null;
            let custoUnitario = 0;
            if (mov.tipo === 'entrada' && mov.quantidade > 0) {
                let valorTotal;
                if (mov.custo_total_entrada !== undefined) {
                    valorTotal = mov.custo_total_entrada;
                } else {
                    valorTotal = (mov.quantidade_compra * (mov.valor_unitario || 0)) + (mov.icms || 0) + (mov.ipi || 0) + (mov.frete || 0);
                }
                custoUnitario = valorTotal / mov.quantidade;
            } else if (mov.tipo === 'saida' || mov.tipo === 'reserva') {
                // Para reservas, usamos o valor salvo ou o do produto (fallback visual)
                custoUnitario = mov.valorMedioHistorico || product.valorMedio || 0;
            }

            const isXmlImport = mov.observacao && mov.observacao.includes('Importado via XML');
            let subTipo = '-';
            if (isXmlImport) {
                subTipo = 'Importação NF';
            } else if (mov.tipo === 'entrada' && mov.tipo_entradaId) {
                subTipo = configData.tipos_entrada?.[mov.tipo_entradaId]?.nome || 'N/A';
            } else if (mov.tipo === 'saida' && mov.tipo_saidaId) {
                subTipo = configData.tipos_saida?.[mov.tipo_saidaId]?.nome || 'N/A';
            }

            let icmsUnit = 0, ipiUnit = 0, freteUnit = 0;
            if (isXmlImport && mov.quantidade_compra > 0) {
                icmsUnit = (mov.icms || 0) / mov.quantidade_compra;
                ipiUnit = (mov.ipi || 0) / mov.quantidade_compra;
                freteUnit = (mov.frete || 0) / mov.quantidade_compra;
            }

            const quantidadeDisplay = isXmlImport ? mov.quantidade_compra : mov.quantidade;
            const unidadeDisplay = mov.un_compra || product.un;

            const custoTotal = custoUnitario * mov.quantidade;
            let valorUnitEstoque = 0;
            if (mov.tipo === 'entrada' && product.conversaoId && configData.conversoes[product.conversaoId]) {
                const conversao = configData.conversoes[product.conversaoId];
                const fator_qtd_compra = parseFloat(String(conversao.qtd_compra).replace(',', '.'));
                valorUnitEstoque = fator_qtd_compra * (mov.valor_unitario || 0);
            }

            const processedMov = {
                ...mov,
                _dataEfetivaMillis: dataEfetivaMillis,
                _dataEfetivaDate: dataEfetivaDate,
                valorUnitEstoque: valorUnitEstoque,
                custoUnitario: custoUnitario,
                custoTotal: custoTotal,
                icmsUnit: icmsUnit,
                ipiUnit: ipiUnit,
                freteUnit: freteUnit,
                _search_data: {
                    data: dataEfetivaDate ? dataEfetivaDate.toLocaleString('pt-BR') : '',
                    tipo: mov.tipo || '',
                    subTipo: subTipo,
                    codigo: product.codigo || '',
                    descricao: product.descricao || '',
                    un: unidadeDisplay || '',
                    quantidade: quantidadeDisplay?.toString() || '',
                    nf: mov.nf || '',
                    valor_unitario: (mov.valor_unitario || 0).toString(),
                    valor_unit_estoque: (mov.valorUnitEstoque || 0).toString(),
                    icms: (mov.icms || 0).toString(),
                    ipi: (mov.ipi || 0).toString(),
                    frete: (mov.frete || 0).toString(),
                    custoUnitario: custoUnitario > 0 ? custoUnitario.toFixed(3) : '0.000',
                    custoTotal: mov.custoTotal > 0 ? mov.custoTotal.toFixed(2) : '0.00',
                    requisitante: mov.requisitante || '',
                    obraId: configData.obras?.[mov.obraId]?.nome || '',
                    observacao: mov.observacao || '',
                    fornecedorId: product.fornecedorId || ''
                }
            };
            return processedMov;
        });

        let filteredMovements = processedMovements.filter(mov => {
            // Lógica de filtro de data (CORRIGIDA)
            const startDateString = filterState['data-inicio'];
            const endDateString = filterState['data-fim'];
            const moveDate = mov._dataEfetivaDate || null;

            if (startDateString || endDateString) {
                if (!moveDate) return false; // Se há filtro de data, mas o movimento não tem data, ele é filtrado.

                const moveDateOnly = new Date(moveDate.getFullYear(), moveDate.getMonth(), moveDate.getDate());

                if (startDateString) {
                    const [year, month, day] = startDateString.split('-').map(Number);
                    const startDate = new Date(year, month - 1, day);
                    if (moveDateOnly < startDate) return false;
                }
                if (endDateString) {
                    const [year, month, day] = endDateString.split('-').map(Number);
                    const endDate = new Date(year, month - 1, day);
                    if (moveDateOnly > endDate) return false;
                }
            }
            // Lógica para outros filtros
            for (const column in filterState) {
                // Pula as chaves de data que já foram tratadas
                if (column === 'data-inicio' || column === 'data-fim') continue;

                const filterValue = filterState[column];
                if (!filterValue) continue;

                const lowerCaseFilterValue = filterValue.toLowerCase();
                const cellValue = mov._search_data[column];

                if (column === 'fornecedorId') {
                    if (cellValue !== filterValue) {
                        return false;
                    }
                } else if (column === 'nf') {
                    const lowerCaseCellValue = cellValue?.toLowerCase();
                    if (lowerCaseCellValue === undefined || !lowerCaseCellValue.includes(lowerCaseFilterValue)) {
                        return false;
                    }
                } else {
                    const lowerCaseCellValue = cellValue?.toLowerCase();
                    if (lowerCaseCellValue === undefined || !lowerCaseCellValue.includes(lowerCaseFilterValue)) {
                        return false;
                    }
                }
            }
            return true;
        });

        filteredMovements.sort((a, b) => {
            let valA = a._search_data[sortState.column];
            let valB = b._search_data[sortState.column];
            if (sortState.column === 'data') {
                valA = a._dataEfetivaMillis || 0;
                valB = b._dataEfetivaMillis || 0;
            }
            const numericColumns = ['quantidade', 'valor_unitario', 'icms', 'ipi', 'frete', 'custoUnitario', 'custoTotal'];
            if (numericColumns.includes(sortState.column)) {
                valA = parseFloat(valA) || 0;
                valB = parseFloat(valB) || 0;
            }
            if (valA < valB) return sortState.direction === 'asc' ? -1 : 1;
            if (valA > valB) return sortState.direction === 'asc' ? 1 : -1;
            return 0;
        });

        currentFilteredMovements = filteredMovements;
        if (btnExportarMovimentacoes) {
            btnExportarMovimentacoes.disabled = !filteredMovements.some(mov => mov.tipo === 'entrada' || mov.tipo === 'saida');
        }

        renderTable(filteredMovements);
    }

    function renderTable(data) {
        // Update header classes for visual indicators
        const headers = document.querySelectorAll('#headers-row .sortable');
        headers.forEach(header => {
            header.classList.remove('sort-asc', 'sort-desc');
            if (header.dataset.column === sortState.column) {
                header.classList.add(sortState.direction === 'asc' ? 'sort-asc' : 'sort-desc');
            }
        });

        tableBody.innerHTML = '';
        let totalEntrada = 0;
        let totalSaida = 0;

        data.forEach(mov => {
            if (mov.tipo === 'entrada') {
                if (mov.custoTotal && mov.custoTotal > 0) {
                    totalEntrada += mov.custoTotal;
                }
            } else if (mov.tipo === 'saida') {
                // Ensure reservations are not counted as saida here if they slipped through
                if (mov.custoTotal && mov.custoTotal > 0) {
                    totalSaida += mov.custoTotal;
                }
            }
            // Reservations and cancellations are ignored for totals

            const row = document.createElement('tr');
            const searchData = mov._search_data;
            const product = productsMap[mov.productId] || {};
            const standardUnit = product.un || '';

            let quantidadeCellHtml = '';
            // Use toFixed to avoid floating point comparison issues
            const qtyCompra = mov.quantidade_compra ? Number(mov.quantidade_compra).toFixed(4) : null;
            const qtyEstoque = mov.quantidade ? Number(mov.quantidade).toFixed(4) : null;

            const nfFracionavel = mov.tipo === 'entrada' &&
                mov.observacao?.includes('Importado via XML') && unidadeFracionavelNfe(standardUnit);
            if (nfFracionavel) {
                const compra = Number(mov.quantidade_compra);
                const estoque = Number(mov.quantidade);
                quantidadeCellHtml = compra > 0 && mov.un_compra && compra !== estoque
                    ? `${formatarQuantidadeNfe(compra)} ${mov.un_compra} <span style="color: red; font-weight: bold;">&rarr;</span> ${formatarQuantidadeNfe(estoque)} ${standardUnit}`
                    : formatarQuantidadeNfe(estoque);
            } else if (mov.tipo === 'entrada' && qtyCompra && mov.un_compra && qtyCompra !== qtyEstoque) {
                quantidadeCellHtml = `${Number(mov.quantidade_compra).toLocaleString('pt-BR')} ${mov.un_compra} <span style="color: red; font-weight: bold;">&rarr;</span> ${Number(mov.quantidade).toLocaleString('pt-BR', { minimumFractionDigits: 3, maximumFractionDigits: 3 })} ${standardUnit}`;
            } else {
                quantidadeCellHtml = Number(mov.quantidade).toLocaleString('pt-BR');
            }

            const valorUnitarioFmt = mov.valor_unitario ? parseFloat(mov.valor_unitario).toFixed(3).replace('.', ',') : '-';
            const valorUnitEstoqueFmt = mov.valorUnitEstoque > 0 ? mov.valorUnitEstoque.toFixed(2).replace('.', ',') : '-';
            const icmsFmt = mov.icms ? parseFloat(mov.icms).toFixed(2).replace('.', ',') : '-';
            const ipiFmt = mov.ipi ? parseFloat(mov.ipi).toFixed(2).replace('.', ',') : '-';
            const freteFmt = mov.frete ? parseFloat(mov.frete).toFixed(2).replace('.', ',') : '-';
            const custoUnitarioFmt = mov.custoUnitario > 0 ? mov.custoUnitario.toFixed(3).replace('.', ',') : '-';
            const custoTotalFmt = mov.custoTotal > 0 ? mov.custoTotal.toFixed(2).replace('.', ',') : '-';

            const icmsTitle = mov.icmsUnit > 0 ? `Valor Unit.: ${mov.icmsUnit.toFixed(2).replace('.', ',')}` : '';
            const ipiTitle = mov.ipiUnit > 0 ? `Valor Unit.: ${mov.ipiUnit.toFixed(2).replace('.', ',')}` : '';
            const freteTitle = mov.freteUnit > 0 ? `Valor Unit.: ${mov.freteUnit.toFixed(2).replace('.', ',')}` : '';

            row.innerHTML = `
                <td>${searchData.data}</td>
                <td class="${searchData.tipo}">${searchData.tipo === 'reserva_cancelada' ? 'RESERVA CANCELADA' : searchData.tipo.toUpperCase()}</td>
                <td>${searchData.subTipo}</td>
                <td>${searchData.codigo || 'N/A'}</td>
                <td>${searchData.descricao || 'Produto não encontrado'}</td>
                <td>${searchData.un || 'N/A'}</td>
                <td>${quantidadeCellHtml}</td>
                <td>${searchData.nf || '-'}</td>
                <td>${valorUnitarioFmt}</td>
                <td>${valorUnitEstoqueFmt}</td>
                <td title="${icmsTitle}">${icmsFmt}</td>
                <td title="${ipiTitle}">${ipiFmt}</td>
                <td title="${freteTitle}">${freteFmt}</td>
                <td>${custoUnitarioFmt}</td>
                <td>${custoTotalFmt}</td>
                <td>${searchData.requisitante || '-'}</td>
                <td>${searchData.obraId || '-'}</td>
                <td>${searchData.observacao || '-'}</td>
            `;
            tableBody.appendChild(row);
        });

        const totalEntradaEl = document.getElementById('total-entrada-valor');
        if (totalEntradaEl) {
            totalEntradaEl.textContent = totalEntrada.toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' });
        }

        const totalSaidaEl = document.getElementById('total-saida-valor');
        if (totalSaidaEl) {
            totalSaidaEl.textContent = totalSaida.toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' });
        }
    }

    async function handleToggleChange() {
        const isEntrada = toggle.checked;
        btnImportarXml.style.display = isEntrada ? 'inline-block' : 'none';
        btnTransferencia.style.display = isEntrada ? 'none' : 'inline-block';
        const btnBulkTransfer = document.getElementById('btn-bulk-transfer');
        if (btnBulkTransfer) btnBulkTransfer.style.display = isEntrada ? 'none' : 'inline-block';
        entradaFields.forEach(el => el.style.display = isEntrada ? '' : 'none');
        saidaFields.forEach(el => el.style.display = isEntrada ? 'none' : '');

        if (isEntrada) {
            btnMovimentacao.textContent = 'Confirmar Entrada';
            btnMovimentacao.className = 'btn btn-success';
            document.getElementById('toggle-label-entrada').style.fontWeight = 'bold';
            document.getElementById('toggle-label-entrada').style.color = '#198754';
            document.getElementById('toggle-label-saida').style.fontWeight = 'normal';
            document.getElementById('toggle-label-saida').style.color = '#6c757d';
        } else {
            btnMovimentacao.textContent = 'Confirmar Saída';
            btnMovimentacao.className = 'btn btn-danger';
            document.getElementById('toggle-label-saida').style.fontWeight = 'bold';
            document.getElementById('toggle-label-saida').style.color = '#dc3545';
            document.getElementById('toggle-label-entrada').style.fontWeight = 'normal';
            document.getElementById('toggle-label-entrada').style.color = '#6c757d';
        }
        await updateProductInfo();
        toggleObraRequirement();
        toggleValorUnitarioRequirement();
        restoreLembrarValues();
    }

    toggle.addEventListener('change', handleToggleChange);
    document.getElementById('mov-tipo-entrada').addEventListener('change', toggleObraRequirement);
    document.getElementById('mov-tipo-saida').addEventListener('change', toggleObraRequirement);
    document.getElementById('mov-tipo-entrada').addEventListener('change', toggleValorUnitarioRequirement);

    let movimentacaoEmProcessamento = false;

    formMovimentacao.addEventListener('submit', async (e) => {
        e.preventDefault();

        if (movimentacaoEmProcessamento) {
            return;
        }

        movimentacaoEmProcessamento = true;
        btnMovimentacao.disabled = true;

        try {
        const isEntrada = toggle.checked;
        const productId = document.getElementById('mov-produto-id').value;
        const rawLocacao = document.getElementById('mov-locacao').value;
        const locacaoSelecionada = rawLocacao === "_EMPTY_" ? "" : rawLocacao;
        const localSelecionado = document.getElementById('mov-local').value;
        const quantidade = parseFloat(document.getElementById('mov-quantidade').value);

        if (isEntrada) {
            if (!productId || isNaN(quantidade) || quantidade <= 0) {
                alert('Por favor, preencha o produto e a quantidade corretamente.');
                return;
            }
        } else { // Saída
            const product = productsMap[productId];
            if (!product) {
                alert('Por favor, selecione um produto válido.');
                return;
            }

            // Verifica se existem locações REAIS (com nome) cadastradas para o produto.
            const hasRealLocacoes = product.locacoes && product.locacoes.some(l => l.locacao);

            if (isNaN(quantidade) || quantidade <= 0) {
                alert('Para saídas, a quantidade é obrigatória.');
                return;
            }

            // A locação só é obrigatória se o produto tiver locações cadastradas.
            if (hasRealLocacoes && rawLocacao === "") {
                alert('Para produtos com locação, a locação é obrigatória para saídas.');
                return;
            }
        }


        if (isEntrada) {
            const tipoEntradaId = document.getElementById('mov-tipo-entrada').value;
            if (!tipoEntradaId) {
                alert('Por favor, selecione o Tipo de Entrada.');
                return;
            }

            const tipoEntradaConfig = configData.tipos_entrada[tipoEntradaId];
            const ehImplementacao = normalizarTexto(tipoEntradaConfig?.nome) === 'implementacao';

            // Implementação é exclusivamente a primeira entrada do produto.
            // A checagem histórica cobre produtos antigos que ainda não possuem a flag teveEntrada.
            if (ehImplementacao) {
                const movimentosProduto = await getDocs(
                    query(collection(db, 'movimentacoes'), where('productId', '==', productId))
                );
                const jaPossuiEntrada = movimentosProduto.docs.some(item => item.data()?.tipo === 'entrada');
                if (jaPossuiEntrada) {
                    throw new Error('Entrada de Implementação bloqueada: este produto já possui uma entrada registrada no histórico.');
                }
            }

            // LÓGICA DE ENTRADA NORMAL (a lógica de sobra foi ignorada por enquanto)
            try {
                await runTransaction(db, async (transaction) => {
                    const productRef = doc(db, 'produtos', productId);
                    const productDoc = await transaction.get(productRef);
                    if (!productDoc.exists()) { throw new Error("Produto não encontrado!"); }

                    const productData = productDoc.data();
                    let locacoes = productData.locacoes || [];

                    // Lógica de conversão condicional
                    const conversaoId = productData.conversaoId;
                    let quantidadeParaEstoque = quantidade;

                    if (conversaoId) {
                        const conversaoRef = doc(db, 'conversoes', conversaoId);
                        const conversaoDoc = await transaction.get(conversaoRef);
                        if (conversaoDoc.exists()) {
                            const regra = conversaoDoc.data();
                            const selectedUnit = document.getElementById('mov-unidade-selecao').value;
                            const purchaseUnit = regra.medida_compra;

                            // Only run conversion if the selected unit is the purchase unit
                            if (selectedUnit === purchaseUnit) {
                                const fator_qtd_compra = parseFloat(String(regra.qtd_compra).replace(',', '.'));
                                const fator_qtd_padrao = parseFloat(String(regra.qtd_padrao).replace(',', '.'));
                                if (fator_qtd_compra > 0) {
                                    quantidadeParaEstoque = (quantidade / fator_qtd_compra) * fator_qtd_padrao;
                                }
                            }
                        }
                    }

                    // Segunda barreira, dentro da transação: impede corrida com outra
                    // entrada salva entre a validação histórica acima e este commit.
                    if (ehImplementacao && productData.teveEntrada === true) {
                        throw new Error('Entrada de Implementação bloqueada: este produto já possui uma entrada registrada.');
                    }

                    // Toda entrada passa a marcar o produto atomicamente. Isso torna a
                    // regra de Implementação segura também contra submissões concorrentes.
                    const updateProdutoEntrada = { teveEntrada: true };
                    if (tipoEntradaConfig && tipoEntradaConfig.movimenta_estoque == true) {
                        if (localSelecionado) {
                            // Se um local (e, por extensão, uma locação) for selecionado, atualiza o estoque nessa locação
                            const locacaoIndex = locacoes.findIndex(l => l.localId === localSelecionado && l.locacao === locacaoSelecionada);
                            if (locacaoIndex === -1) {
                                throw new Error("A combinação de Local e Locação selecionada não foi encontrada no cadastro do produto.");
                            }
                            locacoes[locacaoIndex].estoque = (locacoes[locacaoIndex].estoque || 0) + quantidadeParaEstoque;
                            updateProdutoEntrada.locacoes = locacoes;
                        } else {
                            // Se nenhum local for selecionado, atualiza o estoque geral (sem locação)
                            updateProdutoEntrada.estoque = (productData.estoque || 0) + quantidadeParaEstoque;
                        }
                    }
                    transaction.update(productRef, updateProdutoEntrada);

                    // Cálculo de custo. Inventário sempre herda o custo médio vigente.
                    const ehInventario = normalizarTexto(tipoEntradaConfig?.nome) === 'inventario';
                    let valorUnitario = parseFloat(document.getElementById('mov-valor-unitario').value) || 0;
                    const icms = parseFloat(document.getElementById('mov-icms').value) || 0;
                    const ipi = parseFloat(document.getElementById('mov-ipi').value) || 0;
                    const frete = parseFloat(document.getElementById('mov-frete').value) || 0;

                    if (ehInventario) {
                        valorUnitario = Number(productData.valorMedio) || 0;
                        if (valorUnitario <= 0) {
                            throw new Error('Inventário não pode ser lançado sem custo médio válido. Execute a migração ou informe uma implementação inicial.');
                        }
                    }

                    const quantidadeCompraMovimento = ehInventario ? quantidadeParaEstoque : quantidade;
                    let custoTotalEntrada = ehInventario
                        ? quantidadeParaEstoque * valorUnitario
                        : (quantidade * valorUnitario) + icms + ipi + frete;

                    // Criação do documento de movimentação
                    const selectedUnit = document.getElementById('mov-unidade-selecao').value;
                    const movementRef = doc(collection(db, 'movimentacoes'));
                    const movementData = {
                        tipo: 'entrada',
                        productId,
                        locacao: locacaoSelecionada,
                        localId: localSelecionado,
                        un_compra: selectedUnit || productData.un, // Salva a unidade de compra selecionada
                        data: serverTimestamp(),
                        tipo_entradaId: tipoEntradaId,
                        nf: document.getElementById('mov-nf').value,
                        valor_unitario: valorUnitario,
                        icms: icms,
                        ipi: ipi,
                        frete: frete,
                        observacao: document.getElementById('mov-observacao-entrada').value,
                        quantidade: quantidadeParaEstoque,
                        quantidade_compra: quantidadeCompraMovimento,
                        custo_total_entrada: custoTotalEntrada,
                        ...(ehInventario ? {
                            valorMedioHistorico: valorUnitario,
                            ajuste_inventario: true,
                            preserva_custo_medio: true
                        } : {})
                    };
                    transaction.set(movementRef, movementData);
                });
                alert('Entrada registrada com sucesso!');

                // Após a transação, verifica se precisa atualizar o custo médio
                if (tipoEntradaConfig && tipoEntradaConfig.recalcula_custo_medio) {
                    await atualizarCustoMedioProduto(productId);
                }

                // ATUALIZA O MAPA DE PRODUTOS LOCAL (FORMA ROBUSTA)
                const productRef = doc(db, 'produtos', productId);
                const updatedDoc = await getDoc(productRef);
                if (updatedDoc.exists()) {
                    productsMap[productId] = { id: productId, ...updatedDoc.data() };
                }

                saveLembrarValues();
                formMovimentacao.reset();
                restoreLembrarValues();
                handleToggleChange();
            } catch (error) {
                console.error("Erro na transação de entrada:", error);
                showInfoModal(error.message);
            }
        } else { // Saída
            const tipoSaidaId = document.getElementById('mov-tipo-saida').value;
            if (!tipoSaidaId) {
                alert('Por favor, selecione o Tipo de Saída.');
                return;
            }
            const tipoSaidaConfig = configData.tipos_saida[tipoSaidaId];

            if (tipoSaidaConfig && tipoSaidaConfig.reservar_estoque == true) {
                // Lógica de Reserva
                try {
                    // Validar se tem locação selecionada se o produto tiver locações
                    const productData = productsMap[productId];
                    const hasRealLocacoes = productData.locacoes && productData.locacoes.some(l => l.locacao);

                    if (hasRealLocacoes && rawLocacao === "") {
                         alert('Para produtos com locação, a locação é obrigatória para fazer a reserva.');
                         return;
                    }

                    // Busca o produto atualizado para obter o valorMedio
                    const productDocForReserva = await getDoc(doc(db, 'produtos', productId));
                    const pDataReserva = productDocForReserva.exists() ? productDocForReserva.data() : productData;
                    const valorMedioReserva = pDataReserva.valorMedio || 0;

                    await addDoc(collection(db, 'movimentacoes'), {
                        tipo: 'reserva',
                        productId,
                        locacao: locacaoSelecionada || '', // Garante que salva o local, mesmo que vazio
                        quantidade,
                        data: serverTimestamp(),
                        tipo_saidaId: tipoSaidaId,
                        requisitante: document.getElementById('mov-requisitante').value,
                        obraId: document.getElementById('mov-obra').value,
                        observacao: document.getElementById('mov-observacao-saida').value,
                        valorMedioHistorico: valorMedioReserva,
                        custoTotal: valorMedioReserva * quantidade
                    });
                    alert('Reserva registrada com sucesso!');
                    saveLembrarValues();
                    formMovimentacao.reset();
                    restoreLembrarValues();
                    handleToggleChange();
                } catch (error) {
                    console.error("Erro ao registrar reserva:", error);
                    showInfoModal(error.message);
                }
            } else {
                // Lógica de Saída Normal
                // Validação de estoque ANTES da transação
                const productData = productsMap[productId];
            const locacaoData = productData.locacoes.find(l => l.locacao === locacaoSelecionada && l.localId === localSelecionado);
                if (!locacaoData || (locacaoData.estoque || 0) < quantidade) {
                    alert(`Estoque insuficiente na locação ${locacaoSelecionada}! Disponível: ${locacaoData?.estoque || 0}`);
                    return;
                }

                try {
                    await runTransaction(db, async (transaction) => {
                        const productRef = doc(db, 'produtos', productId);
                        const productDoc = await transaction.get(productRef);
                        if (!productDoc.exists()) throw new Error("Produto não encontrado!");

                        const pData = productDoc.data();
                        const locacoes = pData.locacoes || [];
                    const locacaoIndex = locacoes.findIndex(l => l.locacao === locacaoSelecionada && l.localId === localSelecionado);

                        if (locacaoIndex === -1) {
                            throw new Error("Locação selecionada não encontrada no produto.");
                        }

                        // A verificação do tipo de saída já foi feita, aqui só verificamos se movimenta estoque
                        if (tipoSaidaConfig && tipoSaidaConfig.movimenta_estoque == true) {
                            // Re-valida o estoque dentro da transação para segurança
                            if ((locacoes[locacaoIndex].estoque || 0) < quantidade) {
                               throw new Error(`Estoque insuficiente na locação ${locacaoSelecionada}! Disponível: ${locacoes[locacaoIndex].estoque || 0}`);
                            }
                            locacoes[locacaoIndex].estoque -= quantidade;
                            transaction.update(productRef, { locacoes: locacoes });
                        }

                        const movementRef = doc(collection(db, 'movimentacoes'));
                        const custoMedioSaida = Number(pData.valorMedio) || 0;
                        const ehInventarioSaida = normalizarTexto(tipoSaidaConfig?.nome) === 'inventario';
                        transaction.set(movementRef, {
                            tipo: 'saida',
                            productId,
                            locacao: locacaoSelecionada,
                            quantidade,
                            data: serverTimestamp(),
                            tipo_saidaId: tipoSaidaId,
                            requisitante: document.getElementById('mov-requisitante').value,
                            obraId: document.getElementById('mov-obra').value,
                            observacao: document.getElementById('mov-observacao-saida').value,
                            valorMedioHistorico: custoMedioSaida,
                            custoTotal: quantidade * custoMedioSaida,
                            ...(ehInventarioSaida ? {
                                ajuste_inventario: true,
                                preserva_custo_medio: true
                            } : {})
                        });
                    });
                    alert('Saída registrada com sucesso!');

                    // ATUALIZA O MAPA DE PRODUTOS LOCAL (FORMA ROBUSTA)
                    // Recarrega os dados do produto do banco de dados para garantir consistência.
                    const productRef = doc(db, 'produtos', productId);
                    const updatedDoc = await getDoc(productRef);
                    if (updatedDoc.exists()) {
                        productsMap[productId] = { id: productId, ...updatedDoc.data() };
                    }
                    saveLembrarValues();
                    formMovimentacao.reset();
                    restoreLembrarValues();
                    handleToggleChange();
                } catch (error) {
                    console.error("Erro ao registrar saída:", error);
                    showInfoModal(error.message);
                }
            }
        }
        } catch (error) {
            console.error('Erro ao processar movimentação:', error);
            showInfoModal(error.message || 'Falha ao processar movimentação.');
        } finally {
            movimentacaoEmProcessamento = false;
            btnMovimentacao.disabled = false;
        }
    });


    // --- LÓGICA PARA TRANSFERÊNCIA DE ESTOQUE ---
    const transferenciaModal = document.getElementById('transferencia-modal');
    const btnTransferencia = document.getElementById('btn-transferencia');
    const closeTransferenciaModal = document.getElementById('transferencia-modal-close');
    const formTransferencia = document.getElementById('form-transferencia');

    // Updated elements for product search
    const transfProdutoSearch = document.getElementById('transf-produto-search');
    const transfProdutoId = document.getElementById('transf-produto-id');
    const transfProdutoResults = document.getElementById('transf-produto-results');

    const transfOrigemSelect = document.getElementById('transf-locacao-origem');
    const btnAddDestination = document.getElementById('btn-add-destination');
    const destinationsList = document.getElementById('destinations-list');
    const transfTotalDisplay = document.getElementById('transf-total-display');

    // Abre o modal
    btnTransferencia.addEventListener('click', () => {
        transferenciaModal.style.display = 'block';
    });

    // Fecha o modal
    const closeTransferencia = () => {
        transferenciaModal.style.display = 'none';
        // Limpar campos
        transfProdutoSearch.value = '';
        transfProdutoId.value = '';
        transfProdutoResults.innerHTML = '';
        transfProdutoResults.style.display = 'none';
        // Resetar UI de transferência
        transfOrigemSelect.innerHTML = '<option value="">Origem...</option>';
        transfOrigemSelect.disabled = true;
        destinationsList.innerHTML = '';
        updateTotalTransferencia();
        document.getElementById('transf-estoque-origem-display').textContent = '0';
        document.getElementById('transf-codigo-display').textContent = '-';
        document.getElementById('transf-descricao-display').textContent = '-';
    };
    closeTransferenciaModal.addEventListener('click', closeTransferencia);
    const btnCancelarTransferencia = document.getElementById('btn-cancelar-transferencia');
    if (btnCancelarTransferencia) {
        btnCancelarTransferencia.addEventListener('click', closeTransferencia);
    }

    // Lógica de busca de produto para transferência
    const showAndFilterTransferProducts = () => {
        const searchTerm = transfProdutoSearch.value.toLowerCase();
        transfProdutoResults.innerHTML = '';
        transfProdutoResults.style.display = 'none';

        if (searchTerm.length < 1) return;

        const filteredProducts = Object.values(productsMap).filter(p =>
            p.codigo.toLowerCase().includes(searchTerm) ||
            p.descricao.toLowerCase().includes(searchTerm)
        );

        if (filteredProducts.length > 0) {
            transfProdutoResults.style.display = 'block';
            filteredProducts.forEach(p => {
                const div = document.createElement('div');
                div.className = 'search-result-item';
                div.textContent = `${p.codigo} - ${p.descricao}`;
                div.dataset.id = p.id;
                div.style.padding = '8px';
                div.style.cursor = 'pointer';
                div.addEventListener('mouseover', () => div.style.backgroundColor = '#f0f0f0');
                div.addEventListener('mouseout', () => div.style.backgroundColor = 'white');
                transfProdutoResults.appendChild(div);
            });
        }
    };

    transfProdutoSearch.addEventListener('input', showAndFilterTransferProducts);
    transfProdutoSearch.addEventListener('focus', showAndFilterTransferProducts);

    transfProdutoResults.addEventListener('click', (e) => {
         if (e.target.classList.contains('search-result-item')) {
            const productId = e.target.dataset.id;
            const product = productsMap[productId];

            transfProdutoSearch.value = `${product.codigo} - ${product.descricao}`;
            transfProdutoId.value = productId;
            transfProdutoResults.style.display = 'none';

            handleTransferProductSelection(productId);
         }
    });

    // Fecha resultados ao clicar fora
    document.addEventListener('click', (e) => {
        if (!e.target.closest('#transf-produto-search') && !e.target.closest('#transf-produto-results')) {
            transfProdutoResults.style.display = 'none';
        }
    });

    // Lógica de seleção de produto no modal de transferência (Refatorada)
    function handleTransferProductSelection(productId) {
        const product = productsMap[productId];

        // Limpa e desabilita os selects de locação
        transfOrigemSelect.innerHTML = '<option value="">Origem...</option>';
        transfOrigemSelect.disabled = true;
        destinationsList.innerHTML = ''; // Limpa os destinos
        updateTotalTransferencia();
        document.getElementById('transf-estoque-origem-display').textContent = '0';
        document.getElementById('transf-codigo-display').textContent = '-';
        document.getElementById('transf-descricao-display').textContent = '-';

        if (product) {
            document.getElementById('transf-codigo-display').textContent = product.codigo;
            document.getElementById('transf-descricao-display').textContent = product.descricao;

            // Popula locações de ORIGEM (apenas com estoque)
            if (product.locacoes && product.locacoes.length > 0) {
                product.locacoes.forEach(loc => {
                    if (loc.estoque > 0) {
                        const localNome = configData.locais[loc.localId]?.nome || 'Desconhecido';
                        const option = document.createElement('option');
                        // Use JSON for unique identification
                        option.value = JSON.stringify({ localId: loc.localId, locacao: loc.locacao });
                        const locacaoTexto = loc.locacao ? loc.locacao : '';
                        option.textContent = `${locacaoTexto} (${localNome}) (Estoque: ${loc.estoque})`;
                        transfOrigemSelect.appendChild(option);
                    }
                });
            }

            // Adiciona a opção "Sem Origem" se houver estoque sem locação
            if (product.estoque > 0) {
                const option = document.createElement('option');
                option.value = 'sem_origem';
                option.textContent = `Sem Origem (Estoque: ${product.estoque})`;
                transfOrigemSelect.appendChild(option);
            }

            // Habilita o select de origem se houver alguma opção
            if (transfOrigemSelect.options.length > 1) {
                transfOrigemSelect.disabled = false;
            }

            // Adiciona uma linha de destino inicial
            addDestinationRow();
        }
    }

    // Lógica de seleção de locação de origem
    transfOrigemSelect.addEventListener('change', () => {
        const productId = transfProdutoId.value;
        const product = productsMap[productId];
        const origemValue = transfOrigemSelect.value;
        const estoqueDisplay = document.getElementById('transf-estoque-origem-display');

        let origemLocalId = null;
        let origemLocacao = null;

        if (product && origemValue) {
            if (origemValue === 'sem_origem') {
                estoqueDisplay.textContent = product.estoque || '0';
            } else {
                try {
                    const origemObj = JSON.parse(origemValue);
                    origemLocalId = origemObj.localId;
                    origemLocacao = origemObj.locacao;

                    const locacaoData = product.locacoes.find(l => l.localId === origemLocalId && l.locacao === origemLocacao);
                    estoqueDisplay.textContent = locacaoData ? locacaoData.estoque : '0';
                } catch (e) {
                    console.error("Erro ao parsear origem", e);
                    estoqueDisplay.textContent = '0';
                }
            }
        } else {
            estoqueDisplay.textContent = '0';
        }

        // Atualiza todas as linhas de destino para filtrar a origem selecionada
        const destSelects = destinationsList.querySelectorAll('.transf-dest-select');
        destSelects.forEach(select => {
            populateDestinationSelect(select, product, origemValue);
        });
    });

    btnAddDestination.addEventListener('click', () => {
        addDestinationRow();
    });

    function addDestinationRow() {
        const productId = transfProdutoId.value;
        const product = productsMap[productId];
        const origemValue = transfOrigemSelect.value;

        if (!product) return;

        const row = document.createElement('div');
        row.className = 'destination-row';
        // Note: The CSS class .destination-row in style.css handles the grid layout now

        const select = document.createElement('select');
        select.className = 'form-control transf-dest-select';
        select.required = true;

        populateDestinationSelect(select, product, origemValue);

        const input = document.createElement('input');
        input.type = 'number';
        input.className = 'form-control transf-dest-qty';
        input.placeholder = '0.00';
        input.required = true;
        input.step = 'any';
        input.addEventListener('input', updateTotalTransferencia);

        const removeBtn = document.createElement('button');
        removeBtn.type = 'button';
        removeBtn.className = 'btn btn-danger btn-sm';
        removeBtn.innerHTML = '<span class="material-icons" style="font-size: 18px; vertical-align: middle;">delete_outline</span>';
        removeBtn.title = "Remover destino";
        removeBtn.style.height = "38px"; // Match input height
        removeBtn.onclick = () => {
            row.remove();
            updateTotalTransferencia();
        };

        row.appendChild(select);
        row.appendChild(input);
        row.appendChild(removeBtn);

        destinationsList.appendChild(row);
    }

    function populateDestinationSelect(select, product, origemValue) {
        const currentValue = select.value;
        select.innerHTML = '<option value="">Destino...</option>';

        let origemLocalId = null;
        let origemLocacao = null;

        if (origemValue && origemValue !== 'sem_origem') {
             try {
                const o = JSON.parse(origemValue);
                origemLocalId = o.localId;
                origemLocacao = o.locacao;
            } catch (e) {}
        }

        if (product && product.locacoes) {
            product.locacoes.forEach(loc => {
                try {
                    // Se a origem for uma locação, não a mostre no destino
                    if (origemValue !== 'sem_origem' && String(loc.localId) === String(origemLocalId) && String(loc.locacao) === String(origemLocacao)) {
                        return;
                    }

                    const localNome = (configData.locais && configData.locais[loc.localId]) ? configData.locais[loc.localId].nome : 'Desconhecido';
                    const option = document.createElement('option');
                    option.value = JSON.stringify({ localId: loc.localId, locacao: loc.locacao });

                    const locacaoTexto = loc.locacao ? loc.locacao : '';
                    option.textContent = `${locacaoTexto} (${localNome})`;

                    select.appendChild(option);
                } catch (err) {
                    console.error("Erro no loop de destino", err);
                }
            });
        }

        if (currentValue) {
            // Verifica se a opção ainda existe
             const exists = Array.from(select.options).some(o => o.value === currentValue);
             if(exists) select.value = currentValue;
        }
    }

    function updateTotalTransferencia() {
        const inputs = destinationsList.querySelectorAll('.transf-dest-qty');
        let total = 0;
        inputs.forEach(input => {
            total += parseFloat(input.value) || 0;
        });
        transfTotalDisplay.textContent = total.toLocaleString('pt-BR');
    }

    // Lógica de submissão do formulário de transferência
    formTransferencia.addEventListener('submit', async (e) => {
        e.preventDefault();

        const productId = transfProdutoId.value;
        const origemValue = transfOrigemSelect.value;

        // Coleta destinos
        const destRows = destinationsList.querySelectorAll('.destination-row');
        const transfers = [];
        let totalQuantidade = 0;

        destRows.forEach(row => {
            const destValue = row.querySelector('.transf-dest-select').value;
            const qty = parseFloat(row.querySelector('.transf-dest-qty').value);

            if (destValue && qty > 0) {
                transfers.push({ destValue, qty });
                totalQuantidade += qty;
            }
        });

        if (transfers.length === 0) {
            alert('Adicione pelo menos um destino com quantidade válida.');
            return;
        }

        // Validação
        if (!productId || !origemValue) {
            alert('Por favor, preencha todos os campos corretamente.');
            return;
        }

        const product = productsMap[productId];

        // Parse Origem
        let origemLocalId, origemLocacao;
        try {
            if (origemValue !== 'sem_origem') {
                const o = JSON.parse(origemValue);
                origemLocalId = o.localId;
                origemLocacao = o.locacao;
            }
        } catch (err) {
            alert('Erro ao processar dados da origem.');
            return;
        }

        // Validação de estoque
        let estoqueDisponivel = 0;
        let locacaoOrigemData = null;

        if (origemValue === 'sem_origem') {
            estoqueDisponivel = product.estoque || 0;
        } else {
            locacaoOrigemData = product.locacoes.find(l => l.localId === origemLocalId && l.locacao === origemLocacao);
            estoqueDisponivel = locacaoOrigemData ? locacaoOrigemData.estoque : 0;
        }

        if (estoqueDisponivel < totalQuantidade) {
             alert(`Quantidade total (${totalQuantidade}) excede o estoque disponível (${estoqueDisponivel}).`);
             return;
        }

        try {
            await runTransaction(db, async (transaction) => {
                const productRef = doc(db, 'produtos', productId);
                const productDoc = await transaction.get(productRef);
                if (!productDoc.exists()) throw new Error('Produto não encontrado.');

                const pData = productDoc.data();
                const locacoes = pData.locacoes || [];

                // Decrementa Origem (uma única vez pelo total)
                if (origemValue === 'sem_origem') {
                    if ((pData.estoque || 0) < totalQuantidade) {
                        throw new Error('Estoque Sem Origem insuficiente durante transação.');
                    }
                    transaction.update(productRef, { estoque: (pData.estoque || 0) - totalQuantidade });
                } else {
                    const origemIndex = locacoes.findIndex(l => l.localId === origemLocalId && l.locacao === origemLocacao);
                    if (origemIndex === -1) throw new Error('Locação de origem não encontrada.');

                    if ((locacoes[origemIndex].estoque || 0) < totalQuantidade) {
                        throw new Error('Estoque na origem insuficiente durante transação.');
                    }
                    locacoes[origemIndex].estoque -= totalQuantidade;
                }

                // Incrementa Destinos e Cria Movimentações
                for (const transfer of transfers) {
                    const d = JSON.parse(transfer.destValue);
                    const destLocalId = d.localId;
                    const destLocacao = d.locacao;

                    const destinoIndex = locacoes.findIndex(l => l.localId === destLocalId && l.locacao === destLocacao);
                    if (destinoIndex === -1) throw new Error(`Locação de destino não encontrada.`);

                    locacoes[destinoIndex].estoque = (locacoes[destinoIndex].estoque || 0) + transfer.qty;

                    // Cria registro de movimentação para este trecho
                    const origemNome = origemValue === 'sem_origem' ? 'Sem Origem' : `${origemLocacao || ''} (${configData.locais[origemLocalId]?.nome || '?'})`;
                    const destinoNome = `${destLocacao || ''} (${configData.locais[destLocalId]?.nome || '?'})`;

                    const observacao = `Transferência de ${origemNome} para ${destinoNome}.`;
                    const movementRef = doc(collection(db, 'movimentacoes'));

                    // Nota: O set dentro do loop é permitido em transações
                    transaction.set(movementRef, {
                        tipo: 'transferencia',
                        productId,
                        quantidade: transfer.qty,
                        data: serverTimestamp(),
                        observacao: observacao
                    });
                }

                // Atualiza locacoes array (agora com todas as alterações aplicadas)
                transaction.update(productRef, { locacoes: locacoes });
            });

            alert('Transferência realizada com sucesso!');

            // Atualiza o mapa local para refletir a mudança
            const productRef = doc(db, 'produtos', productId);
            const updatedDoc = await getDoc(productRef);
            if (updatedDoc.exists()) {
                productsMap[productId] = { id: productId, ...updatedDoc.data() };
            }
            formTransferencia.reset();
            destinationsList.innerHTML = ''; // Limpa a lista visual
            transfTotalDisplay.textContent = '0';
            transferenciaModal.style.display = 'none';
            await updateProductInfo(); // Atualiza a info do produto principal se estiver selecionado
        } catch (error) {
            console.error("Erro na transferência de estoque:", error);
            alert(`Erro ao realizar a transferência: ${error.message}`);
        }
    });


    // --- FIM DA LÓGICA DE TRANSFERÊNCIA ---

    // --- LÓGICA PARA ADICIONAR NOVA LOCAÇÃO (NOVA FEATURE) ---
    const btnNewLocation = document.getElementById('btn-new-location');
    const addLocationModal = document.getElementById('add-location-modal');
    const closeAddLocationModal = document.getElementById('add-location-modal-close');
    const formAddLocation = document.getElementById('form-add-location');
    const newLocationLocalSelect = document.getElementById('new-location-local');
    const newLocationInput = document.getElementById('new-location-input');

    // Inicializa o IMask para o campo de nova locação
    const newLocacaoDefinitions = {
        'L': { mask: /[A-Z]/ }
    };
    IMask(newLocationInput, {
        mask: [
            { mask: '0' },
            { mask: '0-L', definitions: newLocacaoDefinitions },
            { mask: '0-L-00', definitions: newLocacaoDefinitions },
            { mask: '0-L-00-L', definitions: newLocacaoDefinitions }
        ],
        prepare: function (str) {
            return str.toUpperCase();
        },
    });

    btnNewLocation.addEventListener('click', () => {
        const productId = transfProdutoId.value;
        if (!productId) {
            alert('Por favor, selecione um produto primeiro.');
            return;
        }

        // Popula o dropdown de locais
        newLocationLocalSelect.innerHTML = '<option value="">Selecione o Local...</option>';
        if (configData.locais) {
            for (const [id, data] of Object.entries(configData.locais)) {
                const option = document.createElement('option');
                option.value = id;
                option.textContent = data.nome;
                newLocationLocalSelect.appendChild(option);
            }
        }

        formAddLocation.reset();
        addLocationModal.style.display = 'block';
    });

    closeAddLocationModal.addEventListener('click', () => {
        addLocationModal.style.display = 'none';
    });

    formAddLocation.addEventListener('submit', async (e) => {
        e.preventDefault();
        const productId = transfProdutoId.value;
        const localId = newLocationLocalSelect.value;
        const locacao = newLocationInput.value.toUpperCase();

        if (!productId || !localId || !locacao) {
            alert('Preencha todos os campos.');
            return;
        }

        // Validação de Regex
        const locacaoPattern = /^[0-9]{1}(-[A-Z]{1}(-[0-9]{2}(-[A-Z]{1})?)?)?$/;
        if (!locacaoPattern.test(locacao)) {
            alert(`O formato da locação "${locacao}" é inválido. Use formatos como 1, 1-A, 1-A-02 ou 1-A-02-B.`);
            return;
        }

        try {
            await runTransaction(db, async (transaction) => {
                const productRef = doc(db, 'produtos', productId);
                const productDoc = await transaction.get(productRef);
                if (!productDoc.exists()) throw new Error('Produto não encontrado.');

                const pData = productDoc.data();
                const locacoes = pData.locacoes || [];

                // Verifica duplicidade
                const exists = locacoes.some(l => l.localId === localId && l.locacao === locacao);
                if (exists) {
                    throw new Error('Esta locação já existe para este produto.');
                }

                // Adiciona nova locação
                locacoes.push({
                    localId: localId,
                    locacao: locacao,
                    estoque: 0
                });

                transaction.update(productRef, { locacoes: locacoes });
            });

            alert('Locação adicionada com sucesso!');
            addLocationModal.style.display = 'none';

            // Atualiza o mapa local
            const productRef = doc(db, 'produtos', productId);
            const updatedDoc = await getDoc(productRef);
            if (updatedDoc.exists()) {
                productsMap[productId] = { id: productId, ...updatedDoc.data() };
            }

            // Atualiza as opções de destino
            // Re-renderiza as opções de todos os selects de destino existentes
            const destSelects = destinationsList.querySelectorAll('.transf-dest-select');
            const origemValue = transfOrigemSelect.value;
            destSelects.forEach(select => {
                populateDestinationSelect(select, productsMap[productId], origemValue);
            });

            // Se não houver destinos, adiciona uma linha automaticamente (opcional, mas bom para UX)
            if (destinationsList.children.length === 0) {
                addDestinationRow();
            }

        } catch (error) {
            console.error("Erro ao adicionar locação:", error);
            alert(error.message);
        }
    });

    // --- LÓGICA DE TRANSFERÊNCIA EM LOTE ---
    const btnBulkTransfer = document.getElementById('btn-bulk-transfer');
    const bulkTransferModal = document.getElementById('bulk-transfer-modal');
    const closeBulkTransferModal = document.getElementById('bulk-transfer-modal-close');
    const btnLoadBulk = document.getElementById('btn-load-bulk');
    const bulkCodesInput = document.getElementById('bulk-codes-input');
    const bulkTransferTableBody = document.querySelector('#bulk-transfer-table tbody');
    const btnConfirmBulk = document.getElementById('btn-confirm-bulk');

    btnBulkTransfer.addEventListener('click', () => {
        bulkTransferModal.style.display = 'block';
    });

    closeBulkTransferModal.addEventListener('click', () => {
        bulkTransferModal.style.display = 'none';
        bulkCodesInput.value = '';
        bulkTransferTableBody.innerHTML = '';
        btnConfirmBulk.disabled = true;
    });

    // Helper to format origin
    function formatOriginOption(loc) {
        const localNome = configData.locais[loc.localId]?.nome || 'Desconhecido';
        return `${loc.locacao} (${localNome}) (Estoque: ${loc.estoque})`;
    }

    btnLoadBulk.addEventListener('click', () => {
        const input = bulkCodesInput.value;
        if (!input.trim()) return;

        // Split by space, comma, or newline and filter empty
        const codes = input.split(/[\s,]+/).filter(c => c.trim() !== '');
        bulkTransferTableBody.innerHTML = '';
        let hasValidItems = false;

        codes.forEach(code => {
            // Find product by code (case insensitive)
            const product = Object.values(productsMap).find(p => p.codigo.toLowerCase() === code.toLowerCase());
            const row = document.createElement('tr');

            if (!product) {
                row.style.backgroundColor = '#ffdddd'; // Red highlight for not found
                row.innerHTML = `
                    <td>${code}</td>
                    <td colspan="6" style="color: #dc3545; font-weight: bold;">Produto não encontrado</td>
                `;
            } else {
                hasValidItems = true;
                const productId = product.id;

                // Origin Select
                let originOptions = '<option value="">Selecione Origem...</option>';
                let hasStock = false;
                if (product.locacoes) {
                    product.locacoes.forEach(loc => {
                        if (loc.estoque > 0) {
                            hasStock = true;
                            originOptions += `<option value='${JSON.stringify({localId: loc.localId, locacao: loc.locacao})}'>${formatOriginOption(loc)}</option>`;
                        }
                    });
                }
                if (product.estoque > 0) { // Fallback for legacy "sem origem"
                     hasStock = true;
                     originOptions += `<option value="sem_origem">Sem Origem (Estoque: ${product.estoque})</option>`;
                }

                // Destination Select (Dropdown with Existing Locations)
                let destOptions = '<option value="">Selecione Destino...</option>';
                if (product.locacoes) {
                    product.locacoes.forEach(loc => {
                        const localNome = configData.locais[loc.localId]?.nome || 'Desconhecido';
                        // Value is JSON string to match origin select structure for easy parsing
                        destOptions += `<option value='${JSON.stringify({localId: loc.localId, locacao: loc.locacao})}'>${loc.locacao || ''} (${localNome})</option>`;
                    });
                }

                row.dataset.productId = productId;
                row.className = 'bulk-transfer-row'; // Marker class

                row.innerHTML = `
                    <td>${product.codigo}</td>
                    <td>${product.descricao}</td>
                    <td>
                        <select class="form-control bulk-origin-select" ${!hasStock ? 'disabled' : ''}>
                            ${hasStock ? originOptions : '<option>Sem Estoque</option>'}
                        </select>
                    </td>
                    <td>
                        <select class="form-control bulk-dest-select" required>
                            ${destOptions}
                        </select>
                    </td>
                    <td>
                        <input type="number" class="form-control bulk-qty-input" placeholder="Qtd" step="any" min="0">
                    </td>
                    <td class="status-cell">
                        <button class="btn btn-sm btn-danger btn-remove-row" onclick="this.closest('tr').remove()">
                            <span class="material-icons" style="font-size: 16px;">delete</span>
                        </button>
                    </td>
                `;
            }
            bulkTransferTableBody.appendChild(row);
        });

        btnConfirmBulk.disabled = !hasValidItems;
    });

    btnConfirmBulk.addEventListener('click', async () => {
        const rows = document.querySelectorAll('.bulk-transfer-row');
        const transfers = [];
        let validationError = null;

        rows.forEach(row => {
            const originSelect = row.querySelector('.bulk-origin-select');
            const destSelect = row.querySelector('.bulk-dest-select');
            const qtyInput = row.querySelector('.bulk-qty-input');

            const originValue = originSelect.value;
            const destValue = destSelect.value;
            const qty = parseFloat(qtyInput.value);

            if (!originValue || !destValue || isNaN(qty) || qty <= 0) {
                row.style.border = '2px solid red';
                validationError = "Preencha todos os campos corretamente.";
                return;
            } else {
                row.style.border = 'none';
            }

            let destObj;
            try {
                destObj = JSON.parse(destValue);
            } catch (e) {
                row.style.border = '2px solid red';
                validationError = "Erro no destino selecionado.";
                return;
            }

            transfers.push({
                productId: row.dataset.productId,
                originValue,
                destLocalId: destObj.localId,
                destLocacao: destObj.locacao,
                qty
            });
        });

        if (validationError) {
            alert(validationError);
            return;
        }

        if (transfers.length === 0) {
            alert("Nenhuma transferência válida para processar.");
            return;
        }

        if (!confirm(`Confirma a transferência de ${transfers.length} item(ns)?`)) return;

        try {
            await runTransaction(db, async (transaction) => {
                // Cache product reads to avoid reading same doc multiple times if multiple lines for same product
                const productDocs = {};
                const uniqueProductIds = [...new Set(transfers.map(t => t.productId))];

                for (const pid of uniqueProductIds) {
                    const ref = doc(db, 'produtos', pid);
                    const snap = await transaction.get(ref);
                    if (!snap.exists()) throw new Error(`Produto ${pid} não encontrado.`);
                    productDocs[pid] = { ref, data: snap.data() };
                }

                // Process transfers
                for (const transfer of transfers) {
                    const productCtx = productDocs[transfer.productId];
                    const pData = productCtx.data;
                    const locacoes = pData.locacoes || [];

                    // 1. Deduct from Origin
                    if (transfer.originValue === 'sem_origem') {
                        if ((pData.estoque || 0) < transfer.qty) {
                            throw new Error(`Estoque insuficiente (Sem Origem) para ${pData.codigo}.`);
                        }
                        pData.estoque = (pData.estoque || 0) - transfer.qty;
                    } else {
                        const originObj = JSON.parse(transfer.originValue);
                        const originIndex = locacoes.findIndex(l => l.localId === originObj.localId && l.locacao === originObj.locacao);

                        if (originIndex === -1) throw new Error(`Origem não encontrada para ${pData.codigo}.`);
                        if ((locacoes[originIndex].estoque || 0) < transfer.qty) {
                            throw new Error(`Estoque insuficiente na origem para ${pData.codigo}.`);
                        }
                        locacoes[originIndex].estoque -= transfer.qty;
                    }

                    // 2. Add to Destination
                    let destIndex = locacoes.findIndex(l => l.localId === transfer.destLocalId && l.locacao === transfer.destLocacao);
                    if (destIndex === -1) {
                        locacoes.push({
                            localId: transfer.destLocalId,
                            locacao: transfer.destLocacao,
                            estoque: transfer.qty
                        });
                    } else {
                        locacoes[destIndex].estoque = (locacoes[destIndex].estoque || 0) + transfer.qty;
                    }

                    // 3. Create Movement Record
                    // Note: set() inside loop is fine for batch/transaction
                    const originLabel = transfer.originValue === 'sem_origem' ? 'Sem Origem' : JSON.parse(transfer.originValue).locacao;
                    const destLabel = transfer.destLocacao;
                    const localDestName = configData.locais[transfer.destLocalId]?.nome;

                    const movementRef = doc(collection(db, 'movimentacoes'));
                    transaction.set(movementRef, {
                        tipo: 'transferencia',
                        productId: transfer.productId,
                        quantidade: transfer.qty,
                        data: serverTimestamp(),
                        observacao: `Transferência em Lote: ${originLabel} -> ${destLabel} (${localDestName})`
                    });
                }

                // Write back all updates
                for (const pid of uniqueProductIds) {
                    const ctx = productDocs[pid];
                    const updatePayload = { locacoes: ctx.data.locacoes || [] };
                    if (ctx.data.estoque !== undefined) updatePayload.estoque = ctx.data.estoque; // For legacy/sem_origem handling
                    transaction.update(ctx.ref, updatePayload);
                }
            });

            alert("Transferências realizadas com sucesso!");
            bulkTransferModal.style.display = 'none';

            // Refresh main table if visible? Or just reload logic?
            // Since we updated DB, real-time listeners should handle main view updates if applicable.
            // But we should refresh local maps just in case.
            // Actually, listeners will do it.

        } catch (error) {
            console.error("Erro na transferência em lote:", error);
            alert(`Erro: ${error.message}`);
        }
    });

    // --- Lógica do Modal de Importação XML ---
    btnImportarXml.addEventListener('click', () => { xmlImportModal.style.display = 'block'; });
    xmlModalClose.addEventListener('click', () => {
        xmlImportModal.style.display = 'none';
        lastUsedValues = {}; // Limpa os valores ao fechar o modal
    });
    window.addEventListener('click', (event) => {
        if (event.target == xmlImportModal) {
            xmlImportModal.style.display = 'none';
            lastUsedValues = {}; // Limpa os valores ao fechar o modal
        }
        if (event.target == cadastroProdutoModal) {
            cadastroProdutoModal.style.display = 'none';
        }
    });

    xmlFileInput.addEventListener('change', (event) => {
        const file = event.target.files[0];
        if (!file) return;

        // Limpa os valores ao carregar um novo arquivo
        lastUsedValues = {};
        document.getElementById('xml-total-value').textContent = 'R$ 0,00';

        const reader = new FileReader();
        reader.onload = (e) => parseNFeXML(e.target.result);
        reader.readAsText(file);
    });

    function updateTotalValue() {
        const rows = document.querySelectorAll('#xml-products-table tbody tr');
        let totalValue = 0;

        rows.forEach(row => {
            const quantity = parseFloat(row.cells[3].querySelector('input').value) || 0;
            const unitValue = parseFloat(row.cells[4].querySelector('input').value) || 0;
            const icms = parseFloat(row.cells[5].querySelector('input').value) || 0;
            const ipi = parseFloat(row.cells[6].querySelector('input').value) || 0;
            const frete = parseFloat(row.cells[7].querySelector('input').value) || 0;

            totalValue += (quantity * unitValue) + icms + ipi + frete;
        });

        document.getElementById('xml-total-value').textContent = totalValue.toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' });
    }

    xmlProductsTableBody.addEventListener('input', (e) => {
        // Atualiza o valor total se qualquer input dentro da tabela for modificado
        if (e.target.tagName === 'INPUT') {
            updateTotalValue();
        }
    });
    // Event listener para os dropdowns de Local na tabela de importação
    xmlProductsTableBody.addEventListener('change', (e) => {
        if (e.target.classList.contains('xml-local-select')) {
            const row = e.target.closest('tr');
            const productId = row.dataset.productId;
            const selectedLocalId = e.target.value;
            const locacaoSelect = row.querySelector('.xml-locacao-select');
            const product = productsMap[productId];

            locacaoSelect.innerHTML = '<option value="">Carregando...</option>';

            if (product && selectedLocalId) {
                const locacoesFiltradas = product.locacoes.filter(l => l.localId === selectedLocalId);
                locacaoSelect.innerHTML = '<option value="">Locação...</option>';
                locacoesFiltradas.forEach(loc => {
                    locacaoSelect.innerHTML += `<option value="${loc.locacao}">${loc.locacao}</option>`;
                });

                // Pre-seleciona a primeira locação
                if (locacaoSelect.options.length > 1) {
                    locacaoSelect.selectedIndex = 1;
                }
                locacaoSelect.required = true;

            } else {
                locacaoSelect.innerHTML = '<option value="">Locação...</option>';
                locacaoSelect.required = false;
            }
        }
    });


    async function parseNFeXML(xmlText) {
        const parser = new DOMParser();
        const xmlDoc = parser.parseFromString(xmlText, "text/xml");
        xmlProductsTableBody.innerHTML = '';
        const nfeNumero = xmlDoc.querySelector('nNF')?.textContent || '';
        inputNfeNumero.value = nfeNumero;

        let itensJaImportados = new Set();
        if (nfeNumero) {
            const q = query(collection(db, 'movimentacoes'), where("nf", "==", nfeNumero), where("tipo", "==", "entrada"));
            const querySnapshot = await getDocs(q);
            querySnapshot.forEach(doc => {
                const data = doc.data();
                if (data.nItem) {
                    // Garante que não haja espaços em branco extras
                    itensJaImportados.add(String(data.nItem).trim());
                }
            });
        }

        const totalFrete = parseFloat(xmlDoc.querySelector('ICMSTot vFrete')?.textContent || 0);
        const totalProdutos = parseFloat(xmlDoc.querySelector('ICMSTot vProd')?.textContent || 0);
        const items = xmlDoc.getElementsByTagName('det');

        Array.from(items).forEach(item => {
            const nItem = String(item.getAttribute('nItem')).trim(); // Limpa a string do XML
            if (itensJaImportados.has(nItem)) {
                return; // Pula este item, pois já foi importado
            }

            const cProd = item.querySelector('cProd')?.textContent;
            const xProd = item.querySelector('xProd')?.textContent;
            const uCom = item.querySelector('uCom')?.textContent;
            const produtoNoSistema = Object.values(productsMap).find(p => p.codigo === cProd);
            const descricaoSistema = produtoNoSistema ? produtoNoSistema.descricao : 'PRODUTO NÃO CADASTRADO';
            const produtoIdSistema = produtoNoSistema ? produtoNoSistema.id : '';
            const vProd = parseFloat(item.querySelector('vProd')?.textContent || 0);
            const freteRateado = (totalProdutos > 0) ? (vProd / totalProdutos) * totalFrete : 0;

            let acaoHtml = '';
            if (!produtoNoSistema) {
                const dadosDoXml = { codigo: cProd, descricao: xProd, un: uCom };
                acaoHtml = `<button class="btn btn-edit btn-cadastrar-produto" data-dados='${JSON.stringify(dadosDoXml)}'>Cadastrar</button>`;
            }

            // Prepara dropdown de Local
            let localDropdownHtml = `<select class="form-control xml-local-select" ${!produtoNoSistema ? 'disabled' : ''}>`;
            if (produtoNoSistema && produtoNoSistema.locacoes) {
                const locaisUnicos = [...new Set(produtoNoSistema.locacoes.map(l => l.localId))];
                localDropdownHtml += '<option value="">Local...</option>';
                locaisUnicos.forEach(localId => {
                    const localNome = configData.locais[localId]?.nome || 'Desconhecido';
                    localDropdownHtml += `<option value="${localId}">${localNome}</option>`;
                });
            } else {
                localDropdownHtml += '<option value="">Nenhum</option>';
            }
            localDropdownHtml += `</select>`;

            // Prepara dropdown de Locação (inicialmente vazio)
            let locacaoDropdownHtml = `<select class="form-control xml-locacao-select" ${!produtoNoSistema ? 'disabled' : ''}><option value="">Locação...</option></select>`;

            const row = xmlProductsTableBody.insertRow();
            if (!produtoNoSistema) row.style.backgroundColor = '#ffdddd';
            row.dataset.productId = produtoIdSistema;
            row.dataset.unidadeCompra = uCom;
            row.dataset.nItem = nItem; // Adiciona o nItem à linha

            row.innerHTML = `
                <td><input type="text" class="form-control" value="${cProd}" disabled></td>
                <td><input type="text" class="form-control" value="${descricaoSistema}" disabled></td>
                <td><input type="text" class="form-control" value="${uCom}" disabled></td>
                <td><input type="number" step="any" class="form-control" value="${parseFloat(item.querySelector('qCom')?.textContent || 0)}"></td>
                <td><input type="number" step="0.001" class="form-control" value="${parseFloat(item.querySelector('vUnCom')?.textContent || 0)}"></td>
                <td><input type="number" step="any" class="form-control" value="0"></td>
                <td><input type="number" step="any" class="form-control" value="${parseFloat(item.querySelector('vIPI')?.textContent || 0)}"></td>
                <td><input type="number" step="any" class="form-control" value="${freteRateado.toFixed(2)}"></td>
                <td>${localDropdownHtml}</td>
                <td>${locacaoDropdownHtml}</td>
                <td>${acaoHtml}</td>
            `;
        });

        // Pre-seleciona o primeiro local e locação para cada linha
        xmlProductsTableBody.querySelectorAll('tr').forEach(row => {
            const localSelect = row.querySelector('.xml-local-select');
            if (localSelect && localSelect.options.length > 1) {
                localSelect.selectedIndex = 1; // Seleciona a primeira opção válida
                localSelect.dispatchEvent(new Event('change', { bubbles: true })); // Dispara o evento para popular a locação
            }
        });
        updateTotalValue(); // Calcula o valor total inicial
    }

    // Política da NF-e: a unidade ESTOCÁVEL define se a quantidade pode ser fracionada.
    // Unidades desconhecidas mantêm o comportamento conservador de exigir inteiros.
    function unidadeFracionavelNfe(unidade) {
        const normalizada = String(unidade || '').normalize('NFKD')
            .replace(/[\u0300-\u036f]/g, '').toUpperCase().replace(/[\s.]/g, '');
        return new Set([
            'M2', 'M^2', 'METROQUADRADO', 'METROSQUADRADOS',
            'M3', 'M^3', 'METROCUBICO', 'METROSCUBICOS',
            'M', 'MT', 'METRO', 'METROS', 'METROLINEAR', 'METROSLINEARES',
            'CM', 'MM', 'KM', 'KG', 'KGS', 'QUILO', 'QUILOS', 'QUILOGRAMA', 'QUILOGRAMAS',
            'G', 'GR', 'GRAMA', 'GRAMAS', 'MG', 'T', 'TON', 'TONELADA', 'TONELADAS',
            'L', 'LT', 'LITRO', 'LITROS', 'ML'
        ]).has(normalizada);
    }

    function quantidadePositivaNfe(quantidade) {
        return Number.isFinite(quantidade) && quantidade > 0;
    }

    function normalizarQuantidadeConvertidaNfe(quantidade, unidade, houveConversao) {
        // Não arredonda medidas fracionáveis nem valores digitados diretamente.
        if (!houveConversao || unidadeFracionavelNfe(unidade) || !quantidadePositivaNfe(quantidade)) return quantidade;
        const inteiro = Math.round(quantidade);
        // Apenas resíduos de ponto flutuante produzidos por uma conversão.
        const tolerancia = Math.min(1e-9, Number.EPSILON * Math.max(1, Math.abs(quantidade)) * 4);
        return inteiro > 0 && Number.isSafeInteger(inteiro) && Math.abs(quantidade - inteiro) <= tolerancia
            ? inteiro : quantidade;
    }

    function quantidadeEstoqueValidaNfe(quantidade, unidade) {
        return quantidadePositivaNfe(quantidade) &&
            (unidadeFracionavelNfe(unidade) || Number.isSafeInteger(quantidade));
    }

    function formatarQuantidadeNfe(quantidade) {
        return Number(quantidade).toLocaleString('pt-BR', { maximumFractionDigits: 20 });
    }

    btnConfirmarXmlImport.addEventListener('click', async () => {
        const loader = document.getElementById('xml-import-loader');
        const nf = document.getElementById('xml-nfe-numero').value;
        const rows = document.querySelectorAll('#xml-products-table tbody tr');

        if (rows.length === 0) {
            return alert("Não há produtos para importar.");
        }

        // Validação prévia
        for (const row of rows) {
            const productId = row.dataset.productId;
            if (!productId) continue; // Pula não cadastrados

            const localSelect = row.cells[8].querySelector('select');
            const locacaoSelect = row.cells[9].querySelector('select');
            const codigoProduto = row.cells[0].querySelector('input').value;
        }


        if (confirm(`Confirmar a entrada de ${rows.length} item(ns) da NF-e ${nf}?`)) {
            loader.style.display = 'flex';
            btnConfirmarXmlImport.disabled = true;

            let itensComProblema = [];
            let itensParaImportar = [];
            let sucessoCount = 0;
            let erroCount = 0;
            let falhas = [];

            // Primeira passada: Validar e separar os itens
            for (const row of rows) {
                const productId = row.dataset.productId;
                if (!productId) continue;

                const produto = productsMap[productId];
                if (!produto) {
                    erroCount++;
                    falhas.push('Produto não encontrado no cadastro. Atualize a página.');
                    continue;
                }
                const quantidadeInformada = Number(row.cells[3].querySelector('input').value);
                if (!quantidadePositivaNfe(quantidadeInformada)) {
                    erroCount++;
                    falhas.push(`Produto ${produto.codigo}: informe uma quantidade maior que zero e válida.`);
                    continue;
                }
                let quantidadeParaEstoque = quantidadeInformada;
                let houveConversao = false;

                // Lógica de Conversão
                if (produto.conversaoId) {
                    const regra = configData.conversoes[produto.conversaoId];
                    if (regra) {
                        const fator_qtd_compra = parseFloat(String(regra.qtd_compra).replace(',', '.'));
                        const fator_qtd_padrao = parseFloat(String(regra.qtd_padrao).replace(',', '.'));
                        if (fator_qtd_compra > 0) {
                            quantidadeParaEstoque = (quantidadeInformada / fator_qtd_compra) * fator_qtd_padrao;
                            houveConversao = true;
                        }
                    }
                }

                const itemData = {
                    row: row, // Mantém a referência à linha da tabela
                    productId: productId,
                    productData: produto,
                    quantidadeInformada: quantidadeInformada,
                    valorUnitario: parseFloat(row.cells[4].querySelector('input').value),
                    icms: parseFloat(row.cells[5].querySelector('input').value) || 0,
                    ipi: parseFloat(row.cells[6].querySelector('input').value) || 0,
                    frete: parseFloat(row.cells[7].querySelector('input').value) || 0,
                    localSelecionado: row.cells[8].querySelector('select').value,
                    locacaoSelecionada: row.cells[9].querySelector('select').value,
                    unidadeCompra: row.dataset.unidadeCompra,
                    nItem: row.dataset.nItem
                };

                quantidadeParaEstoque = normalizarQuantidadeConvertidaNfe(quantidadeParaEstoque, produto.un, houveConversao);
                if (!quantidadePositivaNfe(quantidadeParaEstoque)) {
                    erroCount++;
                    falhas.push(`Produto ${produto.codigo}: a quantidade após conversão é inválida. Confira a regra de conversão.`);
                    continue;
                }
                if (!quantidadeEstoqueValidaNfe(quantidadeParaEstoque, produto.un)) {
                    itemData.quantidadeCalculada = quantidadeParaEstoque;
                    itensComProblema.push(itemData);
                } else {
                    itemData.quantidadeParaEstoque = quantidadeParaEstoque;
                    itensParaImportar.push(itemData);
                }
            }

            // Processar itens sem problemas em segundo plano
            for (const item of itensParaImportar) {
                try {
                    await processarItemImportacao(item, nf);
                    sucessoCount++;
                } catch (error) {
                    erroCount++;
                    falhas.push(`Produto ${item.productData.codigo}: ${error.message}`);
                }
            }

            // Exibir modal se houver itens com problema
            if (itensComProblema.length > 0) {
                if (erroCount > 0) {
                    alert(`${sucessoCount} produto(s) importado(s). ${erroCount} falharam:\n- ${falhas.join('\n- ')}`);
                }
                exibirModalCorrecao(itensComProblema, nf);
            }

            // Esconder o loader e reativar o botão se não houver modal
            if (itensComProblema.length === 0) {
                loader.style.display = 'none';
                btnConfirmarXmlImport.disabled = false;
                xmlImportModal.style.display = 'none';

                let alertMessage = `${sucessoCount} produto(s) importado(s) com sucesso!`;
                if (erroCount > 0) {
                    alertMessage += `\n\n${erroCount} produto(s) falharam:\n- ${falhas.join('\n- ')}`;
                }
                alert(alertMessage);
            }
        }
    });

    async function processarItemImportacao(item, nf) {
        // Esta função encapsula a lógica de transação para um único item
        await runTransaction(db, async (transaction) => {
            const productRef = doc(db, 'produtos', item.productId);
            const productDoc = await transaction.get(productRef);
            if (!productDoc.exists()) {
                throw new Error(`Produto não encontrado.`);
            }

            const productData = productDoc.data();
            // Revalida com a unidade atual do produto antes de gravar estoque e custo.
            if (!quantidadePositivaNfe(item.quantidadeInformada) ||
                !quantidadeEstoqueValidaNfe(item.quantidadeParaEstoque, productData.un)) {
                throw new Error(`Quantidade incompatível com a unidade estocável "${productData.un || 'não definida'}".`);
            }

            // 1. Calcula Estoque Atual (Total)
            let estoqueAtual = 0;
            if (productData.locacoes && productData.locacoes.length > 0) {
                estoqueAtual = productData.locacoes.reduce((sum, l) => sum + (l.estoque || 0), 0);
            } else {
                estoqueAtual = productData.estoque || 0;
            }

            // 2. Calcula Custo Médio Atual e Novo
            const custoMedioAtual = productData.valorMedio || 0;
            const custoTotalEntrada = (item.quantidadeInformada * item.valorUnitario) + item.icms + item.ipi + item.frete;

            const novoCustoMedio = calcularCustoMedioAposEntrada({
                estoqueAtual,
                custoMedioAtual,
                quantidadeEntrada: item.quantidadeParaEstoque,
                custoTotalEntrada
            });

            // 3. Prepara Atualização do Produto
            const updateData = { valorMedio: novoCustoMedio };

            if (item.localSelecionado) {
                const locacoes = productData.locacoes || [];
                const locacaoIndex = locacoes.findIndex(l => l.localId === item.localSelecionado && l.locacao === item.locacaoSelecionada);
                if (locacaoIndex === -1) {
                    throw new Error(`Combinação de Local/Locação não encontrada.`);
                }
                locacoes[locacaoIndex].estoque = (locacoes[locacaoIndex].estoque || 0) + item.quantidadeParaEstoque;
                updateData.locacoes = locacoes;
            } else {
                updateData.estoque = (productData.estoque || 0) + item.quantidadeParaEstoque;
            }

            // Aplica atualização atômica no produto (Estoque + Custo Médio)
            transaction.update(productRef, updateData);

            // 4. Cria o Registro de Movimentação
            const movementRef = doc(collection(db, 'movimentacoes'));
            const movementData = {
                tipo: 'entrada',
                productId: item.productId,
                nItem: item.nItem,
                locacao: item.locacaoSelecionada,
                un_compra: item.unidadeCompra,
                data: serverTimestamp(),
                nf: nf,
                valor_unitario: item.valorUnitario,
                icms: item.icms,
                ipi: item.ipi,
                frete: item.frete,
                observacao: `Importado via XML da NF-e ${nf}`,
                quantidade: item.quantidadeParaEstoque,
                quantidade_compra: item.quantidadeInformada,
                custo_total_entrada: custoTotalEntrada
            };
            transaction.set(movementRef, movementData);
        });
    }

    function exibirModalCorrecao(itensComProblema, nf) {
        const modal = document.getElementById('correcao-fracionada-modal');
        const tableBody = document.getElementById('correcao-fracionada-table-body');
        const btnConfirmar = document.getElementById('btn-confirmar-correcoes');
        const modalClose = document.getElementById('correcao-modal-close');

        tableBody.innerHTML = ''; // Limpa a tabela

        itensComProblema.forEach((item, index) => {
            const row = tableBody.insertRow();
            row.dataset.itemIndex = index; // Referência ao item no array original
            row.innerHTML = `
                <td>${item.productData.codigo}</td>
                <td>${item.productData.descricao}</td>
                <td>${formatarQuantidadeNfe(item.quantidadeCalculada)}</td>
                <td><input type="number" min="1" step="1" required class="form-control" value="${Math.max(1, Math.round(item.quantidadeCalculada))}"></td>
                <td><button class="btn btn-delete btn-remover-item-correcao">Remover</button></td>
            `;
        });

        modal.style.display = 'block';

        // Lógica para fechar o modal
        modalClose.onclick = () => {
            modal.style.display = 'none';
            // Recarrega a página para refletir importações parciais
            location.reload();
        };

        // Lógica para o botão de remover
        tableBody.addEventListener('click', (e) => {
            if (e.target.classList.contains('btn-remover-item-correcao')) {
                e.target.closest('tr').remove();
            }
        });

        // Lógica para o botão de confirmar
        btnConfirmar.onclick = async () => {
            const rows = tableBody.querySelectorAll('tr');
            let sucessoCount = 0;
            let erroCount = 0;
            let falhas = [];

            for (const row of rows) {
                const index = parseInt(row.dataset.itemIndex, 10);
                const item = itensComProblema[index];
                const novaQuantidade = Number(row.querySelector('input').value);

                if (!Number.isSafeInteger(novaQuantidade) || novaQuantidade <= 0) {
                    erroCount++;
                    falhas.push(`Produto ${item.productData.codigo}: Quantidade corrigida é inválida.`);
                    continue;
                }

                item.quantidadeParaEstoque = novaQuantidade;

                try {
                    await processarItemImportacao(item, nf);
                    sucessoCount++;
                } catch (error) {
                    erroCount++;
                    falhas.push(`Produto ${item.productData.codigo}: ${error.message}`);
                }
            }

            let alertMessage = `Dos itens corrigidos, ${sucessoCount} foram importado(s) com sucesso!`;
            if (erroCount > 0) {
                alertMessage += `\n\n${erroCount} falharam:\n- ${falhas.join('\n- ')}`;
            }
            alert(alertMessage);

            // Fecha o modal e recarrega a página
            modal.style.display = 'none';
            location.reload();
        };
    }

    // --- Lógica do Modal de Cadastro ---
    xmlProductsTableBody.addEventListener('click', (e) => {
        if (e.target.classList.contains('btn-cadastrar-produto')) {
            const dados = JSON.parse(e.target.dataset.dados);
            linhaAtualParaAtualizar = e.target.closest('tr');
            document.getElementById('modal-produto-codigo').value = dados.codigo || '';
            document.getElementById('modal-produto-descricao').value = dados.descricao || '';
            document.getElementById('modal-produto-un').value = dados.un || '';

            // Preenche o formulário com os últimos valores usados
            if (lastUsedValues.grupoId) {
                document.getElementById('modal-produto-grupo').value = lastUsedValues.grupoId;
            }
            if (lastUsedValues.fornecedorId) {
                document.getElementById('modal-produto-fornecedor').value = lastUsedValues.fornecedorId;
            }
            if (lastUsedValues.localId) {
                document.getElementById('modal-produto-local').value = lastUsedValues.localId;
            }

            cadastroProdutoModal.style.display = 'block';
        }
    });

    btnFecharModalCadastro.onclick = () => { cadastroProdutoModal.style.display = 'none'; };

    // Adiciona a formatação para o campo de locação no modal de cadastro de produto
    const modalLocacaoInput = document.getElementById('modal-produto-locacao');
    const modalDefinitions = {
        'L': {
            mask: /[A-Z]/,
        }
    };
    IMask(modalLocacaoInput, {
        mask: [
            { mask: '0' },
            { mask: '0-L', definitions: modalDefinitions },
            { mask: '0-L-00', definitions: modalDefinitions },
            { mask: '0-L-00-L', definitions: modalDefinitions }
        ],
        prepare: function (str) {
            return str.toUpperCase();
        },
    });

    let cadastroRapidoProdutoEmProcessamento = false;

    formNovoProdutoModal.addEventListener('submit', async (e) => {
        e.preventDefault();

        if (cadastroRapidoProdutoEmProcessamento) {
            return;
        }

        const locacao = document.getElementById('modal-produto-locacao').value;
        const localId = document.getElementById('modal-produto-local').value;
        const locacoes = [];

        if (localId) {
            locacoes.push({
                locacao: locacao, // Se locacao estiver vazio, será salvo como ''
                localId: localId,
                estoque: 0
            });
        } else if (!localId && locacao) {
            // Se a locação está preenchida mas o local não, impede o salvamento
            alert("Ao preencher a Locação, o Local também deve ser selecionado.");
            return;
        }

        const novoProduto = {
            codigo: document.getElementById('modal-produto-codigo').value,
            descricao: document.getElementById('modal-produto-descricao').value,
            un: document.getElementById('modal-produto-un').value,
            cor: document.getElementById('modal-produto-cor').value,
            conversaoId: document.getElementById('modal-produto-conversao').value,
            fornecedorId: document.getElementById('modal-produto-fornecedor').value,
            grupoId: document.getElementById('modal-produto-grupo').value,
            locacoes: locacoes, // Salva o array de locações, que pode estar vazio
            arquivado: false
            // O campo 'estoque' não é mais um campo de nível superior
        };

        cadastroRapidoProdutoEmProcessamento = true;
        const submitCadastroRapido = formNovoProdutoModal.querySelector('button[type="submit"]');
        if (submitCadastroRapido) submitCadastroRapido.disabled = true;

        try {
            const docRef = await criarProdutoComCodigoUnicoNoBanco(novoProduto);

            // Armazena os valores para o próximo cadastro
            lastUsedValues.grupoId = novoProduto.grupoId;
            lastUsedValues.fornecedorId = novoProduto.fornecedorId;
            lastUsedValues.localId = localId; // localId já está disponível nesta função

            alert('Produto cadastrado com sucesso!');

            // Itera sobre todas as linhas da tabela para atualizar produtos correspondentes
            const todasAsLinhas = xmlProductsTableBody.querySelectorAll('tr');
            todasAsLinhas.forEach(linha => {
                const codigoNaLinha = linha.cells[0].querySelector('input').value;

                if (codigoNaLinha === novoProduto.codigo) {
                    linha.dataset.productId = docRef.id;
                    linha.style.backgroundColor = '#d4edda';
                    linha.cells[1].querySelector('input').value = novoProduto.descricao;

                    const acaoCell = linha.cells[10];
                    acaoCell.innerHTML = '<span class="text-success" style="color: green; font-weight: bold;">Cadastrado!</span>';

                    const localCell = linha.cells[8];
                    const locacaoCell = linha.cells[9];

                    // Habilita e popula o dropdown de Local
                    const localSelect = localCell.querySelector('select');
                    localSelect.disabled = false;
                    let localOptionsHtml = '<option value="">Local...</option>';
                    const locaisUnicos = [...new Set(novoProduto.locacoes.map(l => l.localId))];
                    locaisUnicos.forEach(localId => {
                        const localNome = configData.locais[localId]?.nome || 'Desconhecido';
                        const estaSelecionado = localId === lastUsedValues.localId ? 'selected' : '';
                        localOptionsHtml += `<option value="${localId}" ${estaSelecionado}>${localNome}</option>`;
                    });
                    localSelect.innerHTML = localOptionsHtml;

                    // Habilita e popula o dropdown de Locação
                    const locacaoSelect = locacaoCell.querySelector('select');
                    locacaoSelect.disabled = false;
                    let locacaoOptionsHtml = '<option value="">Locação...</option>';
                    if (novoProduto.locacoes && novoProduto.locacoes.length > 0) {
                        const locacoesDoLocal = novoProduto.locacoes.filter(l => l.localId === lastUsedValues.localId);
                        locacoesDoLocal.forEach(loc => {
                             if (loc.locacao) { // Apenas adiciona se a locação não for vazia
                                locacaoOptionsHtml += `<option value="${loc.locacao}">${loc.locacao}</option>`;
                            }
                        });
                    }
                    locacaoSelect.innerHTML = locacaoOptionsHtml;

                     // Dispara o evento de change para pré-selecionar a locação, se aplicável
                    if (localSelect.value) {
                       localSelect.dispatchEvent(new Event('change', { bubbles: true }));
                    }
                }
            });

            productsMap[docRef.id] = { id: docRef.id, ...novoProduto };
            formNovoProdutoModal.reset();
            cadastroProdutoModal.style.display = 'none';
        } catch (error) {
            console.error("Erro ao cadastrar novo produto:", error);
            alert("Falha ao cadastrar produto: " + error.message);
        } finally {
            cadastroRapidoProdutoEmProcessamento = false;
            if (submitCadastroRapido) submitCadastroRapido.disabled = false;
        }
    });

    async function loadInitialData() {
        const tipoEntradaSelect = document.getElementById('mov-tipo-entrada');
        const tipoSaidaSelect = document.getElementById('mov-tipo-saida');
        const obraSelect = document.getElementById('mov-obra');


        configData.tipos_entrada = await loadConfigToSelect(tipoEntradaSelect, 'tipos_entrada', 'nome', 'Tipo de Entrada...');
        configData.tipos_saida = await loadConfigToSelect(tipoSaidaSelect, 'tipos_saida', 'nome', 'Tipo de Saída...');
        configData.obras = await loadConfigToSelect(obraSelect, 'obras', 'nome', 'Obra...');
        configData.fornecedores = await loadConfigToMap('fornecedores');
        configData.grupos = await loadConfigToMap('grupos');
        configData.conversoes = await loadConfigToMap('conversoes');
        configData.locais = await loadConfigToMap('locais');
    }

    async function loadConfigToSelect(selectElement, collectionName, field, placeholder = 'Selecione...') {
        const snapshot = await getDocs(collection(db, collectionName));
        const items = {};
        selectElement.innerHTML = `<option value="">${placeholder}</option>`;
        snapshot.forEach(doc => {
            items[doc.id] = doc.data();
            selectElement.innerHTML += `<option value="${doc.id}">${doc.data()[field]}</option>`;
        });
        return items;
    }

    async function loadConfigToMap(collectionName) {
        const snapshot = await getDocs(collection(db, collectionName));
        const items = {};
        snapshot.forEach(doc => {
            items[doc.id] = doc.data();
        });
        return items;
    }

    function popularDropdownsCadastroModal() {
        const selects = {
            'modal-produto-local': configData.locais,
            'modal-produto-fornecedor': configData.fornecedores,
            'modal-produto-grupo': configData.grupos,
            'modal-produto-conversao': configData.conversoes
        };

        for (const [selectId, data] of Object.entries(selects)) {
            const select = document.getElementById(selectId);
            while (select.options.length > 1) select.remove(1);
            for (const [id, item] of Object.entries(data)) {
                const option = document.createElement('option');
                option.value = id;
                option.textContent = item.nome || item.nome_regra || 'N/A';
                select.appendChild(option);
            }
        }
    }


    // --- LÓGICA DO CAMPO DE BUSCA DE PRODUTO ---
    const productSearchInput = document.getElementById('mov-produto-search');
    const productSearchIdInput = document.getElementById('mov-produto-id');
    const productResultsDiv = document.getElementById('mov-produto-results');

    const showAndFilterProducts = () => {
        const searchTerm = productSearchInput.value.toLowerCase();
        productResultsDiv.innerHTML = '';
        productResultsDiv.style.display = 'none';

        const filteredProducts = Object.values(productsMap).filter(p =>
            p.codigo.toLowerCase().includes(searchTerm) ||
            p.descricao.toLowerCase().includes(searchTerm)
        );

        if (filteredProducts.length > 0) {
            productResultsDiv.style.display = 'block';
            filteredProducts.forEach(p => { // Removido o slice para mostrar todos os resultados
                const div = document.createElement('div');
                div.className = 'search-result-item';
                div.textContent = `${p.codigo} - ${p.descricao}`;
                div.dataset.id = p.id;
                productResultsDiv.appendChild(div);
            });
        }
    };

    productSearchInput.addEventListener('focus', showAndFilterProducts);
    productSearchInput.addEventListener('input', showAndFilterProducts);

    productResultsDiv.addEventListener('click', async (e) => {
        if (e.target.classList.contains('search-result-item')) {
            const productId = e.target.dataset.id;
            const product = productsMap[productId];

            productSearchInput.value = `${product.codigo} - ${product.descricao}`;
            productSearchIdInput.value = productId;

            productResultsDiv.innerHTML = '';
            productResultsDiv.style.display = 'none';

            await updateProductInfo(); // Chama a função para atualizar o resto do formulário
        }
    });

    // Esconde os resultados se clicar fora
    document.addEventListener('click', (e) => {
        if (!e.target.closest('.search-container')) {
            productResultsDiv.style.display = 'none';
        }
    });

    // --- FIM DA LÓGICA DE BUSCA ---

    document.getElementById('headers-row').addEventListener('click', e => {
        if (e.target.classList.contains('sortable')) {
            const column = e.target.dataset.column;
            if (sortState.column === column) {
                sortState.direction = sortState.direction === 'asc' ? 'desc' : 'asc';
            } else {
                sortState.column = column;
                sortState.direction = 'asc';
            }
            updateTable();
        }
    });

    document.getElementById('history-filters-container').addEventListener('input', e => {
        const target = e.target;
        const column = target.dataset.column;
        if (column) {
            filterState[column] = target.value;
            updateTable();
        }
    });

    function popularFiltros() {
        const filtroSubtipo = document.getElementById('filtro-subtipo');
        const filtroObra = document.getElementById('filtro-obra');

        // Popula Sub-Tipos
        const subTipos = new Set();
        Object.values(configData.tipos_entrada || {}).forEach(tipo => subTipos.add(tipo.nome));
        Object.values(configData.tipos_saida || {}).forEach(tipo => subTipos.add(tipo.nome));
        subTipos.add('Importação NF'); // Adicionado manualmente

        filtroSubtipo.innerHTML = '<option value="">Todos</option>';
        subTipos.forEach(subTipo => {
            filtroSubtipo.innerHTML += `<option value="${subTipo}">${subTipo}</option>`;
        });

        // Popula Obras
        filtroObra.innerHTML = '<option value="">Todas</option>';
        Object.values(configData.obras || {}).forEach(obra => {
            filtroObra.innerHTML += `<option value="${obra.nome}">${obra.nome}</option>`;
        });

        // Popula Fornecedores
        const filtroFornecedor = document.getElementById('filtro-fornecedor');
        filtroFornecedor.innerHTML = '<option value="">Todos</option>';
        for (const fornecedorId in configData.fornecedores) {
            const fornecedor = configData.fornecedores[fornecedorId];
            filtroFornecedor.innerHTML += `<option value="${fornecedorId}">${fornecedor.nome}</option>`;
        }
    }

    // Listener para produtos em tempo real
    onSnapshot(query(collection(db, 'produtos'), where("arquivado", "!=", true)), (snapshot) => {
        const tempMap = {};
        snapshot.forEach(doc => {
            tempMap[doc.id] = { id: doc.id, ...doc.data() };
        });
        productsMap = tempMap;
        // Opcional: log para confirmar a atualização em tempo real
        // console.log('Products map updated in real-time.', Object.keys(productsMap).length, 'products loaded.');
    });

    onSnapshot(query(collection(db, 'movimentacoes')), (snapshot) => {
        allMovements = snapshot.docs.map(doc => {
            const data = doc.data();
            return { id: doc.id, ...data };
        });
        if (initialDataLoaded) {
            updateTable();
        }
    });

    loadInitialData().then(() => {
        handleToggleChange();
        initialDataLoaded = true;
        updateTable();
        popularDropdownsCadastroModal();
        popularFiltros(); // Popula os filtros

        // Handle URL parameters
        const urlParams = new URLSearchParams(window.location.search);

        // Handle Obra Filter
        const obraId = urlParams.get('obraId');
        if (obraId) {
            const obraSelect = document.getElementById('filtro-obra');
            if (obraSelect) {
                // Wait for options to populate if needed, but popularFiltros() is called before
                // Note: popularFiltros populates with Names as values?? Let's check popularFiltros implementation.
                // In popularFiltros: `filtroObra.innerHTML += `<option value="${obra.nome}">${obra.nome}</option>`;`
                // Wait, the existing code uses Name as value?
                // `Object.values(configData.obras || {}).forEach(obra => { filtroObra.innerHTML += `<option value="${obra.nome}">${obra.nome}</option>`; });`
                // This is weird. Usually IDs are used.
                // Let's verify popularFiltros in this file.

                // If it uses names, we must find the name from the ID.
                const obraData = configData.obras ? configData.obras[obraId] : null;
                if (obraData) {
                    obraSelect.value = obraData.nome;
                    filterState['obraId'] = obraData.nome; // The filter logic likely filters by the cell value which is Name.
                    updateTable();
                }
            }
        }

        // Handle Action Type (Entrada/Saida)
        const tipoAcao = urlParams.get('tipo');
        if (tipoAcao) {
             if (tipoAcao === 'entrada' && !toggle.checked) {
                // Already entrada by default usually, but ensure
                toggle.checked = true;
                handleToggleChange();
            } else if (tipoAcao === 'saida' && toggle.checked) {
                toggle.click(); // Trigger change
            }
        }

        // Exibe o formulário que estava oculto por padrão
        document.getElementById('movement-wrapper').style.display = 'block';
        loadingOverlay.style.display = 'none'; // Esconde o loader
    });
});

// Recalcula usando a regra central de custo médio móvel.
async function atualizarCustoMedioProduto(produtoId) {
    const resultado = await recalcularCustoMedioProdutoCentral(db, produtoId);
    console.log(`Custo médio do produto ${produtoId} atualizado para ${resultado.custoMedio.toFixed(3)}`);
}
