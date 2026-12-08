# Cola Nessa · Etapa 03

A migration `20261208112408_integrar_creditos_edicoes_inscricoes.sql` conecta o motor comercial existente à publicação, à curadoria, à desistência e ao encerramento. O catálogo, os preços e as preferências de pagamento foram preservados. Planos do organizador e pagamentos dos expositores continuam em fluxos separados, sem split ou comissão. Compras continuam disponíveis somente na homologação autorizada, nos termos da configuração existente.

## Regras implementadas

| Ação | Efeito |
| --- | --- |
| Salvar uma edição nova sem abertura imediata nem agendada | Mantém como rascunho e deixa o saldo intacto. A consulta da tabela de edições respeita a visibilidade do rascunho. |
| Abrir ou agendar as inscrições pela primeira vez | Publica e registra os créditos na mesma transação. A organização deve estar ativa e a conta precisa ter permissão de edição. |
| Usar a edição experimental | Uma publicação e 100 confirmações por organização. Se o cancelamento antes do evento devolver integralmente a reserva experimental, a organização pode usar o benefício na edição substituta. |
| Publicar com saldo pago | Consome um crédito de edição. Quando o cadastro informa o total de espaços, o motor reserva essa capacidade. Sem total informado, cada confirmação aloca capacidade conforme necessário. |
| Confirmar ou reconfirmar | A decisão de curadoria, o status e o lançamento de crédito são atômicos pela RPC do painel. Gravações diretas e inserções vindas de outras RPCs passam pelos mesmos gatilhos de crédito. O banco rejeita aprovações sem saldo válido. |
| Desistir antes do primeiro dia | Uma confirmação ativa devolve uma unidade à reserva, incluindo quando o expositor usa o fluxo que exclui sua inscrição. Uma reconfirmação consome novamente. No primeiro dia e depois dele, a unidade consumida permanece contabilizada. |
| Cancelar uma edição | Antes do primeiro dia, libera o saldo da reserva de expositores quando todas as inscrições registradas foram canceladas individualmente, não há pré-inscrições e não existe consumo líquido de participação. O crédito de edição só volta quando a edição não teve inscrição, pré-inscrição nem consumo de participação. A liberação retorna ao lote original e respeita o vencimento. Uma edição com créditos liberados só volta ao calendário por uma nova publicação. |
| Encerrar após o último dia em Brasília | A rotina agendada roda a cada 15 minutos, em lotes de até 100 edições. Libera apenas capacidade de expositor sem uso e é idempotente. Um lote vencido segue indisponível para novas confirmações. |
| Solicitar cancelamento de assinatura de teste | Desliga a renovação local de assinaturas ativas ou inadimplentes, preserva a data original do pedido e mantém os ciclos já pagos. |

As edições já existentes recebem a marca de publicação sem consumo retroativo e seguem usando o fluxo anterior de inscrições. Cada organização pode usar o benefício experimental na primeira publicação contabilizada após a migração. Os rascunhos novos passam a usar a regra acima.

## Verificação

- `node --test scripts/check-commercial-editions.test.mjs` sobe PostgreSQL 17 local e aplica a estrutura comercial versionada e a migration nova sobre dados fictícios. Exercita papéis da API, concorrência em duas conexões, capacidade de 100, publicação imediata e agendada, reversão de operações incompletas, desistência, nova confirmação, cancelamento, vencimento, encerramento e bloqueios de catálogo e preço. Inclui PostgREST para verificar o fluxo por HTTP. O ambiente de teste é descartado ao final.
- A integração com o agendador é verificada pelo comando que ele recebe. A execução periódica do `pg_cron` requer validação em homologação.
- `node --experimental-transform-types --test scripts/check-payment-edges.test.mjs` cobre as regressões de OAuth, checkout e webhook de inscrição já previstas na aplicação.
- `node scripts/check-client-security.mjs` e `git diff --check` cobrem verificações estáticas.

## Publicação

O Supabase oficial foi consultado para inspecionar a estrutura e a extensão `pg_cron`. A branch não aplica mudanças ao projeto oficial. Antes do rollout, confirmar um backup válido e a ordem com o PR #15. Aplicar a migration antes de servir o frontend novo, que passa a chamar `cn_comercial_decidir_inscricao`. O frontend anterior ainda grava a confirmação pelas tabelas, onde o gatilho já aplica a regra de créditos.

A versão combinada com o PR #15 deve ser verificada em homologação, incluindo publicação, vínculo de pré-inscrições, desfazer cancelamento, leitura pelos papéis reais e execução do agendamento. O piloto precisa considerar que, depois da edição experimental, uma nova publicação exige créditos válidos da organização e as ofertas reais continuam desativadas.
