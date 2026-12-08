-- A prévia usa a mesma regra de elegibilidade do motor de créditos.
create function cn_comercial.publicacao_experimental(p_org uuid)
returns boolean language sql stable set search_path = ''
as $$
  select not exists (
    select 1 from cn_comercial.lotes_creditos where organizacao_id = p_org and origem = 'experimental'
  ) or exists (
    select 1
    from cn_comercial.lotes_creditos l
    where l.organizacao_id = p_org and l.origem = 'experimental' and l.tipo = 'edicao'
      and cn_comercial.saldo_lote(l.id) > 0
  );
$$;
revoke all on function cn_comercial.publicacao_experimental(uuid) from public, anon, authenticated, service_role;

CREATE OR REPLACE FUNCTION cn_comercial.publicar(p_org uuid, p_edicao uuid, p_capacidade integer DEFAULT 0)
 RETURNS boolean
 LANGUAGE plpgsql
 SET search_path TO ''
AS $function$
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

  v_experimental := cn_comercial.publicacao_experimental(p_org);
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
$function$;

CREATE OR REPLACE FUNCTION cn_comercial.preparar_publicacao()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  v_edicao_comercial boolean;
begin
  if tg_op = 'INSERT' then
    if new.publicada_em is not null then
      raise exception 'A data de publicação é definida pelo sistema' using errcode = '42501';
    end if;
  else
    if new.id is distinct from old.id or new.organizacao_id is distinct from old.organizacao_id
       or (new.publicada_em is distinct from old.publicada_em and not (
         old.publicada_em is null and new.publicada_em is not null
         and current_setting('cn_comercial.publicacao_confirmada', true) is not distinct from new.id::text
       )) then
      raise exception 'A identificação e a publicação da edição são definidas pelo sistema' using errcode = '42501';
    end if;
    if new.cancelada_em is distinct from old.cancelada_em then
      if old.cancelada_em is not null and new.cancelada_em is null and exists (
        select 1 from cn_comercial.movimentos m join cn_comercial.reservas r on r.id = m.reserva_id
        where r.edicao_id = old.id and m.chave = 'cancelamento:' || r.id
      ) then
        raise exception 'Os créditos foram liberados. Crie uma nova edição para publicar novamente.' using errcode = '22023';
      end if;
      if not public.equipe_pode(new.organizacao_id, 'editar_dados') then
        raise exception 'Sem permissão para cancelar a edição' using errcode = '42501';
      end if;
    end if;

    if old.publicada_em is not null and (
      new.total_espacos is distinct from old.total_espacos
      or new.data is distinct from old.data or new.data_fim is distinct from old.data_fim
    ) then
      select l.origem = 'experimental' into v_edicao_comercial
      from cn_comercial.movimentos m
      join cn_comercial.reservas r on r.id = m.reserva_id
      join cn_comercial.lotes_creditos l on l.id = r.lote_id
      where m.organizacao_id = new.organizacao_id and m.chave = 'publicacao:' || new.id;
      if found then
        if (new.data is distinct from old.data
             and old.data <= (clock_timestamp() at time zone 'America/Sao_Paulo')::date)
           or (new.data_fim is distinct from old.data_fim
             and coalesce(old.data_fim, old.data) < (clock_timestamp() at time zone 'America/Sao_Paulo')::date) then
          raise exception 'As datas de uma edição comercial encerrada são definitivas' using errcode = '22023';
        end if;
        if v_edicao_comercial and new.total_espacos > (
          select capacidade from cn_comercial.catalogo where codigo = 'experimental'
        ) then
          raise exception 'Capacidade acima do limite da experimentação' using errcode = '22023';
        end if;
      end if;
    end if;
  end if;

  if (new.publicada_em is null and (new.inscricoes_abertas or new.abre_inscricoes_em is not null))
     or (tg_op = 'UPDATE' and old.publicada_em is null and new.publicada_em is not null) then
    if not public.equipe_pode(new.organizacao_id, 'editar_dados') or not public.org_ativa(new.organizacao_id) then
      raise exception 'Sem permissão para publicar a edição' using errcode = '42501';
    end if;
    if new.cancelada_em is not null then
      raise exception 'A edição cancelada não pode ser publicada' using errcode = '22023';
    end if;
    new.publicada_em := clock_timestamp();
  end if;

  return new;
end
$function$;

create function public.cn_comercial_publicar_edicao(p_edicao uuid, p_confirmacao jsonb default null)
returns jsonb
language plpgsql security definer set search_path = ''
as $$
declare
  v_edicao public.edicoes%rowtype;
  v_capacidade integer;
  v_vagas integer;
  v_reserva integer;
  v_experimental boolean;
  v_previa jsonb;
  v_saldos jsonb;
  v_sinal_anterior text;
begin
  select e.* into v_edicao from public.edicoes e
  where e.id = p_edicao and (select auth.uid()) is not null
    and public.equipe_pode(e.organizacao_id, 'editar_dados') and public.org_ativa(e.organizacao_id);
  if not found then raise exception 'Sem permissão para publicar a edição' using errcode = '42501'; end if;

  if p_confirmacao is not null then
    -- A mesma ordem de bloqueio usada ao atualizar a edição e debitar os créditos.
    select e.* into v_edicao from public.edicoes e where e.id = p_edicao for no key update;
    if not found then raise exception 'Edição indisponível' using errcode = '22023'; end if;
    perform 1 from public.organizacoes where id = v_edicao.organizacao_id for no key update;
    if not public.equipe_pode(v_edicao.organizacao_id, 'editar_dados')
       or not public.org_ativa(v_edicao.organizacao_id) then
      raise exception 'Sem permissão para publicar a edição' using errcode = '42501';
    end if;
  end if;

  if v_edicao.publicada_em is null then
    if v_edicao.cancelada_em is not null
       or coalesce(v_edicao.data_fim, v_edicao.data) < (clock_timestamp() at time zone 'America/Sao_Paulo')::date then
      raise exception 'A edição cancelada ou encerrada não pode ser publicada' using errcode = '22023';
    end if;

    if v_edicao.mapa_id is not null then
      select count(*)::integer into v_vagas
      from public.mapa_vagas v
      where v.mapa_id = v_edicao.mapa_id and not exists (
        select 1 from public.edicao_vagas_bloqueadas b where b.edicao_id = p_edicao and b.vaga_id = v.id
      );
      if v_vagas = 0 then
        raise exception 'O mapa não tem vagas disponíveis. Ajuste o mapa ou remova-o da edição.' using errcode = '22023';
      end if;
    end if;
    v_capacidade := coalesce(nullif(v_edicao.total_espacos, 0), v_vagas);
    if v_capacidade is null or v_capacidade < 1 then
      raise exception 'Informe a capacidade de expositores ao editar o rascunho.' using errcode = '22023';
    end if;
    if v_vagas is not null and v_capacidade > v_vagas then
      raise exception 'A capacidade informada excede as vagas disponíveis no mapa.' using errcode = '22023';
    end if;

    v_experimental := cn_comercial.publicacao_experimental(v_edicao.organizacao_id);
    if v_experimental then
      select capacidade into strict v_reserva from cn_comercial.catalogo where codigo = 'experimental';
      if v_capacidade > v_reserva then
        raise exception 'Capacidade acima do limite da experimentação' using errcode = '22023';
      end if;
    else
      v_reserva := v_capacidade;
      if exists (
        select 1 from cn_comercial.saldos(v_edicao.organizacao_id) s
        where s.livre < case when s.tipo = 'edicao' then 1 else v_reserva end
      ) then
        raise exception 'Créditos insuficientes para publicar com essa capacidade.' using errcode = 'P0001';
      end if;
    end if;

    v_previa := jsonb_build_object(
      'origem', case when v_experimental then 'experimental' else 'saldo' end,
      'capacidade', v_capacidade, 'edicoes', 1, 'expositores', v_reserva
    );

    if p_confirmacao is not null then
      if p_confirmacao is distinct from v_previa then
        raise exception 'A capacidade ou a origem dos créditos mudou. Revise a nova prévia.' using errcode = '22023';
      end if;
      v_sinal_anterior := current_setting('cn_comercial.publicacao_confirmada', true);
      perform set_config('cn_comercial.publicacao_confirmada', p_edicao::text, true);
      update public.edicoes set publicada_em = clock_timestamp(), total_espacos = v_capacidade,
          inscricoes_abertas = false, abre_inscricoes_em = null
      where id = p_edicao returning * into v_edicao;
      perform set_config('cn_comercial.publicacao_confirmada', coalesce(v_sinal_anterior, ''), true);
    end if;
  end if;

  if cn_comercial.dona(v_edicao.organizacao_id) then
    select jsonb_agg(to_jsonb(s) order by s.tipo) into v_saldos from cn_comercial.saldos(v_edicao.organizacao_id) s;
  end if;
  return jsonb_build_object('publicada_em', v_edicao.publicada_em, 'previa', v_previa, 'saldos', v_saldos);
end
$$;
revoke all on function public.cn_comercial_publicar_edicao(uuid,jsonb) from public, anon, authenticated, service_role;
grant execute on function public.cn_comercial_publicar_edicao(uuid,jsonb) to authenticated;

comment on column public.edicoes.publicada_em is
  'NULL enquanto a edição é rascunho; publicar é independente da abertura das inscrições.';
