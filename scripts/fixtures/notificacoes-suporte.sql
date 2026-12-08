create role anon;
create role authenticated;
create role service_role;
create schema auth;
create function auth.uid() returns uuid language sql stable as
  'select nullif(current_setting(''request.jwt.claim.sub'',true),'''')::uuid';
create table auth.users(id uuid primary key,email text,raw_user_meta_data jsonb);
grant usage on schema auth to anon,authenticated;

create table public.perfis(id uuid primary key,nome_completo text,eh_admin boolean default false);
create table public.organizacoes(id uuid primary key,nome text,status text);
create table public.membros_organizacao(organizacao_id uuid,user_id uuid,papel text,pode_editar_dados boolean,pode_financas boolean);
create function public.is_admin() returns boolean language sql stable security definer set search_path='' as
  'select exists(select 1 from public.perfis where id=auth.uid() and eh_admin)';
create function public.is_membro(uuid) returns boolean language sql stable security definer set search_path='' as
  'select exists(select 1 from public.membros_organizacao where organizacao_id=$1 and user_id=auth.uid())';
create function public.org_ativa(uuid) returns boolean language sql stable security definer set search_path='' as
  'select exists(select 1 from public.organizacoes where id=$1 and status=''ativa'')';
create table public.marcas(id uuid primary key,dono uuid,nome text);
create table public.edicoes(
  id uuid primary key,organizacao_id uuid,titulo text,data date,data_fim date,local text,endereco text,
  horario_feira text,horario_montagem text,horario_desmontagem text,data_montagem date,
  publicada_em timestamptz,cancelada_em timestamptz,inscricoes_abertas boolean default false,
  abre_inscricoes_em timestamptz,aviso_abertura_enviado boolean default false
);
create table public.inscricoes(
  id uuid primary key,edicao_id uuid,dono uuid,status text,pago boolean,pago_sinal boolean,isento boolean,
  vaga_id uuid,reembolsado_em timestamptz
);
create table public.mp_checkout_inscricoes(inscricao_id uuid primary key,reversao_em timestamptz);
create table public.feedbacks(inscricao_id uuid primary key);
create table public.push_lembretes_enviados(inscricao_id uuid,tipo text,primary key(inscricao_id,tipo));
create table public.push_config(id integer primary key,function_url text,hook_secret text);
create table public.push_preferencias(user_id uuid,tipo text,ativo boolean,
  constraint push_preferencias_tipo_check check(tipo is not null));
alter table public.push_preferencias enable row level security;
create policy push_pref_own_select on public.push_preferencias for select to authenticated using(user_id=auth.uid());
grant select on public.push_preferencias to authenticated;
create table public.push_subs(id uuid primary key,user_id uuid);
alter table public.push_subs enable row level security;
create policy push_subs_own on public.push_subs for select to authenticated using(user_id=auth.uid());
grant select on public.push_subs to authenticated;

create table public.cn_chamados(
 id uuid primary key default gen_random_uuid(),autor_id uuid default auth.uid(),tipo text,assunto text,descricao text,
 categoria text,perfil_origem text,organizacao_origem_id uuid,organizacao_origem_nome text,
 edicao_id uuid,status text default 'aberto',criado_em timestamptz default now()
);
create table public.cn_mensagens(
 id uuid primary key default gen_random_uuid(),chamado_id uuid references public.cn_chamados,autor_id uuid default auth.uid(),
 mensagem text,administracao boolean,criado_em timestamptz default now()
);
alter table public.cn_chamados enable row level security;
alter table public.cn_mensagens enable row level security;
create policy cn_chamado_read on public.cn_chamados for select to authenticated using(autor_id=auth.uid() or is_admin());
create policy cn_mensagem_read on public.cn_mensagens for select to authenticated
  using(exists (select 1 from public.cn_chamados c where c.id=chamado_id));
grant select on public.cn_chamados,public.cn_mensagens to authenticated;

create schema net;
create table net.requisicoes(url text,body jsonb);
create function net.http_post(url text,body jsonb,headers jsonb,timeout_milliseconds integer) returns bigint
language sql as 'insert into net.requisicoes values ($1,$2) returning 1::bigint';

create function public.trg_push_edicoes() returns trigger language plpgsql as 'begin return new; end';
create trigger push_edicoes after insert or update of inscricoes_abertas on public.edicoes
for each row execute function public.trg_push_edicoes();
