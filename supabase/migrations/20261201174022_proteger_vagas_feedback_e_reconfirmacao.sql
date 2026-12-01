set local lock_timeout = '3s';
CREATE OR REPLACE FUNCTION public.escolher_vaga(p_inscricao uuid, p_vaga uuid)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare i public.inscricoes; v public.mapa_vagas; e public.edicoes; v_seg text; v_area text; v_prazo timestamptz;
begin
  select * into i from public.inscricoes where id = p_inscricao and dono = auth.uid();
  if i.id is null then raise exception 'Inscrição não encontrada'; end if;
  select * into e from public.edicoes where id = i.edicao_id for share;
  if e.id is null or e.cancelada_em is not null then
    raise exception 'A edição foi cancelada ou está indisponível';
  end if;
  select * into i from public.inscricoes
    where id = p_inscricao and dono = auth.uid() and edicao_id = e.id for no key update;
  if not found then raise exception 'Inscrição não encontrada'; end if;
  if i.divide_com is not null then raise exception 'Você divide o espaço com outra marca: a vaga é a dela'; end if;
  if i.status <> 'confirmada' or not (i.pago or i.pago_sinal or i.isento) then raise exception 'O mapa libera depois do pagamento confirmado'; end if;
  select segmento into v_seg from public.marcas where id = i.marca_id;
  select a->>'nome' into v_area from public.mapas m, jsonb_array_elements(m.areas) a where m.id = e.mapa_id and a->>'segmento' = v_seg limit 1;
  if v_area is not null then raise exception 'Seu segmento já tem lugar reservado na área %', v_area; end if;
  v_prazo := coalesce(e.prazo_escolha_vaga, ((e.data - 2)::timestamp + interval '23 hours 59 minutes') at time zone 'America/Sao_Paulo');
  if now() > v_prazo then raise exception 'O prazo pra escolher a vaga acabou. A organização vai escolher o seu lugar'; end if;
  select * into v from public.mapa_vagas where id = p_vaga and mapa_id = e.mapa_id;
  if v.id is null then raise exception 'Vaga não pertence ao mapa dessa edição'; end if;
  if exists (select 1 from public.edicao_vagas_bloqueadas where edicao_id = e.id and vaga_id = p_vaga) then
    raise exception 'Essa vaga não está disponível nessa edição';
  end if;
  if v.so_2m and i.tamanho = '3m' then raise exception 'Essa vaga é só pra vaga menor. As maiores ficam nas fileiras do meio'; end if;
  if v.tamanho in ('2m','3m') and i.tamanho in ('2m','3m') and v.tamanho <> i.tamanho then
    raise exception 'Essa vaga é de outro tamanho. Escolha uma vaga do tamanho que você contratou';
  end if;
  begin
    update public.inscricoes set vaga_id = p_vaga where id = p_inscricao;
  exception when unique_violation then
    raise exception 'Essa vaga acabou de ser escolhida por outra pessoa';
  end;
end $function$;

CREATE OR REPLACE FUNCTION public.feedback_pendente(p_org uuid DEFAULT NULL::uuid)
 RETURNS TABLE(inscricao_id uuid, edicao_id uuid, titulo text, data date, organizacao_id uuid, org_nome text)
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
  select i.id, e.id, coalesce(e.titulo, o.nome), e.data, o.id, o.nome
  from public.inscricoes i join public.edicoes e on e.id = i.edicao_id join public.organizacoes o on o.id = e.organizacao_id
  where i.dono = auth.uid() and i.status = 'confirmada' and coalesce(e.data_fim, e.data) < current_date
    and e.cancelada_em is null
    and (p_org is null or e.organizacao_id = p_org)
    and not exists (select 1 from public.feedbacks f where f.inscricao_id = i.id)
  order by e.data desc;
$function$;

create or replace function cn_comercial.registrar_participacao(p_org uuid, p_inscricao uuid, p_devolver boolean)
returns boolean
language plpgsql set search_path = ''
as $$
declare
  v_edicao public.edicoes%rowtype;
  v_reserva uuid;
  v_experimental boolean;
  v_chave text;
  v_confirmacao text := 'confirmacao:' || p_inscricao;
  v_devolucao text := 'devolucao:' || p_inscricao;
  v_devolucoes integer;
  v_sufixo text;
begin
  if p_devolver is null then raise exception 'Operação inválida' using errcode = '22023'; end if;
  perform 1 from public.organizacoes where id = p_org for no key update;
  select e.* into v_edicao from public.inscricoes i
    join public.edicoes e on e.id = i.edicao_id
    where i.id = p_inscricao and e.organizacao_id = p_org
    for no key update of e, i;
  if not found then raise exception 'Inscrição indisponível' using errcode = '42501'; end if;

  -- O primeiro ciclo mantém as chaves históricas. Cada devolução concluída abre o próximo ciclo.
  select count(*) into v_devolucoes
  from cn_comercial.movimentos
  where organizacao_id = p_org and operacao = 'devolucao'
    and (chave = v_devolucao or chave like v_devolucao || ':%');
  v_sufixo := case when v_devolucoes = 0 then '' else ':' || (v_devolucoes + 1)::text end;
  v_confirmacao := v_confirmacao || v_sufixo;
  v_chave := case when p_devolver then v_devolucao || v_sufixo else v_confirmacao end;

  if p_devolver then
    select m.reserva_id into v_reserva from cn_comercial.movimentos m
    join cn_comercial.reservas r on r.id = m.reserva_id
    where m.organizacao_id = p_org and m.chave = v_confirmacao
      and r.edicao_id = v_edicao.id;
    if not found then return false; end if;
    if (clock_timestamp() at time zone 'America/Sao_Paulo')::date >= v_edicao.data then
      raise exception 'Prazo de devolução encerrado' using errcode = '22023';
    end if;
  else
    if exists (select 1 from cn_comercial.movimentos where organizacao_id = p_org and chave = v_chave)
      then return false;
    end if;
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
