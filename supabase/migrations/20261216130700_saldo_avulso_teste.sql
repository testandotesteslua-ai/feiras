alter table cn_comercial.pagamentos add column if not exists meio_efetivo text;
CREATE OR REPLACE FUNCTION public.cn_comercial_liquidar_teste(p_pedido uuid, p_pagamento text, p_estado text, p_valor integer, p_atualizado timestamp with time zone, p_meio text)
 RETURNS text
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
 SET "TimeZone" TO 'America/Sao_Paulo'
AS $function$
declare
  v_p cn_comercial.pedidos%rowtype;
  v_a cn_comercial.assinaturas%rowtype;
  v_ciclo uuid;
  v_inicio timestamptz;
  v_fim timestamptz;
  v_agora timestamptz := clock_timestamp();
  v_linha integer;
begin
  select * into v_p from cn_comercial.pedidos where id=p_pedido;
  if not found or v_p.checkout_iniciado_em is null then return 'desconhecido'; end if;
  perform 1 from public.organizacoes where id=v_p.organizacao_id for no key update;
  select * into strict v_p from cn_comercial.pedidos where id=p_pedido for update;
  if v_p.valor_centavos is distinct from p_valor or (v_p.meio is distinct from p_meio and not coalesce((
      p_meio='saldo' and v_p.modalidade='avulso' and v_p.meio in ('cartao','pix')
      and public.cn_comercial_confere_preferencia_teste(p_pedido,split_part(v_p.checkout_url,'?pref_id=',2))
    ),false)) or p_estado is null or p_atualizado is null then return 'divergente'; end if;
  insert into cn_comercial.pagamentos as m (mp_id,pedido_id,estado,valor_centavos,atualizado_em,meio_efetivo)
  values (p_pagamento,p_pedido,p_estado,p_valor,p_atualizado,p_meio)
  on conflict (mp_id) do update set estado=excluded.estado,atualizado_em=excluded.atualizado_em
  where (m.meio_efetivo is null or m.meio_efetivo=excluded.meio_efetivo) and m.pedido_id=excluded.pedido_id and m.atualizado_em<excluded.atualizado_em;
  get diagnostics v_linha = row_count;
  if v_linha=0 then return 'duplicado_ou_desatualizado'; end if;
  insert into cn_comercial.eventos_pagamento(mp_id,estado,atualizado_em)
  values(p_pagamento,p_estado,p_atualizado);
  if p_estado in ('refunded','charged_back','in_mediation') then
    update cn_comercial.pedidos set estado='revisao' where id=p_pedido;
    return 'revisao';
  end if;
  if p_estado <> 'approved' then return 'aguardando'; end if;
  if v_p.pago_em is not null then
    if not exists (
      select 1 from cn_comercial.lotes_creditos where organizacao_id=v_p.organizacao_id
        and chave_origem='mp-teste:' || p_pagamento
    ) then update cn_comercial.pedidos set estado='revisao' where id=p_pedido; end if;
    return 'ja_pago';
  end if;
  if v_p.estado <> 'aberto' or p_atualizado > v_p.criado_em + interval '45 minutes' then
    update cn_comercial.pedidos set estado='revisao' where id=p_pedido;
    return 'revisao';
  end if;

  v_inicio := v_agora;
  if v_p.modalidade='mensal' then
    select * into v_a from cn_comercial.assinaturas where organizacao_id=v_p.organizacao_id
      and estado in ('ativa','inadimplente','pendente') for update;
    if found then
      select greatest(v_inicio,max(fim)) into v_inicio from cn_comercial.ciclos
        where assinatura_id=v_a.id and pago_em is not null;
      if v_inicio > v_agora + interval '1 month' then
        update cn_comercial.pedidos set estado='revisao' where id=p_pedido;
        return 'revisao';
      end if;
      if (v_a.cancelamento_solicitado_em is not null and v_a.cancelamento_solicitado_em > v_p.criado_em)
         or v_a.renovacao_automatica then
        update cn_comercial.pedidos set estado='revisao' where id=p_pedido;
        return 'revisao';
      end if;
      if exists(select 1 from cn_comercial.ciclos where assinatura_id=v_a.id and pago_em is not null)
         and not exists(select 1 from cn_comercial.ciclos where assinatura_id=v_a.id and pago_em is not null
          and fim+case when v_a.cancelamento_solicitado_em is null then interval '7 days' else interval '0' end > v_agora) then
        update cn_comercial.assinaturas set estado='encerrada' where id=v_a.id;
        update cn_comercial.fundadores set perdido_em=v_agora where assinatura_id=v_a.id and perdido_em is null;
        v_a.id := null;
      end if;
    end if;
    if v_a.id is null then
      insert into cn_comercial.assinaturas(organizacao_id,estado,forma_pagamento)
      values(v_p.organizacao_id,'ativa',v_p.meio) returning * into v_a;
    else
      update cn_comercial.assinaturas set estado='ativa',forma_pagamento=v_p.meio,cancelamento_solicitado_em=null
      where id=v_a.id;
    end if;
    v_fim := v_inicio + make_interval(months => v_p.validade_meses);
    insert into cn_comercial.ciclos (assinatura_id,organizacao_id,plano_codigo,edicoes,capacidade,
      preco_centavos,inicio,fim,pago_em,referencia_pagamento)
    values (v_a.id,v_p.organizacao_id,v_p.codigo,v_p.edicoes,v_p.capacidade,
      v_p.valor_centavos,v_inicio,v_fim,v_agora,'mp-teste:' || p_pagamento)
    returning id into v_ciclo;
    perform cn_comercial.conceder_fundador(v_a.id);
  else
    v_fim := v_inicio + make_interval(months => v_p.validade_meses);
  end if;

  insert into cn_comercial.lotes_creditos (organizacao_id,ciclo_id,origem,tipo,quantidade,emitido_em,expira_em,chave_origem)
  select v_p.organizacao_id,v_ciclo,v_p.modalidade,v.tipo,v.quantidade,v_inicio,v_fim,'mp-teste:' || p_pagamento
  from (values ('edicao',v_p.edicoes),('expositor',v_p.capacidade)) v(tipo,quantidade) where v.quantidade>0;
  update cn_comercial.pedidos set estado='pago',pago_em=v_agora where id=p_pedido;
  return 'pago';
end
$function$;
revoke all on function public.cn_comercial_liquidar_teste(uuid,text,text,integer,timestamptz,text) from public,anon,authenticated;
grant execute on function public.cn_comercial_liquidar_teste(uuid,text,text,integer,timestamptz,text) to service_role;
