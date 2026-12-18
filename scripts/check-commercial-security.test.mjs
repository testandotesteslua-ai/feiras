import assert from 'node:assert/strict';
import test from 'node:test';

const site='https://colanessa.pages.dev';
const edge='https://db.invalid/functions/v1/comercial-mercado-pago-teste';
const org='20000000-0000-4000-8000-000000000001';
const pedido='20000000-0000-4000-8000-000000000002';
const checkout='https://sandbox.mercadopago.com.br/checkout/v1/redirect?pref_id=fixture';
const env={
  SUPABASE_URL:'https://db.invalid',SUPABASE_ANON_KEY:'anon-fixture',SUPABASE_SERVICE_ROLE_KEY:'service-fixture',
  CN_COMERCIAL_ORIGEM_TESTE:site,CN_COMERCIAL_MP_TESTE:'true',
  CN_MP_TOKEN_TESTE:'test-fixture',CN_MP_WEBHOOK_TESTE:'signature-fixture',CN_MP_VENDEDOR_TESTE:'12345',
};
globalThis.Deno={env:{get:key=>env[key]}};
const { atender }=await import('../supabase/functions/comercial-mercado-pago-teste/handler.ts');
const req=({token='dona-fixture',origin=site,valor=2990,meio='cartao'}={})=>new Request(edge,{
  method:'POST',headers:{Origin:origin,...(token?{Authorization:'Bearer '+token}:{})},
  body:JSON.stringify({organizacao:org,codigo:'avulso',meio,valorEsperado:valor,requisicao:pedido}),
});

test('checkout recusa visitante e origem diferente sem acessar provedor',async t=>{
  t.mock.method(globalThis,'fetch',async()=>assert.fail('Não deve consultar o provedor'));
  assert.equal((await atender(req({token:null}))).status,401);
  assert.equal((await atender(req({origin:'https://outro.invalid'}))).status,403);
});
test('criação do pedido respeita autorização e preço decidido pelo banco',async t=>{
  t.mock.method(globalThis,'fetch',async(input,init)=>{
    assert.equal(new URL(input).pathname,'/rest/v1/rpc/cn_comercial_novo_pedido');
    assert.equal(init.headers.apikey,'anon-fixture');
    const auth=init.headers.Authorization;
    const body=JSON.parse(init.body);
    assert.equal(body.p_org,org);
    if(auth!=='Bearer dona-fixture')return Response.json({}, {status:403});
    assert.equal(body.p_valor_esperado,1);
    return Response.json({}, {status:400});
  });
  for(const token of ['expositora-fixture','outra-organizacao-fixture','colaborador-fixture']){
    assert.equal((await atender(req({token}))).status,403);
  }
  assert.equal((await atender(req({valor:1}))).status,409);
});
test('somente preferência correspondente e sandbox é gravada',async t=>{
  let gravada=0;
  const preferencias=[];
  let tipo='referencia divergente';
  t.mock.method(globalThis,'fetch',async(input,init)=>{
    const route=new URL(input).pathname;
    const body=init.body?JSON.parse(init.body):null;
    if(route.endsWith('/cn_comercial_gestao'))return Response.json({compras_teste:true});
    if(route==='/v1/payment_methods')return Response.json([{id:'pix',status:'active'}]);
    if(route.endsWith('/cn_comercial_novo_pedido'))return Response.json({id:pedido,valor_centavos:2990});
    if(route==='/users/me')return Response.json({id:12345,nickname:'TESTUSER12345',tags:['test_user'],site_id:'MLB'});
    if(route.endsWith('/cn_comercial_checkout_teste')){
      assert.equal(init.headers.Authorization,'Bearer service-fixture');
      if(body.p_url){gravada++;assert.equal(body.p_url,checkout);return Response.json({url:checkout})}
      return Response.json({nome:'Avulso',valor_centavos:2990,expira_em:'2026-12-05T00:00:00Z'});
    }
    if(route==='/checkout/preferences'){
      assert.equal(body.payment_methods.default_payment_method_id,body.payment_methods.excluded_payment_types.some(t=>t.id==='credit_card')?'pix':undefined);
      preferencias.push(body.payment_methods.excluded_payment_types.map(t=>t.id));
      assert.equal(body.items[0].unit_price,29.9);
      for(const destino of Object.values(body.back_urls))assert.equal(destino,site+'/comercial.html');
      assert.equal(body.marketplace_fee,undefined);
      return Response.json({
        collector_id:12345,external_reference:tipo==='referencia divergente'?'outra':body.external_reference,
        sandbox_init_point:tipo==='fora do sandbox'?'https://www.mercadopago.com.br/checkout':checkout,
        items:tipo==='valor divergente'?[{...body.items[0],unit_price:1}]:body.items,
      });
    }
    assert.fail('Rota inesperada: '+route);
  });
  for(const variante of ['referencia divergente','fora do sandbox','valor divergente']){
    tipo=variante;
    assert.equal((await atender(req())).status,502);
    assert.equal(gravada,0);
  }
  tipo='válida';
  assert.deepEqual(await (await atender(req())).json(),{url:checkout,pedido});
  assert.equal(gravada,1);
  assert.ok(!preferencias.at(-1).includes('credit_card'));
  assert.ok(preferencias.at(-1).includes('bank_transfer'));
  assert.deepEqual(await (await atender(req({meio:'pix'}))).json(),{url:checkout,pedido});
  assert.ok(!preferencias.at(-1).includes('bank_transfer'));
  assert.ok(preferencias.at(-1).includes('credit_card'));
});
test('notificação sem assinatura e conciliação por não admin ficam bloqueadas',async t=>{
  t.mock.method(globalThis,'fetch',async(input,init)=>{
    assert.equal(new URL(input).pathname,'/rest/v1/rpc/cn_comercial_pedido_para_conciliar');
    assert.equal(init.headers.Authorization,'Bearer colaborador-fixture');
    return Response.json({}, {status:403});
  });
  const webhook=new Request(edge+'/webhook?data.id=123',{method:'POST',body:'{}'});
  assert.equal((await atender(webhook)).status,401);
  const consulta=new Request(edge+'/conciliar',{
    method:'POST',headers:{Origin:site,Authorization:'Bearer colaborador-fixture'},body:JSON.stringify({pedido}),
  });
  assert.equal((await atender(consulta)).status,403);
});

test('conciliação por operação consulta apenas a transação indicada e exige referência sandbox',async t=>{
  const pagamento='192931547853';
  const referencia='cn-comercial-teste:'+pedido;
  const confirmado={
    id:pagamento,collector_id:12345,external_reference:referencia,live_mode:false,currency_id:'BRL',
    payment_type_id:'credit_card',transaction_amount:29.9,status:'approved',date_last_updated:'2026-12-08T14:17:23Z',
  };
  let atual={...confirmado}, liquidacoes=0, estado='pago';
  t.mock.method(globalThis,'fetch',async(input,init)=>{
    const route=new URL(input).pathname;
    if(route.endsWith('/cn_comercial_pedido_para_conciliar')){
      if(init.headers.Authorization!=='Bearer admin-fixture')return Response.json({}, {status:403});
      assert.deepEqual(JSON.parse(init.body),{p_pedido:pedido});
      return Response.json({criado_em:'2026-12-08T14:17:00Z'});
    }
    if(route==='/users/me')return Response.json({id:12345,nickname:'TESTUSER12345',tags:['test_user'],site_id:'MLB'});
    if(route==='/v1/payments/search'){
      assert.equal(new URL(input).searchParams.get('external_reference'),referencia);
      return Response.json({results:[atual]});
    }
    if(route==='/v1/payments/'+pagamento){
      assert.equal(init.body,undefined);
      return Response.json(atual);
    }
    if(route.endsWith('/cn_comercial_liquidar_teste')){
      assert.equal(init.headers.Authorization,'Bearer service-fixture');
      const dados=JSON.parse(init.body);
      assert.equal(dados.p_pedido,pedido);
      assert.equal(dados.p_pagamento,pagamento);
      assert.equal(dados.p_valor,2990);
      assert.equal(dados.p_meio,atual.payment_method_id==='pix'?'pix':atual.payment_method_id==='account_money'?'saldo':'cartao');
      liquidacoes++;
      return Response.json(estado);
    }
    assert.fail('Rota inesperada: '+route);
  });
  const consultar=(token='admin-fixture',id=pagamento)=>atender(new Request(edge+'/conciliar',{
    method:'POST',headers:{Origin:site,Authorization:'Bearer '+token},body:JSON.stringify({pedido,pagamento:id}),
  }));
  assert.equal((await consultar('colaborador-fixture')).status,403);
  assert.equal((await consultar('admin-fixture','operação inválida')).status,400);
  atual={...confirmado,external_reference:'pedido-diferente'};
  assert.deepEqual(await (await consultar()).json(),{encontrados:0,processados:0,falhas:0});
  for(const campos of [{live_mode:true},{collector_id:4321},{payment_type_id:'account_money'}]){
    atual={...confirmado,...campos};
    const resultado=await (await consultar()).json();
    assert.equal(resultado.encontrados,1);
    assert.equal(resultado.processados,0);
    assert.equal(resultado.falhas,0);
    assert.match(resultado.motivo,campos.live_mode ? /live_mode=true/ :
      campos.collector_id ? /recebedor/ : /meio informado/);
  }
  assert.equal(liquidacoes,0);
  atual=confirmado;
  assert.deepEqual(await (await consultar()).json(),{encontrados:1,processados:1,falhas:0});
  assert.equal(liquidacoes,1);
  atual={...confirmado,payment_type_id:'account_money',payment_method_id:'account_money'};
  assert.equal((await (await consultar()).json()).processados,1);
  assert.equal(liquidacoes,2);
  atual={...confirmado,payment_type_id:'bank_transfer',payment_method_id:'pix'};
  assert.equal((await (await consultar()).json()).processados,1);
  assert.equal(liquidacoes,3);
  for(const [status,resultado,motivo] of [
    ['pending','aguardando',/aguardando/],['rejected','aguardando',/recusado/],
    ['cancelled','aguardando',/cancelado/],['approved','revisao',/revisão/],
    ['approved','duplicado_ou_desatualizado',/já recebido/],['approved','inesperado',/não confirmada/]
  ]){
    atual={...confirmado,status};estado=resultado;
    const resposta=await (await consultar()).json();
    assert.equal(resposta.processados,0);
    assert.match(resposta.motivo,motivo);
  }
  estado='ja_pago';
  const busca=await atender(new Request(edge+'/conciliar',{
    method:'POST',headers:{Origin:site,Authorization:'Bearer admin-fixture'},body:JSON.stringify({pedido})
  }));
  assert.equal((await busca.json()).processados,1);
  const {createHmac}=await import('node:crypto');
  const ts=Math.floor(Date.now()/1000);
  const mac=createHmac('sha256',env.CN_MP_WEBHOOK_TESTE)
    .update('id:'+pagamento+';request-id:teste;ts:'+ts+';').digest('hex');
  const notificar=()=>atender(new Request(edge+'/webhook?data.id='+pagamento,{
    method:'POST',headers:{'x-request-id':'teste','x-signature':'ts='+ts+',v1='+mac},
    body:JSON.stringify({type:'payment',data:{id:pagamento},live_mode:true})
  }));
  estado='pago';
  assert.deepEqual(await (await notificar()).json(),{processado:true});
  estado='duplicado_ou_desatualizado';
  assert.deepEqual(await (await notificar()).json(),{processado:false});
  const anterior=liquidacoes;
  atual={...confirmado,live_mode:true};
  assert.deepEqual(await (await notificar()).json(),{processado:false});
  assert.equal(liquidacoes,anterior);
});

test('webhook comercial valida HMAC antes de qualquer consulta externa',async()=>{
  const {createHmac}=await import('node:crypto');
  const id='192931547853', requestId='fixture_001';
  async function enviar(ts,extra='',secret=env.CN_MP_WEBHOOK_TESTE){
    const mac=createHmac('sha256',secret).update('id:'+id+';request-id:'+requestId+';ts:'+ts+';').digest('hex');
    const resposta=await atender(new Request(edge+'/webhook?data.id='+id+extra,{
      method:'POST',headers:{'x-request-id':requestId,'x-signature':'ts='+ts+',v1='+mac},
      body:JSON.stringify({type:'other',live_mode:true})
    }));
    return resposta.status;
  }
  const agora=Math.floor(Date.now()/1000);
  assert.equal(await enviar(agora),200);
  assert.equal(await enviar(agora,'','outra-chave'),401);
  assert.equal(await enviar(agora,'&data.id='+id),401);
  assert.equal(await enviar(agora-700),401);
});

test('retorno repassa só os identificadores, nunca o status da URL',async()=>{
  const {readFileSync}=await import('node:fs');
  const html=readFileSync(new URL('../comercial.html',import.meta.url),'utf8');
  const voltar=Function('location',html.match(/<script>([\s\S]+?)<\/script>/)[1]);
  let destino;
  const executar=search=>voltar({origin:site,search,replace:url=>destino=url});
  executar('?pedido='+pedido+'&payment_id=123&status=approved&redirect=https://example.org');
  assert.equal(destino,site+'/?comercial=1&pedido='+pedido+'&operacao=123');
  executar('?external_reference=cn-comercial-teste:'+pedido+'&collection_id=987');
  assert.equal(destino,site+'/?comercial=1&pedido='+pedido+'&operacao=987');
  executar('?pedido=invalido&payment_id=123');
  assert.equal(destino,site+'/?comercial=1');
});

test('retorno só consulta pedido aberto da organização e confirma pelo saldo recarregado',async()=>{
  const {readFileSync}=await import('node:fs');
  const html=readFileSync(new URL('../index.html',import.meta.url),'utf8');
  const trecho=html.slice(html.indexOf('const retorno=S.retornoComercial;'),html.indexOf('const {compras_teste,saldos,assinatura,pedidos}'));
  const executar=Function('S','sb','org','gestao','return (async()=>{'+trecho+';return avisoRetorno})()');
  let chamadas=0;
  const sb={
    functions:{invoke:async(rota,{body})=>{
      chamadas++;
      assert.equal(rota,'comercial-mercado-pago-teste/conciliar');
      assert.deepEqual(body,{pedido,pagamento:'123'});
      return {data:{processados:1}};
    }},
    rpc:async(nome,params)=>{
      assert.equal(nome,'cn_comercial_gestao');
      assert.equal(params.p_org,org);
      return {data:{pedidos:[{id:pedido,estado:'pago'}],saldos:[{livre:1}]}};
    }
  };
  const gestao={data:{compras_teste:true,pedidos:[{id:pedido,estado:'aberto'}]}};
  const retornoComercial={org,pedido,pagamento:'123'};
  await executar({admin:false,retornoComercial},sb,org,gestao);
  await executar({admin:true,retornoComercial:{...retornoComercial,pedido:'outro'}},sb,org,gestao);
  assert.equal(chamadas,0);
  const S={admin:true,retornoComercial};
  assert.match(await executar(S,sb,org,gestao),/Pagamento confirmado/);
  assert.equal(gestao.data.saldos[0].livre,1);
  await executar(S,sb,org,gestao);
  assert.equal(chamadas,1);
});

test('voltar do checkout pelo histórico atualiza os pedidos sem repetir a compra',async()=>{
  const {readFileSync}=await import('node:fs');
  const html=readFileSync(new URL('../index.html',import.meta.url),'utf8');
  const trecho=html.slice(html.indexOf("window.addEventListener('pageshow'"),html.indexOf('let ultAtualiza='));
  let mostrar,leituras=0;
  const S={sessao:{},tela:'org-planos'};
  Function('window','S','renderMantendo',trecho)({
    addEventListener(evento,fn){assert.equal(evento,'pageshow');mostrar=fn}
  },S,()=>leituras++);
  mostrar({persisted:false});
  assert.equal(leituras,0);
  mostrar({persisted:true});
  assert.equal(leituras,1);
  S.tela='inicio';
  mostrar({persisted:true});
  S.tela='org-planos';S.sessao=null;
  mostrar({persisted:true});
  assert.equal(leituras,1);
});

test('ordem comercial só indica o ID e nunca autoriza créditos por conta própria',async t=>{
  const referencia='cn-comercial-teste:'+pedido;
  const ordem={collector:{id:12345},external_reference:referencia,payments:[],status:'closed'};
  let elements=[],consultas=0,liquidacoes=0,total,preferencia;
  let pagamento={id:765,collector_id:12345,external_reference:referencia,live_mode:false,currency_id:'BRL',
    payment_type_id:'credit_card',transaction_amount:29.9,status:'approved',date_last_updated:'2026-12-08T14:17:23Z'};
  t.mock.method(globalThis,'fetch',async(input,init)=>{
    const url=new URL(input),path=url.pathname;
    if(path.endsWith('/cn_comercial_pedido_para_conciliar'))return Response.json({preferencia,criado_em:'2026-12-08T14:17:00Z'});
    if(path==='/users/me')return Response.json({id:12345,nickname:'TESTUSER12345',tags:['test_user'],site_id:'MLB'});
    if(path==='/v1/payments/search')return Response.json({results:[]});
    if(path==='/merchant_orders/search'){
      if(preferencia)assert.equal(url.searchParams.get('preference_id'),preferencia);
      else assert.equal(url.searchParams.get('external_reference'),referencia);
      assert.equal(init.method,'GET');
      return Response.json({elements,total});
    }
    if(path==='/v1/payments/765'){consultas++;return Response.json(pagamento)}
    if(path.endsWith('/cn_comercial_liquidar_teste')){liquidacoes++;return Response.json('pago')}
    assert.fail(path);
  });
  const buscar=()=>atender(new Request(edge+'/conciliar',{method:'POST',
    headers:{Origin:site,Authorization:'Bearer admin-fixture'},body:JSON.stringify({pedido})}));
  assert.match((await (await buscar()).json()).motivo,/nem pagamento/);
  preferencia='12345-abc';
  elements=null;total=0;
  assert.match((await (await buscar()).json()).motivo,/nem pagamento/);
  total=undefined;
  assert.match((await (await buscar()).json()).motivo,/não confirmou/);
  total=2;elements=[ordem];
  assert.match((await (await buscar()).json()).motivo,/não confirmou/);
  total=1;
  ordem.preference_id='12345-outra';
  assert.equal((await buscar()).status,409);
  ordem.preference_id=preferencia;
  assert.match((await (await buscar()).json()).motivo,/registrou a ordem/);
  ordem.payments=[{id:765},{id:766}];
  assert.equal((await buscar()).status,409);
  ordem.payments=[{id:765},{id:765}];
  ordem.collector.id=888;
  assert.equal((await buscar()).status,409);
  assert.equal(consultas,0);
  ordem.collector.id=12345;
  pagamento.external_reference='outro';
  assert.equal((await (await buscar()).json()).processados,0);
  pagamento.external_reference=referencia;
  pagamento.live_mode=true;
  assert.equal((await (await buscar()).json()).processados,0);
  assert.equal(liquidacoes,0);
  pagamento.live_mode=false;
  assert.equal((await (await buscar()).json()).processados,1);
  assert.equal(consultas,3);
  assert.equal(liquidacoes,1);
});

test('retorno sem parâmetros recupera só o pedido da aba, organização e usuário, uma vez',async()=>{
  const {readFileSync}=await import('node:fs');
  const html=readFileSync(new URL('../index.html',import.meta.url),'utf8');
  const trecho=html.slice(html.indexOf('function identificarRetornoComercial'),html.indexOf("TELAS['org-planos']="));
  const memoria=new Map();
  const storage={getItem:k=>memoria.get(k),setItem:(k,v)=>memoria.set(k,v),removeItem:k=>memoria.delete(k)};
  let usuario='u1';
  const sb={functions:{invoke:async()=>({data:{url:checkout,pedido}})}};
  const [comprar,voltar]=Function('sessionStorage','chaveU','sb',trecho+';return [comprarOfertaTeste,identificarRetornoComercial]')(storage,k=>k+usuario,sb);
  const qs=new URLSearchParams();
  const abrir=()=>comprar(org,'avulso','cartao',2990);
  assert.equal(await abrir(),checkout);
  assert.equal(voltar(qs,'outra').pedido,null);
  usuario='u2';assert.equal(voltar(qs,org).pedido,null);
  usuario='u1';assert.equal(voltar(qs,org).pedido,pedido);
  assert.equal(voltar(qs,org).pedido,null);
  await abrir();
  assert.equal(voltar(new URLSearchParams({pedido:org}),org).pedido,org);
  await abrir();
  for(const k of memoria.keys())memoria.set(k,JSON.stringify({pedido,ate:0}));
  assert.equal(voltar(qs,org).pedido,null);
});

test('live_mode exige ordem de teste vinculada, vendedor de teste e preferência salva',async t=>{
  const external_reference='cn-comercial-teste:'+pedido;
  const pagamento={id:987,collector_id:12345,payer:{id:321},order:{type:'mercadopago',id:678},
    external_reference,live_mode:true,currency_id:'BRL',payment_type_id:'credit_card',
    transaction_amount:29.9,status:'approved',date_last_updated:'2026-12-08T14:17:23Z'};
  const item={id:987,transaction_amount:29.9,currency_id:'BRL',status:'approved'};
  const original={id:678,is_test:true,collector:{id:12345},payer:{id:321},external_reference,
    preference_id:'12345-abc',payments:[item],total_amount:29.9};
  let ordem=original,tags=['test_user'],gravacoes=0;
  t.mock.method(globalThis,'fetch',async(input,init)=>{
    const path=new URL(input).pathname;
    if(path.endsWith('/cn_comercial_pedido_para_conciliar'))return Response.json({criado_em:'2026-12-08T14:17:00Z'});
    if(path==='/users/me')return Response.json({id:12345,nickname:'TESTUSER12345',tags,site_id:'MLB'});
    if(path==='/v1/payments/987')return Response.json(pagamento);
    if(path==='/merchant_orders/678'){
      assert.equal(init.method,'GET');
      return ordem?Response.json(ordem):new Response(null,{status:503});
    }
    if(path.endsWith('/cn_comercial_confere_preferencia_teste')){
      const dados=JSON.parse(init.body);
      assert.equal(init.headers.Authorization,'Bearer service-fixture');
      assert.equal(dados.p_pedido,pedido);
      return Response.json(dados.p_preferencia==='12345-abc');
    }
    if(path.endsWith('/cn_comercial_liquidar_teste')){
      gravacoes++;
      return Response.json(gravacoes===1?'pago':'duplicado_ou_desatualizado');
    }
    assert.fail(path);
  });
  const consultar=()=>atender(new Request(edge+'/conciliar',{method:'POST',
    headers:{Origin:site,Authorization:'Bearer admin-fixture'},body:JSON.stringify({pedido,pagamento:'987'})}));
  for(const campo of [{is_test:false},{is_test:'true'},{is_test:null},{id:4},{collector:{id:444}},
    {payer:{id:12345}},{payer:null},{external_reference:'outra'},{preference_id:'12345-outra'},
    {payments:[]},{payments:[item,item]},{payments:[{...item,id:98}]},{total_amount:1},
    {payments:[{...item,currency_id:'USD'}]},{payments:[{...item,status:'pending'}]},
    {payments:[{...item,transaction_amount:1}]}]){
    ordem={...original,...campo};
    assert.equal((await (await consultar()).json()).processados,0);
  }
  ordem=null;
  assert.equal((await consultar()).status,502);
  ordem=original;tags=[];
  assert.equal((await consultar()).status,503);
  tags=['test_user'];
  assert.equal(gravacoes,0);
  assert.equal((await (await consultar()).json()).processados,1);
  const ts=Math.floor(Date.now()/1000);
  const {createHmac}=await import('node:crypto');
  const mac=createHmac('sha256',env.CN_MP_WEBHOOK_TESTE).update('id:987;request-id:retorno;ts:'+ts+';').digest('hex');
  const resposta=await atender(new Request(edge+'/webhook?data.id=987',{method:'POST',
    headers:{'x-request-id':'retorno','x-signature':'ts='+ts+',v1='+mac},
    body:JSON.stringify({type:'payment',data:{id:987},live_mode:true})}));
  assert.equal((await resposta.json()).processado,false);
  assert.equal(gravacoes,2);
});

test('cada oferta paga envia a escolha do próprio botão ao checkout',async()=>{
  const {readFileSync}=await import('node:fs');
  const html=readFileSync(new URL('../index.html',import.meta.url),'utf8');
  const trecho=html.slice(html.indexOf('${ofertas.map(o=>`<section class="painel">'),html.indexOf('<section class="painel"><h2>Histórico de pedidos'));
  const render=Function('ofertas','compras_teste','org','esc','mpReais','S={admin:false}','return `'+trecho+'`');
  const ofertas=['avulso','mensal','experimental'].map(modalidade=>({modalidade,codigo:modalidade,nome:modalidade,lancamento_centavos:2990}));
  assert.doesNotMatch(render(ofertas,false,org,String,String),/data-cn-comprar/);
  const tela=render(ofertas,true,org,String,String);
  assert.doesNotMatch(tela,/data-cn-visitante/);
  assert.match(render(ofertas,true,'efbef4e2-687c-4d21-9dd6-502fc377bd71',String,String,{admin:true}),/data-cn-visitante/);
  const trechoClick=html.slice(html.indexOf('  if(d.cnComprar){'),html.indexOf('  if(d.go){',html.indexOf('  if(d.cnComprar){')));
  const click=Function('S','document','comprarOfertaTeste','return async(b,d)=>{'+trechoClick+'}');
  const chamadas=[];
  const S={tela:'org-planos',org:{id:org}};
  const executar=click(S,{querySelectorAll:()=>[]},async(...args)=>{chamadas.push(args);S.tela='fora'});
  for(const [,cnMeio,cnComprar,cnValor,cnOrg] of tela.matchAll(/data-cn-meio="(.*?)" data-cn-comprar="(.*?)" data-cn-valor="(.*?)" data-cn-org="(.*?)"/g)){
    S.tela='org-planos';
    await executar({closest:()=>({querySelector:()=>({})})},{cnMeio,cnComprar,cnValor,cnOrg});
  }
  assert.deepEqual(chamadas,['avulso','mensal'].flatMap(codigo=>['cartao','pix'].map(meio=>[org,codigo,meio,2990])));
});

test('Pix indisponível não cria pedido nem abre checkout com saldo',async t=>{
  const rotas=[];
  t.mock.method(globalThis,'fetch',async(input,init)=>{
    const route=new URL(input).pathname;
    rotas.push(route);
    if(route.endsWith('/cn_comercial_gestao')){
      assert.equal(init.headers.Authorization,'Bearer dona-fixture');
      return Response.json({compras_teste:true});
    }
    if(route==='/users/me')return Response.json({id:12345,nickname:'TESTUSER12345',tags:['test_user'],site_id:'MLB'});
    if(route==='/v1/payment_methods')return Response.json([{id:'pix',status:'inactive'},{id:'account_money',status:'active'}]);
    assert.fail(route);
  });
  const resposta=await atender(req({meio:'pix'}));
  assert.equal(resposta.status,409);
  assert.match((await resposta.json()).erro,/Pix ativo/);
  assert.equal(rotas.length,3);
});

test('visitante usa init_point validado e webhook assinado nunca libera créditos',async t=>{
  const vendedor='3870233502', organizacao='efbef4e2-687c-4d21-9dd6-502fc377bd71';
  const anterior=env.CN_MP_VENDEDOR_TESTE;
  env.CN_MP_VENDEDOR_TESTE=vendedor;
  t.after(()=>{env.CN_MP_VENDEDOR_TESTE=anterior});
  const id=vendedor+'-'+pedido, url='https://www.mercadopago.com.br/checkout/v1/redirect?pref_id='+id;
  let alteracao={}, admin=false, tag=true, proibidas=0;
  const referencia='cn-visitante-teste:'+pedido;
  t.mock.method(globalThis,'fetch',async(input,init)=>{
    const path=new URL(input).pathname;
    if(path.endsWith('/cn_comercial_gestao'))return Response.json({compras_teste:true});
    if(path.endsWith('/is_admin'))return Response.json(admin);
    if(path==='/users/me')return Response.json({id:vendedor,nickname:'TESTUSER123',tags:tag?['test_user']:[],site_id:'MLB'});
    if(path==='/checkout/preferences'){
      const body=JSON.parse(init.body);
      assert.equal(body.external_reference,referencia);
      return Response.json({...body,id,site_id:'MLB',client_id:'1642877554180041',collector_id:vendedor,
        init_point:url,sandbox_init_point:checkout,...alteracao},{status:201});
    }
    if(path==='/v1/payments/12345')return Response.json({id:12345,status:'approved',payment_type_id:'credit_card',
      collector_id:vendedor,external_reference:referencia,live_mode:true});
    proibidas++;throw Error(path);
  });
  const simular=(org=organizacao)=>atender(new Request(edge+'/visitante',{method:'POST',
    headers:{Authorization:'Bearer teste',Origin:site},body:JSON.stringify({organizacao:org,requisicao:pedido})}));
  assert.equal((await simular()).status,403);
  admin=true;
  assert.equal((await simular(org)).status,403);
  tag=false;assert.equal((await simular()).status,503);tag=true;
  assert.deepEqual(await (await simular()).json(),{url});
  for(alteracao of [{client_id:'outro'},{collector_id:'123'},{init_point:checkout},{init_point:url+'&next=x'},{id:'outro'},{site_id:'MEX'}]){
    assert.equal((await simular()).status,502);
  }
  const {createHmac}=await import('node:crypto');
  const ts=Math.floor(Date.now()/1000);
  const mac=createHmac('sha256',env.CN_MP_WEBHOOK_TESTE).update('id:12345;request-id:teste;ts:'+ts+';').digest('hex');
  const res=await atender(new Request(edge+'/webhook?data.id=12345',{method:'POST',headers:{
    'x-request-id':'teste','x-signature':'ts='+ts+',v1='+mac},body:JSON.stringify({type:'payment',data:{id:12345}})}));
  assert.deepEqual(await res.json(),{processado:false,diagnostico:true});
  assert.equal(proibidas,0);
});

test('cartão da Feira A usa init_point da mesma preferência na criação e retomada',async t=>{
  const vendedor='3870233502', organizacao='efbef4e2-687c-4d21-9dd6-502fc377bd71';
  const anterior=env.CN_MP_VENDEDOR_TESTE;
  env.CN_MP_VENDEDOR_TESTE=vendedor;
  t.after(()=>{env.CN_MP_VENDEDOR_TESTE=anterior});
  const id=vendedor+'-'+pedido;
  const init_point='https://www.mercadopago.com.br/checkout/v1/redirect?pref_id='+id;
  const sandbox_init_point=init_point.replace('www.','sandbox.');
  let salvo,criadas=0,alteracao={};
  const pref={id,collector_id:vendedor,client_id:'1642877554180041',site_id:'MLB',init_point,sandbox_init_point,
    external_reference:'cn-comercial-teste:'+pedido,items:[{quantity:1,unit_price:29.9,currency_id:'BRL'}]};
  t.mock.method(globalThis,'fetch',async(input,init)=>{
    const path=new URL(input).pathname;
    if(path.endsWith('/cn_comercial_novo_pedido'))return Response.json({id:pedido,valor_centavos:2990});
    if(path==='/users/me')return Response.json({id:vendedor,nickname:'TESTUSER123',tags:['test_user'],site_id:'MLB'});
    if(path.endsWith('/cn_comercial_checkout_teste')){
      const {p_url}=JSON.parse(init.body);
      if(p_url)salvo=p_url;
      return Response.json({url:salvo,nome:'Avulso',valor_centavos:2990,expira_em:'2026-12-18T18:00:00Z'});
    }
    if(path==='/checkout/preferences'){criadas++;return Response.json(pref)}
    if(path==='/checkout/preferences/'+id)return Response.json({...pref,...alteracao});
    assert.fail(path);
  });
  const simular=()=>atender(new Request(edge,{method:'POST',headers:{Authorization:'Bearer teste',Origin:site},
    body:JSON.stringify({organizacao,requisicao:pedido,codigo:'avulso',meio:'cartao',valorEsperado:2990})}));
  for(let i=0;i<2;i++)assert.deepEqual(await (await simular()).json(),{url:init_point,pedido});
  assert.equal(salvo,sandbox_init_point);
  for(alteracao of [{client_id:'outro'},{collector_id:'0'},{init_point:init_point+'&next=x'},{external_reference:'outra'},{sandbox_init_point:checkout}]){
    assert.equal((await simular()).status,502);
  }
  assert.equal(criadas,1);
});
