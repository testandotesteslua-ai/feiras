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

-- As três RPCs públicas seguem a mesma visibilidade da edição na API.
CREATE OR REPLACE FUNCTION public.disponibilidade_tamanhos(p_edicao uuid)
 RETURNS jsonb
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
  with e as (select * from public.edicoes where id = p_edicao and (public.org_ativa(organizacao_id) or public.is_membro(organizacao_id))),
  vis as (select v.* from public.mapa_vagas v, e where v.mapa_id = e.mapa_id and e.mapa_id is not null
          and not exists (select 1 from public.edicao_vagas_bloqueadas b where b.edicao_id = e.id and b.vaga_id = v.id)),
  mv as (select count(*) filter (where tamanho = '3m')::int v3, count(*) filter (where tamanho = '2m')::int v2,
                count(*) filter (where tamanho is not null)::int vt from vis),
  t as (select coalesce(e.total_espacos, (select count(*)::int from vis)) total, e.max_3m, e.vagas_dia_unico from e),
  c as (select count(*) filter (where tamanho = '3m' and status = 'confirmada' and divide_com is null)::int c3,
               count(*) filter (where tamanho = '2m' and status = 'confirmada' and divide_com is null)::int c2,
               count(*) filter (where dia_unico is not null and status in ('recebida','confirmada'))::int cd
        from public.inscricoes where edicao_id = p_edicao)
  select case when mv.vt > 0 then
    jsonb_build_object('total', mv.vt, 'max3', mv.v3, 'max2', mv.v2, 'conf3', c.c3, 'conf2', c.c2, 'pelo_mapa', true,
      'max_dia', t.vagas_dia_unico, 'usadas_dia', c.cd)
  else jsonb_build_object(
    'total', nullif(t.total, 0),
    'max3', case when nullif(t.total,0) is null then t.max_3m else least(coalesce(t.max_3m, t.total), greatest(t.total - c.c2, 0)) end,
    'max2', case when nullif(t.total,0) is null then null else greatest(t.total - c.c3, 0) end,
    'conf3', c.c3, 'conf2', c.c2,
    'max_dia', t.vagas_dia_unico, 'usadas_dia', c.cd) end
  from t, c, mv;
$function$;

CREATE OR REPLACE FUNCTION public.ocupacao_areas(p_edicao uuid)
 RETURNS TABLE(segmento text, marca_nome text, tamanho text)
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
  with acesso as (
    select e.mapa_id,
      public.is_membro(e.organizacao_id) or exists (
        select 1 from public.inscricoes participante
        where participante.edicao_id = e.id
          and participante.dono = (select auth.uid())
          and participante.status = 'confirmada'
      ) as pode_identificar
    from public.edicoes e
    where e.id = p_edicao
      and (public.org_ativa(e.organizacao_id) or public.is_membro(e.organizacao_id))
  )
  select m.segmento, case when a.pode_identificar then m.nome end as marca_nome, i.tamanho
  from public.inscricoes i
  join public.marcas m on m.id = i.marca_id
  cross join acesso a
  join public.mapas mp on mp.id = a.mapa_id
  where i.edicao_id = p_edicao and i.status = 'confirmada' and (i.pago or i.pago_sinal)
    and exists (
      select 1 from jsonb_array_elements(mp.areas) area where area->>'segmento' = m.segmento
    )
  order by marca_nome, m.segmento, i.tamanho;
$function$;

CREATE OR REPLACE FUNCTION public.vaga_numero_ed(p_edicao uuid, p_vaga uuid)
 RETURNS integer
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
  select n from (
    select v.id, row_number() over (order by v.numero)::int n
    from public.mapa_vagas v join public.edicoes e on e.mapa_id = v.mapa_id
    where e.id = p_edicao
      and (public.org_ativa(e.organizacao_id) or public.is_membro(e.organizacao_id))
      and not exists (select 1 from public.edicao_vagas_bloqueadas b where b.edicao_id = e.id and b.vaga_id = v.id)
  ) x where x.id = p_vaga;
$function$;

-- A assinatura comercial atual só controla renovação local.
CREATE OR REPLACE FUNCTION public.cn_comercial_cancelar(p_org uuid)
 RETURNS boolean
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
begin
  if not cn_comercial.dona(p_org) then raise exception 'Acesso restrito' using errcode = '42501'; end if;
  if not exists (select 1 from cn_comercial.homologacao where organizacao_id=p_org and compras_teste) then
    raise exception 'Conta fora da homologação' using errcode = '42501';
  end if;
  perform 1 from public.organizacoes where id=p_org for no key update;
  update cn_comercial.assinaturas set cancelamento_solicitado_em=coalesce(cancelamento_solicitado_em,clock_timestamp()), renovacao_automatica=false
  where organizacao_id=p_org and estado in ('ativa','inadimplente')
    and (cancelamento_solicitado_em is null or renovacao_automatica);
  return found;
end
$function$;

create index cn_visitantes_email_criado_em_idx on public.cn_visitantes (email, criado_em desc);

create or replace function public.cn_visitante_abrir(
  p_nome text, p_email text, p_perfil text, p_assunto text, p_descricao text
)
returns jsonb
language plpgsql security definer set search_path = ''
as $$
declare
  v_chamado uuid;
  v_codigo text;
  v_email text := lower(trim(p_email));
begin
  if auth.uid() is not null then raise exception 'Use o suporte da sua conta'; end if;
  if p_nome is null or length(trim(p_nome)) not between 3 and 150
    or v_email is null or length(v_email)>254 or v_email !~ '^[^[:space:]@]+@[^[:space:]@]+\.[^[:space:]@]+$'
    or p_perfil is null or p_perfil not in ('expositor','organizadora')
    or p_assunto is null or p_assunto not in ('Criar conta','Entrar na conta','Confirmar e-mail','Recuperar senha','Outro assunto')
    or p_descricao is null or length(trim(p_descricao)) not between 5 and 2000 then
    raise exception 'Confira os dados';
  end if;

  -- O limite é individual. Um conjunto de remetentes não esgota a cota de outro.
  perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended('colanessa:suporte:'||v_email,0));
  if (select count(*) from public.cn_visitantes where email=v_email and criado_em>now()-interval '1 hour')>=3 then
    raise exception 'Limite de solicitações para este e-mail. Tente mais tarde.' using errcode='22023';
  end if;

  v_codigo := replace(gen_random_uuid()::text,'-','')||replace(gen_random_uuid()::text,'-','');
  insert into public.cn_chamados(autor_id,tipo,assunto,descricao,categoria,perfil_origem)
  values(null,'suporte',p_assunto,trim(p_descricao),'conta',p_perfil) returning id into v_chamado;
  insert into public.cn_visitantes(chamado_id,nome,email,token_hash,criado_em)
  values(v_chamado,trim(p_nome),v_email,sha256(convert_to(v_codigo,'UTF8')),now());
  return jsonb_build_object('id',v_chamado,'codigo',v_codigo);
end;
$$;
