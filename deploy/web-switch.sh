#!/usr/bin/env bash
set -euo pipefail

# 웹을 blue·green으로 교대 배포한다. 배포 디렉터리에서 실행하며 .env의 MSM2_WEB_ACTIVE가 유일한 기준이다.
# Caddy는 요청마다 caddy/web-active의 호스트 이름으로 전달하므로 전환에 reload가 필요 없다.
# reload는 수신 소켓을 교체하며 진행 중인 연결을 드물게 끊는다. 이 파일과 COMPOSE_PROFILES는 .env에서 파생한다.
#   web-switch.sh --sync      .env 기준으로 caddy/web-active를 생성한다.
#   web-switch.sh <이미지>     대기 색상에 이미지를 띄워 검증한 뒤 트래픽을 전환한다.
#   web-switch.sh --rollback  대기 색상에 기록된 직전 이미지로 같은 전환을 한다.
# deploy.sh 밖에서는 flock -n .deploy.lock bash web-switch.sh …로 실행한다.
mode=${1:?--sync, --rollback 또는 웹 이미지를 지정해 주세요}
test -f .env
# adapter-node 빌드의 해시 자산 위치와, Caddy가 색상별 사본을 읽는 위치다.
immutable_dir=/app/apps/web/build/client/_app/immutable
assets_dir=caddy/web-assets

env_value() {
    sed -n "s/^$1=//p" .env | tail -n 1
}

# KEY=VALUE 인자를 한 번의 원자적 교체로 .env에 기록한다.
set_env() {
    python3 - "$@" <<'PY'
import os, pathlib, sys
path = pathlib.Path('.env')
updates = dict(argument.split('=', 1) for argument in sys.argv[1:])
lines = [line for line in path.read_text().splitlines() if line.split('=', 1)[0] not in updates]
lines += [key + '=' + value for key, value in updates.items()]
temporary = path.with_name('.env.next')
temporary.write_text('\n'.join(lines) + '\n')
temporary.chmod(0o600)
os.replace(temporary, path)
PY
}

active=$(env_value MSM2_WEB_ACTIVE)
case "$active" in
    blue) idle=green ;;
    green) idle=blue ;;
    '') idle=blue ;;
    *)
        printf 'MSM2_WEB_ACTIVE 값이 올바르지 않습니다: %s\n' "$active" >&2
        exit 1
        ;;
esac

# 같은 디렉터리 안의 rename이므로 Caddy는 이전 또는 새 이름 중 하나만 읽는다.
write_target() {
    printf '%s\n' "$1" > caddy/web-active.next
    mv caddy/web-active.next caddy/web-active
}

sync_target() {
    write_target "web-${active:-blue}"
}

# --all이면 정지된 컨테이너도 찾는다.
container_of() {
    docker compose --profile "web-$1" ps --quiet "${@:2}" "web-$1"
}

# 색상 컨테이너의 해시 자산을 caddy/web-assets/<색상>에 복사한다.
# 두 색상 디렉터리의 합집합이 현재·직전 릴리스이며, 교체 중에 없는 파일은 Caddy가 활성 웹으로 넘긴다.
copy_assets() {
    local color=$1 container
    container=$(container_of "$color" --all)
    [[ -n "$container" ]] || return 0
    rm -rf -- "$assets_dir/$color.next"
    mkdir -p "$assets_dir/$color.next/_app"
    docker cp "$container:$immutable_dir" "$assets_dir/$color.next/_app/immutable" > /dev/null
    rm -rf -- "${assets_dir:?}/$color"
    mv "$assets_dir/$color.next" "$assets_dir/$color"
}

in_caddy() {
    docker compose exec -T caddy "$@"
}

case "$mode" in
    --sync)
        sync_target
        exit 0
        ;;
    --rollback)
        if [[ -z "$active" ]]; then
            printf '롤백할 이전 웹 색상이 없습니다.\n' >&2
            exit 1
        fi
        image=$(env_value "MSM2_WEB_${idle^^}_IMAGE")
        ;;
    *) image=$mode ;;
esac
test -n "$image"

# 활성 색상이 같은 이미지·설정으로 healthy하면 서비스별 선택 배포처럼 건너뛴다.
# unhealthy·정지 상태는 같은 릴리스라도 새 색상으로 교체해 DB 접근 장애 등을 드러낸다.
if [[ -n "$active" ]]; then
    current=$(container_of "$active")
    if [[ -n "$current" ]]; then
        read -r current_image current_hash health < <(docker inspect --format \
            '{{.Image}} {{index .Config.Labels "com.docker.compose.config-hash"}} {{if .State.Health}}{{.State.Health.Status}}{{end}}' \
            "$current")
        target_image=$(docker image inspect --format '{{.Id}}' "$image" 2> /dev/null || true)
        desired_hash=$(docker compose --profile "web-$active" config --hash "web-$active" | awk '{ print $2 }')
        if [[ "$health" == healthy && "$current_image" == "$target_image" && "$current_hash" == "$desired_hash" ]]; then
            # 이전 전환이 커밋 후 구 색상을 정지하기 전에 중단됐다면 남은 비활성 색상을 정리한다.
            if [[ -n "$(container_of "$idle")" ]]; then
                printf '남은 비활성 웹을 정지합니다: web-%s\n' "$idle"
                docker compose --profile "web-$idle" stop "web-$idle"
            fi
            printf '웹 변경 없음: web-%s 유지\n' "$active"
            exit 0
        fi
    fi
fi

committed=false
on_exit() {
    local status=$?
    trap - EXIT
    if [[ "$committed" != true ]]; then
        # 커밋 전 실패는 .env 기준(기존 색상)으로 Caddy 대상을 되돌리고 대기 색상을 내린다.
        printf '웹 전환 실패: 기존 대상을 유지하고 web-%s를 정지합니다.\n' "$idle" >&2
        sync_target || true
        docker compose --profile "web-$idle" stop "web-$idle" || true
    fi
    exit "$status"
}
trap on_exit EXIT

# .env는 커밋 지점까지 바꾸지 않고 셸 변수로만 대기 색상 이미지를 넘긴다.
export "MSM2_WEB_${idle^^}_IMAGE=$image"
docker compose --profile "web-$idle" up -d --no-deps --force-recreate --wait --wait-timeout 180 "web-$idle"
# healthcheck는 컨테이너 내부 확인이므로 Caddy에서 새 색상까지의 경로를 따로 확인한다.
in_caddy wget -q -O /dev/null -T 10 "http://web-$idle:3000/docs"

# 전환 직전에 받은 HTML이 요청하는 현재 릴리스의 해시 자산을 전환 뒤에도 제공한다.
if [[ -n "$active" ]]; then copy_assets "$active"; fi
copy_assets "$idle"

write_target "web-$idle"
in_caddy wget -q -O /dev/null -T 10 http://127.0.0.1:3000/docs

set_env "MSM2_WEB_${idle^^}_IMAGE=$image" "MSM2_WEB_ACTIVE=$idle" "COMPOSE_PROFILES=web-$idle"
committed=true

# 구 색상은 새 요청을 받지 않으며 SIGTERM 후 진행 중 요청을 마치고 종료한다.
if [[ -n "$active" ]]; then
    docker compose --profile "web-$active" stop "web-$active"
fi
printf '웹 전환 완료: web-%s (%s)\n' "$idle" "$image"
