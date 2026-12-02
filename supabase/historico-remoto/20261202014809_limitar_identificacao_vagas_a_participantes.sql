set local lock_timeout = '5s';

drop policy "ocupadas: leitura" on public.vagas_ocupadas;
create policy "ocupadas: equipe ou expositor aprovado" on public.vagas_ocupadas
  for select to authenticated
  using (
    public.is_membro(public.org_da_edicao(edicao_id))
    or exists (
      select 1 from public.inscricoes i
      where i.edicao_id = vagas_ocupadas.edicao_id
        and i.dono = (select auth.uid())
        and i.status = 'confirmada'
    )
  );
