create schema cn_comercial;
revoke all on schema cn_comercial from public,anon,authenticated;
create table cn_comercial.catalogo (
 codigo text primary key, nome text not null, modalidade text not null check(modalidade in ('experimental','avulso','mensal','pacote')),
 edicoes integer not null check(edicoes>=0), capacidade integer not null check(capacidade>=0),
 regular_centavos integer not null check(regular_centavos>=0), lancamento_centavos integer not null check(lancamento_centavos between 0 and regular_centavos),
 validade_meses integer check(validade_meses>0), ativo boolean not null default false,
 check(edicoes+capacidade>0)
);
alter table cn_comercial.catalogo enable row level security;
revoke all on cn_comercial.catalogo from public,anon,authenticated;
insert into cn_comercial.catalogo(codigo,nome,modalidade,edicoes,capacidade,regular_centavos,lancamento_centavos,validade_meses) values
('experimental','Experimentação','experimental',1,100,0,0,null),
('avulso','Avulso','avulso',1,50,4990,2990,12),
('essencial','Essencial','mensal',2,100,7990,4990,1),
('profissional','Profissional','mensal',4,200,13990,8990,1),
('expansao','Expansão','mensal',8,400,22990,14990,1),
('extra10','+10 expositores','pacote',0,10,990,690,12),
('extra25','+25 expositores','pacote',0,25,1990,1290,12),
('extra50','+50 expositores','pacote',0,50,3490,1990,12),
('extra100','+100 expositores','pacote',0,100,5990,3490,12),
('extraedicao','+1 edição','pacote',1,0,1990,1490,12);
comment on schema cn_comercial is 'Estrutura comercial independente; não exposta ao cliente e não integrada ao checkout de inscrições.';
comment on column cn_comercial.catalogo.ativo is 'Desativado até homologação comercial; preços regulares previstos, não histórico de cobrança.';
