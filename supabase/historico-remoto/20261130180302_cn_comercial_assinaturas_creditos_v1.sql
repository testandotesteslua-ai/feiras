create table cn_comercial.assinaturas (
 id uuid primary key default gen_random_uuid(),
 organizacao_id uuid not null references public.organizacoes(id) on delete restrict,
 estado text not null default 'pendente' check(estado in ('pendente','ativa','inadimplente','cancelada','encerrada')),
 forma_pagamento text not null check(forma_pagamento in ('pix','cartao')),
 renovacao_automatica boolean not null default false,
 criado_em timestamptz not null default now(),
 cancelamento_solicitado_em timestamptz,
 check(not renovacao_automatica or forma_pagamento='cartao'),
 unique(id,organizacao_id)
);
create unique index cn_assinatura_aberta on cn_comercial.assinaturas(organizacao_id) where estado in ('pendente','ativa','inadimplente');
create table cn_comercial.ciclos (
 id uuid primary key default gen_random_uuid(),
 assinatura_id uuid not null,
 organizacao_id uuid not null,
 plano_codigo text references cn_comercial.catalogo(codigo),
 edicoes integer not null check(edicoes>0),
 capacidade integer not null check(capacidade>0),
 preco_centavos integer not null check(preco_centavos>=0),
 inicio timestamptz not null,
 fim timestamptz not null,
 pago_em timestamptz,
 referencia_pagamento text unique,
 check(fim>inicio),
 check((pago_em is null)=(referencia_pagamento is null)),
 foreign key(assinatura_id,organizacao_id) references cn_comercial.assinaturas(id,organizacao_id),
 unique(assinatura_id,inicio),unique(id,organizacao_id)
);
create table cn_comercial.lotes_creditos (
 id uuid primary key default gen_random_uuid(),
 organizacao_id uuid not null references public.organizacoes(id) on delete restrict,
 ciclo_id uuid,
 origem text not null check(origem in ('mensal','avulso','pacote','experimental')),
 tipo text not null check(tipo in ('edicao','expositor')),
 quantidade integer not null check(quantidade>0),
 emitido_em timestamptz not null default now(),
 expira_em timestamptz,
 chave_origem text not null,
 check((origem='mensal')=(ciclo_id is not null)),
 check((origem='experimental')=(expira_em is null)),
 check(expira_em is null or expira_em>emitido_em),
 foreign key(ciclo_id,organizacao_id) references cn_comercial.ciclos(id,organizacao_id),
 unique(organizacao_id,chave_origem,tipo),unique(id,organizacao_id,tipo)
);
create unique index cn_experimental_unico on cn_comercial.lotes_creditos(organizacao_id,tipo) where origem='experimental';
create unique index cn_lote_mensal_unico on cn_comercial.lotes_creditos(ciclo_id,tipo) where origem='mensal';
create index cn_lotes_org_validade on cn_comercial.lotes_creditos(organizacao_id,tipo,expira_em);
alter table cn_comercial.assinaturas enable row level security;
alter table cn_comercial.ciclos enable row level security;
alter table cn_comercial.lotes_creditos enable row level security;
revoke all on all tables in schema cn_comercial from public,anon,authenticated;
comment on table cn_comercial.ciclos is 'Snapshot comercial do ciclo; plano_codigo nulo representa plano personalizado. Sem cobrança automática nesta etapa.';
comment on table cn_comercial.lotes_creditos is 'Lotes de créditos por origem e validade; consumo e reservas serão registrados separadamente.';
