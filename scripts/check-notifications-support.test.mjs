import assert from 'node:assert/strict';
import { readFile, readdir } from 'node:fs/promises';
import test, { after } from 'node:test';
import { criarHandler } from '../supabase/functions/notificacoes-colanessa/handler.ts';

const { PGlite } = await import(process.env.FEIRAS_PGLITE_MODULE || '@electric-sql/pglite');
const read = (path) => readFile(new URL(path,import.meta.url),'utf8');
const prefix = '../supabase/migrations/';
const migrations = await readdir(new URL(prefix,import.meta.url));
const db = new PGlite();
after(()=>db.close());
await db.exec(await read('./fixtures/notificacoes-suporte.sql'));
await db.exec(await read('../supabase/historico-remoto/20261125184752_cn_chat_nao_lidas_push.sql'));
await db.exec(await read('../supabase/historico-remoto/20261125191722_cn_suporte_sem_conta.sql'));
await db.exec('create trigger cn_chamado_origem before insert on public.cn_chamados for each row execute function public.cn_chamado_origem();');
await db.exec('create trigger cn_mensagem_preparar before insert on public.cn_mensagens for each row execute function public.cn_mensagem_preparar();');
await db.exec(await read(prefix+migrations.find(n=>n.endsWith('_proteger_entrega_notificacoes.sql'))));

const id = (number) => '00000000-0000-4000-8000-'+String(number).padStart(12,'0');
const q = n => "'"+id(n)+"'";
const today = "(now() at time zone 'America/Sao_Paulo')::date";
const queue = async (kind) => (await db.query("select evento from cn_notificacoes.fila where evento->>'tipo'=$1",[kind])).rows;
const recipients = async (type,ins,edition) => (await db.query(
  'select user_id from public.push_destinatarios($1,$2,$3) order by user_id',
  [type,ins && id(ins),id(edition)])).rows.map(x=>x.user_id);

async function asRole(role,usuario,fn) {
  await db.exec('begin; set local role '+role+';');
  if(usuario) await db.query("select set_config('request.jwt.claim.sub',$1,true)",[id(usuario)]);
  try {return await fn()} finally {await db.exec('rollback')}
}

await db.exec(`
  insert into public.organizacoes values (${q(1)},'Feira A','ativa'),(${q(2)},'Feira B','ativa'),(${q(3)},'Feira C','pendente');
  insert into public.membros_organizacao values
  (${q(1)},${q(11)},'dona',false,false),(${q(1)},${q(12)},'equipe',true,false),
  (${q(1)},${q(13)},'equipe',false,true),(${q(1)},${q(14)},'equipe',false,false),
  (${q(2)},${q(15)},'dona',false,false),(${q(2)},${q(14)},'equipe',false,false);
  insert into auth.users(id) values (${q(14)}),(${q(18)}),(${q(99)});
  insert into public.perfis values (${q(99)},'Admin de teste',true);
  insert into public.edicoes(id,organizacao_id,titulo,data) values
    (${q(21)},${q(1)},'Edição A',${today}+2),(${q(22)},${q(1)},'Rascunho',${today}+3),
    (${q(23)},${q(2)},'Outra feira',${today}+1),(${q(24)},${q(3)},'Inativa',${today}+1),
    (${q(25)},${q(1)},'Edição antiga',${today}-1);
  update public.edicoes set publicada_em=now() where id in (${q(21)},${q(23)},${q(24)},${q(25)});
  insert into public.inscricoes(id,edicao_id,dono,status) values
    (${q(31)},${q(21)},${q(16)},'confirmada'),(${q(32)},${q(22)},${q(17)},'confirmada'),
    (${q(33)},${q(23)},${q(18)},'confirmada'),(${q(34)},${q(24)},${q(19)},'confirmada'),
    (${q(35)},${q(25)},${q(20)},'confirmada');
`);

test('rascunho não enfileira; primeira publicação agendada e abertura são únicas',async()=>{
  await db.exec(`select public.push_evento('alteracao',null,${q(22)});`);
  assert.equal((await queue('alteracao')).length,0);
  await db.exec(`update public.edicoes set publicada_em=now(), abre_inscricoes_em=now()+interval '1 day' where id=${q(22)};`);
  await db.exec(`update public.edicoes set abre_inscricoes_em=now()-interval '1 minute' where id=${q(22)};`);
  await db.exec('select public.abrir_inscricoes_agendadas(); select public.abrir_inscricoes_agendadas();');
  await db.exec(`update public.edicoes set inscricoes_abertas=false where id=${q(22)};
    update public.edicoes set inscricoes_abertas=true where id=${q(22)};`);
  assert.deepEqual((await queue('edicao_nova')).map(r=>r.evento.edicao_id),[id(22)]);
  assert.equal((await queue('abertura')).length,1);
  await db.exec(`insert into public.edicoes(id,organizacao_id,titulo,data,publicada_em,inscricoes_abertas)
    values (${q(26)},${q(1)},'Abre na publicação',${today}+1,now(),true);`);
  assert.equal((await queue('edicao_nova')).length,2);
  assert.equal((await queue('abertura')).length,1);
});

test('destinatários respeitam edição, vínculo e edição ou finanças da equipe',async()=>{
  assert.deepEqual(await recipients('nova',31,21),[id(11),id(12)]);
  assert.deepEqual(await recipients('novo_feedback',31,21),[id(11),id(12)]);
  assert.deepEqual(await recipients('comprovante',31,21),[id(11),id(13)]);
  assert.deepEqual(await recipients('reembolso',31,21),[id(11),id(13)]);
  assert.deepEqual(await recipients('confirmada',31,21),[id(16)]);
  assert.deepEqual(await recipients('confirmada',33,21),[]);
  assert.deepEqual(await recipients('nova',34,24),[]);
  assert.deepEqual(await recipients('edicao_nova',null,22),[id(16),id(20)]);
  await asRole('authenticated',14,()=>assert.rejects(db.query("select * from public.push_destinatarios('nova',$1,$2)",[id(31),id(21)]),{code:'42501'}));
});

test('lembretes elegíveis são enfileirados uma vez, inclusive após rodar o job duas vezes',async()=>{
  await db.exec('select public.cn_push_lembretes(); select public.cn_push_lembretes();');
  assert.deepEqual((await queue('lembrete_evento')).map(x=>x.evento.inscricao_id),[id(33)]);
  assert.deepEqual((await queue('pedir_feedback')).map(x=>x.evento.inscricao_id),[id(35)]);
});

test('fila privada usa agendamento existente e conserva progresso e tentativas',async()=>{
  await asRole('authenticated',14,()=>assert.rejects(db.query('select public.cn_push_proximo()'),{code:'42501'}));
  await db.exec("insert into public.push_config values(1,'https://push.example.invalid','segredo-ficticio'); select public.checa_aberturas();");
  assert.equal((await db.query('select body from net.requisicoes')).rows[0].body.tipo,'processar_fila');
  const claim = async () => (await db.query('select public.cn_push_proximo() as job')).rows[0].job;
  const a=await claim(),b=await claim();
  assert.notEqual(a.id,b.id);
  const save = async (job,devices,done) => (await db.query('select public.cn_push_progresso($1,$2,$3,$4) as ok',
    [job.id,job.trava,devices,done])).rows[0].ok;
  assert.equal(await save(a,[id(401)],null),true);
  assert.equal(await save(a,[],false),true);
  assert.equal(await save(a,[id(402)],true),false);
  assert.equal(await save(b,[],true),true);
  await db.query("update cn_notificacoes.fila set proxima_em=now()-interval '1 day' where id=$1",[a.id]);
  const retry=await claim();
  assert.equal(retry.id,a.id);
  assert.deepEqual(retry.processados,[id(401)]);
  await db.query('update cn_notificacoes.fila set tentativa=6 where id=$1',[retry.id]);
  assert.equal(await save(retry,[],false),true);
  assert.equal((await db.query('select resultado from cn_notificacoes.fila where id=$1',[a.id])).rows[0].resultado,'esgotado');
});

test('leituras são individuais, monotônicas e separadas por perfil e organização',async()=>{
  await db.exec(`insert into public.cn_chamados(id,autor_id,perfil_origem,organizacao_origem_id) values
    (${q(51)},${q(14)},'expositor',null),(${q(52)},${q(14)},'organizadora',${q(1)}),
    (${q(53)},${q(14)},'organizadora',${q(2)}),(${q(54)},${q(18)},'expositor',null);`);
  await db.exec(`begin; select set_config('request.jwt.claim.sub',${q(99)},true);
    insert into public.cn_mensagens(id,chamado_id,mensagem) values
    (${q(61)},${q(51)},'Primeira'),(${q(62)},${q(51)},'Segunda'),
    (${q(63)},${q(52)},'Organização A'),(${q(64)},${q(53)},'Organização B'),(${q(65)},${q(54)},'Outro usuário'); commit;`);
  await asRole('authenticated',14,async()=>{
    const unread = async (type,org) => (await db.query('select * from public.cn_chat_nao_lidas_contexto($1,$2)',[type,org])).rows;
    assert.deepEqual(await unread('organizadora',id(1)),[{chamado_id:id(52),total:1}]);
    assert.deepEqual(await unread('organizadora',id(2)),[{chamado_id:id(53),total:1}]);
    assert.deepEqual(await unread('expositor',null),[{chamado_id:id(51),total:2}]);
    await db.query('select public.cn_chat_ler($1,false,$2)',[id(51),id(61)]);
    assert.deepEqual(await unread('expositor',null),[{chamado_id:id(51),total:1}]);
    await db.query('select public.cn_chat_ler($1,false,$2)',[id(51),id(62)]);
    await db.query('select public.cn_chat_ler($1,false,$2)',[id(51),id(61)]);
    assert.deepEqual(await unread('expositor',null),[]);
    assert.deepEqual((await db.query('select * from public.cn_chat_nao_lidas(true)')).rows,[]);
  });
  await db.exec(`delete from public.membros_organizacao where user_id=${q(14)} and organizacao_id=${q(1)};`);
  await asRole('authenticated',14,async()=>{
    assert.deepEqual((await db.query('select * from public.cn_chamados where id=$1',[id(52)])).rows,[]);
    assert.deepEqual((await db.query('select * from public.cn_mensagens where chamado_id=$1',[id(52)])).rows,[]);
    await assert.rejects(db.query('select public.cn_chat_ler($1,false,$2)',[id(52),id(63)]),{code:'42501'});
  });
});

test('suporte anônimo usa protocolo privado e chamado resolvido continua só no histórico',async()=>{
  const dados=await asRole('anon',null,async()=>{
    const {rows:[{ticket}]}=await db.query("select public.cn_visitante_abrir('Visitante Teste','v@example.invalid','expositor','Criar conta','Preciso de ajuda') as ticket");
    await db.query("select public.cn_visitante_responder($1,'Mais detalhes')",[ticket.codigo]);
    const {rows:[r]}=await db.query('select public.cn_visitante_conversa($1) as conversa',[ticket.codigo]);
    assert.equal(r.conversa.mensagens[0].mensagem,'Mais detalhes');
    const {rows:[invalid]}=await db.query('select public.cn_visitante_conversa($1) as conversa',['a'.repeat(64)]);
    assert.equal(invalid.conversa,null);
    await db.exec('reset role;');
    await db.query("update public.cn_chamados set status='resolvido' where id=$1",[ticket.id]);
    await db.exec('set local role anon;');
    const {rows:[closed]}=await db.query('select public.cn_visitante_conversa($1) as conversa',[ticket.codigo]);
    assert.equal(closed.conversa.status,'resolvido');
    await assert.rejects(db.query("select public.cn_visitante_responder($1,'Chamado encerrado')",[ticket.codigo]));
    return ticket;
  });
  assert.equal(dados.codigo.length,64);
  const html=await read('../index.html');
  assert.match(html,/rows\.filter\(x=>x\.status!=='resolvido'\)/);
  assert.match(html,/<details class="cn-archive"><summary>Ver resolvidos/);
  assert.match(html,/data-go="suporte-publico"/);
});

test('worker refaz falha transitória sem reenviar a entrega concluída',async()=>{
  const secret='s'.repeat(72);
  const eventos=[];
  const removidos=[];
  const checkpoints=[];
  const devices=[
    {id:id(81),endpoint:'https://fcm.googleapis.com/sucesso',p256dh:'teste',auth:'teste'},
    {id:id(82),endpoint:'https://fcm.googleapis.com/transitorio',p256dh:'teste',auth:'teste'},
    {id:id(83),endpoint:'https://fcm.googleapis.com/expirado',p256dh:'teste',auth:'teste'},
    {id:id(84),endpoint:'https://nao-e-provedor.example.invalid/teste',p256dh:'teste',auth:'teste'},
  ];
  let tentativa=0, livre=true;
  let job={id:id(80),trava:id(90),evento:{tipo:'confirmada',edicao_id:id(21),inscricao_id:id(31)},processados:[]};
  const dbMock={
    from(table) {
      if(table==='push_config') return {
        select:()=>({eq:()=>({single:async()=>({data:{vapid_public:'teste',vapid_private:'teste',hook_secret:secret}})})}),
      };
      if(table==='push_preferencias')return {select:()=>({eq:()=>({eq:()=>({in:async()=>({data:[]})})})})};
      if(table==='push_subs')return {
        select:()=>({in:async()=>({data:devices})}),
        delete:()=>({eq:(_key,id)=>({eq:async()=>{removidos.push(id);return {error:null}}})}),
      };
      assert.fail('Tabela inesperada '+table);
    },
    async rpc(name,args) {
      if(name==='cn_push_proximo'){
        if(!livre)return {data:null};
        livre=false;
        tentativa++;
        return {data:structuredClone(job)};
      }
      if(name==='push_destinatarios'){
        assert.equal(args.p_tipo,'confirmada');
        return {data:[{user_id:id(16)}]};
      }
      if(name==='cn_push_progresso'){
        assert.equal(args.p_trava,job.trava);
        job.processados.push(...args.p_processados);
        if(args.p_concluido!==null)checkpoints.push(args.p_concluido);
        return {data:true};
      }
      assert.fail('RPC inesperada '+name);
    },
  };
  const push={
    async sendNotification({endpoint},payload){
      eventos.push({endpoint,tag:JSON.parse(payload).tag});
      if(endpoint.endsWith('/expirado'))throw {statusCode:410};
      if(endpoint.endsWith('/transitorio')&&tentativa===1)throw {statusCode:429};
    },
  };
  const endpoint=criarHandler(()=>dbMock,push,()=> 'teste');
  const req=hook=>new Request('https://example.invalid/notifications',{
    method:'POST',headers:{'x-hook':hook},body:JSON.stringify({tipo:'processar_fila'}),
  });
  assert.equal((await endpoint(req('x'.repeat(72)))).status,401);
  assert.equal(tentativa,0);
  assert.equal((await endpoint(req(secret))).status,200);
  assert.deepEqual(checkpoints,[false]);
  assert.deepEqual(removidos,[id(83)]);
  assert.deepEqual(job.processados,[id(81),id(83),id(84)]);
  livre=true;
  job.trava=id(91);
  assert.equal((await endpoint(req(secret))).status,200);
  assert.deepEqual(checkpoints,[false,true]);
  assert.equal(eventos.filter(x=>x.endpoint.endsWith('/sucesso')).length,1);
  assert.equal(eventos.filter(x=>x.endpoint.endsWith('/transitorio')).length,2);
  assert.deepEqual([...new Set(eventos.map(x=>x.tag))],['cn-'+id(80)]);
});
