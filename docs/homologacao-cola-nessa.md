# Cola Nessa · Documento mestre de homologação

Revisão de 1º de dezembro de 2026

**Situação:** correções publicadas. O pagamento das inscrições pelo OAuth do organizador ainda não está homologado. A monetização continua sem cobranças reais.

## Versão publicada

- Commit funcional `62558546af4ceea85aed7b641c17589a4c3f112b` na `main`. [GitHub](https://github.com/testandotesteslua-ai/feiras/commit/62558546af4ceea85aed7b641c17589a4c3f112b)
- Cloudflare Pages confirmou o deploy de produção `9c0f6573-867b-4eb5-ab4b-72db73bab9aa` para o commit funcional. O HTML público respondeu 200 e informa a versão `202611281039`. [Ambiente oficial](https://colanessa.pages.dev/)
- Supabase com `mercado-pago-oauth-retorno` versão 60 e `asaas-sandbox` versão 11. O código consultado no serviço corresponde aos arquivos publicados.
- Migração oficial `20261201220734_proteger_vinculos_e_financas_pre_inscricoes` aplicada e validada no banco.

A pasta inicial estava vazia. A cópia local foi obtida da `main` em `0f76254`. Sessões anteriores continham artefatos locais de QA de pagamentos e uma interface comercial fora do GitHub. O Supabase oficial também contém funções e migrações posteriores à base do repositório. O histórico local de migrações é parcial e precisa ser reconciliado antes de reproduzir o esquema completo.

## Bugs corrigidos e implementações

- O webhook verifica a assinatura e usa a referência da cobrança retornada pelo provedor. Confere vendedor, organização piloto, moeda e valor. Solicita nova entrega quando a preferência ainda está sendo gravada.
- A reabertura do checkout confere a preferência, o item, o valor, a moeda e a ausência de comissão.
- As operações do Asaas devolvem HTTP 410 e os webhooks históricos são encerrados com HTTP 204. As duas conexões históricas, sem checkout em andamento, foram preservadas.
- A pré-inscrição só pode se vincular a inscrição da mesma edição. A API deixou de alterar diretamente os dados financeiros e o vínculo. A rotina autorizada de vínculo e o anexo de comprovante continuam disponíveis.

## Testes e evidências

| Verificação | Resultado e alcance |
| --- | --- |
| `node --experimental-transform-types --test scripts/check-payment-edges.test.mjs` | Seis testes passaram com provedor e banco simulados. Cobertura de assinatura, estados aprovado, pendente, recusado e reembolsado encaminhados à conciliação, vendedor e valor divergentes, preferência em gravação, comissão e Asaas. |
| `node scripts/check-client-security.mjs`, `node --check sw.js` e `git diff --check` | Passaram. Três scripts embutidos no HTML oficial também passaram na validação de sintaxe. |
| HTTPS oficial | Página e manifesto HTTP 200. Ícone iOS PNG 180×180. Callback OAuth HTTP 200. Operação sem autenticação e webhook sem assinatura HTTP 401. Asaas HTTP 410 e webhook legado HTTP 204. |
| Conciliação no banco | Teste em transação revertida. Reentrega do mesmo identificador manteve a confirmação. Valor divergente e modo de produção foram ignorados. |
| Autorização no banco | Teste em transação revertida. Proprietária autorizada, integrante restrita com edição e limpeza bloqueadas, acesso de equipe negado em outra organização. |
| Migração | Restrição validada no catálogo. Gravação financeira e vínculo direto bloqueados ao papel autenticado. Anexo e rotina autorizada continuam permitidos. A tabela estava vazia antes e depois. |
| Feira A histórica | Duas cobranças de teste constam conciliadas com o valor na inscrição. Uma tem vaga registrada. São registros do checkout com credencial direta de vendedor de teste. |
| Mercado Pago | A aplicação de teste não retornou notificações. O histórico da aplicação principal mostra três eventos legados `order` rejeitados com 401. A avaliação do pagamento recente pelo provedor retornou erro genérico nas duas aplicações. |
| Desktop, mobile e console | A automação do navegador e a alternativa com Edge em segundo plano ficaram indisponíveis. O teste de instalação no iPhone também segue pendente. |

## Reteste OAuth da Feira A

O retorno de 1º de dezembro às 19h49 de Brasília confirmou a identidade do vendedor esperado. A função bloqueou a troca de credencial porque o campo `live_mode` do Mercado Pago não confirmou modo de teste. O vínculo anterior continuou registrado. A solicitação OAuth agora envia `test_token` como texto, conforme o exemplo oficial, e mantém a validação de modo e identidade antes de gravar. O teste automatizado simula a aceitação em teste e o bloqueio da resposta de produção. O reteste real às 19h58 de Brasília ainda confirmou o vendedor e foi bloqueado pelo mesmo critério de ambiente. A mudança de formato, embora testada, não resolveu a divergência na resposta real do provedor. O checkout e a conciliação do piloto não foram alterados. A próxima validação é a consulta OAuth existente da aplicação Marketplace Teste, com PKCE e somente leitura de registros históricos.

Às 20h01 de Brasília, o vendedor concluiu a consulta OAuth independente na aplicação Marketplace Teste. A consulta autenticada, que valida a conta de teste e o recebedor, retornou um pagamento histórico de R$ 10,00 aprovado (`accredited`) sem comissão de marketplace registrada. A API reportou `live_mode: true` **no objeto do pagamento**. Isso não identifica o modo da credencial que o aplicativo recebe no retorno OAuth. A preferência de controle com comissão zero tinha vendedor coerente e nenhum pagamento, assim como o controle histórico com comissão. O pagamento aprovado e sua preferência não foram encontrados nas tabelas de conciliação atual ou legada das inscrições. A leitura OAuth histórica está comprovada. A criação de uma cobrança de inscrição com essa autorização e o processamento pelo webhook do Cola Nessa ainda precisam ser verificados.

## Checkout da inscrição na Feira A

Em 1º de dezembro de 2026 às 20h11 de Brasília, o checkout da edição de teste aprovou R$ 10,00. O Supabase registrou a mesma operação, o valor esperado, o vendedor de teste correto e a inscrição paga, sem comprovante manual. A expositora escolheu a vaga 7 no app. A consulta posterior ao banco confirmou a vaga vinculada à inscrição paga e a ocupação registrada no mapa. O extrato da conta vendedora de teste exibiu a mesma operação como venda de R$ 10,00 às 20h11, confirmando o recebimento na conta esperada. O extrato não identifica a aplicação que assinou a notificação.

As duas notificações do Mercado Pago para essa operação receberam HTTP 401 por assinatura divergente. A inscrição foi conciliada após o retorno ao Cola Nessa e a consulta de pagamento ao provedor. O fluxo de compra e conciliação após retorno está verificado com a credencial direta de teste. A confirmação por webhook sem retorno do comprador e a emissão usando a credencial OAuth do vendedor continuam pendentes.

### Simulação do webhook pelo Mercado Pago

Em 1º de dezembro de 2026 às 20h35 de Brasília, a simulação na aplicação Cola Nessa Marketplace Teste referente à mesma operação chegou à rota de pagamentos de inscrições e retornou HTTP 200. A inscrição permaneceu paga em R$ 10,00, com a vaga 7 e sem duplicidade registrada. O resultado valida a aceitação do envio simulado para uma operação já conciliada. As notificações espontâneas da compra original receberam HTTP 401. A confirmação de uma nova inscrição somente pela notificação espontânea continua pendente.

### Compra de teste sem retorno ao app

A edição `TESTE · Confirmação automática Feira A` usa uma nova inscrição aprovada de R$ 10,00. O checkout desta edição omite os URLs de retorno e o redirecionamento automático. O teste continua usando a credencial direta do vendedor de teste. A validação deve comparar a entrega espontânea do webhook e a confirmação no banco enquanto a pessoa compradora permanece no Mercado Pago.

Na compra sem retorno automático, às 22h19 de 1º de dezembro de 2026 em Brasília, duas notificações espontâneas corresponderam à referência da nova inscrição e receberam HTTP 401 por assinatura divergente. Na consulta ao banco antes do retorno ao app, a inscrição permanecia sem pagamento registrado. O teste confirma a entrega espontânea e reproduz a falha da assinatura para compras, apesar do HTTP 200 na simulação anterior. A consulta autenticada ao Mercado Pago é o caminho de recuperação para a compra já realizada, sem emitir nova cobrança.

Às 22h29 de Brasília, a simulação para essa segunda operação chegou à rota de pagamentos e retornou HTTP 200. O mesmo pagamento de R$ 10,00 confirmou a inscrição no Supabase, com o vendedor de teste esperado e sem duplicidade registrada. A expositora relatou receber a notificação de liberação de vaga no app. Essa etapa comprova que o webhook com assinatura aceita atualiza uma inscrição ainda não paga. A assinatura das notificações espontâneas da compra continua divergente.

## Situação funcional e pendências

| Área | Implementado ou observado | Homologação pendente |
| --- | --- | --- |
| Mercado Pago | Piloto com credencial direta de vendedor de teste. Retorno OAuth com armazenamento cifrado. Conciliação sem comissão na rota atual. | Usar o OAuth na emissão e renovar a credencial. Validar entrega assinada, recebedor correto, aprovação, pendência, recusa, retorno ao mapa, concorrência e reembolso no provedor. |
| Segurança | Políticas, privilégios, rotinas e gatilhos consultados. Tabelas de credenciais e pagamentos do piloto sem leitura de cliente. Políticas de escrita de inscrições e pré-inscrições são restritivas. | Matriz completa por perfil e revisão de dados retornados por APIs e arquivos. |
| Colaboradores | Compartilhamento, inclusão de conta confirmada, edição e remoção no código. A base tinha uma integrante restrita e nenhuma com as duas permissões adicionais. | Convite, concessão e revogação completas em sessões separadas. |
| Notificações | Preferências por perfil, gatilhos, lembretes, leitura do chat e destinos existentes. | Entrega, duplicidade, destinatários, contador e navegação em sessões reais. |
| Inscrições e vagas | Registro, edição gratuita, ordenação, fluxo de mapa, cancelamento e feedback no código. Unicidade de vaga por edição no banco. | Fluxos gratuito, pago e patrocinado, reserva, cancelamento e feedback da mesma organização. |
| Suporte | Tela pública, assuntos guiados, histórico por perfil, chat e identificação administrativa existentes. Banco valida o contexto e deriva a identidade administrativa da mensagem. | Criar e responder com perfis diferentes, encerrar, verificar listas, contadores e avisos. |
| Administração | Painel enxuto com áreas próprias na versão publicada. | Sessão administrativa, indicadores, navegação, financeiro e planos. |
| Interface | Logo e paleta oficiais no código. Manifesto e arquivo de ícone iOS verificados por HTTP. | Visuais e interações assinadas em desktop e mobile e instalação no iPhone. |
| Monetização | Backend separado com catálogo, pedidos, créditos, reservas, histórico e conciliação de teste. Zero ofertas ativas, organizações habilitadas para compra de teste ou pedidos. | Após homologar as inscrições, integrar interface e validar regra da edição gratuita, consumo na publicação, benefício único e vencimento. |

## Riscos e próximos passos

1. Completar primeiro o fluxo OAuth de teste da Feira A. Confirmar vendedor e transação no provedor, webhook assinado, pagamento na inscrição e transição do mapa.
2. Conciliar reembolsos e estornos do provedor. A rotina atual preserva a aprovação anterior após esses eventos. Revisar no provedor duas preferências históricas do fluxo com comissão que não têm aprovação registrada antes de encerrar a conciliação legada.
3. Completar a homologação com expositor, organizador, colaborador completo e restrito, administrador e usuário novo em organizações distintas. Em seguida testar o catálogo e o consumo de créditos.
4. Reconciliar o histórico de migrações e funções entre o Supabase e o GitHub sem reaplicar migrações já executadas.

A responsável pelo projeto precisa concluir o consentimento da conta vendedora de teste e disponibilizar as sessões de homologação. Decisões de catálogo e ativação de cobranças reais exigem aprovação específica. Não foram feitas cobranças reais.

[Checkout Pro com OAuth](https://www.mercadopago.com.br/developers/pt/docs/checkout-pro-preferences/how-tos/integrate-marketplace) · [Renovação OAuth](https://www.mercadopago.com.br/developers/en/docs/security/oauth/renewal)

## Retomada em 2 de dezembro de 2026

O checkout local partiu de `874fcdf5f457341a9b0908b4f5bddf94f48f9cd0`, também confirmado como HEAD da `main` no GitHub. O Cloudflare Pages publicou esse commit em produção em 1º de dezembro às 22h30min38s (Brasília), no deploy `9fe9666c-921a-4f38-93da-dc0f844bdf16`. O SHA-256 do HTML servido correspondeu ao arquivo desse commit.

| Atividade | Situação e evidência | Pendente para homologação |
| --- | --- | --- |
| Assinatura do Mercado Pago | O código versionado exige HMAC SHA-256 sobre o identificador do pagamento, o identificador da requisição e o timestamp. O histórico registra HTTP 401 para entregas espontâneas e HTTP 200 para a simulação. | Correlacionar a entrega espontânea com a aplicação que assinou o evento e com a versão e configuração implantadas. A versão 63 foi informada na conferência de 2 de dezembro. A leitura do código implantado foi negada nesta sessão. |
| Compra sem volta, recebimento e vaga | A evidência histórica registra crédito ao vendedor de teste em uma compra confirmada após retorno. A outra inscrição foi confirmada após simulação, com relato de aviso de liberação de vaga. | Observar uma nova operação no provedor, entrega espontânea aceita, crédito na conta do organizador e efeitos na inscrição e no mapa antes de qualquer retorno do comprador. |
| Idempotência, duplicidade, simultaneidade, pendência e recusa | A suíte existente passou com serviços simulados. O SQL local bloqueia a cobrança por referência e registra outro identificador aprovado como duplicado. | Exercitar reentrega, dois pagamentos e duas compras concorrentes, além das transições pendente e recusada, com o esquema implantado. |
| Cancelamento, reembolso e vaga | O SQL local preserva a situação de cobranças já confirmadas. O histórico remoto mostra uma migração posterior de reversões. | Comparar o SQL aplicado e validar estorno financeiro, estado da inscrição, vaga e nova entrega do mesmo evento. |
| Monetização | O histórico remoto registra migrações de catálogo, assinaturas, créditos, reservas, encerramento, cobrança de homologação e conciliação administrativa. | Validar contratação, renovação, vencimento, inadimplência, créditos, reconfirmação, limites, publicação, inscrições e segregação da cobrança do organizador. |
| Perfis e fluxos | A página pública saiu de “Carregando…” para o login e abriu o formulário de suporte. Página, manifesto e service worker retornaram HTTP 200. | Validar administrador, organizador, colaborador e expositor, isolamento e permissões, notificações, pré-inscrições, suporte autenticado, exclusão com conta descartável, fluxos gratuitos e pagos e visual em mobile e desktop autenticados. |
| Testes locais | 7 de 7 testes em `scripts/check-payment-edges.test.mjs` passaram com serviços simulados. Também passaram `scripts/check-client-security.mjs`, `node --check sw.js` e `git diff --check`. | Repetir a cobertura para qualquer alteração funcional e registrar as evidências do provedor e do banco. |

### Divergência entre banco e GitHub

Uma consulta somente leitura à tabela de histórico confirmou as três migrações abaixo, posteriores ao commit de 1º de dezembro às 22h30. Elas estão ausentes do checkout. A leitura do SQL original recebeu erro de permissão.

| Versão no Supabase | Migração |
| --- | --- |
| `20261202014307` | `proteger_identidade_e_historico_do_suporte` |
| `20261202014404` | `registrar_reversoes_mercado_pago_no_checkout` |
| `20261202014809` | `limitar_identificacao_vagas_a_participantes` |

O histórico também mostra migrações de monetização `20261130175944` a `20261130235757` ausentes no GitHub e versões com nomes equivalentes e timestamps diferentes, como `mp_inscricoes_sem_comissao` (`20261127151356` no banco, `20261127151500` no GitHub). A sincronização deve recuperar o SQL original, conferir equivalência e versionar as alterações aplicadas antes de qualquer execução de migração. O inventário acima cobre o recorte retornado, com 30 entradas recentes.

### Continuação após reautorizar o Supabase

| Verificação | Resultado | Alcance |
| --- | --- | --- |
| Código das funções | Comparei as dez funções implantadas. Sete apresentaram diferenças ou estavam ausentes no GitHub e foram sincronizadas, incluindo `mercado-pago-oauth-retorno` v63. | Fonte e configuração versionadas. Nenhuma função foi reimplantada nesta rodada. |
| Histórico do banco | Das 76 versões remotas, 59 não tinham o mesmo número no GitHub. Recuperei 58 em `supabase/historico-remoto`. | Um SQL com identificador fixo de conta administrativa permaneceu no Supabase. O arquivo histórico evita reaplicar versões já executadas ou com timestamps divergentes. |
| Assinatura | A v63 valida HMAC com as chaves configuradas para origem, checkout e teste. Três divergências constam nos logs do intervalo que inclui as tentativas históricas. A consulta após a publicação da v63 retornou zero mensagens de divergência no intervalo pesquisado. | O teste por HTTP devolveu 401 sem assinatura e os testes locais cobriram as três chaves e uma chave desconhecida. Ainda falta observar uma entrega espontânea válida em compra nova. |
| Conciliação e reversão | No banco oficial, uma transação revertida confirmou reentrega da aprovação, registro de segundo identificador como duplicado, preservação do pagamento original quando o duplicado foi reembolsado e encaminhamento do reembolso original para revisão. Uma segunda entrega conservou a data da reversão. | A inscrição e as vagas da edição permaneceram iguais durante o teste. Nenhum estado de teste persistiu nem foi enviado ao provedor. A rotina preserva a vaga para revisão. |
| Inscrição e vaga | A rotina de aprovação marca a inscrição como paga. A interface oferece a escolha de vaga após a liberação. | A ocupação automática de uma vaga específica continua sem evidência. A ocupação histórica da vaga 7 ocorreu depois da escolha da expositora. |
| Motor comercial | Dez itens de catálogo. Zero organizações configuradas para homologação, pedidos, assinaturas, ciclos, lotes, reservas, movimentos e pagamentos. Em teste no banco, catálogo e simulação permaneceram restritos para uma dona sem habilitação. | A tabela de pagamentos comerciais fica em esquema privado separado. A liquidação de teste e a conciliação de inscrições são inacessíveis ao papel autenticado. A interface publicada não chama as rotinas comerciais. Contratação e renovação, inadimplência, reservas, reconfirmação, limites e fluxo integrado continuam pendentes. |
| Funcional e responsividade | O login e a abertura do suporte público foram observados na sessão anterior. A tentativa automatizada de revisão das duas larguras desta rodada parou no erro de certificado do Chromium do ambiente. | Faltam sessões autenticadas e verificação em mobile e desktop. |
| Suíte local | Oito testes passaram, incluindo as três chaves e o encaminhamento de cancelamento, reembolso e chargeback com serviços simulados. | A simulação não vale como homologação do Mercado Pago. |

A homologação espontânea depende de acesso à aplicação Mercado Pago que emite a preferência do piloto e de uma nova operação de teste conduzida sem retorno ao Cola Nessa. A verificação funcional depende de sessões autorizadas de administrador, organizador, colaborador e expositor. O fluxo de exclusão precisa de conta descartável designada para esse teste.

Em uma segunda transação revertida, a rotina aceitou a pendência, preservou a tentativa pendente diante da recusa de outra tentativa, registrou a recusa e o cancelamento da tentativa correta e ignorou a aprovação fora do ambiente de teste. A consulta pós-reversão encontrou zero identificadores de teste persistidos. As chamadas SQL foram sequenciais, e a disputa concorrente por vaga continua na lista de homologação.

A revisão automatizada do login e do suporte foi concluída em 390 px e 1440 px depois da tentativa direta. O teste executou os arquivos estáticos do commit no Chromium, com a biblioteca Supabase obtida do CDN por HTTPS. O suporte abriu e voltou ao login sem rolagem horizontal ou exceção JavaScript. As sessões autenticadas e o envio dos formulários seguem pendentes.

O catálogo do banco confirmou RLS habilitada em organizações, membros, edições, inscrições, pré-inscrições, vagas, chamados, mensagens e preferências de notificação. A inspeção das políticas é evidência de configuração. Os testes de isolamento com sessões de organizações distintas e de permissões individuais continuam pendentes.

## Compra com notificação espontânea em 2 de dezembro de 2026

Às 21h58 de Brasília, a rota `/mercado-pago-oauth-retorno/pagamentos` aceitou uma notificação espontânea do Checkout Pro com HTTP 200. A referência da preferência e o identificador do pagamento nos logs corresponderam ao registro de conciliação de R$ 10,00 no Supabase. A consulta anterior ao retorno da expositora ao Cola Nessa encontrou a inscrição paga e sem vaga atribuída. Depois da escolha pela expositora, a vaga 8 apareceu vinculada à inscrição e ocupada no mapa, com uma única ocupação na edição.

O piloto usou a credencial direta do vendedor de teste. Esta execução valida assinatura e entrega espontânea, conciliação, liberação do mapa e gravação da vaga no cenário aprovado. A emissão usando credencial OAuth do organizador, a renovação, a desconexão e os demais cenários no provedor continuam pendentes.

## Emissão por OAuth em 3 de dezembro de 2026

O piloto com a credencial direta encerrou a validação do webhook espontâneo, da confirmação da inscrição e da escolha da vaga 8. Esta rodada segue pela emissão de uma nova preferência com a autorização da organizadora.

- A função usa o OAuth para novas preferências da Feira A. Confere o identificador do vendedor dedicado e a marca `test_user` em `/users/me` ao conectar e ao usar a credencial. A conta de teste do Checkout Pro pode usar um token com prefixo `APP_USR`. [Contas de teste do Mercado Pago](https://www.mercadopago.com.br/developers/pt/docs/checkout-pro-preferences/test-accounts)
- A migração `20261203010840_registrar_origem_oauth_checkout_inscricoes` foi aplicada ao Supabase oficial. As seis cobranças existentes permaneceram identificadas como legadas. O papel autenticado não pode gravar a origem.
- Nove testes locais passaram com serviços simulados, incluindo emissão com a credencial OAuth, bloqueio da emissão sem o novo vínculo e consulta OAuth no webhook assinado.
- A emissão no provedor depende de um novo consentimento da conta vendedora de teste da Feira A. A conexão anterior está no formato legado. Após o consentimento, a verificação deve usar uma inscrição de homologação ainda sem preferência e conferir a origem OAuth, o vendedor, o valor e a comissão antes de qualquer pagamento de teste.

### Validação da emissão no Mercado Pago

Em 3 de dezembro de 2026, às 08h12 de Brasília, a expositora de teste abriu o Checkout Pro na edição **TESTE · Emissão OAuth Feira A**. O Supabase oficial registrou a preferência com `emitido_via_oauth = true`, vendedor de teste `3870233502` e valor de R$ 10,00. A preferência foi gravada pela Edge Function v64 após validar o recebedor, o valor e a ausência de comissão. A cobrança permaneceu em estado `novo`, sem identificador de pagamento, e a inscrição permaneceu em aberto.

A emissão por OAuth fica homologada. A renovação e a desconexão da credencial, assim como o pagamento e a conciliação de uma preferência emitida por OAuth, permanecem pendentes. A evidência do piloto com a credencial direta e a vaga 8 consta na seção anterior.

Após o login do Comprador 2, o Mercado Pago exibiu a faixa Sandbox e a mensagem “Não foi possível processar seu pagamento”. A última tentativa corresponde à captura da tela de erro. A preferência de teste `3870233502-6bd2b7f3-db7f-4764-a7d1-300d46fab9ac` continuou em estado `novo`, sem identificador de pagamento, e a inscrição permaneceu em aberto. A comparação dos registros confirma que o checkout OAuth e o piloto usam o mesmo domínio e caminho de redirecionamento, com preferências distintas. A indicação Sandbox apareceu no fluxo OAuth segundo o relato da expositora. A mensagem é genérica e a chegada de webhook para a tentativa não foi confirmada.

A captura de Atividade do Comprador 2 mostra três compras de R$ 10,00 aprovadas por saldo em conta, todas anteriores à emissão OAuth. A mais recente é de 2 de dezembro às 21h58, horário do piloto da vaga 8. Não há lançamento de 3 de dezembro no extrato visível, o que corrobora a ausência de pagamento conciliado no Supabase. A causa da falha no sandbox permanece indeterminada.

### Reteste com uma edição nova

Em 3 de dezembro de 2026 às 15h39 de Brasília, a edição **TESTE · Reteste OAuth Feira A** emitiu a preferência `3870233502-aa467576-eed3-4ec4-b2de-295aabc43183` via OAuth para a inscrição da Luana Frana Tattoo, no valor de R$ 10,00 e com o vendedor de teste `3870233502`. A preferência abriu no sandbox. A tentativa terminou na página de exceção do checkout, com a mensagem “Tivemos um problema” e código começando por `COW00`. A consulta posterior ao Supabase confirmou estado `novo`, sem identificador de pagamento e com a inscrição em aberto. A falha se repetiu em uma inscrição sem checkout anterior. Ainda falta identificar a causa no Mercado Pago e validar uma aprovação via OAuth.

### Homologação com mais de uma organização de teste

O checkout direto da Feira A segue fora do escopo OAuth, exceto na edição dedicada já homologada para emissão. Para incluir uma segunda organização na homologação, configure no backend `MERCADO_PAGO_OAUTH_TEST_SCOPES` com um objeto JSON que associa o ID da organização aos campos `edition` e `seller`. Use o ID de uma edição de homologação da organização e o ID de uma conta vendedora de teste exclusiva dessa organização. Em produção, a configuração precisa continuar ausente até a validação em ambiente de teste.

O backend verifica a conta e sua marca de teste, seleciona a credencial pela organização e pelo vendedor da cobrança e confirma a referência retornada pelo Mercado Pago antes de conciliar. Novos consentimentos que retornam `refresh_token` permitem renovar a credencial ao usá-la perto do vencimento. O botão **Desconectar de novos checkouts** bloqueia novas emissões daquela organização e mantém a autorização para conciliar cobranças já emitidas. Essa ação não revoga a autorização no Mercado Pago.

A validação no sandbox depende do diagnóstico da preferência `3870233502-6bd2b7f3-db7f-4764-a7d1-300d46fab9ac`. Depois, use duas contas vendedoras de teste diferentes e confirme uma aprovação em cada organização, o recebimento na conta esperada, a baixa automática e a separação entre as cobranças. A suíte simulada também verifica renovação, rejeição de referência divergente e conciliação de cobrança anterior após a desconexão de novos checkouts.

## Retomada em 08/12/2026

A branch local `consolidacao-08-12` reúne #15–#18 e #12–#13. Os PRs #17 e #18 estavam empilhados sobre #16. A consolidação OAuth mantém a aplicação Marketplace e as quatro edições autorizadas da Feira A, seleciona as credenciais da mesma aplicação na renovação e mantém as demais organizações de teste restritas ao vendedor e à edição configurados no servidor. O código da função oficial OAuth v72 já corresponde ao PR #13. Renovação, pausa de novas emissões e segundo vendedor foram exercitados localmente com serviços simulados.

A `main` e o deploy oficial do Cloudflare Pages continuam em `f0a6592170eb69e550b68f2bc07d64daff5ade8d` (deploy `4a63acf1-414e-4d82-918a-a07c556d729c`, 04/12 às 14h54 em Brasília). O Supabase oficial `guiieswqphjixidbtzvs` não registra as seis migrations abaixo. Nenhuma migration, implantação de Edge Function, publicação, mudança de preço ou cobrança foi realizada nesta rodada.

| Ordem SQL | Migration pendente |
| --- | --- |
| 1 | `20261208112257_seguranca_permissoes_montagem_e_financas.sql` |
| 2 | `20261208112311_preparar_acesso_financeiro_autorizado.sql` |
| 3 | `20261208112401_restringir_pix_e_documentos_financeiros.sql` |
| 4 | `20261208112408_integrar_creditos_edicoes_inscricoes.sql` |
| 5 | `20261208112430_serializar_inscricoes_e_vagas.sql` |
| 6 | `20261208112438_proteger_entrega_notificacoes.sql` |

O histórico oficial termina em `20261203010840`. O repositório tem versões legadas equivalentes com timestamps diferentes, registradas em `supabase/historico-remoto/README.md`. Validar o lote explícito acima preservando os identificadores. A suíte usa fixtures em PostgreSQL/PGlite, sem restauração do esquema oficial completo.

As migrations de restrição financeira e vagas exigem sincronização com a publicação, já que o frontend anterior consulta diretamente colunas financeiras e grava certas alterações de vaga. O frontend consolidado usa as novas RPCs, inclusive a de suporte. Validar a transição em cópia isolada e coordenar a janela oficial com as permissões financeiras delegadas, a troca do frontend e o recarregamento das abas. Implantar a função `notificacoes-colanessa` antes da migration 6, conforme o roteiro da Etapa 05.

Edge Functions com código alterado na branch e respectivas versões oficiais na consulta de 08/12

| Função | Versão oficial |
| --- | --- |
| `comercial-mercado-pago-teste` | 5 |
| `excluir-minha-conta` | 13 |
| `ler-planta` | 14 |
| `mercado-pago-marketplace-teste` | 12 |
| `mercado-pago-oauth-retorno` | 72 |
| `notificacoes-colanessa` | 15 |
| `pagamento-inscricao-teste` | 14 |

- **PR #2.** A distinção entre declaração manual e confirmação já existe no banco oficial. A distinção visual ainda falta. O patch antigo consulta dados e renderiza Pix de um modo que antecede a projeção financeira autorizada. Adaptar a interface ao controle de reembolso e à delegação atual antes de incorporar o patch.
- **PR #10.** As 13 migrations do PR já constam no histórico oficial e o SQL equivale ao histórico versionado. A implementação comercial foi incorporada em evolução posterior. O PR guarda documentação e testes históricos adicionais, sem necessidade de reaplicar as migrations ou substituir o frontend comercial.
- **Testes.** 56 casos passaram (créditos, concorrência, vagas, suporte, notificações, autorização e pagamentos simulados). PostgreSQL 17, GoTrue e PostgREST passaram no teste de isolamento financeiro com sete sessões e visitante. Sete Edge Functions passaram no Deno check. A checagem estática do cliente e o teste básico de tela de entrada no Chromium passaram em 360, 390, 768 e 1440 px, com respostas simuladas e sem transbordamento horizontal ou erros JavaScript.

O ambiente Cloud não alcançou o PostgreSQL oficial nem os poolers e bloqueou o painel e a API de gerenciamento do Supabase. O conector confirmou a existência do projeto e o histórico, mas não oferece criação ou verificação de backups. A consulta também não encontrou branch Supabase de homologação. A implantação aguarda um backup restaurável e homologação em uma cópia isolada. A revisão autenticada em mobile e desktop, agendamentos e push no stack completo, e emissão, pagamento e conciliação OAuth no sandbox com contas de teste ainda precisam de validação.

### Implantação oficial em 08/12/2026

A pedido da responsável, a implantação prosseguiu sem backup prévio. A `main` recebeu o commit `25f10734d65f870dfaf39bb8603a2fa0a1a3c85d`. O deploy canônico do Cloudflare Pages `cbb0972a-4eb0-4b46-8d9d-7d452381e5a1` foi concluído com sucesso. A implantação deixou a preparação jurídica fora da produção e não ativou cobrança, comissão ou split.

O Supabase oficial recebeu as seis migrations na ordem abaixo. O conector registrou os horários de aplicação como versões oficiais. Os arquivos mantêm seus números originais no Git. Considerar esta correspondência ao reconciliar o histórico antes que uma automação tente reaplicar o lote.

| Versão do arquivo no Git | Versão registrada no Supabase |
| --- | --- |
| `20261204180937` | `20261208112257` |
| `20261204194319` | `20261208112311` |
| `20261204194332` | `20261208112401` |
| `20261207174815` | `20261208112408` |
| `20261207181243` | `20261208112430` |
| `20261207182249` | `20261208112438` |

Edge Functions verificadas ativas após a publicação. `comercial-mercado-pago-teste` v6, `excluir-minha-conta` v14, `mercado-pago-marketplace-teste` v13, `mercado-pago-oauth-retorno` v73, `notificacoes-colanessa` v16 e `pagamento-inscricao-teste` v15. `ler-planta` permanece na v14. A revisão automática rejeitou a atualização por exigir autorização específica para o envio externo de imagens de plantas à Anthropic. O banco recebeu a restrição de acesso e de cota chamada por essa função.

As contagens permaneceram em 13 edições e 13 inscrições, com zero inscrições sem edição e zero organizações comercialmente habilitadas para compra de teste. As quatro RPCs verificadas de Pix, CPF, curadoria e vaga estavam disponíveis. A leitura direta de Pix por visitante e de CPF por usuário autenticado foi negada nos privilégios do banco. Cinco jobs ficaram ativos. Abertura agendada e o job de processamento de push já tinham duas execuções bem-sucedidas cada e nenhuma falha registrada na consulta. Isso não comprova entrega ao dispositivo. As seis funções atualizadas responderam à sondagem HTTP `OPTIONS` com os códigos esperados pelo código, incluindo 405 nas funções que exigem outro método.

Os PRs #12, #13, #15 e #16 foram marcados como incorporados pelo GitHub. #17 e #18 ainda aparecem abertos nas bases empilhadas, embora os dois commits estejam na `main`. A revisão dos PRs #2 e #10 consta na seção anterior. A homologação local registrou 56 testes aprovados. O ambiente bloqueou o acesso direto ao site publicado. Permanecem pendentes a revisão autenticada de produção em mobile e desktop, push até o dispositivo e a aprovação e conciliação OAuth com contas sandbox.

### Acompanhamento pós-implantação em 08/12/2026

As seis versões aplicadas foram alinhadas no diretório `supabase/migrations` aos identificadores registrados no Supabase. As assinaturas dos seis arquivos com o prefixo `SET LOCAL lock_timeout = '5s';` conferiram com as do histórico oficial. O SQL dos arquivos foi preservado e nenhuma migration foi reaplicada. A reconciliação das divergências legadas anteriores a esse lote continua registrada no histórico remoto do repositório.

O GitHub retornou que #17 e #18 não têm commits adicionais em relação à `main`. Ambos foram encerrados sem apagar as branches. Seus commits originais continuam na ancestralidade da `main`.

A interface diferencia pedido de reembolso, devolução declarada com confirmação pendente, confirmação pelo provedor e registro antigo sem confirmação. Somente a declaração manual tem ação de retirada. A leitura usa a política já aplicada e a escrita continua na RPC financeira existente. O ajuste não cria integração de confirmação de reembolso com o provedor.

A função `ler-planta` foi conferida na v14. Sua atualização segue bloqueada pela revisão automática por envolver envio de imagens de plantas à API da Anthropic. O painel e a API de backups do Supabase continuam inacessíveis neste ambiente, assim como a conexão PostgreSQL direta. Não houve confirmação de um arquivo de backup restaurável nem teste de restauração. A restauração deve ser exercitada em destino isolado.

#### Roteiro para o reteste conclusivo

- Usar contas de vendedor e comprador sandbox, um evento e uma inscrição de teste autorizados. Na emissão OAuth, guardar versão da Edge Function, referência, vendedor, moeda, valor e evidência de comissão zero. Usar uma inscrição sem preferência anterior.
- Testar uma compra sandbox sem voltar ao app. Correlacionar webhook espontâneo, consulta ao provedor, baixa no Supabase e extrato de teste do vendedor. Repetir a notificação para verificar idempotência. Em casos separados, conferir recusa, cancelamento e reversão autorizada. Registrar horários e identificadores de teste, sem credenciais ou dados pessoais.
- Para a contratação comercial, habilitar somente uma organização designada para sandbox e verificar pedido, preço calculado no servidor, conciliação de teste, crédito único, reserva e liberação. Preservar os preços cadastrados. A consulta desta rodada encontrou zero organizações habilitadas para compra de teste.
- Para homologação no ambiente oficial, usar perfis de teste de expositor, organizadora, equipe com e sem finanças e administração. Conferir permissões, inscrição, vaga, devolução e suporte em mobile e desktop. Para push, subscrever um navegador de teste, emitir um aviso para a edição designada e confirmar a entrega e a deduplicação no dispositivo. Cinco jobs ativos e ausência de falhas no Cron foram confirmados após a implantação. A entrega ao dispositivo segue pendente.

### Preparação do lançamento e evidência OAuth

A [documentação preparatória de lançamento](preparacao-lancamento-20261208.md) foi incorporada integralmente a partir do commit `7bfb744`. O arquivo registra as minutas e a auditoria independente. A auditoria apontou 2.882 execuções dos jobs em 24 horas sem falhas registradas e oito verificações de integridade sem inconsistências. O material jurídico continua em revisão e fora da navegação do aplicativo. O Pages redireciona a URL do Markdown para a página inicial.

Em 08/12, uma consulta ao Supabase oficial encontrou quatro preferências com origem OAuth e uma baixa coerente entre pagamento identificado, estado confirmado e inscrição paga. A aprovação consta em 04/12 às 14h26 (Brasília). Essa evidência é anterior à Edge Function v73 e não estabelece recebimento no extrato sandbox, origem espontânea do webhook ou funcionamento do reteste pela versão atual.

Para reteste conclusivo, usar a Feira A e uma inscrição nova em edição OAuth autorizada. A organizadora conecta o vendedor de teste. A expositora abre uma preferência nova. Conferir vendedor sandbox, moeda, referência, preço cadastrado e ausência de comissão/split. A compra de teste é concluída com conta compradora sandbox, sem voltar ao app até verificar webhook e baixa. Comparar com o extrato do vendedor e repetir a entrega do mesmo evento para verificar idempotência. Guardar horários, versões e referências de teste, sem credenciais ou dados pessoais. Em caso de erro genérico no provedor, guardar o código de erro e a evidência da preferência, sem repetir um pagamento de situação desconhecida.

A contratação da plataforma usa o checkout sandbox próprio do comercial e uma habilitação por organização. Confirmar que a preferência contém `sandbox_init_point` e que a conciliação valida `live_mode=false`. Conferir a cotação contra o catálogo, a liquidação, os créditos uma única vez e o isolamento das inscrições. A marca de oferta ativa do catálogo e seus preços permanecem preservados.

Para verificar uma restauração sem tocar nos dados oficiais, identificar o backup gerenciado ou obter um dump por conexão protegida. Registrar a identificação do projeto, horário e escopo do backup. Se for arquivo, conferir o checksum e inventário antes de restaurar somente em destino isolado. Comparar esquema, contagens, invariantes e amostras minimizadas e verificar separadamente os objetos do Storage e a configuração das Edge Functions. Neste ambiente, a configuração publicada recusou o pedido de acesso HTTPS ao painel e à API de backups. O conector disponível não lista backups.

O [checklist da homologação funcional de 08/12](checklist-homologacao-funcional-20261208.md) registra as verificações na versão oficial, a correção de leitura pública e os cenários que ainda precisam de sessão ou ação manual.
