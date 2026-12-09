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
const client = '/app/apps/web/build/client';
const server = createServer((request, response) => {
    // 실제 웹처럼 자기 빌드의 해시 자산만 가진다.
    if (request.url.startsWith('/_app/immutable/')) {
        try {
            response.end(readFileSync(client + request.url));
        } catch {
            response.statusCode = 404;
            response.end();
        }
    } else if (request.url === '/page') {
        response.end('<script src="/_app/immutable/' + version.trim() + '.js"></script>');
    } else if (request.url === '/slow') {
        // 구 색상 종료 시점에 진행 중인 긴 요청(업로드 등)을 흉내 낸다.
        setTimeout(() => response.end(version), 6000);
    } else response.end(version);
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
RUN printf '%s\n' "$VERSION" > /version && if [ "$VERSION" = bad ]; then touch /unhealthy; fi && \
    mkdir -p /app/apps/web/build/client/_app/immutable && \
    printf '%s\n' "$VERSION" > "/app/apps/web/build/client/_app/immutable/$VERSION.js"
DOCKERFILE
base=$(sed -n 's/^ARG NODE_IMAGE=//p' "$root/Dockerfile")
for version in "${versions[@]}"; do
    docker build --quiet --build-arg "BASE=$base" --build-arg "VERSION=$version" \
        --tag "$COMPOSE_PROJECT_NAME:$version" context > /dev/null
done
image() {
    printf '%s:%s\n' "$COMPOSE_PROJECT_NAME" "$1"
}

# 운영의 compose.yml·compose.app.yml 구조를 따른다.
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
        environment:
            MSM2_CADDY_HANDLER: application.caddy
        volumes:
            - ./caddy:/etc/caddy:ro
        stop_grace_period: 1s
YAML
# 운영 web처럼 raw env 파일과 의존성을 가져 Compose의 재생성 판단을 같은 조건에서 검증한다.
web_service='
        command: ["node", "/server.mjs"]
        env_file:
            - path: ./web.env
              format: raw
        depends_on:
            postgres:
                condition: service_started
            migrate:
                condition: service_completed_successfully
        stop_grace_period: 20s
        healthcheck:
            test: ["CMD", "node", "/health.mjs"]
            interval: 1s
            timeout: 2s
            retries: 2'
cat > app.yml <<YAML
services:
    web-blue:
        image: \${MSM2_WEB_BLUE_IMAGE:?}
        profiles: [web-blue]$web_service
    web-green:
        image: \${MSM2_WEB_GREEN_IMAGE:?}
        profiles: [web-green]$web_service
YAML
: > web.env
# 공개 사이트의 핸들러도 같은 설정으로 검사하되 격리된 HTTP 포트를 사용한다.
sed 's|^monkeybot\.lol {|http://monkeybot.lol:8080 {|' "$root/deploy/caddy/Caddyfile" > caddy/Caddyfile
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

export BASE_TEST_IMAGE BOT_IMAGE MIGRATE_IMAGE WEB_IMAGE
BASE_TEST_IMAGE=$(image v1)
BOT_IMAGE=$(image v1)
MIGRATE_IMAGE=$(image v1)

env_value() {
    sed -n "s/^$1=//p" .env | tail -n 1
}
web_state() {
    grep -E '^(MSM2_WEB_ACTIVE|COMPOSE_PROFILES|MSM2_WEB_BLUE_IMAGE|MSM2_WEB_GREEN_IMAGE|MSM2_WEB_ROLLBACK_IMAGE)=' .env | sort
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
# 해시 자산 응답 본문. 없으면 실패한다.
asset() {
    docker compose exec -T caddy wget -q -O - -T 5 "http://127.0.0.1:3000/_app/immutable/$1.js"
}
web_health() {
    docker inspect --format '{{.State.Health.Status}}' "$(docker compose --profile "web-$1" ps --quiet "web-$1")"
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

# 1. 첫 배포: 활성 색상이 없으면 web-blue로 시작한다.
printf 'COMPOSE_FILE=base.yml:app.yml\nMSM2_WEB_ACTIVE=\nMSM2_WEB_BLUE_IMAGE=\nMSM2_WEB_GREEN_IMAGE=\n' > .env
WEB_IMAGE=$(image v2)
mkdir .env.next
if apply; then exit 1; fi
rmdir .env.next
pending_response=$(docker compose exec -T caddy wget -S -O /dev/null --header 'Host: monkeybot.lol' \
    http://127.0.0.1:8080/page 2>&1 || true)
[[ "$pending_response" == *'503 Service Unavailable'* ]]
apply
[[ "$(env_value MSM2_WEB_ACTIVE)" == blue && "$(env_value COMPOSE_PROFILES)" == web-blue ]]
[[ "$(cat caddy/web-active)" == web-blue && "$(respond)" == v2 ]]
pg=$(snapshot postgres)
blue=$(snapshot web-blue)
bot=$(snapshot bot)
migration=$(snapshot migrate)

# 2. 같은 릴리스 재실행: 모든 컨테이너 유지. 설정이 같은 Caddy reload도 연결을 끊지 않는다.
apply v2 v2
[[ "$(snapshot web-blue)" == "$blue" && "$(snapshot bot)" == "$bot" && "$(snapshot migrate)" == "$migration" ]]
[[ "$(snapshot postgres)" == "$pg" ]]

# 3. 봇만 변경: 웹 유지.
BOT_IMAGE=$(image v2)
apply
[[ "$(snapshot web-blue)" == "$blue" && "$(snapshot bot)" != "$bot" && "$(snapshot migrate)" == "$migration" ]]
bot=$(snapshot bot)

# 4. 웹 변경: web-green으로 무중단 전환, 구 색상은 정지하되 보존하고 직전 이미지를 기록.
#    전환 전에 시작한 긴 요청은 구 색상 종료를 기다려 구 버전으로 끝나야 한다.
#    전환 직전에 받은 HTML이 요청하는 직전 릴리스의 해시 자산도 계속 제공한다.
docker compose exec -T caddy wget -q -O - -T 30 http://127.0.0.1:3000/slow > slow.log &
slow_pid=$!
#    진행 출력이 꺼진 환경(COMPOSE_PROGRESS=quiet)에서도 이미지 변경을 건너뛰지 않는다.
WEB_IMAGE=$(image v3)
COMPOSE_PROGRESS=quiet apply v2 v3
wait "$slow_pid"
[[ "$(cat slow.log)" == v2 ]]
[[ "$(env_value MSM2_WEB_ACTIVE)" == green && "$(env_value MSM2_WEB_ROLLBACK_IMAGE)" == "$(image v2)" ]]
[[ "$(snapshot web-blue)" == *' false' && "$(snapshot bot)" == "$bot" ]]
[[ "$(asset v2)" == v2 && "$(asset v3)" == v3 ]]
headers=$(docker compose exec -T caddy wget -S -q -O /dev/null http://127.0.0.1:3000/_app/immutable/v2.js 2>&1)
[[ "${headers,,}" == *'cache-control: public, max-age=31536000, immutable'* ]]
green=$(snapshot web-green)

# 구 배포의 색상별 사본과 .env에서 같은 웹 이미지로 업그레이드한다.
mv caddy/web-assets/web-blue/current caddy/web-assets/blue
mv caddy/web-assets/web-green/current caddy/web-assets/green
rm -rf -- caddy/web-assets/web-blue caddy/web-assets/web-green
sed -i '/^MSM2_WEB_ROLLBACK_IMAGE=/d' .env
apply
[[ "$(snapshot web-green)" == "$green" && "$(env_value MSM2_WEB_ROLLBACK_IMAGE)" == "$(image v2)" ]]
[[ "$(asset v2)" == v2 && "$(asset v3)" == v3 ]]

# 5. 새 웹 healthcheck 실패: 활성 색상·.env·Caddy 대상 유지, 요청 실패 없음.
state_before=$(web_state)
WEB_IMAGE=$(image bad)
if apply v3 v3; then exit 1; fi
[[ "$(web_state)" == "$state_before" && "$(snapshot web-green)" == "$green" ]]
[[ "$(snapshot web-blue)" == *' false' ]]
[[ "$(cat caddy/web-active)" == web-green ]]

# 6. 롤백: 직전 이미지로 무중단 전환. 롤백 직전 릴리스의 자산도 남고 롤백 대상은 그 릴리스가 된다.
start_load
bash "$root/deploy/web-switch.sh" --rollback
stop_load v3 v2
[[ "$(env_value MSM2_WEB_ACTIVE)" == blue && "$(snapshot web-green)" == *' false' ]]
[[ "$(asset v3)" == v3 && "$(asset v2)" == v2 && "$(env_value MSM2_WEB_ROLLBACK_IMAGE)" == "$(image v3)" ]]
WEB_IMAGE=$(image v2)
blue=$(snapshot web-blue)

# 6-1. 후보 자산 준비 후 커밋(.env 기록) 실패: 트래픽·롤백 대상·직전 자산을 유지하고 후보 자산을 노출하지 않는다.
state_before=$(web_state)
mkdir .env.next
WEB_IMAGE=$(image v1)
# 저장 시점의 실제 공개 HTML을 받아, 실패 후에도 그 HTML의 JS를 읽을 수 있는지 검사한다.
python3() {
    if [[ ${2:-} == MSM2_WEB_*_IMAGE=* ]]; then
        docker compose exec -T caddy wget -qO- --header 'Host: monkeybot.lol' \
            http://127.0.0.1:8080/page < /dev/null > commit-page.html
    fi
    command python3 "$@"
}
export -f python3
if apply v2 v2; then exit 1; fi
unset -f python3
rmdir .env.next
[[ "$(cat commit-page.html)" == '<script src="/_app/immutable/v2.js"></script>' ]]
[[ "$(docker compose exec -T caddy wget -qO- --header 'Host: monkeybot.lol' \
    http://127.0.0.1:8080/_app/immutable/v2.js)" == v2 ]]
[[ "$(web_state)" == "$state_before" && "$(respond)" == v2 && "$(snapshot web-blue)" == "$blue" ]]
[[ "$(asset v3)" == v3 && "$(asset v2)" == v2 ]]
if asset v1 > /dev/null 2>&1; then exit 1; fi
WEB_IMAGE=$(image v2)

# 7. 커밋 후 구 색상 정지 전에 중단된 상태: 같은 릴리스 재배포가 남은 비활성 색상을 정지한다.
docker compose --profile web-green start web-green > /dev/null 2>&1
[[ "$(snapshot web-green)" == *' true' ]]
apply
[[ "$(snapshot web-green)" == *' false' && "$(snapshot web-blue)" == "$blue" ]]

# 8. 전환 중단 복구: Caddy 대상만 다른 색상으로 바뀐 채 끝났어도 다음 배포가 .env 기준으로 되돌린다.
printf 'web-green\n' > caddy/web-active
apply
[[ "$(cat caddy/web-active)" == web-blue ]]
[[ "$(respond)" == v2 && "$(snapshot web-blue)" == "$blue" ]]

# 9. 활성 웹 unhealthy: 같은 릴리스라도 건너뛰지 않고 새 색상으로 교체한다.
docker compose --profile web-blue exec -T web-blue touch /unhealthy
until [[ "$(web_health blue)" == unhealthy ]]; do sleep 0.5; done
apply v2 v2
[[ "$(env_value MSM2_WEB_ACTIVE)" == green && "$(web_health green)" == healthy ]]
[[ "$(snapshot web-blue)" == *' false' ]]
#    같은 이미지 복구는 롤백 대상과 직전 자산을 보존한다.
[[ "$(env_value MSM2_WEB_ROLLBACK_IMAGE)" == "$(image v3)" && "$(asset v3)" == v3 ]]
green=$(snapshot web-green)

# 두 색상에 같은 이미지가 남은 구 current/previous 배치는 별도 롤백 digest를 그대로 사용한다.
mv caddy/web-assets/web-green/current caddy/web-assets/current
mv caddy/web-assets/web-green/previous caddy/web-assets/previous
rm -rf -- caddy/web-assets/web-blue caddy/web-assets/web-green
apply
[[ "$(snapshot web-green)" == "$green" && "$(asset v3)" == v3 && "$(env_value MSM2_WEB_ROLLBACK_IMAGE)" == "$(image v3)" ]]

# 10. migration 실패: 웹·봇 유지.
MIGRATE_IMAGE=$(image v2)
WEB_IMAGE=$(image v3)
export MIGRATE_EXIT=7
if apply; then exit 1; fi
[[ "$(snapshot web-green)" == "$green" && "$(snapshot bot)" == "$bot" && "$(env_value MSM2_WEB_ACTIVE)" == green ]]

# 11. migration 재시도: migration만 교체.
MIGRATE_EXIT=0
WEB_IMAGE=$(image v2)
apply
[[ "$(snapshot migrate)" != "$migration" && "$(snapshot web-green)" == "$green" && "$(snapshot bot)" == "$bot" ]]
migration=$(snapshot migrate)

# 12. 공통 변경: 세 서비스 모두 교체, DB 유지. 해시 자산은 현재·직전 릴리스만 남는다.
WEB_IMAGE=$(image v1)
BOT_IMAGE=$(image v1)
MIGRATE_IMAGE=$(image v1)
apply v2 v1
[[ "$(snapshot migrate)" != "$migration" && "$(snapshot bot)" != "$bot" && "$(snapshot postgres)" == "$pg" ]]
[[ "$(env_value MSM2_WEB_ACTIVE)" == blue && "$(asset v1)" == v1 && "$(asset v2)" == v2 ]]
if asset v3 > /dev/null 2>&1; then exit 1; fi

# 13. web.env만 변경: 같은 이미지라도 새 색상으로 무중단 교체한다.
printf 'TEST_SETTING=1\n' > web.env
apply v1 v1
[[ "$(env_value MSM2_WEB_ACTIVE)" == green && "$(snapshot web-blue)" == *' false' ]]
[[ "$(env_value MSM2_WEB_ROLLBACK_IMAGE)" == "$(image v2)" && "$(asset v2)" == v2 ]]
green=$(snapshot web-green)
apply
[[ "$(snapshot web-green)" == "$green" ]]

# 14. 상태 저장 뒤 Caddy 대상 교체가 실패해도 재시도와 이후 같은 이미지 교체에서 직전 JS를 보존한다.
mv() {
    if [[ "$1" == caddy/web-active.next && "$(cat "$1")" == web-blue ]]; then return 74; fi
    command mv "$@"
}
export -f mv
WEB_IMAGE=$(image v3)
if bash "$root/deploy/web-switch.sh" "$WEB_IMAGE"; then exit 1; fi
unset -f mv
[[ "$(env_value MSM2_WEB_ACTIVE)" == blue && "$(respond)" == v1 && "$(web_health blue)" == healthy ]]
apply
[[ "$(respond)" == v3 && "$(asset v1)" == v1 && "$(snapshot web-green)" == *' false' ]]
printf 'TEST_SETTING=2\n' > web.env
apply
[[ "$(env_value MSM2_WEB_ACTIVE)" == green && "$(asset v1)" == v1 && "$(asset v3)" == v3 ]]

# 15. 활성 컨테이너가 사라진 뒤 같은 이미지를 복구하고 실제로 직전 릴리스까지 롤백한다.
docker compose --profile web-green rm --stop --force web-green
apply
[[ "$(respond)" == v3 && "$(env_value MSM2_WEB_ROLLBACK_IMAGE)" == "$(image v1)" && "$(asset v1)" == v1 ]]
bash "$root/deploy/web-switch.sh" --rollback
[[ "$(respond)" == v1 && "$(asset v3)" == v3 ]]
printf '선택 배포·상태 이관·트래픽 전환·직전 자산 유지·실패와 재시도·롤백 검증 통과\n'
