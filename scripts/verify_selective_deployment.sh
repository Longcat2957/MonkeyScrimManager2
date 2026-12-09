#!/usr/bin/env bash
set -euo pipefail

# 격리된 Compose 프로젝트에서 서비스별 선택 배포와 웹 blue-green 무중단 전환을 검증한다.
# 운영과 같은 Caddy 이미지·application.caddy·apply-app.sh·web-switch.sh를 사용하고,
# 웹은 이미지별 버전을 응답하며 SIGTERM에 graceful하게 종료하는 테스트 서버로 대신한다.
root=$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")/.." && pwd)
tmp=$(mktemp -d)
cd "$tmp"
export COMPOSE_PROJECT_NAME="msm2-selective-${tmp##*.}"
COMPOSE_PROJECT_NAME=${COMPOSE_PROJECT_NAME,,}
caddy_image=$(sed -n 's/^ *image: \(caddy:.*\)$/\1/p' "$root/deploy/compose.yml")
versions=(v1 v2 v3 bad)
cleanup() {
    docker compose --profile web-blue --profile web-green down --volumes --remove-orphans > /dev/null 2>&1 || true
    for version in "${versions[@]}"; do docker image rm "$COMPOSE_PROJECT_NAME:$version" > /dev/null 2>&1 || true; done
    rm -rf -- "$tmp"
}
trap cleanup EXIT

mkdir context caddy
cat > context/server.mjs <<'JS'
import { readFileSync } from 'node:fs';
import { createServer } from 'node:http';

const version = readFileSync('/version', 'utf8');
// /slow는 구 색상 종료 시점에 진행 중인 긴 요청(업로드 등)을 흉내 낸다.
const server = createServer((request, response) => {
    if (request.url === '/slow') setTimeout(() => response.end(version), 6000);
    else response.end(version);
});
server.listen(3000);
// adapter-node처럼 새 연결을 거절하고 진행 중 요청을 마친 뒤 종료한다.
process.once('SIGTERM', () => {
    server.closeIdleConnections();
    server.close(() => process.exit(0));
});
JS
cat > context/health.mjs <<'JS'
import { existsSync } from 'node:fs';

if (existsSync('/unhealthy')) process.exit(1);
const response = await fetch('http://127.0.0.1:3000/', { signal: AbortSignal.timeout(1000) }).catch(() => null);
process.exit(response?.ok ? 0 : 1);
JS
cat > context/Dockerfile <<'DOCKERFILE'
ARG BASE
FROM ${BASE}
ARG VERSION
COPY server.mjs health.mjs /
RUN printf '%s\n' "$VERSION" > /version && if [ "$VERSION" = bad ]; then touch /unhealthy; fi
DOCKERFILE
base=$(sed -n 's/^ARG NODE_IMAGE=//p' "$root/Dockerfile")
for version in "${versions[@]}"; do
    docker build --quiet --build-arg "BASE=$base" --build-arg "VERSION=$version" \
        --tag "$COMPOSE_PROJECT_NAME:$version" context > /dev/null
done
image() {
    printf '%s:%s\n' "$COMPOSE_PROJECT_NAME" "$1"
}

# 운영의 compose.yml·compose.app.yml 구조를 따른다. base.yml은 공통, legacy.yml은 blue-green 이전의 단일 web이다.
cat > base.yml <<YAML
x-service: &service
    command: ['sleep', 'infinity']
    stop_grace_period: 1s
services:
    postgres:
        <<: *service
        image: \${BASE_TEST_IMAGE}
    migrate:
        image: \${MIGRATE_IMAGE}
        command: ['sh', '-c', 'exit \${MIGRATE_EXIT:-0}']
        depends_on: [postgres]
    bot:
        <<: *service
        image: \${BOT_IMAGE}
        depends_on: [caddy]
    caddy:
        image: $caddy_image
        volumes:
            - ./caddy:/etc/caddy:ro
        stop_grace_period: 1s
YAML
web_service='
        command: ["node", "/server.mjs"]
        stop_grace_period: 20s
        healthcheck:
            test: ["CMD", "node", "/health.mjs"]
            interval: 1s
            timeout: 2s
            retries: 2'
cat > legacy.yml <<YAML
services:
    web:
        image: \${LEGACY_WEB_IMAGE}$web_service
YAML
cat > app.yml <<YAML
services:
    web-blue:
        image: \${MSM2_WEB_BLUE_IMAGE:?}
        profiles: [web-blue]$web_service
    web-green:
        image: \${MSM2_WEB_GREEN_IMAGE:?}
        profiles: [web-green]$web_service
YAML
printf 'http://:3000 {\n    import application.caddy\n}\n' > caddy/Caddyfile
cp "$root/deploy/caddy/application.caddy" caddy/

# 운영 Compose 구성(의존성 순환·병합)과 Caddyfile이 유효한지 먼저 확인한다.
mkdir env
for name in postgres web bot migration grafana; do : > "env/$name.env"; done
MSM2_ENV_DIR="$tmp/env" MSM2_WEB_BLUE_IMAGE=blue MSM2_WEB_GREEN_IMAGE=green MSM2_BOT_IMAGE=bot \
    MSM2_MIGRATE_IMAGE=migrate COMPOSE_PROJECT_NAME=monkeybot docker compose --env-file /dev/null \
    -f "$root/deploy/compose.yml" -f "$root/deploy/compose.app.yml" config --quiet
mkdir repo-caddy
cp -a "$root/deploy/caddy/." repo-caddy/
printf 'web-blue\n' > repo-caddy/web-active
docker run --rm -e MSM2_CADDY_HANDLER=application.caddy -v "$tmp/repo-caddy:/etc/caddy:ro" "$caddy_image" \
    caddy validate --config /etc/caddy/Caddyfile --adapter caddyfile > /dev/null 2>&1

export BASE_TEST_IMAGE BOT_IMAGE MIGRATE_IMAGE WEB_IMAGE LEGACY_WEB_IMAGE
BASE_TEST_IMAGE=$(image v1)
BOT_IMAGE=$(image v1)
MIGRATE_IMAGE=$(image v1)
LEGACY_WEB_IMAGE=$(image v1)

env_value() {
    sed -n "s/^$1=//p" .env | tail -n 1
}
web_state() {
    grep -E '^(MSM2_WEB_ACTIVE|COMPOSE_PROFILES|MSM2_WEB_BLUE_IMAGE|MSM2_WEB_GREEN_IMAGE)=' .env | sort
}
snapshot() {
    local id
    id=$(docker ps --all --quiet --filter "label=com.docker.compose.project=$COMPOSE_PROJECT_NAME" \
        --filter "label=com.docker.compose.service=$1")
    [[ -n "$id" ]] || return 0
    docker inspect --format '{{.Id}} {{.State.StartedAt}} {{.State.Running}}' "$id"
}
respond() {
    docker compose exec -T caddy wget -q -O - -T 5 http://127.0.0.1:3000/
}

# Caddy 내부에서 웹 전환 동안 요청을 순차로 계속 보내고 응답을 기록한다.
start_load() {
    docker compose exec -T caddy rm -f /tmp/stop-load
    : > load.log
    docker compose exec -T caddy sh -c \
        'while [ ! -e /tmp/stop-load ]; do wget -q -O - -T 5 http://127.0.0.1:3000/ 2>/tmp/load-error || echo "FAIL $(cat /tmp/load-error | tr " " _)"; done' \
        > load.log &
    load_pid=$!
    until [[ -s load.log ]]; do sleep 0.1; done
}
# 실패 응답이 없고, 새 버전의 첫 응답 이후 구 버전 응답이 없어야 한다.
stop_load() {
    docker compose exec -T caddy touch /tmp/stop-load
    wait "$load_pid"
    python3 - load.log "$1" "$2" <<'PY'
import sys
lines = open(sys.argv[1]).read().split('\n')
responses = [line.split(' ', 1)[0] for line in lines if line]
old, new = sys.argv[2:]
failures = [i for i, response in enumerate(responses) if response == 'FAIL']
for i in failures:
    print('실패 응답 앞뒤:', responses[max(0, i - 3):i], [line for line in lines if line][i], responses[i + 1:i + 4], file=sys.stderr)
assert responses and not failures, f'실패 응답 {len(failures)}건'
assert set(responses) <= {old, new}, f'예상하지 못한 응답: {set(responses)}'
assert responses[-1] == new, f'마지막 응답 {responses[-1]}'
if new != old:
    assert old not in responses[responses.index(new):], '전환 후 구 버전 응답'
print(f'요청 {len(responses)}건 실패 0: {old} → {new}')
PY
}

# deploy.sh의 .env 갱신·Caddy 갱신·apply-app.sh 순서를 따른다.
# 인자를 주면 Caddy reload와 웹 전환 동안 요청을 검증한다.
apply() {
    local status=0
    python3 - "$WEB_IMAGE" <<'PY'
import pathlib, sys
path = pathlib.Path('.env')
lines = path.read_text().splitlines()
values = dict(line.split('=', 1) for line in lines if '=' in line)
colors = [key for key in ('MSM2_WEB_BLUE_IMAGE', 'MSM2_WEB_GREEN_IMAGE') if not values.get(key)]
lines = [line for line in lines if line.split('=', 1)[0] not in {'COMPOSE_FILE', *colors}]
lines += ['COMPOSE_FILE=base.yml:app.yml'] + [key + '=' + sys.argv[1] for key in colors]
path.write_text('\n'.join(lines) + '\n')
PY
    docker compose config --quiet
    bash "$root/deploy/web-switch.sh" --sync
    if [[ $# -gt 0 ]]; then start_load; fi
    docker compose up -d --no-deps --wait --wait-timeout 60 caddy
    docker compose exec -T caddy caddy reload --config /etc/caddy/Caddyfile --adapter caddyfile 2> /dev/null
    bash "$root/deploy/apply-app.sh" "$MIGRATE_IMAGE" "$WEB_IMAGE" || status=$?
    # 실패를 기대하는 `if apply` 안에서도 요청 검증 실패는 숨기지 않고 즉시 종료한다.
    if [[ $# -gt 0 ]]; then stop_load "$@" || exit 1; fi
    return "$status"
}

# 1. blue-green 이전 상태: 단일 web 서비스와 그 컨테이너 이름을 대상으로 하는 Caddy.
printf 'COMPOSE_FILE=base.yml:legacy.yml\nMSM2_WEB_ACTIVE=\nMSM2_WEB_BLUE_IMAGE=\nMSM2_WEB_GREEN_IMAGE=\n' > .env
docker compose up -d --wait --wait-timeout 60 postgres web
bash "$root/deploy/web-switch.sh" --sync
[[ "$(cat caddy/web-active)" == "$COMPOSE_PROJECT_NAME-web-1" ]]
docker compose up -d --no-deps --wait --wait-timeout 60 caddy
[[ "$(respond)" == v1 ]]

# 2. 최초 전환: 기존 web → web-blue, 기존 컨테이너 삭제.
WEB_IMAGE=$(image v2)
apply v1 v2
[[ "$(env_value MSM2_WEB_ACTIVE)" == blue && "$(env_value COMPOSE_PROFILES)" == web-blue ]]
[[ "$(cat caddy/web-active)" == web-blue ]]
[[ -z "$(snapshot web)" ]]
pg=$(snapshot postgres)
blue=$(snapshot web-blue)
bot=$(snapshot bot)
migration=$(snapshot migrate)

# 3. 같은 릴리스 재실행: 모든 컨테이너 유지. 설정이 같은 Caddy reload도 연결을 끊지 않는다.
apply v2 v2
[[ "$(snapshot web-blue)" == "$blue" && "$(snapshot bot)" == "$bot" && "$(snapshot migrate)" == "$migration" ]]
[[ "$(snapshot postgres)" == "$pg" ]]

# 4. 봇만 변경: 웹 유지.
BOT_IMAGE=$(image v2)
apply
[[ "$(snapshot web-blue)" == "$blue" && "$(snapshot bot)" != "$bot" && "$(snapshot migrate)" == "$migration" ]]
bot=$(snapshot bot)

# 5. 웹 변경: web-green으로 무중단 전환, 구 색상은 정지하되 보존하고 직전 이미지를 기록.
#    전환 전에 시작한 긴 요청은 구 색상 종료를 기다려 구 버전으로 끝나야 한다.
docker compose exec -T caddy wget -q -O - -T 30 http://127.0.0.1:3000/slow > slow.log &
slow_pid=$!
WEB_IMAGE=$(image v3)
apply v2 v3
wait "$slow_pid"
[[ "$(cat slow.log)" == v2 ]]
[[ "$(env_value MSM2_WEB_ACTIVE)" == green && "$(env_value MSM2_WEB_BLUE_IMAGE)" == "$(image v2)" ]]
[[ "$(snapshot web-blue)" == *' false' && "$(snapshot bot)" == "$bot" ]]
green=$(snapshot web-green)

# 6. 새 웹 healthcheck 실패: 활성 색상·.env·Caddy 대상 유지, 요청 실패 없음.
state_before=$(web_state)
WEB_IMAGE=$(image bad)
if apply v3 v3; then exit 1; fi
[[ "$(web_state)" == "$state_before" && "$(snapshot web-green)" == "$green" ]]
[[ "$(snapshot web-blue)" == *' false' ]]
[[ "$(cat caddy/web-active)" == web-green ]]

# 7. 롤백: 대기 색상에 기록된 직전 이미지로 무중단 전환.
start_load
bash "$root/deploy/web-switch.sh" --rollback
stop_load v3 v2
[[ "$(env_value MSM2_WEB_ACTIVE)" == blue && "$(snapshot web-green)" == *' false' ]]
WEB_IMAGE=$(image v2)

# 8. 전환 중단 복구: Caddy 대상만 다른 색상으로 바뀐 채 끝났어도 다음 배포가 .env 기준으로 되돌린다.
printf 'web-green\n' > caddy/web-active
blue=$(snapshot web-blue)
apply
[[ "$(cat caddy/web-active)" == web-blue ]]
[[ "$(respond)" == v2 && "$(snapshot web-blue)" == "$blue" ]]

# 9. migration 실패: 웹·봇 유지.
MIGRATE_IMAGE=$(image v2)
WEB_IMAGE=$(image v3)
export MIGRATE_EXIT=7
if apply; then exit 1; fi
[[ "$(snapshot web-blue)" == "$blue" && "$(snapshot bot)" == "$bot" && "$(env_value MSM2_WEB_ACTIVE)" == blue ]]

# 10. migration 재시도: migration만 교체.
MIGRATE_EXIT=0
WEB_IMAGE=$(image v2)
apply
[[ "$(snapshot migrate)" != "$migration" && "$(snapshot web-blue)" == "$blue" && "$(snapshot bot)" == "$bot" ]]
migration=$(snapshot migrate)

# 11. 공통 변경: 세 서비스 모두 교체, DB 유지.
WEB_IMAGE=$(image v1)
BOT_IMAGE=$(image v1)
MIGRATE_IMAGE=$(image v1)
apply v2 v1
[[ "$(snapshot migrate)" != "$migration" && "$(snapshot bot)" != "$bot" && "$(snapshot postgres)" == "$pg" ]]
[[ "$(env_value MSM2_WEB_ACTIVE)" == green ]]
printf '최초 전환·웹 무중단 전환·진행 중 요청 유지·실패 시 유지·롤백·중단 복구·봇 단독·공통 변경·마이그레이션 실패와 재시도·동일 릴리스 검증 통과\n'
