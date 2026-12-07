import { calcularCustoMedioMovel, calcularCustoTotalEntrada, obterDataEfetivaMovimento, obterTimestampMillis } from './custo-medio.js';
const n=v=>Number(v??0);
const pos=v=>Number.isFinite(v)&&v>0;
const near=(a,b)=>Math.abs(a-b)<=1e-8*Math.max(1,Math.abs(a),Math.abs(b));
export const order=(a,b)=>obterTimestampMillis(obterDataEfetivaMovimento(a))-obterTimestampMillis(obterDataEfetivaMovimento(b))||String(a.id).localeCompare(String(b.id));
export const custoEntrada=m=>pos(n(m.quantidade))?calcularCustoTotalEntrada(m)/n(m.quantidade):0;
const inv=(m,ids)=>m.ajuste_inventario===true||m.preserva_custo_medio===true||ids.idsInventarioEntrada.has(m.tipo_entradaId);
export function auditar(movs,p,conversoes,limite=30){
 const entradas=movs.filter(m=>m.tipo==='entrada').sort(order);
 const ps=entradas.map(custoEntrada).filter(pos).sort((a,b)=>a-b),i=Math.floor(ps.length/2);
 const med=ps.length?(ps.length%2?ps[i]:(ps[i-1]+ps[i])/2):0;
 const r=conversoes[p.conversaoId],un=v=>String(v||'').normalize('NFKC').trim().toUpperCase();
 let anterior=0;
 return entradas.map(m=>{
  const custo=custoEntrada(m),motivos=[],variacao=med>0&&pos(custo)?(custo/med-1)*100:0;
  const variacaoAnterior=pos(anterior)&&pos(custo)?(custo/anterior-1)*100:0;
  if(Math.abs(variacaoAnterior)>=limite)motivos.push('Variação de '+variacaoAnterior.toFixed(1)+'% da entrada anterior');
  if(Math.max(Math.abs(variacao),Math.abs(variacaoAnterior))>=100)motivos.push('Prioridade alta');
  if(pos(custo))anterior=custo;
  if(!pos(custo))motivos.push('Custo zero ou inválido');
  if(!pos(n(m.quantidade)))motivos.push('Quantidade inválida');
  if(Math.abs(variacao)>=limite)motivos.push('Variação de '+variacao.toFixed(1)+'% da mediana');
  const a=n(String(r?.qtd_compra??'').replace(',','.')),b=n(String(r?.qtd_padrao??'').replace(',','.'));
  if(r&&un(m.un_compra)===un(r.medida_compra)&&un(p.un)===un(r.medida_padrao)&&pos(a)&&pos(b)&&pos(n(m.quantidade_compra))&&!near(n(m.quantidade_compra)*b/a,n(m.quantidade))&&!m.ajuste_inventario&&!m.preserva_custo_medio)motivos.push('Conversão divergente (conferir regra histórica)');
  return {id:m.id,custo,mediana:med,variacao,variacaoAnterior,motivos};
 });
}
export function simular(produto,movs,selecoes,ids){
 if(!selecoes.size)throw Error('Selecione as entradas e informe os custos corretos.');
 const ordenadas=[...movs].sort(order),porId=new Map(ordenadas.map(m=>[m.id,m])),patches=new Map();
 for(const [id,preco] of selecoes){
  const m=porId.get(id),q=n(m?.quantidade);
  if(!m||m.tipo!=='entrada'||!pos(preco)||!pos(q))throw Error('Entrada ou custo inválido: '+id);
  const total=q*preco,enc=n(m.icms)+n(m.ipi)+n(m.frete),qCompra=n(m.quantidade_compra||q);
  if(!pos(qCompra)||!pos(total)||!Number.isFinite(enc)||enc<0||total<enc)throw Error('Custo menor que encargos ou quantidade de compra inválida: '+id);
  const campos={valor_unitario:(total-enc)/qCompra,custo_total_entrada:total};
  if(inv(m,ids))Object.assign(campos,{ajuste_inventario:true,preserva_custo_medio:false,custo_inventario_corrigido_manualmente:true,valorMedioHistorico:preco});
  patches.set(id,campos);
 }
 const primeiro=ordenadas.find(m=>selecoes.has(m.id)).id;
 const antes=calcularCustoMedioMovel(ordenadas,ids);
 const depois=calcularCustoMedioMovel(ordenadas.map(m=>({...m,...patches.get(m.id)})),{...ids,reconciliarHistorico:true,desdeMovimentoId:primeiro});
 const alertasAntes=new Set(antes.alertas.map(a=>a.tipo+':'+a.movimentoId));
 if(depois.alertas.some(a=>!alertasAntes.has(a.tipo+':'+a.movimentoId)))throw Error('A correção criaria inconsistência histórica.');
 if(!near(antes.quantidade,depois.quantidade))throw Error('Quantidade física divergente.');
 const inicio=ordenadas.findIndex(m=>m.id===primeiro);
 const linhasAntes=new Map(antes.linhas.map(l=>[l.movimentoId,l]));
 const linhasDepois=new Map(depois.linhas.map(l=>[l.movimentoId,l]));
 for(const c of depois.correcoesMovimentos){
  // Nunca alterar quantidades, conversões ou endereços em correção financeira.
  const {quantidade_compra, ...financeiro}=c.dados;
  if(porId.get(c.id)?.tipo==='entrada'&&quantidade_compra!==undefined&&pos(n(porId.get(c.id).quantidade_compra))&&!near(n(porId.get(c.id).quantidade_compra),quantidade_compra))throw Error('Inventário posterior possui quantidade de compra incompatível; revise o lançamento '+c.id);
  patches.set(c.id,{...patches.get(c.id),...financeiro});
 }
 // Saídas antigas sem custo histórico jamais podem cair no custo atual após a correção.
 // Preenche somente a referência ausente, pelo custo vigente naquela data.
 for(const m of ordenadas.slice(0,inicio)){
  if(m.tipo!=='saida'&&m.tipo!=='reserva')continue;
  if(pos(n(m.valorMedioHistorico)))continue;
  const l=linhasAntes.get(m.id);
  const custo=m.tipo==='saida'?l?.custoUnitarioMovimento:l?.custoMedioApos;
  if(!pos(custo))throw Error('Sem base histórica para valorizar movimento anterior '+m.id);
  patches.set(m.id,{valorMedioHistorico:custo,custoTotal:n(m.quantidade)*custo,custoRecalculadoPorEdicao:true});
 }
 const mudancas=[];
 for(const [id,campos] of patches){
  const m=porId.get(id),alterados={};
  for(const [k,v] of Object.entries(campos)){
   if(typeof v==='number'&&!Number.isFinite(v))throw Error('Custo inválido no movimento '+id);
   if(k!=='custoRecalculadoPorEdicao'&&m[k]!==v)alterados[k]=v;
  }
  if(Object.keys(alterados).length){
   alterados.custoRecalculadoPorEdicao=true;
   mudancas.push({id,antes:Object.fromEntries(Object.keys(alterados).map(k=>[k,Object.hasOwn(m,k)?{existe:true,valor:m[k]}:{existe:false}])),depois:alterados});
  }
 }
 const custoFinal=depois.custoMedio||depois.ultimoCustoMedioValido;
 if(!pos(custoFinal))throw Error('Não existe custo final positivo verificável.');
 const saldo=(produto.locacoes||[]).reduce((s,l)=>s+n(l.estoque),0)+n(produto.estoque);
 const avisos=[];
 if(!near(saldo,depois.quantidade))avisos.push('Saldo cadastrado ('+saldo+') difere do histórico ('+depois.quantidade+'). A quantidade não será alterada. Confira antes de aplicar.');
 if(antes.alertas.length)avisos.push('Histórico já possui '+antes.alertas.length+' alerta(s). Confira antes de aplicar.');
 const obras=new Map(),detalhes=[];
 for(const m of ordenadas){
  const l=linhasDepois.get(m.id),a=linhasAntes.get(m.id);
  if(!l||!a||!['saida','reserva'].includes(m.tipo))continue;
  const patch=patches.get(m.id),old=pos(n(m.valorMedioHistorico))?n(m.valorMedioHistorico):n(produto.valorMedio);
  const novo=patch?.valorMedioHistorico??(pos(n(m.valorMedioHistorico))?n(m.valorMedioHistorico):custoFinal);
  if(near(old,novo)&&!mudancas.some(c=>c.id===m.id))continue;
  const before=n(m.quantidade)*old,after=n(m.quantidade)*novo;
  detalhes.push({id:m.id,data:obterTimestampMillis(obterDataEfetivaMovimento(m)),tipo:m.tipo,obraId:m.obraId||'',q:n(m.quantidade),antes:old,depois:novo});
  const key=JSON.stringify([m.obraId||'',m.tipo]),w=obras.get(key)||{obraId:m.obraId||'',tipo:m.tipo,antes:0,depois:0};
  w.antes+=before;w.depois+=after;obras.set(key,w);
 }
 return {mudancas,custoAntes:n(produto.valorMedio),custoFinal,saldo,saldoHistorico:depois.quantidade,avisos,obras:[...obras.values()],detalhes,primeiro,entradaAntes:ordenadas.filter(m=>selecoes.has(m.id)).reduce((s,m)=>s+calcularCustoTotalEntrada(m),0),entradaDepois:ordenadas.filter(m=>selecoes.has(m.id)).reduce((s,m)=>s+n(m.quantidade)*selecoes.get(m.id),0)};
}
