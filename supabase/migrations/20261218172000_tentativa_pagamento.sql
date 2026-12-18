CREATE OR REPLACE FUNCTION public.cn_comercial_buscar_operacao(p_org uuid, p_operacao text)
 RETURNS jsonb
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
  select jsonb_build_object('id',p.id,'nome',p.nome,'estado',p.estado,'valor_centavos',p.valor_centavos,'tentativa',m.estado)
  from cn_comercial.pagamentos m
  join cn_comercial.pedidos p on p.id=m.pedido_id
  join cn_comercial.homologacao h on h.organizacao_id=p.organizacao_id
  where p.organizacao_id=p_org and m.mp_id=p_operacao and p_operacao ~ '^[0-9]{1,24}$'
    and h.visualizacao and h.compras_teste and auth.uid() is not null
    and public.is_admin() and cn_comercial.dona(p_org)
$function$;

CREATE OR REPLACE FUNCTION public.cn_comercial_gestao(p_org uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
begin
  if not cn_comercial.dona(p_org) or not exists (
    select 1 from cn_comercial.homologacao where organizacao_id=p_org and visualizacao
  ) then raise exception 'Acesso restrito' using errcode = '42501'; end if;
  return jsonb_build_object(
    'compras_teste', coalesce((select compras_teste from cn_comercial.homologacao where organizacao_id = p_org), false),
    'saldos', (select jsonb_agg(to_jsonb(s)) from cn_comercial.saldos(p_org) s),
    'assinatura', (
      select jsonb_build_object('id',s.id,'estado',s.estado,'forma_pagamento',s.forma_pagamento,
        'cancelamento_solicitado_em',s.cancelamento_solicitado_em,
        'fim',(select max(c.fim) from cn_comercial.ciclos c where c.assinatura_id=s.id and c.pago_em is not null),
        'plano',(select c.plano_codigo from cn_comercial.ciclos c
          where c.assinatura_id=s.id and c.pago_em is not null and c.inicio <= now()
          order by c.inicio desc limit 1))
      from cn_comercial.assinaturas s where s.organizacao_id=p_org order by s.criado_em desc limit 1
    ),
    'fundador', (
      select jsonb_build_object('vaga',f.vaga,'concedido_em',f.concedido_em)
      from cn_comercial.fundadores f join cn_comercial.assinaturas s on s.id=f.assinatura_id
      where f.organizacao_id=p_org and f.perdido_em is null and s.estado in ('ativa','inadimplente')
        and (select max(c.fim) from cn_comercial.ciclos c where c.assinatura_id=s.id and c.pago_em is not null)
          + case when s.cancelamento_solicitado_em is null then interval '7 days' else interval '0' end > now()
    ),
    'pedidos', (select coalesce(jsonb_agg(to_jsonb(t) order by t.criado_em desc), '[]'::jsonb) from (
      select id,nome,estado,meio,valor_centavos,criado_em,
        (select m.estado from cn_comercial.pagamentos m where m.pedido_id=p.id
         order by m.atualizado_em desc,m.registrado_em desc,m.mp_id desc limit 1) tentativa
      from cn_comercial.pedidos p
      where organizacao_id=p_org order by criado_em desc limit 30
    ) t),
    'avisos_capacidade', (select coalesce(jsonb_agg(to_jsonb(t)), '[]'::jsonb) from (
      select e.id,e.titulo,sum(r.quantidade) reservado, sum(r.quantidade-cn_comercial.saldo_reserva(r.id)) utilizado
      from cn_comercial.reservas r join public.edicoes e on e.id=r.edicao_id
      where r.organizacao_id=p_org and r.tipo='expositor' and e.cancelada_em is null
        and coalesce(e.data_fim,e.data) >= (now() at time zone 'America/Sao_Paulo')::date
      group by e.id having sum(r.quantidade-cn_comercial.saldo_reserva(r.id)) * 100 >= sum(r.quantidade) * 80
    ) t)
  );
end
$function$;
