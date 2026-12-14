import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { setTimeout } from 'node:timers/promises';

const root=(p)=>new URL('../'+p,import.meta.url);
const read=(p)=>readFileSync(root(p),'utf8');
const prefix='cn-fin-fixture-'+randomBytes(6).toString('hex');
const names={db:prefix+'-db',auth:prefix+'-auth',api:prefix+'-api'};
const secret=randomBytes(48).toString('hex');
const password=randomBytes(20).toString('hex');
const docker=(args,input)=>execFileSync('docker',args,{input,encoding:'utf8',stdio:['pipe','pipe','pipe']}).trim();
const run=(name,args,image)=>docker(['run','-d','--name',name,'--network',prefix,...args,image]);
const databaseUrl='postgres://postgres:'+password+'@'+names.db+':5432/postgres?search_path=auth,public';
const sql=(input)=>docker(['exec','-i',names.db,'psql','-X','-v','ON_ERROR_STOP=1','-U','postgres'],input);
const port=(name,p)=>Number(docker(['port',name,p+'/tcp']).split(':').pop());
const a='30000000-0000-4000-8000-000000000001',b='30000000-0000-4000-8000-000000000002';
const ea='30000000-0000-4000-8000-000000000003',eb='30000000-0000-4000-8000-000000000004';
const ia='30000000-0000-4000-8000-000000000005',ib='30000000-0000-4000-8000-000000000006';
const pa='30000000-0000-4000-8000-000000000007';
const preparar=read('supabase/migrations/20261208112311_preparar_acesso_financeiro_autorizado.sql');
const restringir=read('supabase/migrations/20261208112401_restringir_pix_e_documentos_financeiros.sql');

async function waitFor(probe,name){
  for(let i=0;i<60;i++){
    try{if(await probe())return}catch{}
    await setTimeout(500);
  }
  throw new Error('O serviço local não iniciou: '+name);
}
function addFixtureColumns(){
  // Os campos usados pelas verificações e pelos RPCs usam os tipos relevantes.
  // As demais colunas das projeções recebem valores nulos nesta fixture.
  const columns={
    edicoes:{gratuita:'boolean',chave_pix:'text',cancelada_em:'timestamptz',titulo:'text'},
    inscricoes:{
      comprovante_novo:'boolean',status:'text',conta_recebimento:'text',valor_combinado:'numeric',
      comprovante_path:'text',comprovante_em:'timestamptz',comprovantes:'jsonb',
      comprovante_valor:'numeric',comprovante_data:'text',pagador_nome:'text',
      cancel_escolha:'text',cancel_pix:'text',cancel_titular:'text',cancel_escolhido_em:'timestamptz',
    },
    pre_inscricoes:{valor_pago:'numeric',comprovante_path:'text'},
    montadores:{}
  };
  for(const match of restringir.matchAll(/grant select \(([^)]+)\) on public\.(\w+) to /g)){
    for(const field of match[1].split(',').map(s=>s.trim()))columns[match[2]][field]??='text';
  }
  return Object.entries(columns).flatMap(([table,fields])=>Object.entries(fields)
    .map(([field,type])=>`alter table public.${table} add column if not exists ${field} ${type};`)).join('\n');
}

try{
  docker(['network','create',prefix]);
  run(names.db,['-e','POSTGRES_PASSWORD='+password],'postgres:17-alpine');
  await waitFor(()=>docker(['exec',names.db,'pg_isready','-h','127.0.0.1','-U','postgres']).includes('accepting'),'Postgres');
  sql(read('scripts/fixtures/isolamento.sql')+`
    create role authenticator login password '${password}';
    grant anon,authenticated,service_role to authenticator;
    create or replace function auth.uid() returns uuid language sql stable as $$
      select (nullif(current_setting('request.jwt.claims',true),'')::jsonb->>'sub')::uuid
    $$;
  `);
  run(names.auth,[
    '-p','127.0.0.1::9999',
    '-e','GOTRUE_API_HOST=0.0.0.0','-e','GOTRUE_API_PORT=9999',
    '-e','API_EXTERNAL_URL=http://localhost:9999','-e','GOTRUE_SITE_URL=http://localhost:9999',
    '-e','GOTRUE_DB_DRIVER=postgres','-e','GOTRUE_DB_DATABASE_URL='+databaseUrl,
    '-e','DB_NAMESPACE=auth','-e','GOTRUE_JWT_SECRET='+secret,
    '-e','GOTRUE_JWT_DEFAULT_GROUP_NAME=authenticated',
    '-e','GOTRUE_EXTERNAL_EMAIL_ENABLED=true','-e','GOTRUE_MAILER_AUTOCONFIRM=true',
  ],'supabase/gotrue:v2.186.0');
  const authBase='http://127.0.0.1:'+port(names.auth,9999);
  await waitFor(async()=> (await fetch(authBase+'/health')).ok,'GoTrue');

  async function signIn(name){
    const email=name+'@fixture.invalid';
    const body=JSON.stringify({email,password});
    const headers={'Content-Type':'application/json'};
    const signup=await fetch(authBase+'/signup',{method:'POST',body,headers});
    assert.equal(signup.ok,true,'cadastro local '+name+' HTTP '+signup.status);
    const response=await fetch(authBase+'/token?grant_type=password',{method:'POST',body,headers});
    assert.equal(response.ok,true,'login local '+name+' HTTP '+response.status);
    const session=await response.json();
    assert.ok(session.access_token&&session.user?.id);
    return {id:session.user.id,token:session.access_token};
  }
  const scenarios=['dona-a','dona-b','expositora-a','expositora-b','equipe','financeiro','admin'];
  const actors={};
  for(const name of scenarios)actors[name]=await signIn(name);
  const uid=name=>actors[name].id;
  const equipe=read('supabase/migrations/20261125171407_permissoes_individuais_dados_equipe.sql');
  sql(equipe.slice(0,equipe.indexOf('alter policy'))+`
    create table public.pre_inscricoes(id uuid primary key, edicao_id uuid not null);
    create table public.mp_checkout_inscricoes(inscricao_id uuid primary key,situacao text);
    create table public.reembolso_controle(inscricao_id uuid primary key,status text,atualizado_em timestamptz,atualizado_por uuid);
    create schema storage;
    create table storage.objects(id integer primary key, bucket_id text, name text);
    create function public.uuid_ou_nulo(p text) returns uuid language plpgsql immutable as $$
      begin return p::uuid; exception when invalid_text_representation then return null; end $$;
    create function public.valor_recebido(i public.inscricoes) returns numeric language sql as $$
      select coalesce(i.valor_pago,0);
    $$;
    alter table public.pre_inscricoes enable row level security;
    create policy "pre da equipe" on public.pre_inscricoes for all to authenticated
      using (public.is_membro(public.org_da_edicao(edicao_id)));
    alter table storage.objects enable row level security;
    create policy "leitura anterior fixture" on storage.objects for select to authenticated using (true);
    create policy "inserção anterior fixture" on storage.objects for insert to authenticated with check (true);
    grant usage on schema storage to authenticated;
    grant select,insert on storage.objects to authenticated;
    grant select on public.pre_inscricoes to authenticated;
    grant select,update on public.membros_organizacao to authenticated;
    alter table public.membros_organizacao enable row level security;
    create policy "membros: equipe vê" on public.membros_organizacao for select to authenticated
      using (user_id=auth.uid() or public.is_membro(organizacao_id));
    create policy "inscricoes: equipe edita fixture" on public.inscricoes as restrictive for update to authenticated
      using (public.equipe_pode(public.org_da_edicao(edicao_id),'editar_dados'))
      with check (public.equipe_pode(public.org_da_edicao(edicao_id),'editar_dados'));
  `+addFixtureColumns());
for(const migration of [
  '20261130175944_cn_comercial_catalogo_v1.sql',
  '20261130180302_cn_comercial_assinaturas_creditos_v1.sql',
  '20261130233927_cn_comercial_precificacao_e_fundadores.sql',
  '20261130233928_cn_comercial_cobranca_homologacao.sql',
  '20261130235520_cn_comercial_pedido_personalizado_e_cotacao.sql',
]){
  sql(read('supabase/historico-remoto/'+migration));
}
  sql(read('supabase/migrations/20261208112257_seguranca_permissoes_montagem_e_financas.sql'));
  sql(preparar);
  sql(restringir);
  // Projeções adicionadas após a migração financeira.
  sql(read('supabase/migrations/20261208112408_integrar_creditos_edicoes_inscricoes.sql').split('to anon, authenticated;')[0]+'to anon, authenticated;');
  sql(read('supabase/migrations/20261209175639_arquivar_edicoes_de_teste.sql').split('comment on column')[0]);
  sql(`alter table inscricoes add constraint inscricoes_status_check check (status in ('recebida','confirmada','encerrada'));`);
  sql(read('supabase/migrations/20261208200151_cancelar_inscricao_individual.sql').split('create function')[0]);
  sql(read('supabase/migrations/20261214151122_isencao_autorizada.sql'));
  sql(`
    insert into organizacoes values ('${a}','ativa'),('${b}','ativa');
    insert into edicoes(id,organizacao_id,titulo,chave_pix) values
      ('${ea}','${a}','Edição A','pix-a-fixture'),('${eb}','${b}','Edição B','pix-b-fixture');
    insert into perfis values ('${uid('admin')}',true);
    insert into membros_organizacao(organizacao_id,user_id,papel,pode_editar_dados) values
      ('${a}','${uid('dona-a')}','dona',false),('${b}','${uid('dona-b')}','dona',false),
      ('${a}','${uid('equipe')}','equipe',true),('${a}','${uid('financeiro')}','equipe',true);
    insert into inscricoes(id,edicao_id,dono,status,valor_pago,conta_recebimento,cancel_pix) values
      ('${ia}','${ea}','${uid('expositora-a')}','confirmada',120,'conta-a-fixture','reembolso-a-fixture'),
      ('${ib}','${eb}','${uid('expositora-b')}','confirmada',240,'conta-b-fixture','reembolso-b-fixture');
    insert into mp_checkout_inscricoes values ('${ib}','confirmado');
    insert into pre_inscricoes(id,edicao_id,valor_pago,comprovante_path) values ('${pa}','${ea}',15,'pre/${pa}/teste.pdf');
    insert into storage.objects values
      (1,'comprovantes','${uid('expositora-a')}/${ia}/teste.pdf'),
      (2,'comprovantes','${uid('expositora-b')}/${ib}/teste.pdf'),
      (3,'comprovantes','pre/${pa}/teste.pdf'),
      (4,'publico','livre.png');
  `);

  run(names.api,[
    '-p','127.0.0.1::3000',
    '-e','PGRST_DB_URI=postgres://authenticator:'+password+'@'+names.db+':5432/postgres',
    '-e','PGRST_DB_ANON_ROLE=anon','-e','PGRST_DB_SCHEMAS=public,storage','-e','PGRST_JWT_SECRET='+secret,
  ],'postgrest/postgrest:v12.2.12');
  const apiBase='http://127.0.0.1:'+port(names.api,3000);
  await waitFor(async()=> (await fetch(apiBase+'/edicoes?select=id')).ok,'PostgREST');

  async function api(name,path,{method='GET',data,schema='public'}={}){
    const headers={'Content-Type':'application/json','Accept-Profile':schema,'Content-Profile':schema};
    if(name)headers.Authorization='Bearer '+actors[name].token;
    const res=await fetch(apiBase+path,{method,headers,body:data?JSON.stringify(data):undefined});
    const raw=await res.text();
    return {status:res.status,data:raw?JSON.parse(raw):null};
  }
  const rpc=(name,route,data)=>api(name,'/rpc/'+route,{method:'POST',data});
  const pix=(name,edicao)=>rpc(name,'cn_pix_edicao',{p_edicao:edicao});
  const fin=(name)=>rpc(name,'cn_financeiro_inscricoes',{p_ids:[ia,ib]});
  const comprovantes=async name=>(await api(name,'/objects?select=id&order=id',{schema:'storage'})).data.map(x=>x.id);
  const frontend=read('index.html');
  for(const [constante,tabela] of [['EDICAO_COLUNAS','edicoes'],['INSCRICAO_COLUNAS','inscricoes'],['PRE_INSCRICAO_COLUNAS','pre_inscricoes']]){
    const campos=frontend.match(new RegExp(`const ${constante}='([^']+)'`))?.[1];
    assert.ok(campos);
    assert.equal((await api('dona-a',`/${tabela}?select=${campos}`)).status,200,`projeção do app: ${tabela}`);
  }

  assert.equal((await api(null,'/edicoes?select=id,titulo')).data.length,2);
  assert.ok((await api(null,'/edicoes?select=chave_pix')).status>=400);
  assert.ok((await pix(null,ea)).status>=400);
  assert.ok((await api('dona-a','/edicoes?select=chave_pix')).status>=400);
  assert.ok((await api('expositora-a','/inscricoes?select=valor_pago,cancel_pix')).status>=400);
  assert.ok((await api('equipe','/pre_inscricoes?select=comprovante_path')).status>=400);
  assert.equal((await pix('expositora-a',ea)).data,'pix-a-fixture');
  assert.equal((await pix('expositora-b',ea)).data,null);
  assert.equal((await pix('dona-b',ea)).data,null);
  const titular=(await fin('expositora-a')).data;
  assert.deepEqual(titular.map(x=>x.id),[ia]);
  assert.equal(titular[0].dados.conta_recebimento,null);
  assert.equal(titular[0].dados.valor_pago,120);
  assert.equal(titular[0].dados.pago_via_mp,false);
  assert.equal((await fin('expositora-b')).data[0].dados.pago_via_mp,true);
  assert.deepEqual((await fin('equipe')).data,[]);
  assert.deepEqual(await comprovantes('equipe'),[4]);
  assert.deepEqual(await comprovantes('expositora-a'),[1,4]);
  assert.equal((await api('expositora-a','/objects',{schema:'storage',method:'POST',
    data:{id:5,bucket_id:'comprovantes',name:`${uid('expositora-a')}/${ia}/novo-fixture.pdf`}})).status,201);
  assert.ok((await api('equipe','/objects',{schema:'storage',method:'POST',
    data:{id:6,bucket_id:'comprovantes',name:`${uid('expositora-a')}/${ia}/equipe-fixture.pdf`}})).status>=400);
  assert.deepEqual((await fin('dona-b')).data.map(x=>x.id),[ib]);
  assert.deepEqual((await fin('admin')).data.map(x=>x.id).sort(),[ia,ib]);
  const parametros={p_org:a,p_user:uid('financeiro'),p_editar:true,p_limpar:false,p_financas:true,p_cpf_montagem:false};
  assert.ok((await rpc('equipe','cn_salvar_permissoes_equipe',parametros)).status>=400);
  assert.ok((await rpc('dona-b','cn_salvar_permissoes_equipe',parametros)).status>=400);
  assert.equal((await rpc('dona-a','cn_salvar_permissoes_equipe',{...parametros,p_editar:false})).status,204);
  assert.equal((await fin('financeiro')).data.length,1);
  assert.equal((await rpc('financeiro','cancelar_edicao',{
    p_edicao:ea,p_motivo:'fixture',p_prazo:null,p_credito:null
  })).data.code,'42501');
  assert.equal((await rpc('dona-a','cn_salvar_permissoes_equipe',parametros)).status,204);
  const delegado=(await fin('financeiro')).data;
  assert.deepEqual(delegado.map(x=>x.id),[ia]);
  assert.equal(delegado[0].dados.conta_recebimento,'conta-a-fixture');
  assert.deepEqual(await comprovantes('financeiro'),[1,3,4,5]);
  assert.equal((await rpc('financeiro','cn_financeiro_pre_inscricoes',{p_ids:[pa]})).data[0].dados.valor_pago,15);
  assert.ok((await api('equipe','/inscricoes?id=eq.'+ia,{method:'PATCH',data:{conta_recebimento:'alteracao-fixture'}})).status>=400);
  assert.equal((await api('financeiro','/inscricoes?id=eq.'+ia,{method:'PATCH',data:{conta_recebimento:'revisado-fixture'}})).status,204);
  assert.ok((await api('financeiro','/inscricoes?id=eq.'+ia,{method:'PATCH',data:{cancel_pix:'novo-destino-fixture'}})).status>=400);
  assert.ok((await rpc('financeiro','escolher_cancelamento',{p_inscricao:ia,p_escolha:'reembolso',p_pix:'pix-fixture',p_titular:'Teste'})).status>=400);
  assert.ok((await rpc('equipe','total_pago_edicao',{p_edicao:ea})).status>=400);
  assert.equal((await rpc('financeiro','total_pago_edicao',{p_edicao:ea})).data[0].total,120);
  assert.equal((await rpc('dona-a','cn_salvar_permissoes_equipe',{...parametros,p_financas:false})).status,204);
  assert.deepEqual((await fin('financeiro')).data,[]);
  assert.deepEqual(await comprovantes('financeiro'),[4]);
  const isentar=(perfil,ativo)=>rpc(perfil,'cn_definir_isencao',{p_inscricao:ia,p_isento:ativo});
  assert.match((await isentar('dona-a',true)).data.message,/Confira pagamentos/);
  sql(`update inscricoes set valor_pago=null where id='${ia}'`);
  for(const perfil of ['expositora-a','equipe','financeiro','dona-b']){
    assert.equal((await isentar(perfil,true)).status,403);
  }
  for(const ativo of [true,true,false]){
    assert.equal((await isentar('dona-a',ativo)).status,204);
    assert.deepEqual((await api('dona-a','/inscricoes?select=isento,pago&id=eq.'+ia)).data,[{isento:ativo,pago:ativo}]);
  }
  console.log('PostgreSQL + GoTrue + PostgREST: isolamento, Pix, extratos, comprovantes, delegação e revogação passaram com sete sessões e visitante.');
} catch(error){
  for(const name of Object.values(names)){
    try{console.error(name,spawnSync('docker',['logs','--tail','12',name],{encoding:'utf8'}).stderr)}catch{}
  }
  throw error;
} finally {
  for(const name of [names.api,names.auth,names.db]){
    try{docker(['rm','-fv',name])}catch{}
  }
  try{docker(['network','rm',prefix])}catch{}
}
