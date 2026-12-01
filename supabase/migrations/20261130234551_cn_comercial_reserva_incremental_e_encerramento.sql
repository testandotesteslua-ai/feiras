alter table cn_comercial.movimentos drop constraint movimentos_operacao_check;
alter table cn_comercial.movimentos add constraint movimentos_operacao_check
  check (operacao in ('consumo','devolucao','liberacao','encerramento','reserva'));

create or replace function cn_comercial.saldo_reserva(p_reserva uuid)
returns bigint
language sql stable set search_path = ''
as $$
  select r.quantidade - coalesce((
    select sum(case when m.operacao = 'devolucao' then -m.quantidade else m.quantidade end)
    from cn_comercial.movimentos m where m.reserva_id = r.id and m.operacao in ('consumo','devolucao','liberacao')
      and (r.tipo <> 'edicao' or m.operacao <> 'liberacao')
  ), 0)
  from cn_comercial.reservas r where r.id = p_reserva
$$;

create or replace function cn_comercial.liberar_edicao_cancelada(p_org uuid, p_edicao uuid)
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
     or exists (select 1 from public.pre_inscricoes where edicao_id = p_edicao)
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

create function cn_comercial.reservar_capacidade(p_org uuid, p_edicao uuid, p_quantidade integer, p_chave uuid)
returns boolean
language plpgsql set search_path = ''
as $$
declare
  v_movimento record;
  v_reserva uuid;
begin
  if p_quantidade is null or p_quantidade < 1 or p_chave is null then
    raise exception 'Reserva inválida' using errcode = '22023';
  end if;
  perform 1 from public.organizacoes where id=p_org for no key update;
  perform 1 from public.edicoes where id=p_edicao and organizacao_id=p_org
    and cancelada_em is null and coalesce(data_fim,data) >= (clock_timestamp() at time zone 'America/Sao_Paulo')::date
    for no key update;
  if not found then raise exception 'Edição indisponível' using errcode = '42501'; end if;

  select m.quantidade,r.edicao_id into v_movimento
  from cn_comercial.movimentos m join cn_comercial.reservas r on r.id=m.reserva_id
  where m.organizacao_id=p_org and m.chave='reserva:' || p_chave;
  if found then
    if v_movimento.quantidade is distinct from p_quantidade or v_movimento.edicao_id is distinct from p_edicao then
      raise exception 'Chave reutilizada com outra reserva' using errcode = '22023';
    end if;
    return false;
  end if;

  if not exists (
    select 1 from cn_comercial.movimentos m join cn_comercial.reservas r on r.id=m.reserva_id
      join cn_comercial.lotes_creditos l on l.id=r.lote_id
    where m.organizacao_id=p_org and m.chave='publicacao:' || p_edicao and l.origem<>'experimental'
  ) then raise exception 'A publicação precisa usar crédito pago' using errcode = '22023'; end if;

  perform cn_comercial.alocar(p_org,p_edicao,'expositor',p_quantidade,false);
  select id into strict v_reserva from cn_comercial.reservas
    where organizacao_id=p_org and edicao_id=p_edicao and tipo='edicao';
  insert into cn_comercial.movimentos(reserva_id,organizacao_id,operacao,quantidade,chave)
  values(v_reserva,p_org,'reserva',p_quantidade,'reserva:' || p_chave);
  return true;
end
$$;

create function cn_comercial.encerrar_edicao(p_org uuid,p_edicao uuid)
returns integer
language plpgsql set search_path = ''
as $$
declare
  v_liberados integer;
begin
  perform 1 from public.organizacoes where id=p_org for no key update;
  perform 1 from public.edicoes where id=p_edicao and organizacao_id=p_org
    and cancelada_em is null and coalesce(data_fim,data) < (clock_timestamp() at time zone 'America/Sao_Paulo')::date
    for no key update;
  if not found then raise exception 'Edição ainda não encerrada' using errcode = '42501'; end if;

  insert into cn_comercial.movimentos(reserva_id,organizacao_id,operacao,quantidade,chave)
  select r.id,p_org,'liberacao',cn_comercial.saldo_reserva(r.id),'fim-edicao:' || r.id
  from cn_comercial.reservas r where r.edicao_id=p_edicao and r.organizacao_id=p_org
    and r.tipo='expositor' and cn_comercial.saldo_reserva(r.id)>0
  on conflict (organizacao_id,chave) do nothing;
  get diagnostics v_liberados = row_count;
  return v_liberados;
end
$$;

create function public.cn_comercial_distribuicao(p_org uuid)
returns table (edicao_id uuid, titulo text, reservado bigint, disponivel bigint)
language plpgsql stable security definer set search_path = ''
as $$
begin
  if not cn_comercial.dona(p_org) or not exists (
    select 1 from cn_comercial.homologacao where organizacao_id=p_org and visualizacao
  ) then raise exception 'Acesso restrito' using errcode = '42501'; end if;
  return query
    select e.id,e.titulo,sum(r.quantidade),sum(cn_comercial.saldo_reserva(r.id))::bigint
    from cn_comercial.reservas r join public.edicoes e on e.id=r.edicao_id
    where r.organizacao_id=p_org and r.tipo='expositor' and e.cancelada_em is null
      and coalesce(e.data_fim,e.data)>=(now() at time zone 'America/Sao_Paulo')::date
    group by e.id order by e.data,e.id;
end
$$;

revoke all on function cn_comercial.reservar_capacidade(uuid,uuid,integer,uuid), cn_comercial.encerrar_edicao(uuid,uuid)
  from public, anon, authenticated, service_role;
revoke all on function public.cn_comercial_distribuicao(uuid) from public, anon, authenticated, service_role;
grant execute on function public.cn_comercial_distribuicao(uuid) to authenticated;
