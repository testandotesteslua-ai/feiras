create role anon;
create role authenticated;
create role service_role;
create schema auth;
create function auth.uid() returns uuid language sql stable as $$
  select coalesce(nullif(current_setting('request.jwt.claim.sub', true), ''),
    nullif(current_setting('request.jwt.claims', true), '')::jsonb ->> 'sub')::uuid;
$$;
grant usage on schema auth to anon, authenticated;

create table public.organizacoes (id uuid primary key, status text not null, nome text default 'Organização de teste');
create table public.membros_organizacao (
  organizacao_id uuid references public.organizacoes,
  user_id uuid not null,
  papel text not null,
  pode_editar_dados boolean default false,
  primary key (organizacao_id, user_id)
);
create table public.edicoes (
  id uuid primary key default gen_random_uuid(),
  organizacao_id uuid not null references public.organizacoes,
  titulo text not null default 'Edição de teste',
  data date not null,
  data_fim date,
  inscricoes_abertas boolean default false,
  abre_inscricoes_em timestamptz,
  cancelada_em timestamptz,
  total_espacos integer
);
create table public.inscricoes (
  id uuid primary key default gen_random_uuid(),
  edicao_id uuid not null references public.edicoes,
  dono uuid not null,
  status text not null default 'recebida'
);
create table public.pre_inscricoes (id uuid primary key, edicao_id uuid references public.edicoes);
create table public.decisoes (
  inscricao_id uuid primary key references public.inscricoes on delete cascade,
  decisao text not null,
  atualizado_em timestamptz default now()
);

create function public.is_admin() returns boolean language sql stable set search_path = '' as
  'select coalesce(auth.uid() = ''00000000-0000-4000-8000-000000000099'',false)';
create function public.is_membro(p_org uuid) returns boolean language sql stable security definer set search_path = '' as $$
  select auth.uid() is not null and (
    exists (select 1 from public.membros_organizacao where organizacao_id = p_org and user_id = auth.uid())
    or public.is_admin());
$$;
create function public.equipe_pode(p_org uuid, p_permissao text) returns boolean
language sql stable security definer set search_path = '' as $$
  select auth.uid() is not null and p_permissao = 'editar_dados' and (
    public.is_admin() or exists (
      select 1 from public.membros_organizacao
      where organizacao_id = p_org and user_id = auth.uid()
        and (papel = 'dona' or (papel = 'equipe' and pode_editar_dados))
    )
  );
$$;
create function public.org_ativa(p_org uuid) returns boolean language sql stable security definer set search_path = '' as
  'select exists (select 1 from public.organizacoes where id = p_org and status = ''ativa'')';
create function public.org_da_edicao(p_edicao uuid) returns uuid language sql stable security definer set search_path = '' as
  'select organizacao_id from public.edicoes where id = p_edicao';

alter table public.edicoes enable row level security;
alter table public.inscricoes enable row level security;
create policy ver_edicoes on public.edicoes for select using (org_ativa(organizacao_id) or is_membro(organizacao_id));
create policy gerenciar_edicoes on public.edicoes for all to authenticated using (is_membro(organizacao_id));
create policy editar_edicoes on public.edicoes as restrictive for update to authenticated
  using (equipe_pode(organizacao_id, 'editar_dados'));
create policy criar_edicoes on public.edicoes as restrictive for insert to authenticated
  with check (equipe_pode(organizacao_id, 'editar_dados'));
create policy ver_inscricoes on public.inscricoes for select to authenticated
  using (dono = auth.uid() or is_membro(org_da_edicao(edicao_id)));
create policy gerenciar_inscricoes on public.inscricoes for all to authenticated using (is_membro(org_da_edicao(edicao_id)));
create policy editar_inscricoes on public.inscricoes as restrictive for update to authenticated
  using (equipe_pode(org_da_edicao(edicao_id), 'editar_dados'));
create policy criar_inscricoes on public.inscricoes as restrictive for insert to authenticated
  with check (equipe_pode(org_da_edicao(edicao_id), 'editar_dados'));
grant select on public.edicoes to anon;
grant select, insert, update, delete on public.edicoes, public.inscricoes to authenticated;
grant select, insert, update, delete on public.decisoes to authenticated;

-- Representa o fluxo existente, que verifica o dono e apaga a inscrição.
create function public.sair_da_edicao(p_inscricao uuid) returns void
language sql security definer set search_path = '' as
  'delete from public.inscricoes where id = p_inscricao and dono = auth.uid()';

-- O cron real é fornecido pelo Supabase. No teste agenda-se sem instalar uma extensão externa.
create schema cron;
create table cron.job (jobname text primary key, schedule text, command text);
create function cron.schedule(p_nome text, p_intervalo text, p_comando text)
returns bigint language sql as 'insert into cron.job values ($1, $2, $3) returning 1::bigint';

-- Estruturas de vagas usadas pelos testes da Etapa 04.
create table public.mapas (id uuid primary key, areas jsonb not null default '[]');
create table public.mapa_vagas (
  id uuid primary key, mapa_id uuid not null references public.mapas, tamanho text, so_2m boolean default false
);
create table public.segmentos (slug text primary key, sem_metragem boolean default false);
create table public.marcas (id uuid primary key, nome text, dono uuid, segmento text references public.segmentos);
create table public.edicao_cotas (
  edicao_id uuid references public.edicoes, segmento text, limite integer not null, primary key(edicao_id,segmento)
);
create table public.edicao_vagas_bloqueadas (
  edicao_id uuid references public.edicoes, vaga_id uuid references public.mapa_vagas, primary key(edicao_id,vaga_id)
);
create table public.vagas_ocupadas (
  edicao_id uuid references public.edicoes, vaga_id uuid references public.mapa_vagas, marca_nome text, tamanho text,
  primary key(edicao_id,vaga_id)
);
alter table public.edicoes
  add column mapa_id uuid references public.mapas, add column prazo_escolha_vaga timestamptz,
  add column permite_dia_unico boolean, add column dia_unico_liberado date, add column vagas_dia_unico integer,
  add column max_3m integer, add column gratuita boolean, add column preco_2m numeric, add column preco_3m numeric,
  add column preco_unico numeric, add column preco_dia numeric;
alter table public.inscricoes
  add column marca_id uuid references public.marcas, add column tamanho text default '2m',
  add column categoria text, add column dia_unico date, add column dias_combinados date[],
  add column divide_com uuid references public.inscricoes on delete set null,
  add column vaga_id uuid references public.mapa_vagas on delete set null,
  add column criado_em timestamptz default now(), add column pago boolean default false,
  add column pago_sinal boolean default false, add column isento boolean default false,
  add column valor_pago numeric, add column valor_combinado numeric, add column credito_usado numeric,
  add column comprovante_path text, add column comprovante_em timestamptz, add column ordem_pagamento integer,
  add column ciente_curadoria boolean,
  add unique(edicao_id,marca_id), add unique(edicao_id,vaga_id), add unique(id,edicao_id);
alter table public.pre_inscricoes
  add column nome text, add column inscricao_id uuid, add column tamanho text, add column dia_unico date,
  add column pago boolean default false, add column pago_sinal boolean default false, add column valor_pago numeric,
  add column comprovante_path text, add column ordem_pagamento integer, add column criado_em timestamptz default now(),
  add foreign key(inscricao_id,edicao_id) references public.inscricoes(id,edicao_id) on delete set null(inscricao_id);
create table public.mp_checkout_inscricoes (
  referencia uuid primary key, inscricao_id uuid references public.inscricoes,
  organizacao_id uuid references public.organizacoes, preferencia_id text, vendedor_id text, total_centavos integer,
  situacao text, pagamento_id text, aprovado_em timestamptz, reversao_status text, reversao_em timestamptz,
  duplicado_id text
);
create function public.norm_nome(text) returns text language sql immutable as 'select lower(btrim($1))';
create function public.checar_limite_tamanho() returns trigger language plpgsql as 'begin return new; end';
create trigger trg_limite_tamanho
before insert or update of status,tamanho on public.inscricoes
for each row execute function public.checar_limite_tamanho();

grant insert,update,delete on public.edicao_cotas,public.edicao_vagas_bloqueadas to authenticated;
alter table public.organizacoes add column categorias text[];
alter table public.edicoes add column perguntas jsonb;
alter table public.marcas add column logo_url text;
alter table public.inscricoes add column produtos text, add column estrutura text, add column respostas jsonb;
create function public.feedback_pendente(uuid) returns table(titulo text,data date)
language sql stable as 'select null::text,null::date where false';
