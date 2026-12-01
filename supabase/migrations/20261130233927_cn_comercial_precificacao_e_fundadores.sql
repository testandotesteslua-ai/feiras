-- A homologação é opt-in por organização. A configuração inicial tem zero participantes.
create table cn_comercial.homologacao (
  organizacao_id uuid primary key references public.organizacoes(id),
  visualizacao boolean not null default false,
  compras_teste boolean not null default false,
  check (not compras_teste or visualizacao)
);
alter table cn_comercial.homologacao enable row level security;

-- Configuração interna de preços. A linha inicial só habilita a simulação.
create table cn_comercial.precificacao (
  id boolean primary key default true check (id),
  versao integer not null default 1 check (versao > 0),
  edicao_centavos integer not null default 1990 check (edicao_centavos > 0),
  capacidade_centavos integer not null default 20 check (capacidade_centavos > 0),
  primeira_faixa integer not null default 2990 check (primeira_faixa > 0),
  segunda_faixa integer not null default 11960 check (segunda_faixa > primeira_faixa),
  segundo_desconto integer not null default 33 check (segundo_desconto between 0 and 99),
  terceiro_desconto integer not null default 50 check (terceiro_desconto between segundo_desconto and 99)
);
insert into cn_comercial.precificacao default values;
alter table cn_comercial.precificacao enable row level security;

create table cn_comercial.fundadores (
  vaga integer primary key check (vaga between 1 and 15),
  organizacao_id uuid not null unique,
  assinatura_id uuid not null,
  concedido_em timestamptz not null default now(),
  perdido_em timestamptz,
  foreign key (assinatura_id, organizacao_id) references cn_comercial.assinaturas (id, organizacao_id)
);
alter table cn_comercial.fundadores enable row level security;

create function cn_comercial.preco_personalizado(p_edicoes integer, p_capacidade integer)
returns integer
language plpgsql stable set search_path = ''
as $$
declare
  v_config cn_comercial.precificacao%rowtype;
  v_base numeric;
  v_exato integer;
begin
  if p_edicoes is null or p_edicoes not between 1 and 20
     or p_capacidade is null or p_capacidade not between 25 and 1000 or p_capacidade % 25 <> 0 then
    raise exception 'Personalização fora da grade' using errcode = '22023';
  end if;

  select lancamento_centavos into v_exato from cn_comercial.catalogo
  where modalidade = 'mensal' and edicoes = p_edicoes and capacidade = p_capacidade
  order by lancamento_centavos, codigo limit 1;
  if found then return v_exato; end if;

  select * into strict v_config from cn_comercial.precificacao;
  v_base := p_edicoes::numeric * v_config.edicao_centavos + p_capacidade::numeric * v_config.capacidade_centavos;
  return round(least(v_base, v_config.primeira_faixa)
    + greatest(least(v_base, v_config.segunda_faixa) - v_config.primeira_faixa, 0) * (100 - v_config.segundo_desconto) / 100
    + greatest(v_base - v_config.segunda_faixa, 0) * (100 - v_config.terceiro_desconto) / 100)::integer;
end
$$;

create function cn_comercial.conceder_fundador(p_assinatura uuid)
returns integer
language plpgsql set search_path = ''
as $$
declare
  v_org uuid;
  v_vaga integer;
begin
  select s.organizacao_id into v_org from cn_comercial.assinaturas s
    where s.id = p_assinatura and s.estado = 'ativa' and exists (
      select 1 from cn_comercial.ciclos c where c.assinatura_id = s.id and c.pago_em is not null
    );
  if not found then return null; end if;
  -- Serializa as atribuições entre organizações sem reutilizar vagas históricas.
  perform 1 from cn_comercial.precificacao where id for no key update;
  select vaga into v_vaga from cn_comercial.fundadores
    where organizacao_id = v_org and assinatura_id = p_assinatura and perdido_em is null;
  if found then return v_vaga; end if;
  if exists (select 1 from cn_comercial.fundadores where organizacao_id = v_org) then return null; end if;

  select min(vaga) into v_vaga from generate_series(1, 15) v(vaga)
    where not exists (select 1 from cn_comercial.fundadores f where f.vaga = v.vaga);
  if v_vaga is null then return null; end if;
  insert into cn_comercial.fundadores(vaga, organizacao_id, assinatura_id)
  values (v_vaga, v_org, p_assinatura);
  return v_vaga;
end
$$;

create function public.cn_comercial_catalogo()
returns jsonb
language sql stable security definer set search_path = ''
as $$
  select case when auth.uid() is not null and exists (
    select 1 from public.membros_organizacao m join cn_comercial.homologacao h on h.organizacao_id=m.organizacao_id
    where m.user_id = auth.uid() and m.papel = 'dona' and h.visualizacao
  ) then jsonb_build_object(
    'ofertas', coalesce((select jsonb_agg(to_jsonb(c) order by c.modalidade, c.edicoes, c.capacidade)
      from cn_comercial.catalogo c), '[]'::jsonb),
    'versao_precificacao', (select versao from cn_comercial.precificacao)
  ) end
$$;

create function public.cn_comercial_simular(p_edicoes integer, p_capacidade integer)
returns jsonb
language plpgsql stable security definer set search_path = ''
as $$
declare
  v_preco integer;
  v_melhor cn_comercial.catalogo%rowtype;
begin
  if auth.uid() is null or not exists (
    select 1 from public.membros_organizacao m join cn_comercial.homologacao h on h.organizacao_id=m.organizacao_id
    where m.user_id = auth.uid() and m.papel = 'dona' and h.visualizacao
  ) then raise exception 'Acesso restrito' using errcode = '42501'; end if;
  v_preco := cn_comercial.preco_personalizado(p_edicoes, p_capacidade);
  select * into v_melhor from cn_comercial.catalogo
  where modalidade = 'mensal' and edicoes >= p_edicoes and capacidade >= p_capacidade
    and lancamento_centavos <= v_preco
  order by lancamento_centavos, edicoes, capacidade, codigo limit 1;

  return jsonb_build_object('preco_centavos', v_preco, 'alternativa', to_jsonb(v_melhor));
end
$$;

revoke all on cn_comercial.precificacao, cn_comercial.fundadores from public, anon, authenticated, service_role;
revoke all on function cn_comercial.preco_personalizado(integer,integer), cn_comercial.conceder_fundador(uuid)
  from public, anon, authenticated, service_role;
revoke all on function public.cn_comercial_catalogo(), public.cn_comercial_simular(integer,integer)
  from public, anon, authenticated, service_role;
grant execute on function public.cn_comercial_catalogo(), public.cn_comercial_simular(integer,integer) to authenticated;

create function public.cn_comercial_acesso()
returns jsonb
language sql stable security definer set search_path = ''
as $$
  select jsonb_build_object(
    'admin', auth.uid() is not null and public.is_admin(),
    'organizacoes', coalesce((
      select jsonb_agg(jsonb_build_object('id',o.id,'nome',o.nome) order by o.nome)
      from public.membros_organizacao m join cn_comercial.homologacao h on h.organizacao_id=m.organizacao_id
      join public.organizacoes o on o.id=m.organizacao_id
      where m.user_id=auth.uid() and m.papel='dona' and h.visualizacao
    ), '[]'::jsonb)
  )
$$;
revoke all on function public.cn_comercial_acesso() from public, anon, authenticated, service_role;
grant execute on function public.cn_comercial_acesso() to authenticated;
