// Regras puras utilizadas na saída individual e em lote.
export const codigoSaida = v => String(v ?? '').trim().toUpperCase();
const EPS = 1e-9;
export const saldoLocacao = l => { const n=Number(l?.estoque);return Number.isFinite(n)&&n>0?n:0; };
const chave = l => JSON.stringify([l.localId || '',l.locacao || '']);
const cab = v => String(v??'').trim().normalize('NFD').replace(/[\u0300-\u036f]/g,'').toLowerCase().replace(/[^a-z0-9]/g,'');
const codHeaders=new Set(['codigo','cod','codproduto','codigoproduto','codigodoproduto','codigomaterial','codigodomaterial','sku','referencia','ref','codigointerno','codigodescricao','codigoedescricao','codigoprodutodescricao','codigoprodutoedescricao','codigomaterialdescricao','codigodescricaoproduto','codigoproduto']);
const qtdHeaders=new Set(['quantidade','quant','qtd','qtde','qte','qt','qtdade','quantidadesolicitada','qtdsolicitada','quantidadesaida','quantidadedesaida','qtdsaida','solicitado','quantidadepedida','qtdun','quantidadeun']);
function qtd(v){v=String(v??'').trim();if(!/^\d+(?:[.,]\d+)?$/.test(v)&&!/^\d{1,3}(?:\.\d{3})+,\d+$/.test(v))return NaN;const n=Number(v.includes(',')?v.replace(/\./g,'').replace(',','.'):v);return Number.isFinite(n)&&n>0?n:NaN;}
// Preferir código integral; se veio acompanhado da descrição, procurar apenas
// prefixos completos existentes no cadastro, do mais longo ao mais curto.
// Não cortar códigos compostos, não usar busca aproximada ou prefixo numérico parcial.
export function resolverCodigoSaida(valor,codigos){
 const original=codigoSaida(valor);
 if(!codigos||!original||codigos.has(original))return original;
 const partes=original.split(/\s+/);
 for(let n=partes.length-1;n>0;n--){
  const candidato=partes.slice(0,n).join(' ');
  if(codigos.has(candidato))return candidato;
  // Separador explícito entre código e descrição, inclusive " - ".
  if(/^(?:-|–|—|:)$/.test(partes[n-1])){
   const semSeparador=partes.slice(0,n-1).join(' ');
   if(semSeparador&&codigos.has(semSeparador))return semSeparador;
  }
 }
 return original;
}
export function lerListaSaidas(texto,{colunaQuantidade=null,codigos=null}={}){
 const linhas=[],porCodigo=new Map();let header=null;
 for(const [i,raw] of String(texto||'').replace(/^\uFEFF/,'').split(/\r?\n/).entries()){
  const line=raw.trim();if(!line)continue;
  const erro=(codigo,msg)=>linhas.push({codigo:codigo||'Linha '+(i+1),erro:'Linha '+(i+1)+': '+msg});
  let codigo='',q=NaN;
  if(raw.includes('\t')||raw.includes(';')){
   const f=raw.split(raw.includes('\t')?'\t':';').map(v=>v.trim().replace(/^"(.*)"$/,'$1'));
   const ci=f.map((v,j)=>codHeaders.has(cab(v))?j:-1).filter(j=>j>=0),qi=f.map((v,j)=>qtdHeaders.has(cab(v))?j:-1).filter(j=>j>=0);
   if(ci.length&&qi.length){header=ci.length===1&&qi.length===1?{c:ci[0],q:qi[0]}:{invalid:true};if(header.invalid)erro('Cabeçalho','colunas duplicadas de código ou quantidade');continue;}
   if(header?.invalid){erro(f[0],'cabeçalho ambíguo');continue;}
   if(header){codigo=codigoSaida(f[header.c]);q=qtd(f[header.q]);}
   else{codigo=codigoSaida(f[0]);if(colunaQuantidade!==null)q=qtd(f[colunaQuantidade]);else if(f.length===2)q=qtd(f[1]);else{const nums=f.slice(1).filter(v=>/^[+-]?\d+(?:[.,]\d+)?$/.test(v)||/^[+-]?\d{1,3}(?:\.\d{3})+,\d+$/.test(v));if(nums.length!==1){erro(codigo,'quantidade ambígua: cole o cabeçalho ou indique a coluna da quantidade');continue;}q=qtd(nums[0]);}}
  }else{
   if(/^(?:c[oó]digo|cod\.?)(?:\s+(?:do\s+produto|descri[cç][aã]o|produto|cor|unidade|un|material|\/|-|e))*\s+(?:qtde\.?|qtd\.?|quant\.?|quantidade)$/i.test(line))continue;
   const m=line.match(/^(.+?)\s+(\d+(?:[.,]\d+)?)$/);if(m){codigo=codigoSaida(m[1]);q=qtd(m[2]);}
  }
  if(!codigo||!Number.isFinite(q)){erro(codigo||line,'informe código e quantidade positiva');continue;}
  codigo=resolverCodigoSaida(codigo,codigos);
  const anterior=porCodigo.get(codigo);if(anterior){anterior.quantidade+=q;if(!Number.isFinite(anterior.quantidade))anterior.erro='Quantidade total inválida.';}else{const row={codigo,quantidade:q};linhas.push(row);porCodigo.set(codigo,row);}
 }
 return linhas;
}
export function resumoSaidas(rows){
 const items=rows.map(r=>{const solicitada=Number.isFinite(r.quantidade)&&r.quantidade>0?r.quantidade:null;const registrada=r.done?Number(r.registrada??0):0;const faltante=solicitada===null?null:Math.max(0,solicitada-registrada);return {...r,solicitada,registrada,faltante,completo:solicitada!==null&&faltante<=EPS&&!r.erro};});
 const pendentes=items.filter(r=>!r.completo);return {items,pendentes,completos:items.length-pendentes.length,registrados:items.filter(r=>r.registrada>EPS).length,parciais:items.filter(r=>r.registrada>EPS&&!r.completo).length,semRegistro:items.filter(r=>r.registrada<=EPS).length};
}
export const quantidadePlanejada=r=>(r.origens||[]).reduce((s,o)=>s+o.quantidade,0);
export function podeConfirmarSaida(r){const n=quantidadePlanejada(r);return !!(!r.erro&&!r.done&&r.produto&&Number.isFinite(n)&&n>EPS&&n<=r.quantidade+EPS&&r.origens.every(o=>Number.isFinite(o.quantidade)&&o.quantidade>=0&&o.quantidade<=o.saldo+EPS));}
export function sugerirOrigens(produto,quantidade){
 const locs=Array.isArray(produto.locacoes)?produto.locacoes:[];
 const contagem=new Map();for(const l of locs)contagem.set(chave(l),(contagem.get(chave(l))||0)+1);
 const disponiveis=locs.filter(l=>l.localId&&contagem.get(chave(l))===1).map(l=>({localId:l.localId,locacao:l.locacao||'',saldo:saldoLocacao(l),quantidade:0}));
 disponiveis.sort((a,b)=>b.saldo-a.saldo||chave(a).localeCompare(chave(b)));
 let restante=quantidade;
 for(const l of disponiveis){l.quantidade=Math.min(l.saldo,Math.max(0,restante));restante-=l.quantidade;}
 return {origens:disponiveis.filter(l=>l.saldo>0),estoque:disponiveis.reduce((s,l)=>s+l.saldo,0),suficiente:restante<=EPS,ambiguas:locs.length-disponiveis.length};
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
