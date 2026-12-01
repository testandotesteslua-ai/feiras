set local lock_timeout = '5s';

alter table public.inscricoes
  add constraint inscricoes_id_edicao_key unique (id, edicao_id);

alter table public.pre_inscricoes
  drop constraint pre_inscricoes_inscricao_id_fkey,
  add constraint pre_inscricoes_inscricao_id_fkey
    foreign key (inscricao_id, edicao_id)
    references public.inscricoes (id, edicao_id)
    on delete set null (inscricao_id);

revoke insert, update on public.pre_inscricoes from public, anon, authenticated;
grant insert (edicao_id, nome, segmento_txt, tamanho, dia_unico, comprovante_path)
  on public.pre_inscricoes to authenticated;
grant update (nome, segmento_txt, tamanho, dia_unico, comprovante_path)
  on public.pre_inscricoes to authenticated;
