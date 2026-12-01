# Homologação da SellClin AI com n8n — Bucco

## Estado da integração

O backend já tinha contrato 1.0 e 2.0, catálogo de serviços, relações de serviço e especialista, escalas por clínica, bloqueios, consulta diária, escolha seguida de confirmação, reserva transacional, encaminhamento humano com orientação de emergência e outbox `appointment.confirmed`. A referência completa do webhook de conversa e das quatro ações continua no [contrato de integração](sellclin-ai-integracao.md).

Esta entrega reaproveita esses serviços e acrescenta API 2.0 somente de leitura, consulta de até sete datas, escopo de paciente por contexto assinado, políticas de serviço, tarefa nativa da SDR e acompanhamento opt-in pelo Flw UP. O Google Calendar fica desligado por padrão nas reservas 2.0 do n8n. O contrato anterior conserva seu comportamento. O envio de follow-up usa o WhatsApp oficial da SellClin.

O MCP listou **Console** e **entrada e saida** ativos, e **Flw UP** e **RAG — Alimentação da Base de Conhecimento** inativos no momento da consulta. Não houve alteração nos workflows. O checkout local contém mudanças além de `e7666c4`, o commit da referência local `origin/main` durante a auditoria. A imagem e as migrações efetivamente aplicadas na VPS ainda precisam ser conferidas com acesso de leitura ao ambiente.

## Instalação em homologação

1. Aplique os scripts base dos bots, `20261118-bot-agenda-token.sql`, `20261126-sellclin-ai-v2.sql` e `20261130-sellclin-ai-agenda.sql`, nessa ordem, se ainda não estiverem presentes. Se o ambiente receber também a correção do WhatsApp Meta, aplique `20261130-meta-webhook-inbox.sql`. Aplique os patches antes de iniciar a imagem correspondente.
2. Em **Configurações → Atendimento n8n**, selecione 2.0, cadastre a URL e segredo do workflow de conversa e gere um token de consulta. Configure os IDs de serviços que o agente pode consultar e agendar.
3. Ative **Permitir consultar agendamentos do paciente da conversa** apenas quando o agente precisar desse acesso. Ative **Criar tarefa da SDR no SellClin após a confirmação** se a equipe operar no módulo Tarefas.
4. Em **Regras de agenda da clínica**, carregue e salve a escala com os IDs reais. Atribua a Primeira Avaliação às três especialistas e valide o fuso, os feriados da unidade e a associação de cada profissional.
5. Configure o webhook separado de eventos, com outro segredo. Mantenha lembretes desligados até homologar agendamento e atendimento humano. Para testar lembretes, registre a preferência de contato de uma conversa de teste, ative os horários desejados e use uma conta de homologação.

O token de conversa e o token de eventos são segredos separados configurados em Header Auth dos Webhooks do n8n. O token `sca_…` é gerado, rotacionado e revogado em Atendimento n8n e é usado pelo nó HTTP para leitura. O contexto da conversa é adicional para consulta do paciente, dura cinco minutos e não autoriza alterações. Evite registrar os valores de credenciais, contexto ou memória em logs e pin data.

## API de leitura para agentes

Os GET abaixo respondem com `{"success":true,"data":…}` e `Cache-Control: no-store`. Use `Authorization: Bearer sca_…` em todos. A clínica e o agente são resolvidos pelo token. A API aplica a habilitação de agenda e os módulos da unidade. O token admite rotação e revogação pelo proprietário.

| Método e caminho | Parâmetros e retorno |
| --- | --- |
| GET `/api/agentes-ia/agenda/disponibilidade` | Compatibilidade. `serviceId`, `date` no formato AAAA-MM-DD, `specialistId?`, `period?`. Retorna array `{start,end,label}[]`. |
| GET `/api/agentes-ia/v2/agenda/catalogo` | Retorna `services`, `specialists`, `hours`, `timezone`, `periods`, `workingDays`, `holidays`. Serviços têm ID, nome, preço, profissional, duração, vínculos ativos, janelas, elegibilidade, modalidade e indicação de sinal. A escala de cada especialista vem em `hours`. |
| GET `/api/agentes-ia/v2/agenda/disponibilidade` | `serviceId`, `date`, `through?` inclusivo, `specialistId?`, `period?` (`morning`, `afternoon`, `evening`), `fromTime?` local no formato HH:mm. No máximo sete dias e oito opções por dia. Respeita a janela de consulta da agenda, o expediente, escalas, feriados, bloqueios e ocupação. |
| GET `/api/agentes-ia/v2/agenda/agendamentos` | Envie também `X-SellClin-Patient-Context` com `body.patientAgendaContext` do webhook live. `appointmentId?` para consultar status e lembretes. Resultado limitado a 20 reservas vinculadas ao lead ou cliente da conversa e aos serviços liberados. A descrição interna das tarefas fica no CRM. |

No n8n, passe `patientAgendaContext` ao subworkflow como dado da chamada atual. Mantenha fora do prompt e da memória. O workflow deve usar os IDs do catálogo e a data e o fuso de `body.clinic`. Quando não houver especialista escolhido, omita `specialistId`.

```http
GET /api/agentes-ia/v2/agenda/disponibilidade?serviceId=501&date=2026-12-07&through=2026-12-11&period=afternoon&fromTime=17:00
Authorization: Bearer sca_TOKEN_DE_EXEMPLO
```

```json
{
  "success": true,
  "data": {
    "timezone": "America/Sao_Paulo",
    "days": [
      {
        "date": "2026-12-07",
        "slots": [
          {
            "serviceId": 501,
            "professionalId": 12,
            "specialistId": 81,
            "specialistName": "Dra. Monique",
            "start": "2026-12-07T21:00:00.000Z",
            "end": "2026-12-07T21:30:00.000Z",
            "startLocal": "2026-12-07T18:00:00-03:00",
            "endLocal": "2026-12-07T18:30:00-03:00",
            "label": "Primeira Avaliação • Dra. Monique • 07/12/2026 18:00 (America/Sao_Paulo)"
          }
        ]
      },
      {"date":"2026-12-08","slots":[]},
      {"date":"2026-12-09","slots":[]},
      {"date":"2026-12-10","slots":[]},
      {"date":"2026-12-11","slots":[]}
    ]
  }
}
```

```json
{
  "success": true,
  "data": {
    "timezone": "America/Sao_Paulo",
    "appointments": [{
      "id": 120,
      "status": "agendado",
      "start": "2026-12-07T21:00:00.000Z",
      "end": "2026-12-07T21:30:00.000Z",
      "serviceId": 501,
      "service": "Primeira Avaliação",
      "specialistId": 81,
      "specialist": "Dra. Monique",
      "task": {"status":"pending","dueDate":"2026-12-07T21:00:00.000Z"}
    }],
    "reminders": [{"type":"previousDay","status":"pending"}]
  }
}
```

HTTP 400 indica dados inválidos, inclusive período incorreto, datas em ordem invertida ou intervalo longo. HTTP 401 indica token inválido ou revogado. HTTP 403 indica ausência de permissão, contexto expirado ou conversa pausada. HTTP 404 pode indicar serviço não autorizado ou reserva ausente na carteira da conversa. HTTP 429 indica limite de requisições. Uma consulta válida sem horários devolve lista vazia.

## Primeira Avaliação da Bucco

Cadastre preço zero e duração 30 minutos no serviço. A configuração usa os IDs da Bucco, não os IDs ilustrativos acima.

- Na grade, configure `morning` de 08:00 a 12:00 e `afternoon` de 13:00 a 18:30. Se não houver um turno adicional real, mantenha o período técnico `evening` fora da escala e dos horários do serviço.
- Repita os dois intervalos na escala semanal das profissionais e nas janelas do serviço. Use 1 para segunda, 2 terça, 3 quarta, 4 quinta e 5 sexta. Segunda e quarta são da Dra. Monique, terça da Dra. Laryssa Alves, quinta e sexta da Dra. Stephanie. Cadastre feriados e ausências em `holidays` e `blocks`.
- Na entrada de `services[]` para o ID escolhido, acrescente `"eligibility":{"minimumAge":10,"guardianForMinors":true},"modalities":["in_person"],"depositRequired":false`. O SellClin coleta a idade em anos completos e, para menores, solicita confirmação do responsável antes de pedir **CONFIRMAR**. A política é revalidada na transação. Para serviços que exigem sinal, a seleção é encaminhada à equipe.
- Ao oferecer um dia escolhido, o n8n devolve `{"action":"slots","reply":"Vou consultar a agenda.","serviceId":501,"date":"2026-12-07","period":"afternoon"}`. O paciente seleciona um número e confirma no CRM. A consulta direta serve para comparar dias e horários. Nenhuma chamada GET reserva um horário.
- A última opção pode começar às 18h porque a avaliação de 30 minutos termina às 18h30. Registre expediente da unidade até esse horário e verifique o vínculo da dentista que atende no dia.
- Remarcação e cancelamento pela Bucco seguem para a SDR, com `handoffContext.reasonCode: "scheduling"`. A equipe usa a Agenda do CRM. O agente pode consultar a reserva, e o endpoint de disponibilidade pode ajudar a comparar horários, sem efetivar mudanças.

## Eventos, SDR e Flw UP

O webhook de eventos recebe `Authorization: Bearer <token-eventos>`, `X-SellClin-Schema-Version: 2.0`, `X-SellClin-Event-Id` e `Idempotency-Key`. Use um Switch por `body.type`:

- `appointment.confirmed` mantém o schema documentado e pode incluir o mesmo `memoryKey` da conversa quando o acompanhamento está configurado. Persista a recepção com ID único e devolva HTTP 2xx. Para evitar que a equipe trabalhe em duas listas, o CRM é a interface de trabalho da SDR. A tarefa nativa usa uma chave única por reserva; se não houver SDR elegível atribuído ao lead, fica com o proprietário.
- `appointment.reminder_due` é uma consulta para personalização e deve retornar somente a decisão. Respeite `Idempotency-Key` e evite efeitos externos nessa ramificação. A chave de memória preserva o formato existente, que em algumas conversas inclui um identificador derivado do telefone. Use-a como chave de consulta e trate-a como dado pessoal.

Exemplo recebido pelo Flw UP

```json
{
  "schemaVersion":"2.0",
  "eventId":"appointment.reminder_due:120:previousDay:1796677200000:1796679000000",
  "type":"appointment.reminder_due",
  "appointmentId":120,
  "followUp":"previousDay",
  "status":"agendado",
  "start":"2026-12-07T21:00:00.000Z",
  "end":"2026-12-07T21:30:00.000Z",
  "timezone":"America/Sao_Paulo",
  "unit":{"id":2,"name":"Bucco"},
  "service":{"id":501,"name":"Primeira Avaliação"},
  "specialist":{"id":81,"name":"Dra. Monique"},
  "patient":{"name":"Maria"},
  "memoryKey":"agent:3:clinic:2:conversation:10"
}
```

Respostas válidas, com HTTP 200 e JSON puro

```json
{"action":"send","reply":"Olá, Maria. Sua primeira avaliação está agendada para amanhã às 18h."}
```

```json
{"action":"skip"}
```

Em Atendimento n8n, cadastre um horário local para cada acompanhamento desejado. Campos de horário vazios desativam aquele acompanhamento. O horário pós-consulta se aplica ao dia local seguinte ao fim de uma consulta com status `concluido`. O agendador considera consultas criadas pelo bot com vínculo rastreável à conversa e agente. Uma execução atrasada em mais de uma hora é descartada.

A preferência de contato é registrada pelo proprietário com sessão e `PUT /api/agentes-ia/agenda/conversas/:conversationId/follow-up`, corpo `{"allowed":true}`. Use `false` para revogar. A preferência começa desligada. Mensagens explícitas de opt-out, como `STOP` ou `NÃO QUERO RECEBER LEMBRETES`, revogam o consentimento. A equipe deve registrar autorização antes de ativar na conversa.

Imediatamente antes do envio, o SellClin revalida status, data, configuração, correspondência da conversa com o paciente, preferência, controle humano e janela do WhatsApp. Em caso de falha do n8n, pode usar a mensagem fixa previamente aprovada pela clínica dentro da janela. Fora da janela, o lembrete usa somente o template utilitário existente **lembrete_de_agendamento** aprovado pela Meta em português, se seu ID estiver configurado. O texto livre pós-consulta requer janela aberta. Se houver dúvida sobre o resultado do envio ao provedor, a outbox marca `uncertain` para conferência pela equipe, sem repetir o envio.

Os eventos de remarcação e cancelamento foram avaliados. Nesta integração, a validade dos lembretes depende do horário e estado atual da reserva, e tarefas pendentes acompanham as alterações do CRM. O emissor atual usa somente `appointment.confirmed` e `appointment.reminder_due`. A marcação de faltas ainda não tem um estado nativo inequívoco na agenda e não deve ser inferida de atraso ou ausência de confirmação.

## Checagem final

- Confira o diagnóstico sem payload por `GET /api/agentes-ia/:id/agenda/diagnostico`, usando sessão do proprietário. A resposta inclui totais pendentes e com falha e os 20 eventos mais recentes com tentativas e resultado.
- Valide planilha de escala e IDs reais. Teste dois pacientes e duas clínicas, concorrência, idempotência, avaliação de menor acompanhado, encaminhamento clínico, orientações de emergência, e os modos `playground` e `connection_test` sem efeitos reais.
- Homologue um lembrete dentro da janela, um com template aprovado fora da janela, um cancelado após criar o evento, uma remarcação, um opt-out e uma resposta inválida do n8n. Confira somente uma tarefa nativa e um envio para cada reserva e tipo.
- Verifique a imagem em execução, versão do commit e colunas dos patches antes de habilitar o tráfego real. As alterações nos prompts e o ajuste do fluxo Flw UP devem ser feitos pela frente responsável pelo n8n.
