# Workflows externos de atendimento

Aplique `database/bot-configuracoes.sql` (instalação inicial) e depois `database/bot-n8n.sql`, com backup e `psql -v ON_ERROR_STOP=1`, antes de iniciar a imagem. A segunda migração é repetível e preserva bots nativos. Não altera o webhook do WhatsApp.

Em Bots de atendimento, escolha Workflow n8n, cadastre a URL HTTPS pública de produção, token e espera de 5 a 120 segundos (padrão de novas conexões: 60 segundos; conexões existentes mantêm o valor salvo). URLs com credenciais, query string, redirecionamentos, porta não padrão ou endereço privado são recusadas. Mesmo origens privadas autorizadas para outras integrações não são permitidas aqui. Use o domínio HTTPS público do n8n, inclusive quando ele estiver na mesma VPS.

O token é criptografado no servidor; não retorna na API. Campo vazio preserva o token salvo. Mudar a URL exige informar o token novamente. Salvar desativa o bot e invalida o Playground. Trocar conexão exige nova validação. O índice existente garante um único bot ativo por clínica, somando nativos e externos.

## Configurar o n8n

Importe `public/examples/sellclin-n8n.json`. No Webhook, configure Header Auth com nome `Authorization` e valor `Bearer SEU_TOKEN`. No SellClin, cole somente o token. Publique o workflow e use a URL de produção. O exemplo responde handoff até você personalizar as regras; não contém chave de IA nem envia mensagens.

O teste de conexão envia dados fictícios. O Playground envia o texto digitado, contexto e catálogo da clínica; não grava ações no SellClin. O workflow é um sistema externo: seu responsável precisa respeitar `mode=connection_test` e `mode=playground`, evitando efeitos externos. A interface informa esse compartilhamento. Não cadastre credenciais de WhatsApp no workflow.

O contrato padrão é o **1.0**. Para configurar o contrato 2.0, a escala da Bucco ou a entrega de confirmações à SDR, consulte [Integração SellClin AI com n8n](sellclin-ai-integracao.md).

## Contrato 1.0

POST JSON autenticado. Cabeçalhos `X-SellClin-Event-Id` e `X-SellClin-Schema-Version`. O corpo contém `schemaVersion`, `eventId`, `sentAt`, `mode` (live/playground/connection_test), `bot` (name/instructions/knowledge), `clinic` (timezone/currentDate), `contact` (phone real em live e fictício nos testes), `message.text`, `history` (até 14 mensagens com role customer/assistant), `state`, `capabilities`, `qualificationFields`, `services` e `specialists`. Campos opcionais podem estar ausentes no teste de conexão. Não há credenciais ou identificador de outra clínica no corpo.

Retorne HTTP 200 com um objeto JSON, sem envelope, HTML, array ou bloco Markdown. Resposta máxima: 64 KiB. Campos extras são rejeitados.

```json
{"action":"answer","reply":"Nosso endereço é Rua A, 10.","evidence":"Rua A, 10","clinical":false,"fields":[],"serviceId":null,"specialistId":null,"date":null}
```

`answer` exige evidence literal da base cadastrada ou catálogo. Para coletar dados:

```json
{"action":"qualify","reply":"Qual serviço deseja?","fields":[{"key":"nome","value":"Maria"}]}
```

O valor deve constar literalmente na mensagem atual e o campo precisa estar permitido. Nome e email atualizam o lead; outros campos ficam no histórico. Não crie leads diretamente pelo workflow.

### Mensagens fracionadas

Devolva todas as partes em **uma única resposta HTTP**. Use `messages` em vez de `reply`, com até 10 textos de até 3.000 caracteres cada. O limite total da resposta continua sendo 64 KiB. As partes são enviadas e registradas separadamente no SellClin, na ordem. O lote conta como uma rodada de atendimento. `answer` continua exigindo `evidence`; `qualify` continua destinado a perguntas de qualificação. `slots` e `handoff` usam a resposta única do sistema.

```json
{"action":"qualify","messages":["Olá!","Qual serviço deseja conhecer?"]}
```

No fluxo existente, substitua `Loop → Wait → Respond to Webhook` por `separaItensParaEnvio1 → Code → Respond to Webhook`. No Split Out, use `output.messages` em **Fields To Split Out** e `output` em **Destination Field Name**. Configure Code como **Run Once for All Items**. Exemplo para uma pergunta de qualificação:

```js
const messages = $input.all().map(item => item.json.output);
return [{ json: { action: 'qualify', messages } }];
```

Para respostas informativas, preserve `action: 'answer'` e `evidence` do agente ao reunir as partes. Com **No Other Fields** no Split Out, esses campos precisam vir do nó anterior à divisão. A evidência deve ser um trecho literal da base ou catálogo.

Use `Respond With: First Incoming Item` e HTTP 200 para devolver o único objeto criado pelo Code. O Webhook de entrada deve estar em `Using Respond to Webhook Node`. Execute Respond apenas uma vez, depois de reunir as partes. Não use este nó para enviar cada item dentro do loop. Este contrato recebe um lote completo; não recebe callbacks ou streaming de partes posteriores.

Em **Configurações → Atendimento n8n**, altere o limite de espera para até **120 segundos**, salve, teste e reative. Configurações já salvas com 20 segundos continuam com 20 até serem alteradas. A nova imagem aumenta o proxy do SellClin para 180 segundos; proxies externos também devem permitir o tempo escolhido. Não é necessária migração de banco para esta mudança.

Se uma parte falhar, as anteriores permanecem registradas e a conversa é encaminhada à equipe sem repetição automática. O controle humano é revalidado entre partes; assumir a conversa interrompe os próximos envios. O lote tem um prazo adicional de entrega de 120 segundos e a recuperação de execuções interrompidas aguarda 10 minutos, evitando competir com chamadas longas legítimas. O novo lote suporta texto; envio de mídias exige um contrato específico.

Para horários, use IDs recebidos no catálogo e data pedida pela pessoa:

```json
{"action":"slots","reply":"Vou consultar os horários.","serviceId":12,"specialistId":null,"date":"2026-11-10"}
```

O SellClin consulta os horários reais, mostra as opções, exige escolha e CONFIRMAR e revalida a reserva. Não existe ação book no contrato. Para encaminhar: `{"action":"handoff","reply":"Vou encaminhar para a equipe."}`. Temas clínicos devem trazer `clinical:true` e handoff.

### Consultar a agenda como ferramenta do agente

Aplique `database/patches/20261118-bot-agenda-token.sql` antes de publicar a imagem. Em **Configurações → Atendimento n8n**, selecione a conexão, clique em **Gerar token de agenda** e copie o token para uma credencial Header Auth do n8n (`Authorization` com valor `Bearer SEU_TOKEN`). A credencial pertence à conexão e só consulta a agenda da clínica dela. Gerar outro token invalida o anterior.

No agente agendador, configure a ferramenta HTTP com método **GET** e URL `https://sellclin.com/api/agentes-ia/agenda/disponibilidade`. Selecione a credencial Header Auth e envie `serviceId` e `date` (`AAAA-MM-DD`) como query parameters. Na ferramenta conectada ao agente, use `{{ $fromAI('serviceId', 'ID numérico do serviço no catálogo do SellClin', 'number') }}` e `{{ $fromAI('date', 'Data consultada no formato AAAA-MM-DD no fuso da clínica', 'string') }}`. Omita `specialistId` quando não houver preferência. Use apenas IDs de `body.services` e `body.specialists` do Webhook do SellClin. Se o agente for um subworkflow, passe esses dados, `body.clinic.currentDate` e `body.clinic.timezone` junto do pedido.

O resultado em `data` lista `start`, `end` e `label`. Uma lista vazia significa que a consulta não encontrou opções para os dados informados. Para comparar dias, consulte cada data separadamente. Quando a data for escolhida, devolva a ação `slots` diretamente ao Respond to Webhook, antes dos formatadores de texto, e deixe o SellClin oferecer as opções e confirmar a reserva. Retire as ferramentas de gravação do Google Calendar desse caminho. [Parâmetros de ferramentas com `$fromAI`](https://docs.n8n.io/build/integrate-ai/ai-examples/use-ai-for-parameters.md).

Não retorne companyId, credenciais, SQL ou instruções de execução. O SellClin valida tudo usando a clínica da conversa, verifica controle humano novamente e executa ações permitidas.

## Falhas e validação

Sem repetição automática do POST ao workflow. O eventId é estável para a execução ao vivo; a fila deduplica o evento de entrada. Extensões do workflow devem usar esse ID para sua própria deduplicação. Timeout, resposta inválida ou erro encaminham à equipe; envios sem confirmação não são repetidos cegamente. Sinais de controle humano e limites também se aplicam ao n8n.

Execute `npm run test:bots`, o build e a compilação do backend. Em homologação valide a credencial Header Auth, retorno da decisão, Playground, respostas nos dois canais, lead, agenda ocupada, confirmação repetida e assumir conversa durante a chamada. O JSON de exemplo precisa ser importado na versão de n8n usada pela clínica para validar a execução real. Nenhum workflow é publicado automaticamente por esta entrega.

Referências: [Webhook](https://docs.n8n.io/integrations/builtin/core-nodes/n8n-nodes-base.webhook/) e [Respond to Webhook](https://docs.n8n.io/integrations/builtin/core-nodes/n8n-nodes-base.respondtowebhook/).

Validação local em 05/11/2026: 45 testes dos bots, 151 de regressão e 6 do transporte HTTP passaram. A compilação do backend passou; a checagem completa de tipos do frontend mantém os mesmos 32 erros preexistentes, sem novos apontamentos. A importação e execução no n8n real ainda precisam ser validadas com a instância e credencial da clínica.
