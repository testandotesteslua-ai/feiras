create or replace function public.push_destinatarios(p_tipo text,p_ins uuid,p_ed uuid) returns table(user_id uuid) language sql stable security definer set search_path='' as $$
select distinct x.user_id from (
select m.user_id from public.membros_organizacao m join public.edicoes e on e.organizacao_id=m.organizacao_id where e.id=p_ed and p_tipo in ('nova','comprovante','reembolso','novo_feedback')
union select i.dono from public.inscricoes i where i.edicao_id=p_ed and i.id=p_ins and p_tipo in ('confirmada','mapa','vaga','reembolsado','pedir_feedback','lembrete_evento')
union select i.dono from public.inscricoes i where i.edicao_id=p_ed and (p_ins is null or i.id=p_ins) and p_tipo='cancelada'
union select i.dono from public.inscricoes i where i.edicao_id=p_ed and i.status in ('recebida','confirmada') and p_tipo='alteracao'
union select i.dono from public.inscricoes i join public.edicoes anterior on anterior.id=i.edicao_id join public.edicoes atual on atual.organizacao_id=anterior.organizacao_id where atual.id=p_ed and p_tipo in ('edicao_nova','abertura') and i.status='confirmada'
) x where x.user_id is not null;
$$;
revoke execute on function public.push_destinatarios(text,uuid,uuid) from public,anon,authenticated;
grant execute on function public.push_destinatarios(text,uuid,uuid) to service_role;
create or replace function public.cn_push_alteracao() returns trigger language plpgsql security definer set search_path='' as $$begin if new.cancelada_em is null and (new.data,new.data_fim,new.local,new.endereco,new.horario_feira,new.horario_montagem,new.horario_desmontagem,new.data_montagem) is distinct from (old.data,old.data_fim,old.local,old.endereco,old.horario_feira,old.horario_montagem,old.horario_desmontagem,old.data_montagem) then perform public.push_evento('alteracao',null,new.id); end if; return new;end$$;
create trigger cn_push_alteracao after update on public.edicoes for each row execute function public.cn_push_alteracao();
create or replace function public.cn_push_reembolsado() returns trigger language plpgsql security definer set search_path='' as $$begin if old.reembolsado_em is null and new.reembolsado_em is not null then perform public.push_evento('reembolsado',new.id,new.edicao_id); end if; return new;end$$;
create trigger cn_push_reembolsado after update on public.inscricoes for each row execute function public.cn_push_reembolsado();
create or replace function public.cn_push_feedback() returns trigger language plpgsql security definer set search_path='' as $$begin perform public.push_evento('novo_feedback',new.inscricao_id,new.edicao_id);return new;end$$;
create trigger cn_push_feedback after insert on public.feedbacks for each row execute function public.cn_push_feedback();
revoke execute on function public.cn_push_alteracao(),public.cn_push_reembolsado(),public.cn_push_feedback() from public,anon,authenticated;
create table public.push_lembretes_enviados(inscricao_id uuid references public.inscricoes(id) on delete cascade,tipo text not null,primary key(inscricao_id,tipo)); alter table public.push_lembretes_enviados enable row level security; revoke all on public.push_lembretes_enviados from public,anon,authenticated;
create or replace function public.cn_push_lembretes() returns void language plpgsql security definer set search_path='' as $$declare r record;begin
for r in select i.id,i.edicao_id,case when e.data=(now() at time zone 'America/Sao_Paulo')::date+1 then 'lembrete_evento' else 'pedir_feedback' end as tipo from public.inscricoes i join public.edicoes e on e.id=i.edicao_id where i.status='confirmada' and e.cancelada_em is null and (e.data=(now() at time zone 'America/Sao_Paulo')::date+1 or (coalesce(e.data_fim,e.data)=(now() at time zone 'America/Sao_Paulo')::date-1 and not exists(select 1 from public.feedbacks f where f.inscricao_id=i.id))) loop
insert into public.push_lembretes_enviados values(r.id,r.tipo) on conflict do nothing; if found then perform public.push_evento(r.tipo,r.id,r.edicao_id);end if;end loop;end$$;
revoke execute on function public.cn_push_lembretes() from public,anon,authenticated;
select cron.schedule('cn-push-lembretes','0 12 * * *','select public.cn_push_lembretes()');
