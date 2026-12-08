create or replace function cn_comercial.liberar_edicao_cancelada(p_org uuid, p_edicao uuid)
returns boolean
language plpgsql set search_path = ''
as $$
declare
  v_devolve_edicao boolean;
  v_movimentos integer;
begin
  -- A mesma ordem dos gatilhos de publicação e confirmação, inclusive na conciliação.
  perform 1 from public.edicoes where id = p_edicao and organizacao_id = p_org
    and publicada_em is not null
    and cancelada_em is not null
    and data > (cancelada_em at time zone 'America/Sao_Paulo')::date
    for no key update;
  if not found then raise exception 'Cancelamento indisponível' using errcode = '42501'; end if;
  perform 1 from public.organizacoes where id = p_org for no key update;

  if exists (select 1 from public.inscricoes where edicao_id = p_edicao and status <> 'cancelada')
     or exists (select 1 from public.pre_inscricoes where edicao_id = p_edicao)
     or exists (
       select 1 from cn_comercial.reservas r join cn_comercial.movimentos m on m.reserva_id = r.id
       where r.edicao_id = p_edicao and r.organizacao_id = p_org and r.tipo = 'expositor'
         and m.operacao in ('consumo', 'devolucao')
       group by r.id
       having sum(case when m.operacao = 'consumo' then m.quantidade else -m.quantidade end) > 0
     ) then
    return false;
  end if;

  -- O crédito da publicação continua sujeito à regra original: edição nunca utilizada.
  v_devolve_edicao := not exists (select 1 from public.inscricoes where edicao_id = p_edicao)
    and not exists (
      select 1 from cn_comercial.reservas r join cn_comercial.movimentos m on m.reserva_id = r.id
      where r.edicao_id = p_edicao and r.organizacao_id = p_org
        and r.tipo = 'expositor' and m.operacao = 'consumo'
    );

  insert into cn_comercial.movimentos (reserva_id, organizacao_id, operacao, quantidade, chave)
  select r.id, p_org, 'liberacao', v.quantidade, 'cancelamento:' || r.id
  from cn_comercial.reservas r
  cross join lateral (
    select case when r.tipo = 'edicao' then r.quantidade else cn_comercial.saldo_reserva(r.id) end as quantidade
  ) v
  where r.edicao_id = p_edicao and r.organizacao_id = p_org
    and (r.tipo = 'expositor' or (r.tipo = 'edicao' and v_devolve_edicao))
    and v.quantidade > 0
  -- Preserva a chave histórica e o bloqueio de reativação após a liberação.
  on conflict (organizacao_id, chave) do nothing;
  get diagnostics v_movimentos = row_count;
  return v_movimentos > 0;
end
$$;
