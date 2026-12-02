alter table public.cn_chamados alter column perfil_origem drop default;
alter table public.cn_chamados drop constraint cn_chamados_perfil_origem_check;
alter table public.cn_chamados add constraint cn_chamados_perfil_origem_check check(perfil_origem in ('expositor','organizadora'));
