-- Motor privado para homologação. Nenhum gatilho, cron ou RPC público é instalado.
create index cn_reservas_org_edicao on cn_comercial.reservas (organizacao_id, edicao_id, tipo);

create function cn_comercial.saldo_lote(p_lote uuid)
returns bigint
language sql stable set search_path = ''
as $$
  select l.quantidade - coalesce((
    select sum(r.quantidade - coalesce((
      select sum(m.quantidade) from cn_comercial.movimentos m
      where m.reserva_id = r.id and m.operacao = 'liberacao'
    ), 0))
    from cn_comercial.reservas r where r.lote_id = l.id
  ), 0)
  from cn_comercial.lotes_creditos l where l.id = p_lote
$$;

create function cn_comercial.saldo_reserva(p_reserva uuid)
returns bigint
language sql stable set search_path = ''
as $$
  select r.quantidade - coalesce((
    select sum(case when m.operacao = 'devolucao' then -m.quantidade else m.quantidade end)
    from cn_comercial.movimentos m where m.reserva_id = r.id and m.operacao <> 'encerramento'
      and (r.tipo <> 'edicao' or m.operacao <> 'liberacao')
  ), 0)
  from cn_comercial.reservas r where r.id = p_reserva
$$;

create function cn_comercial.alocar(
  p_org uuid, p_edicao uuid, p_tipo text, p_quantidade integer, p_experimental boolean
) returns void
language plpgsql set search_path = ''
as $$
declare
  v_lote record;
  v_alocar integer;
  v_restante integer := p_quantidade;
  v_agora timestamptz;
begin
  perform 1 from public.organizacoes where id = p_org for no key update;
  if not found then raise exception 'Organização inexistente'; end if;
  perform 1 from public.edicoes
    where id = p_edicao and organizacao_id = p_org and cancelada_em is null
    for no key update;
  if not found then raise exception 'Edição indisponível' using errcode = '42501'; end if;
  if p_tipo is null or p_tipo not in ('edicao','expositor')
     or p_quantidade is null or p_quantidade < 1 or p_experimental is null then
    raise exception 'Alocação inválida' using errcode = '22023';
  end if;

  v_agora := clock_timestamp();
  for v_lote in
    select l.id, cn_comercial.saldo_lote(l.id) as saldo
    from cn_comercial.lotes_creditos l
    where l.organizacao_id = p_org and l.tipo = p_tipo
      and (l.origem = 'experimental') = p_experimental
      and l.emitido_em <= v_agora and (l.expira_em is null or l.expira_em > v_agora)
    order by l.expira_em nulls last, l.emitido_em, l.id
  loop
    v_alocar := least(v_restante, v_lote.saldo);
    if v_alocar <= 0 then continue; end if;
    insert into cn_comercial.reservas as r (lote_id, organizacao_id, tipo, edicao_id, quantidade)
    values (v_lote.id, p_org, p_tipo, p_edicao, v_alocar)
    on conflict (lote_id, edicao_id) do update set quantidade = r.quantidade + excluded.quantidade;
    v_restante := v_restante - v_alocar;
    exit when v_restante = 0;
  end loop;

  if v_restante <> 0 then
    raise exception 'Créditos insuficientes' using errcode = 'P0001';
  end if;
end
$$;

create function cn_comercial.publicar(p_org uuid, p_edicao uuid, p_capacidade integer default 0)
returns boolean
language plpgsql set search_path = ''
as $$
declare
  v_reserva uuid;
  v_experimental boolean;
  v_config cn_comercial.catalogo%rowtype;
begin
  if p_capacidade is null or p_capacidade < 0 then
    raise exception 'Capacidade inválida' using errcode = '22023';
  end if;
  perform 1 from public.organizacoes where id = p_org for no key update;
  perform 1 from public.edicoes
    where id = p_edicao and organizacao_id = p_org and cancelada_em is null
      and coalesce(data_fim, data) >= (clock_timestamp() at time zone 'America/Sao_Paulo')::date
    for no key update;
  if not found then raise exception 'Edição indisponível' using errcode = '42501'; end if;

  if exists (select 1 from cn_comercial.movimentos
    where organizacao_id = p_org and chave = 'publicacao:' || p_edicao) then
    return false;
  end if;

  v_experimental := not exists (
    select 1 from cn_comercial.lotes_creditos where organizacao_id = p_org and origem = 'experimental'
  ) or exists (
    select 1
    from cn_comercial.lotes_creditos l
    where l.organizacao_id = p_org and l.origem = 'experimental' and l.tipo = 'edicao'
      and cn_comercial.saldo_lote(l.id) > 0
  );
  if v_experimental then
    select * into strict v_config from cn_comercial.catalogo where codigo = 'experimental';
    if p_capacidade > v_config.capacidade then
      raise exception 'Capacidade acima do limite da experimentação' using errcode = '22023';
    end if;
    -- A capacidade gratuita fica integralmente vinculada à edição que a iniciou.
    insert into cn_comercial.lotes_creditos (organizacao_id, origem, tipo, quantidade, chave_origem)
    values (p_org, 'experimental', 'edicao', 1, 'experimentacao'),
           (p_org, 'experimental', 'expositor', v_config.capacidade, 'experimentacao')
    on conflict (organizacao_id, chave_origem, tipo) do nothing;
    p_capacidade := v_config.capacidade;
  end if;

  perform cn_comercial.alocar(p_org, p_edicao, 'edicao', 1, v_experimental);
  select r.id into strict v_reserva
    from cn_comercial.reservas r join cn_comercial.lotes_creditos l on l.id = r.lote_id
    where r.organizacao_id = p_org and r.edicao_id = p_edicao and r.tipo = 'edicao'
      and (l.origem = 'experimental') = v_experimental and cn_comercial.saldo_reserva(r.id) > 0;
  insert into cn_comercial.movimentos (reserva_id, organizacao_id, operacao, quantidade, chave)
  values (v_reserva, p_org, 'consumo', 1, 'publicacao:' || p_edicao);
  if p_capacidade > 0 then
    perform cn_comercial.alocar(p_org, p_edicao, 'expositor', p_capacidade, v_experimental);
  end if;
  return true;
end
$$;

create function cn_comercial.registrar_participacao(p_org uuid, p_inscricao uuid, p_devolver boolean)
returns boolean
language plpgsql set search_path = ''
as $$
declare
  v_edicao public.edicoes%rowtype;
  v_reserva uuid;
  v_experimental boolean;
  v_chave text;
begin
  if p_devolver is null then raise exception 'Operação inválida' using errcode = '22023'; end if;
  perform 1 from public.organizacoes where id = p_org for no key update;
  select e.* into v_edicao from public.inscricoes i
    join public.edicoes e on e.id = i.edicao_id
    where i.id = p_inscricao and e.organizacao_id = p_org
    for no key update of e, i;
  if not found then raise exception 'Inscrição indisponível' using errcode = '42501'; end if;

  v_chave := (case when p_devolver then 'devolucao:' else 'confirmacao:' end) || p_inscricao;
  if exists (select 1 from cn_comercial.movimentos where organizacao_id = p_org and chave = v_chave)
    then return false;
  end if;

  if p_devolver then
    if (clock_timestamp() at time zone 'America/Sao_Paulo')::date >= v_edicao.data then
      raise exception 'Prazo de devolução encerrado' using errcode = '22023';
    end if;
    select m.reserva_id into v_reserva from cn_comercial.movimentos m
    join cn_comercial.reservas r on r.id = m.reserva_id
    where m.organizacao_id = p_org and m.chave = 'confirmacao:' || p_inscricao
      and r.edicao_id = v_edicao.id;
    if not found then return false; end if;
  else
    if v_edicao.cancelada_em is not null or coalesce(v_edicao.data_fim, v_edicao.data) <
         (clock_timestamp() at time zone 'America/Sao_Paulo')::date then
      raise exception 'Edição indisponível' using errcode = '22023';
    end if;
    if not exists (select 1 from public.inscricoes where id = p_inscricao and status = 'confirmada') then
      raise exception 'Participação ainda não confirmada' using errcode = '22023';
    end if;
    select l.origem = 'experimental' into v_experimental
    from cn_comercial.movimentos m join cn_comercial.reservas r on r.id = m.reserva_id
    join cn_comercial.lotes_creditos l on l.id = r.lote_id
    where m.organizacao_id = p_org and m.chave = 'publicacao:' || v_edicao.id;
    if not found then raise exception 'Publicação comercial ausente' using errcode = '22023'; end if;

    select r.id into v_reserva from cn_comercial.reservas r
      join cn_comercial.lotes_creditos l on l.id = r.lote_id
      where r.organizacao_id = p_org and r.edicao_id = v_edicao.id and r.tipo = 'expositor'
        and cn_comercial.saldo_reserva(r.id) > 0
      order by l.expira_em nulls last, l.emitido_em, r.id limit 1;
    if v_reserva is null then
      if v_experimental then raise exception 'Capacidade experimental esgotada'; end if;
      perform cn_comercial.alocar(p_org, v_edicao.id, 'expositor', 1, false);
      select r.id into strict v_reserva from cn_comercial.reservas r
        where r.organizacao_id = p_org and r.edicao_id = v_edicao.id and r.tipo = 'expositor'
          and cn_comercial.saldo_reserva(r.id) > 0;
    end if;
  end if;

  insert into cn_comercial.movimentos (reserva_id, organizacao_id, operacao, quantidade, chave)
  values (v_reserva, p_org, case when p_devolver then 'devolucao' else 'consumo' end, 1, v_chave);
  return true;
end
$$;

create function cn_comercial.liberar_edicao_cancelada(p_org uuid, p_edicao uuid)
returns boolean
language plpgsql set search_path = ''
as $$
declare
  v_reserva record;
begin
  perform 1 from public.organizacoes where id = p_org for no key update;
  perform 1 from public.edicoes where id = p_edicao and organizacao_id = p_org
    and cancelada_em is not null
    and data > (clock_timestamp() at time zone 'America/Sao_Paulo')::date
    for no key update;
  if not found then raise exception 'Cancelamento indisponível' using errcode = '42501'; end if;
  if exists (select 1 from public.inscricoes where edicao_id = p_edicao)
     or exists (
       select 1 from cn_comercial.reservas r join cn_comercial.movimentos m on m.reserva_id = r.id
       where r.edicao_id = p_edicao and r.organizacao_id = p_org
         and r.tipo = 'expositor' and m.operacao = 'consumo'
     ) then
    return false;
  end if;

  for v_reserva in
    select r.id, r.quantidade
    from cn_comercial.reservas r
    where r.edicao_id = p_edicao and r.organizacao_id = p_org
  loop
    -- Lotes vencidos podem registrar a liberação, mas jamais voltam ao saldo válido.
    insert into cn_comercial.movimentos (reserva_id, organizacao_id, operacao, quantidade, chave)
    values (v_reserva.id, p_org, 'liberacao', v_reserva.quantidade, 'cancelamento:' || v_reserva.id)
    on conflict (organizacao_id, chave) do nothing;
  end loop;
  return true;
end
$$;

create function cn_comercial.saldos(p_org uuid)
returns table (tipo text, livre bigint, reservado bigint, proximo_vencimento timestamptz)
language sql stable set search_path = ''
as $$
  select tipos.tipo,
    coalesce((
      select sum(cn_comercial.saldo_lote(l.id))
      from cn_comercial.lotes_creditos l
      where l.organizacao_id = p_org and l.tipo = tipos.tipo
        and l.origem <> 'experimental' and l.emitido_em <= statement_timestamp()
        and (l.expira_em is null or l.expira_em > statement_timestamp())
    ), 0)::bigint,
    coalesce((
      select sum(cn_comercial.saldo_reserva(r.id))
      from cn_comercial.reservas r join public.edicoes e on e.id = r.edicao_id
      where r.organizacao_id = p_org and r.tipo = tipos.tipo and e.cancelada_em is null
        and coalesce(e.data_fim,e.data) >= (statement_timestamp() at time zone 'America/Sao_Paulo')::date
    ), 0)::bigint,
    (
      select min(l.expira_em) from cn_comercial.lotes_creditos l
      where l.organizacao_id = p_org and l.tipo = tipos.tipo
        and l.emitido_em <= statement_timestamp() and l.expira_em > statement_timestamp()
        and cn_comercial.saldo_lote(l.id) > 0
    )
  from (values ('edicao'::text), ('expositor'::text)) tipos(tipo)
$$;

revoke all on all functions in schema cn_comercial from public, anon, authenticated, service_role;
