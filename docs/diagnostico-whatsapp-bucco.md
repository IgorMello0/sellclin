# Diagnóstico de recebimento do WhatsApp da Bucco

Análise de 30/11/2026 para SellClin com a API oficial da Meta em modo Coexistence. As reproduções usam dados sintéticos. A configuração e os logs efetivos do número da Bucco ainda precisam ser correlacionados com uma mensagem ausente.

## Caminho ativo

A conexão é configurada em `server/services/meta-whatsapp.ts`. O app é assinado na conta do WhatsApp Business (WABA), com callback da clínica. No Coexistence, o código também grava uma configuração de webhook no número. A tela de status consulta a assinatura da WABA e usa metadados locais para indicar se os campos e o override do número foram configurados. Esse estado é diferente de uma entrega confirmada.

O endpoint `POST /api/webhooks/meta/:token` valida o HMAC do corpo original, encontra a clínica pelo token e chama `handleMetaMessages` de `server/services/whatsapp-integration.ts`. `messages` contém inbound e atualizações de entrega. `smb_message_echoes` é tratado como saída pelo aparelho. A API oficial usa `metadata.phone_number_id`, o identificador da conta em `entry.id`, `messages[].from` e o `wamid`. Outros campos, como `history` e `smb_app_state_sync`, são ignorados por esse handler. Se os casos ausentes forem anteriores à conexão, verificar separadamente a importação de histórico.

A gravação usa lead e conversa vinculados à clínica. O n8n entra só depois, pelo worker de atendimento. Um teste de rota assinada confirma a gravação sem chamada ao agente e outro teste confirma inbound em atendimento manual. No banco, o enfileiramento do bot usa um trigger `AFTER INSERT`. Uma falha do próprio trigger pode reverter o INSERT; uma falha posterior do n8n não reverte a mensagem.

## Entrega em desenvolvimento

Aplique `database/patches/20261130-meta-webhook-inbox.sql` no banco de homologação antes de iniciar o backend com o worker Meta. A migração preserva os eventos antigos e adiciona agenda de tentativas e lease. O processo de API persistente inicia o worker ao subir. Confirme sua execução em homologação antes de direcionar tráfego da Meta à imagem. A fila registra o evento antes de responder HTTP 200. O processamento de anexos e o enfileiramento da IA acontecem depois da gravação da mensagem. O proprietário e os administradores recebem alerta quando uma entrada fica atrasada por mais de cinco minutos ou termina com falha.

Para verificar e reprocessar eventos novos com sessão de proprietário da unidade ativa, use `GET /api/whatsapp/meta/inbox` e `POST /api/whatsapp/meta/inbox/:id/retry`. O GET devolve estado, tentativas e erros categorizados dos últimos 50 eventos. O POST aceita apenas um evento com falha da própria clínica, registra a ação em auditoria e agenda o processamento. O worker revalida a conexão atual. Exponha apenas metadados ao compartilhar o diagnóstico.

Para a recuperação de mensagens anteriores à instalação, inventarie primeiro os eventos antigos por `company_id`, `event_type`, `created_at` e `wamid`, comparando com `mensagens.provider_message_id` na mesma clínica. Um evento antigo com payload recuperável deve passar por revisão antes de importação. Se a Meta registrou a entrega mas o SellClin não guardou o evento, verifique se a Meta ou o histórico do WhatsApp da clínica ainda pode fornecer o conteúdo. Uma tentativa de reprocessamento da fila nova não recupera um evento que nunca chegou nem importa o histórico automaticamente.

## Achados no código anterior e correções

| Prioridade | Achado | Correção proposta |
| --- | --- | --- |
| P0 | Falha no download do anexo impede o registro da mensagem e interrompe os itens seguintes no lote. O handler marca o evento como falho e a rota responde 500. Uma falha permanente na mídia pode bloquear as mesmas mensagens em cada reentrega. | Registrar o inbound, a legenda e o identificador da mídia antes do download. Processar anexo como tarefa durável separada, com estado de falha, limites e retry. Confirmar a entrega depois do commit do recebimento, sem esperar o download. |
| P0 | Na rota com token, a clínica selecionada pelo token tem precedência sobre o número no payload. Um callback assinado com `phone_number_id` divergente foi gravado sob a clínica do token no teste. | Conferir `phone_number_id` e WABA contra a conexão Meta ativa. Na rota global, exigir resolução inequívoca. Registrar discrepâncias sem conteúdo de pacientes e sem credenciais. Escopar também atualizações de status ao tenant e à conexão. |
| P1 | A chave global da inbox de webhook é construída com tipo e ID de mensagem. Um evento já em `processing` pode ser assumido por outra requisição. Lead, conversa, mensagem e atualização do resumo são gravados em operações separadas. | Escopar a chave por conexão e clínica, adquirir o evento atomicamente com lease recuperável, persistir mensagem e resumo na mesma transação e tratar conflitos como replay somente após verificar seu escopo. Tirar a atividade do lead, os anexos e o trabalho de IA da gravação crítica ou torná-los recuperáveis depois do commit. |
| P1 | Um evento recebido fora de ordem pode sobrescrever `lastInboundAt` e `lastMessageAt` com uma data anterior. | Preservar a maior data em cada campo e usar desempate determinístico na listagem. Manter a data original de cada mensagem para o histórico. |
| P1 | A SDR vê as conversas de sua carteira e concessões compatíveis. Novos leads podem ficar sem responsável quando o roteamento é manual ou não encontra SDR elegível. O roteamento considera a clínica principal e o cargo base, enquanto a visibilidade considera a unidade ativa. | Comparar o proprietário e a SDR na mesma clínica. Alinhar o roteamento a vínculos e cargos da unidade e, se necessário, dar acesso à fila de triagem por permissão específica. |
| P2 | A interface consulta a API a cada 10 segundos com a aba visível, usa páginas de 100 conversas e aplica filtros de busca, etiqueta, status e não lidos. | Mostrar atualização ao voltar à aba, revisar filtros e página e retornar apenas o resumo da conversa na listagem. Carregar histórico no detalhe. |

## Confirmar o caso da Bucco, sem alterar a produção

1. Em **Integrações → WhatsApp Oficial**, na clínica Bucco, verificar modo Coexistence, WABA, Phone Number ID, destino reportado pela Meta e horário do último evento. Conferir no painel da Meta se o app está em modo ativo, se `messages` está efetivamente assinado e se o override do número aponta para o callback esperado. Ocultar URL com token em qualquer captura.
2. Selecionar uma mensagem ausente com horário, tipo (texto, mídia ou histórico) e `wamid` quando disponível. Correlacionar a entrega no Meta, o HTTP da SellClin, o registro em `whatsapp_webhook_events` e a linha em `mensagens`. A distinção é entre evento não recebido, evento falho e mensagem persistida porém fora da visão da SDR.
3. Se já houver uma linha em `mensagens`, conferir clínica, conversa, responsável, último inbound, status, filtros e paginação. Se houver apenas evento com falha, verificar erro registrado e se outros itens daquele lote foram gravados.
4. Em homologação, repetir com texto e anexo de um número externo, anexo indisponível seguido de texto, replay simultâneo do mesmo ID, eventos fora de ordem e sessão em atendimento manual. Comparar a exibição de proprietário e SDR.

## Testes locais

```powershell
npm run test:whatsapp
npx vitest run --config vitest.config.ts server/routes/security-isolation.test.ts server/routes/conversas.access.test.ts server/services/conversation-access.test.ts
```

Os cenários de falha de anexo, reentrega concorrente, dados fora de ordem e conexão divergente agora são testes obrigatórios. O ambiente da Bucco precisa passar pela validação operacional descrita acima.

[Documentação da Meta sobre assinaturas, lotes e reentregas](https://developers.facebook.com/docs/graph-api/webhooks/getting-started/).
