-- Os produtores e agendamentos existentes continuam usando push_config e pg_net.
-- A fila privada conserva eventos até a entrega, sem guardar endpoints nem conteúdo de chamados.
create schema cn_notificacoes;
revoke all on schema cn_notificacoes from public,anon,authenticated,service_role;

create table cn_notificacoes.fila (
  id uuid primary key default gen_random_uuid(),
  chave text unique,
  evento jsonb not null,
  criado_em timestamptz not null default now(),
  proxima_em timestamptz not null default now(),
  tentativa integer not null default 0,
  processados uuid[] not null default '{}',
  trava uuid,
  trava_ate timestamptz,
  finalizado_em timestamptz,
  resultado text check (resultado in ('processado','esgotado'))
);
alter table cn_notificacoes.fila enable row level security;
create index cn_push_fila_pendente on cn_notificacoes.fila(proxima_em,id) where finalizado_em is null;

create function cn_notificacoes.enfileirar(p_evento jsonb, p_chave text default null)
returns void language sql set search_path = '' as $$
  insert into cn_notificacoes.fila(evento,chave) values (p_evento,p_chave)
  on conflict (chave) do nothing
$$;

create function public.cn_push_proximo()
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  r cn_notificacoes.fila;
begin
  update cn_notificacoes.fila
    set finalizado_em=now(),resultado='esgotado',trava=null,trava_ate=null
    where finalizado_em is null and coalesce(trava_ate,'-infinity') <= now()
      and (tentativa >= 6 or criado_em < now()-interval '1 day');

  with proximo as (
    select id from cn_notificacoes.fila
    where finalizado_em is null and proxima_em <= now() and coalesce(trava_ate,'-infinity') <= now()
    order by proxima_em,id limit 1 for update skip locked
  )
  update cn_notificacoes.fila f
  set tentativa=f.tentativa+1,trava=gen_random_uuid(),trava_ate=now()+interval '4 minutes'
  from proximo where f.id=proximo.id returning f.* into r;
  if not found then return null; end if;
  return jsonb_build_object('id',r.id,'trava',r.trava,'evento',r.evento,'processados',r.processados);
end
$$;

create function public.cn_push_progresso(p_id uuid,p_trava uuid,p_processados uuid[],p_concluido boolean default null)
returns boolean language plpgsql security definer set search_path = '' as $$
begin
  update cn_notificacoes.fila f
  set processados=array(select distinct x from unnest(f.processados || coalesce(p_processados,'{}')) x),
      finalizado_em=case when p_concluido or (p_concluido=false and f.tentativa>=6) then now() end,
      resultado=case when p_concluido then 'processado' when p_concluido=false and f.tentativa>=6 then 'esgotado' end,
      proxima_em=case when p_concluido=false then now()+interval '1 minute' * power(2,f.tentativa-1) else f.proxima_em end,
      trava=case when p_concluido is null then f.trava end,
      trava_ate=case when p_concluido is null then now()+interval '4 minutes' end
  where f.id=p_id and f.trava=p_trava and f.trava_ate>now() and f.finalizado_em is null;
  return found;
end
$$;

create function cn_notificacoes.acordar_fila()
returns void language plpgsql security definer set search_path = '' as $$
declare c public.push_config;
begin
  if not exists (
    select 1 from cn_notificacoes.fila
    where finalizado_em is null and proxima_em<=now() and coalesce(trava_ate,'-infinity')<=now()
  ) then return; end if;
  select * into c from public.push_config where id=1;
  if c.function_url is not null and c.hook_secret is not null then
    perform net.http_post(url:=c.function_url,body:=jsonb_build_object('tipo','processar_fila'),
      headers:=jsonb_build_object('Content-Type','application/json','x-hook',c.hook_secret),timeout_milliseconds:=55000);
  end if;
end
$$;

-- O job abrir-inscricoes-agendadas continua responsável pela abertura.
-- O job push-aberturas passa a acordar a fila, preservando o mesmo agendamento.
create or replace function public.abrir_inscricoes_agendadas()
returns void language sql security definer set search_path = '' as $$
  update public.edicoes e set inscricoes_abertas=true,abre_inscricoes_em=null
  where e.publicada_em is not null and e.cancelada_em is null and public.org_ativa(e.organizacao_id)
    and e.abre_inscricoes_em<=now() and coalesce(e.data_fim,e.data)>=(now() at time zone 'America/Sao_Paulo')::date
$$;

create or replace function public.checa_aberturas()
returns void language plpgsql security definer set search_path = '' as $$
begin
  perform cn_notificacoes.acordar_fila();
end
$$;

create or replace function public.push_evento(p_tipo text,p_ins uuid,p_ed uuid)
returns void language plpgsql security definer set search_path = '' as $$
declare v_org uuid; v_chave text;
begin
  select e.organizacao_id into v_org from public.edicoes e
  where e.id=p_ed and e.publicada_em is not null and public.org_ativa(e.organizacao_id)
    and (e.cancelada_em is null or p_tipo in ('cancelada','reembolsado','reembolso'));
  if not found then return; end if;
  v_chave := case
    when p_tipo in ('edicao_nova','abertura') then p_tipo || ':' || p_ed
    when p_tipo in ('lembrete_evento','pedir_feedback','reembolsado') then p_tipo || ':' || p_ins
  end;
  perform cn_notificacoes.enfileirar(
    jsonb_build_object('tipo',p_tipo,'inscricao_id',p_ins,'edicao_id',p_ed,'organizacao_id',v_org),v_chave);
end
$$;

create or replace function public.trg_push_edicoes()
returns trigger language plpgsql security definer set search_path = '' as $$
declare v_publicando boolean;
begin
  if new.publicada_em is null or new.cancelada_em is not null then return new; end if;
  v_publicando := tg_op='INSERT' or old.publicada_em is null;
  if v_publicando then perform public.push_evento('edicao_nova',null,new.id); end if;
  if new.inscricoes_abertas and not coalesce(new.aviso_abertura_enviado,false)
     and (tg_op='INSERT' or not coalesce(old.inscricoes_abertas,false)) then
    if not v_publicando then perform public.push_evento('abertura',null,new.id); end if;
    update public.edicoes set aviso_abertura_enviado=true where id=new.id;
  end if;
  return new;
end
$$;

drop trigger push_edicoes on public.edicoes;
create trigger push_edicoes after insert or update of inscricoes_abertas,abre_inscricoes_em
on public.edicoes for each row execute function public.trg_push_edicoes();

-- A confirmação comercial da publicação ocorre antes de enfileirar as notificações.
create or replace function public.cn_push_alteracao()
returns trigger language plpgsql security definer set search_path = '' as $$
begin
  if old.publicada_em is not null and new.publicada_em is not null and new.cancelada_em is null and
     (new.data,new.data_fim,new.local,new.endereco,new.horario_feira,new.horario_montagem,new.horario_desmontagem,new.data_montagem)
     is distinct from
     (old.data,old.data_fim,old.local,old.endereco,old.horario_feira,old.horario_montagem,old.horario_desmontagem,old.data_montagem)
  then perform public.push_evento('alteracao',null,new.id); end if;
  return new;
end
$$;

create or replace function public.cn_push_lembretes()
returns void language plpgsql security definer set search_path = '' as $$
declare r record; v_hoje date := (now() at time zone 'America/Sao_Paulo')::date;
begin
  for r in
    select i.id,i.edicao_id,
      case when e.data=v_hoje+1 then 'lembrete_evento' else 'pedir_feedback' end as tipo
    from public.inscricoes i join public.edicoes e on e.id=i.edicao_id
    where i.status='confirmada' and e.publicada_em is not null and e.cancelada_em is null
      and public.org_ativa(e.organizacao_id)
      and not exists(select 1 from public.mp_checkout_inscricoes c where c.inscricao_id=i.id and c.reversao_em is not null)
      and (e.data=v_hoje+1 or (coalesce(e.data_fim,e.data)=v_hoje-1
           and not exists(select 1 from public.feedbacks f where f.inscricao_id=i.id)))
  loop
    insert into public.push_lembretes_enviados values(r.id,r.tipo) on conflict do nothing;
    if found then perform public.push_evento(r.tipo,r.id,r.edicao_id); end if;
  end loop;
end
$$;

-- As permissões são verificadas ao enviar, inclusive em cada reenvio.
create or replace function public.push_destinatarios(p_tipo text,p_ins uuid,p_ed uuid)
returns table(user_id uuid)
language sql stable security definer set search_path = '' as $$
  with e as (
    select * from public.edicoes
    where id=p_ed and publicada_em is not null and public.org_ativa(organizacao_id)
  ), inscricao as (
    select i.* from public.inscricoes i join e on e.id=i.edicao_id
    where p_ins is null or i.id=p_ins
  )
  select distinct x.user_id from (
    select m.user_id from e join public.membros_organizacao m on m.organizacao_id=e.organizacao_id
    where ((p_tipo in ('nova','novo_feedback') and e.cancelada_em is null and
            (m.papel='dona' or (m.papel='equipe' and m.pode_editar_dados)))
      or (p_tipo in ('comprovante','reembolso') and (m.papel='dona' or (m.papel='equipe' and m.pode_financas))))
      and exists(select 1 from inscricao where id=p_ins)
    union all select i.dono from inscricao i cross join e
    where (p_tipo='cancelada' and e.cancelada_em is not null and i.status in ('recebida','confirmada'))
       or (p_tipo='alteracao' and e.cancelada_em is null and i.status in ('recebida','confirmada'))
       or (p_tipo='reembolsado' and i.id=p_ins and i.reembolsado_em is not null)
       or (p_tipo in ('confirmada','mapa','vaga','pedir_feedback','lembrete_evento') and i.id=p_ins
            and e.cancelada_em is null and i.status='confirmada'
            and (p_tipo<>'mapa' or i.pago or i.pago_sinal or i.isento)
            and (p_tipo<>'vaga' or i.vaga_id is not null)
            and (p_tipo<>'pedir_feedback' or not exists(select 1 from public.feedbacks f where f.inscricao_id=i.id))
            and not exists(select 1 from public.mp_checkout_inscricoes c where c.inscricao_id=i.id and c.reversao_em is not null))
    union all select i.dono from e
    join public.edicoes anterior on anterior.organizacao_id=e.organizacao_id and anterior.id<>e.id
    join public.inscricoes i on i.edicao_id=anterior.id
    where e.cancelada_em is null and anterior.cancelada_em is null and anterior.publicada_em is not null
      and (p_tipo='edicao_nova' or (p_tipo='abertura' and e.inscricoes_abertas)) and i.status='confirmada'
  ) x where x.user_id is not null
$$;

create or replace function public.cn_central_push()
returns trigger language plpgsql security definer set search_path = '' as $$
begin
  perform cn_notificacoes.enfileirar(jsonb_build_object('tipo','admin_'||new.tipo),'central:'||tg_table_name||':'||new.id);
  return new;
end
$$;

create or replace function public.cn_chat_push()
returns trigger language plpgsql security definer set search_path = '' as $$
begin
  perform cn_notificacoes.enfileirar(jsonb_build_object(
    'tipo',case when new.administracao then 'chat_resposta' else 'admin_chat_resposta' end,'mensagem_id',new.id),
    'mensagem:'||new.id);
  return new;
end
$$;

create or replace function public.cn_push_admin_org()
returns trigger language plpgsql security definer set search_path = '' as $$
begin
  perform cn_notificacoes.enfileirar(jsonb_build_object('tipo','admin_nova_org'),'org:'||new.id);
  return new;
end
$$;

revoke all on all functions in schema cn_notificacoes from public,anon,authenticated,service_role;
revoke all on function public.cn_push_proximo(),public.cn_push_progresso(uuid,uuid,uuid[],boolean),
  public.push_destinatarios(text,uuid,uuid),public.push_evento(text,uuid,uuid),
  public.abrir_inscricoes_agendadas(),public.checa_aberturas(),public.cn_push_lembretes()
  from public,anon,authenticated,service_role;
grant execute on function public.cn_push_proximo(),public.cn_push_progresso(uuid,uuid,uuid[],boolean),
  public.push_destinatarios(text,uuid,uuid) to service_role;

-- O perfil é escolhido na interface, mas o acesso continua associado ao autor e à organização.
alter policy cn_chamado_read on public.cn_chamados
  using (public.is_admin() or (autor_id=(select auth.uid()) and
    (organizacao_origem_id is null or public.is_membro(organizacao_origem_id))));

alter table public.cn_chat_leituras add column ultima_mensagem_id uuid;

create or replace function public.cn_chat_ler(p_chamado uuid,p_admin boolean,p_ultima uuid)
returns void language plpgsql security definer set search_path = '' as $$
declare v_data timestamptz;
begin
  if auth.uid() is null or not exists (
    select 1 from public.cn_chamados c where c.id=p_chamado and
    ((p_admin and public.is_admin()) or (not p_admin and c.autor_id=auth.uid() and
      (c.organizacao_origem_id is null or public.is_membro(c.organizacao_origem_id))))
  ) then raise exception 'Acesso negado' using errcode='42501'; end if;
  select m.criado_em into v_data from public.cn_mensagens m where m.id=p_ultima and m.chamado_id=p_chamado;
  if not found then return; end if;
  insert into public.cn_chat_leituras as l(chamado_id,user_id,perfil,lido_ate,ultima_mensagem_id)
  values(p_chamado,auth.uid(),case when p_admin then 'admin' else 'solicitante' end,v_data,p_ultima)
  on conflict(chamado_id,user_id,perfil) do update
  set lido_ate=excluded.lido_ate,ultima_mensagem_id=excluded.ultima_mensagem_id
  where excluded.lido_ate>l.lido_ate or (excluded.lido_ate=l.lido_ate and excluded.ultima_mensagem_id>l.ultima_mensagem_id);
end
$$;

create or replace function public.cn_chat_nao_lidas(p_admin boolean)
returns table(chamado_id uuid,total bigint) language sql stable security definer set search_path = '' as $$
  select c.id,count(m.id)
  from public.cn_chamados c join public.cn_mensagens m on m.chamado_id=c.id
  left join public.cn_chat_leituras l on l.chamado_id=c.id and l.user_id=auth.uid()
    and l.perfil=case when p_admin then 'admin' else 'solicitante' end
  where auth.uid() is not null and (
    (p_admin and public.is_admin()) or (not p_admin and c.autor_id=auth.uid()
      and (c.organizacao_origem_id is null or public.is_membro(c.organizacao_origem_id)))
  ) and m.administracao<>p_admin and (
    l.chamado_id is null or m.criado_em>l.lido_ate or (m.criado_em=l.lido_ate and m.id>l.ultima_mensagem_id)
  ) group by c.id
$$;

create function public.cn_chat_nao_lidas_contexto(p_perfil text,p_org uuid default null)
returns table(chamado_id uuid,total bigint) language sql stable security invoker set search_path = '' as $$
  select l.chamado_id,l.total from public.cn_chat_nao_lidas(false) l
  join public.cn_chamados c on c.id=l.chamado_id
  where c.perfil_origem=p_perfil and (
    (p_perfil='expositor' and p_org is null and c.organizacao_origem_id is null)
    or (p_perfil='organizadora' and p_org is not null and c.organizacao_origem_id=p_org)
  )
$$;
revoke all on function public.cn_chat_nao_lidas_contexto(text,uuid) from public,anon,authenticated,service_role;
grant execute on function public.cn_chat_nao_lidas_contexto(text,uuid) to authenticated;
