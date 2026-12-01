begin;
do $$
declare
  org_a uuid := gen_random_uuid();
  org_b uuid := gen_random_uuid();
  evento_a uuid := gen_random_uuid();
  evento_b uuid := gen_random_uuid();
  evento_c uuid := gen_random_uuid();
  evento_d uuid := gen_random_uuid();
  lote_expiravel uuid;
  lote uuid;
  marca public.marcas%rowtype;
  chave_reserva uuid := gen_random_uuid();
  inscricao uuid := gen_random_uuid();
  inscricao_passada uuid := gen_random_uuid();
  atraso date := (now() at time zone 'America/Sao_Paulo')::date + 30;
begin
  insert into public.organizacoes(id, slug, nome)
  values (org_a, org_a::text, 'Teste comercial A'), (org_b, org_b::text, 'Teste comercial B');
  insert into public.edicoes(id, organizacao_id, data)
  values (evento_a, org_a, atraso), (evento_b, org_a, atraso),
         (evento_c, org_a, atraso), (evento_d, org_a, atraso);
  if not cn_comercial.publicar(org_a, evento_a) then raise exception 'Publicação gratuita'; end if;
  if cn_comercial.publicar(org_a, evento_a) then raise exception 'Publicação duplicada'; end if;
  if (select reservado from cn_comercial.saldos(org_a) where tipo='expositor') <> 100 then
    raise exception 'Capacidade gratuita incorreta';
  end if;
  begin
    perform cn_comercial.publicar(org_b, evento_a);
    raise exception 'Acesso indevido';
  exception when insufficient_privilege then null;
  end;
  begin
    perform cn_comercial.publicar(org_a, evento_b);
    raise exception 'P0002';
  exception when sqlstate 'P0001' then
    if sqlerrm <> 'Créditos insuficientes' then raise; end if;
  end;

  insert into cn_comercial.lotes_creditos(organizacao_id, origem, tipo, quantidade, expira_em, chave_origem)
  values (org_a, 'pacote', 'edicao', 2, now() + interval '12 months', 'teste-edicoes'),
         (org_a, 'pacote', 'expositor', 60, now() + interval '12 months', 'teste-longo');
  insert into cn_comercial.lotes_creditos(organizacao_id, origem, tipo, quantidade, emitido_em, expira_em, chave_origem)
  values (org_a, 'pacote', 'expositor', 40, now() - interval '2 days', now()+interval '1 day', 'teste-curto')
  returning id into lote_expiravel;

  begin
    perform cn_comercial.publicar(org_a, evento_d, 101);
    raise exception 'Publicação excedeu capacidade';
  exception when sqlstate 'P0001' then
    if sqlerrm <> 'Créditos insuficientes' then raise; end if;
  end;
  if (select livre from cn_comercial.saldos(org_a) where tipo='edicao') <> 2 then
    raise exception 'Publicação parcial debitou edição';
  end if;

  perform cn_comercial.publicar(org_a, evento_b, 70);
  perform cn_comercial.publicar(org_a, evento_c, 30);
  if (select sum(quantidade) from cn_comercial.reservas
      where edicao_id=evento_b and tipo='expositor') <> 70
    or (select sum(quantidade) from cn_comercial.reservas
        where edicao_id=evento_c and tipo='expositor') <> 30
    or cn_comercial.saldo_lote(lote_expiravel) <> 0 then
    raise exception 'Distribuição 70/30 ou ordenação por vencimento incorreta';
  end if;
  update cn_comercial.lotes_creditos set expira_em=now()-interval '1 day' where id=lote_expiravel;
  select id into strict lote from cn_comercial.reservas where lote_id=lote_expiravel and edicao_id=evento_b;
  if cn_comercial.saldo_reserva(lote) <> 40 then raise exception 'Perda indevida de reserva após vencimento'; end if;
  update public.edicoes set cancelada_em=now() where id=evento_b;
  perform cn_comercial.liberar_edicao_cancelada(org_a, evento_b);
  perform cn_comercial.liberar_edicao_cancelada(org_a, evento_b);
  if (select livre from cn_comercial.saldos(org_a) where tipo='expositor') <> 30
    or (select livre from cn_comercial.saldos(org_a) where tipo='edicao') <> 1 then
    raise exception 'Liberação duplicada ou retorno de crédito vencido';
  end if;
  select * into marca from public.marcas order by id limit 1;
  if not found then raise exception 'A suíte precisa de uma marca de teste'; end if;
  insert into public.inscricoes(id, edicao_id, marca_id, dono, tamanho, status)
  values (inscricao, evento_a, marca.id, marca.dono, '2m', 'confirmada'),
         (inscricao_passada, evento_c, marca.id, marca.dono, '2m', 'confirmada');
  if not cn_comercial.registrar_participacao(org_a, inscricao, false)
     or cn_comercial.registrar_participacao(org_a, inscricao, false) then
    raise exception 'Confirmação não idempotente';
  end if;
  if (select reservado from cn_comercial.saldos(org_a) where tipo='expositor') <> 129 then
    raise exception 'Consumo incorreto';
  end if;
  if not cn_comercial.registrar_participacao(org_a, inscricao, true)
     or cn_comercial.registrar_participacao(org_a, inscricao, true) then
    raise exception 'Devolução não idempotente';
  end if;
  if (select reservado from cn_comercial.saldos(org_a) where tipo='expositor') <> 130 then
    raise exception 'Devolução não repôs capacidade';
  end if;
  if not cn_comercial.registrar_participacao(org_a, inscricao, false)
     or cn_comercial.registrar_participacao(org_a, inscricao, false) then
    raise exception 'Reconfirmação não idempotente';
  end if;
  if (select reservado from cn_comercial.saldos(org_a) where tipo='expositor') <> 129 then
    raise exception 'Reconfirmação não consumiu crédito';
  end if;
  if not cn_comercial.registrar_participacao(org_a, inscricao, true)
     or cn_comercial.registrar_participacao(org_a, inscricao, true) then
    raise exception 'Segunda devolução não idempotente';
  end if;
  if (select reservado from cn_comercial.saldos(org_a) where tipo='expositor') <> 130 then
    raise exception 'Segunda devolução não repôs capacidade';
  end if;
  perform cn_comercial.registrar_participacao(org_a, inscricao_passada, false);
  update public.edicoes set data=atraso-31 where id=evento_c;
  begin
    perform cn_comercial.registrar_participacao(org_a, inscricao_passada, true);
    raise exception 'Devolução após realização';
  exception when invalid_parameter_value then null;
  end;
  if cn_comercial.encerrar_edicao(org_a,evento_c) <> 1 then raise exception 'Encerramento não liberou sobra'; end if;
  if cn_comercial.encerrar_edicao(org_a,evento_c) <> 0 then raise exception 'Encerramento duplicado'; end if;
  perform cn_comercial.publicar(org_a,evento_d);
  if not cn_comercial.reservar_capacidade(org_a,evento_d,30,chave_reserva) then
    raise exception 'Reserva incremental não aplicada';
  end if;
  if cn_comercial.reservar_capacidade(org_a,evento_d,30,chave_reserva) then
    raise exception 'Reserva incremental duplicada';
  end if;
  if (select livre from cn_comercial.saldos(org_a) where tipo='expositor') <> 29 then
    raise exception 'Saldo incorreto depois do encerramento e da reserva incremental';
  end if;
  if (select sum(livre + reservado) from cn_comercial.saldos(org_b)) <> 0 then
    raise exception 'Vazamento entre organizações';
  end if;
  if has_function_privilege('anon','cn_comercial.publicar(uuid,uuid,integer)','EXECUTE')
     or has_function_privilege('authenticated','cn_comercial.publicar(uuid,uuid,integer)','EXECUTE')
     or has_function_privilege('service_role','cn_comercial.publicar(uuid,uuid,integer)','EXECUTE') then
    raise exception 'Motor acessível por papel de API';
  end if;
end
$$;

rollback;
