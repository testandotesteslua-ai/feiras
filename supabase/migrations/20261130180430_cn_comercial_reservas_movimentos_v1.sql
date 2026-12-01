create table cn_comercial.reservas (
 id uuid primary key default gen_random_uuid(),
 lote_id uuid not null, organizacao_id uuid not null,
 tipo text not null check(tipo in ('edicao','expositor')),
 edicao_id uuid not null references public.edicoes(id) on delete restrict,
 quantidade integer not null check(quantidade>0),
 criado_em timestamptz not null default now(),
 foreign key(lote_id,organizacao_id,tipo) references cn_comercial.lotes_creditos(id,organizacao_id,tipo),
 unique(lote_id,edicao_id), unique(id,organizacao_id)
);
create table cn_comercial.movimentos (
 id uuid primary key default gen_random_uuid(),
 reserva_id uuid not null, organizacao_id uuid not null,
 operacao text not null check(operacao in ('consumo','devolucao','liberacao','encerramento')),
 quantidade integer not null check(quantidade>0),
 chave text not null,
 criado_em timestamptz not null default now(),
 foreign key(reserva_id,organizacao_id) references cn_comercial.reservas(id,organizacao_id),
 unique(organizacao_id,chave)
);
create index cn_reservas_edicao on cn_comercial.reservas(edicao_id);
create index cn_movimentos_reserva on cn_comercial.movimentos(reserva_id);
alter table cn_comercial.reservas enable row level security;
alter table cn_comercial.movimentos enable row level security;
revoke all on all tables in schema cn_comercial from public,anon,authenticated;
comment on table cn_comercial.reservas is 'Estrutura interna de reserva por lote e edição. Não ativar antes de validar motor transacional e autorização.';
comment on table cn_comercial.movimentos is 'Histórico interno; chave idempotente por organização. Operações ainda não conectadas à aplicação.';
