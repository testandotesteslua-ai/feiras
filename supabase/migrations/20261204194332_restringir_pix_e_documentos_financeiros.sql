-- Aplicar somente depois de publicar o frontend e a Edge Function legada
-- que já usam as projeções compatíveis com esta migration.
-- Mantém RLS e as permissões de tabelas para papéis de serviço intactas.
revoke select on public.edicoes, public.inscricoes, public.pre_inscricoes, public.montadores from public, anon, authenticated;
revoke select (cpf) on public.montadores from public, anon, authenticated;
grant select (id, inscricao_id, nome) on public.montadores to authenticated;
revoke select (chave_pix) on public.edicoes from public, anon, authenticated;
revoke select (
  valor_pago, valor_combinado, conta_recebimento, comprovante_path, comprovante_em,
  comprovantes, comprovante_valor, comprovante_data, pagador_nome,
  cancel_valor, cancel_pix, cancel_titular, credito_usado
) on public.inscricoes from public, anon, authenticated;
revoke select (valor_pago, comprovante_path) on public.pre_inscricoes from public, anon, authenticated;

grant select (
  id, organizacao_id, titulo, data, data_fim, data_montagem, local, endereco,
  capa_url, mapa_id, horario_montagem, horario_feira, horario_desmontagem,
  preco_2m, preco_3m, preco_unico, preco_dia, valor_estacionamento, video_estacionamento_url,
  regras, link_fotos, whatsapp_organizacao, link_pagamento, permite_sinal, vencimento_restante,
  inscricoes_abertas, abre_inscricoes_em, aviso_abertura_enviado, prazo_escolha_vaga,
  total_espacos, max_3m, permite_dia_unico, dia_unico_liberado, vagas_dia_unico,
  mesas_total, cadeiras_total, roleta, roleta_limite, criado_em, obs_estacionamento,
  edital_url, edital_nome, externa, cancelada_em, motivo_cancelamento, cancel_prazo,
  credito_edicao_id, sem_mapa, premio_nome, cidade, tipo, perguntas, gratuita,
  cancel_modo, cancel_pct, exigir_identificacao_montagem, acao_descricao
) on public.edicoes to anon, authenticated;

grant select (
  id, edicao_id, marca_id, dono, tamanho, status, produtos, estrutura, dia_unico,
  ciente_curadoria, monta_no_dia, isento, pago, pago_sinal, ordem_pagamento,
  comprovante_novo, vaga_id, roleta, roleta_itens, criado_em, dias_combinados,
  monta_respondido, divide_com, gazebo, cancel_escolha, cancel_escolhido_em,
  reembolsado_em, credito_destino, categoria, respostas
) on public.inscricoes to authenticated;

grant select (
  id, edicao_id, nome, segmento_txt, tamanho, dia_unico, pago, pago_sinal,
  ordem_pagamento, inscricao_id, criado_em
) on public.pre_inscricoes to authenticated;

-- Checa o vínculo da inscrição ou pré-inscrição para o mesmo objeto do bucket.
-- A autorização de leitura do titular independe da autorização da equipe.
create function public.cn_acesso_comprovante(p_nome text, p_gravacao boolean)
returns boolean
language sql stable security definer set search_path = ''
as $$
  select (select auth.uid()) is not null and case
    when split_part(p_nome, '/', 1) = 'pre' then exists (
      select 1 from public.pre_inscricoes i join public.edicoes e on e.id = i.edicao_id
      where i.id = public.uuid_ou_nulo(split_part(p_nome, '/', 2))
        and public.cn_financeiro_pode(e.organizacao_id)
        and (not p_gravacao or public.equipe_pode(e.organizacao_id,'editar_dados'))
    )
    else exists (
      select 1 from public.inscricoes i join public.edicoes e on e.id = i.edicao_id
      where i.id = public.uuid_ou_nulo(split_part(p_nome, '/', 2))
        and i.dono::text = split_part(p_nome, '/', 1)
        and (
          i.dono = (select auth.uid())
          or (public.cn_financeiro_pode(e.organizacao_id)
            and (not p_gravacao or public.equipe_pode(e.organizacao_id,'editar_dados')))
        )
    )
  end;
$$;
revoke all on function public.cn_acesso_comprovante(text,boolean) from public, anon, authenticated;
grant execute on function public.cn_acesso_comprovante(text,boolean) to authenticated;

create policy "comprovantes: leitura financeira ou do titular"
  on storage.objects as restrictive for select to authenticated
  using (bucket_id <> 'comprovantes' or public.cn_acesso_comprovante(name,false));
create policy "comprovantes: envio financeiro ou do titular"
  on storage.objects as restrictive for insert to authenticated
  with check (bucket_id <> 'comprovantes' or public.cn_acesso_comprovante(name,true));
create policy "comprovantes: edição financeira ou do titular"
  on storage.objects as restrictive for update to authenticated
  using (bucket_id <> 'comprovantes' or public.cn_acesso_comprovante(name,true))
  with check (bucket_id <> 'comprovantes' or public.cn_acesso_comprovante(name,true));
create policy "comprovantes: exclusão financeira"
  on storage.objects as restrictive for delete to authenticated
  using (bucket_id <> 'comprovantes' or (
    public.cn_acesso_comprovante(name,false)
    and public.cn_financeiro_pode(public.org_da_inscricao(public.uuid_ou_nulo(split_part(name,'/',2))))
  ));

-- Permissões concedidas devem passar pela RPC da proprietária.
create function public.cn_proteger_permissao_financeira()
returns trigger
language plpgsql set search_path = ''
as $$
begin
  if current_user in ('anon','authenticated') and (
    (tg_op = 'INSERT' and (new.pode_financas or new.pode_ver_cpf_montagem))
    or (tg_op = 'UPDATE' and row(old.pode_financas,old.pode_ver_cpf_montagem)
      is distinct from row(new.pode_financas,new.pode_ver_cpf_montagem))
  ) then
    raise exception 'Use a gestão autorizada de equipe' using errcode = '42501';
  end if;
  return new;
end;
$$;
create trigger cn_proteger_permissao_financeira
  before insert or update of pode_financas, pode_ver_cpf_montagem on public.membros_organizacao
  for each row execute function public.cn_proteger_permissao_financeira();

create function public.cn_proteger_campos_financeiros()
returns trigger
language plpgsql set search_path = ''
as $$
declare
  v_org uuid;
begin
  if current_user not in ('anon','authenticated') then return new; end if;
  if tg_table_name = 'edicoes' then
    v_org := new.organizacao_id;
    if tg_op = 'INSERT' and new.chave_pix is null then return new; end if;
    if tg_op = 'UPDATE' and old.chave_pix is not distinct from new.chave_pix then return new; end if;
    if tg_op = 'UPDATE' and not public.cn_financeiro_pode(old.organizacao_id) then
      raise exception 'Acesso financeiro restrito' using errcode = '42501';
    end if;
  else
    v_org := public.org_da_edicao(new.edicao_id);
    if tg_op = 'INSERT' and new.comprovante_path is null then return new; end if;
    if tg_op = 'UPDATE' and not public.cn_financeiro_pode(public.org_da_edicao(old.edicao_id)) then
      raise exception 'Acesso financeiro restrito' using errcode = '42501';
    end if;
  end if;
  if not public.cn_financeiro_pode(v_org) then
    raise exception 'Acesso financeiro restrito' using errcode = '42501';
  end if;
  return new;
end;
$$;
create trigger cn_proteger_pix_edicao
  before insert or update of chave_pix on public.edicoes
  for each row execute function public.cn_proteger_campos_financeiros();
create trigger cn_proteger_campos_financeiros_inscricao
  before update of conta_recebimento, valor_combinado, comprovante_path, comprovante_em, comprovante_novo,
    comprovantes, comprovante_valor, comprovante_data, pagador_nome on public.inscricoes
  for each row execute function public.cn_proteger_campos_financeiros();
create trigger cn_proteger_comprovante_pre_inscricao
  before insert or update of comprovante_path on public.pre_inscricoes
  for each row execute function public.cn_proteger_campos_financeiros();

revoke all on function public.cn_proteger_permissao_financeira(), public.cn_proteger_campos_financeiros()
  from public, anon, authenticated;

create function public.cn_proteger_destino_e_credito()
returns trigger
language plpgsql set search_path = ''
as $$
begin
  if current_user in ('anon','authenticated') and (
    old.cancel_pix is distinct from new.cancel_pix
    or old.cancel_titular is distinct from new.cancel_titular
    or old.cancel_escolha is distinct from new.cancel_escolha
    or old.cancel_escolhido_em is distinct from new.cancel_escolhido_em
    or old.credito_usado is distinct from new.credito_usado
  ) then
    raise exception 'Use a operação autorizada de reembolso ou crédito' using errcode = '42501';
  end if;
  return new;
end;
$$;

create trigger cn_proteger_destino_e_credito
  before update of cancel_pix, cancel_titular, cancel_escolha, cancel_escolhido_em, credito_usado on public.inscricoes
  for each row execute function public.cn_proteger_destino_e_credito();
revoke all on function public.cn_proteger_destino_e_credito() from public, anon, authenticated;

create function public.cn_proteger_cancelamento_edicao()
returns trigger
language plpgsql set search_path = ''
as $$
begin
  if current_user in ('anon','authenticated') then
    if tg_op = 'INSERT' then
      if new.cancelada_em is not null then
        raise exception 'Use a operação autorizada de cancelamento' using errcode = '42501';
      end if;
    elsif row(old.cancelada_em,old.cancel_modo,old.cancel_pct,old.cancel_prazo,old.motivo_cancelamento,old.credito_edicao_id)
      is distinct from
      row(new.cancelada_em,new.cancel_modo,new.cancel_pct,new.cancel_prazo,new.motivo_cancelamento,new.credito_edicao_id) then
      raise exception 'Use a operação autorizada de cancelamento' using errcode = '42501';
    end if;
  end if;
  return new;
end;
$$;
create trigger cn_proteger_cancelamento_edicao
  before insert or update of cancelada_em, cancel_modo, cancel_pct, cancel_prazo, motivo_cancelamento, credito_edicao_id
  on public.edicoes for each row execute function public.cn_proteger_cancelamento_edicao();
revoke all on function public.cn_proteger_cancelamento_edicao() from public, anon, authenticated;

-- As rotinas existentes conservam as regras de negócio e passam a checar o papel financeiro.
CREATE OR REPLACE FUNCTION public.cancelar_edicao(p_edicao uuid, p_motivo text, p_prazo date, p_credito uuid DEFAULT NULL::uuid, p_modo text DEFAULT 'escolha'::text, p_pct numeric DEFAULT 100)
 RETURNS integer
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare r record; n int := 0; v_pct numeric := coalesce(p_pct,100); m uuid;
begin
  if not (public.cn_financeiro_pode(public.org_da_edicao(p_edicao))
    and public.equipe_pode(public.org_da_edicao(p_edicao),'editar_dados')) then
    raise exception 'Acesso financeiro e edição da organização são necessários' using errcode = '42501';
  end if;
  if p_modo not in ('escolha','reembolso','credito','nada') then raise exception 'Modo de cancelamento inválido'; end if;
  if v_pct < 0 or v_pct > 100 then raise exception 'O percentual tem que ser entre 0 e 100'; end if;
  if p_modo = 'nada' then v_pct := 0; end if;
  update public.edicoes set cancelada_em = now(), motivo_cancelamento = nullif(trim(p_motivo),''),
    cancel_prazo = case when p_modo in ('escolha','reembolso') then p_prazo end, credito_edicao_id = null,
    cancel_modo = p_modo, cancel_pct = v_pct,
    inscricoes_abertas = false, abre_inscricoes_em = null where id = p_edicao and cancelada_em is null;
  if not found then raise exception 'Edição não encontrada ou já cancelada'; end if;
  update public.inscricoes i set cancel_valor = round(public.valor_recebido(i) * v_pct / 100, 2),
    cancel_escolha = case when p_modo = 'credito' and public.valor_recebido(i) * v_pct > 0 then 'credito' end,
    cancel_escolhido_em = case when p_modo = 'credito' then now() end
    where i.edicao_id = p_edicao and i.status in ('recebida','confirmada');
  if p_modo = 'credito' then
    for m in select distinct marca_id from public.inscricoes where edicao_id = p_edicao and cancel_escolha = 'credito' loop
      perform public.aplicar_creditos_marca(m);
    end loop;
  end if;
  for r in select id from public.inscricoes where edicao_id = p_edicao and status in ('recebida','confirmada') loop
    perform public.push_evento('cancelada', r.id, p_edicao); n := n + 1;
  end loop;
  return n;
end $function$;

CREATE OR REPLACE FUNCTION public.desfazer_cancelamento(p_edicao uuid)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
begin
  if not (public.cn_financeiro_pode(public.org_da_edicao(p_edicao))
    and public.equipe_pode(public.org_da_edicao(p_edicao),'editar_dados')) then
    raise exception 'Acesso financeiro e edição da organização são necessários' using errcode = '42501';
  end if;
  if exists (select 1 from public.inscricoes where edicao_id = p_edicao and (reembolsado_em is not null or credito_destino is not null)) then
    raise exception 'Já tem reembolso feito ou crédito usado. Não dá pra desfazer';
  end if;
  update public.edicoes set cancelada_em = null, motivo_cancelamento = null, cancel_prazo = null, credito_edicao_id = null,
    cancel_modo = 'escolha', cancel_pct = 100 where id = p_edicao;
  update public.inscricoes set cancel_valor = null, cancel_escolha = null, cancel_pix = null, cancel_titular = null, cancel_escolhido_em = null
    where edicao_id = p_edicao;
end $function$;

CREATE OR REPLACE FUNCTION public.total_pago_edicao(p_edicao uuid)
 RETURNS TABLE(inscricoes integer, pagantes integer, total numeric)
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
begin
  if not public.cn_financeiro_pode(public.org_da_edicao(p_edicao)) then raise exception 'Sem permissão'; end if;
  return query select count(*)::int, count(*) filter (where public.valor_recebido(i) > 0)::int, coalesce(sum(public.valor_recebido(i)),0)
    from public.inscricoes i where i.edicao_id = p_edicao and i.status in ('recebida','confirmada');
end $function$;

CREATE OR REPLACE FUNCTION public.marcar_reembolsado(p_inscricao uuid, p_feito boolean)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
BEGIN
 IF auth.uid() IS NULL OR NOT public.cn_financeiro_pode(public.org_da_inscricao(p_inscricao)) THEN
  RAISE EXCEPTION 'Sem permissão';
 END IF;
 IF NOT EXISTS (SELECT 1 FROM public.inscricoes WHERE id=p_inscricao AND credito_destino IS NULL) THEN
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

CREATE OR REPLACE FUNCTION public.salvar_leitura_comprovante(p_inscricao uuid, p_path text, p_pagador text, p_valor numeric, p_data text)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare arr jsonb; tot numeric; pg text;
begin
  if not public.cn_financeiro_pode(public.org_da_inscricao(p_inscricao)) then raise exception 'Apenas a organização'; end if;
  select coalesce(jsonb_agg(case when x->>'path' = p_path then x || jsonb_build_object('pagador',coalesce(nullif(p_pagador,''),x->>'pagador'),'valor',p_valor,'data',p_data,'lido',true) else x end), '[]'::jsonb)
    into arr from public.inscricoes i, jsonb_array_elements(i.comprovantes) x where i.id = p_inscricao;
  select sum((x->>'valor')::numeric), (array_agg(x->>'pagador') filter (where coalesce(x->>'pagador','') <> ''))[1] into tot, pg from jsonb_array_elements(arr) x;
  update public.inscricoes set comprovantes = arr, comprovante_valor = tot, pagador_nome = coalesce(pagador_nome, pg) where id = p_inscricao;
end $function$;

CREATE OR REPLACE FUNCTION public.escolher_cancelamento(p_inscricao uuid, p_escolha text, p_pix text DEFAULT NULL::text, p_titular text DEFAULT NULL::text)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare i public.inscricoes; e public.edicoes;
begin
  select * into i from public.inscricoes where id = p_inscricao and dono = auth.uid();
  if i.id is null then raise exception 'Inscrição não encontrada'; end if;
  select * into e from public.edicoes where id = i.edicao_id;
  if e.cancelada_em is null then raise exception 'Essa edição não foi cancelada'; end if;
  if coalesce(i.cancel_valor,0) <= 0 then raise exception 'Não tem valor a devolver nessa edição'; end if;
  if i.reembolsado_em is not null then raise exception 'O reembolso já foi feito'; end if;
  if i.credito_destino is not null then raise exception 'O crédito já foi usado'; end if;
  if p_escolha is null or p_escolha not in ('reembolso','credito') then raise exception 'Escolha reembolso ou crédito'; end if;
  if e.cancel_modo = 'credito' then raise exception 'A organização transformou o valor em crédito'; end if;
  if e.cancel_modo = 'nada' then raise exception 'Esse cancelamento não tem devolução'; end if;
  if e.cancel_modo = 'reembolso' and p_escolha <> 'reembolso' then raise exception 'A organização vai devolver no Pix. Informe sua chave'; end if;
  if e.cancel_modo = 'escolha' and current_date > coalesce(e.cancel_prazo, current_date) then raise exception 'O prazo pra escolher acabou. O valor virou crédito'; end if;
  if p_escolha = 'reembolso' and (nullif(trim(p_pix),'') is null or nullif(trim(p_titular),'') is null) then
    raise exception 'Informe a chave Pix e o nome do titular';
  end if;
  update public.inscricoes set cancel_escolha = p_escolha, cancel_pix = case when p_escolha = 'reembolso' then trim(p_pix) end,
    cancel_titular = case when p_escolha = 'reembolso' then trim(p_titular) end, cancel_escolhido_em = now() where id = i.id;
  if p_escolha = 'credito' then perform public.aplicar_creditos_marca(i.marca_id); end if;
end $function$;

CREATE OR REPLACE FUNCTION public.vincular_pre(p_pre uuid, p_marca uuid)
 RETURNS uuid
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare r public.pre_inscricoes;
begin
 select * into r from public.pre_inscricoes where id=p_pre for update;
 if auth.uid() is null or r.id is null or not public.equipe_pode(public.org_da_edicao(r.edicao_id),'editar_dados') then
   raise exception 'A permissão para editar dados é necessária para vincular' using errcode = '42501';
 end if;
 if (r.pago or r.pago_sinal or coalesce(r.valor_pago,0) > 0 or r.comprovante_path is not null)
   and not public.cn_financeiro_pode(public.org_da_edicao(r.edicao_id)) then
   raise exception 'Acesso financeiro restrito' using errcode = '42501';
 end if;
 if not exists (select 1 from public.marcas m where m.id=p_marca and public.norm_nome(m.nome)=public.norm_nome(r.nome)) then raise exception 'Confira o nome cadastrado da marca antes de vincular'; end if;
 return public._vincular_pre(p_pre,p_marca);
end $function$;
