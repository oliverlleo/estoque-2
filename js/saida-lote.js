import { db } from './firebase-config.js';
import { collection,getDocsFromServer,query,where } from 'https://www.gstatic.com/firebasejs/9.6.1/firebase-firestore.js';
import { lerListaSaidas,codigoSaida,sugerirOrigens,resumoSaidas,quantidadePlanejada,podeConfirmarSaida } from './saida-core.js?v=4';
import { registrarSaida,criarRefsSaida } from './saida-service.js';
const $=id=>document.getElementById(id);
const fmt=n=>Number(n).toLocaleString('pt-BR',{maximumFractionDigits:12});
const esc=v=>String(v??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
export function instalarSaidaLote({getConfig,estaOcupado}){
 const modal=$('saida-lote-modal'),button=$('btn-saida-lote');
 let rows=[],busy=false,started=false,header=null;
 const ids=['sl-tipo','sl-obra','sl-requisitante','sl-obs','sl-lista','sl-coluna-quantidade'];
 const status=(s,erro=false)=>{$('sl-status').textContent=s;$('sl-status').style.color=erro?'#b91c1c':'#334155';};
 const config=()=>getConfig()||{};
 const tipo=()=>config().tipos_saida?.[$('sl-tipo').value];
 function lock(){
  for(const id of ids)$(id).disabled=busy||started;
  $('sl-verificar').disabled=busy||started;
  $('sl-novo').disabled=busy;
  $('sl-confirmar').disabled=busy||!rows.some(r=>r.checked&&can(r));
  $('sl-fechar').disabled=busy;
  $('sl-copy-pendentes').disabled=busy;
  $('sl-progress').hidden=!busy;
  modal.setAttribute('aria-busy',String(busy));
 }
 const can=podeConfirmarSaida;
 const planejado=quantidadePlanejada;
 const un=r=>r.produto?.un||'';
 function estado(r){
  if(r.erro)return r.erro;
  if(r.failure)return r.failure;
  if(r.done)return (r.result==='reserva'?'Reserva':'Saída')+' registrada: '+fmt(r.registrada)+' '+un(r)+(r.quantidade-r.registrada>1e-9?' • Faltam '+fmt(r.quantidade-r.registrada):'');
  if(!r.estoque)return 'Sem estoque • Faltam '+fmt(r.quantidade);
  if(!can(r))return 'Distribuição inválida. Confira as quantidades.';
  const faltam=Math.max(0,r.quantidade-planejado(r));
  return faltam>1e-9?'Parcial: registrar '+fmt(planejado(r))+' • Faltam '+fmt(faltam):'Disponível';
 }
 function acao(r){
  if(r.done)return 'Registrado';
  if(r.attempt)return 'Verificar / tentar novamente';
  return can(r)&&r.quantidade-planejado(r)>1e-9?'Confirmar parcial: '+fmt(planejado(r)):'Confirmar';
 }
 function atualizarResumo(){
  const s=resumoSaidas(rows);
  $('sl-summary').textContent=rows.length+' item(ns) • '+s.registrados+' com registro • '+s.completos+' completos • '+s.pendentes.length+' pendentes • '+rows.filter(can).length+' disponíveis para confirmação';
  $('sl-result').hidden=!started||!rows.length;
  $('sl-result-summary').textContent=s.completos+' completo(s) • '+s.parciais+' parcial(is) • '+s.semRegistro+' sem registro • '+s.pendentes.length+' com pendências';
  $('sl-result-body').innerHTML=s.items.map(r=>'<tr><td><strong>'+esc(r.codigo)+'</strong><br><small>'+esc(r.produto?.descricao||'')+'</small></td><td>'+esc(un(r)||'—')+'</td><td>'+esc(r.solicitada===null?'—':fmt(r.solicitada))+'</td><td>'+fmt(r.registrada)+'</td><td>'+esc(r.faltante===null?'—':fmt(r.faltante))+'</td><td class="'+(r.completo?'sl-ok':'sl-warn')+'">'+esc(r.completo?'Concluído':r.done?'Parcial — falta registrar o restante':r.failure?'Registro não confirmado: '+r.failure:r.erro||(!r.estoque?'Sem estoque':r.estoque<r.quantidade?'Estoque insuficiente; não confirmado':'Não confirmado'))+'</td></tr>').join('');
  const valid=s.pendentes.filter(r=>r.faltante>1e-9&&(!r.attempt||r.done));
  $('sl-pendentes-text').value=valid.length?'Código\tQuantidade\n'+valid.map(r=>r.codigo+'\t'+Number(r.faltante.toFixed(12)).toString().replace('.',',')).join('\n'):'';
  $('sl-pendentes-text').hidden=!valid.length;
  $('sl-copy-pendentes').hidden=!valid.length;
 }
 function options(){
  for(const [target,source,placeholder] of [['sl-tipo','mov-tipo-saida','Tipo de saída...'],['sl-obra','mov-obra','Obra...']]){
   const select=$(target),orig=$(source);
   select.replaceChildren(...Array.from(orig.options,o=>new Option(o.textContent,o.value)));
   select.value=orig.value;if(!select.options.length)select.add(new Option(placeholder,''));
  }
  $('sl-requisitante').value=$('mov-requisitante').value;$('sl-obs').value=$('mov-observacao-saida').value;
  updateRequired();
 }
 function updateRequired(){$('sl-obra').required=tipo()?.informa_obra===true;$('sl-obra-label').textContent='Obra'+($('sl-obra').required?' *':'');}
 function open(){if(estaOcupado()||busy)return;if(!started&&!rows.length)options();modal.style.display='block';lock();}
 function close(){if(!busy)modal.style.display='none';}
 function reset(){if(busy)return;if(rows.some(r=>r.attempt&&!r.done)&&!confirm('Há itens com tentativa de registro não confirmada. Confira o histórico antes de iniciar outro lote. Continuar?'))return;
  if(rows.some(r=>r.done)&&!confirm('Este lote possui materiais já registrados. Iniciar outra lista sem repetir as baixas concluídas?'))return;
  rows=[];started=false;header=null;$('sl-lista').value='';$('sl-coluna-quantidade').value='';options();status('Cole os códigos e quantidades para verificar.');render();}
 function validarCabecalho(){
  const tipoSaidaId=$('sl-tipo').value,obraId=$('sl-obra').value,requisitante=$('sl-requisitante').value.trim(),observacao=$('sl-obs').value;
  if(!tipoSaidaId||!tipo())throw Error('Selecione o tipo de saída.');
  if(tipo().informa_obra===true&&!obraId)throw Error('Selecione a obra.');
  if(!requisitante)throw Error('Informe o requisitante.');
  return {tipoSaidaId,obraId,requisitante,observacao};
 }
 function render(){
  $('sl-table').hidden=!rows.length;
  atualizarResumo();
  $('sl-body').innerHTML=rows.map((r,i)=>{
   const ready=can(r),locked=busy||r.done||!!r.attempt;
   const orig=(r.origens||[]).map((o,j)=>'<label class="sl-origin"><span>'+esc(config().locais?.[o.localId]?.nome||o.localId)+' / '+esc(o.locacao||'(sem endereço)')+' <small>('+fmt(o.saldo)+')</small></span><input type="number" min="0" step="any" max="'+o.saldo+'" value="'+o.quantidade+'" data-row="'+i+'" data-origin="'+j+'" aria-label="Quantidade nesta origem" '+(locked?'disabled':'')+'></label>').join('');
   const state=estado(r);
   return '<tr><td><input type="checkbox" aria-label="Selecionar '+esc(r.codigo)+'" data-check="'+i+'" '+(r.checked?'checked':'')+' '+(!ready||busy?'disabled':'')+'></td><td><strong>'+esc(r.codigo)+'</strong><br><small>'+esc(r.produto?.descricao||'')+'</small></td><td>'+esc(r.produto?.un||'—')+'</td><td>'+esc(r.quantidade==null?'—':fmt(r.quantidade))+'</td><td>'+esc(r.estoque==null?'—':fmt(r.estoque))+'</td><td>'+orig+'</td><td><span data-state="'+i+'" class="'+(r.done&&r.quantidade-r.registrada<=1e-9||ready&&!r.failure&&r.quantidade-planejado(r)<=1e-9?'sl-ok':'sl-warn')+'">'+esc(state)+'</span>'+(r.ambiguas?'<small class="sl-warn"><br>Endereços inválidos/duplicados ignorados: '+r.ambiguas+'</small>':'')+'</td><td><button type="button" class="btn btn-success" data-one="'+i+'" '+(!ready||busy?'disabled':'')+'>'+esc(acao(r))+'</button></td></tr>';
  }).join('');
  lock();
 }
 function invalidate(){if(started||busy)return;rows=[];header=null;render();status('Dados alterados. Verifique novamente antes de confirmar.');}
 async function verify(){
  if(busy||started||estaOcupado())return;
  try{
   header=validarCabecalho();const col=$('sl-coluna-quantidade').value;if(col&&(!Number.isInteger(Number(col))||Number(col)<2||Number(col)>100))throw Error('Informe uma coluna de quantidade entre 2 e 100.');const texto=$('sl-lista').value;
   if(!texto.trim())throw Error('Cole pelo menos um código e quantidade.');
   busy=true;rows=[];render();status('Consultando estoque atualizado...');
   const snap=await getDocsFromServer(query(collection(db,'produtos'),where('arquivado','!=',true)));
   const map=new Map();for(const d of snap.docs){const p={...d.data(),id:d.id};const k=codigoSaida(p.codigo);if(!map.has(k))map.set(k,[]);map.get(k).push(p);}
   const parsed=lerListaSaidas(texto,{colunaQuantidade:col?Number(col)-1:null,codigos:map});
   if(!parsed.length)throw Error('Cole pelo menos um código e quantidade.');
   if(parsed.length>500)throw Error('Limite de 500 produtos por lote. Divida a lista.');
   rows=parsed.map(r=>{if(r.erro)return {...r,origens:[]};const found=map.get(r.codigo)||[];if(found.length!==1)return {...r,origens:[],erro:found.length?'Código duplicado; confira o cadastro.':'Produto não encontrado.'};
    const produto=found[0],s=sugerirOrigens(produto,r.quantidade);return {...r,produto,...s,checked:false};});
   status('Confira as origens sugeridas. Marque ou confirme individualmente os materiais.');
  }catch(e){status(e.message,true);}finally{busy=false;render();}
 }
 async function commit(indices){
  if(busy||estaOcupado())return;
  try{
   const dados=header||validarCabecalho();
   const selecionados=indices.map(i=>rows[i]).filter(can);if(!selecionados.length)throw Error('Nenhum item válido selecionado.');
   const nome=tipo()?.reservar_estoque==true?'reserva':'saída';
   const parciais=selecionados.filter(r=>r.quantidade-planejado(r)>1e-9);
   const aviso=parciais.length?'\n\nATENÇÃO — REGISTRO PARCIAL:\n'+parciais.map(r=>r.codigo+': registrar '+fmt(planejado(r))+' de '+fmt(r.quantidade)+' '+un(r)).join('\n')+'\nO restante ficará pendente.':'';
   if(!confirm('Confirmar '+nome+' de '+selecionados.length+' produto(s)? Cada produto será processado separadamente.'+aviso))return;
   started=true;busy=true;header=dados;render();let ok=0,fail=0;
   for(const r of selecionados){
    status('Processando '+r.codigo+'...');
    try{
     if(!r.attempt){const origens=r.origens.filter(o=>o.quantidade>0).map(({localId,locacao,quantidade})=>({localId,locacao,quantidade}));r.attempt={origens,refs:criarRefsSaida(origens.length)};}
     const result=await registrarSaida({...dados,productId:r.produto.id},r.attempt.origens,{refs:r.attempt.refs,exigirSaldoReserva:true});
     r.registrada=r.attempt.origens.reduce((s,o)=>s+o.quantidade,0);r.done=true;r.result=result.tipo;r.checked=false;r.failure='';ok++;
    }catch(e){r.failure=e.message||'Falha de comunicação';r.checked=false;fail++;}
    render();
   }
   const resumo=resumoSaidas(rows);status(ok+' produto(s) registrado(s) nesta confirmação; '+fail+' com falha. '+resumo.pendentes.length+' item(ns) pendente(s) no lote. Confira o relatório abaixo.',fail>0);
  }catch(e){status(e.message,true);}finally{busy=false;render();}
 }
 button.addEventListener('click',open);$('sl-fechar').onclick=close;$('sl-novo').onclick=reset;$('sl-verificar').onclick=verify;
 for(const id of ids)$(id).addEventListener('input',()=>{updateRequired();invalidate();});
 $('sl-body').addEventListener('input',e=>{
  if(busy)return;const el=e.target;
  if(el.hasAttribute('data-origin')){
   const i=Number(el.dataset.row),r=rows[i];if(r.attempt||r.done)return;
   r.origens[Number(el.dataset.origin)].quantidade=el.value===''?0:Number(el.value);
   const ready=can(r),checkbox=$('sl-body').querySelector('[data-check="'+i+'"]'),one=$('sl-body').querySelector('[data-one="'+i+'"]'),state=$('sl-body').querySelector('[data-state="'+i+'"]');
   if(!ready){r.checked=false;checkbox.checked=false;}
   checkbox.disabled=!ready;one.disabled=!ready;
   state.textContent=estado(r);state.className=ready&&r.quantidade-planejado(r)<=1e-9?'sl-ok':'sl-warn';one.textContent=acao(r);
   atualizarResumo();
   lock();
  }else if(el.hasAttribute('data-check')){
   const r=rows[Number(el.dataset.check)];r.checked=el.checked&&can(r);lock();
  }
 });
 $('sl-body').addEventListener('click',e=>{const b=e.target.closest('[data-one]');if(b)commit([Number(b.dataset.one)]);});
 $('sl-confirmar').onclick=()=>commit(rows.map((r,i)=>r.checked?i:-1).filter(i=>i>=0));
 $('sl-copy-pendentes').onclick=async()=>{if(busy)return;const el=$('sl-pendentes-text');try{await navigator.clipboard.writeText(el.value);status('Lista de pendências copiada.');}catch{el.focus();el.select();status('Lista selecionada. Use Ctrl+C para copiar.');}};
 function protegerSaida(e){if(busy||rows.some(r=>r.attempt&&!r.done)){e.preventDefault();e.returnValue='';}}
 window.addEventListener('beforeunload',protegerSaida);
 document.addEventListener('keydown',e=>{if(busy&&e.key==='Escape'){e.preventDefault();e.stopImmediatePropagation();}},true);
 document.addEventListener('click',e=>{if(busy&&e.target.closest('a[href]')){e.preventDefault();e.stopImmediatePropagation();status('Processamento em andamento. Não saia antes da conclusão.',true);}},true);
 lock();
}
