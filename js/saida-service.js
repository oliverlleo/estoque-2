import { db } from './firebase-config.js';
import { collection,doc,runTransaction,serverTimestamp } from 'https://www.gstatic.com/firebasejs/9.6.1/firebase-firestore.js';
import { prepararSaida } from './saida-core.js';
export const criarRefsSaida = n => Array.from({length:n},()=>doc(collection(db,'movimentacoes')));
// Todas as origens de um produto são confirmadas atomicamente. Cada documento
// é uma saída/reserva normal. IDs estáveis tornam reenvios do mesmo pedido idempotentes.
export async function registrarSaida(dados,origens,{refs=criarRefsSaida(origens.length),exigirSaldoReserva=false}={}){
 if(refs.length!==origens.length||!refs.length||refs.length>450)throw Error('Quantidade de origens inválida.');
 return runTransaction(db,async tx=>{
  const productRef=doc(db,'produtos',dados.productId),tipoRef=doc(db,'tipos_saida',dados.tipoSaidaId);
  const [p,t,...existentes]=await Promise.all([tx.get(productRef),tx.get(tipoRef),...refs.map(r=>tx.get(r))]);
  if(existentes.some(s=>s.exists())){
   if(!existentes.every((s,i)=>{if(!s.exists())return false;const m=s.data(),o=origens[i];return m.productId===dados.productId&&m.tipo_saidaId===dados.tipoSaidaId&&m.localId===(o.localId||'')&&m.locacao===(o.locacao||'')&&m.quantidade===o.quantidade&&m.obraId===(dados.obraId||'')&&m.requisitante===(dados.requisitante||'')&&m.observacao===(dados.observacao||'');}))throw Error('Conflito ao verificar registro anterior. Confira o histórico antes de repetir.');
   return {tipo:existentes[0].data().tipo,jaRegistrado:true};
  }
  if(!p.exists()||!t.exists())throw Error('Produto ou tipo de saída não existe mais.');
  if(dados.obraId){const obra=await tx.get(doc(db,'obras',dados.obraId));if(!obra.exists())throw Error('Obra não encontrada.');}
  const plano=prepararSaida(p.data(),t.data(),dados,origens,{exigirSaldoReserva});
  if(plano.desconta)tx.update(productRef,{locacoes:plano.locacoes});
  plano.movimentos.forEach((m,i)=>tx.set(refs[i],{...m,data:serverTimestamp()}));
  return {tipo:plano.movimentos[0].tipo,jaRegistrado:false};
 });
}
