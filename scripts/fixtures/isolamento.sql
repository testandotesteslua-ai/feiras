-- Banco sintético descartável. Reproduz apenas o subconjunto de RLS usado pela suíte.
create role anon;
create role authenticated;
create schema auth;
create function auth.uid() returns uuid language sql stable as $$
  select nullif(current_setting('request.jwt.claim.sub', true), '')::uuid
$$;
grant usage on schema auth to anon, authenticated;
create table public.organizacoes(id uuid primary key, status text not null);
create table public.perfis(id uuid primary key, eh_admin boolean not null);
create table public.membros_organizacao(
  organizacao_id uuid, user_id uuid, papel text, primary key (organizacao_id,user_id)
);
create table public.edicoes(id uuid primary key, organizacao_id uuid not null);
create table public.inscricoes(
  id uuid primary key, edicao_id uuid not null, dono uuid not null,
  pago boolean default false, pago_sinal boolean default false, isento boolean default false,
  valor_pago numeric, cancel_valor numeric, credito_destino uuid, reembolsado_em timestamptz, credito_usado numeric
);
create table public.montagem(
  id integer generated always as identity primary key,
  inscricao_id uuid references public.inscricoes(id), mesas integer
);
create table public.ia_usos(user_id uuid, organizacao_id uuid, criado_em timestamptz default now());

create function public.is_admin() returns boolean language sql stable security definer set search_path='' as $$
  select exists(select 1 from public.perfis where id=auth.uid() and eh_admin);
$$;
create function public.is_membro(p_org uuid) returns boolean language sql stable security definer set search_path='' as $$
  select auth.uid() is not null and (public.is_admin() or exists(
    select 1 from public.membros_organizacao where organizacao_id=p_org and user_id=auth.uid()));
$$;
create function public.org_da_inscricao(p_inscricao uuid) returns uuid language sql stable security definer set search_path='' as $$
  select e.organizacao_id from public.inscricoes i join public.edicoes e on e.id=i.edicao_id where i.id=p_inscricao;
$$;
create function public.org_da_edicao(p_edicao uuid) returns uuid language sql stable security definer set search_path='' as $$
  select organizacao_id from public.edicoes where id=p_edicao;
$$;
create function public.org_ativa(p_org uuid) returns boolean language sql stable security definer set search_path='' as $$
  select exists(select 1 from public.organizacoes where id=p_org and status='ativa');
$$;

alter table public.edicoes enable row level security;
alter table public.inscricoes enable row level security;
alter table public.montagem enable row level security;
grant select on public.edicoes to anon,authenticated;
grant select, insert, update, delete on public.inscricoes,public.montagem to authenticated;
create policy "edicoes: leitura" on public.edicoes for select to anon,authenticated
  using (public.org_ativa(organizacao_id) or public.is_membro(organizacao_id));
create policy "inscricoes: ver" on public.inscricoes for select to authenticated
  using (dono=(select auth.uid()) or public.is_membro(public.org_da_edicao(edicao_id)));
create policy "inscricoes: equipe gerencia" on public.inscricoes for all to authenticated
  using (public.is_membro(public.org_da_edicao(edicao_id))) with check (public.is_membro(public.org_da_edicao(edicao_id)));
create policy "montagem: dono ou equipe" on public.montagem for all to authenticated
  using (public.is_membro(public.org_da_inscricao(inscricao_id)) or exists(
    select 1 from public.inscricoes i where i.id=montagem.inscricao_id and i.dono=(select auth.uid())))
  with check (public.is_membro(public.org_da_inscricao(inscricao_id)) or exists(
    select 1 from public.inscricoes i where i.id=montagem.inscricao_id and i.dono=(select auth.uid())));
