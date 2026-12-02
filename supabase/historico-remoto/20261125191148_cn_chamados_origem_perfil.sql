alter table public.cn_chamados add column perfil_origem text not null default 'legado' check(perfil_origem in ('legado','expositor','organizadora')), add column organizacao_origem_id uuid references public.organizacoes(id) on delete set null, add column organizacao_origem_nome text;
grant insert(perfil_origem,organizacao_origem_id) on public.cn_chamados to authenticated;
create function public.cn_chamado_origem() returns trigger language plpgsql security definer set search_path='' as $$begin
if new.perfil_origem='organizadora' then
if new.organizacao_origem_id is null or not exists(select 1 from public.membros_organizacao m where m.organizacao_id=new.organizacao_origem_id and m.user_id=new.autor_id) then raise exception 'Organização não vinculada à conta';end if;
if new.edicao_id is not null and not exists(select 1 from public.edicoes e where e.id=new.edicao_id and e.organizacao_id=new.organizacao_origem_id) then raise exception 'Edição de outra organização';end if;
select nome into new.organizacao_origem_nome from public.organizacoes where id=new.organizacao_origem_id;
elsif new.perfil_origem='expositor' then
if new.organizacao_origem_id is not null or (new.edicao_id is not null and not exists(select 1 from public.inscricoes i where i.edicao_id=new.edicao_id and i.dono=new.autor_id)) then raise exception 'Edição não vinculada ao expositor';end if;
elsif new.organizacao_origem_id is not null then raise exception 'Origem inválida';end if;return new;end$$;
revoke all on function public.cn_chamado_origem() from public,anon,authenticated;
create trigger cn_chamado_origem before insert on public.cn_chamados for each row execute function public.cn_chamado_origem();
create index cn_chamados_perfil_origem on public.cn_chamados(perfil_origem,organizacao_origem_id,criado_em desc);
create function public.cn_edicoes_atendimento_org(p_org uuid) returns table(edicao_id uuid,titulo text,organizacao text,data date,situacao text) language sql stable security definer set search_path='' as $$select e.id,e.titulo,o.nome,e.data,'Organização'::text from public.edicoes e join public.organizacoes o on o.id=e.organizacao_id where e.organizacao_id=p_org and auth.uid() is not null and exists(select 1 from public.membros_organizacao m where m.organizacao_id=p_org and m.user_id=auth.uid()) order by e.data desc$$;
revoke all on function public.cn_edicoes_atendimento_org(uuid) from public,anon;grant execute on function public.cn_edicoes_atendimento_org(uuid) to authenticated;
