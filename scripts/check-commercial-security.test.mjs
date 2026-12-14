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
const req=({token='dona-fixture',origin=site,valor=2990}={})=>new Request(edge,{
  method:'POST',headers:{Origin:origin,...(token?{Authorization:'Bearer '+token}:{})},
  body:JSON.stringify({organizacao:org,codigo:'avulso',meio:'cartao',valorEsperado:valor,requisicao:pedido}),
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
  let tipo='referencia divergente';
  t.mock.method(globalThis,'fetch',async(input,init)=>{
    const route=new URL(input).pathname;
    const body=init.body?JSON.parse(init.body):null;
    if(route.endsWith('/cn_comercial_novo_pedido'))return Response.json({id:pedido,valor_centavos:2990});
    if(route==='/users/me')return Response.json({id:12345,nickname:'TESTUSER12345',site_id:'MLB'});
    if(route.endsWith('/cn_comercial_checkout_teste')){
      assert.equal(init.headers.Authorization,'Bearer service-fixture');
      if(body.p_url){gravada++;assert.equal(body.p_url,checkout);return Response.json({url:checkout})}
      return Response.json({nome:'Avulso',valor_centavos:2990,expira_em:'2026-12-05T00:00:00Z'});
    }
    if(route==='/checkout/preferences'){
      assert.equal(body.items[0].unit_price,29.9);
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
  assert.deepEqual(await (await atender(req())).json(),{url:checkout});
  assert.equal(gravada,1);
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
  let atual={...confirmado}, liquidacoes=0;
  t.mock.method(globalThis,'fetch',async(input,init)=>{
    const route=new URL(input).pathname;
    if(route.endsWith('/cn_comercial_pedido_para_conciliar')){
      if(init.headers.Authorization!=='Bearer admin-fixture')return Response.json({}, {status:403});
      assert.deepEqual(JSON.parse(init.body),{p_pedido:pedido});
      return Response.json({criado_em:'2026-12-08T14:17:00Z'});
    }
    if(route==='/users/me')return Response.json({id:12345,nickname:'TESTUSER12345',site_id:'MLB'});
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
      assert.equal(dados.p_meio,'cartao');
      liquidacoes++;
      return Response.json('confirmado');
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
