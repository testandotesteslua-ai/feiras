set local lock_timeout = '3s';
create index "ciclos_assinatura_id_organizacao_id_fk_idx" on "cn_comercial"."ciclos" ("assinatura_id", "organizacao_id");
create index "ciclos_plano_codigo_fk_idx" on "cn_comercial"."ciclos" ("plano_codigo");
create index "fundadores_assinatura_id_organizacao_id_fk_idx" on "cn_comercial"."fundadores" ("assinatura_id", "organizacao_id");
create index "lotes_creditos_ciclo_id_organizacao_id_fk_idx" on "cn_comercial"."lotes_creditos" ("ciclo_id", "organizacao_id");
create index "movimentos_reserva_id_organizacao_id_fk_idx" on "cn_comercial"."movimentos" ("reserva_id", "organizacao_id");
create index "pedidos_codigo_fk_idx" on "cn_comercial"."pedidos" ("codigo");
create index "reservas_lote_id_organizacao_id_tipo_fk_idx" on "cn_comercial"."reservas" ("lote_id", "organizacao_id", "tipo");
create index "cn_central_historico_autor_id_fk_idx" on "public"."cn_central_historico" ("autor_id");
create index "cn_chamados_edicao_id_fk_idx" on "public"."cn_chamados" ("edicao_id");
create index "cn_chamados_organizacao_origem_id_fk_idx" on "public"."cn_chamados" ("organizacao_origem_id");
create index "cn_chat_leituras_user_id_fk_idx" on "public"."cn_chat_leituras" ("user_id");
create index "cn_mensagens_autor_id_fk_idx" on "public"."cn_mensagens" ("autor_id");
create index "edicao_vagas_bloqueadas_vaga_id_fk_idx" on "public"."edicao_vagas_bloqueadas" ("vaga_id");
create index "edicoes_mapa_id_fk_idx" on "public"."edicoes" ("mapa_id");
create index "feedbacks_edicao_id_fk_idx" on "public"."feedbacks" ("edicao_id");
create index "ia_usos_organizacao_id_fk_idx" on "public"."ia_usos" ("organizacao_id");
create index "inscricoes_divide_com_fk_idx" on "public"."inscricoes" ("divide_com");
create index "inscricoes_marca_id_fk_idx" on "public"."inscricoes" ("marca_id");
create index "inscricoes_vaga_id_fk_idx" on "public"."inscricoes" ("vaga_id");
create index "marcas_segmento_fk_idx" on "public"."marcas" ("segmento");
create index "montadores_inscricao_id_fk_idx" on "public"."montadores" ("inscricao_id");
create index "mp_checkout_inscricoes_organizacao_id_fk_idx" on "public"."mp_checkout_inscricoes" ("organizacao_id");
create index "mp_inscricoes_checkout_teste_organizacao_id_fk_idx" on "public"."mp_inscricoes_checkout_teste" ("organizacao_id");
create index "mp_oauth_tentativas_teste_user_id_fk_idx" on "public"."mp_oauth_tentativas_teste" ("user_id");
create index "mp_planos_teste_primeira_edicao_id_fk_idx" on "public"."mp_planos_teste" ("primeira_edicao_id");
create index "organizacoes_criado_por_fk_idx" on "public"."organizacoes" ("criado_por");
create index "pre_inscricoes_edicao_id_fk_idx" on "public"."pre_inscricoes" ("edicao_id");
create index "pre_inscricoes_inscricao_id_fk_idx" on "public"."pre_inscricoes" ("inscricao_id");
create index "propostas_espacos_organizacao_id_fk_idx" on "public"."propostas_espacos" ("organizacao_id");
create index "push_subs_user_id_fk_idx" on "public"."push_subs" ("user_id");
create index "vagas_ocupadas_vaga_id_fk_idx" on "public"."vagas_ocupadas" ("vaga_id");

alter policy "cn_chamado_create" on public."cn_chamados"
  with check (((autor_id = (select auth.uid())) AND (status = 'aberto'::text)));
alter policy "cn_chamado_read" on public."cn_chamados"
  using (((autor_id = (select auth.uid())) OR is_admin()));
alter policy "cn_mensagem_insert" on public."cn_mensagens"
  with check (((autor_id = (select auth.uid())) AND (EXISTS ( SELECT 1
   FROM cn_chamados c
  WHERE ((c.id = cn_mensagens.chamado_id) AND (c.status <> 'resolvido'::text) AND ((c.autor_id = (select auth.uid())) OR is_admin()))))));
alter policy "cn_mensagem_read" on public."cn_mensagens"
  using ((EXISTS ( SELECT 1
   FROM cn_chamados c
  WHERE ((c.id = cn_mensagens.chamado_id) AND ((c.autor_id = (select auth.uid())) OR is_admin())))));
