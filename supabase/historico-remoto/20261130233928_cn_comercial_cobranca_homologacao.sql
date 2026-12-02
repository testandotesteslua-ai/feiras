create table cn_comercial.pedidos (
  id uuid primary key default gen_random_uuid(),
  organizacao_id uuid not null references public.organizacoes(id),
  solicitado_por uuid not null,
  requisicao uuid not null,
  codigo text not null references cn_comercial.catalogo(codigo),
  modalidade text not null check (modalidade in ('mensal','avulso','pacote')),
  nome text not null,
  edicoes integer not null check (edicoes >= 0),
  capacidade integer not null check (capacidade >= 0),
  valor_centavos integer not null check (valor_centavos > 0),
  validade_meses integer not null check (validade_meses > 0),
  meio text not null check (meio in ('pix','cartao')),
  estado text not null default 'aberto' check (estado in ('aberto','pago','revisao')),
  criado_em timestamptz not null default now(),
  checkout_iniciado_em timestamptz,
  checkout_url text,
  pago_em timestamptz,
  unique (organizacao_id, requisicao)
);
alter table cn_comercial.pedidos enable row level security;
create index cn_pedidos_org_recencia on cn_comercial.pedidos (organizacao_id, criado_em desc);

create table cn_comercial.pagamentos (
  mp_id text primary key check (mp_id ~ '^[0-9]+$'),
  pedido_id uuid not null references cn_comercial.pedidos(id),
  estado text not null,
  valor_centavos integer not null,
  atualizado_em timestamptz not null,
  registrado_em timestamptz not null default now()
);
alter table cn_comercial.pagamentos enable row level security;
create index cn_pagamentos_pedido on cn_comercial.pagamentos (pedido_id);

create table cn_comercial.eventos_pagamento (
  mp_id text not null references cn_comercial.pagamentos(mp_id),
  atualizado_em timestamptz not null,
  estado text not null,
  recebido_em timestamptz not null default now(),
  primary key (mp_id, atualizado_em)
);
alter table cn_comercial.eventos_pagamento enable row level security;

create function cn_comercial.dona(p_org uuid)
returns boolean
language sql stable set search_path = ''
as $$
  select auth.uid() is not null and exists (
    select 1 from public.membros_organizacao m
    where m.organizacao_id = p_org and m.user_id = auth.uid() and m.papel = 'dona'
  )
$$;

create function public.cn_comercial_gestao(p_org uuid)
returns jsonb
language plpgsql stable security definer set search_path = ''
as $$
begin
  if not cn_comercial.dona(p_org) or not exists (
    select 1 from cn_comercial.homologacao where organizacao_id=p_org and visualizacao
  ) then raise exception 'Acesso restrito' using errcode = '42501'; end if;
  return jsonb_build_object(
    'compras_teste', coalesce((select compras_teste from cn_comercial.homologacao where organizacao_id = p_org), false),
    'saldos', (select jsonb_agg(to_jsonb(s)) from cn_comercial.saldos(p_org) s),
    'assinatura', (
      select jsonb_build_object('id',s.id,'estado',s.estado,'forma_pagamento',s.forma_pagamento,
        'cancelamento_solicitado_em',s.cancelamento_solicitado_em,
        'fim',(select max(c.fim) from cn_comercial.ciclos c where c.assinatura_id=s.id and c.pago_em is not null),
        'plano',(select c.plano_codigo from cn_comercial.ciclos c
          where c.assinatura_id=s.id and c.pago_em is not null and c.inicio <= now()
          order by c.inicio desc limit 1))
      from cn_comercial.assinaturas s where s.organizacao_id=p_org order by s.criado_em desc limit 1
    ),
    'fundador', (
      select jsonb_build_object('vaga',f.vaga,'concedido_em',f.concedido_em)
      from cn_comercial.fundadores f join cn_comercial.assinaturas s on s.id=f.assinatura_id
      where f.organizacao_id=p_org and f.perdido_em is null and s.estado in ('ativa','inadimplente')
        and (select max(c.fim) from cn_comercial.ciclos c where c.assinatura_id=s.id and c.pago_em is not null)
          + case when s.cancelamento_solicitado_em is null then interval '7 days' else interval '0' end > now()
    ),
    'pedidos', (select coalesce(jsonb_agg(to_jsonb(t) order by t.criado_em desc), '[]'::jsonb) from (
      select id,nome,estado,meio,valor_centavos,criado_em from cn_comercial.pedidos
      where organizacao_id=p_org order by criado_em desc limit 30
    ) t),
    'avisos_capacidade', (select coalesce(jsonb_agg(to_jsonb(t)), '[]'::jsonb) from (
      select e.id,e.titulo,sum(r.quantidade) reservado, sum(r.quantidade-cn_comercial.saldo_reserva(r.id)) utilizado
      from cn_comercial.reservas r join public.edicoes e on e.id=r.edicao_id
      where r.organizacao_id=p_org and r.tipo='expositor' and e.cancelada_em is null
        and coalesce(e.data_fim,e.data) >= (now() at time zone 'America/Sao_Paulo')::date
      group by e.id having sum(r.quantidade-cn_comercial.saldo_reserva(r.id)) * 100 >= sum(r.quantidade) * 80
    ) t)
  );
end
$$;

create function public.cn_comercial_cancelar(p_org uuid)
returns boolean
language plpgsql security definer set search_path = ''
as $$
begin
  if not cn_comercial.dona(p_org) then raise exception 'Acesso restrito' using errcode = '42501'; end if;
  if not exists (select 1 from cn_comercial.homologacao where organizacao_id=p_org and compras_teste) then
    raise exception 'Conta fora da homologação' using errcode = '42501';
  end if;
  perform 1 from public.organizacoes where id=p_org for no key update;
  update cn_comercial.assinaturas set cancelamento_solicitado_em=clock_timestamp(), renovacao_automatica=false
  where organizacao_id=p_org and estado in ('ativa','inadimplente')
    and cancelamento_solicitado_em is null and not renovacao_automatica;
  return found;
end
$$;

create function public.cn_comercial_novo_pedido(p_org uuid, p_codigo text, p_meio text, p_requisicao uuid)
returns jsonb
language plpgsql security definer set search_path = ''
as $$
declare
  v_produto cn_comercial.catalogo%rowtype;
  v_pedido cn_comercial.pedidos%rowtype;
begin
  if not cn_comercial.dona(p_org) or not exists (
    select 1 from cn_comercial.homologacao where organizacao_id=p_org and compras_teste
  ) then raise exception 'Acesso restrito à homologação' using errcode = '42501'; end if;
  if p_meio is null or p_meio not in ('pix','cartao') or p_requisicao is null then
    raise exception 'Dados de pedido inválidos' using errcode = '22023';
  end if;
  perform 1 from public.organizacoes where id=p_org for no key update;
  select * into v_pedido from cn_comercial.pedidos where organizacao_id=p_org and requisicao=p_requisicao;
  if found then
    if v_pedido.codigo is distinct from p_codigo or v_pedido.meio <> p_meio then
      raise exception 'Chave reutilizada com outra oferta' using errcode = '22023';
    end if;
    return jsonb_build_object('id',v_pedido.id,'valor_centavos',v_pedido.valor_centavos);
  end if;

  select * into v_produto from cn_comercial.catalogo where codigo=p_codigo and modalidade <> 'experimental';
  if not found then raise exception 'Oferta indisponível' using errcode = '22023'; end if;
  if v_produto.modalidade='mensal' then
    if exists (select 1 from cn_comercial.pedidos
        where organizacao_id=p_org and modalidade='mensal' and estado='aberto'
          and criado_em > clock_timestamp()-interval '45 minutes')
       or exists (select 1 from cn_comercial.ciclos
        where organizacao_id=p_org and pago_em is not null and inicio>clock_timestamp()) then
      raise exception 'Já existe renovação em aberto ou paga para o próximo ciclo' using errcode = '22023';
    end if;
  end if;

  insert into cn_comercial.pedidos(organizacao_id,solicitado_por,requisicao,codigo,modalidade,
    nome,edicoes,capacidade,valor_centavos,validade_meses,meio)
  values(p_org,auth.uid(),p_requisicao,v_produto.codigo,v_produto.modalidade,
    v_produto.nome,v_produto.edicoes,v_produto.capacidade,v_produto.lancamento_centavos,v_produto.validade_meses,p_meio)
  returning * into v_pedido;
  return jsonb_build_object('id',v_pedido.id,'valor_centavos',v_pedido.valor_centavos);
end
$$;

create function public.cn_comercial_checkout_teste(p_pedido uuid, p_url text default null)
returns jsonb
language plpgsql security definer set search_path = ''
as $$
declare
  v_p cn_comercial.pedidos%rowtype;
begin
  select p.* into v_p from cn_comercial.pedidos p join cn_comercial.homologacao h
    on h.organizacao_id=p.organizacao_id and h.compras_teste where p.id=p_pedido for update of p;
  if not found or v_p.estado <> 'aberto' or v_p.criado_em <= clock_timestamp()-interval '30 minutes' then
    raise exception 'Pedido de homologação indisponível' using errcode = '22023';
  end if;
  if v_p.checkout_url is not null then return jsonb_build_object('url',v_p.checkout_url); end if;
  if p_url is not null then
    if v_p.checkout_iniciado_em is null then raise exception 'Checkout ainda não iniciado' using errcode = '22023'; end if;
    update cn_comercial.pedidos set checkout_url=p_url where id=p_pedido;
    return jsonb_build_object('url',p_url);
  end if;
  if v_p.checkout_iniciado_em is not null then return jsonb_build_object('revisao',true); end if;
  update cn_comercial.pedidos set checkout_iniciado_em=clock_timestamp() where id=p_pedido;
  return jsonb_build_object('nome',v_p.nome,'valor_centavos',v_p.valor_centavos,'meio',v_p.meio,
    'expira_em',v_p.criado_em+interval '30 minutes');
end
$$;

create function public.cn_comercial_liquidar_teste(
  p_pedido uuid, p_pagamento text, p_estado text, p_valor integer, p_atualizado timestamptz, p_meio text
) returns text
language plpgsql security definer set search_path = '' set timezone = 'America/Sao_Paulo'
as $$
declare
  v_p cn_comercial.pedidos%rowtype;
  v_a cn_comercial.assinaturas%rowtype;
  v_ciclo uuid;
  v_inicio timestamptz;
  v_fim timestamptz;
  v_agora timestamptz := clock_timestamp();
  v_linha integer;
begin
  select * into v_p from cn_comercial.pedidos where id=p_pedido;
  if not found or v_p.checkout_iniciado_em is null then return 'desconhecido'; end if;
  perform 1 from public.organizacoes where id=v_p.organizacao_id for no key update;
  select * into strict v_p from cn_comercial.pedidos where id=p_pedido for update;
  if v_p.valor_centavos is distinct from p_valor or v_p.meio is distinct from p_meio or p_estado is null or p_atualizado is null then return 'divergente'; end if;
  insert into cn_comercial.pagamentos as m (mp_id,pedido_id,estado,valor_centavos,atualizado_em)
  values (p_pagamento,p_pedido,p_estado,p_valor,p_atualizado)
  on conflict (mp_id) do update set estado=excluded.estado,atualizado_em=excluded.atualizado_em
  where m.pedido_id=excluded.pedido_id and m.atualizado_em<excluded.atualizado_em;
  get diagnostics v_linha = row_count;
  if v_linha=0 then return 'duplicado_ou_desatualizado'; end if;
  insert into cn_comercial.eventos_pagamento(mp_id,estado,atualizado_em)
  values(p_pagamento,p_estado,p_atualizado);
  if p_estado in ('refunded','charged_back','in_mediation') then
    update cn_comercial.pedidos set estado='revisao' where id=p_pedido;
    return 'revisao';
  end if;
  if p_estado <> 'approved' then return 'aguardando'; end if;
  if v_p.pago_em is not null then
    if not exists (
      select 1 from cn_comercial.lotes_creditos where organizacao_id=v_p.organizacao_id
        and chave_origem='mp-teste:' || p_pagamento
    ) then update cn_comercial.pedidos set estado='revisao' where id=p_pedido; end if;
    return 'ja_pago';
  end if;
  if v_p.estado <> 'aberto' or p_atualizado > v_p.criado_em + interval '45 minutes' then
    update cn_comercial.pedidos set estado='revisao' where id=p_pedido;
    return 'revisao';
  end if;

  v_inicio := v_agora;
  if v_p.modalidade='mensal' then
    select * into v_a from cn_comercial.assinaturas where organizacao_id=v_p.organizacao_id
      and estado in ('ativa','inadimplente','pendente') for update;
    if found then
      select greatest(v_inicio,max(fim)) into v_inicio from cn_comercial.ciclos
        where assinatura_id=v_a.id and pago_em is not null;
      if v_inicio > v_agora + interval '1 month' then
        update cn_comercial.pedidos set estado='revisao' where id=p_pedido;
        return 'revisao';
      end if;
      if (v_a.cancelamento_solicitado_em is not null and v_a.cancelamento_solicitado_em > v_p.criado_em)
         or v_a.renovacao_automatica then
        update cn_comercial.pedidos set estado='revisao' where id=p_pedido;
        return 'revisao';
      end if;
      if exists(select 1 from cn_comercial.ciclos where assinatura_id=v_a.id and pago_em is not null)
         and not exists(select 1 from cn_comercial.ciclos where assinatura_id=v_a.id and pago_em is not null
          and fim+case when v_a.cancelamento_solicitado_em is null then interval '7 days' else interval '0' end > v_agora) then
        update cn_comercial.assinaturas set estado='encerrada' where id=v_a.id;
        update cn_comercial.fundadores set perdido_em=v_agora where assinatura_id=v_a.id and perdido_em is null;
        v_a.id := null;
      end if;
    end if;
    if v_a.id is null then
      insert into cn_comercial.assinaturas(organizacao_id,estado,forma_pagamento)
      values(v_p.organizacao_id,'ativa',v_p.meio) returning * into v_a;
    else
      update cn_comercial.assinaturas set estado='ativa',forma_pagamento=v_p.meio,cancelamento_solicitado_em=null
      where id=v_a.id;
    end if;
    v_fim := v_inicio + make_interval(months => v_p.validade_meses);
    insert into cn_comercial.ciclos (assinatura_id,organizacao_id,plano_codigo,edicoes,capacidade,
      preco_centavos,inicio,fim,pago_em,referencia_pagamento)
    values (v_a.id,v_p.organizacao_id,v_p.codigo,v_p.edicoes,v_p.capacidade,
      v_p.valor_centavos,v_inicio,v_fim,v_agora,'mp-teste:' || p_pagamento)
    returning id into v_ciclo;
    perform cn_comercial.conceder_fundador(v_a.id);
  else
    v_fim := v_inicio + make_interval(months => v_p.validade_meses);
  end if;

  insert into cn_comercial.lotes_creditos (organizacao_id,ciclo_id,origem,tipo,quantidade,emitido_em,expira_em,chave_origem)
  select v_p.organizacao_id,v_ciclo,v_p.modalidade,v.tipo,v.quantidade,v_inicio,v_fim,'mp-teste:' || p_pagamento
  from (values ('edicao',v_p.edicoes),('expositor',v_p.capacidade)) v(tipo,quantidade) where v.quantidade>0;
  update cn_comercial.pedidos set estado='pago',pago_em=v_agora where id=p_pedido;
  return 'pago';
end
$$;

create function public.cn_comercial_financeiro()
returns jsonb
language plpgsql stable security definer set search_path = ''
as $$
begin
  if auth.uid() is null or not public.is_admin() then raise exception 'Acesso restrito' using errcode = '42501'; end if;
  return jsonb_build_object(
    'receita_teste_centavos',(select coalesce(sum(valor_centavos),0) from cn_comercial.pedidos where estado='pago'),
    'pedidos_em_revisao',(select count(*) from cn_comercial.pedidos where estado='revisao'),
    'vagas_fundador_usadas',(select count(*) from cn_comercial.fundadores),
    'assinaturas_com_ciclo_vigente',(select count(distinct assinatura_id) from cn_comercial.ciclos
      where pago_em is not null and inicio<=now() and fim>now()),
    'pedidos',(select coalesce(jsonb_agg(to_jsonb(t) order by t.criado_em desc),'[]'::jsonb) from (
      select p.id,o.nome organizacao,p.nome oferta,p.meio,p.estado,p.valor_centavos,p.criado_em,
        (select count(*) from cn_comercial.pagamentos m where m.pedido_id=p.id) registros_provedor
      from cn_comercial.pedidos p join public.organizacoes o on o.id=p.organizacao_id
      order by p.criado_em desc limit 50
    ) t)
  );
end
$$;

revoke all on cn_comercial.homologacao, cn_comercial.pedidos, cn_comercial.pagamentos, cn_comercial.eventos_pagamento
  from public, anon, authenticated, service_role;
revoke all on function cn_comercial.dona(uuid) from public, anon, authenticated, service_role;
revoke all on function public.cn_comercial_gestao(uuid), public.cn_comercial_cancelar(uuid),
  public.cn_comercial_financeiro(), public.cn_comercial_novo_pedido(uuid,text,text,uuid),
  public.cn_comercial_checkout_teste(uuid,text), public.cn_comercial_liquidar_teste(uuid,text,text,integer,timestamptz,text)
  from public, anon, authenticated, service_role;
grant execute on function public.cn_comercial_gestao(uuid), public.cn_comercial_cancelar(uuid),
  public.cn_comercial_financeiro(), public.cn_comercial_novo_pedido(uuid,text,text,uuid) to authenticated;
grant execute on function public.cn_comercial_checkout_teste(uuid,text),
  public.cn_comercial_liquidar_teste(uuid,text,text,integer,timestamptz,text) to service_role;
