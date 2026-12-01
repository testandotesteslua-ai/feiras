alter table cn_comercial.pedidos alter column codigo drop not null;
alter table cn_comercial.pedidos add column versao_precificacao integer not null default 1 check (versao_precificacao > 0);
alter table cn_comercial.pedidos add constraint cn_pedido_personalizado_mensal check (
  codigo is not null or (
    modalidade='mensal' and edicoes between 1 and 20 and capacidade between 25 and 1000 and capacidade % 25=0
  )
);

drop function public.cn_comercial_novo_pedido(uuid,text,text,uuid);

create function public.cn_comercial_novo_pedido(
  p_org uuid, p_codigo text, p_meio text, p_requisicao uuid, p_valor_esperado integer,
  p_edicoes integer default null, p_capacidade integer default null
)
returns jsonb
language plpgsql security definer set search_path = ''
as $$
declare
  v_produto cn_comercial.catalogo%rowtype;
  v_pedido cn_comercial.pedidos%rowtype;
  v_versao integer;
begin
  if not cn_comercial.dona(p_org) or not exists (
    select 1 from cn_comercial.homologacao where organizacao_id=p_org and compras_teste
  ) then raise exception 'Acesso restrito à homologação' using errcode = '42501'; end if;
  if p_meio is null or p_meio not in ('pix','cartao') or p_requisicao is null
     or p_codigo is null or p_valor_esperado is null or p_valor_esperado <= 0 then
    raise exception 'Dados de pedido inválidos' using errcode = '22023';
  end if;
  perform 1 from public.organizacoes where id=p_org for no key update;
  select * into v_pedido from cn_comercial.pedidos where organizacao_id=p_org and requisicao=p_requisicao;
  if found then
    if coalesce(v_pedido.codigo,'personalizado') is distinct from p_codigo or v_pedido.meio <> p_meio
      or v_pedido.valor_centavos <> p_valor_esperado
      or (p_codigo='personalizado' and (
        v_pedido.edicoes is distinct from p_edicoes or v_pedido.capacidade is distinct from p_capacidade
      )) then
      raise exception 'Chave reutilizada com outra oferta' using errcode = '22023';
    end if;
    return jsonb_build_object('id',v_pedido.id,'valor_centavos',v_pedido.valor_centavos);
  end if;

  select versao into strict v_versao from cn_comercial.precificacao;
  if p_codigo='personalizado' then
    v_produto.modalidade := 'mensal';
    v_produto.nome := 'Personalizável';
    v_produto.edicoes := p_edicoes;
    v_produto.capacidade := p_capacidade;
    v_produto.validade_meses := 1;
    v_produto.lancamento_centavos := cn_comercial.preco_personalizado(p_edicoes,p_capacidade);
  else
    if p_edicoes is not null or p_capacidade is not null then
      raise exception 'Oferta predefinida não recebe parâmetros' using errcode = '22023';
    end if;
    select * into v_produto from cn_comercial.catalogo where codigo=p_codigo and modalidade <> 'experimental';
    if not found then raise exception 'Oferta indisponível' using errcode = '22023'; end if;
  end if;
  if v_produto.lancamento_centavos <> p_valor_esperado then
    raise exception 'O preço mudou desde a cotação' using errcode = '22023';
  end if;
  if v_produto.modalidade='mensal' then
    if exists (select 1 from cn_comercial.pedidos
        where organizacao_id=p_org and modalidade='mensal' and estado='aberto'
          and criado_em > clock_timestamp()-interval '45 minutes')
       or exists (select 1 from cn_comercial.ciclos
        where organizacao_id=p_org and pago_em is not null and inicio>clock_timestamp()) then
      raise exception 'Já existe renovação em aberto ou paga para o próximo ciclo' using errcode = '22023';
    end if;
  end if;

  insert into cn_comercial.pedidos(organizacao_id,solicitado_por,requisicao,codigo,modalidade,
    nome,edicoes,capacidade,valor_centavos,validade_meses,meio,versao_precificacao,criado_em)
  values(p_org,auth.uid(),p_requisicao,v_produto.codigo,v_produto.modalidade,
    v_produto.nome,v_produto.edicoes,v_produto.capacidade,v_produto.lancamento_centavos,v_produto.validade_meses,p_meio,v_versao,clock_timestamp())
  returning * into v_pedido;
  return jsonb_build_object('id',v_pedido.id,'valor_centavos',v_pedido.valor_centavos);
end
$$;

revoke all on function public.cn_comercial_novo_pedido(uuid,text,text,uuid,integer,integer,integer)
  from public, anon, authenticated, service_role;
grant execute on function public.cn_comercial_novo_pedido(uuid,text,text,uuid,integer,integer,integer) to authenticated;
