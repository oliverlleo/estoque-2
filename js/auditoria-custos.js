import { db } from './firebase-config.js';
import { collection,doc,getDocsFromServer,getDocFromServer,query,where,runTransaction,serverTimestamp,deleteField } from 'https://www.gstatic.com/firebasejs/9.6.1/firebase-firestore.js';
import { obterIdsInventario,obterDataEfetivaMovimento,obterTimestampMillis } from './custo-medio.js';
import { auditar,simular,order,custoEntrada } from './auditoria-custos-core.js';
const $=id=>document.getElementById(id);
const permitido = ["localhost","127.0.0.1","[::1]","admin-auditoria-custos.estoque-2.pages.dev","admin-auditoria-custos.gerenciamentoestoque.pages.dev"].includes(location.hostname);
const money=n=>Number(n).toLocaleString('pt-BR',{style:'currency',currency:'BRL',maximumFractionDigits:6});
const qty=n=>Number(n).toLocaleString('pt-BR',{maximumFractionDigits:12});
const date=m=>new Date(obterTimestampMillis(obterDataEfetivaMovimento(m))).toLocaleString('pt-BR');
const esc=s=>String(s??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
let produtos=[],movs=[],conversoes={},obras={},ids={},current=null,plan=null,chosen=new Map(),busy=false;
const rows=snap=>snap.docs.map(d=>({...d.data(),id:d.id}));
const map=snap=>Object.fromEntries(rows(snap).map(x=>[x.id,x]));
const msg=(s,err=false)=>{$('status').textContent=s;$('status').className=err?'error':'status';};
const parse=v=>Number(String(v).trim().replace(',','.'));
const stable=v=>JSON.stringify(v,(_,x)=>x&&typeof x==='object'&&!Array.isArray(x)?Object.fromEntries(Object.keys(x).sort().map(k=>[k,x[k]])):x);
const keyFields=m=>({id:m.id, tipo:m.tipo, tipo_entradaId:m.tipo_entradaId,tipo_saidaId:m.tipo_saidaId,quantidade:m.quantidade,quantidade_compra:m.quantidade_compra,valor_unitario:m.valor_unitario,custo_total_entrada:m.custo_total_entrada,valorMedioHistorico:m.valorMedioHistorico,custoTotal:m.custoTotal,icms:m.icms,ipi:m.ipi,frete:m.frete,un_compra:m.un_compra,ajuste_inventario:m.ajuste_inventario,preserva_custo_medio:m.preserva_custo_medio,custo_inventario_corrigido_manualmente:m.custo_inventario_corrigido_manualmente,custoRecalculadoPorEdicao:m.custoRecalculadoPorEdicao,obraId:m.obraId,data:obterTimestampMillis(obterDataEfetivaMovimento(m))});
const signature=(p,ms)=>stable({produto:{id:p.id,un:p.un,estoque:p.estoque,locacoes:p.locacoes,valorMedio:p.valorMedio,conversaoId:p.conversaoId},movs:[...ms].sort(order).map(keyFields)});
const getMovs=id=>movs.filter(m=>m.productId===id);
function invalidate(){plan=null;$('preview').hidden=true;$('apply').disabled=true;}
function renderAudit(){
 const limit=parse($('threshold').value);if(!Number.isFinite(limit)||limit<=0)return msg('Informe um percentual positivo.',true);
 const search=$('search').value.toLowerCase();
 const grouped=new Map();for(const m of movs){if(!grouped.has(m.productId))grouped.set(m.productId,[]);grouped.get(m.productId).push(m);}
 const data=produtos.filter(p=>[p.codigo,p.descricao].some(s=>String(s||'').toLowerCase().includes(search))).map(p=>{const a=auditar(grouped.get(p.id)||[],p,conversoes,limit);return {p,a,count:a.filter(x=>x.motivos.length).length};}).filter(r=>r.a.length&&(!$('only').checked||r.count));
 data.sort((a,b)=>b.count-a.count||String(a.p.codigo).localeCompare(String(b.p.codigo)));
 $('count').textContent=data.length+' produto(s) | '+data.reduce((s,r)=>s+r.count,0)+' entrada(s) sinalizada(s)';
 $('products').innerHTML=data.map(({p,a,count})=>'<tr><td>'+esc(p.codigo)+'</td><td>'+esc(p.descricao)+'</td><td>'+esc(p.un)+'</td><td>'+a.length+'</td><td>'+count+'</td><td>'+money(p.valorMedio||0)+'</td><td><button data-open="'+esc(p.id)+'">Revisar</button></td></tr>').join('');
}
function open(id){
 current=produtos.find(p=>p.id===id);if(!current)return;
 chosen=new Map();invalidate();$('editor').hidden=false;
 $('product-title').textContent=current.codigo+' — '+current.descricao+' ('+current.un+')';
 const list=getMovs(id),findings=new Map(auditar(list,current,conversoes,parse($('threshold').value)).map(x=>[x.id,x]));
 $('entries').innerHTML=list.filter(m=>m.tipo==='entrada').sort(order).map(m=>{const a=findings.get(m.id);return '<tr><td><input type="checkbox" data-select="'+esc(m.id)+'" aria-label="Selecionar entrada"></td><td>'+esc(date(m))+'</td><td>'+esc(m.nf||'—')+'</td><td>'+qty(m.quantidade)+'</td><td>'+money(a.custo)+'</td><td>'+money(custoEntrada(m)*Number(m.quantidade))+'</td><td class="'+(a.motivos.length?'warn':'')+'">'+esc(a.motivos.join('; ')||'—')+'</td><td><input data-price="'+esc(m.id)+'" inputmode="decimal" aria-label="Novo custo por unidade estocável" value="'+esc(String(a.custo))+'" disabled></td></tr>';}).join('');
 const children=produtos.filter(p=>p.originalProductId===id);
 $('children').textContent=children.length?'Atenção: '+children.length+' sobra(s) vinculada(s). A origem de cada lançamento de sobra não é registrada; custos históricos dessas sobras precisam de revisão individual: '+children.map(p=>p.codigo).join(', '):'';
 $('editor').scrollIntoView({block:'start'});
}
function getInput(id){return [...$('entries').querySelectorAll('[data-price]')].find(el=>el.dataset.price===id);}
function preview(){
 try{
  invalidate();if(!current)throw Error('Selecione o produto.');
  const ms=getMovs(current.id),result=simular(current,ms,chosen,ids);
  plan={...result,id:current.id,signature:signature(current,ms),selection:new Map(chosen)};
  $('summary').textContent='Custo médio salvo: '+money(result.custoAntes)+' → '+money(result.custoFinal)+' | Entradas selecionadas: '+money(result.entradaAntes)+' → '+money(result.entradaDepois)+' | Saldo físico preservado: '+qty(result.saldo)+' | '+result.mudancas.length+' registros a atualizar.';
  $('warnings').textContent=result.avisos.join(' • ');
  $('impact').innerHTML=result.obras.map(w=>'<tr><td>'+esc(obras[w.obraId]?.nome||w.obraId||'Sem obra')+'</td><td>'+esc(w.tipo)+'</td><td>'+money(w.antes)+'</td><td>'+money(w.depois)+'</td><td>'+money(w.depois-w.antes)+'</td></tr>').join('')||'<tr><td colspan="5">Nenhuma obra/reserva afetada.</td></tr>';
  $('details').innerHTML=result.detalhes.map(w=>'<tr><td>'+esc(new Date(w.data).toLocaleString('pt-BR'))+'</td><td>'+esc(w.tipo)+'</td><td>'+esc(obras[w.obraId]?.nome||w.obraId||'—')+'</td><td>'+qty(w.q)+'</td><td>'+money(w.antes)+'</td><td>'+money(w.depois)+'</td></tr>').join('');
  $('ack').checked=false;$('preview').hidden=false;$('apply').disabled=false;msg('Simulação pronta. Nenhuma alteração gravada.');
 }catch(e){msg(e.message,true);}
}
async function load(){
 if(!permitido||busy)return;
 busy=true;$('load').disabled=true;invalidate();$('editor').hidden=true;msg('Lendo dados atuais do Firestore...');
 try{
  const [p,m,c,o,e,s]=await Promise.all(['produtos','movimentacoes','conversoes','obras','tipos_entrada','tipos_saida'].map(name=>getDocsFromServer(collection(db,name))));
  produtos=rows(p);movs=rows(m);conversoes=map(c);obras=map(o);ids={idsInventarioEntrada:obterIdsInventario(map(e)),idsInventarioSaida:obterIdsInventario(map(s))};
  renderAudit();msg('Dados carregados. Revise os documentos antes de corrigir.');
 }catch(e){msg('Falha de leitura: '+e.message,true);}finally{busy=false;$('load').disabled=false;}
}
async function fresh(tx,id,expected){
 const pRef=doc(db,'produtos',id),pSnap=await tx.get(pRef);
 if(!pSnap.exists())throw Error('Produto removido.');
 const all=await getDocsFromServer(query(collection(db,'movimentacoes'),where('productId','==',id)));
 const snaps=await Promise.all(all.docs.map(d=>tx.get(d.ref)));
 const p={...pSnap.data(),id},ms=snaps.filter(d=>d.exists()).map(d=>({...d.data(),id:d.id}));
 if(signature(p,ms)!==expected)throw Error('O produto ou histórico mudou. Recarregue e simule novamente.');
 return {p,pRef,ms};
}
async function apply(){
 if(!permitido||busy||!plan)return;
 if(!$('ack').checked)return msg('Confirme que conferiu a prévia e que o produto está sem movimentações simultâneas.',true);
 if(produtos.some(p=>p.originalProductId===plan.id)&&!$('ack-children').checked)return msg('Confirme a revisão separada das sobras vinculadas.',true);
 if(!confirm('Aplicar a correção financeira ao produto e às movimentações dependentes? Nenhuma quantidade física será alterada.'))return;
 busy=true;$('apply').disabled=true;const snapshot=plan;let auditId;
 try{
  auditId=await runTransaction(db,async tx=>{
   const {p,pRef,ms}=await fresh(tx,snapshot.id,snapshot.signature);
   const recalc=simular(p,ms,snapshot.selection,ids);
   if(recalc.mudancas.length>450)throw Error('Mais de 450 alterações; correção atômica bloqueada.');
   if(stable(recalc.mudancas)!==stable(snapshot.mudancas)||recalc.custoFinal!==snapshot.custoFinal)throw Error('A simulação mudou. Recarregue.');
   const audit=doc(collection(db,'auditoria_custos_lote'));
   const changed=new Map(recalc.mudancas.map(x=>[x.id,x.depois]));
   const afterMovs=ms.map(m=>({...m,...changed.get(m.id)})),afterP={...p,valorMedio:recalc.custoFinal};
   const registro={productId:p.id,codigo:p.codigo||'',data:serverTimestamp(),antesProduto:Object.hasOwn(p,'valorMedio')?{existe:true,valor:p.valorMedio}:{existe:false},depoisProduto:recalc.custoFinal,mudancas:recalc.mudancas,assinaturaDepois:signature(afterP,afterMovs),status:'aplicada'};
   if(new TextEncoder().encode(JSON.stringify(registro)).length>800000)throw Error('Auditoria excede limite seguro; nenhuma gravação feita.');
   for(const c of recalc.mudancas)tx.update(doc(db,'movimentacoes',c.id),c.depois);
   tx.update(pRef,{valorMedio:recalc.custoFinal});
   tx.set(audit,registro);return audit.id;
  });
  $('audit-id').value=auditId;msg('Correção aplicada. ID de auditoria: '+auditId);invalidate();$('editor').hidden=true;
  // Recarregar os dados sem esconder a confirmação.
  busy=false;await load();msg('Correção aplicada e dados atualizados. ID de auditoria: '+auditId);
 }catch(e){msg('Não foi possível aplicar: '+e.message,true);}finally{busy=false;$('apply').disabled=!plan;}
}
async function undo(){
 if(!permitido||busy)return;
 const id=$('audit-id').value.trim();if(!id)return msg('Informe o ID de auditoria.',true);
 if(!confirm('Reverter esta correção? Só será permitido se o histórico não tiver mudado desde a aplicação.'))return;
 busy=true;
 try{
  await runTransaction(db,async tx=>{
   const aRef=doc(db,'auditoria_custos_lote',id),aSnap=await tx.get(aRef);
   if(!aSnap.exists())throw Error('Auditoria não encontrada.');
   const a=aSnap.data();if(a.status!=='aplicada')throw Error('Correção já revertida ou inválida.');
   const {pRef}=await fresh(tx,a.productId,a.assinaturaDepois);
   if(a.mudancas.length>450)throw Error('Auditoria extensa demais.');
   for(const c of a.mudancas)tx.update(doc(db,'movimentacoes',c.id),Object.fromEntries(Object.entries(c.antes).map(([k,v])=>[k,v.existe?v.valor:deleteField()])));
   tx.update(pRef,{valorMedio:a.antesProduto.existe?a.antesProduto.valor:deleteField()});
   tx.update(aRef,{status:'revertida',revertidaEm:serverTimestamp()});
  });
  busy=false;await load();msg('Correção revertida com sucesso.');
 }catch(e){msg('Reversão bloqueada: '+e.message,true);}finally{busy=false;}
}
if(!permitido){$('app').hidden=true;msg('Abra a versão administrativa no endereço admin-auditoria-custos.gerenciamentoestoque.pages.dev.',true);}
else{
 $('load').onclick=load;
 ['search','threshold','only'].forEach(id=>$(id).addEventListener('input',renderAudit));
 $('products').onclick=e=>{const b=e.target.closest('[data-open]');if(b&&!busy)open(b.dataset.open);};
 $('entries').addEventListener('input',e=>{const el=e.target,id=el.dataset.select||el.dataset.price;if(!id)return;invalidate();if(el.dataset.select){const input=getInput(id);input.disabled=!el.checked;if(el.checked)chosen.set(id,parse(input.value));else chosen.delete(id);}else if(chosen.has(id))chosen.set(id,parse(el.value));});
 $('select-alerts').onclick=()=>{
  if(!current||busy)return;
  const findings=new Map(auditar(getMovs(current.id),current,conversoes,parse($('threshold').value)).map(x=>[x.id,x]));
  for(const box of $('entries').querySelectorAll('[data-select]')){
   if(!findings.get(box.dataset.select)?.motivos.length)continue;
   if(!box.checked){box.checked=true;box.dispatchEvent(new Event('input',{bubbles:true}));}
  }
  msg('Entradas sinalizadas selecionadas para revisão. Confira cada preço; alertas não provam erro.');
 };
 $('bulk').onclick=()=>{const price=parse($('bulk-price').value);if(!Number.isFinite(price)||price<=0)return msg('Informe um custo positivo.',true);for(const id of chosen.keys()){chosen.set(id,price);getInput(id).value=String(price);}invalidate();};
 $('simulate').onclick=preview;$('apply').onclick=apply;$('undo').onclick=undo;
 const initial=new URLSearchParams(location.search).get('produto');
 $('load').addEventListener('click',()=>{if(initial)$('search').value=initial;});
}
