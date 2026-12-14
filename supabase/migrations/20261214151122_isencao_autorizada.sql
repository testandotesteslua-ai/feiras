create or replace function public.cn_definir_isencao(p_inscricao uuid,p_isento boolean)
returns void language plpgsql security definer set search_path='' as $$
declare i public.inscricoes%rowtype;
begin
  select x.* into i from public.inscricoes x join public.edicoes e on e.id=x.edicao_id
  where x.id=p_inscricao and public.cn_financeiro_pode(e.organizacao_id)
    and public.org_ativa(e.organizacao_id) and e.cancelada_em is null
    and e.arquivada_em is null and not coalesce(e.gratuita,false)
    and x.status='confirmada' for update of x;
  if not found or p_isento is null then
    raise exception 'Isenção indisponível ou sem permissão financeira' using errcode='42501';
  end if;
  if coalesce(i.isento,false)=p_isento then return; end if;
  if (i.pago and not coalesce(i.isento,false)) or i.pago_sinal or coalesce(i.valor_pago,0)<>0
    or i.comprovante_path is not null or i.comprovante_novo or i.vaga_id is not null
    or coalesce(i.comprovantes::jsonb,'[]'::jsonb) <> '[]'::jsonb
    or exists(select from public.mp_checkout_inscricoes c where c.inscricao_id=i.id)
  then raise exception 'Confira pagamentos, comprovantes, checkout ou vaga antes de alterar a isenção'; end if;
  update public.inscricoes set isento=p_isento,pago=p_isento where id=i.id;
end $$;
revoke all on function public.cn_definir_isencao(uuid,boolean) from public,anon,authenticated;
grant execute on function public.cn_definir_isencao(uuid,boolean) to authenticated;
