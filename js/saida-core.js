// Regras puras utilizadas na saída individual e em lote.
export const codigoSaida = v => String(v ?? '').trim().toUpperCase();
const EPS = 1e-9;
export const saldoLocacao = l => { const n=Number(l?.estoque);return Number.isFinite(n)&&n>0?n:0; };
const chave = l => JSON.stringify([l.localId || '',l.locacao || '']);
export function lerListaSaidas(texto) {
 const linhas=[],porCodigo=new Map();
 for(const [i,raw] of String(texto||'').split(/\r?\n/).entries()){
  const line=raw.trim();if(!line)continue;
  const m=line.match(/^(.+?)(?:\t+|\s*;\s*|\s+)(\d+(?:[.,]\d+)?)$/);
  if(i===0&&/^(c[oó]digo|codigo do produto)\s*(?:\t+|;|\s+)\s*(qtde\.?|qtd\.?|quantidade)$/i.test(line))continue;
  const q=m?Number(m[2].replace(',','.')):NaN;
  if(!m||!Number.isFinite(q)||q<=0){linhas.push({codigo:line,erro:'Linha '+(i+1)+': informe código e quantidade positiva.'});continue;}
  const codigo=codigoSaida(m[1]);
  if(!codigo){linhas.push({codigo:line,erro:'Código vazio.'});continue;}
  const anterior=porCodigo.get(codigo);
  if(anterior){anterior.quantidade+=q;if(!Number.isFinite(anterior.quantidade))anterior.erro='Quantidade total inválida.';}
  else{const row={codigo,quantidade:q};porCodigo.set(codigo,row);linhas.push(row);}
 }
 return linhas;
}
export function sugerirOrigens(produto,quantidade){
 const locs=Array.isArray(produto.locacoes)?produto.locacoes:[];
 const contagem=new Map();for(const l of locs)contagem.set(chave(l),(contagem.get(chave(l))||0)+1);
 const disponiveis=locs.filter(l=>l.localId&&contagem.get(chave(l))===1).map(l=>({localId:l.localId,locacao:l.locacao||'',saldo:saldoLocacao(l),quantidade:0}));
 disponiveis.sort((a,b)=>b.saldo-a.saldo||chave(a).localeCompare(chave(b)));
 let restante=quantidade;
 for(const l of disponiveis){l.quantidade=Math.min(l.saldo,Math.max(0,restante));restante-=l.quantidade;}
 return {origens:disponiveis,estoque:disponiveis.reduce((s,l)=>s+l.saldo,0),suficiente:restante<=EPS,ambiguas:locs.length-disponiveis.length};
}
export function prepararSaida(produto,tipo,dados,origens,{exigirSaldoReserva=false}={}){
 if(!produto||produto.arquivado===true)throw Error('Produto não encontrado ou arquivado.');
 if(!tipo||!dados.tipoSaidaId)throw Error('Tipo de saída inválido.');
 if(tipo.informa_obra===true&&!dados.obraId)throw Error('Selecione a obra obrigatória para este tipo de saída.');
 const reserva=tipo.reservar_estoque==true;
 const desconta=!reserva&&tipo.movimenta_estoque==true;
 const locacoes=(Array.isArray(produto.locacoes)?produto.locacoes:[]).map(l=>({...l}));
 if(!origens.length)throw Error('Informe uma origem.');
 const custo=Number(produto.valorMedio??0);
 if(!Number.isFinite(custo)||custo<0)throw Error('Custo médio inválido no cadastro.');
 const vistos=new Set(),movimentos=[];
 for(const o of origens){
  const quantidade=Number(o.quantidade);
  if(!Number.isFinite(quantidade)||quantidade<=0)throw Error('Quantidade inválida.');
  const key=chave(o);if(vistos.has(key))throw Error('Origem duplicada.');vistos.add(key);
  const matches=locacoes.map((l,i)=>[l,i]).filter(([l])=>chave(l)===key);
  const precisaSaldo=!reserva||exigirSaldoReserva;
  if(matches.length>1)throw Error('Locação ambígua no cadastro.');
  if(precisaSaldo&&matches.length!==1)throw Error('Locação selecionada não encontrada.');
  if(reserva&&!precisaSaldo&&locacoes.some(l=>l.locacao)&&matches.length!==1)throw Error('Selecione uma locação válida para a reserva.');
  if(precisaSaldo&&saldoLocacao(matches[0][0])+EPS<quantidade)throw Error('Estoque insuficiente na locação '+(o.locacao||'(sem endereçamento)')+'. Disponível: '+saldoLocacao(matches[0][0]));
  if(desconta)locacoes[matches[0][1]].estoque=Math.max(0,saldoLocacao(matches[0][0])-quantidade);
  const inventario=!reserva&&String(tipo.nome||'').normalize('NFD').replace(/[\u0300-\u036f]/g,'').trim().toLowerCase()==='inventario';
  const custoTotal=quantidade*custo;if(!Number.isFinite(custoTotal))throw Error('Custo total inválido.');
  movimentos.push({tipo:reserva?'reserva':'saida',productId:dados.productId,localId:o.localId||'',locacao:o.locacao||'',quantidade,tipo_saidaId:dados.tipoSaidaId,requisitante:dados.requisitante||'',obraId:dados.obraId||'',observacao:dados.observacao||'',valorMedioHistorico:custo,custoTotal,...(inventario?{ajuste_inventario:true,preserva_custo_medio:true}:{})});
 }
 return {movimentos,locacoes,desconta};
}
