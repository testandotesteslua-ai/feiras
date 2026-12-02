alter table public.cn_chamados add column categoria text, add column edicao_id uuid references public.edicoes(id) on delete set null, add column contexto_edicao text;
alter table public.cn_chamados add constraint cn_categoria_valida check(categoria is null or categoria in ('evento','conta','app','denuncia','outro'));
create function public.cn_edicoes_atendimento(p_organizadora boolean default false) returns table(edicao_id uuid,titulo text,organizacao text,data date,situacao text) language sql stable security definer set search_path='' as $$select e.id,e.titulo,o.nome,e.data,case when p_organizadora then 'Organização' else (select string_agg(distinct i.status,', ') from public.inscricoes i where i.edicao_id=e.id and i.dono=auth.uid()) end from public.edicoes e join public.organizacoes o on o.id=e.organizacao_id where auth.uid() is not null and ((not p_organizadora and exists(select 1 from public.inscricoes i where i.edicao_id=e.id and i.dono=auth.uid())) or (p_organizadora and exists(select 1 from public.membros_organizacao m where m.organizacao_id=e.organizacao_id and m.user_id=auth.uid()))) order by e.data desc$$;
revoke all on function public.cn_edicoes_atendimento(boolean) from public,anon;
grant execute on function public.cn_edicoes_atendimento(boolean) to authenticated;
grant insert(categoria,edicao_id) on public.cn_chamados to authenticated;
create function public.cn_validar_contexto_chamado() returns trigger language plpgsql security definer set search_path='' as $$begin
if new.edicao_id is not null then
if new.categoria is distinct from 'evento' or not exists(select 1 from public.edicoes e where e.id=new.edicao_id and (exists(select 1 from public.inscricoes i where i.edicao_id=e.id and i.dono=new.autor_id) or exists(select 1 from public.membros_organizacao m where m.organizacao_id=e.organizacao_id and m.user_id=new.autor_id))) then raise exception 'Edição não vinculada à conta';end if;
select concat(o.nome,' · ',e.titulo,' · ',to_char(e.data,'DD/MM/YYYY')) into new.contexto_edicao from public.edicoes e join public.organizacoes o on o.id=e.organizacao_id where e.id=new.edicao_id;
end if;return new;end$$;
revoke all on function public.cn_validar_contexto_chamado() from public,anon,authenticated;
create trigger cn_validar_contexto_chamado before insert on public.cn_chamados for each row execute function public.cn_validar_contexto_chamado();
