#!/usr/bin/env bash
set -euo pipefail

# 웹을 blue·green으로 교대 배포한다. 배포 디렉터리에서 실행하며 .env의 MSM2_WEB_ACTIVE가 유일한 기준이다.
# Caddy는 요청마다 caddy/web-active의 호스트 이름으로 전달하므로 전환에 reload가 필요 없다.
# reload는 수신 소켓을 교체하며 진행 중인 연결을 드물게 끊는다. 이 파일과 COMPOSE_PROFILES는 .env에서 파생한다.
#   web-switch.sh --sync      .env 기준으로 caddy/web-active를 생성한다.
#   web-switch.sh <이미지>     대기 색상에 이미지를 띄워 검증한 뒤 트래픽을 전환한다.
#   web-switch.sh --rollback  MSM2_WEB_ROLLBACK_IMAGE(직전 릴리스)로 같은 전환을 한다.
# deploy.sh 밖에서는 flock -n .deploy.lock bash web-switch.sh …로 실행한다.
mode=${1:?--sync, --rollback 또는 웹 이미지를 지정해 주세요}
test -f .env
# adapter-node 빌드의 해시 자산 위치와, Caddy가 현재(current)·직전(previous) 릴리스 사본을 읽는 위치다.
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

image_id() {
    docker image inspect --format '{{.Id}}' "$1" 2> /dev/null || true
}

# 컨테이너의 해시 자산을 caddy/web-assets/<이름>에 복사한다.
# 교체 중 사본에 없는 파일은 Caddy가 활성 웹으로 넘기므로 rm·mv 사이에도 요청이 실패하지 않는다.
copy_assets() {
    rm -rf -- "${assets_dir:?}/$2.tmp"
    mkdir -p "$assets_dir/$2.tmp/_app"
    docker cp "$1:$immutable_dir" "$assets_dir/$2.tmp/_app/immutable" > /dev/null
    rm -rf -- "${assets_dir:?}/$2"
    mv "$assets_dir/$2.tmp" "$assets_dir/$2"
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
        image=$(env_value MSM2_WEB_ROLLBACK_IMAGE)
        if [[ -z "$image" ]]; then
            printf '롤백할 직전 웹 이미지가 없습니다.\n' >&2
            exit 1
        fi
        ;;
    *) image=$mode ;;
esac
test -n "$image"

current=
if [[ -n "$active" ]]; then current=$(container_of "$active" --all); fi
current_image=
if [[ -n "$current" ]]; then current_image=$(docker inspect --format '{{.Image}}' "$current"); fi
target_image=$(image_id "$image")
# 같은 이미지로 복구하는 배포는 롤백 대상과 직전 자산을 바꾸지 않는다.
release_changed=true
if [[ -n "$current_image" && "$current_image" == "$target_image" ]]; then release_changed=false; fi

# 활성 웹이 healthy하고, 실행 중인 이미지가 목표와 같고, 대상 이미지를 넣어도 Compose가 재생성하지 않으면
# 서비스별 선택 배포처럼 건너뛴다. 서비스 설정·env 파일 변경은 Compose의 재생성 판단(--dry-run)에 맡긴다.
# Compose 5.1.1의 `config --hash`는 컨테이너 라벨과 다른 값을 내므로 직접 비교하지 않는다.
# 진행 출력 설정(COMPOSE_PROGRESS=quiet 등)과 무관하게 판단하도록 plain을 명시하고 Running을 직접 확인한다.
if [[ -n "$current" && "$release_changed" == false ]]; then
    health=$(docker inspect --format '{{.State.Running}} {{if .State.Health}}{{.State.Health.Status}}{{end}}' "$current")
    plan=$(env "MSM2_WEB_${active^^}_IMAGE=$image" docker compose --progress plain --profile "web-$active" \
        up -d --no-deps --dry-run "web-$active" 2>&1)
    if [[ "$health" == 'true healthy' && "$plan" == *Running* && "$plan" != *Recreate* ]]; then
        # 이전 전환이 커밋 후 구 색상을 정지하기 전에 중단됐다면 남은 비활성 색상을 정리한다.
        if [[ -n "$(container_of "$idle")" ]]; then
            printf '남은 비활성 웹을 정지합니다: web-%s\n' "$idle"
            docker compose --profile "web-$idle" stop "web-$idle"
        fi
        printf '웹 변경 없음: web-%s 유지\n' "$active"
        exit 0
    fi
fi

committed=false
on_exit() {
    local status=$?
    trap - EXIT
    if [[ "$committed" != true ]]; then
        # 커밋 전 실패는 .env 기준(기존 색상)으로 Caddy 대상을 되돌리고 대기 색상과 후보 자산을 버린다.
        printf '웹 전환 실패: 기존 대상을 유지하고 web-%s를 정지합니다.\n' "$idle" >&2
        sync_target || true
        rm -rf -- "${assets_dir:?}/next" || true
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

# current는 활성 웹의 자산이어야 전환 직전에 받은 HTML이 계속 동작한다. 후보 자산은 next에만 준비한다.
# 전환 직후 새 HTML이 요청하는 새 자산은 사본에 없어도 Caddy가 새 활성 웹으로 넘긴다.
if [[ -n "$current" ]]; then copy_assets "$current" current; fi
copy_assets "$(container_of "$idle")" next

write_target "web-$idle"
in_caddy wget -q -O /dev/null -T 10 http://127.0.0.1:3000/docs

updates=("MSM2_WEB_${idle^^}_IMAGE=$image" "MSM2_WEB_ACTIVE=$idle" "COMPOSE_PROFILES=web-$idle")
if [[ -n "$active" && "$release_changed" == true ]]; then
    updates+=("MSM2_WEB_ROLLBACK_IMAGE=$(env_value "MSM2_WEB_${active^^}_IMAGE")")
fi
set_env "${updates[@]}"
committed=true

# 릴리스가 바뀌면 current를 previous로 넘긴다. 같은 이미지 복구면 previous를 보존한다.
if [[ "$release_changed" == true && -d "$assets_dir/current" ]]; then
    rm -rf -- "${assets_dir:?}/previous"
    mv "$assets_dir/current" "$assets_dir/previous"
fi
rm -rf -- "${assets_dir:?}/current"
mv "$assets_dir/next" "$assets_dir/current"
# 색상별 사본을 쓰던 이전 배치의 디렉터리를 정리한다.
rm -rf -- "${assets_dir:?}/blue" "${assets_dir:?}/green"

# 구 색상은 새 요청을 받지 않으며 SIGTERM 후 진행 중 요청을 마치고 종료한다.
if [[ -n "$active" ]]; then
    docker compose --profile "web-$active" stop "web-$active"
fi
printf '웹 전환 완료: web-%s (%s)\n' "$idle" "$image"
