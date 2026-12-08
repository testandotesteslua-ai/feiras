alter table public.inscricoes
  add column cancelamento_individual_em timestamptz,
  add column cancelamento_individual_motivo text,
  add column cancelamento_individual_por uuid,
  add column cancelamento_individual_modo text,
  drop constraint inscricoes_status_check,
  add constraint inscricoes_status_check check (status in ('recebida','confirmada','encerrada','cancelada')) not valid,
  add constraint inscricoes_cancelamento_individual_check check (
    (status = 'cancelada') = (cancelamento_individual_em is not null)
    and (cancelamento_individual_em is null or (
      cancelamento_individual_por is not null and cancelamento_individual_motivo is not null
      and cancelamento_individual_modo is not null and cancelamento_individual_modo in ('nada','reembolso','credito','provedor')
    ))
  ) not valid;

grant select (cancelamento_individual_em,cancelamento_individual_motivo,cancelamento_individual_modo)
on public.inscricoes to authenticated;

create function public.cn_proteger_cancelamento_individual()
returns trigger language plpgsql set search_path = '' as $$
begin
  if tg_op = 'DELETE' then
    if old.cancelamento_individual_em is not null and pg_trigger_depth() = 1 then
      raise exception 'O histórico da inscrição cancelada deve ser preservado' using errcode = '42501';
    end if;
    return old;
  end if;
  if tg_op = 'UPDATE' and old.cancelamento_individual_em is not null and
     (new.status,new.vaga_id,new.divide_com,new.cancelamento_individual_em,new.cancelamento_individual_motivo,
      new.cancelamento_individual_por,new.cancelamento_individual_modo)
       is distinct from
     (old.status,old.vaga_id,old.divide_com,old.cancelamento_individual_em,old.cancelamento_individual_motivo,
      old.cancelamento_individual_por,old.cancelamento_individual_modo) then
    raise exception 'O cancelamento individual já foi registrado' using errcode = '42501';
  end if;
  if current_user in ('anon','authenticated') and new.cancelamento_individual_em is not null and
    (tg_op = 'INSERT' or old.cancelamento_individual_em is null) then
    raise exception 'Use a confirmação de cancelamento da inscrição' using errcode = '42501';
  end if;
  return new;
end $$;

create trigger cn_proteger_cancelamento_individual
before insert or update or delete on public.inscricoes
for each row execute function public.cn_proteger_cancelamento_individual();
revoke all on function public.cn_proteger_cancelamento_individual() from public, anon, authenticated;

create function public.cn_cancelar_inscricao_individual(
  p_inscricao uuid, p_motivo text default null, p_modo text default null, p_valor_esperado numeric default null
) returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  i public.inscricoes%rowtype;
  e public.edicoes%rowtype;
  v_modos text[];
  v_valor numeric;
  v_provedor boolean;
  v_revertido boolean;
  v_aguardando boolean;
  v_motivo text := nullif(btrim(p_motivo),'');
  v_chave text := 'devolucao:' || p_inscricao;
  v_devolucoes integer;
begin
  select ee.* into e from public.edicoes ee join public.inscricoes ii on ii.edicao_id=ee.id
  where ii.id=p_inscricao and public.equipe_pode(ee.organizacao_id,'editar_dados');
  if not found then raise exception 'Sem permissão para cancelar essa inscrição' using errcode = '42501'; end if;

  if p_motivo is not null then
    select * into strict e from public.edicoes where id=e.id for no key update nowait;
    if not public.equipe_pode(e.organizacao_id,'editar_dados') then
      raise exception 'Sem permissão para cancelar essa inscrição' using errcode = '42501';
    end if;
    select * into strict i from public.inscricoes where id=p_inscricao and edicao_id=e.id for no key update nowait;
    perform 1 from public.mp_checkout_inscricoes where inscricao_id=i.id for no key update nowait;
  else
    select * into strict i from public.inscricoes where id=p_inscricao and edicao_id=e.id;
  end if;

  if i.status='cancelada' then return jsonb_build_object('cancelada',true); end if;
  if i.status<>'confirmada' or e.cancelada_em is not null or e.publicada_em is null then
    raise exception 'A inscrição precisa estar confirmada em uma edição ativa' using errcode = '22023';
  end if;

  select coalesce(bool_or(c.situacao='confirmado'),false),
    coalesce(bool_or(c.reversao_em is not null),false),
    coalesce(bool_or(c.situacao='pendente' or (c.situacao='revisao' and c.reversao_em is null)),false)
    into v_provedor,v_revertido,v_aguardando from public.mp_checkout_inscricoes c where c.inscricao_id=i.id;
  if v_aguardando or (i.comprovante_novo and not (i.pago or i.pago_sinal or i.isento)) then
    raise exception 'Concilie o pagamento ou comprovante pendente antes de cancelar.' using errcode = '22023';
  end if;

  v_valor := case when e.gratuita or i.isento or v_revertido or i.reembolsado_em is not null then 0
    else greatest(round(public.valor_recebido(i),2),0) end;
  if (v_valor>0 or v_provedor or v_revertido) and not public.cn_financeiro_pode(e.organizacao_id) then
    raise exception 'Este cancelamento exige permissão financeira' using errcode = '42501';
  end if;
  if v_valor>0 and (i.credito_destino is not null or exists (select 1 from public.reembolso_controle r
    where r.inscricao_id=i.id and r.status<>'pendente')) then
    raise exception 'Já existe uma devolução registrada. Confira o financeiro antes de cancelar.' using errcode = '22023';
  end if;

  v_modos := case when v_valor=0 then array['nada']
    when v_provedor then array['provedor']
    when coalesce(i.credito_usado,0)>0 then array['credito']
    else array['reembolso','credito'] end;
  if p_motivo is null then return jsonb_build_object('valor',v_valor,'modos',v_modos); end if;

  if v_motivo is null or char_length(v_motivo)>500 then
    raise exception 'Informe um motivo de até 500 caracteres.' using errcode = '22023';
  end if;
  if p_valor_esperado is distinct from v_valor or p_modo is null or not (p_modo=any(v_modos)) then
    raise exception 'O pagamento mudou. Revise os dados e confirme novamente.' using errcode = '22023';
  end if;

  select count(*) into v_devolucoes from cn_comercial.movimentos
  where organizacao_id=e.organizacao_id and (chave=v_chave or chave like v_chave || ':%');

  update public.inscricoes set status='cancelada', vaga_id=null, divide_com=null,
    cancelamento_individual_em=clock_timestamp(), cancelamento_individual_por=auth.uid(),
    cancelamento_individual_motivo=v_motivo, cancelamento_individual_modo=p_modo,
    cancel_valor=v_valor, cancel_escolha=case p_modo when 'credito' then 'credito' when 'provedor' then 'reembolso' end,
    cancel_escolhido_em=case when p_modo in ('credito','provedor') then clock_timestamp() end
  where id=i.id;
  -- Inscrições que compartilhavam o espaço mantêm a confirmação e podem escolher outra vaga.
  update public.inscricoes set divide_com=null where edicao_id=e.id and divide_com=i.id;

  if p_modo='credito' then perform public.aplicar_creditos_marca(i.marca_id); end if;
  perform public.push_evento('inscricao_cancelada',i.id,e.id);

  return jsonb_build_object('cancelada',true,'credito_comercial_devolvido',
    (select count(*)>v_devolucoes from cn_comercial.movimentos
      where organizacao_id=e.organizacao_id and (chave=v_chave or chave like v_chave || ':%')));
end $$;

revoke all on function public.cn_cancelar_inscricao_individual(uuid,text,text,numeric) from public,anon;
grant execute on function public.cn_cancelar_inscricao_individual(uuid,text,text,numeric) to authenticated;

CREATE OR REPLACE FUNCTION public.aplicar_creditos_marca(p_marca uuid)
 RETURNS integer
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare o record; t public.inscricoes; c numeric; nv numeric; n int := 0;
begin
  for o in select i.id, i.cancel_valor, e.organizacao_id from public.inscricoes i join public.edicoes e on e.id = i.edicao_id
    where i.marca_id = p_marca and (e.cancelada_em is not null or i.cancelamento_individual_em is not null) and coalesce(i.cancel_valor,0) > 0
      and i.credito_destino is null and i.reembolsado_em is null
      and not exists (select 1 from public.reembolso_controle r where r.inscricao_id = i.id and r.status <> 'pendente')
      and (i.cancel_escolha = 'credito' or (i.cancelamento_individual_em is null and i.cancel_escolha is null and coalesce(e.cancel_modo,'escolha') = 'escolha'
           and current_date > coalesce(e.cancel_prazo, current_date)))
    order by e.data, i.id for update of i skip locked
  loop
    t := null;
    select ii.* into t from public.inscricoes ii join public.edicoes ee on ee.id = ii.edicao_id
      where ii.marca_id = p_marca and ii.status = 'confirmada' and ee.organizacao_id = o.organizacao_id
        and ee.cancelada_em is null and coalesce(ee.data_fim, ee.data) >= current_date and not coalesce(ii.pago,false)
      order by ee.data, ii.id limit 1 for update of ii skip locked;
    if t.id is null then continue; end if;
    c := public.preco_cheio(t);
    nv := coalesce(t.valor_pago, case when t.pago_sinal then round(c/2,2) else 0 end) + o.cancel_valor;
    update public.inscricoes set valor_pago = nv, credito_usado = coalesce(credito_usado,0) + o.cancel_valor,
      pago = (nv >= c - 0.005), pago_sinal = (pago_sinal or nv >= c/2 - 0.005) where id = t.id;
    update public.inscricoes set credito_destino = t.id, cancel_escolha = coalesce(cancel_escolha,'credito') where id = o.id;
    n := n + 1;
  end loop;
  return n;
end $function$;

CREATE OR REPLACE FUNCTION public.escolher_cancelamento(p_inscricao uuid, p_escolha text, p_pix text DEFAULT NULL::text, p_titular text DEFAULT NULL::text)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare i public.inscricoes; e public.edicoes;
begin
  select * into i from public.inscricoes where id = p_inscricao and dono = auth.uid() for update;
  if i.id is null then raise exception 'Inscrição não encontrada'; end if;
  select * into e from public.edicoes where id = i.edicao_id;
  if i.cancelamento_individual_em is not null then
    if i.cancelamento_individual_modo <> 'reembolso' or p_escolha is distinct from 'reembolso' then
      raise exception 'A forma de devolução foi definida no cancelamento da inscrição';
    end if;
  elsif e.cancelada_em is null then raise exception 'Essa edição não foi cancelada'; end if;
  if coalesce(i.cancel_valor,0) <= 0 then raise exception 'Não tem valor a devolver nessa edição'; end if;
  if i.reembolsado_em is not null or exists (select 1 from public.reembolso_controle r
    where r.inscricao_id=i.id and r.status <> 'pendente') then raise exception 'O reembolso já foi feito'; end if;
  if i.credito_destino is not null then raise exception 'O crédito já foi usado'; end if;
  if p_escolha is null or p_escolha not in ('reembolso','credito') then raise exception 'Escolha reembolso ou crédito'; end if;
  if i.cancelamento_individual_em is null then
  if e.cancel_modo = 'credito' then raise exception 'A organização transformou o valor em crédito'; end if;
  if e.cancel_modo = 'nada' then raise exception 'Esse cancelamento não tem devolução'; end if;
  if e.cancel_modo = 'reembolso' and p_escolha <> 'reembolso' then raise exception 'A organização vai devolver no Pix. Informe sua chave'; end if;
  if e.cancel_modo = 'escolha' and current_date > coalesce(e.cancel_prazo, current_date) then raise exception 'O prazo pra escolher acabou. O valor virou crédito'; end if;
  end if;
  if p_escolha = 'reembolso' and (nullif(trim(p_pix),'') is null or nullif(trim(p_titular),'') is null) then
    raise exception 'Informe a chave Pix e o nome do titular';
  end if;
  update public.inscricoes set cancel_escolha = p_escolha, cancel_pix = case when p_escolha = 'reembolso' then trim(p_pix) end,
    cancel_titular = case when p_escolha = 'reembolso' then trim(p_titular) end, cancel_escolhido_em = now() where id = i.id;
  if p_escolha = 'credito' then perform public.aplicar_creditos_marca(i.marca_id); end if;
end $function$;

CREATE OR REPLACE FUNCTION public.marcar_reembolsado(p_inscricao uuid, p_feito boolean)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
DECLARE i public.inscricoes%rowtype;
BEGIN
 IF auth.uid() IS NULL OR NOT public.cn_financeiro_pode(public.org_da_inscricao(p_inscricao)) THEN
  RAISE EXCEPTION 'Sem permissão';
 END IF;
 SELECT * INTO i FROM public.inscricoes WHERE id=p_inscricao FOR UPDATE;
 IF NOT FOUND OR i.credito_destino IS NOT NULL OR (i.cancelamento_individual_em IS NOT NULL AND
   (i.cancelamento_individual_modo NOT IN ('reembolso','provedor') OR i.cancel_escolha IS DISTINCT FROM 'reembolso')) THEN
  RAISE EXCEPTION 'Inscrição inexistente ou reembolso não aplicável';
 END IF;
 INSERT INTO public.reembolso_controle(inscricao_id,status,atualizado_em,atualizado_por)
 VALUES (p_inscricao,CASE WHEN p_feito THEN 'declarado_manual' ELSE 'pendente' END,now(),auth.uid())
 ON CONFLICT (inscricao_id) DO UPDATE
 SET status=EXCLUDED.status, atualizado_em=now(), atualizado_por=auth.uid()
 WHERE public.reembolso_controle.status <> 'confirmado_provedor';
 IF NOT FOUND THEN RAISE EXCEPTION 'Reembolso já confirmado pelo provedor'; END IF;
END;
$function$;

CREATE OR REPLACE FUNCTION public.push_destinatarios(p_tipo text, p_ins uuid, p_ed uuid)
 RETURNS TABLE(user_id uuid)
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
  with e as (
    select * from public.edicoes
    where id=p_ed and publicada_em is not null and public.org_ativa(organizacao_id)
  ), inscricao as (
    select i.* from public.inscricoes i join e on e.id=i.edicao_id
    where p_ins is null or i.id=p_ins
  )
  select distinct x.user_id from (
    select m.user_id from e join public.membros_organizacao m on m.organizacao_id=e.organizacao_id
    where ((p_tipo in ('nova','novo_feedback') and e.cancelada_em is null and
            (m.papel='dona' or (m.papel='equipe' and m.pode_editar_dados)))
      or (p_tipo in ('comprovante','reembolso') and (m.papel='dona' or (m.papel='equipe' and m.pode_financas))))
      and exists(select 1 from inscricao where id=p_ins)
    union all select i.dono from inscricao i cross join e
    where (p_tipo='cancelada' and e.cancelada_em is not null and i.status in ('recebida','confirmada'))
       or (p_tipo='inscricao_cancelada' and i.id=p_ins and i.cancelamento_individual_em is not null)
       or (p_tipo='alteracao' and e.cancelada_em is null and i.status in ('recebida','confirmada'))
       or (p_tipo='reembolsado' and i.id=p_ins and i.reembolsado_em is not null)
       or (p_tipo in ('confirmada','mapa','vaga','pedir_feedback','lembrete_evento') and i.id=p_ins
            and e.cancelada_em is null and i.status='confirmada'
            and (p_tipo<>'mapa' or i.pago or i.pago_sinal or i.isento)
            and (p_tipo<>'vaga' or i.vaga_id is not null)
            and (p_tipo<>'pedir_feedback' or not exists(select 1 from public.feedbacks f where f.inscricao_id=i.id))
            and not exists(select 1 from public.mp_checkout_inscricoes c where c.inscricao_id=i.id and c.reversao_em is not null))
    union all select i.dono from e
    join public.edicoes anterior on anterior.organizacao_id=e.organizacao_id and anterior.id<>e.id
    join public.inscricoes i on i.edicao_id=anterior.id
    where e.cancelada_em is null and anterior.cancelada_em is null and anterior.publicada_em is not null
      and (p_tipo='edicao_nova' or (p_tipo='abertura' and e.inscricoes_abertas)) and i.status='confirmada'
  ) x where x.user_id is not null
$function$;

CREATE OR REPLACE FUNCTION public.push_evento(p_tipo text, p_ins uuid, p_ed uuid)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare v_org uuid; v_chave text;
begin
  select e.organizacao_id into v_org from public.edicoes e
  where e.id=p_ed and e.publicada_em is not null and public.org_ativa(e.organizacao_id)
    and (e.cancelada_em is null or p_tipo in ('cancelada','reembolsado','reembolso'));
  if not found then return; end if;
  v_chave := case
    when p_tipo in ('edicao_nova','abertura') then p_tipo || ':' || p_ed
    when p_tipo in ('lembrete_evento','pedir_feedback','reembolsado','inscricao_cancelada') then p_tipo || ':' || p_ins
  end;
  perform cn_notificacoes.enfileirar(
    jsonb_build_object('tipo',p_tipo,'inscricao_id',p_ins,'edicao_id',p_ed,'organizacao_id',v_org),v_chave);
end
$function$;

-- A confirmação vem do pagamento original, depois da verificação pelo webhook.
create function public.cn_confirmar_reembolso_cancelamento_mp()
returns trigger language plpgsql security definer set search_path = '' as $$
begin
  if new.reversao_status is distinct from 'refunded' or new.pagamento_id is null or not exists (
    select 1 from public.inscricoes i where i.id=new.inscricao_id
      and i.cancelamento_individual_modo='provedor' and i.status='cancelada'
  ) then return null; end if;

  insert into public.reembolso_controle(inscricao_id,status,confirmado_provedor_em,provedor_referencia)
  values (new.inscricao_id,'confirmado_provedor',new.reversao_em,new.pagamento_id)
  on conflict (inscricao_id) do update set status='confirmado_provedor',
    confirmado_provedor_em=excluded.confirmado_provedor_em, provedor_referencia=excluded.provedor_referencia, atualizado_em=clock_timestamp()
  where public.reembolso_controle.status <> 'confirmado_provedor';
  return null;
end $$;
revoke all on function public.cn_confirmar_reembolso_cancelamento_mp() from public,anon,authenticated;
create trigger cn_confirmar_reembolso_cancelamento_mp
after update of reversao_em on public.mp_checkout_inscricoes
for each row when (old.reversao_em is null and new.reversao_em is not null)
execute function public.cn_confirmar_reembolso_cancelamento_mp();
