set local lock_timeout = '5s';

-- Keep ticket identity, status and timestamps derived by the database.
revoke insert on public.cn_chamados, public.cn_mensagens from public, anon, authenticated;
grant insert (tipo, assunto, descricao, categoria, edicao_id, perfil_origem, organizacao_origem_id)
  on public.cn_chamados to authenticated;
grant insert (chamado_id, mensagem)
  on public.cn_mensagens to authenticated;
