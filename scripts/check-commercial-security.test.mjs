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
