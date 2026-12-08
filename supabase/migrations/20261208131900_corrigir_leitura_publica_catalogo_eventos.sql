-- A leitura anônima não deve depender de funções disponíveis só a authenticated.
alter policy "orgs: ver" on public.organizacoes to authenticated;
create policy "orgs: leitura pública ativa" on public.organizacoes
  for select to anon using (status = 'ativa');

alter policy "edicoes: leitura" on public.edicoes to authenticated;
alter policy cn_edicoes_visibilidade_rascunho on public.edicoes to authenticated;
create policy "edicoes: leitura pública publicada" on public.edicoes
  for select to anon using (
    publicada_em is not null and exists (
      select 1 from public.organizacoes o where o.id = edicoes.organizacao_id and o.status = 'ativa'
    )
  );

alter policy "mapas: leitura" on public.mapas to authenticated;
create policy "mapas: leitura pública ativa" on public.mapas
  for select to anon using (exists (
    select 1 from public.organizacoes o where o.id = mapas.organizacao_id and o.status = 'ativa'
  ));

alter policy "mapa_vagas: leitura" on public.mapa_vagas to authenticated;
create policy "mapa_vagas: leitura pública ativa" on public.mapa_vagas
  for select to anon using (exists (
    select 1 from public.mapas m
    join public.organizacoes o on o.id = m.organizacao_id
    where m.id = mapa_vagas.mapa_id and o.status = 'ativa'
  ));

alter policy "colabs: ver" on public.edicao_colabs to authenticated;
create policy "colabs: leitura pública dos aceitos" on public.edicao_colabs
  for select to anon using (status = 'aceito');
