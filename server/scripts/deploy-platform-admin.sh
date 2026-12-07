#!/usr/bin/env bash
# Execute no manager da VPS, a partir do checkout atualizado. Não usa db push.
set +x
set -euo pipefail
umask 077

EMAIL=${1:-crmsellclin@gmail.com}
SERVICE=sellclin_app
ROOT=$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)
cd "$ROOT"
PATCH=database/patches/20261203-platform-operations.sql
[[ -f "$PATCH" ]] || { echo 'Patch não encontrado. Atualize o checkout antes de continuar.' >&2; exit 1; }
command -v docker >/dev/null
[[ $(docker info --format '{{.Swarm.ControlAvailable}}') == true ]] || { echo 'Execute este script no manager do Docker Swarm.' >&2; exit 1; }
[[ $(docker info --format '{{.Swarm.Nodes}}') == 1 ]] || { echo 'Esta publicação usa imagem local e exige Swarm com um único nó. Para vários nós, publique a imagem em um registry.' >&2; exit 1; }
APP_ID=$(docker ps -q --filter "label=com.docker.swarm.service.name=$SERVICE" --filter status=running | head -n 1)
DB_ID=$(docker ps -q --filter label=com.docker.swarm.service.name=postgres_postgres --filter status=running | head -n 1)
[[ -n "$APP_ID" && -n "$DB_ID" ]] || { echo 'Aplicação ou serviço postgres_postgres não encontrado neste nó. Nenhuma alteração aplicada.' >&2; exit 1; }

echo '[1/7] Conferindo conta interna e envio de e-mail...'
ADMIN_IDS=$(docker exec -i "$APP_ID" node --input-type=module - "$EMAIL" <<'NODE'
import { PrismaClient } from '@prisma/client';
const db = new PrismaClient();
try {
  if (!process.env.RESEND_API_KEY?.trim()) throw new Error('Configure RESEND_API_KEY no serviço antes de publicar.');
  const account = await db.professional.findUnique({where:{email:process.argv[2].trim().toLowerCase()},select:{id:true,emailVerified:true,passwordHash:true}});
  if (!account?.emailVerified || !account.passwordHash) throw new Error('A conta interna precisa existir, ter e-mail verificado e uma senha definida.');
  const ids = (process.env.SELLCLIN_PLATFORM_ADMIN_IDS || '').split(',').map(s=>s.trim()).filter(s=>/^[1-9]\d*$/.test(s));
  process.stdout.write([...new Set([...ids,String(account.id)])].join(','));
} catch(error) {console.error(error.message);process.exitCode=1;}
finally {await db.$disconnect();}
NODE
)
[[ "$ADMIN_IDS" =~ ^[0-9]+(,[0-9]+)*$ ]] || { echo 'Não foi possível identificar a conta interna.' >&2; exit 1; }

STAMP=$(date -u +%Y%m%dT%H%M%SZ)
IMAGE="sellclin:admin-$STAMP"
ROLLBACK_IMAGE="sellclin:before-admin-$STAMP"
echo '[2/7] Compilando a nova imagem antes de alterar o banco...'
docker build -t "$IMAGE" .
docker tag "$(docker inspect "$APP_ID" --format '{{.Image}}')" "$ROLLBACK_IMAGE"

# A URI vai por um pipe privado para o pg_dump/psql do container PostgreSQL.
# As ferramentas conectam ao banco EXATO usado pela aplicação; não ao POSTGRES_DB padrão.
database_uri() {
  docker exec "$APP_ID" node -e '
    const u=new URL(process.env.DATABASE_URL);
    if(!["postgres:","postgresql:"].includes(u.protocol))throw new Error("Banco PostgreSQL não configurado");
    const mode=u.searchParams.get("sslmode");u.search="";if(mode)u.searchParams.set("sslmode",mode);
    process.stdout.write(u.toString()+"\n");'
}

echo '[3/7] Fazendo backup do banco da aplicação...'
mkdir -p backups
BACKUP="$ROOT/backups/sellclin-before-admin-$STAMP.dump"
database_uri | docker exec -i "$DB_ID" sh -c 'IFS= read -r db_uri || exit 1; [ -n "$db_uri" ] || exit 1; exec pg_dump --dbname="$db_uri" --format=custom' > "$BACKUP"
[[ -s "$BACKUP" ]] || { echo 'Backup vazio. Publicação interrompida.' >&2; exit 1; }
docker exec -i "$DB_ID" pg_restore --list < "$BACKUP" > "$BACKUP.contents.txt"
echo "Backup gerado e catálogo validado: $BACKUP"
printf 'previous_image=%s\nnew_image=%s\ncommit=%s\nbackup=%s\n' "$ROLLBACK_IMAGE" "$IMAGE" "$(git rev-parse HEAD)" "$BACKUP" > "$BACKUP.release.txt"

echo '[4/7] Aplicando as tabelas da administração...'
{ database_uri; cat "$PATCH"; } | docker exec -i "$DB_ID" sh -c 'IFS= read -r db_uri || exit 1; [ -n "$db_uri" ] || exit 1; exec psql --dbname="$db_uri" -v ON_ERROR_STOP=1'

echo '[5/7] Atualizando o serviço e autorizando a conta interna...'
docker service update --resolve-image never --detach=false --force \
  --image "$IMAGE" \
  --env-add "SELLCLIN_PLATFORM_ADMIN_IDS=$ADMIN_IDS" \
  --env-add PUBLIC_APP_URL=https://sellclin.com \
  --env-add RUN_PRISMA_DB_PUSH=false \
  "$SERVICE"

echo '[6/7] Conferindo o serviço e a API...'
NEW_APP=$(docker ps -q --filter "label=com.docker.swarm.service.name=$SERVICE" --filter "ancestor=$IMAGE" --filter status=running | head -n 1)
[[ -n "$NEW_APP" ]] || { echo 'Container novo não encontrado. Consulte docker service ps sellclin_app.' >&2; exit 1; }
docker exec "$NEW_APP" node --input-type=module -e '
  const r=await fetch("http://127.0.0.1:4000/api/health");const b=await r.json();
  if(!r.ok||b?.data?.database!=="connected")process.exit(1);
  console.log("API respondeu e banco está conectado.");'
docker exec "$NEW_APP" node --input-type=module -e '
  import {PrismaClient} from "@prisma/client";const db=new PrismaClient();
  try {await db.platformPayment.count();await db.platformContractEvent.count();await db.platformClientProfile.count();console.log("Tabelas da administração acessíveis.");}
  finally {await db.$disconnect();}'

echo '[7/7] Publicação concluída. Ainda falta homologar o fluxo com uma clínica de teste.'
echo 'Painel: https://sellclin.com/sellclin-admin'
echo "Conta interna: $EMAIL (use a senha de produção, não a senha local de testes)."
echo "Backup: $BACKUP"
echo "Imagem anterior preservada: $ROLLBACK_IMAGE"
echo 'Confira envio do convite, criação de senha e entrada antes de cadastrar um cliente real.'
