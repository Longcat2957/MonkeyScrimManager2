#!/usr/bin/env bash
set -euo pipefail

# 각 서비스를 따로 조정하여 의존 서비스의 교체가 봇 등으로 전파되지 않게 한다.
# Caddy는 호출 전에 현재 활성 웹을 대상으로 실행 중이어야 한다.
migrate_image=${1:?마이그레이션 이미지가 필요합니다}
web_image=${2:?웹 이미지가 필요합니다}
script_dir=$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)
docker compose up -d --no-deps --wait --wait-timeout 180 postgres
migrate_container=$(docker compose ps --all --quiet migrate)
migrate_id=$(docker image inspect --format '{{.Id}}' "$migrate_image")
previous=
if [[ -n "$migrate_container" ]]; then
    previous=$(docker inspect --format '{{.Image}} {{.State.Status}} {{.State.ExitCode}}' "$migrate_container")
fi
if [[ "$previous" != "$migrate_id exited 0" ]]; then
    docker compose up --no-deps --exit-code-from migrate migrate
else
    printf '동일 이미지의 마이그레이션이 이미 완료되었습니다.\n'
fi
# migration은 기존 웹이 실행 중일 때 적용되므로 직전 웹과 호환되어야 한다.
bash "$script_dir/web-switch.sh" "$web_image"
docker compose up -d --no-deps --wait --wait-timeout 180 bot
