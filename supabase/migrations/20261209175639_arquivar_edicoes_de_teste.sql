alter table public.edicoes add column arquivada_em timestamptz;
grant select (arquivada_em) on public.edicoes to anon, authenticated;
comment on column public.edicoes.arquivada_em is 'Oculta a edição das listas correntes do aplicativo, preservando o registro e seu histórico.';
