create table public.cn_chamados (
id uuid primary key default gen_random_uuid(),
autor_id uuid references auth.users(id) on delete set null default auth.uid(),
tipo text not null check(tipo in ('suporte','denuncia')),
assunto text not null check(char_length(trim(assunto)) between 3 and 150),
descricao text not null check(char_length(trim(descricao)) between 5 and 4000),
status text not null default 'aberto' check(status in ('aberto','em_analise','resolvido')),
criado_em timestamptz not null default now(),
atualizado_em timestamptz not null default now()
);
create table public.cn_incidentes (
id uuid primary key default gen_random_uuid(),
tipo text not null check(tipo in ('falha_critica','falha_pagamento','falha_reembolso')),
referencia text not null check(char_length(trim(referencia)) between 1 and 150),
descricao text not null check(char_length(trim(descricao)) between 5 and 2000),
status text not null default 'aberto' check(status in ('aberto','em_analise','resolvido')),
criado_em timestamptz not null default now(),
atualizado_em timestamptz not null default now()
);
create table public.cn_central_historico (
id bigint generated always as identity primary key,
origem text not null check(origem in ('chamado','incidente')),
registro_id uuid not null,
status_anterior text,
status_novo text not null,
autor_id uuid references auth.users(id) on delete set null,
criado_em timestamptz not null default now()
);
alter table public.cn_chamados enable row level security;
alter table public.cn_incidentes enable row level security;
alter table public.cn_central_historico enable row level security;
revoke all on public.cn_chamados,public.cn_incidentes,public.cn_central_historico from public,anon,authenticated;
grant select on public.cn_chamados,public.cn_incidentes,public.cn_central_historico to authenticated;
grant insert(tipo,assunto,descricao) on public.cn_chamados to authenticated;
grant update(status) on public.cn_chamados,public.cn_incidentes to authenticated;
grant select,insert,update on public.cn_incidentes to service_role;
create policy cn_chamado_read on public.cn_chamados for select to authenticated using(autor_id=auth.uid() or public.is_admin());
create policy cn_chamado_create on public.cn_chamados for insert to authenticated with check(autor_id=auth.uid() and status='aberto');
create policy cn_chamado_admin_update on public.cn_chamados for update to authenticated using(public.is_admin()) with check(public.is_admin());
create policy cn_incidente_admin_read on public.cn_incidentes for select to authenticated using(public.is_admin());
create policy cn_incidente_admin_update on public.cn_incidentes for update to authenticated using(public.is_admin()) with check(public.is_admin());
create policy cn_historico_admin_read on public.cn_central_historico for select to authenticated using(public.is_admin());
create function public.cn_central_auditar() returns trigger language plpgsql security definer set search_path='' as $$begin
if tg_op='INSERT' then insert into public.cn_central_historico(origem,registro_id,status_novo,autor_id) values(tg_argv[0],new.id,new.status,auth.uid());
elsif new.status is distinct from old.status then new.atualizado_em=now(); insert into public.cn_central_historico(origem,registro_id,status_anterior,status_novo,autor_id) values(tg_argv[0],new.id,old.status,new.status,auth.uid()); end if; return new;end$$;
revoke execute on function public.cn_central_auditar() from public,anon,authenticated;
create trigger cn_chamado_auditoria before insert or update on public.cn_chamados for each row execute function public.cn_central_auditar('chamado');
create trigger cn_incidente_auditoria before insert or update on public.cn_incidentes for each row execute function public.cn_central_auditar('incidente');
create index cn_chamados_autor on public.cn_chamados(autor_id,criado_em desc);
create index cn_historico_registro on public.cn_central_historico(origem,registro_id,criado_em desc);
