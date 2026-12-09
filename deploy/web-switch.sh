#!/usr/bin/env bash
set -euo pipefail

# 웹을 blue·green으로 교대 배포한다. 배포 디렉터리에서 실행하며 .env의 MSM2_WEB_ACTIVE가 유일한 기준이다.
# Caddy는 요청마다 caddy/web-active의 호스트 이름으로 전달하므로 전환에 reload가 필요 없다.
# reload는 수신 소켓을 교체하며 진행 중인 연결을 드물게 끊는다. 이 파일과 COMPOSE_PROFILES는 .env에서 파생한다.
#   web-switch.sh --sync      저장된 릴리스의 자산과 Caddy 대상을 복구한다.
#   web-switch.sh <이미지>     대기 색상에 이미지를 띄워 검증한 뒤 트래픽을 전환한다.
#   web-switch.sh --rollback  MSM2_WEB_ROLLBACK_IMAGE(직전 릴리스)로 같은 전환을 한다.
# deploy.sh 밖에서는 flock -n .deploy.lock bash web-switch.sh …로 실행한다.
mode=${1:?--sync, --rollback 또는 웹 이미지를 지정해 주세요}
test -f .env
# 각 색상의 디렉터리에 해당 릴리스의 current와 previous를 함께 준비한다.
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

container_of() {
    docker compose --profile "web-$1" ps --quiet "${@:2}" "web-$1"
}

image_id() {
    docker image inspect --format '{{.Id}}' "$1" 2> /dev/null || true
}

# 기존 배치에서는 디렉터리 이름만으로 중단 당시의 이미지 버전을 알 수 없어 기록된 이미지에서 복원한다.
restore_assets() {
    local dest=$2
    [[ -d "$dest/_app/immutable" ]] && return 0
    rm -rf -- "${dest:?}.tmp"
    mkdir -p "$dest.tmp/_app/immutable"
    docker run --rm --network none --entrypoint tar "$1" -C "$immutable_dir" -cf - . \
        | tar -xf - -C "$dest.tmp/_app/immutable"
    rm -rf -- "${dest:?}"
    mv -T "$dest.tmp" "$dest"
}

active_ref=
rollback=$(env_value MSM2_WEB_ROLLBACK_IMAGE)
if [[ -n "$active" ]]; then
    active_ref=$(env_value "MSM2_WEB_${active^^}_IMAGE")
    test -n "$active_ref"
    active_assets="$assets_dir/web-$active"
    # 색상별 이미지에만 이력이 있던 배치를 처음 읽을 때 직전 digest를 이어받는다.
    if [[ -z "$rollback" && ! -d "$active_assets" ]]; then
        old_idle_ref=$(env_value "MSM2_WEB_${idle^^}_IMAGE")
        if [[ -n "$old_idle_ref" && "$old_idle_ref" != "$active_ref" ]]; then
            rollback=$old_idle_ref
            set_env "MSM2_WEB_ROLLBACK_IMAGE=$rollback"
        fi
    fi
    restore_assets "$active_ref" "$active_assets/current"
    if [[ -n "$rollback" ]]; then restore_assets "$rollback" "$active_assets/previous"; fi
fi
# 수동 롤백과 재시도도 커밋된 대상을 먼저 복구한 뒤에만 반대 색상을 재사용한다.
write_target "web-${active:-pending}"

in_caddy() {
    docker compose exec -T caddy "$@"
}

case "$mode" in
    --sync)
        exit 0
        ;;
    --rollback)
        image=$rollback
        if [[ -z "$image" ]]; then
            printf '롤백할 직전 웹 이미지가 없습니다.\n' >&2
            exit 1
        fi
        ;;
    *) image=$mode ;;
esac
test -n "$image"

target_image=$(image_id "$image")
release_changed=true
current=
if [[ -n "$active" ]]; then
    current=$(container_of "$active" --all)
    # 컨테이너가 삭제된 복구도 직전 릴리스를 보존한다. 배포 기록과 실제 실행 상태는 별도로 확인한다.
    if [[ "$active_ref" == "$image" || ( -n "$target_image" && "$(image_id "$active_ref")" == "$target_image" ) ]]; then
        release_changed=false
    fi
fi

# 활성 웹이 healthy하고, 실행 중인 이미지가 목표와 같고, 대상 이미지를 넣어도 Compose가 재생성하지 않으면
# 서비스별 선택 배포처럼 건너뛴다. 서비스 설정·env 파일 변경은 Compose의 재생성 판단(--dry-run)에 맡긴다.
# Compose 5.1.1의 `config --hash`는 컨테이너 라벨과 다른 값을 내므로 직접 비교하지 않는다.
# 진행 출력 설정(COMPOSE_PROGRESS=quiet 등)과 무관하게 판단하도록 plain을 명시하고 Running을 직접 확인한다.
if [[ -n "$current" && "$release_changed" == false ]]; then
    state=$(docker inspect --format '{{.Image}} {{.State.Running}} {{if .State.Health}}{{.State.Health.Status}}{{end}}' "$current")
    plan=$(env "MSM2_WEB_${active^^}_IMAGE=$image" docker compose --progress plain --profile "web-$active" \
        up -d --no-deps --dry-run "web-$active" 2>&1)
    if [[ "$state" == "$target_image true healthy" && "$plan" == *Running* && "$plan" != *Recreate* ]]; then
        # 이전 전환이 커밋 후 구 색상을 정지하기 전에 중단됐다면 남은 비활성 색상을 정리한다.
        if [[ -n "$(container_of "$idle")" ]]; then
            in_caddy wget -q -O /dev/null -T 10 http://127.0.0.1:3000/docs
            printf '남은 비활성 웹을 정지합니다: web-%s\n' "$idle"
            docker compose --profile "web-$idle" stop "web-$idle"
        fi
        printf '웹 변경 없음: web-%s 유지\n' "$active"
        exit 0
    fi
fi

on_exit() {
    local status=$? saved_active
    trap - EXIT
    # .env 교체 직후 신호를 받아도 커밋된 컨테이너는 다음 실행에서 계속 사용한다.
    if [[ "$status" != 0 ]] && saved_active=$(env_value MSM2_WEB_ACTIVE) && [[ "$saved_active" != "$idle" ]]; then
        printf '웹 전환 실패: 기존 대상을 유지하고 web-%s를 정지합니다.\n' "$idle" >&2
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

# 비활성 색상에 두 릴리스의 파일을 완성한다. 현재 제공 중인 파일은 전환 도중에도 그대로 읽을 수 있다.
candidate_assets="$assets_dir/web-$idle"
rm -rf -- "${candidate_assets:?}"
mkdir -p "$candidate_assets/current/_app"
docker cp "$(container_of "$idle"):$immutable_dir" "$candidate_assets/current/_app/immutable" > /dev/null
if [[ -n "$active" && "$release_changed" == true ]]; then
    rollback=$active_ref
    cp -al "$active_assets/current" "$candidate_assets/previous"
elif [[ -n "$rollback" ]]; then
    cp -al "$active_assets/previous" "$candidate_assets/previous"
fi

# 상태 기록 뒤 Caddy 대상 파일 하나로 웹과 해시 자산을 함께 전환한다.
set_env "MSM2_WEB_${idle^^}_IMAGE=$image" "MSM2_WEB_ACTIVE=$idle" "COMPOSE_PROFILES=web-$idle" \
    "MSM2_WEB_ROLLBACK_IMAGE=$rollback"
write_target "web-$idle"
in_caddy wget -q -O /dev/null -T 10 http://127.0.0.1:3000/docs

# 구 색상은 새 요청을 받지 않으며 SIGTERM 후 진행 중 요청을 마치고 종료한다.
if [[ -n "$active" ]]; then
    docker compose --profile "web-$active" stop "web-$active"
fi
# 새 Caddy 설정이 실제 요청을 처리한 뒤 이전 형식의 사본을 정리한다.
rm -rf -- "${assets_dir:?}"/{blue,green,current,previous,next}
printf '웹 전환 완료: web-%s (%s)\n' "$idle" "$image"
