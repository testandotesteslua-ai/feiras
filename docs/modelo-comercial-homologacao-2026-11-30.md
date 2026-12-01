# Cola Nessa · implementação comercial para homologação

## Ambiente e inventário

- Data da intervenção · 30/11/2026, horário de São Paulo.
- Repositório `testandotesteslua-ai/feiras`, branch `codex/modelo-comercial-homologacao`.
- Supabase existente `guiieswqphjixidbtzvs`. O esquema `cn_comercial` já tinha catálogo, assinaturas, ciclos, lotes, reservas e movimentos. RLS estava habilitada nas seis tabelas. O catálogo tinha cinco planos e cinco adicionais desativados.
- As três migrações comerciais originais foram recuperadas do histórico do Supabase e sincronizadas com as versões originais. A alteração comercial usa as tabelas existentes e acrescenta configuração de homologação e preços, vagas de fundador, pedidos e trilha financeira.
- Foram observadas versões históricas diferentes para migrações anteriores de Mercado Pago e Asaas entre `main` e o Supabase. Elas continuam fora deste lote. O histórico completo deve ser tratado antes de executar um `db push` que abranja o projeto inteiro.
- As versões das funções Edge preexistentes foram comparadas antes e depois da instalação do endpoint comercial. O pagamento da inscrição continua sendo feito para o organizador no Mercado Pago, sem split ou comissão.

## Entrega

- Motor privado com serialização por organização, consumo de publicação e confirmação, devolução antes da data do evento, reservas compartilhadas e incrementais, prioridade ao lote com vencimento mais próximo e liberação de sobras no encerramento. Saldos livres vencidos não voltam a valer. Reservas continuam disponíveis para a própria edição durante a vigência do evento.
- Experimentação vinculada à primeira publicação comercial da organização, com 100 confirmações e sem exigir cartão. Cancelar antes da data sem inscrições nem pré-inscrições devolve os créditos. A janela de devolução termina no início da data do evento, no horário de São Paulo.
- Preços de teste em centavos, parâmetros de simulação no esquema privado, cotação e contratação em teste de 1–20 edições e 25–1.000 confirmações. Combinações exatas usam o preço do catálogo. O pedido registra versão de precificação, nome, limites, validade e preço. Uma alteração no preço entre cotação e pedido exige uma nova cotação.
- Avulsos e pacotes de 12 meses, ciclos mensais com renovação manual, seleção de plano no próximo ciclo, manutenção dos créditos pagos no cancelamento e até sete dias de regularização da condição de fundador. São 15 vagas históricas sem reaproveitamento, conforme a proposta técnica. A atribuição ocorre somente com ciclo pago e não define descontos permanentes.
- Tela `comercial.html` com a identidade visual existente, seleção de organização, catálogo e simulador, saldos, distribuição por edição, vencimentos, alertas de capacidade aos 80%, 90% e 100%, aviso de ciclo, histórico e painel administrativo financeiro separado.
- Endpoint Edge `comercial-mercado-pago-teste` instalado no Supabase. Checkout hospedado de teste e webhook próprios, com assinatura HMAC, consulta do pagamento ao provedor e validação de conta, modo de teste, valor, moeda, método e referência. Liquidação idempotente por ID e versão do pagamento. Estorno e contestação entram em revisão com histórico. A administração pode consultar o Mercado Pago para reconciliar um pedido por referência sem creditar o mesmo pagamento novamente.
- A configuração inicial tem zero organizações autorizadas para prévia ou compra. As ofertas seguem desativadas. Nenhum gatilho comercial foi ligado a publicações, inscrições ou pagamentos existentes.

## Validação de preços

A grade de lançamento tem 800 combinações. A simulação foi comparada com o menor custo de um plano mensal predefinido acrescido da combinação de pacotes necessária para cobrir as mesmas dimensões. O personalizado ficou abaixo em 797 combinações e empatou nas três correspondências exatas. Por exemplo, 2 edições e 175 confirmações custam R$ 59,98 na fórmula proposta e R$ 82,70 com a combinação de catálogo mais barata que atende essa demanda. A comparação usa o desembolso do pedido, com as vigências distintas preservadas. A grade confirma que a calibração comercial continua sendo condição para publicar os preços.

## Operação e pendências

- A prévia das telas depende de uma organização de homologação e do login de uma proprietária no mesmo domínio. O perfil administrativo usa a permissão geral existente. A branch não foi integrada à produção.
- Para testar o provedor de ponta a ponta, usar a aplicação e o vendedor de teste dedicados à cobrança da plataforma. Configurar `CN_MP_TOKEN_TESTE`, `CN_MP_VENDEDOR_TESTE`, `CN_MP_WEBHOOK_TESTE` e `CN_COMERCIAL_ORIGEM_TESTE` nos segredos do Supabase. A chave `CN_COMERCIAL_MP_TESTE` permanece desligada. O caminho de webhook é `/functions/v1/comercial-mercado-pago-teste/webhook`. Validar a emissão de Pix, cartão aprovado e recusado, notificações reais de teste e retorno do navegador.
- A integração comercial ainda precisa de recorrência autorizada no cartão, agendamento de conciliação periódica, upgrade imediato e proporcional, vigência e versionamento administrativo do catálogo e política de estorno e ajustes auditados. O painel marca revisões sem retirar retroativamente benefícios já utilizados.
- Aprovar margem e vigência promocional, preço regular e avulso personalizado, arredondamento de upgrades, condições econômicas de fundador e regras fiscais e de reembolso antes de produção. Definir retenção de vagas temporárias e tratamento de pagamentos tardios antes de integrar qualquer trava ao checkout da inscrição.
- Os avisos implementados aparecem no painel. Envios proativos, processamento periódico de encerramentos e expiração de assinaturas ainda precisam de integração. Os saldos, a vigência e a condição exibida de fundador já consideram as datas gravadas.

## Testes executados

- Duas suítes SQL com transações revertidas no Supabase atual. Cobertura de saldo inicial, 70/30, falha atômica por falta de créditos, reserva pós-vencimento, reserva incremental idempotente, encerramento, devolução repetida e posterior ao evento, isolamento por organização, compra bloqueada por padrão, cotação desatualizada, Pix pendente, cartão recusado, pacote com 12 meses após cancelamento, valor e meio incorretos, reenvio, renovação personalizada, conciliação restrita à administração, contestação e limite de 15 fundadores.
- Dois participantes em sessões SQL independentes tentaram o mesmo bloqueio usado na atribuição de fundador. A segunda recebeu `55P03` com `NOWAIT`. A suíte de 16 assinaturas verificou o teto em sequência. A corrida funcional de confirmações e a corrida completa de 16 liquidações ficam pendentes.
- O handler foi executado com Web Crypto no Node para validar HMAC correto, ID alterado, segredo alterado, assinatura vencida, cobrança desligada e conciliação sem sessão. Os testes versionados podem ser executados em Deno com `deno test --allow-env supabase/functions/comercial-mercado-pago-teste/index_test.ts`.
- As telas renderizaram com banco simulado. Foram verificados isolamento da organização nas chamadas, saldos, distribuição, avisos, retorno de pagamento e acesso administrativo. A revisão visual real de desktop e mobile ficou pendente após timeout do navegador de automação. A consulta ao checkout anterior ainda encontra um pagamento homologado de R$ 100,00 com inscrição confirmada e vaga vinculada. A repetição integral desse checkout, Pix e cartão com o provedor e a homologação completa ficam pendentes.

- A ferramenta de segurança sinalizou funções autenticadas com `SECURITY DEFINER` e RLS sem políticas em tabelas privadas. As funções expostas usam autorização explícita por proprietária ou administração, e os papéis de cliente não têm acesso às tabelas.
- Referências do provedor para a homologação. [Preferências e Pix](https://www.mercadopago.com.br/developers/pt/reference/online-payments/checkout-pro-preferences/create-preference/post) · [Webhooks](https://www.mercadopago.com.br/developers/pt/docs/checkout-pro-preferences/payment-notifications) · [Consulta de pagamentos](https://www.mercadopago.com.br/developers/pt/reference/online-payments/checkout-pro-preferences/search-payments/get).
