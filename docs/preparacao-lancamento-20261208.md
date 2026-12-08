# Cola Nessa — documentação preparatória de lançamento
Data: 08/12/2026. Minutas internas, não publicadas. Não constituem parecer jurídico.

## Política de privacidade — minuta
**Identificação:** Cola Nessa, operado por [razão social/nome do responsável], [CPF/CNPJ conforme aplicável], [endereço e contato de privacidade a definir]. Vigência: [data de publicação].
**Dados e finalidades:** dados cadastrais e de contato para conta, autenticação e suporte; informações de marcas e imagens para perfis e divulgação autorizada; inscrições, respostas, montagem e vagas para execução do evento; dados de pagamento, comprovantes e referências para conciliação e reembolsos; dados técnicos e preferências para segurança e notificações. CPF e dados de terceiros somente quando necessários e justificados. Não solicitar dados de cartão pelo suporte. Informar quais campos são públicos antes de publicação.
**Bases legais:** execução de contrato e procedimentos preliminares quando aplicáveis; obrigação legal para registros exigidos; interesse legítimo para segurança e operações compatíveis após avaliação; consentimento quando necessário, especialmente comunicações opcionais. Mapear cada finalidade antes de publicar. Não tratar aceite genérico como consentimento universal.
**Compartilhamento:** organizadores acessam informações necessárias às suas edições; prestadores de hospedagem, autenticação e pagamentos (Supabase, Cloudflare e Mercado Pago) tratam dados conforme funções e contratos. Verificar regiões, subprocessadores, transferências internacionais e mecanismos legais. O organizador poderá atuar como controlador independente dos dados de seus eventos; definir responsabilidades concretas. Pagamentos de inscrição destinados ao organizador via Mercado Pago; planos pagos separadamente à plataforma. Validar efetivamente antes de afirmar funcionamento ao público.
**Retenção:** manter apenas pelo prazo necessário à finalidade, obrigações e exercício regular de direitos; definir tabela de retenção para contas, inscrições, comprovantes, suporte, logs e backups. Exclusão deve incluir revogação de sessões e tratamento de registros que precisam ser preservados. Não prometer eliminação imediata de backups.
**Direitos:** confirmação, acesso, correção, portabilidade nos termos da regulamentação, anonimização/bloqueio/eliminação quando cabível, informação sobre compartilhamento, revogação de consentimento e demais direitos legais. Solicitações pelo [canal confirmado], com identificação proporcional e registro do atendimento; informar possibilidade de petição à ANPD. 
**Segurança e incidentes:** controles de acesso, segregação, minimização e revisão de permissões; nenhum sistema é infalível. Em incidentes sujeitos à comunicação, seguir regulamentação ANPD. 
**Cookies e armazenamento local:** inventariar tecnologias efetivamente usadas, distinguir essenciais das opcionais e oferecer controle quando aplicável.
**Menores:** definir público elegível e tratamento eventual de dados de menores antes do lançamento, observando art. 14 da LGPD.
**Alterações:** informar versão, vigência e alterações relevantes.

## Termos de uso — minuta
1. Cola Nessa oferece ferramentas de gestão e conexão entre organizadores e expositores. Identificação do fornecedor, endereço e contato: [preencher].
2. Usuário fornece dados corretos, protege credenciais, usa permissões concedidas e não acessa contas ou informações alheias. Organizador deve publicar regras, condições, preços, prazos, capacidade e critérios de seleção transparentes.
3. Inscrição enviada não implica aprovação nem reserva automática. Mostrar separadamente status da inscrição, pagamento e escolha de vaga; condições de confirmação conforme edição.
4. Pagamento da inscrição é destinado à conta Mercado Pago do organizador, sem comissão ou split do Cola Nessa. A plataforma cobra seus próprios planos separadamente. Disponibilizar recibos, taxas aplicáveis, condições de cancelamento e canal de suporte. Não declarar fluxo como homologado antes de teste real.
5. Planos: informar preço total, validade, limites, renovação, créditos, excedentes e condições de cancelamento antes da contratação. Não ativar renovação sem autorização e transparência. Regra experimental de uma edição e capacidade de 100 expositores, sujeita à homologação. Preservar direitos legais e compromissos existentes. Não publicar preços provisórios como oferta definitiva.
6. Cancelamentos e reembolsos: regras exibidas antes da inscrição/contratação; distinguir pedido, declaração manual e confirmação efetiva do provedor. Nenhuma cláusula elimina direitos legais, inclusive arrependimento quando aplicável. Não prometer prazo bancário não verificado.
7. Conteúdo: usuário garante autorização de uso de marcas e imagens; licença limitada à execução e divulgação autorizada do serviço. Prever denúncia e tratamento proporcional de conteúdo ilícito.
8. Disponibilidade: manutenção e falhas podem ocorrer; fornecer canal de atendimento e tratamento de erros. Não excluir responsabilidade legal por falha própria.
9. Encerramento: permitir solicitação de cancelamento de conta, informar efeitos sobre eventos, pagamentos, créditos e retenção legal. 
10. Lei brasileira; preservar foro e direitos legalmente assegurados. Versão e vigência, aceite registrável e acesso ao texto antes de contratar.

## Procedimento de operação e incidentes
- Antes de implantação: backup verificável e plano de restauração; conferir versões, dependências, ambiente e permissões. Não aplicar migrations concorrentes. Manter modo teste.
- Testes: expositor, proprietária, colaborador com/sem finanças, outra organização, administrador, visitante. Registrar cenário, resultado, versão, data, evidência sem dados pessoais e responsável.
- Pagamentos: confirmar no provedor e conciliar referência, vendedor, valor, moeda e status; webhook autenticado, idempotência, reversão e reembolso. Nunca marcar pago por retorno visual isolado.
- Incidente: conter acesso, preservar evidências, revogar credenciais afetadas, identificar escopo, avaliar risco aos titulares, registrar decisão e comunicar controlador/operador conforme papel. Quando exigido, controlador comunica ANPD e titulares em três dias úteis, ressalvado prazo legal específico. Não publicar segredos em issues.
- Atendimento LGPD: registrar protocolo, confirmar identidade proporcionalmente, localizar dados, avaliar base e retenção, responder conforme prazo aplicável e registrar conclusão.
- Suporte: não pedir senha, token ou cartão; encaminhar problemas de pagamento ao canal autorizado; distinguir reembolso solicitado de confirmado.

## Checklist de liberação (bloqueios)
- [ ] PRs 15–18 implantados em sequência compatível; backup e rollback verificados.
- [ ] PRs 12/13 consolidados; OAuth por organização, webhook espontâneo, pagamento sandbox e recebimento comprovados.
- [ ] PRs antigos 2/10 revisados, sem duplicar alterações.
- [ ] Segurança: testes reais de isolamento, CPF/Pix, documentos, permissões e revisão de funções privilegiadas.
- [ ] Proteção contra senhas vazadas: avaliar disponibilidade no plano, habilitar se viável ou documentar mitigação.
- [ ] Comercial: contratação teste, créditos, concorrência, cancelamento, renovação; preços aprovados; cobrança real desativada até autorização.
- [ ] Inscrições: gratuitas/pagas/patrocinadas, limites, pré-inscrição, mapa, cancelamentos e reversões.
- [ ] Push: entrega real, preferências, retry e deduplicação.
- [ ] Suporte e interface: testes mobile/desktop e perfis, sem loops, contadores corretos.
- [ ] Identificação legal, contato, região de hospedagem, contratos, retenção, cookies, menores, regras comerciais e revisão jurídica.
- [ ] Aceite versionado e links visíveis; não publicar estas minutas com placeholders.
- [ ] Aprovação final antes de abrir a usuários externos ou cobrar valores reais.

## Evidências de leitura — 08/12/2026
Supabase oficial: últimas 24 horas, 2.882 execuções de quatro jobs, zero falhas registradas; entrega push não testada. Oito verificações de integridade (inscrição sem edição/marca, vaga de mapa incompatível, vaga em edição cancelada, vaga não confirmada, pré-inscrição com vínculo inexistente/outra edição, chamado sem autor/visitante) retornaram zero inconsistências. Não foram feitas alterações no banco.
GitHub: PRs 15–18 abertos na conferência anterior; 55 testes combinados relatados, não reproduzidos independentemente. Cloudflare oficial em 04/12; preview em 07/12 na conferência anterior. Revalidar após implantação.

## Referências oficiais
- LGPD: https://www.planalto.gov.br/ccivil_03/_ato2015-2018/2018/lei/l13709compilado.htm
- ANPD, comunicação de incidentes: https://www.gov.br/anpd/pt-br/canais_atendimento/agente-de-tratamento/comunicado-de-incidente-de-seguranca-cis
- CDC: https://www.planalto.gov.br/ccivil_03/leis/l8078compilado.htm
- Decreto 7.962/2013: https://www.planalto.gov.br/ccivil_03/_ato2011-2014/2013/decreto/d7962.htm
