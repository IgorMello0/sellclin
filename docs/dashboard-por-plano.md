# Plano de evolução do dashboard

| Plano | Painel proposto |
| --- | --- |
| Start | Visão da clínica ativa com novos leads, agenda do período, propostas, vendas e valor fechado. |
| Pro | Painel do Start e análise de conversão por etapa, origem e responsável. Inclui comparação com o período anterior e acesso aos registros que compõem cada indicador, conforme o cargo. |
| Enterprise | Painel do Pro e visão consolidada das unidades autorizadas, com totais da rede, filtro por unidade e comparação de desempenho entre clínicas. |

## Ordem de implementação

1. Validar os indicadores e a regra de contagem com dados de teste. Documentar o que entra em leads, avaliações, comparecimentos, propostas, vendas e faturamento. Preservar as métricas atuais até a nova visão estar pronta.
2. Entregar o detalhamento Pro com a permissão verificada no servidor. Reaproveitar as consultas do dashboard e as regras de visibilidade do CRM. Manter as métricas básicas disponíveis no Start.
3. Entregar a visão Enterprise. Resolver as unidades autorizadas na sessão do usuário antes de consultar os dados, respeitar o acesso financeiro e calcular as taxas a partir de totais e denominadores da rede.
4. Homologar com contas de teste dos três planos antes de atualizar a oferta. Verificar troca de plano, clínicas sem dados, permissões por cargo, tentativas de consultar outra clínica e tempo de resposta com várias unidades.

O ponto de partida é `server/services/dashboard-scope.ts`, que limita o painel atual à clínica ativa, e `src/pages/Dashboard.tsx`, que apresenta os indicadores. Os novos endpoints devem usar o plano efetivo da clínica e a autorização por unidade no backend.
