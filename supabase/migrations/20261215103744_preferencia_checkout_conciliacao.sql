create or replace function public.cn_comercial_pedido_para_conciliar(p_pedido uuid)
returns jsonb
language plpgsql stable security definer set search_path = ''
as $$
begin
  if auth.uid() is null or not public.is_admin() then
    raise exception 'Acesso restrito' using errcode = '42501';
  end if;
  return (
    select jsonb_build_object('criado_em',p.criado_em,
      'preferencia',substring(p.checkout_url from '[?&]pref_id=([0-9]+-[a-zA-Z0-9-]+)(&|$)'))
    from cn_comercial.pedidos p
    where p.id=p_pedido and p.checkout_iniciado_em is not null
  );
end
$$;

revoke all on function public.cn_comercial_pedido_para_conciliar(uuid)
  from public, anon, authenticated, service_role;
grant execute on function public.cn_comercial_pedido_para_conciliar(uuid) to authenticated;
