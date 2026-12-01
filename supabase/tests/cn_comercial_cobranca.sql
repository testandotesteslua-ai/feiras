begin;
do $$
declare
  org uuid := gen_random_uuid();
  outra uuid := gen_random_uuid();
  org_teste uuid;
  assinatura uuid;
  fundadores integer;
  pedido uuid;
  pedido_outro uuid;
  pessoa uuid;
  requisicao uuid := gen_random_uuid();
  pacote uuid := gen_random_uuid();
  pedido_pacote uuid;
  personalizada uuid := gen_random_uuid();
  instante timestamptz := clock_timestamp();
  mp text := '927260001';
begin
  if cn_comercial.preco_personalizado(3,150) <> 6997
    or cn_comercial.preco_personalizado(2,100) <> 4990 then
    raise exception 'Cálculo divergente do catálogo e da fórmula';
  end if;
  if exists (
    select 1 from generate_series(1,20) e
    cross join generate_series(25,1000,25) c
    where cn_comercial.preco_personalizado(e,c) <= 0
  ) then raise exception 'Preço não positivo'; end if;

  select dono into strict pessoa from public.marcas order by id limit 1;
  insert into public.organizacoes(id,slug,nome) values (org,org::text,'Teste A'),(outra,outra::text,'Teste B');
  insert into public.membros_organizacao(organizacao_id,user_id,papel) values(org,pessoa,'dona');
  perform set_config('request.jwt.claim.sub',pessoa::text,true);
  insert into cn_comercial.homologacao(organizacao_id,visualizacao) values(org,true);
  if (public.cn_comercial_gestao(org)->>'compras_teste')::boolean then
    raise exception 'Compras habilitadas por padrão';
  end if;
  begin
    perform public.cn_comercial_gestao(outra);
    raise exception 'Leitura cruzada permitida';
  exception when insufficient_privilege then null;
  end;
  if has_function_privilege('authenticated','public.cn_comercial_liquidar_teste(uuid,text,text,integer,timestamptz,text)','EXECUTE')
    or has_schema_privilege('authenticated','cn_comercial','USAGE') then
    raise exception 'Liquidação ou esquema privado expostos';
  end if;

  begin
    perform public.cn_comercial_novo_pedido(org,'essencial','pix',requisicao,4990);
    raise exception 'Compra fora de homologação';
  exception when insufficient_privilege then null;
  end;

  update cn_comercial.homologacao set compras_teste=true where organizacao_id=org;
  pedido := (public.cn_comercial_novo_pedido(org,'essencial','pix',requisicao,4990)->>'id')::uuid;
  pedido_outro := (public.cn_comercial_novo_pedido(org,'essencial','pix',requisicao,4990)->>'id')::uuid;
  if pedido is distinct from pedido_outro then raise exception 'Pedido duplicado'; end if;
  perform public.cn_comercial_checkout_teste(pedido);
  if public.cn_comercial_liquidar_teste(pedido,mp,'approved',4989,instante,'pix') <> 'divergente'
    or public.cn_comercial_liquidar_teste(pedido,mp,'approved',4990,instante,'cartao') <> 'divergente' then
    raise exception 'Pagamento divergente aceito';
  end if;
  if public.cn_comercial_liquidar_teste(pedido,mp,'pending',4990,instante,'pix') <> 'aguardando'
    or exists(select 1 from cn_comercial.lotes_creditos where organizacao_id=org) then
    raise exception 'Pagamento pendente concedeu créditos';
  end if;
  if public.cn_comercial_liquidar_teste(pedido,mp,'approved',4990,instante+interval '1 second','pix') <> 'pago'
    or public.cn_comercial_liquidar_teste(pedido,mp,'approved',4990,instante+interval '1 second','pix') <> 'duplicado_ou_desatualizado' then
    raise exception 'Liquidação não idempotente';
  end if;
  if (select count(*) from cn_comercial.lotes_creditos where organizacao_id=org) <> 2 then
    raise exception 'Quantidade incorreta de lotes';
  end if;
  if not public.cn_comercial_cancelar(org) or public.cn_comercial_cancelar(org) then
    raise exception 'Cancelamento não idempotente';
  end if;
  if (select sum(quantidade) from cn_comercial.lotes_creditos
      where organizacao_id=org and tipo='expositor' and expira_em>clock_timestamp()) is distinct from 100::bigint then
    raise exception 'Cancelamento removeu créditos do ciclo pago';
  end if;
  pedido_pacote := (public.cn_comercial_novo_pedido(org,'extra25','cartao',pacote,1290)->>'id')::uuid;
  perform public.cn_comercial_checkout_teste(pedido_pacote);
  if public.cn_comercial_liquidar_teste(pedido_pacote,'927260003','rejected',1290,instante,'cartao') <> 'aguardando' then
    raise exception 'Cartão recusado resultou em benefício';
  end if;
  if exists(select 1 from cn_comercial.lotes_creditos where organizacao_id=org and origem='pacote') then
    raise exception 'Cartão recusado concedeu pacote';
  end if;
  if public.cn_comercial_liquidar_teste(pedido_pacote,'927260004','approved',1290,instante,'cartao') <> 'pago' then
    raise exception 'Compra de pacote não processada';
  end if;
  if not exists(select 1 from cn_comercial.lotes_creditos
    where organizacao_id=org and origem='pacote' and quantidade=25 and ciclo_id is null
      and expira_em=emitido_em+interval '12 months') then
    raise exception 'Pacote não preservou 12 meses de validade após cancelamento';
  end if;

  begin
    perform public.cn_comercial_novo_pedido(org,'personalizado','pix',personalizada,6996,3,150);
    raise exception 'Preço diferente da cotação foi aceito';
  exception when invalid_parameter_value then null;
  end;
  pedido_outro := (public.cn_comercial_novo_pedido(org,'personalizado','pix',personalizada,6997,3,150)->>'id')::uuid;
  perform public.cn_comercial_checkout_teste(pedido_outro);
  if public.cn_comercial_liquidar_teste(pedido_outro,'927260002','approved',6997,instante,'pix') <> 'pago' then
    raise exception 'Renovação personalizada não liquidada';
  end if;
  if not exists (select 1 from cn_comercial.ciclos c
    where c.organizacao_id=org and c.plano_codigo is null and c.edicoes=3
      and c.capacidade=150 and c.preco_centavos=6997 and c.inicio>clock_timestamp()) then
    raise exception 'Novo plano não aplicado ao próximo ciclo';
  end if;
  for i in 1..15 loop
    org_teste := gen_random_uuid();
    insert into public.organizacoes(id,slug,nome) values(org_teste,org_teste::text,'Teste fundador ' || i);
    insert into cn_comercial.assinaturas(organizacao_id,estado,forma_pagamento)
      values(org_teste,'ativa','pix') returning id into assinatura;
    insert into cn_comercial.ciclos(assinatura_id,organizacao_id,plano_codigo,edicoes,capacidade,
      preco_centavos,inicio,fim,pago_em,referencia_pagamento)
    values(assinatura,org_teste,'essencial',2,100,4990,now(),now()+interval '1 month',now(),'teste-'||org_teste);
    perform cn_comercial.conceder_fundador(assinatura);
  end loop;
  select count(*) into fundadores from cn_comercial.fundadores;
  if fundadores <> 15 then raise exception 'Limite de fundadores incorreto'; end if;

  if public.cn_comercial_liquidar_teste(pedido,mp,'charged_back',4990,instante+interval '2 seconds','pix') <> 'revisao' then
    raise exception 'Contestação não encaminhada para revisão';
  end if;
  perform set_config('request.jwt.claim.sub',gen_random_uuid()::text,true);
  begin
    perform public.cn_comercial_pedido_para_conciliar(pedido);
    raise exception 'Conciliação liberada para usuário sem papel administrativo';
  exception when insufficient_privilege then null;
  end;
  if (select count(*) from cn_comercial.eventos_pagamento where mp_id=mp) <> 3 then
    raise exception 'Contestação sem histórico';
  end if;
end
$$;

rollback;
