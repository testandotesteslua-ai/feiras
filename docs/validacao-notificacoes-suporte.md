# Cola Nessa · Etapa 05

A migration `20261207182249_proteger_entrega_notificacoes.sql` reaproveita a configuração de push, as preferências, as assinaturas, as políticas de suporte e os quatro agendamentos existentes no Supabase. O agendamento que verificava a abertura agora processa a fila de push. O agendamento que efetivamente abre inscrições continua rodando a cada minuto.

| Fluxo | Regra |
| --- | --- |
| Publicação e abertura | Rascunhos ficam silenciosos, inclusive em edições de data e local. A transição para publicada registra um aviso de nova edição. Se a publicação já abrir inscrições, esse aviso cobre as duas ações. Para abertura posterior, o aviso é registrado quando o banco efetivamente abre as inscrições. |
| Destinatários | Curadoria e feedback vão para a proprietária e a equipe com edição. Comprovantes e pedidos de reembolso exigem permissão financeira. Expositores recebem os tipos pertinentes à própria inscrição ou ao histórico de participação naquela organização. O envio revalida permissões e preferências. |
| Lembretes | Confirmados elegíveis recebem o lembrete na véspera e o pedido de feedback após a edição. O registro de envio e a chave da fila evitam que duas execuções criem dois avisos. |
| Reenvio | A fila privada guarda o evento sem o texto do chamado, sem credenciais e sem endpoints. A Edge Function salva o progresso por dispositivo, retenta falhas temporárias em intervalos crescentes e encerra depois de seis tentativas ou um dia. Assinaturas expiradas são removidas após HTTP 404 ou 410. Uma interrupção entre a aceitação do push e o registro no banco ainda pode provocar reenvio. O identificador estável permite ao navegador substituir o aviso repetido. |
| Suporte | A lista do solicitante e seu contador usam o perfil e, quando aplicável, a organização selecionada. Chamados da organização exigem vínculo atual. Leitura por pessoa e perfil avança com data e identificador da mensagem, inclusive se duas mensagens tiverem a mesma data. Resolvidos ficam recolhidos no histórico. Visitantes continuam usando o protocolo privado antes do cadastro. |

## Validação

- `FEIRAS_PGLITE_MODULE=… node --test scripts/check-notifications-support.test.mjs` exercita os produtores, papéis, agendamentos, fila, contadores, suporte anônimo e falhas do provedor com dados fictícios. O caminho alternativo do módulo pode ser omitido quando `@electric-sql/pglite` está disponível na resolução normal do Node.
- A suíte simula falhas HTTP 429 e assinaturas com HTTP 410. A repetição conserva as entregas que já foram registradas.
- `deno check supabase/functions/notificacoes-colanessa/index.ts` verifica a Edge Function. A entrega real em um navegador e o disparo do Supabase Cron ficam para homologação.

## Ordem de publicação

Após confirmar o backup e homologar os PRs #15, #16 e #17, implantar a versão da Edge Function que aceita as chamadas antigas e reconhece a fila. Aplicar a migration da Etapa 05 em seguida. Servir o frontend novo depois da migration, pois ele usa o contador por contexto. Conferir abertura agendada, resposta de suporte e push de teste em um navegador com notificações autorizadas.
