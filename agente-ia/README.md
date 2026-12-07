# Landing page do agente de IA

Página de campanha independente em `/agente-ia` e `/agente-ia/`. É uma entrada separada do Vite, sem autenticação, estilos do painel ou links no menu principal. O build gera `dist/agente-ia/index.html`.

## Prévia

Execute `npm run dev` e abra `http://localhost:8080/agente-ia/`.

## Botões comerciais

Por enquanto levam à demonstração interativa da página, sem chamada a IA, envio de dados, WhatsApp ou gravação de agendamento. Para definir o destino comercial, configure `VITE_AGENT_LANDING_CTA_URL` com uma URL HTTPS e gere um novo build. Não colocar tokens nem outros segredos nessa variável pública.

## Divulgação

Não adicionar esta rota ao menu, rodapé ou sitemap do site. `noindex, nofollow, noarchive` estão no HTML e no cabeçalho HTTP do Nginx. Não bloquear a leitura pelo robots.txt: o buscador precisa ler o noindex. Isso não é autenticação: qualquer pessoa com o link pode acessar. A implantação precisa incluir a nova configuração Nginx e o build multipágina, não apenas o HTML.

## Verificação

`npm run test:agent-landing`, `npm run typecheck` e `npx vite build`.

As conversas, a clínica e os horários da demonstração são fictícios e sinalizados na página. Não há depoimentos nem métricas de clientes. A disponibilidade real e as regras de agendamento são definidas na implementação de cada clínica.
