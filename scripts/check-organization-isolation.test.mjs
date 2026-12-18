import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';

// Override only for a PGlite installation outside the repository.
const { PGlite } = await import(process.env.FEIRAS_PGLITE_MODULE || '@electric-sql/pglite');
const load = path => readFile(new URL(path, import.meta.url), 'utf8');
const ids = Object.fromEntries(['orgA','orgB','editionA','editionB','ownerA','ownerB','sellerA','sellerB','team','editor','cleaner','admin','insA','insB','insNew','mapA','mapB','spotA','spotB','brandA','brandB','requestA','requestB']
  .map((name,index)=>[name,'10000000-0000-4000-8000-'+String(index+1).padStart(12,'0')]));

const db = new PGlite();
await db.exec(await load('./fixtures/isolamento.sql'));
const teamMigration = await load('../supabase/migrations/20261125171407_permissoes_individuais_dados_equipe.sql');
await db.exec(teamMigration.slice(0,teamMigration.indexOf('create or replace function public.listar_equipe_detalhes')));
for(const migration of [
  '20261130175944_cn_comercial_catalogo_v1.sql',
  '20261130180302_cn_comercial_assinaturas_creditos_v1.sql',
  '20261130233927_cn_comercial_precificacao_e_fundadores.sql',
  '20261130233928_cn_comercial_cobranca_homologacao.sql',
  '20261130235520_cn_comercial_pedido_personalizado_e_cotacao.sql',
]){
  await db.exec(await load('../supabase/historico-remoto/'+migration));
}
await db.exec(await load('../supabase/migrations/20261208112257_seguranca_permissoes_montagem_e_financas.sql'));
const { orgA,orgB,editionA,editionB,ownerA,ownerB,sellerA,sellerB,team,editor,cleaner,admin,insA,insB,insNew,mapA,mapB,spotA,spotB,brandA,brandB,requestA,requestB } = ids;
await db.exec(`
  insert into organizacoes values ('${orgA}','ativa'),('${orgB}','pendente');
  insert into perfis values ('${admin}',true);
  insert into membros_organizacao(organizacao_id,user_id,papel,pode_editar_dados,pode_limpar_dados) values
    ('${orgA}','${ownerA}','dona',false,false),('${orgB}','${ownerB}','dona',false,false),
    ('${orgA}','${team}','equipe',false,false),('${orgA}','${editor}','equipe',true,false),
    ('${orgA}','${cleaner}','equipe',false,true);
  insert into edicoes values ('${editionA}','${orgA}'),('${editionB}','${orgB}');
  insert into inscricoes(id,edicao_id,dono) values ('${insA}','${editionA}','${sellerA}'),('${insB}','${editionB}','${sellerB}');
  insert into montagem(inscricao_id,mesas) values ('${insA}',1),('${insB}',1);
  insert into mapas values ('${mapA}','[{"segmento":"arte"}]'),('${mapB}','[{"segmento":"arte"}]');
  insert into mapa_vagas values ('${spotA}','${mapA}',1,'2m'),('${spotB}','${mapB}',2,'2m');
  update edicoes set mapa_id='${mapA}' where id='${editionA}';
  update edicoes set mapa_id='${mapB}' where id='${editionB}';
  insert into marcas values ('${brandA}','Marca A','arte'),('${brandB}','Marca B','arte');
  update inscricoes set marca_id='${brandA}',status='confirmada',pago=true,tamanho='2m' where id='${insA}';
  update inscricoes set marca_id='${brandB}',status='confirmada',pago=true,tamanho='2m' where id='${insB}';
  insert into cn_comercial.homologacao values ('${orgA}',true,true),('${orgB}',true,true);

`);

async function asUser(uid, fn) {
  await db.exec(`begin; set local role ${uid ? 'authenticated' : 'anon'};
    select set_config('request.jwt.claim.sub','${uid || ''}',true);`);
  try { await fn(); } finally { await db.exec('rollback'); }
}
const idsFrom = async table => (await db.query(`select id from ${table} order by id`)).rows.map(row=>row.id);
const update = id => db.query('update montagem set mesas=2 where inscricao_id=$1',[id]);
const remove = id => db.query('delete from montagem where inscricao_id=$1',[id]);
const add = id => db.query('insert into montagem(inscricao_id,mesas) values ($1,1)',[id]);
const denied = {code:'42501'};

test('visitante vê edição pública e fica sem acesso a inscrições e montagem',async()=>{
  await asUser(null,async()=>assert.deepEqual(await idsFrom('edicoes'),[editionA]));
  await asUser(null,async()=>assert.rejects(idsFrom('inscricoes'),denied));
  await asUser(null,async()=>assert.rejects(idsFrom('montagem'),denied));
});
test('expositor lê e ajusta só a própria montagem',async()=>{
  await asUser(sellerA,async()=>{
    assert.deepEqual(await idsFrom('inscricoes'),[insA]);
    assert.equal((await update(insA)).affectedRows,1);
    assert.equal((await update(insB)).affectedRows,0);
  });
  await asUser(sellerA,async()=>assert.rejects(add(insB),denied));
});
test('proprietárias só gravam na sua organização',async()=>{
  for(const [uid,proprio,alheio] of [[ownerA,insA,insB],[ownerB,insB,insA]]){
    await asUser(uid,async()=>{
      assert.deepEqual(await idsFrom('inscricoes'),[proprio]);
      assert.equal((await update(proprio)).affectedRows,1);
      assert.equal((await remove(alheio)).affectedRows,0);
    });
    await asUser(uid,async()=>assert.rejects(add(alheio),denied));
  }
});
test('colaborador de leitura não altera, exclui ou cria montagem',async()=>{
  await asUser(team,async()=>{
    assert.deepEqual(await idsFrom('montagem'),[1]);
    assert.equal((await update(insA)).affectedRows,0);
    assert.equal((await remove(insA)).affectedRows,0);
  });
  await asUser(team,async()=>assert.rejects(add(insA),denied));
});
test('permissões de edição e limpeza são independentes',async()=>{
  await asUser(editor,async()=>{
    assert.equal((await update(insA)).affectedRows,1);
    assert.equal((await remove(insA)).affectedRows,0);
    assert.equal((await add(insA)).affectedRows,1);
  });
  await asUser(cleaner,async()=>{
    assert.equal((await update(insA)).affectedRows,0);
    assert.equal((await remove(insA)).affectedRows,1);
  });
});
test('admin acessa ambas as organizações por autorização do banco',async()=>{
  await asUser(admin,async()=>{
    assert.deepEqual(await idsFrom('inscricoes'),[insA,insB]);
    assert.equal((await update(insA)).affectedRows,1);
    assert.equal((await update(insB)).affectedRows,1);
  });
});
test('inserção por editor aceita inscrição e protege marcação financeira',async()=>{
  await asUser(editor,async()=>{
    assert.equal((await db.query('insert into inscricoes(id,edicao_id,dono) values ($1,$2,$3)',[insNew,editionA,sellerA])).affectedRows,1);
  });
  for(const campo of ['pago','pago_sinal','isento','valor_pago','credito_usado']){
    const valor=['valor_pago','credito_usado'].includes(campo)?1:true;
    await asUser(editor,async()=>assert.rejects(
      db.query(`insert into inscricoes(id,edicao_id,dono,${campo}) values ($1,$2,$3,$4)`,[insNew,editionA,sellerA,valor]),denied));
  }
});
test('cota de IA é limitada pelo servidor mesmo com argumento maior',async()=>{
  await asUser(sellerA,async()=>assert.rejects(db.query('select public.registrar_uso_ia(15)'),denied));
  await asUser(ownerA,async()=>{
    for(let i=0;i<15;i++){
      const r=await db.query('select public.registrar_uso_ia(1000) as restante');
      assert.equal(r.rows[0].restante,14-i);
    }
    await assert.rejects(db.query('select public.registrar_uso_ia(1000)'),{code:'22023'});
  });
});

test('RPCs de mapa mantêm a edição pública e ocultam a edição inativa de terceiros',async()=>{
  const mapa=async(edicao,vaga)=>{
    const {rows:[x]}=await db.query('select disponibilidade_tamanhos($1) as vagas, vaga_numero_ed($1,$2) as numero',[edicao,vaga]);
    const {rows}=await db.query('select * from ocupacao_areas($1)',[edicao]);
    return {...x,ocupadas:rows};
  };
  for(const uid of [null,sellerA,ownerA]){
    await asUser(uid,async()=>{
      const publica=await mapa(editionA,spotA);
      assert.equal(publica.vagas.total,1);
      assert.equal(publica.numero,1);
      assert.equal(publica.ocupadas.length,1);
      if(!uid)assert.equal(publica.ocupadas[0].marca_nome,null);
      assert.deepEqual(await mapa(editionB,spotB),{vagas:null,numero:null,ocupadas:[]});
    });
  }
  await asUser(ownerB,async()=>{
    const interna=await mapa(editionB,spotB);
    assert.equal(interna.vagas.total,1);
    assert.equal(interna.ocupadas[0].marca_nome,'Marca B');
  });
});

test('volume anterior de suporte não bloqueia outro e-mail e a cota individual limita repetição',async()=>{
  await db.exec(`
    with chamados as (
      insert into cn_chamados(tipo,assunto,descricao)
      select 'suporte','Outro assunto','Chamado sintético' from generate_series(1,30) returning id
    )
    insert into cn_visitantes(chamado_id,nome,email,token_hash)
    select id,'Fixture',id::text||'@fixture.invalid',sha256(convert_to(id::text,'UTF8')) from chamados;
  `);
  const abrir=email=>db.query("select cn_visitante_abrir('Pessoa de teste',$1,'expositor','Criar conta','Um chamado fictício') as chamado",[email]);
  await asUser(null,async()=>{
    for(let i=0;i<3;i++){
      const {rows:[r]}=await abrir('Pessoa@fixture.invalid');
      assert.match(r.chamado.codigo,/^[a-f0-9]{64}$/);
    }
    await abrir('outrapessoa@fixture.invalid');
    await assert.rejects(abrir('pessoa@fixture.invalid'),{code:'22023'});
  });
});

const pedir=(org,requisicao,{codigo='avulso',preco=2990,edicoes=null,capacidade=null}={})=>
  db.query("select cn_comercial_novo_pedido($1,$2,'pix',$3,$4,$5,$6) as pedido",[org,codigo,requisicao,preco,edicoes,capacidade]);

test('RPC direta valida cotação, organização, autorização e idempotência do pedido',async()=>{
  for(const [uid,org] of [[null,orgA],[sellerA,orgA],[editor,orgA],[ownerB,orgA]]){
    await asUser(uid,async()=>assert.rejects(pedir(org,requestA),denied));
  }
  await asUser(ownerA,async()=>assert.rejects(pedir(orgA,requestA,{preco:1}),{code:'22023'}));
  await asUser(ownerA,async()=>assert.rejects(pedir(orgA,requestA,{codigo:'personalizado',edicoes:1,capacidade:5000}),{code:'22023'}));
  await asUser(ownerA,async()=>{
    const {rows:[a]}=await pedir(orgA,requestA);
    const {rows:[b]}=await pedir(orgA,requestA);
    assert.equal(a.pedido.valor_centavos,2990);
    assert.equal(a.pedido.id,b.pedido.id);
    await assert.rejects(pedir(orgA,requestA,{codigo:'essencial',preco:4990}),{code:'22023'});
  });
});

test('clientes não podem fabricar liquidação, gravar checkout nem alterar créditos',async()=>{
  for(const uid of [null,sellerA,editor,ownerA,admin]){
    await asUser(uid,async()=>assert.rejects(
      db.query("select cn_comercial_liquidar_teste($1,'1','approved',2990,now(),'pix')",[requestA]),denied));
    await asUser(uid,async()=>assert.rejects(
      db.query("select cn_comercial_checkout_teste($1,'https://example.invalid/')",[requestA]),denied));
    await asUser(uid,async()=>assert.rejects(db.query('update cn_comercial.lotes_creditos set quantidade=999'),denied));
    await asUser(uid,async()=>assert.rejects(db.query('update cn_comercial.pedidos set valor_centavos=1'),denied));
  }
});

test('recusa não emite créditos e aprovação posterior libera uma única vez',async()=>{
  await db.exec('begin');
  try{
    await db.exec("alter table public.edicoes add column titulo text, add column cancelada_em timestamptz, add column data date, add column data_fim date");
    await db.exec(await load("../supabase/historico-remoto/20261130180430_cn_comercial_reservas_movimentos_v1.sql"));
    await db.exec(await load("../supabase/historico-remoto/20261130233227_cn_comercial_motor_creditos_privado.sql"));
    for(const migration of ['20261215130011_confere_preferencia_comercial_teste','20261216130700_saldo_avulso_teste','20261216132000_buscar_operacao','20261218172000_tentativa_pagamento']){
      await db.exec(await load('../supabase/migrations/'+migration+'.sql'));
    }
    await db.exec(`set local role authenticated; select set_config('request.jwt.claim.sub','${ownerA}',true);`);
    const {rows:[resultado]}=await db.query("select cn_comercial_novo_pedido($1,'avulso','cartao',$2,2990,null,null) as pedido",[orgA,requestA]);
    const id=resultado.pedido.id;
    const historico=async()=> (await db.query('select cn_comercial_gestao($1) as g',[orgA])).rows[0].g.pedidos.find(p=>p.id===id);
    await db.exec('reset role; set local role service_role');
    await db.query('select cn_comercial_checkout_teste($1)',[id]);
    const evento=async(op,estado)=>(await db.query("select cn_comercial_liquidar_teste($1,$2,$3,2990,now(),'cartao') as r",[id,op,estado])).rows[0].r;
    assert.equal(await evento('5001','rejected'),'aguardando');
    await db.exec('reset role');
    assert.equal((await db.query('select * from cn_comercial.lotes_creditos where organizacao_id=$1',[orgA])).rows.length,0);
    await db.exec('set local role authenticated');
    assert.equal((await historico()).tentativa,'rejected');
    await db.exec('reset role; set local role service_role');
    assert.equal(await evento('5002','approved'),'pago');
    assert.equal(await evento('5002','approved'),'duplicado_ou_desatualizado');
    await db.exec('reset role; set local role authenticated');
    assert.equal((await historico()).estado,'pago');
    await db.exec('reset role');
    assert.deepEqual((await db.query('select quantidade from cn_comercial.lotes_creditos where organizacao_id=$1 order by tipo',[orgA])).rows,[{quantidade:1},{quantidade:50}]);
  }finally{await db.exec('rollback')}
});

test('liquidação de serviço rejeita valor divergente e só emite os créditos cotados uma vez',async()=>{
  await db.exec('begin');
  try{
    await db.exec(`set local role authenticated; select set_config('request.jwt.claim.sub','${ownerA}',true);`);
    const {rows:[resultado]}=await pedir(orgA,requestA);
    const id=resultado.pedido.id;
    await db.exec('reset role; set local role service_role');
    await db.query('select cn_comercial_checkout_teste($1)',[id]);
    const liquidar=async valor=>(await db.query(
      "select cn_comercial_liquidar_teste($1,'9901','approved',$2,now(),'pix') as resultado",[id,valor]
    )).rows[0].resultado;
    assert.equal(await liquidar(1),'divergente');
    assert.equal(await liquidar(2990),'pago');
    assert.equal(await liquidar(2990),'duplicado_ou_desatualizado');
    await db.exec('reset role');
    const {rows}=await db.query("select tipo,quantidade from cn_comercial.lotes_creditos where organizacao_id=$1 order by tipo",[orgA]);
    assert.deepEqual(rows,[{tipo:'edicao',quantidade:1},{tipo:'expositor',quantidade:50}]);
  }finally{await db.exec('rollback')}
});

test('cancelamento desliga renovação local, é idempotente e preserva o estado da assinatura',async()=>{
  for(const [estado,automatico,aceita] of [
    ['ativa',true,true],['ativa',false,true],['inadimplente',true,true],['pendente',false,false],['encerrada',false,false]
  ]){
    await db.exec('begin');
    try{
      const {rows:[original]}=await db.query(
        "insert into cn_comercial.assinaturas(organizacao_id,estado,forma_pagamento,renovacao_automatica) values ($1,$2,'cartao',$3) returning id",
        [orgA,estado,automatico]);
      await db.exec(`set local role authenticated; select set_config('request.jwt.claim.sub','${ownerA}',true);`);
      assert.equal((await db.query('select cn_comercial_cancelar($1) as cancelado',[orgA])).rows[0].cancelado,aceita);
      assert.equal((await db.query('select cn_comercial_cancelar($1) as cancelado',[orgA])).rows[0].cancelado,false);
      await db.exec('reset role');
      const {rows:[final]}=await db.query('select estado,renovacao_automatica,cancelamento_solicitado_em from cn_comercial.assinaturas where id=$1',[original.id]);
      assert.equal(final.estado,estado);
      assert.equal(final.renovacao_automatica,false);
      assert.equal(Boolean(final.cancelamento_solicitado_em),aceita);
    }finally{await db.exec('rollback')}
  }
  await asUser(ownerB,async()=>assert.rejects(db.query('select cn_comercial_cancelar($1)',[orgA]),denied));
});

test('CPF de montagem só sai pela RPC para titular, proprietária, admin ou equipe delegada',async()=>{
  const preparar=await load('../supabase/migrations/20261208112311_preparar_acesso_financeiro_autorizado.sql');
  const restringir=await load('../supabase/migrations/20261208112401_restringir_pix_e_documentos_financeiros.sql');
  // Executa a definição e os grants de CPF do rollout na mesma fixture em memória.
  const inicio=preparar.indexOf('create function public.cn_cpf_montadores');
  const fim=preparar.indexOf('$$;',inicio)+3;
  const permissoes=restringir.split('\n').filter(x=>/^(revoke|grant) select .* on public.montadores/.test(x));
  await db.exec(preparar.slice(0,preparar.indexOf('create function'))+preparar.slice(inicio,fim)+`
    revoke select on public.montadores from public, anon, authenticated;
    ${permissoes.join('\n')}
    revoke all on function public.cn_cpf_montadores(uuid[]) from public, anon, authenticated;
    grant execute on function public.cn_cpf_montadores(uuid[]) to authenticated;
    insert into public.montadores values
      ('${requestA}','${insA}','Pessoa A','CPF da fixture A'),
      ('${requestB}','${insB}','Pessoa B','CPF da fixture B');
    update public.membros_organizacao set pode_ver_cpf_montagem=true where user_id='${editor}';
  `);
  const cpfs=async()=> (await db.query('select * from cn_cpf_montadores($1::uuid[]) order by id',[[requestA,requestB]])).rows;
  await asUser(null,async()=>assert.rejects(cpfs(),denied));
  for(const [uid,esperado] of [[sellerA,[requestA]],[ownerA,[requestA]],[ownerB,[requestB]],[editor,[requestA]],[team,[]],[cleaner,[]],[admin,[requestA,requestB]]]){
    await asUser(uid,async()=>assert.deepEqual((await cpfs()).map(r=>r.id),esperado));
    await asUser(uid,async()=>assert.rejects(db.query('select cpf from montadores'),denied));
  }
  await asUser(team,async()=>assert.deepEqual((await db.query('select nome from montadores')).rows.map(r=>r.nome),['Pessoa A']));
});

test.after(()=>db.close());
