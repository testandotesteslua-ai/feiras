alter policy "mapa_vagas: leitura" on public.mapa_vagas
  using (exists (
    select 1 from public.mapas m
    where m.id = mapa_vagas.mapa_id
      and (public.org_ativa(m.organizacao_id) or public.is_membro(m.organizacao_id))
  ));

alter policy "mapa_vagas: equipe gerencia" on public.mapa_vagas
  using (exists (
    select 1 from public.mapas m
    where m.id = mapa_vagas.mapa_id and public.is_membro(m.organizacao_id)
  ))
  with check (exists (
    select 1 from public.mapas m
    where m.id = mapa_vagas.mapa_id and public.is_membro(m.organizacao_id)
  ));
