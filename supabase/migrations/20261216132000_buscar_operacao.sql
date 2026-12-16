create function public.cn_comercial_buscar_operacao(p_org uuid,p_operacao text)
returns jsonb language sql stable security definer set search_path = '' as $$
  select jsonb_build_object('id',p.id,'nome',p.nome,'estado',p.estado,'valor_centavos',p.valor_centavos)
  from cn_comercial.pagamentos m
  join cn_comercial.pedidos p on p.id=m.pedido_id
  join cn_comercial.homologacao h on h.organizacao_id=p.organizacao_id
  where p.organizacao_id=p_org and m.mp_id=p_operacao and p_operacao ~ '^[0-9]{1,24}$'
    and h.visualizacao and h.compras_teste and auth.uid() is not null
    and public.is_admin() and cn_comercial.dona(p_org)
$$;
revoke all on function public.cn_comercial_buscar_operacao(uuid,text) from public,anon;
grant execute on function public.cn_comercial_buscar_operacao(uuid,text) to authenticated;
