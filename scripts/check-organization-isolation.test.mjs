import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';

// Override only for a PGlite installation outside the repository.
const { PGlite } = await import(process.env.FEIRAS_PGLITE_MODULE || '@electric-sql/pglite');
const load = path => readFile(new URL(path, import.meta.url), 'utf8');
const ids = Object.fromEntries(['orgA','orgB','editionA','editionB','ownerA','ownerB','sellerA','sellerB','team','editor','cleaner','admin','insA','insB','insNew']
  .map((name,index)=>[name,'10000000-0000-4000-8000-'+String(index+1).padStart(12,'0')]));

const db = new PGlite();
await db.exec(await load('./fixtures/isolamento.sql'));
const teamMigration = await load('../supabase/migrations/20261125171407_permissoes_individuais_dados_equipe.sql');
await db.exec(teamMigration.slice(0,teamMigration.indexOf('create or replace function public.listar_equipe_detalhes')));
await db.exec(await load('../supabase/migrations/20261204180937_seguranca_permissoes_montagem_e_financas.sql'));
const { orgA,orgB,editionA,editionB,ownerA,ownerB,sellerA,sellerB,team,editor,cleaner,admin,insA,insB,insNew } = ids;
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

test.after(()=>db.close());
