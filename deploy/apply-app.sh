#!/usr/bin/env bash
set -euo pipefail

# 각 서비스를 따로 조정하여 의존 서비스의 교체가 봇 등으로 전파되지 않게 한다.
docker compose up -d --no-deps --wait --wait-timeout 180 postgres
migrate_container=$(docker compose ps --all --quiet migrate)
migrate_id=$(docker image inspect --format '{{.Id}}' "${1:?마이그레이션 이미지가 필요합니다}")
previous=
if [[ -n "$migrate_container" ]]; then
    previous=$(docker inspect --format '{{.Image}} {{.State.Status}} {{.State.ExitCode}}' "$migrate_container")
fi
if [[ "$previous" != "$migrate_id exited 0" ]]; then
    docker compose up --no-deps --exit-code-from migrate migrate
else
    printf '동일 이미지의 마이그레이션이 이미 완료되었습니다.\n'
fi
docker compose up -d --no-deps --wait --wait-timeout 180 web
docker compose up -d --no-deps --wait --wait-timeout 180 bot
