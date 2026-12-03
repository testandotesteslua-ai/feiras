set local lock_timeout = '5s';

CREATE OR REPLACE FUNCTION public.escolher_vaga(p_inscricao uuid, p_vaga uuid)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare i public.inscricoes; v public.mapa_vagas; e public.edicoes; v_seg text; v_area text; v_prazo timestamptz; v_reversao_em timestamptz;
begin
  select * into i from public.inscricoes where id = p_inscricao and dono = auth.uid();
  if i.id is null then raise exception 'Inscrição não encontrada'; end if;
  -- Serialize with payment reconciliation before locking the edition and inscription.
  select reversao_em into v_reversao_em from public.mp_checkout_inscricoes
    where inscricao_id = p_inscricao for share;
  if v_reversao_em is not null then
    raise exception 'O pagamento foi revertido e a organização precisa revisar a inscrição';
  end if;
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
