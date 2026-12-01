set local lock_timeout = '3s';
create policy equipe_insere on public.edicoes as restrictive for insert to authenticated
  with check (public.is_membro(organizacao_id) and public.equipe_pode(organizacao_id, 'editar_dados'));
create policy equipe_edita on public.edicoes as restrictive for update to authenticated
  using (public.is_membro(organizacao_id) and public.equipe_pode(organizacao_id, 'editar_dados'))
  with check (public.is_membro(organizacao_id) and public.equipe_pode(organizacao_id, 'editar_dados'));
create policy equipe_exclui on public.edicoes as restrictive for delete to authenticated
  using (public.is_membro(organizacao_id) and public.equipe_pode(organizacao_id, 'limpeza_dados'));

create policy equipe_insere on public.inscricoes as restrictive for insert to authenticated
  with check (public.is_membro(public.org_da_edicao(edicao_id)) and public.equipe_pode(public.org_da_edicao(edicao_id), 'editar_dados'));
create policy equipe_edita on public.inscricoes as restrictive for update to authenticated
  using (public.is_membro(public.org_da_edicao(edicao_id)) and public.equipe_pode(public.org_da_edicao(edicao_id), 'editar_dados'))
  with check (public.is_membro(public.org_da_edicao(edicao_id)) and public.equipe_pode(public.org_da_edicao(edicao_id), 'editar_dados'));
create policy equipe_exclui on public.inscricoes as restrictive for delete to authenticated
  using (public.is_membro(public.org_da_edicao(edicao_id)) and public.equipe_pode(public.org_da_edicao(edicao_id), 'limpeza_dados'));

create policy equipe_insere on public.pre_inscricoes as restrictive for insert to authenticated
  with check (public.is_membro(public.org_da_edicao(edicao_id)) and public.equipe_pode(public.org_da_edicao(edicao_id), 'editar_dados'));
create policy equipe_edita on public.pre_inscricoes as restrictive for update to authenticated
  using (public.is_membro(public.org_da_edicao(edicao_id)) and public.equipe_pode(public.org_da_edicao(edicao_id), 'editar_dados'))
  with check (public.is_membro(public.org_da_edicao(edicao_id)) and public.equipe_pode(public.org_da_edicao(edicao_id), 'editar_dados'));
create policy equipe_exclui on public.pre_inscricoes as restrictive for delete to authenticated
  using (public.is_membro(public.org_da_edicao(edicao_id)) and public.equipe_pode(public.org_da_edicao(edicao_id), 'limpeza_dados'));

alter policy "feiras: equipe apaga" on storage.objects
  using (
    bucket_id = 'feiras' and
    public.equipe_pode(public.uuid_ou_nulo((storage.foldername(name))[1]), 'limpeza_dados') and
    public.is_membro(public.uuid_ou_nulo((storage.foldername(name))[1]))
  );

alter policy "comprovantes: equipe apaga" on storage.objects
  using (
    bucket_id = 'comprovantes' and
    public.equipe_pode(public.org_da_inscricao(public.uuid_ou_nulo((storage.foldername(name))[2])), 'limpeza_dados') and
    public.is_membro(public.org_da_inscricao(public.uuid_ou_nulo((storage.foldername(name))[2])))
  );

-- Mantém as regras do expositor e exige permissão individual para a equipe.
create policy equipe_montador_insere on public.montadores as restrictive for insert to authenticated
  with check (
    public.equipe_pode(public.org_da_inscricao(inscricao_id), 'editar_dados') or
    exists (select 1 from public.inscricoes i where i.id = montadores.inscricao_id and i.dono = (select auth.uid()))
  );
create policy equipe_montador_edita on public.montadores as restrictive for update to authenticated
  using (
    public.equipe_pode(public.org_da_inscricao(inscricao_id), 'editar_dados') or
    exists (select 1 from public.inscricoes i where i.id = montadores.inscricao_id and i.dono = (select auth.uid()))
  )
  with check (
    public.equipe_pode(public.org_da_inscricao(inscricao_id), 'editar_dados') or
    exists (select 1 from public.inscricoes i where i.id = montadores.inscricao_id and i.dono = (select auth.uid()))
  );
create policy equipe_montador_exclui on public.montadores as restrictive for delete to authenticated
  using (
    public.equipe_pode(public.org_da_inscricao(inscricao_id), 'limpeza_dados') or
    exists (select 1 from public.inscricoes i where i.id = montadores.inscricao_id and i.dono = (select auth.uid()))
  );
