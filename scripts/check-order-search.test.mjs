import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import vm from 'node:vm';

test('pesquisa operação paga, limpa, trata ausência e restringe organização',async()=>{
  const html=readFileSync(new URL('../index.html',import.meta.url),'utf8');
  const listeners={},status={},lista={},input={value:'123456'};
  const form={id:'cn-busca-operacao',dataset:{org:'a'},closest:()=>form};
  const ev={target:form,preventDefault(){}};
  let calls=0;
  const sb={rpc:async(name,params)=>{
    calls++;
    assert.equal(name,'cn_comercial_buscar_operacao');
    assert.equal(params.p_org,'a');
    return {data:params.p_operacao==='456'?{id:'pedido-12345678',tentativa:'rejected',estado:'aberto',nome:'Avulso',valor_centavos:2990}:params.p_operacao==='123456'?{id:'pedido-12345678',nome:'Avulso',estado:'pago',valor_centavos:2990}:null};
  }};
  vm.runInNewContext(html.slice(html.indexOf('function limparBuscaOperacao'),html.indexOf('const mpSituacao=')),{
    sb,S:{admin:true,tela:'org-planos',org:{id:'a'}},mpReais:String,
    document:{addEventListener:(k,f)=>listeners[k]=f},
    $:s=>s.endsWith('status')?status:s.endsWith('pedidos')?lista:input
  });
  await listeners.submit(ev);
  assert.match(status.textContent,/Pago.*12345678.*Operação 123456/);
  assert.equal(lista.hidden,true);
  listeners.reset(ev);
  assert.equal(lista.hidden,false);
  input.value='456';
  await listeners.submit(ev);
  assert.match(status.textContent,/Operação recusada/);
  input.value='789';
  await listeners.submit(ev);
  assert.match(status.textContent,/sem vínculo/);
  input.value='abc';
  await listeners.submit(ev);
  assert.match(status.textContent,/Informe/);
  form.dataset.org='b';
  input.value='123456';
  await listeners.submit(ev);
  assert.equal(calls,3);
});
