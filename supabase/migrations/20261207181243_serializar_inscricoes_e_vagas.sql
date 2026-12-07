-- A mesma trava da Etapa 03 serializa curadoria, capacidade física e liberação.
-- NOWAIT evita inverter a ordem de bloqueio entre operações antigas e a edição.
create or replace function public.checar_limite_tamanho()
returns trigger
language plpgsql security definer set search_path = ''
as $$
declare
  e public.edicoes%rowtype;
  v_segmento text;
  v_categoria text;
  v_limite integer;
  v_contagem integer;
  v_total integer;
  v_mapa_total integer;
  v_mapa_tamanho integer;
  v_dia date;
  v_vaga public.mapa_vagas%rowtype;
  v_convidada_id uuid;
  v_altera_espaco boolean;
  v_ativa boolean;
begin
  if tg_op = 'UPDATE' and
    (new.status,new.tamanho,new.divide_com,new.dia_unico,new.dias_combinados,new.categoria,new.vaga_id)
    is not distinct from
    (old.status,old.tamanho,old.divide_com,old.dia_unico,old.dias_combinados,old.categoria,old.vaga_id)
  then return new; end if;

  select * into strict e from public.edicoes where id = new.edicao_id for no key update nowait;
  if tg_op = 'UPDATE' and old.status = 'confirmada' and new.status is distinct from 'confirmada' then
    new.vaga_id := null;
  end if;
  if e.cancelada_em is not null then
    if tg_op = 'UPDATE' and new.status is not distinct from old.status and new.vaga_id is null
       and (new.tamanho,new.divide_com,new.dia_unico,new.dias_combinados,new.categoria) is not distinct from
           (old.tamanho,old.divide_com,old.dia_unico,old.dias_combinados,old.categoria) then return new; end if;
    if tg_op = 'INSERT' or new.status = 'confirmada' or new.vaga_id is not null then
      raise exception 'A edição foi cancelada' using errcode = '22023';
    end if;
  end if;
  -- Soltar uma vaga continua possível mesmo com capacidade ou configuração legada.
  if tg_op = 'UPDATE' and new.vaga_id is null and
    (new.status,new.tamanho,new.divide_com,new.dia_unico,new.dias_combinados,new.categoria)
    is not distinct from
    (old.status,old.tamanho,old.divide_com,old.dia_unico,old.dias_combinados,old.categoria)
  then return new; end if;

  if new.status in ('recebida','confirmada') then
    if new.dia_unico is not null and
      (not coalesce(e.permite_dia_unico,false) or new.dia_unico is distinct from e.dia_unico_liberado
       or new.dia_unico not between e.data and coalesce(e.data_fim,e.data)) then
      raise exception 'Esse dia não está liberado para participação avulsa' using errcode = '22023';
    end if;
    if cardinality(new.dias_combinados) <> (select count(distinct d) from unnest(new.dias_combinados) d)
       or exists (
      select 1 from unnest(new.dias_combinados) d
      where d is null or d not between e.data and coalesce(e.data_fim,e.data)
    ) then raise exception 'Os dias combinados precisam estar dentro da edição' using errcode = '22023'; end if;

    v_dia := case when cardinality(new.dias_combinados) = 1 then new.dias_combinados[1]
                  when coalesce(cardinality(new.dias_combinados),0) = 0 then new.dia_unico end;
    if v_dia = e.dia_unico_liberado and e.vagas_dia_unico is not null then
      select count(*) into v_contagem from public.inscricoes i
      where i.edicao_id = e.id and i.id <> new.id and i.status in ('recebida','confirmada')
        and not exists (select 1 from public.mp_checkout_inscricoes c where c.inscricao_id = i.id and c.reversao_em is not null)
        and case when cardinality(i.dias_combinados) = 1 then i.dias_combinados[1]
                 when coalesce(cardinality(i.dias_combinados),0) = 0 then i.dia_unico end = v_dia;
      if v_contagem >= e.vagas_dia_unico then
        raise exception 'As vagas avulsas para esse dia esgotaram' using errcode = 'P0001';
      end if;
    end if;
  end if;

  select m.segmento into v_segmento from public.marcas m where m.id = new.marca_id;
  v_categoria := coalesce(nullif(btrim(new.categoria),''), v_segmento);
  if new.divide_com is not null and (tg_op = 'INSERT' or old.divide_com is distinct from new.divide_com
    or (new.status = 'confirmada' and old.status <> 'confirmada')) then
    if not public.equipe_pode(e.organizacao_id,'editar_dados') then
      raise exception 'Sem permissão para compartilhar espaços' using errcode = '42501';
    end if;
    if new.status <> 'confirmada' or new.vaga_id is not null or not exists (
      select 1 from public.inscricoes h
      where h.id = new.divide_com and h.edicao_id = e.id and h.id <> new.id
        and h.status = 'confirmada' and h.divide_com is null
    ) or exists (
      select 1 from public.inscricoes i where i.id <> new.id and i.status = 'confirmada'
        and (i.divide_com = new.id or i.divide_com = new.divide_com)
    ) then raise exception 'Compartilhamento exige duas inscrições confirmadas e uma única vaga' using errcode = '22023'; end if;
  end if;

  v_ativa := new.status = 'confirmada' and not exists (
    select 1 from public.mp_checkout_inscricoes c where c.inscricao_id = new.id and c.reversao_em is not null
  );
  if new.vaga_id is not null then
    if not v_ativa or new.divide_com is not null then
      raise exception 'A inscrição não pode ocupar uma vaga própria' using errcode = '22023';
    end if;
    select * into v_vaga from public.mapa_vagas v where v.id = new.vaga_id and v.mapa_id = e.mapa_id;
    if not found or exists (
      select 1 from public.edicao_vagas_bloqueadas b where b.edicao_id = e.id and b.vaga_id = new.vaga_id
    ) then raise exception 'Essa vaga não está disponível nessa edição' using errcode = '22023'; end if;
    if (v_vaga.so_2m and new.tamanho = '3m')
       or (v_vaga.tamanho is not null and new.tamanho in ('2m','3m') and v_vaga.tamanho <> new.tamanho)
    then raise exception 'Essa vaga é de outro tamanho' using errcode = '22023'; end if;
  end if;

  if not v_ativa then return new; end if;
  if tg_op = 'UPDATE' and (new.status,new.categoria) is not distinct from (old.status,old.categoria) then
    v_limite := null;
  else
    select c.limite into v_limite from public.edicao_cotas c
    where c.edicao_id = e.id and c.segmento = v_categoria;
  end if;
  if v_limite is not null then
    select count(*) into v_contagem from public.inscricoes i left join public.marcas m on m.id = i.marca_id
    where i.edicao_id = e.id and i.id <> new.id and i.status = 'confirmada'
      and coalesce(nullif(btrim(i.categoria),''),m.segmento) = v_categoria
      and not exists (select 1 from public.mp_checkout_inscricoes c where c.inscricao_id = i.id and c.reversao_em is not null);
    if v_contagem >= v_limite then
      raise exception 'A cota dessa categoria está cheia' using errcode = 'P0001';
    end if;
  end if;

  v_altera_espaco := tg_op = 'INSERT' or
    (new.status,new.tamanho,new.divide_com) is distinct from (old.status,old.tamanho,old.divide_com);
  if not v_altera_espaco or exists (
    select 1 from public.inscricoes h where h.id = new.divide_com and h.status = 'confirmada'
      and not exists (select 1 from public.mp_checkout_inscricoes c where c.inscricao_id = h.id and c.reversao_em is not null)
  ) then return new; end if;

  select count(*), count(*) filter (where v.tamanho = new.tamanho or
    (v.tamanho is null and (new.tamanho <> '3m' or not coalesce(v.so_2m,false))))
  into v_mapa_total, v_mapa_tamanho
  from public.mapa_vagas v where v.mapa_id = e.mapa_id
    and not exists (select 1 from public.edicao_vagas_bloqueadas b where b.edicao_id=e.id and b.vaga_id=v.id);
  if not exists (select 1 from public.mapa_vagas where mapa_id = e.mapa_id) then
    v_mapa_total := null;
    v_mapa_tamanho := null;
  end if;
  v_limite := least(nullif(e.total_espacos,0), v_mapa_total);
  if new.tamanho = '3m' then
    v_mapa_tamanho := least(e.max_3m, v_mapa_tamanho);
  elsif new.tamanho = 'unico' then
    v_mapa_tamanho := null;
  end if;
  -- Um anfitrião que volta a ser confirmado ocupa o mesmo espaço de sua convidada.
  select i.id into v_convidada_id from public.inscricoes i
  where i.divide_com = new.id and i.status = 'confirmada'
    and not exists (select 1 from public.mp_checkout_inscricoes c where c.inscricao_id = i.id and c.reversao_em is not null)
  order by i.id limit 1;
  select count(*),count(*) filter (where i.tamanho = new.tamanho)
  into v_total,v_contagem from public.inscricoes i
  where i.edicao_id = e.id and i.status = 'confirmada' and i.id <> new.id
    and i.id is distinct from v_convidada_id
    and not exists (select 1 from public.mp_checkout_inscricoes c where c.inscricao_id = i.id and c.reversao_em is not null)
    and not exists (
      select 1 from public.inscricoes h where h.id = i.divide_com and h.id <> new.id and h.status = 'confirmada'
        and not exists (select 1 from public.mp_checkout_inscricoes c where c.inscricao_id = h.id and c.reversao_em is not null)
    );
  if v_limite is not null and v_total >= v_limite then
    raise exception 'A edição atingiu o total de espaços' using errcode = 'P0001';
  end if;
  if v_mapa_tamanho is not null and v_contagem >= v_mapa_tamanho then
    raise exception 'Os espaços desse tamanho já estão confirmados' using errcode = 'P0001';
  end if;
  return new;
end
$$;

-- Disponibilidade exibida no app e usada pela inscrição pública.
-- Mantém a visibilidade do PR #15 e inclui a regra de rascunhos do PR #16.
create or replace function public.disponibilidade_tamanhos(p_edicao uuid)
returns jsonb
language sql stable security definer set search_path = ''
as $$
  with e as (
    select id,mapa_id,total_espacos,max_3m,vagas_dia_unico,dia_unico_liberado,cancelada_em
    from public.edicoes where id = p_edicao
      and (public.is_membro(organizacao_id) or (publicada_em is not null and public.org_ativa(organizacao_id)))
  ), mapa as (
    select count(v.id)::integer as total,
      count(v.id) filter (where not coalesce(v.so_2m,false) and (v.tamanho = '3m' or v.tamanho is null))::integer as m3,
      count(v.id) filter (where v.tamanho = '2m' or v.tamanho is null)::integer as m2
    from e join public.mapa_vagas v on v.mapa_id = e.mapa_id
    where not exists (select 1 from public.edicao_vagas_bloqueadas b where b.edicao_id=e.id and b.vaga_id=v.id)
  ), ativos as (
    select i.* from e join public.inscricoes i on i.edicao_id=e.id
    where e.cancelada_em is null and i.status in ('recebida','confirmada')
      and not exists (select 1 from public.mp_checkout_inscricoes c where c.inscricao_id=i.id and c.reversao_em is not null)
  ), ocupacao as (
    select count(*) filter (where a.status='confirmada' and h.id is null)::integer as usados,
      count(*) filter (where a.status='confirmada' and h.id is null and a.tamanho='2m')::integer as c2,
      count(*) filter (where a.status='confirmada' and h.id is null and a.tamanho='3m')::integer as c3,
      count(*) filter (where case when cardinality(a.dias_combinados)=1 then a.dias_combinados[1]
        when coalesce(cardinality(a.dias_combinados),0)=0 then a.dia_unico end = e.dia_unico_liberado)::integer as cd
    from e cross join ativos a left join ativos h on h.id=a.divide_com and h.status='confirmada'
  ), totais as (
    select e.*, o.*, m2, m3,
      exists (select 1 from public.mapa_vagas v where v.mapa_id=e.mapa_id) as pelo_mapa,
      least(nullif(e.total_espacos,0),case when exists (
        select 1 from public.mapa_vagas v where v.mapa_id=e.mapa_id) then m.total end) as limite
    from e cross join mapa m cross join ocupacao o
  )
  select jsonb_build_object(
    'total', limite, 'conf2', c2, 'conf3', c3, 'pelo_mapa', pelo_mapa,
    'max2', least(case when pelo_mapa then m2 end,case when limite is not null then c2 + greatest(limite-usados,0) end),
    'max3', least(max_3m,case when pelo_mapa then m3 end,
                    case when limite is not null then c3 + greatest(limite-usados,0) end),
    'max_dia', vagas_dia_unico, 'usadas_dia', cd
  ) from totais
$$;

drop trigger trg_limite_tamanho on public.inscricoes;
create trigger trg_limite_tamanho
before insert or update of status,tamanho,divide_com,dia_unico,dias_combinados,categoria,vaga_id
on public.inscricoes for each row execute function public.checar_limite_tamanho();

-- NEW.vaga_id também pode mudar por efeito do gatilho de desconfirmação.
drop trigger trg_vagas_ocupadas on public.inscricoes;
create trigger trg_vagas_ocupadas
after insert or delete or update of vaga_id,tamanho,status on public.inscricoes
for each row execute function public.sync_vagas_ocupadas();

create function public.cn_proteger_atribuicao_vaga()
returns trigger
language plpgsql security invoker set search_path = ''
as $$
begin
  if current_user in ('anon','authenticated') then
    if (tg_op = 'INSERT' and new.vaga_id is not null) or
       (tg_op = 'UPDATE' and new.vaga_id is distinct from old.vaga_id) then
      raise exception 'Use o fluxo de escolha ou organização de vagas' using errcode = '42501';
    end if;
    if tg_op = 'UPDATE' and (new.criado_em,new.marca_id,new.dono) is distinct from (old.criado_em,old.marca_id,old.dono) then
      raise exception 'A chegada e a identidade da inscrição são definidas pelo sistema' using errcode = '42501';
    end if;
    if tg_op = 'INSERT' then new.criado_em := clock_timestamp(); end if;
  end if;
  return new;
end
$$;

create trigger aa_cn_proteger_atribuicao_vaga before insert or update on public.inscricoes
for each row execute function public.cn_proteger_atribuicao_vaga();

-- O organizador pode atribuir uma vaga depois do prazo de autoatendimento.
-- A troca inteira, incluindo as duas vagas, passa pelas validações da tabela.
create function public.cn_vaga_organizar(p_edicao uuid,p_vaga uuid,p_inscricao uuid,p_ocupante_esperado uuid)
returns void
language plpgsql security definer set search_path = ''
as $$
declare
  e public.edicoes%rowtype;
  v_ocupante uuid;
  v_anterior uuid;
begin
  select * into e from public.edicoes
  where id = p_edicao and public.equipe_pode(organizacao_id,'editar_dados') for no key update nowait;
  if not found then
    raise exception 'Sem permissão para organizar as vagas' using errcode = '42501';
  end if;
  if e.cancelada_em is not null or not exists (
    select 1 from public.mapa_vagas where id = p_vaga and mapa_id = e.mapa_id
  ) then raise exception 'Vaga indisponível nessa edição' using errcode = '22023'; end if;
  select i.id into v_ocupante from public.inscricoes i where i.edicao_id = e.id and i.vaga_id = p_vaga;
  if v_ocupante is distinct from p_ocupante_esperado then
    raise exception 'A vaga mudou. Atualize o mapa e tente de novo.' using errcode = '40001';
  end if;
  if p_inscricao is not null and p_inscricao = v_ocupante then return; end if;
  if p_inscricao is not null then
    select vaga_id into v_anterior from public.inscricoes
    where id = p_inscricao and edicao_id = e.id and status = 'confirmada' and divide_com is null
    for no key update nowait;
    if not found then raise exception 'Inscrição sem direito a vaga própria' using errcode = '22023'; end if;
  end if;
  if v_ocupante is not null then
    perform 1 from public.inscricoes where id=v_ocupante for no key update nowait;
    update public.inscricoes set vaga_id=null where id=v_ocupante;
  end if;
  if p_inscricao is not null then
    update public.inscricoes set vaga_id=p_vaga where id=p_inscricao;
    if v_ocupante is not null and v_anterior is not null then
      update public.inscricoes set vaga_id=v_anterior where id=v_ocupante;
    end if;
  end if;
end
$$;

create function public.cn_travar_configuracao_vagas()
returns trigger
language plpgsql security definer set search_path = ''
as $$
declare
  v_edicao uuid := case when tg_op = 'DELETE' then old.edicao_id else new.edicao_id end;
begin
  if tg_op = 'UPDATE' and new.edicao_id is distinct from old.edicao_id then
    raise exception 'A edição é definitiva' using errcode = '42501';
  end if;
  perform 1 from public.edicoes where id = v_edicao for no key update nowait;
  if tg_table_name = 'edicao_vagas_bloqueadas' and tg_op <> 'DELETE' then
    if exists (select 1 from public.inscricoes i where i.edicao_id = v_edicao and i.vaga_id = new.vaga_id) then
      raise exception 'Libere a vaga ocupada antes de ocultá-la' using errcode = '22023';
    end if;
  end if;
  if tg_op = 'DELETE' then return old; end if;
  return new;
end
$$;
create trigger cn_travar_configuracao_cotas before insert or update or delete on public.edicao_cotas
for each row execute function public.cn_travar_configuracao_vagas();
create trigger cn_travar_configuracao_bloqueios before insert or update or delete on public.edicao_vagas_bloqueadas
for each row execute function public.cn_travar_configuracao_vagas();

create function public.cn_validar_mapa_edicao()
returns trigger
language plpgsql security definer set search_path = ''
as $$
begin
  if exists (select 1 from public.inscricoes where edicao_id = old.id and vaga_id is not null) then
    raise exception 'Libere as vagas ocupadas antes de trocar o mapa' using errcode = '22023';
  end if;
  return new;
end
$$;
create trigger cn_validar_mapa_edicao before update of mapa_id on public.edicoes
for each row when (old.mapa_id is distinct from new.mapa_id) execute function public.cn_validar_mapa_edicao();

-- Libera a vaga sem alterar o histórico financeiro, a decisão de curadoria ou o crédito comercial.
create function public.cn_liberar_vaga_cancelamento()
returns trigger
language plpgsql security definer set search_path = ''
as $$
begin
  update public.inscricoes set vaga_id = null where edicao_id = new.id and vaga_id is not null;
  return null;
end
$$;
create trigger cn_liberar_vaga_cancelamento after update of cancelada_em on public.edicoes
for each row when (old.cancelada_em is null and new.cancelada_em is not null)
execute function public.cn_liberar_vaga_cancelamento();

create function public.cn_liberar_vaga_reversao()
returns trigger
language plpgsql security definer set search_path = ''
as $$
begin
  perform 1 from public.edicoes e join public.inscricoes i on i.edicao_id = e.id
    where i.id = new.inscricao_id for no key update of e;
  update public.inscricoes set vaga_id = null where id = new.inscricao_id and vaga_id is not null;
  return null;
end
$$;
create trigger cn_liberar_vaga_reversao after update of reversao_em on public.mp_checkout_inscricoes
for each row when (old.reversao_em is null and new.reversao_em is not null)
execute function public.cn_liberar_vaga_reversao();

create function public.cn_validar_vinculo_pre_inscricao()
returns trigger
language plpgsql security definer set search_path = ''
as $$
begin
  if new.inscricao_id is null or (tg_op = 'UPDATE' and new.inscricao_id is not distinct from old.inscricao_id) then
    return new;
  end if;
  if not public.equipe_pode(public.org_da_edicao(new.edicao_id),'editar_dados') then
    raise exception 'Sem permissão para vincular a inscrição' using errcode = '42501';
  end if;
  perform 1 from public.edicoes where id = new.edicao_id for no key update nowait;
  if exists (select 1 from public.pre_inscricoes p where p.inscricao_id = new.inscricao_id and p.id <> new.id) then
    raise exception 'Essa marca já está vinculada a uma pré-inscrição' using errcode = '23505';
  end if;
  return new;
end
$$;
create trigger cn_validar_vinculo_pre_inscricao before insert or update of inscricao_id on public.pre_inscricoes
for each row execute function public.cn_validar_vinculo_pre_inscricao();

revoke all on function public.cn_proteger_atribuicao_vaga(),public.cn_travar_configuracao_vagas(),
  public.cn_validar_mapa_edicao(),public.cn_liberar_vaga_cancelamento(),public.cn_liberar_vaga_reversao(),
  public.cn_validar_vinculo_pre_inscricao(),public.cn_vaga_organizar(uuid,uuid,uuid,uuid)
from public,anon,authenticated,service_role;
grant execute on function public.cn_vaga_organizar(uuid,uuid,uuid,uuid) to authenticated;

CREATE OR REPLACE FUNCTION public.inscrever(p_edicao uuid, p_tamanho text, p_produtos text DEFAULT NULL::text, p_estrutura text DEFAULT NULL::text, p_dia date DEFAULT NULL::date, p_ciente boolean DEFAULT false, p_categoria text DEFAULT NULL::text, p_respostas jsonb DEFAULT NULL::jsonb)
 RETURNS uuid
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare v_marca uuid; v_seg text; v_logo text; v_sem boolean; v_id uuid; v_pend text; d jsonb;
        e public.edicoes; v_existe boolean; v_cats text[]; v_cat text; q jsonb;
begin
  if auth.uid() is null then raise exception 'É preciso entrar pra se inscrever'; end if;
  select m.id, m.segmento, m.logo_url, coalesce(s.sem_metragem,false) into v_marca, v_seg, v_logo, v_sem
    from public.marcas m left join public.segmentos s on s.slug = m.segmento where m.dono = auth.uid();
  if v_marca is null then raise exception 'Cadastre sua marca antes de se inscrever'; end if;
  if nullif(trim(v_logo), '') is null then raise exception 'Adicione a logo da sua marca pra se inscrever'; end if;
  select * into e from public.edicoes where id = p_edicao;
  if e.id is null or not public.org_ativa(e.organizacao_id) then raise exception 'Edição não encontrada'; end if;
  select exists(select 1 from public.inscricoes where edicao_id = p_edicao and marca_id = v_marca) into v_existe;
  if not v_existe then
    -- só bloqueia por feedback pendente da MESMA feira
    select titulo || ' de ' || to_char(data, 'DD/MM') into v_pend from public.feedback_pendente(e.organizacao_id) limit 1;
    if v_pend is not null then raise exception 'Responda o feedback da % pra liberar a inscrição', v_pend; end if;
    if not coalesce(p_ciente,false) then raise exception 'Confirme que está ciente da curadoria pra se inscrever'; end if;
    -- categoria do organizador (quando ele tem lista própria)
    select categorias into v_cats from public.organizacoes where id = e.organizacao_id;
    if coalesce(array_length(v_cats,1),0) > 0 then
      if nullif(trim(p_categoria),'') is null then raise exception 'Escolha a categoria da sua marca nesse evento'; end if;
      if not (trim(p_categoria) = any(v_cats)) then raise exception 'Categoria não encontrada nesse evento'; end if;
    end if;
    -- perguntas obrigatórias da edição
    for q in select * from jsonb_array_elements(coalesce(e.perguntas,'[]'::jsonb)) loop
      if coalesce((q->>'obrigatoria')::boolean,false) and nullif(trim(coalesce(p_respostas->>(q->>'id'),'')),'') is null then
        raise exception 'Responda: %', q->>'texto';
      end if;
    end loop;
  end if;
  v_cat := nullif(trim(p_categoria),'');
  if not (e.inscricoes_abertas or (e.abre_inscricoes_em is not null and e.abre_inscricoes_em <= now())) then
    raise exception 'As inscrições dessa edição não estão abertas';
  end if;
  if exists (select 1 from public.edicao_cotas where edicao_id = p_edicao and limite = 0
             and segmento in (v_seg, coalesce(v_cat, (select categoria from public.inscricoes where edicao_id = p_edicao and marca_id = v_marca), ''))) then
    raise exception 'Essa edição não vai receber expositores da sua categoria';
  end if;
  if p_dia is not null then
    if not e.permite_dia_unico or e.dia_unico_liberado is null or p_dia <> e.dia_unico_liberado then
      raise exception 'Esse dia não está liberado pra participação avulsa';
    end if;
    -- A capacidade do dia é validada pelo gatilho com a trava da edição.
  end if;
  if v_sem then p_tamanho := 'unico';
  else
    if p_tamanho not in ('2m','3m') then raise exception 'Escolha o tamanho do espaço'; end if;
    d := public.disponibilidade_tamanhos(p_edicao);
    if p_tamanho = '3m' and d->>'max3' is not null and (d->>'conf3')::int >= (d->>'max3')::int then raise exception 'Os espaços de 3 m dessa edição esgotaram'; end if;
    if p_tamanho = '2m' and d->>'max2' is not null and (d->>'conf2')::int >= (d->>'max2')::int then raise exception 'Os espaços de 2 m dessa edição esgotaram'; end if;
  end if;
  insert into public.inscricoes (edicao_id, marca_id, dono, tamanho, produtos, estrutura, dia_unico, ciente_curadoria, categoria, respostas)
    values (p_edicao, v_marca, auth.uid(), p_tamanho, nullif(trim(p_produtos),''), nullif(trim(p_estrutura),''), p_dia, coalesce(p_ciente,false), v_cat, coalesce(p_respostas,'{}'::jsonb))
    on conflict (edicao_id, marca_id) do update set tamanho = excluded.tamanho,
      produtos = coalesce(excluded.produtos, public.inscricoes.produtos),
      estrutura = coalesce(excluded.estrutura, public.inscricoes.estrutura),
      dia_unico = excluded.dia_unico,
      categoria = coalesce(v_cat, public.inscricoes.categoria),
      respostas = coalesce(p_respostas, public.inscricoes.respostas)
      where public.inscricoes.status = 'recebida'
    returning id into v_id;
  return v_id;
end $function$
;

CREATE OR REPLACE FUNCTION public.trocar_dia(p_inscricao uuid, p_dia date)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare i public.inscricoes; e public.edicoes; v_org boolean;
begin
  select * into i from public.inscricoes where id = p_inscricao;
  if i.id is null then raise exception 'Inscrição não encontrada'; end if;
  v_org := public.is_membro(public.org_da_edicao(i.edicao_id));
  if not v_org and i.dono is distinct from auth.uid() then raise exception 'Inscrição não encontrada'; end if;
  select * into e from public.edicoes where id = i.edicao_id;
  if coalesce(e.data_fim, e.data) < current_date then raise exception 'Essa edição já aconteceu'; end if;
  if not v_org and i.status <> 'recebida' then raise exception 'Sua presença já foi confirmada. Pra trocar o dia, fale com a organização'; end if;
  if p_dia is not distinct from i.dia_unico then return; end if;
  if p_dia is not null then
    if not e.permite_dia_unico or e.dia_unico_liberado is null or p_dia <> e.dia_unico_liberado then
      raise exception 'Esse dia não está liberado pra participação avulsa';
    end if;
    -- A capacidade do dia é validada pelo gatilho com a trava da edição.
  end if;
  update public.inscricoes set dia_unico = p_dia where id = i.id;
end $function$
;
