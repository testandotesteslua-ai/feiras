-- Definições de referência consultadas no Supabase oficial, sem dados do projeto.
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
end $function$
;

CREATE OR REPLACE FUNCTION public.mp_registrar_pagamento_inscricao(p_referencia uuid, p_pagamento text, p_vendedor text, p_centavos integer, p_moeda text, p_teste boolean, p_status text)
 RETURNS text
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  c public.mp_checkout_inscricoes;
  i public.inscricoes;
  e public.edicoes;
  valor numeric;
  nova_situacao text;
begin
  if p_moeda is distinct from 'BRL' or p_teste is distinct from true
    or p_pagamento is null or p_pagamento !~ '^[0-9]{1,30}$' then return 'ignorado'; end if;

  select * into c from public.mp_checkout_inscricoes where referencia = p_referencia for update;
  if not found or c.preferencia_id is null or c.vendedor_id is distinct from p_vendedor
    or c.total_centavos is distinct from p_centavos then return 'ignorado'; end if;

  if c.situacao in ('confirmado', 'revisao') then
    -- Keep the financial and seat history while marking the verified original payment for review.
    if c.pagamento_id = p_pagamento and c.aprovado_em is not null
      and p_status in ('cancelled', 'refunded', 'charged_back') then
      update public.mp_checkout_inscricoes
      set situacao = 'revisao', reversao_status = p_status, reversao_em = clock_timestamp()
      where inscricao_id = c.inscricao_id and reversao_em is null;
      return 'revisao';
    end if;

    if p_status = 'approved' and c.pagamento_id is distinct from p_pagamento then
      update public.mp_checkout_inscricoes set duplicado_id = coalesce(duplicado_id,p_pagamento)
        where inscricao_id = c.inscricao_id;
      return 'duplicado';
    end if;
    return c.situacao;
  end if;

  if p_status is distinct from 'approved' then
    nova_situacao := case
      when p_status in ('pending', 'authorized', 'in_process', 'in_mediation') then 'pendente'
      when p_status = 'rejected' then 'recusado'
      when p_status in ('cancelled', 'refunded', 'charged_back') then 'cancelado'
    end;
    if nova_situacao is null then return 'ignorado'; end if;
    -- A failure from a different attempt cannot unlock a checkout with a pending payment.
    if c.situacao = 'pendente' and c.pagamento_id is distinct from p_pagamento then return 'pendente'; end if;
    update public.mp_checkout_inscricoes set situacao = nova_situacao, pagamento_id = p_pagamento
      where inscricao_id = c.inscricao_id;
    return nova_situacao;
  end if;

  -- Use the same edition-before-inscription lock order as edition cancellation.
  select ed.* into e from public.edicoes ed
    join public.inscricoes ins on ins.edicao_id = ed.id
    where ins.id = c.inscricao_id for share of ed;
  select * into i from public.inscricoes where id = c.inscricao_id for update;
  valor := coalesce(i.valor_combinado, case
    when i.dia_unico is not null and e.preco_dia is not null then e.preco_dia
    when i.tamanho = 'unico' then e.preco_unico
    when i.tamanho = '3m' then e.preco_3m
    else e.preco_2m end);
  if i.edicao_id is distinct from e.id or e.organizacao_id is distinct from c.organizacao_id
    or not exists (select 1 from public.organizacoes where id = c.organizacao_id and status = 'ativa')
    or i.status is distinct from 'confirmada' or e.cancelada_em is not null
    or coalesce(e.gratuita,false) or coalesce(i.isento,false) or coalesce(i.pago,false)
    or coalesce(i.pago_sinal,false) or coalesce(i.valor_pago,0) > 0
    or coalesce(i.credito_usado,0) > 0 or i.comprovante_path is not null
    or round(valor * 100) is distinct from c.total_centavos then
    update public.mp_checkout_inscricoes set situacao = 'revisao', pagamento_id = p_pagamento, aprovado_em = now()
      where inscricao_id = c.inscricao_id;
    return 'revisao';
  end if;

  update public.inscricoes set pago = true, valor_pago = p_centavos / 100.0 where id = i.id;
  update public.mp_checkout_inscricoes set situacao = 'confirmado', pagamento_id = p_pagamento, aprovado_em = now()
    where inscricao_id = c.inscricao_id;
  return 'confirmado';
end
$function$
;

CREATE OR REPLACE FUNCTION public.sync_vagas_ocupadas()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
begin
  if tg_op in ('UPDATE','DELETE') and old.vaga_id is not null then
    delete from public.vagas_ocupadas where edicao_id = old.edicao_id and vaga_id = old.vaga_id;
  end if;
  if tg_op in ('INSERT','UPDATE') and new.vaga_id is not null then
    insert into public.vagas_ocupadas (edicao_id, vaga_id, marca_nome, tamanho)
    values (new.edicao_id, new.vaga_id, (select nome from public.marcas where id = new.marca_id), new.tamanho)
    on conflict (edicao_id, vaga_id) do update set marca_nome = excluded.marca_nome, tamanho = excluded.tamanho;
  end if;
  return coalesce(new, old);
end $function$
;

CREATE OR REPLACE FUNCTION public.vincular_pre(p_pre uuid, p_marca uuid)
 RETURNS uuid
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare r public.pre_inscricoes;
begin
 select * into r from public.pre_inscricoes where id=p_pre for update;
 if auth.uid() is null or r.id is null or not coalesce(public.is_membro(public.org_da_edicao(r.edicao_id)),false) then raise exception 'Só a organização pode vincular'; end if;
 if not exists (select 1 from public.marcas m where m.id=p_marca and public.norm_nome(m.nome)=public.norm_nome(r.nome)) then raise exception 'Confira o nome cadastrado da marca antes de vincular'; end if;
 return public._vincular_pre(p_pre,p_marca);
end $function$
;

CREATE OR REPLACE FUNCTION public._vincular_pre(p_pre uuid, p_marca uuid)
 RETURNS uuid
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare r public.pre_inscricoes; m public.marcas; v_id uuid;
begin
  select * into r from public.pre_inscricoes where id = p_pre for update;
  if r.id is null then raise exception 'Pré-inscrição não encontrada'; end if;
  if r.inscricao_id is not null then
    if exists (select 1 from public.inscricoes where id=r.inscricao_id and marca_id=p_marca) then return r.inscricao_id; end if;
    raise exception 'Pré-inscrição já vinculada';
  end if;
  select * into m from public.marcas where id = p_marca;
  if m.id is null then raise exception 'Marca não encontrada'; end if;
  select id into v_id from public.inscricoes where edicao_id = r.edicao_id and marca_id = m.id;
  if v_id is null then
    insert into public.inscricoes (edicao_id, marca_id, dono, tamanho, dia_unico, status, pago, pago_sinal, valor_pago, ordem_pagamento, ciente_curadoria, criado_em)
    values (r.edicao_id, m.id, m.dono,
      case when (select coalesce(s.sem_metragem,false) from public.segmentos s where s.slug = m.segmento) then 'unico' else r.tamanho end,
      r.dia_unico, 'confirmada', r.pago, r.pago_sinal, r.valor_pago, r.ordem_pagamento, true, r.criado_em)
    returning id into v_id;
  else
    update public.inscricoes set status = 'confirmada', pago = (pago or r.pago), pago_sinal = (pago_sinal or r.pago_sinal),
      valor_pago = coalesce(r.valor_pago, valor_pago), ordem_pagamento = coalesce(r.ordem_pagamento, ordem_pagamento),
      tamanho = case when r.valor_pago is not null and tamanho <> 'unico' then r.tamanho else tamanho end,
      dia_unico = coalesce(r.dia_unico, dia_unico), criado_em = least(criado_em, r.criado_em)
    where id = v_id;
  end if;
  insert into public.decisoes (inscricao_id, decisao) values (v_id, 'confirmada')
    on conflict (inscricao_id) do update set decisao = 'confirmada', atualizado_em = now();
  if r.comprovante_path is not null then
    update public.inscricoes set comprovante_path = coalesce(comprovante_path, r.comprovante_path), comprovante_em = coalesce(comprovante_em, now()) where id = v_id;
  end if;
  update public.pre_inscricoes set inscricao_id = v_id where id = p_pre;
  return v_id;
end $function$
;

create trigger trg_vagas_ocupadas
after insert or delete or update of vaga_id,tamanho on public.inscricoes
for each row execute function public.sync_vagas_ocupadas();

revoke execute on function public._vincular_pre(uuid,uuid) from public;
revoke execute on function public.mp_registrar_pagamento_inscricao(uuid,text,text,integer,text,boolean,text) from public;
grant execute on function public.mp_registrar_pagamento_inscricao(uuid,text,text,integer,text,boolean,text) to service_role;
