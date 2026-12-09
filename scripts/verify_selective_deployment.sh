#!/usr/bin/env bash
set -euo pipefail

# 격리된 Compose 프로젝트에서 실제 컨테이너 ID와 시작 시각을 비교한다.
root=$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")/.." && pwd)
tmp=$(mktemp -d)
cd "$tmp"
export COMPOSE_PROJECT_NAME="msm2-selective-${tmp##*.}"
COMPOSE_PROJECT_NAME=${COMPOSE_PROJECT_NAME,,}
first="$COMPOSE_PROJECT_NAME:first"
second="$COMPOSE_PROJECT_NAME:second"
export WEB_IMAGE="$first" BOT_IMAGE="$first" MIGRATE_IMAGE="$first" BASE_TEST_IMAGE="$first"
cleanup() {
    docker compose down --volumes >/dev/null 2>&1 || true
    docker image rm "$first" "$second" >/dev/null 2>&1 || true
    rm -rf -- "$tmp"
}
trap cleanup EXIT
cat > compose.yml <<'YAML'
x-service: &service
    command: ['sleep', 'infinity']
services:
    postgres:
        <<: *service
        image: ${BASE_TEST_IMAGE}
    migrate:
        image: ${MIGRATE_IMAGE}
        command: ['sh', '-c', 'exit ${MIGRATE_EXIT:-0}']
        depends_on: [postgres]
    web:
        <<: *service
        image: ${WEB_IMAGE}
        depends_on:
            migrate:
                condition: service_completed_successfully
    bot:
        <<: *service
        image: ${BOT_IMAGE}
        depends_on: [web]
YAML
base=$(sed -n 's/^ARG NODE_IMAGE=//p' "$root/Dockerfile")
for version in first second; do
    printf 'FROM %s\nLABEL io.monkeybot.test-version="%s"\n' "$base" "$version" |
        docker build --quiet --tag "$COMPOSE_PROJECT_NAME:$version" - >/dev/null
done
apply() {
    bash "$root/deploy/apply-app.sh" "$MIGRATE_IMAGE"
}
snapshot() {
    local id
    id=$(docker compose ps --all --quiet "$1")
    docker inspect --format '{{.Id}} {{.State.StartedAt}}' "$id"
}
apply
pg=$(snapshot postgres)
web=$(snapshot web)
bot=$(snapshot bot)
migration=$(snapshot migrate)
export WEB_IMAGE="$second"
apply
[[ "$(snapshot web)" != "$web" && "$(snapshot bot)" == "$bot" && "$(snapshot migrate)" == "$migration" ]]
web=$(snapshot web)
export BOT_IMAGE="$second"
apply
[[ "$(snapshot web)" == "$web" && "$(snapshot bot)" != "$bot" && "$(snapshot migrate)" == "$migration" ]]
bot=$(snapshot bot)
export MIGRATE_IMAGE="$second" MIGRATE_EXIT=7 WEB_IMAGE="$first"
if apply; then exit 1; fi
[[ "$(snapshot web)" == "$web" && "$(snapshot bot)" == "$bot" ]]
export MIGRATE_EXIT=0 WEB_IMAGE="$second"
apply
[[ "$(snapshot migrate)" != "$migration" && "$(snapshot web)" == "$web" && "$(snapshot bot)" == "$bot" ]]
migration=$(snapshot migrate)
apply
[[ "$(snapshot migrate)" == "$migration" && "$(snapshot web)" == "$web" && "$(snapshot bot)" == "$bot" && "$(snapshot postgres)" == "$pg" ]]
export WEB_IMAGE="$first" BOT_IMAGE="$first" MIGRATE_IMAGE="$first"
apply
[[ "$(snapshot migrate)" != "$migration" && "$(snapshot web)" != "$web" && "$(snapshot bot)" != "$bot" && "$(snapshot postgres)" == "$pg" ]]
printf '웹 단독·봇 단독·공통 변경·마이그레이션 실패와 재시도·동일 릴리스의 컨테이너 검증 통과\n'
