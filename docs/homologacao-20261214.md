# Cola Nessa · 14/12/2026

## Verificações reproduzíveis

- Node 24 com PGlite e Docker. `node --experimental-transform-types --test scripts/*.test.mjs` passou em 63 testes. Os casos novos cobrem troca e falha de logo, galeria e HMAC comercial válido, divergente, expirado e com ID duplicado.
- `node scripts/check-financial-isolation-rest.mjs` passou com sete sessões e visitante em PostgreSQL, GoTrue e PostgREST locais. Verifica Pix, comprovantes inclusive pré-inscrição, extratos, delegação e revogação. A isenção exige acesso financeiro, rejeita valor já registrado, aceita repetição e permite desfazer antes de escolher vaga.
- `node scripts/check-client-security.mjs` passou. Em Chromium local, recorte e troca de logo, três fotos e recarga passaram com os trechos do aplicativo e um serviço de armazenamento simulado.

## Projeto oficial

As migrations 20261214150829 e 20261214151122 estão aplicadas. A primeira foi exercitada duas vezes com reversão. A consulta final encontrou três políticas, uma de cada nome. A auditoria de dependências diretas das políticas em funções públicas não encontrou EXECUTE ausente para authenticated. org_da_pre(uuid) continua restrita. A dona da marca pôde consultar seu arquivo e alterar a URL em transação revertida. O acesso a um caminho de pré-inscrição inexistente foi negado. Não houve novo upload no Storage oficial.

[TESTE · FEIRA PATROCINADA](https://colanessa.pages.dev/?e=5e9dfdb0-de5a-404a-9919-3740af1c8be4) foi publicada para 22/12/2026 com mapa de cinco vagas. A publicação reservou uma edição e cinco participações nos lotes exclusivos de homologação. O valor de referência de R$ 10 segue edições de teste anteriores. Não efetuar checkout. A organização aplica a isenção individual em Pagamento após confirmar a inscrição. Não existe isenção automática de toda a edição.

A inscrição em Artesanato, 2 m, a confirmação e a aplicação, retirada e reaplicação da isenção passaram sob os perfis da marca e organização em transação revertida. A edição ficou aberta com zero inscrições. Não repetimos a feira gratuita.

## Mercado Pago

A função comercial v20 preserva HMAC SHA-256, janela de dez minutos, validação do vendedor de teste e conferência do pagamento na API. A rota webhook recebe notificações sem JWT do Supabase. As ações internas exigem autenticação. A exceção administrativa expirada em 10/12 foi removida. A operação 192931547853 consta uma vez como aprovada com os dois lotes originais de edição e expositor. Nenhuma nova liquidação foi executada.

O 401 ocorre antes da consulta de live_mode no handler. A mensagem de teste pode divergir do ambiente da API. A versão anterior documentava revisão manual dessa operação. Não houve confirmação independente do ambiente na API, da aplicação emissora ou da chave configurada. Os logs consultados de 8, 9 e 14/12 não retornaram o motivo. Para encerrar, conferir no painel da aplicação a URL comercial e a correspondência do segredo com CN_MP_WEBHOOK_TESTE e reenviar a notificação existente com assinatura nova. Conferir o resultado e o log MP comercial webhook. Um HTTP 200 com processado falso não confirma liquidação.

## Atualização da integração comercial · função v21

A volta do checkout preserva somente identificadores válidos. Em Planos e créditos, a conta administradora autorizada consulta automaticamente a operação de um pedido aberto da organização atual e recarrega pedidos e saldos. Se o identificador de pagamento faltar, a busca usa a referência do pedido. A mesma busca fica disponível em Verificar pagamento com o campo vazio. O estado informado na URL nunca libera créditos. A conciliação administrativa continua restrita.

A função distingue pagamento confirmado, pendência, recusa, cancelamento, revisão e evento repetido. O webhook ainda exige HMAC. A API do provedor deve confirmar sandbox, recebedor, moeda, referência e meio. A função SQL confere o pedido e mantém a idempotência. Na inscrição, o fim das tentativas automáticas mantém a ação de consulta quando a confirmação continua pendente.

Os testes de integração com respostas simuladas cobriram retorno adulterado, repetição, perfil sem autorização, recarga do saldo, consulta por referência e webhook assinado com chave fictícia. A notificação com live_mode=true e consulta de API com live_mode=false pode ser processada. Quando a própria API retorna live_mode=true, a operação continua bloqueada. A entrega pelo Mercado Pago e o vínculo da chave da aplicação exigem validação externa. Não houve nova cobrança.

## Webhooks compartilhados · OAuth v81

As duas aplicações dos prints usam a rota de teste `mercado-pago-oauth-retorno/pagamentos`. A aplicação Cola Nessa também envia Order. A versão 80 exigia data.id numérico antes de verificar a assinatura. Um teste local reproduziu HTTP 401 com ID ORDTST e HMAC válido. Na versão 81, Orders de teste com assinatura válida e corpo correspondente recebem 200 sem consulta externa ou alteração financeira. IDs repetidos e assinatura incorreta continuam retornando 401. Corpo incompatível com uma Order autenticada retorna 400. Não foi possível recuperar logs das entregas de 27/11 para atribuir a causa histórica individual.

O checkout de planos define sua própria notification_url em `comercial-mercado-pago-teste/webhook`. O cadastro das duas URLs iguais no painel não permite deduzir o destino de cada entrega. A aplicação Marketplace Teste (3150463495692550) aparece no utilitário de homologação. O fluxo OAuth da Feira A usa outro client_id (6655504327390144). Não houve troca de IDs ou de segredos. O vínculo da aplicação com a credencial comercial não foi verificado no provedor.

O vendedor 3870233502 corresponde ao cadastro OAuth da Feira A e ao prefixo da preferência comercial de 192931547853. O painel informa entrega em 08/12 às 14h17 UTC. O banco registra aprovação às 14h37 UTC, com um pagamento e dois lotes. Esses horários não comprovam liquidação automática pelo webhook. Para validar a entrega atual, utilizar o simulador de teste do painel, sem nova compra. Uma Order não deve gerar créditos.

## Consulta de ordens em 15/12

Para o pedido terminado em b7dfb556, a pesquisa de pagamentos por referência retornou sem operação correspondente. O banco manteve o pedido aberto e os logs consultados mostraram HTTP 200 na conciliação. Isso não identifica a causa do erro exibido pelo checkout hospedado.

A consulta administrativa sem número agora também pesquisa merchant_orders por referência quando não encontra pagamento. A ordem orienta a consulta individual e nunca autoriza créditos sozinha. Os testes com respostas simuladas cobriram ausência de ordem, ordem vazia, operação repetida, múltiplas operações, vendedor divergente, referência divergente, live_mode verdadeiro e aprovação sandbox. A consulta com a sessão da organização ainda precisa confirmar o resultado do provedor para o pedido aberto.

### Ajuste da consulta de ordens

Em 15/12, o histórico mostrou erro HTTP 502 gerado pelo próprio conciliador após a pesquisa sem pagamento correspondente. A versão anterior não registrava o formato da resposta do provedor. A mensagem não permite identificar a causa da falha no checkout hospedado.

O conciliador agora pesquisa a ordem com o preference_id extraído do link salvo pelo servidor, sob a autorização administrativa já existente. Para pedidos antigos sem esse identificador, usa a referência externa. Quando a lista é nula, só considera a busca vazia se o total for explicitamente zero. Respostas inconclusivas não geram créditos. O diagnóstico registra apenas formato e contagem. Os testes simulam lista nula, total incompatível e preferência divergente.

## Comparação direta das quatro preferências · 15/12

Consultas GET autenticadas no Mercado Pago, sem criar preferências nem movimentar valores. O diagnóstico temporário foi removido. A versão 27 publicada foi conferida contra o código do repositório.

| Pedido | Data em Brasília | Ordens | Pagamentos | Retorno |
| --- | --- | ---: | ---: | --- |
| 67cb4275 | 08/12 | 1 | 1 | /comercial.html |
| 040bd04c | 14/12 | 0 | 0 | /comercial.html com pedido |
| b96b020f | 14/12 | 0 | 0 | /comercial.html com pedido |
| b7dfb556 | 15/12 | 0 | 0 | /comercial.html com pedido |

As quatro preferências foram acessíveis pela credencial comercial atual, vinculada a um vendedor com a marca test_user. O client_id retornado foi 1642877554180041 nas quatro. O nome do perfil no painel não permite inferir esse identificador. A referência externa e o recebedor conferem em cada caso. O valor de R$ 29,90, a moeda BRL, o parcelamento em uma vez, exclusões de meios, comissão zero, validade de aproximadamente 30 minutos, URL de notificação comercial e domínio sandbox coincidem. A pesquisa das três preferências recentes retornou total zero e elements nulo.

A API do pagamento de 08/12 confirma approved, accredited e live_mode=true. A referência e o ID reproduzem o hash da exceção administrativa expirada em 10/12. A operação foi atualizada às 11h17 e registrada no banco às 11h37. Não há comprovação de liberação automática. A credencial atual é da família APP_USR em conta de teste. Não há evidência de que os valores secretos sejam idênticos aos de 08/12. O bloqueio comercial para live_mode=true continua em vigor.

Nas preferências novas, a aplicação voltou a enviar /comercial.html nas três URLs de retorno. A referência externa continua sendo lida. Se o provedor omitir o pedido, a mesma aba pode recuperar seu identificador por até 30 minutos, vinculado ao usuário e à organização. A informação local não autoriza crédito. O checkout hospedado falhou antes de retornar à aplicação. Não há prova de que o parâmetro causou o erro. Nenhuma preferência anterior foi alterada.

A suíte local passou em 69 testes. Não houve nova tentativa de pagamento no provedor. A compatibilidade da credencial com o fluxo de teste e uma liquidação automática sem exceção continuam pendentes.

## Validação comercial por ordem de teste · atualização de 15/12

Esta seção atualiza a regra histórica de bloqueio de live_mode descrita acima. A conta vendedora de teste mostrou a aplicação TestApp-1c4523a1 com o mesmo identificador registrado nas quatro preferências comerciais. A consulta autenticada da operação de 08/12 retornou live_mode=true no pagamento e is_test=true na ordem do Mercado Pago. A identificação da ordem veio do próprio pagamento consultado pela API.

O webhook assinado, a consulta por ID e a busca por referência usam o mesmo validador. O vendedor precisa ter o ID configurado, site MLB, apelido de teste e a marca test_user. Para pagamentos com live_mode=true, a função exige também:

- Ordem do tipo mercadopago consultada por HTTPS no provedor, com is_test booleano verdadeiro, ID e referência externa correspondentes.
- Mesmo vendedor e mesmo comprador da transação, com IDs distintos.
- Um único registro correspondente ao pagamento dentro da ordem, em BRL e com o mesmo valor. Para aprovar, a ordem deve confirmar a aprovação desse pagamento e o total deve corresponder.
- Preferência vinculada exatamente à URL sandbox salva no pedido de uma organização de homologação habilitada. Apenas o serviço pode executar a nova função SQL.

Continuam em vigor as verificações de assinatura, acesso, valor, meio, estado e idempotência. A mensagem recebida do navegador ou do webhook não comprova o ambiente. A regra não contém IDs de uma operação específica e não requer exceção temporária.

Foi executado um diagnóstico temporário somente de leitura sobre a operação anterior, com autenticação de curta duração. O validador passou sem chamar a liquidação. A verificação SQL bloqueou preferência trocada e não deu acesso a anon ou authenticated. Os testes locais incluíram ordem real, indicação de teste inválida, vendedor sem marca de teste, identidade divergente, valor, moeda, referência, preferência e status inconsistentes, resposta indisponível e repetição do evento.

As tentativas sem ordem em 14 e 15/12 não passam por essa validação. Permanece pendente comprovar a criação da ordem e a liquidação automática em uma nova compra de teste, quando autorizada. Nenhum pagamento anterior foi reprocessado.

Suíte de regressão após a mudança — 70 testes aprovados. A função comercial v32 está ativa e o código publicado foi conferido. A operação anterior manteve um pagamento, um evento e dois lotes.

### 16/12 — Saldo do comprador no Avulso
O checkout Sandbox aprovou R$ 29,90 com saldo e o webhook respondeu 200. O log revelou recusa interna do meio de pagamento. A versão 33 exige account_money no tipo e no método. A liquidação distingue o meio efetivo do escolhido e permite saldo apenas para Avulso com preferência sandbox e homologação habilitada. A suíte comercial verificou saldo com os dois campos e rejeição do tipo isolado. O evento anterior precisa de conciliação autenticada pelo histórico. Confirmar pedido pago e um lote por tipo antes de considerar a integração homologada. Cartão ainda sem aprovação nesta rodada.

### 16/12 — Confirmação e pesquisa
Conferência no Supabase após conciliação do Avulso com saldo confirmou pedido pago, um lote de 1 edição e um de 50 expositores. Pesquisa por operação vinculada é somente leitura e exige admin titular da organização habilitada. Confirmados bloqueio sem sessão e ausência de EXECUTE para anon. Em Chromium com resposta simulada, Enter, Buscar operação e Limpar funcionaram. Suíte com 71 testes aprovados. Pesquisa autenticada na interface publicada ainda sem teste de ponta a ponta.

### 16/12 — Escolha por oferta
Cartão de crédito e Pix agora têm botões por oferta comercial paga em homologação. O saldo continua disponível no Avulso quando oferecido pelo provedor. Testes com respostas simuladas cobriram escolha por botão, exclusões da preferência e conciliação de cartão, Pix e saldo. 72 testes passaram. Nenhuma compra nova. A aprovação externa com cartão e Pix segue pendente.

### 16/12 — Avulso com cartão salvo no Sandbox
Às 11h35 de Brasília, a compra de R$ 29,90 com comprador de teste autenticado e cartão salvo foi aprovada. O webhook comercial respondeu HTTP 200. O banco confirmou meio efetivo cartão, pedido pago e emissão única de 1 edição e 50 vagas no mesmo instante, sem conciliação manual. Permanecem sem confirmação o cartão digitado sem login e o Pix.

### 16/12 — Pix no Checkout Pro
Pedido Pix aberto sem pagamento associado. A tela do comprador ofereceu apenas saldo. A versão 34 consulta os métodos do vendedor de teste após autorização da organização e antes de criar o pedido, e envia pix como preferência quando ativo. Os 73 testes passaram, incluindo cenários simulados com Pix ativo e inativo. A disponibilidade na conta e o QR Code no Sandbox seguem sem confirmação. Não realizar transferência bancária.

### 16/12 — Comparação direta no Checkout Pro
Consulta somente leitura com a credencial do vendedor de teste brasileiro. A API de métodos retornou dez entradas, incluindo Visa e Mastercard de crédito e saldo ativos. Não havia entrada pix. A consulta não determina se a causa está na conta ou no ambiente de teste.

Foram conferidos o vendedor, a referência externa e o identificador de cada preferência antes de pesquisar ordens por preference_id e pagamentos por external_reference.

| Fluxo de R$ 29,90 | Ordens | Pagamentos |
|---|---:|---:|
| Cartão salvo com login | 1 | 1 aprovado e creditado |
| Cartão sem login, primeira tentativa analisada | 0 | 0 |
| Cartão sem login, segunda tentativa analisada | 0 | 0 |
| Tentativa Pix sem confirmação no checkout | 0 | 0 |

Os três checkouts de cartão usavam a mesma aplicação, vendedor, site MLB, endereço sandbox, valor, uma parcela e as mesmas exclusões de tipos. Nenhum exigia wallet_purchase. A URL de notificação comercial estava presente em todos. Sem ordem ou pagamento localizado, não há recusa de emissor demonstrada nem evento de pagamento para conciliar. Solicitar rastreamento ao provedor. Não inferir disponibilidade em produção.

A rotina temporária de diagnóstico foi removida. Versão 36 ativa com conteúdo idêntico à 34. Nenhuma compra, alteração de credencial ou liberação de crédito no diagnóstico.

### 16/12 — Diagnóstico isolado de visitante
Em Planos e créditos, o botão Testar cartão sem login exige administrador titular da Feira A com homologação habilitada. Usa o init_point original após conferir vendedor brasileiro de teste, aplicação, referência, URL, moeda e valor de R$ 29,90. Não cria pedido comercial. A referência exclusiva cn-visitante-teste impede a conciliação comercial e o webhook assinado consulta o provedor sem conceder benefícios. O fluxo normal permanece em sandbox_init_point.

Registra HTTP da criação da preferência e x-request-id quando disponível. O identificador de erro da página hospedada depende do Mercado Pago. Não registrar tokens, cartões ou conteúdo das requisições. Usar apenas cartão oficial de teste em sessão sem login. A faixa Sandbox pode estar ausente.

74 testes automatizados passaram com simulação do provedor, incluindo bloqueios e webhook sem créditos. Sem transação externa nesta etapa. O teste de visitante permanece pendente. Segundo a orientação recebida, o Pix não é homologável com esse vendedor de teste. Nenhum teste financeiro real autorizado.

### 18/12 — Cartão de visitante aprovado
A preferência de diagnóstico via init_point retornou HTTP 201. O cartão de teste sem login foi aprovado por R$ 29,90. Webhook HTTP 200. Consulta posterior ao Mercado Pago confirmou live_mode=true no pagamento e is_test=true na ordem, com aplicação, vendedor, comprador, valor, referência e pagamento vinculados. Nenhum pedido, pagamento comercial ou lote de créditos criado pela simulação. Diagnóstico temporário removido.

O cartão comercial de homologação da Feira A agora abre o init_point original após verificar a aplicação, o vendedor de teste, o site MLB e a correspondência das duas URLs. A URL sandbox segue armazenada como vínculo para a conciliação. A retomada consulta a preferência salva sem criar outra. Demais organizações e Pix mantêm o fluxo anterior. 75 testes passaram, incluindo criação e retomada simuladas. Teste de interface isolado rejeitou outro domínio de fluxo para Pix e outra organização e URL com parâmetro extra. A emissão automática de créditos para visitante pelo botão comercial ainda não foi testada de ponta a ponta.

### 18/12 — Recusa no checkout comercial de visitante
O Mercado Pago informou cc_rejected_high_risk e is_test=true. Webhook HTTP 200, tentativa rejeitada, pedido aberto e nenhum crédito emitido. A consulta do histórico passa a mostrar a última tentativa recusada e a pesquisa identifica a operação rejeitada mesmo quando outra tentativa paga o pedido. O estado financeiro do pedido não foi alterado.

Em teste local transacional com cartão, a recusa emitiu zero créditos. Outra operação aprovada no mesmo pedido emitiu 1 edição e 50 vagas. A repetição da aprovação não duplicou os lotes. A aprovação comercial sem login pelo provedor segue pendente. Não há indicação de que repetir a tentativa resolverá a decisão de risco.
