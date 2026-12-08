-- Preserve a visibilidade das edições existentes sem consumir créditos retroativamente.
-- O DEFAULT temporário preenche as linhas existentes sem disparar suas notificações.
alter table public.edicoes add column publicada_em timestamptz default transaction_timestamp();
alter table public.edicoes alter column publicada_em drop default;
comment on column public.edicoes.publicada_em is 'NULL enquanto a edição é rascunho. Preenchida pelo banco ao abrir ou agendar inscrições.';

grant select (publicada_em) on public.edicoes to anon, authenticated;

create policy cn_edicoes_visibilidade_rascunho on public.edicoes
  as restrictive for select to anon, authenticated
  using (publicada_em is not null or public.is_membro(organizacao_id));

create function cn_comercial.preparar_publicacao()
returns trigger
language plpgsql security definer set search_path = ''
as $$
declare
  v_edicao_comercial boolean;
begin
  if tg_op = 'INSERT' then
    if new.publicada_em is not null then
      raise exception 'A data de publicação é definida pelo sistema' using errcode = '42501';
    end if;
  else
    if new.id is distinct from old.id or new.organizacao_id is distinct from old.organizacao_id
       or new.publicada_em is distinct from old.publicada_em then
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

  if new.publicada_em is null and (new.inscricoes_abertas or new.abre_inscricoes_em is not null) then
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
$$;

create function cn_comercial.contabilizar_publicacao()
returns trigger
language plpgsql security definer set search_path = ''
as $$
begin
  if new.publicada_em is not null and (tg_op = 'INSERT' or old.publicada_em is null) then
    perform cn_comercial.publicar(new.organizacao_id, new.id, coalesce(new.total_espacos, 0));
    if not public.org_ativa(new.organizacao_id) then
      raise exception 'Organização indisponível para publicação' using errcode = '42501';
    end if;
  elsif tg_op = 'UPDATE' and old.cancelada_em is null and new.cancelada_em is not null
      and new.data > (clock_timestamp() at time zone 'America/Sao_Paulo')::date
      and exists (
        select 1 from cn_comercial.movimentos m
        where m.organizacao_id = new.organizacao_id and m.chave = 'publicacao:' || new.id
      ) then
    perform cn_comercial.liberar_edicao_cancelada(new.organizacao_id, new.id);
  end if;
  return null;
end
$$;

-- Mantém a primeira chave histórica e atribui uma sequência a cada reconfirmação.
-- A inscrição e a organização já são serializadas durante a contabilização.
create or replace function cn_comercial.registrar_participacao(p_org uuid, p_inscricao uuid, p_devolver boolean)
returns boolean
language plpgsql set search_path = ''
as $$
declare
  v_edicao public.edicoes%rowtype;
  v_reserva uuid;
  v_reserva_anterior uuid;
  v_ciclo bigint;
  v_confirmacao text := 'confirmacao:' || p_inscricao;
  v_devolucao text := 'devolucao:' || p_inscricao;
  v_experimental boolean;
  v_hoje date := (clock_timestamp() at time zone 'America/Sao_Paulo')::date;
begin
  if p_devolver is null then raise exception 'Operação inválida' using errcode = '22023'; end if;
  perform 1 from public.organizacoes where id = p_org for no key update;
  select e.* into v_edicao
  from public.inscricoes i join public.edicoes e on e.id = i.edicao_id
  where i.id = p_inscricao and e.organizacao_id = p_org
  for no key update of e, i;
  if not found then raise exception 'Inscrição indisponível' using errcode = '42501'; end if;

  select count(*) into v_ciclo
  from cn_comercial.movimentos m join cn_comercial.reservas r on r.id = m.reserva_id
  where m.organizacao_id = p_org and r.edicao_id = v_edicao.id
    and (m.chave = v_confirmacao or m.chave like v_confirmacao || ':%');

  if v_ciclo > 0 then
    select m.reserva_id into v_reserva_anterior
    from cn_comercial.movimentos m
    where m.organizacao_id = p_org
      and m.chave = v_confirmacao || case when v_ciclo = 1 then '' else ':' || v_ciclo end
      and not exists (
        select 1 from cn_comercial.movimentos d
        where d.organizacao_id = p_org
          and d.chave = v_devolucao || case when v_ciclo = 1 then '' else ':' || v_ciclo end
      );
  end if;

  if p_devolver then
    if v_reserva_anterior is null or v_hoje >= v_edicao.data or v_edicao.cancelada_em is not null then
      return false;
    end if;
    insert into cn_comercial.movimentos (reserva_id, organizacao_id, operacao, quantidade, chave)
    values (v_reserva_anterior, p_org, 'devolucao', 1,
      v_devolucao || case when v_ciclo = 1 then '' else ':' || v_ciclo end);
    return true;
  end if;

  if v_edicao.cancelada_em is not null or coalesce(v_edicao.data_fim, v_edicao.data) < v_hoje then
    raise exception 'Edição indisponível' using errcode = '22023';
  end if;
  if not exists (select 1 from public.inscricoes where id = p_inscricao and status = 'confirmada') then
    raise exception 'Participação ainda não confirmada' using errcode = '22023';
  end if;
  if v_reserva_anterior is not null then return false; end if;

  select l.origem = 'experimental' into v_experimental
  from cn_comercial.movimentos m join cn_comercial.reservas r on r.id = m.reserva_id
  join cn_comercial.lotes_creditos l on l.id = r.lote_id
  where m.organizacao_id = p_org and m.chave = 'publicacao:' || v_edicao.id;
  if not found then raise exception 'Publicação comercial ausente' using errcode = '22023'; end if;

  select r.id into v_reserva
  from cn_comercial.reservas r join cn_comercial.lotes_creditos l on l.id = r.lote_id
  where r.organizacao_id = p_org and r.edicao_id = v_edicao.id and r.tipo = 'expositor'
    and l.emitido_em <= clock_timestamp() and (l.expira_em is null or l.expira_em > clock_timestamp())
    and cn_comercial.saldo_reserva(r.id) > 0
  order by l.expira_em nulls last, l.emitido_em, r.id limit 1;
  if v_reserva is null then
    if v_experimental then raise exception 'Capacidade experimental esgotada'; end if;
    perform cn_comercial.alocar(p_org, v_edicao.id, 'expositor', 1, false);
    select r.id into strict v_reserva
    from cn_comercial.reservas r join cn_comercial.lotes_creditos l on l.id = r.lote_id
    where r.organizacao_id = p_org and r.edicao_id = v_edicao.id and r.tipo = 'expositor'
      and l.emitido_em <= clock_timestamp() and (l.expira_em is null or l.expira_em > clock_timestamp())
      and cn_comercial.saldo_reserva(r.id) > 0;
  end if;

  insert into cn_comercial.movimentos (reserva_id, organizacao_id, operacao, quantidade, chave)
  values (v_reserva, p_org, 'consumo', 1,
    v_confirmacao || case when v_ciclo = 0 then '' else ':' || (v_ciclo + 1) end);
  return true;
end
$$;

create function cn_comercial.contabilizar_inscricao()
returns trigger
language plpgsql security definer set search_path = ''
as $$
declare
  v_edicao public.edicoes%rowtype;
  v_entrada boolean;
  v_saida boolean;
begin
  if tg_op = 'UPDATE' then
    if new.id is distinct from old.id or new.edicao_id is distinct from old.edicao_id then
      raise exception 'A identificação e a edição da inscrição são definitivas' using errcode = '42501';
    end if;
    if new.status is not distinct from old.status then return null; end if;
  end if;

  v_entrada := tg_op <> 'DELETE' and new.status is not distinct from 'confirmada';
  v_saida := tg_op <> 'INSERT' and old.status is not distinct from 'confirmada';
  if not v_entrada and not v_saida and tg_op <> 'INSERT' then return null; end if;

  -- Aprovação e desistência têm o mesmo ponto de sincronização que a edição.
  -- NOWAIT evita que o cancelamento de uma edição espere uma inscrição que já espera pela edição.
  select * into strict v_edicao from public.edicoes
  where id = case when tg_op = 'DELETE' then old.edicao_id else new.edicao_id end
  for no key update nowait;

  if tg_op <> 'DELETE' and (v_edicao.publicada_em is null or (v_entrada and v_edicao.cancelada_em is not null)) then
    raise exception 'Edição indisponível para inscrição' using errcode = '22023';
  end if;
  if v_entrada and (not public.equipe_pode(v_edicao.organizacao_id, 'editar_dados')
                   or not public.org_ativa(v_edicao.organizacao_id)) then
    raise exception 'Sem permissão para confirmar a inscrição' using errcode = '42501';
  end if;
  if (v_entrada or v_saida) and exists (
    select 1 from cn_comercial.movimentos m
    where m.organizacao_id = v_edicao.organizacao_id and m.chave = 'publicacao:' || v_edicao.id
  ) then
    perform cn_comercial.registrar_participacao(v_edicao.organizacao_id,
      case when tg_op = 'DELETE' then old.id else new.id end, v_saida);
  end if;

  if tg_op = 'DELETE' then return old; end if;
  return null;
end
$$;

create trigger cn_comercial_preparar_publicacao
before insert or update on public.edicoes
for each row execute function cn_comercial.preparar_publicacao();

create trigger aa_cn_comercial_publicacao
after insert or update on public.edicoes
for each row execute function cn_comercial.contabilizar_publicacao();

create trigger aa_cn_comercial_inscricao
after insert or update on public.inscricoes
for each row execute function cn_comercial.contabilizar_inscricao();

create trigger cn_comercial_desistencia
before delete on public.inscricoes
for each row when (old.status = 'confirmada') execute function cn_comercial.contabilizar_inscricao();

-- A decisão da curadoria e a confirmação são salvas na mesma transação.
create function public.cn_comercial_decidir_inscricao(p_inscricao uuid, p_decisao text)
returns void
language plpgsql security definer set search_path = ''
as $$
declare
  v_edicao uuid;
  v_org uuid;
begin
  if p_decisao is null or p_decisao not in ('confirmada', 'convidar', 'reserva', 'nao_desta_vez') then
    raise exception 'Decisão inválida' using errcode = '22023';
  end if;
  select i.edicao_id, e.organizacao_id into v_edicao, v_org
  from public.inscricoes i join public.edicoes e on e.id = i.edicao_id
  where i.id = p_inscricao;
  if not found or not public.equipe_pode(v_org, 'editar_dados') then
    raise exception 'Sem permissão para decidir a inscrição' using errcode = '42501';
  end if;

  perform 1 from public.edicoes where id = v_edicao for no key update nowait;
  update public.inscricoes
  set status = case when p_decisao = 'confirmada' then 'confirmada' else 'recebida' end
  where id = p_inscricao and edicao_id = v_edicao;
  if not found then raise exception 'Inscrição indisponível' using errcode = '42501'; end if;

  if p_decisao = 'convidar' then
    delete from public.decisoes where inscricao_id = p_inscricao;
  else
    insert into public.decisoes(inscricao_id, decisao, atualizado_em)
    values (p_inscricao, p_decisao, clock_timestamp())
    on conflict (inscricao_id) do update
    set decisao = excluded.decisao, atualizado_em = excluded.atualizado_em;
  end if;
end
$$;

-- O cron encerra somente edições comerciais passadas com capacidade ainda reservada.
create function cn_comercial.encerrar_edicoes_passadas()
returns integer
language plpgsql security definer set search_path = ''
as $$
declare
  v_edicao record;
  v_liberadas integer := 0;
begin
  for v_edicao in
    select e.id, e.organizacao_id
    from public.edicoes e
    where e.cancelada_em is null
      and coalesce(e.data_fim, e.data) < (clock_timestamp() at time zone 'America/Sao_Paulo')::date
      and exists (
        select 1 from cn_comercial.reservas r
        where r.edicao_id = e.id and r.organizacao_id = e.organizacao_id
          and r.tipo = 'expositor' and cn_comercial.saldo_reserva(r.id) > 0
      )
    order by e.data, e.id limit 100
  loop
    begin
      perform 1 from public.edicoes where id = v_edicao.id and cancelada_em is null
        and coalesce(data_fim, data) < (clock_timestamp() at time zone 'America/Sao_Paulo')::date
        for no key update nowait;
      if not found then continue; end if;
      perform 1 from public.organizacoes where id = v_edicao.organizacao_id for no key update nowait;
      v_liberadas := v_liberadas + cn_comercial.encerrar_edicao(v_edicao.organizacao_id, v_edicao.id);
    exception when lock_not_available then
      -- Uma edição em uso será considerada novamente no próximo ciclo.
      continue;
    end;
  end loop;
  return v_liberadas;
end
$$;

select cron.schedule('cn-comercial-encerrar-edicoes', '*/15 * * * *', 'select cn_comercial.encerrar_edicoes_passadas()');

-- Mesma correção versionada na Etapa 01 para permitir aplicar qualquer uma das branches primeiro.
create or replace function public.cn_comercial_cancelar(p_org uuid)
returns boolean
language plpgsql security definer set search_path = ''
as $$
begin
  if not cn_comercial.dona(p_org) then raise exception 'Acesso restrito' using errcode = '42501'; end if;
  if not exists (select 1 from cn_comercial.homologacao where organizacao_id=p_org and compras_teste) then
    raise exception 'Conta fora da homologação' using errcode = '42501';
  end if;
  perform 1 from public.organizacoes where id=p_org for no key update;
  update cn_comercial.assinaturas set cancelamento_solicitado_em=coalesce(cancelamento_solicitado_em,clock_timestamp()), renovacao_automatica=false
  where organizacao_id=p_org and estado in ('ativa','inadimplente')
    and (cancelamento_solicitado_em is null or renovacao_automatica);
  return found;
end
$$;

revoke all on function cn_comercial.preparar_publicacao(), cn_comercial.contabilizar_publicacao(),
  cn_comercial.contabilizar_inscricao(), cn_comercial.encerrar_edicoes_passadas(),
  public.cn_comercial_decidir_inscricao(uuid,text) from public, anon, authenticated, service_role;
grant execute on function public.cn_comercial_decidir_inscricao(uuid,text) to authenticated;
