-- Aplicar em homologação antes de publicar o frontend desta etapa.
alter table public.membros_organizacao
  add column pode_financas boolean not null default false,
  add column pode_ver_cpf_montagem boolean not null default false;

create function public.cn_financeiro_pode(p_org uuid)
returns boolean
language sql stable security definer set search_path = ''
as $$
  select p_org is not null and (select auth.uid()) is not null and (
    public.is_admin() or exists (
      select 1 from public.membros_organizacao m
      where m.organizacao_id = p_org and m.user_id = (select auth.uid())
        and (m.papel = 'dona' or (m.papel = 'equipe' and m.pode_financas))
    )
  );
$$;

create function public.cn_equipe_acessos(p_org uuid)
returns table(user_id uuid, pode_financas boolean, pode_ver_cpf_montagem boolean)
language sql stable security definer set search_path = ''
as $$
  select m.user_id, m.pode_financas, m.pode_ver_cpf_montagem from public.membros_organizacao m
  where m.organizacao_id = p_org and m.papel = 'equipe'
    and exists (
      select 1 from public.membros_organizacao d
      where d.organizacao_id = p_org and d.user_id = (select auth.uid()) and d.papel = 'dona'
    );
$$;

create function public.cn_salvar_permissoes_equipe(
  p_org uuid, p_user uuid, p_editar boolean, p_limpar boolean, p_financas boolean, p_cpf_montagem boolean
)
returns void
language plpgsql security definer set search_path = ''
as $$
begin
  perform public.salvar_permissoes_equipe(p_org, p_user, p_editar, p_limpar);
  update public.membros_organizacao
  set pode_financas = coalesce(p_financas, false),
      pode_ver_cpf_montagem = coalesce(p_cpf_montagem, false)
  where organizacao_id = p_org and user_id = p_user and papel = 'equipe';
end;
$$;

create function public.cn_cpf_montadores(p_ids uuid[])
returns table(id uuid, cpf text)
language sql stable security definer set search_path = ''
as $$
  select m.id, m.cpf from public.montadores m
  join public.inscricoes i on i.id=m.inscricao_id
  join public.edicoes e on e.id=i.edicao_id
  where cardinality(p_ids)<=200 and m.id=any(p_ids) and (select auth.uid()) is not null
    and (i.dono=(select auth.uid()) or public.is_admin() or exists (
      select 1 from public.membros_organizacao o
      where o.organizacao_id=e.organizacao_id and o.user_id=(select auth.uid())
        and (o.papel='dona' or (o.papel='equipe' and o.pode_ver_cpf_montagem))
    ));
$$;

create function public.cn_pix_edicao(p_edicao uuid)
returns text
language sql stable security definer set search_path = ''
as $$
  select e.chave_pix from public.edicoes e
  where e.id = p_edicao and (select auth.uid()) is not null
    and (
      public.cn_financeiro_pode(e.organizacao_id)
      or (e.cancelada_em is null and exists (
        select 1 from public.inscricoes i where i.edicao_id = e.id
          and i.dono = (select auth.uid()) and i.status = 'confirmada' and not i.pago and not i.isento
      ))
    );
$$;

create function public.cn_financeiro_inscricoes(p_ids uuid[])
returns table(id uuid, dados jsonb)
language sql stable security definer set search_path = ''
as $$
  select i.id, jsonb_build_object(
    'valor_pago', i.valor_pago, 'valor_combinado', i.valor_combinado,
    'conta_recebimento', case when public.cn_financeiro_pode(e.organizacao_id) then i.conta_recebimento end,
    'comprovante_path', i.comprovante_path, 'comprovante_em', i.comprovante_em,
    'comprovantes', i.comprovantes, 'comprovante_valor', i.comprovante_valor,
    'comprovante_data', i.comprovante_data, 'pagador_nome', i.pagador_nome,
    'cancel_valor', i.cancel_valor, 'cancel_pix', i.cancel_pix,
    'cancel_titular', i.cancel_titular, 'credito_usado', i.credito_usado,
    'pago_via_mp', exists (
      select 1 from public.mp_checkout_inscricoes c
      where c.inscricao_id = i.id and c.situacao = 'confirmado'
    )
  )
  from public.inscricoes i join public.edicoes e on e.id = i.edicao_id
  where cardinality(p_ids) <= 200 and i.id = any(p_ids)
    and (select auth.uid()) is not null
    and (i.dono = (select auth.uid()) or public.cn_financeiro_pode(e.organizacao_id));
$$;

create function public.cn_financeiro_pre_inscricoes(p_ids uuid[])
returns table(id uuid, dados jsonb)
language sql stable security definer set search_path = ''
as $$
  select i.id, jsonb_build_object('valor_pago', i.valor_pago, 'comprovante_path', i.comprovante_path)
  from public.pre_inscricoes i join public.edicoes e on e.id = i.edicao_id
  where cardinality(p_ids) <= 200 and i.id = any(p_ids)
    and public.cn_financeiro_pode(e.organizacao_id);
$$;

revoke all on function public.cn_financeiro_pode(uuid),
  public.cn_equipe_acessos(uuid), public.cn_salvar_permissoes_equipe(uuid,uuid,boolean,boolean,boolean,boolean),
  public.cn_cpf_montadores(uuid[]),
  public.cn_pix_edicao(uuid), public.cn_financeiro_inscricoes(uuid[]), public.cn_financeiro_pre_inscricoes(uuid[])
  from public, anon, authenticated;
grant execute on function public.cn_financeiro_pode(uuid),
  public.cn_equipe_acessos(uuid), public.cn_salvar_permissoes_equipe(uuid,uuid,boolean,boolean,boolean,boolean),
  public.cn_cpf_montadores(uuid[]),
  public.cn_pix_edicao(uuid), public.cn_financeiro_inscricoes(uuid[]), public.cn_financeiro_pre_inscricoes(uuid[])
  to authenticated;
