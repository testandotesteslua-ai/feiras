-- Verificação interna sem leitura de credenciais nem alteração de saldo.
create function public.cn_comercial_confere_preferencia_teste(p_pedido uuid, p_preferencia text)
returns boolean language sql stable security definer set search_path = '' as $$
  select exists (
    select 1 from cn_comercial.pedidos p
    join cn_comercial.homologacao h on h.organizacao_id = p.organizacao_id
    where p.id = p_pedido and p.checkout_iniciado_em is not null
      and h.compras_teste and h.visualizacao
      and p_preferencia ~ '^[0-9]+-[a-zA-Z0-9-]+$'
      and p.checkout_url in (
        'https://sandbox.mercadopago.com.br/checkout/v1/redirect?pref_id=' || p_preferencia,
        'https://sandbox.mercadopago.com/checkout/v1/redirect?pref_id=' || p_preferencia
      )
  )
$$;
revoke all on function public.cn_comercial_confere_preferencia_teste(uuid,text) from public,anon,authenticated;
grant execute on function public.cn_comercial_confere_preferencia_teste(uuid,text) to service_role;
