set local lock_timeout = '5s';

create or replace function public.ocupacao_areas(p_edicao uuid)
returns table(segmento text, marca_nome text, tamanho text)
language sql
stable security definer
set search_path to ''
as $function$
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
