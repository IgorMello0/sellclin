# Administração interna SellClin e primeiro acesso

## Operação

- Painel interno: `/sellclin-admin`. Não aparece no menu de nenhuma clínica.
- Entrar com a conta de proprietário/profissional da equipe SellClin explicitamente autorizada no servidor. O cargo Administrador de uma clínica não concede acesso.
- Novo cliente: nome da clínica, proprietário, e-mail, telefone opcional, plano Start/Pro/Enterprise, periodicidade e data final de acesso.
- O botão cria a clínica e o proprietário, aplica os padrões de cargos e a assinatura manual e envia o convite. Os funis originais seguem a inicialização normal do CRM existente.
- Pagamentos são conferidos fora do sistema. Esta operação não confirma Pix, não registra um recebimento financeiro e não realiza cobranças.
- A validade termina às 23:59:59.999 do dia escolhido em Brasília (UTC-03). O acesso passa pelas regras de assinatura existentes.
- Plano e validade atualizam somente assinaturas manuais. Assinaturas do provedor automático são recusadas por essa operação.
- O cliente recebe `/primeiro-acesso?token=…`, confere clínica e e-mail fixos, cria/confirma sua senha e entra pelo login normal como proprietário da própria clínica.
- Convites duram 24 horas, são de uso único e o reenvio invalida o anterior. Depois da ativação usa-se recuperação de senha, nunca um novo convite para sobrescrever a senha.
- Se o envio de e-mail falhar, a clínica permanece criada e a tela avisa para reenviar o convite. Não cadastrar novamente.
- A lista mostra os estados de acesso/convite. “Aguardando primeiro acesso” significa convite válido; isso não confirma entrega na caixa de entrada. “Convite não enviado” significa ausência de token registrado, e não prova de falha do provedor. O status de ativação representa a existência de credencial verificada, não o primeiro login.

## Configuração de implantação

O cadastro e primeiro acesso usam os modelos existentes. A gestão de contratação acrescenta três tabelas exclusivas da administração: `platform_client_profiles`, `platform_payments` e `platform_contract_events`. Antes de publicar esta versão, aplicar `database/patches/20261203-platform-operations.sql` no banco da implantação e gerar novamente o Prisma Client. O patch é aditivo, transacional e pode ser reaplicado; não move nem apaga dados das clínicas.

Configurar no backend:

```env
# IDs da tabela professionals, separados por vírgula. Sem valor = ninguém autorizado.
SELLCLIN_PLATFORM_ADMIN_IDS=ID_DA_CONTA_INTERNA
PUBLIC_APP_URL=https://sellclin.com
RESEND_API_KEY=CHAVE_JA_CONFIGURADA
EMAIL_FROM=SellClin <noreply@sellclin.com>
```

Não colocar a lista em variável VITE nem aceitar esses IDs por formulário. Conferir o ID e o e-mail da conta interna antes de autorizar. Nenhuma conta foi autorizada automaticamente pela implementação. Contas internas precisam de senha e e-mail verificado. O envio em produção falha se a Resend não estiver configurada.

O responsável solicitou autorizar `crmsellclin@gmail.com`. Há um ambiente local isolado para testes; seu ID não deve ser copiado para a VPS. O ID precisa ser consultado no banco da implantação. O script abaixo apenas consulta a conta e imprime a configuração correspondente, sem conceder acesso nem alterar o banco:

```bash
node dist-server/scripts/platform-admin-account.js crmsellclin@gmail.com
```

Aplicar o valor retornado à variável `SELLCLIN_PLATFORM_ADMIN_IDS` do serviço backend e reiniciá-lo. Se houver mais operadores, preservar seus IDs e separar por vírgula. Não usar um ID de outro banco: IDs locais e de produção podem ser diferentes.

Publicar frontend **e** backend juntos, incluindo `server/config/route-manifest.json`. A variável de autorização precisa estar no serviço/container do backend. Não basta alterar o `.env` local de desenvolvimento.

### Publicação assistida na VPS atual

Com o checkout enviado ao GitHub e atualizado em `/opt/sellclin`, executar `bash server/scripts/deploy-platform-admin.sh crmsellclin@gmail.com`. O script foi preparado para o Swarm de um nó, serviço `sellclin_app` e container de ferramentas do serviço `postgres_postgres`. Se essa estrutura não estiver presente, ele interrompe a execução.

Ele confere a conta e a configuração de e-mail, compila uma imagem com tag própria, preserva a imagem anterior, faz dump do banco exato configurado na aplicação e confere seu catálogo com pg_restore, aplica o patch, atualiza o serviço preservando os IDs internos existentes e confere a API e as novas tabelas. A validação do catálogo não equivale a um ensaio completo de restauração. Os backups ficam em `backups/` com permissões restritas; a pasta é excluída do Git e do contexto Docker.

O script não foi executado na VPS por esta implementação. Concluir a homologação do e-mail e do primeiro acesso após a publicação. A cópia do link para o painel ainda não faz parte deste fluxo: o convite é enviado por e-mail.

## Separação e rastreabilidade

- Sessão interna com audiência/escopo próprios, expiração em duas horas, armazenada em sessionStorage com chave separada. A sessão da clínica continua em seu armazenamento habitual.
- Ambas as páginas funcionam fora do AuthProvider da clínica; não carregam permissões, dados de pacientes nem redirecionamentos de onboarding da conta eventualmente aberta.
- Autorização revalidada em cada chamada pelo ID configurado, verificação de e-mail e assinatura vinculada ao hash da senha. Remover o ID da configuração ou trocar a senha revoga o acesso.
- Tokens internos não autenticam nas rotas das clínicas; tokens de clínicas não autenticam no painel interno.
- Respostas do painel selecionam apenas dados de contratação e responsável. Não retornam hashes de senha, tokens de convite ou credenciais de integrações.
- Criação/renovação são transacionais e auditadas com o ID da pessoa operadora. Convites também geram registro de tentativa na auditoria.
- Hash SHA-256 do convite no banco, geração aleatória com 32 bytes; ativação consome o token e define a senha com bcrypt dentro da mesma transação.
- Login e operações de convite têm limites de requisições. Rotas novas estão no manifesto de autorização.

## Validação

Comandos usuais:

```powershell
npm.cmd run typecheck
npx.cmd tsc -p tsconfig.server.json --noEmit
npx.cmd tsx --test server/routes/platform.test.ts server/routes/auth-security.test.ts server/services/session-security.test.ts
npx.cmd vitest run --config vitest.platform.config.ts
npm.cmd run build
```

Testes cobrem isolamento entre sessões, revogação de autorização, login interno, tokens inválidos/expirados/usados, ativação, validação de entrada, duplicidade de e-mail e proteção de assinaturas automáticas. Os testes de rotas usam substitutos do banco; não confirmam a configuração real da VPS nem entrega de e-mail em produção. Fazer uma contratação de homologação antes de usar com um cliente real.

## Mensagem para o WhatsApp

> Olá, [nome]! Pagamento confirmado e sua clínica já está preparada na SellClin.
>
> Clínica: [clínica]
> Plano: [plano]
> Mensalidade: R$ [valor]
> Próximo vencimento: [data]
> E-mail de acesso: [e-mail]
>
> Enviamos um e-mail para você criar sua senha e ativar seu acesso. O convite vale por 24 horas. Se não encontrar, confira o spam ou nos avise para reenviarmos.
>
> Vamos combinar a implantação para ajudar sua equipe a começar!

O painel não envia essa mensagem pelo WhatsApp automaticamente.

## Ficha, vencimentos e pagamentos

- Filtros: todas, vencendo em sete dias, validade vencida e suspensas. A pesquisa por clínica/e-mail limita também os totais dos filtros.
- Os filtros consideram a validade própria da contratação, não uma confirmação de dívida bancária. Unidades podem herdar cobertura de outra assinatura Pro/Enterprise ativa do proprietário; a lista informa essa cobertura e não apresenta a unidade como bloqueada só por sua data própria ter passado.
- A ficha permite contato financeiro separado do e-mail de login, valor em centavos por período, implantação (não iniciada, agendada, em andamento, concluída) e observações internas. Salvar essa ficha não altera credenciais.
- Pagamentos são recebimentos manuais da SellClin e ficam separados da tabela de pagamentos dos pacientes. Informe valor positivo, data, forma, referência opcional e fim do novo período. Não é uma confirmação automática de Pix nem emissão fiscal.
- O registro financeiro e a renovação do plano são uma transação única. O novo fim deve ser posterior ao atual. O servidor usa uma chave única por solicitação, verifica reenvios e serializa as alterações da assinatura para evitar duplicidade.
- Não há edição ou exclusão de recibos nesta versão. Erros de lançamento exigem um fluxo de correção/estorno a ser desenvolvido; nunca remover registros diretamente para esconder uma movimentação.
- Pagamentos e histórico têm paginação de vinte registros. O histórico registra responsável e mudanças de plano, validade, ficha, convites e acesso. Registros antigos continuam em “Registros técnicos anteriores”.
- O resumo de WhatsApp é um texto para copiar e revisar. Usa valor da ficha, plano, período, validade e e-mail de acesso; não inclui observações internas ou tokens.

## Suspensão e reativação

- Suspender exige motivo e desativa a clínica usando `empresas.is_active`, preservando seus dados. As verificações de sessão reconstruídas do banco retiram a clínica do conjunto permitido aos seus usuários, mesmo com JWT anterior.
- Uma unidade suspensa não volta a ficar acessível por herdar plano de outra clínica. Uma clínica suspensa também não pode fornecer cobertura compartilhada para as outras unidades.
- Reativar não altera a data nem registra pagamento; um plano vencido continua vencido. Registrar pagamento em clínica suspensa também não a reativa automaticamente.
- Não é permitido suspender por esse painel uma clínica de proprietário autorizado como operador interno SellClin.
- Isso controla acesso e cobertura do plano. Não equivale a cancelar contratos/cobranças junto ao provedor, nem promete interromper recebimento de webhooks externos ou apagar dados.

## Homologação local desta ampliação

Além dos testes de interface e de serviços, foi exercitado o fluxo real no banco local: ficha, pagamento+renovação, repetição idempotente, histórico, ativação, bloqueio da sessão após suspensão, reativação e preservação do vencimento. O ambiente local usa uma base isolada e não envia e-mails reais. As verificações não substituem aplicar o patch e homologar a configuração da VPS antes da publicação.
