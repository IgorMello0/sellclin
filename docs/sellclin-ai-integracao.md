# Integração SellClin AI com n8n

Para a API versionada, lembretes e homologação da Bucco, veja a [complementação do contrato](sellclin-ai-homologacao-bucco.md).

## Preparação em desenvolvimento ou homologação

1. Aplique as migrações do atendimento na ordem `database/bot-configuracoes.sql`, `database/bot-n8n.sql`, `database/patches/20261118-bot-agenda-token.sql` e `database/patches/20261126-sellclin-ai-v2.sql`. Aplique a última migração com `psql -v ON_ERROR_STOP=1 -f database/patches/20261126-sellclin-ai-v2.sql` usando a conexão do ambiente de testes. Ela adiciona campos e tabelas, é reaplicável e preserva o contrato 1.0 das conexões existentes.
2. Configure `INTEGRATION_ENCRYPTION_KEY` no servidor com 64 caracteres hexadecimais e rode `npx prisma generate`. As credenciais dos webhooks são armazenadas criptografadas com essa chave.
3. No n8n, configure um **Webhook** POST com **Header Auth**. Defina o nome `Authorization` e o valor `Bearer <token-do-workflow>`. Use **Using Respond to Webhook Node** e publique para obter a URL de produção. O SellClin espera uma única resposta do nó **Respond to Webhook** em JSON com HTTP 200.
4. No SellClin, abra **Configurações → Atendimento n8n**. Informe a URL HTTPS pública e somente o token, sem o prefixo `Bearer`. Selecione a versão por agente. Salvar exige validar a conexão, fazer um teste de conversa e reativar o agente. A troca da URL invalida o token de consulta de agenda anterior.
5. No n8n, use `body.conversation.memoryKey` como chave de sessão e passe o valor aos subworkflows. O 2.0 identifica também o agente na chave. Cada agente precisa apontar para sua própria memória, banco e RAG no n8n. Os modos de teste têm chaves distintas da conversa real. Use `body.clinic.currentDate` e `body.clinic.timezone` para interpretar datas relativas.

[Instruções do contrato 1.0 e tratamento de mensagens em lote](bots-n8n.md).

## Requisição de conversa | 1.0 e 2.0

Cabeçalhos `Content-Type: application/json`, `Authorization: Bearer <token-do-workflow>`, `X-SellClin-Event-Id` e `X-SellClin-Schema-Version`. O ID do evento coincide com `eventId` no corpo. A versão vem da configuração do agente. O tempo de espera é configurável de 5 a 120 segundos. O POST da conversa segue a política de execução do bot, sem retentativa automática do webhook.

| Campo | Contrato |
| --- | --- |
| `schemaVersion`, `eventId`, `sentAt` | Versão, ID estável na execução e data ISO de envio |
| `mode` | `live`, `playground` ou `connection_test`. Execute operações externas apenas em `live`. O teste de conexão usa catálogo vazio e texto fictício. |
| `bot` | `name`, `instructions`, `knowledge` da configuração SellClin |
| `clinic` | `timezone` IANA e `currentDate` no formato AAAA-MM-DD quando é uma conversa. O 2.0 acrescenta `periods` com as janelas e seus horários locais. |
| `contact` | `id` e `phone`, que podem ser nulos. Os testes usam contato fictício. |
| `conversation` | `id`, `memoryKey` e `isTest`. Há escopo de clínica e separação do modo de teste. No 2.0, a chave também tem o prefixo `agent:<id>:`. |
| `message` | `text` (até 4.000 caracteres), `message_id`, `chat_id`, `content_type`, `content`, `timestamp`, `content_url`, `event: "incoming"`. Mídias reconhecidas podem acrescentar `base64`, `encoding: "base64"`, `mime_type`, `file_name` e `file_size` em bytes. |
| `telefone`, `body` | Campos de compatibilidade. `telefone` contém o identificador do chat. `body.event` é `messages.upsert`. Ambos ficam no corpo HTTP. |
| `history` | Até 14 entradas `{role, content}` com papel `customer` ou `assistant`, 4.000 caracteres por entrada |
| `state` | `collected` e `pendingAppointment` (nulo ou `{serviceId, professionalId, specialistId?, start, end, label}`). O teste de conexão pode enviar `{}`. |
| `capabilities` | `qualification`, `booking`, `handoff`, todos booleanos. O 2.0 acrescenta `externalKnowledge`. |
| `qualificationFields` | Nomes de campos permitidos, quando há qualificação. Pode estar ausente em `connection_test`. |
| `services` | Até 100 ativos da clínica. Cada item tem `id`, `name`, `price` (decimal serializado como texto), `professionalId`, `durationMinutes` (pode ser nulo) e `professional: {name}`. |
| `specialists` | Até 100 especialistas ativos elegíveis na clínica. Cada item tem `id` e `name`. O 2.0 inclui `serviceIds` com vínculos ativos no catálogo enviado. |

Exemplo de entrada 1.0 em texto

```json
{
  "schemaVersion": "1.0",
  "eventId": "run-123",
  "sentAt": "2026-11-26T14:00:00.000Z",
  "mode": "live",
  "bot": {"name":"Luiza","instructions":"Use os serviços cadastrados.","knowledge":"A primeira avaliação é gratuita."},
  "clinic": {"timezone":"America/Sao_Paulo","currentDate":"2026-11-26"},
  "contact": {"id":"clinic:2:phone:5500000000000","phone":"5500000000000"},
  "conversation": {"id":"clinic:2:conversation:10","memoryKey":"clinic:2:phone:5500000000000","isTest":false},
  "telefone": "5500000000000@s.whatsapp.net",
  "body": {"event":"messages.upsert"},
  "message": {"text":"A primeira avaliação é gratuita?","message_id":"msg-1","chat_id":"5500000000000@s.whatsapp.net","content_type":"text","content":"A primeira avaliação é gratuita?","timestamp":"2026-11-26T14:00:00.000Z","content_url":"","event":"incoming"},
  "history": [],
  "state": {"collected":{},"pendingAppointment":null},
  "capabilities": {"qualification":true,"booking":true,"handoff":true},
  "qualificationFields": ["nome","email","interesse"],
  "services": [{"id":5,"name":"Primeira avaliação","price":"0","professionalId":7,"durationMinutes":30,"professional":{"name":"Equipe"}}],
  "specialists": [{"id":8,"name":"Especialista"}]
}
```

Na entrada 2.0, os demais campos permanecem com o mesmo formato. Exemplo dos campos alterados ou adicionados

```json
{
  "schemaVersion": "2.0",
  "clinic": {
    "timezone": "America/Sao_Paulo",
    "currentDate": "2026-11-26",
    "periods": {"morning":{"start":"08:00","end":"12:00"},"afternoon":{"start":"12:00","end":"18:30"},"evening":{"start":"18:30","end":"20:00"}}
  },
  "conversation": {"id":"clinic:2:conversation:10","memoryKey":"agent:3:clinic:2:phone:5500000000000","isTest":false},
  "capabilities": {"qualification":true,"booking":true,"handoff":true,"externalKnowledge":true},
  "specialists": [{"id":8,"name":"Especialista","serviceIds":[5]}]
}
```

Se o agente estiver em um subworkflow, declare os inputs no **Execute Sub-workflow Trigger**. No workflow pai, mapeie `services`, `specialists`, `clinic`, `conversation.memoryKey`, `mode` e `capabilities` a partir do webhook principal. Por exemplo, para o input `services`, use `{{ $('webhookEvo').first().json.body.services ?? [] }}`, ajustando o nome do nó. Preserve `query`, `identifier` e `telefone` conforme o fluxo atual.

## Resposta de conversa

Retorne um único objeto com até 64 KiB. O parser valida tipos e rejeita campos desconhecidos. O SellClin envia as mensagens aceitas e controla a reserva.

| Campo | Versão e validação |
| --- | --- |
| `action` | Obrigatório nas duas versões. `answer`, `qualify`, `slots` ou `handoff`. |
| `reply` / `messages` | Informe ao menos um. `reply` entre 1 e 3.000 caracteres. `messages` entre 1 e 10 textos de até 3.000 caracteres, somente em `answer` e `qualify`. O lote tem precedência quando ambos estão presentes. |
| `evidence` | Texto até 2.000 caracteres, padrão vazio. Para `answer`, deve ter correspondência literal normalizada na base SellClin ou no catálogo, salvo uso do RAG externo autorizado. |
| `clinical` | Booleano, padrão `false`. `true` encaminha à equipe. |
| `fields` | Até 12 objetos `{key, value}`, padrão vazio. Limites de 60 e 500 caracteres. Só são aceitos campos configurados e valores fornecidos literalmente na mensagem atual. |
| `serviceId`, `specialistId`, `date` | IDs numéricos positivos e data AAAA-MM-DD. Padrão `null`. Para `slots`, informe serviço e data. O especialista é opcional. |
| `period` | 2.0, opcional em `slots`. `morning`, `afternoon` ou `evening`. A janela precisa conter a duração toda. |
| `knowledge` | 2.0, opcional em `answer`. `category` é `institutional` ou `educational`. `references` tem 1–5 objetos com `sourceId` (até 160 caracteres) e `excerpt` (até 600). |
| `handoffContext` | 2.0, opcional em `handoff`. `reasonCode` aceita `requested_human`, `clinical_topic`, `scheduling`, `commercial`, `knowledge_missing` e `other`. `summary` tem até 500 caracteres e `nextStep` até 200. O contexto aparece como nota interna da conversa. |
| `safety` | 2.0, opcional em `handoff`. `seek_emergency_care` mantém a orientação padronizada de emergência junto do encaminhamento. Sinais reconhecidos no texto e orientações de emergência reconhecidas na resposta também acionam essa proteção nas duas versões. |

Exemplos de saída para o **Respond to Webhook**

```json
{"action":"answer","reply":"Sim, a primeira avaliação é gratuita.","evidence":"A primeira avaliação é gratuita."}
```

```json
{"action":"qualify","messages":["Olá, Maria.","Qual serviço você gostaria de agendar?"],"fields":[{"key":"nome","value":"Maria"}]}
```

```json
{"action":"slots","reply":"Vou consultar os horários da tarde.","serviceId":5,"date":"2026-11-30","period":"afternoon"}
```

```json
{"action":"handoff","reply":"Vou encaminhar para a equipe.","handoffContext":{"reasonCode":"commercial","summary":"Solicitou atendimento da equipe comercial.","nextStep":"Retomar a conversa com a pessoa."}}
```

```json
{"action":"handoff","reply":"Vou encaminhar para a equipe.","clinical":true,"safety":"seek_emergency_care"}
```

```json
{"action":"answer","reply":"Na primeira visita, a equipe explica as etapas do atendimento.","knowledge":{"category":"institutional","references":[{"sourceId":"bucco-guia-primeira-visita","excerpt":"Na primeira visita, a equipe explica as etapas do atendimento."}]}}
```

`qualify` deve fazer uma pergunta. `slots` consulta e apresenta opções à pessoa, que escolhe uma e responde `CONFIRMAR`. O backend revalida o intervalo exato antes de gravar. `handoff` usa uma mensagem padronizada e põe a conversa em atendimento humano. Use o mínimo de contexto na nota. Preserve os dados clínicos e cadastrais no CRM.

Para habilitar o RAG externo, selecione 2.0 e marque **Aceitar referências do RAG externo deste agente**. Retorne referências reais do repositório daquele agente. O SellClin valida a forma do retorno e aplica o encaminhamento de temas clínicos e sinais de urgência. O conteúdo do repositório externo é de responsabilidade do agente e as referências são declarações dele. Use a API para horários reais e as ações do contrato para operações.

## Regras de agenda

Em **Atendimento n8n → Regras de agenda da clínica**, clique em **Carregar regras**, preencha o JSON e salve como proprietário. O mesmo recurso está disponível em `GET /api/agentes-ia/agenda/regras` e `PUT /api/agentes-ia/agenda/regras` com sessão do proprietário e módulos de conversas e agenda. O PUT substitui o documento da clínica. Use os IDs reais do catálogo e da equipe. `professionalId` identifica o profissional vinculado no catálogo e `specialistId` identifica o usuário que atende. Os vínculos são validados pelo backend no escopo da clínica.

Exemplo de configuração para a Bucco com atendimento na segunda às 18h

```json
{
  "timezone": "America/Sao_Paulo",
  "periods": {
    "morning": {"start":"08:00","end":"12:00"},
    "afternoon": {"start":"12:00","end":"18:30"},
    "evening": {"start":"18:30","end":"20:00"}
  },
  "specialists": [
    {"specialistId":8,"hours":[{"weekday":1,"time":{"start":"08:00","end":"12:00"}},{"weekday":1,"time":{"start":"14:00","end":"18:30"}}]}
  ],
  "services": [
    {"serviceId":5,"specialistIds":[8],"hours":[{"weekday":1,"time":{"start":"08:00","end":"12:00"}},{"weekday":1,"time":{"start":"14:00","end":"18:30"}}]}
  ],
  "holidays": ["2026-12-25"],
  "blocks": [
    {"start":"2026-12-07T14:00:00-03:00","end":"2026-12-07T15:00:00-03:00","specialistId":8,"serviceId":5}
  ]
}
```

- `weekday` usa 0 para domingo e 6 para sábado. Cadastre uma janela por intervalo de trabalho. A ausência de `services[].hours` deixa valer a escala do especialista e os horários da clínica. Uma lista vazia restringe todos os horários do serviço.
- Feriados são datas locais cadastradas. Bloqueios usam datas ISO com fuso ou Z. Omitir os IDs do bloqueio aplica a regra a toda a unidade. Os dois IDs juntos restringem aquele par.
- O contrato 2.0 precisa de regras registradas para gerar horários. O contrato 1.0 mantém a agenda anterior nas clínicas sem regras e aplica as regras assim que forem salvas. Configure o fechamento da unidade, a escala e a janela do serviço até pelo menos 18h30 para oferecer a avaliação das 18h na tarde.
- A agenda automática intersecta expediente da clínica, dias permitidos pelo bot, escalas, janelas do serviço e período solicitado. Exclui feriados, bloqueios, reservas existentes, datas passadas e horários com 15 minutos ou menos de antecedência. Consulta até 90 dias, em passos de 30 minutos a partir da abertura, com até oito opções. Sem especialista preferido, oferece por horário um especialista elegível e conserva a escolha para a confirmação.
- A criação ou mudança de horário manual sinaliza a exceção com HTTP 409 e `error.reason: "schedule_conflict"`, `conflicts` e `canOverride`. Quando autorizado, confirme na tela ou reenvie a operação com `overrideSchedule: true`. A permissão é checada com a unidade ativa e a decisão fica em auditoria. Reserva concorrente ou inválida continua impedindo a operação.

Consulta opcional do n8n

```http
GET /api/agentes-ia/agenda/disponibilidade?serviceId=5&date=2026-11-30&period=afternoon
Authorization: Bearer sca_<token-da-agenda>
```

Gere o token em **Atendimento n8n → Consulta de agenda pelo n8n**. Esse token é exclusivo de leitura para a conexão e diferente do token do webhook. `specialistId` e `period` são opcionais. O retorno é `{"success":true,"data":[{"start":"2026-11-30T21:00:00.000Z","end":"2026-11-30T21:30:00.000Z","label":"Primeira avaliação • Especialista • 30/11/2026 18:00 (America/Sao_Paulo)"}]}`. Um array vazio representa ausência de opções. HTTP 400 indica parâmetros inválidos, 401 indica falha de autenticação e 403 indica consulta indisponível para a clínica.

## Evento de confirmação e continuidade pela SDR

Configure no agente 2.0 um **webhook de confirmação** HTTPS público separado, com outro Header Auth. Cadastre o mesmo segredo na tela do SellClin. Marque **Incluir telefone na confirmação para contato da SDR** somente se a operação utilizar o telefone. O evento é gerado para a reserva automática confirmada pela pessoa. A criação manual, o Playground e o teste de conexão ficam fora desse fluxo.

```json
{
  "schemaVersion": "2.0",
  "type": "appointment.confirmed",
  "eventId": "appointment.confirmed:20",
  "occurredAt": "2026-11-26T14:10:00.000Z",
  "appointmentId": 20,
  "appointment": {
    "status": "agendado",
    "start": "2026-11-30T21:00:00.000Z",
    "end": "2026-11-30T21:30:00.000Z",
    "timezone": "America/Sao_Paulo",
    "unit": {"id":2,"name":"Bucco"},
    "service": {"id":5,"name":"Primeira avaliação"},
    "professional": {"id":7,"name":"Equipe"},
    "specialist": {"id":8,"name":"Especialista"}
  },
  "patient": {"name":"Maria"},
  "handoff": {"reasonCode":"appointment_confirmed","summary":"Paciente confirmou o horário pelo atendimento automático.","nextStep":"Acompanhar a avaliação agendada."}
}
```

O evento carrega a confirmação pelo paciente. O status persistido pela agenda automática continua `agendado`. `patient.name` aparece quando há cadastro conhecido. `patient.phone` aparece com o opt-in e número válido. O corpo evita histórico, prontuário, e-mail, documentos e observações clínicas.

O POST leva `Authorization: Bearer <token-do-evento>`, `X-SellClin-Schema-Version: 2.0`, `X-SellClin-Event-Id` e `Idempotency-Key`. O SellClin grava a outbox na mesma transação da reserva. O worker tenta a entrega após o commit, independente do envio pelo WhatsApp ou Google Calendar, com timeout de 10 segundos. Há até cinco tentativas no total, com espera crescente para falhas de rede, HTTP 408, 429 e 5xx. Outros erros HTTP, mudança de destino ou revogação encerram a entrega. O evento recebe o mesmo identificador em todas as tentativas e a outbox limpa o payload pessoal quando a entrega termina.

No n8n, faça o recebimento e a criação da tarefa da SDR no banco próprio do agente. Use uma restrição única em `eventId` na caixa de entrada ou na tarefa. Persista o evento e enfileire a tarefa na mesma transação antes de retornar 2xx. Em caso de evento já registrado, devolva 2xx para reconhecer a duplicata. Isso cobre retries após timeout, inclusive quando o primeiro processamento já foi confirmado no banco, mas o ACK se perdeu.

Uma configuração possível é **Webhook → IF → Postgres → Respond to Webhook**. No IF, valide `body.type`, `body.schemaVersion` e a correspondência de `body.eventId` com `headers['idempotency-key']`. No Postgres do agente, use parâmetros vinculados para o ID e o corpo e uma tabela de tarefas com `event_id` único. Por exemplo, `INSERT INTO sdr_tasks (event_id, payload) VALUES ($1, $2::jsonb) ON CONFLICT (event_id) DO NOTHING`. Responda HTTP 204 após essa gravação. Um workflow separado pode consumir a tarefa pelo mesmo identificador.

## Roteiro de homologação

- Teste uma resposta com evidência interna no 1.0 e um lote de mensagens.
- No 2.0, teste RAG externo com e sem opt-in, e um encaminhamento com contexto e orientação de emergência.
- Use duas unidades do mesmo proprietário e confirme que catálogos, especialistas, horários e tokens permanecem isolados.
- Configure um feriado e depois um bloqueio sobre um horário já oferecido. Teste `CONFIRMAR` em duas conversas para o mesmo horário e uma disputa com a agenda manual.
- Teste a avaliação das 18h com `period: "afternoon"`, a exceção manual pelo proprietário e a recusa de ocupação real. Confira a auditoria.
- Force um erro temporário no webhook de confirmação, verifique o mesmo ID em dois POSTs e confira que apenas uma tarefa é criada para a SDR.
