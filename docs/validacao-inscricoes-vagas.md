# Cola Nessa · Etapa 04

A migration `20261207181243_serializar_inscricoes_e_vagas.sql` usa a trava por edição que a Etapa 03 usa para a curadoria. Uma operação concorrente pode receber `55P03` e ser repetida. O painel já repete automaticamente a decisão da curadoria nesses casos. Uma falha de capacidade preserva o estado anterior da inscrição, da decisão e dos créditos.

| Fluxo | Regra |
| --- | --- |
| Confirmação | Aplica o total configurado e a capacidade disponível no mapa, os limites de tamanho, a cota efetiva de categoria e as vagas avulsas por dia. A projeção pública exclui rascunhos, respeita as permissões de leitura e desconta as reversões da ocupação. |
| Tamanho único e compartilhamento | O tamanho único entra no limite total. Duas marcas confirmadas podem compartilhar um espaço físico, sem cadeia de compartilhamento nem uma segunda convidada na mesma vaga. Cada marca continua contando como uma participação comercial. |
| Mapa do expositor | Mantém a função de autoatendimento com confirmação, pagamento, prazo, mapa, bloqueios, área e tamanho. A gravação direta da vaga pelo cliente é rejeitada. |
| Organização do mapa | Um RPC autorizado atribui, libera ou troca posições numa única transação. O ocupante esperado protege operações iniciadas em uma tela desatualizada. A organização pode atribuir após o prazo de autoatendimento, com as regras de mapa e tamanho. |
| Desconfirmação, cancelamento e reversão | Liberam a posição no mapa. Uma reversão verificada preserva o histórico financeiro, a decisão de curadoria e o consumo comercial. O cancelamento segue as regras de devolução comercial da Etapa 03. |
| Pré-inscrições | Mantém a vinculação manual e o registro mais antigo de chegada. Um vínculo repetido com a mesma marca retorna a inscrição existente. Um segundo registro que tente vincular a mesma inscrição é rejeitado. |
| Fila | Pendentes seguem pela chegada, com o identificador como desempate. Após a decisão do servidor, a lista reflete o novo status automaticamente. |

## Validação e publicação

A suíte `node --test scripts/check-commercial-editions.test.mjs` usa PostgreSQL 17 e PostgREST locais, com dados fictícios, e aplica as migrations das etapas 03 e 04. Os cenários cobrem duas transações pela última vaga física com créditos ainda disponíveis, limites por tamanho e categoria, vaga avulsa, espaço compartilhado e de tamanho único, troca atômica, acesso pelo expositor, reversão pelo fluxo de pagamento, cancelamento, pré-inscrição e preservação de chegada.

A ordem proposta é aplicar primeiro as três migrations do PR #15, depois a integração do PR #16 e por último esta migration. A nova versão do painel depende de `cn_vaga_organizar`. Na publicação, alinhar a migração e o frontend para evitar que uma aba antiga tente usar a edição direta de vaga. A migration redefine `disponibilidade_tamanhos` após o PR #15 e preserva a restrição para organizações inativas e rascunhos. A verificação em homologação deve incluir um mapa ativo, uma pré-inscrição e um pagamento de teste revertido.
