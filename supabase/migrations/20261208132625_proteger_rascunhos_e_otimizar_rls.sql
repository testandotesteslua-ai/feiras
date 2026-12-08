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
      and (public.is_membro(e.organizacao_id) or (e.publicada_em is not null and public.org_ativa(e.organizacao_id)))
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

CREATE OR REPLACE FUNCTION public.perfil_marca(p_marca uuid)
 RETURNS jsonb
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
  select jsonb_build_object(
    'nome', m.nome, 'segmento', m.segmento, 'segmento_outro', m.segmento_outro, 'cidade', m.cidade,
    'instagram', m.instagram, 'descricao', m.descricao, 'logo_url', m.logo_url, 'fotos', m.fotos,
    'feiras', (select count(distinct e.organizacao_id) from public.inscricoes i join public.edicoes e on e.id = i.edicao_id
               where i.marca_id = m.id and i.status = 'confirmada' and e.publicada_em is not null and coalesce(e.data_fim, e.data) < current_date),
    'proximas', (select coalesce(jsonb_agg(jsonb_build_object('feira', o.nome, 'slug', o.slug, 'edicao_id', e.id, 'data', e.data) order by e.data), '[]')
                 from public.inscricoes i join public.edicoes e on e.id = i.edicao_id join public.organizacoes o on o.id = e.organizacao_id
                 where i.marca_id = m.id and i.status = 'confirmada' and e.publicada_em is not null and o.status = 'ativa' and coalesce(e.data_fim, e.data) >= current_date))
  from public.marcas m where m.id = p_marca;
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
      and (public.is_membro(e.organizacao_id) or (e.publicada_em is not null and public.org_ativa(e.organizacao_id)))
      and not exists (select 1 from public.edicao_vagas_bloqueadas b where b.edicao_id = e.id and b.vaga_id = v.id)
  ) x where x.id = p_vaga;
$function$;

-- As consultas à edição passam pelas políticas de visibilidade já existentes.
alter policy "cotas: leitura" on public.edicao_cotas
  using (exists (select 1 from public.edicoes e where e.id = edicao_cotas.edicao_id));
alter policy "bloqueadas: leitura" on public.edicao_vagas_bloqueadas
  using (exists (select 1 from public.edicoes e where e.id = edicao_vagas_bloqueadas.edicao_id));

alter policy "colabs: leitura pública dos aceitos" on public.edicao_colabs
  using (status = 'aceito' and exists (
    select 1 from public.edicoes e where e.id = edicao_colabs.edicao_id
  ));
alter policy "colabs: ver" on public.edicao_colabs using (
  public.is_membro(organizacao_id) or public.is_membro(public.org_da_edicao(edicao_id))
  or (status = 'aceito' and exists (select 1 from public.edicoes e where e.id = edicao_colabs.edicao_id))
);

-- Um mapa compartilhado continua público se alguma edição publicada o usa.
alter policy "mapas: leitura pública ativa" on public.mapas
  using (exists (
    select 1 from public.edicoes e join public.organizacoes o on o.id = e.organizacao_id
    where e.mapa_id = mapas.id and e.publicada_em is not null and o.status = 'ativa'
      and o.id = mapas.organizacao_id
  ));
alter policy "mapas: leitura" on public.mapas
  using (public.is_membro(organizacao_id) or (
    public.org_ativa(organizacao_id) and exists (
      select 1 from public.edicoes e
      where e.mapa_id = mapas.id and e.organizacao_id = mapas.organizacao_id and e.publicada_em is not null
    )
  ));

-- As políticas SELECT existentes já incluem a equipe ou o administrador.
drop policy "cotas: equipe gerencia" on public.edicao_cotas;
create policy "edicao_cotas: criar autorizado" on public.edicao_cotas
  for insert to authenticated with check (public.is_membro(public.org_da_edicao(edicao_id)));
create policy "edicao_cotas: atualizar autorizado" on public.edicao_cotas
  for update to authenticated using (public.is_membro(public.org_da_edicao(edicao_id))) with check (public.is_membro(public.org_da_edicao(edicao_id)));
create policy "edicao_cotas: excluir autorizado" on public.edicao_cotas
  for delete to authenticated using (public.is_membro(public.org_da_edicao(edicao_id)));

drop policy "bloqueadas: equipe gerencia" on public.edicao_vagas_bloqueadas;
create policy "edicao_vagas_bloqueadas: criar autorizado" on public.edicao_vagas_bloqueadas
  for insert to authenticated with check (public.is_membro(public.org_da_edicao(edicao_id)));
create policy "edicao_vagas_bloqueadas: atualizar autorizado" on public.edicao_vagas_bloqueadas
  for update to authenticated using (public.is_membro(public.org_da_edicao(edicao_id))) with check (public.is_membro(public.org_da_edicao(edicao_id)));
create policy "edicao_vagas_bloqueadas: excluir autorizado" on public.edicao_vagas_bloqueadas
  for delete to authenticated using (public.is_membro(public.org_da_edicao(edicao_id)));

drop policy "edicoes: equipe gerencia" on public.edicoes;
create policy "edicoes: criar autorizado" on public.edicoes
  for insert to authenticated with check (public.is_membro(organizacao_id));
create policy "edicoes: atualizar autorizado" on public.edicoes
  for update to authenticated using (public.is_membro(organizacao_id)) with check (public.is_membro(organizacao_id));
create policy "edicoes: excluir autorizado" on public.edicoes
  for delete to authenticated using (public.is_membro(organizacao_id));

drop policy "inscricoes: equipe gerencia" on public.inscricoes;
create policy "inscricoes: criar autorizado" on public.inscricoes
  for insert to authenticated with check (public.is_membro(public.org_da_edicao(edicao_id)));
create policy "inscricoes: atualizar autorizado" on public.inscricoes
  for update to authenticated using (public.is_membro(public.org_da_edicao(edicao_id))) with check (public.is_membro(public.org_da_edicao(edicao_id)));
create policy "inscricoes: excluir autorizado" on public.inscricoes
  for delete to authenticated using (public.is_membro(public.org_da_edicao(edicao_id)));

drop policy "mapa_vagas: equipe gerencia" on public.mapa_vagas;
create policy "mapa_vagas: criar autorizado" on public.mapa_vagas
  for insert to authenticated with check (exists (select 1 from public.mapas m where m.id = mapa_vagas.mapa_id and public.is_membro(m.organizacao_id)));
create policy "mapa_vagas: atualizar autorizado" on public.mapa_vagas
  for update to authenticated using (exists (select 1 from public.mapas m where m.id = mapa_vagas.mapa_id and public.is_membro(m.organizacao_id))) with check (exists (select 1 from public.mapas m where m.id = mapa_vagas.mapa_id and public.is_membro(m.organizacao_id)));
create policy "mapa_vagas: excluir autorizado" on public.mapa_vagas
  for delete to authenticated using (exists (select 1 from public.mapas m where m.id = mapa_vagas.mapa_id and public.is_membro(m.organizacao_id)));

drop policy "mapas: equipe gerencia" on public.mapas;
create policy "mapas: criar autorizado" on public.mapas
  for insert to authenticated with check (public.is_membro(organizacao_id));
create policy "mapas: atualizar autorizado" on public.mapas
  for update to authenticated using (public.is_membro(organizacao_id)) with check (public.is_membro(organizacao_id));
create policy "mapas: excluir autorizado" on public.mapas
  for delete to authenticated using (public.is_membro(organizacao_id));

drop policy "segmentos: admin gerencia" on public.segmentos;
create policy "segmentos: criar autorizado" on public.segmentos
  for insert to authenticated with check ((select public.is_admin()));
create policy "segmentos: atualizar autorizado" on public.segmentos
  for update to authenticated using ((select public.is_admin())) with check ((select public.is_admin()));
create policy "segmentos: excluir autorizado" on public.segmentos
  for delete to authenticated using ((select public.is_admin()));

create index pre_inscricoes_inscricao_edicao_fk_idx
  on public.pre_inscricoes (inscricao_id, edicao_id);
