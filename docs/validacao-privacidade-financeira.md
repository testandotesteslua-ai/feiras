# Cola Nessa · Pix, comprovantes e permissões financeiras

Complemento da [auditoria de segurança](auditoria-seguranca-etapa-01.md). A API oficial ainda permite leitura ampla da coluna de chave Pix em edições públicas. As mudanças abaixo foram preparadas e verificadas em um ambiente descartável. O projeto oficial foi consultado para conferir metadados, sem copiar dados pessoais ou alterar a configuração.

## O que muda

- O acesso financeiro fica com a proprietária e com a administração, ou com quem a proprietária habilitar em **Equipe → Acessar financeiro**. A autorização é verificada no banco e sua retirada vale na próxima consulta, inclusive em uma sessão já autenticada.
- A listagem de edições continua pública conforme a RLS. A chave Pix fica disponível pela função autorizada à organização com acesso financeiro e à titular de inscrição confirmada, em edição não cancelada, enquanto houver pagamento aberto. A leitura direta da coluna é revogada.
- Valores registrados, valores combinados, conta de recebimento, chaves e titulares de reembolso e metadados de comprovantes saem do acesso direto. O titular consulta os dados da própria inscrição, sem o campo interno da conta de recebimento. A permissão financeira vale somente para a organização autorizada. Sinais operacionais, como inscrição confirmada e vaga apta, continuam disponíveis para as equipes que operam o evento.
- O bucket de comprovantes recebe políticas restritivas adicionais. O caminho precisa corresponder à inscrição e ao titular. Envio pela equipe, cancelamento de edição e vinculação de pré-inscrição também exigem permissão de edição. A confirmação e a leitura OCR, as rotinas de cancelamento, reembolso e crédito e a vinculação de pré-inscrição com valores registrados verificam autorização financeira no servidor. A escolha do destino de reembolso fica com a titular da inscrição. A gravação direta de dados de cancelamento, destino ou crédito é bloqueada.
- O fluxo legado de pagamento de teste mantém as verificações de proprietário e administrador e passa a ler valores pela projeção autorizada. O Checkout Pro principal, a conciliação OAuth atual e a cobrança de planos continuam com sua lógica atual. Não há comissão ou split novo.
- Na inscrição aprovada pelo Mercado Pago, as telas de expositor e financeiro não pedem comprovante manual novo. Enquanto o checkout automático estiver indisponível, o fluxo manual autorizado permanece. Arquivos e registros históricos continuam preservados; links de leitura já emitidos expiram no prazo original.

## Implantação coordenada

1. Conferir conflitos de política e de definições com o trabalho paralelo. Aplicar primeiro em uma cópia isolada com o esquema completo. A migration anterior `20261208112257_seguranca_permissoes_montagem_e_financas.sql` faz parte da base testada.
2. Aplicar `20261208112311_preparar_acesso_financeiro_autorizado.sql`. Esta etapa adiciona a permissão e as consultas, sem restringir as consultas antigas. Conferir as equipes que precisam de acesso financeiro e delegar pela conta proprietária.
3. Publicar o frontend compatível e a Edge Function legada `pagamento-inscricao-teste`, caso continue ativa. Confirmar a versão nova na hospedagem. O PR em rascunho pode gerar uma prévia que ainda aponta ao banco oficial; usar o ambiente de teste coordenado para validar a interface.
4. Aplicar `20261208112401_restringir_pix_e_documentos_financeiros.sql`. Conferir as consultas autorizadas, a listagem pública e a atualização do aplicativo nos dispositivos. Repetir a verificação de documentos por meio da Storage API e da filtragem dos eventos de Realtime no stack completo. A fixture testa as políticas usando a tabela de armazenagem via PostgREST, sem gerar URLs assinadas reais.
5. Em caso de regressão de interface, restaurar na ordem inversa: permissões compatíveis antes do frontend antigo. As funções novas podem permanecer durante esse retorno. A reversão que restabeleça leitura ampla de dados privados precisa de avaliação conjunta e janela controlada.

## Testes executados

- `node scripts/check-financial-isolation-rest.mjs` usa Docker para criar PostgreSQL 17, Supabase Auth (GoTrue) e PostgREST locais, com uma fixture sem dados reais. Valida as migrations e autentica sete usuários de teste, além de um visitante. Cobre duas organizações, leitura direta e autorizada de Pix, extratos e comprovantes, envio pelo titular, escopo de delegação, tentativa de mudar destino de reembolso e revogação na mesma sessão. Encerra apenas os serviços descartáveis criados pelo próprio teste.
- A checagem estática valida a sintaxe dos scripts, as projeções explícitas e a exclusão das colunas privadas das consultas diretas. Também continuam disponíveis os 21 testes anteriores de RLS, checkout e cobrança.
- As rotinas de produção, sessões de usuários existentes, entrega real de webhook e retenção de evidências não são exercitadas pelo stack sintético.

## Retirada do fluxo manual

Antes de retirar Pix manual e comprovantes como alternativas no Cola Nessa, validar com a aplicação de produção a criação e conciliação da cobrança, a confirmação com e sem retorno ao app, pendência, recusa, cancelamento, estorno, reembolso e retorno à inscrição. Depois, retirar primeiro os novos envios e a configuração manual das edições ativas, mantendo acesso restrito ao histórico conforme a política de retenção. Esse passo não depende de comissão nas inscrições e não altera a cobrança de planos do organizador.

## Complemento de 07/12/2026

As mudanças foram incorporadas às três migrations pendentes, mantendo os mesmos identificadores.

| Verificação | Resultado local |
| --- | --- |
| Visibilidade de edições | `disponibilidade_tamanhos`, `ocupacao_areas` e `vaga_numero_ed` preservam a consulta de edições públicas e seguem a visibilidade de membros para edições de organizações inativas. O teste cobre visitante, expositor, proprietárias de organizações distintas e a identificação permitida. |
| CPF de montagem | A leitura direta é removida da coluna. Nome e vínculo continuam disponíveis conforme RLS. A RPC retorna CPF à titular da inscrição, à proprietária, à administração ou à equipe com a permissão explícita **Consultar CPF para a montagem** na organização correta. Os testes distinguem a permissão de editar ou limpar dados da permissão de consultar CPF. |
| Suporte público | Mais de 30 chamados existentes não bloqueiam outro remetente. Permanece o limite de três chamadas por e-mail normalizado em uma hora, com bloqueio transacional por e-mail. O código do chamado é entregue uma vez e guardado como hash. O controle por e-mail precisa de uma camada adicional de proteção contra volume distribuído; ele não verifica a posse do endereço. |
| Cancelamento | A rotina passa a desligar a renovação local quando ativa ou inadimplente, inclusive com renovação automática marcada, preservando o estado do período. A segunda solicitação é idempotente. Estados pendente e encerrado permanecem como estavam. O banco oficial retornou zero assinaturas com renovação automática. Esta funcionalidade não foi testada contra uma assinatura recorrente externa. |
| RPCs comerciais | A fixture aplica as rotinas comerciais do histórico. O teste verifica preço adulterado, parâmetros fora da grade, organização alheia, repetição idempotente, acesso direto a pedidos e créditos, tentativa de liquidar com papel de cliente e confirmação divergente pelo serviço. Uma confirmação válida credita somente a quantidade da oferta e uma repetição não duplica os créditos. |

O total da suíte em memória e das Edge Functions com serviços simulados passou de 21 para 28 testes. O teste com GoTrue e PostgREST do ciclo anterior foi adaptado à assinatura nova, com reexecução integrada pendente neste ciclo. O projeto oficial só recebeu consultas de metadados. O ponto de reversão local contém definições anteriores, grants, políticas, gatilhos e histórico, sem dados. O backup completo do banco, primeiro passo da ativação autorizada, ainda precisa de um backup verificável ou acesso de dump por conexão protegida. Nenhuma migration, deploy, merge ou nova base remota foi executada nesta rodada.
