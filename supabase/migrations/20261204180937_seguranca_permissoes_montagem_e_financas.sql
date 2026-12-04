-- Proposta para revisão conjunta antes da aplicação no Supabase oficial.
-- A política permissiva existente continua autorizando a leitura e a operação
-- do titular. Estas políticas adicionam a verificação individual para gravações.
create policy "montagem: equipe autorizada insere"
  on public.montagem as restrictive for insert to authenticated
  with check (
    public.equipe_pode(public.org_da_inscricao(inscricao_id), 'editar_dados')
    or exists (
      select 1 from public.inscricoes i
      where i.id = montagem.inscricao_id and i.dono = (select auth.uid())
    )
  );

create policy "montagem: equipe autorizada edita"
  on public.montagem as restrictive for update to authenticated
  using (
    public.equipe_pode(public.org_da_inscricao(inscricao_id), 'editar_dados')
    or exists (
      select 1 from public.inscricoes i
      where i.id = montagem.inscricao_id and i.dono = (select auth.uid())
    )
  )
  with check (
    public.equipe_pode(public.org_da_inscricao(inscricao_id), 'editar_dados')
    or exists (
      select 1 from public.inscricoes i
      where i.id = montagem.inscricao_id and i.dono = (select auth.uid())
    )
  );

create policy "montagem: equipe autorizada exclui"
  on public.montagem as restrictive for delete to authenticated
  using (
    public.equipe_pode(public.org_da_inscricao(inscricao_id), 'limpeza_dados')
    or exists (
      select 1 from public.inscricoes i
      where i.id = montagem.inscricao_id and i.dono = (select auth.uid())
    )
  );

-- A proteção existente cobre alterações. Valide também dados recebidos na
-- criação, antes do gatilho ins_gratuita aplicar as regras da edição.
create function public.proteger_financas_na_criacao_inscricao()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if current_user in ('anon', 'authenticated') and (
    new.pago is true or new.pago_sinal is true or new.isento is true
    or new.valor_pago is not null or new.cancel_valor is not null
    or new.credito_destino is not null or new.reembolsado_em is not null
    or new.credito_usado is not null
  ) then
    raise exception 'Use a operação autorizada para registrar dados financeiros'
      using errcode = '42501';
  end if;
  return new;
end;
$$;

revoke all on function public.proteger_financas_na_criacao_inscricao()
  from public, anon, authenticated;

create trigger a_proteger_financas_na_criacao_inscricao
  before insert on public.inscricoes
  for each row execute function public.proteger_financas_na_criacao_inscricao();

-- Mantém a assinatura usada pela Edge Function. O limite superior é definido
-- no servidor e a contagem para o mesmo usuário é serializada.
create or replace function public.registrar_uso_ia(p_limite integer default 15)
returns integer
language plpgsql security definer
set search_path = ''
as $$
declare
  v_uid uuid := auth.uid();
  v_org uuid;
  v_quantidade integer;
  v_limite integer := greatest(1, least(coalesce(p_limite, 15), 15));
begin
  if v_uid is null then
    raise exception 'Entre na sua conta' using errcode = '42501';
  end if;

  select organizacao_id into v_org
  from public.membros_organizacao where user_id = v_uid
  order by organizacao_id limit 1;
  if v_org is null and not public.is_admin() then
    raise exception 'Apenas a organização pode usar a leitura por IA' using errcode = '42501';
  end if;

  perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended('colanessa:uso_ia:' || v_uid::text, 0));
  select count(*) into v_quantidade from public.ia_usos
  where user_id = v_uid and criado_em > now() - interval '1 day';
  if v_quantidade >= v_limite then
    raise exception 'Limite diário de leitura atingido' using errcode = '22023';
  end if;

  insert into public.ia_usos (user_id, organizacao_id) values (v_uid, v_org);
  return v_limite - v_quantidade - 1;
end;
$$;

revoke all on function public.registrar_uso_ia(integer) from public, anon;
grant execute on function public.registrar_uso_ia(integer) to authenticated;
