alter table public.inscricoes
  add constraint inscricoes_status_check check (status in ('recebida','confirmada','encerrada')),
  add column comprovante_novo boolean default false,
  add column cancel_valor numeric,
  add column cancel_escolha text,
  add column cancel_escolhido_em timestamptz,
  add column cancel_pix text,
  add column cancel_titular text,
  add column reembolsado_em timestamptz,
  add column credito_destino uuid;
alter table public.edicoes add column cancel_modo text, add column cancel_prazo date;
alter table public.membros_organizacao add column pode_financas boolean default false;
create table public.feedbacks(inscricao_id uuid);
create table public.reembolso_controle(
  inscricao_id uuid primary key references public.inscricoes,
  status text not null default 'pendente',
  atualizado_em timestamptz not null default now(),
  atualizado_por uuid,
  confirmado_provedor_em timestamptz,
  provedor_referencia text,
  check (status <> 'confirmado_provedor' or (confirmado_provedor_em is not null and nullif(provedor_referencia,'') is not null))
);
create schema cn_notificacoes;
create table cn_notificacoes.fila(chave text unique, evento jsonb);
create function cn_notificacoes.enfileirar(jsonb,text) returns void
language sql as 'insert into cn_notificacoes.fila values ($2,$1) on conflict do nothing';
create function public.org_da_inscricao(uuid) returns uuid
language sql security definer as 'select public.org_da_edicao(edition.edicao_id) from public.inscricoes edition where id=$1';
create function public.cn_financeiro_pode(uuid) returns boolean
language sql security definer as 'select exists(select 1 from public.membros_organizacao
 where organizacao_id=$1 and user_id=auth.uid() and (papel=''dona'' or pode_financas))';
create function public.preco_cheio(public.inscricoes) returns numeric language sql stable as
 'select coalesce(($1).valor_combinado,e.preco_2m,0) from public.edicoes e where e.id=($1).edicao_id';
create function public.valor_recebido(public.inscricoes) returns numeric language sql stable as
 'select case when ($1).isento then 0 when ($1).pago then greatest(public.preco_cheio($1),coalesce(($1).valor_pago,0))
 when ($1).pago_sinal then coalesce(($1).valor_pago,round(public.preco_cheio($1)/2,2))
 else coalesce(($1).valor_pago,0) end';
