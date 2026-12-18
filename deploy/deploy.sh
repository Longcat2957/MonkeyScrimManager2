#!/usr/bin/env bash
set -euo pipefail
umask 077

deploy_dir=${1:?배포 경로가 필요합니다}
repository=${2:?GHCR 저장소가 필요합니다}
registry_user=${3:?GHCR 사용자가 필요합니다}
release_tag=${4:?검증된 릴리스 태그가 필요합니다}
[[ "$release_tag" =~ ^(verified-[0-9a-f]{64}|[0-9a-f]{40})$ ]]
source_dir=$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)
cd -- "$deploy_dir"
test -f .env
exec 9>.deploy.lock
flock -n 9

# Actions의 일회용 토큰은 임시 Docker 설정에서만 사용한다.
export DOCKER_CONFIG
DOCKER_CONFIG=$(mktemp -d)
trap 'rm -rf -- "$DOCKER_CONFIG"' EXIT
docker login ghcr.io --username "$registry_user" --password-stdin
# 태그를 한 번만 해석하고, 이 pull이 받은 정확한 digest와 입력 라벨을 대조한다.
resolve_image() {
    local service=$1 tag=$2 digest pinned label
    [[ "$tag" =~ ^${service}-[0-9a-f]{64}$ ]] || return 1
    digest=$(docker pull "$repository:$service-$release_tag" | awk '$1 == "Digest:" { print $2 }') || return 1
    [[ "$digest" =~ ^sha256:[0-9a-f]{64}$ ]] || return 1
    pinned="$repository@$digest"
    label=$(docker image inspect --format '{{index .Config.Labels "io.monkeybot.build-input"}}' "$pinned") || return 1
    if [[ "$label" != "$tag" ]]; then
        printf '배포 중단: %s의 빌드 입력 라벨이 일치하지 않습니다.\n' "$service" >&2
        return 1
    fi
    printf '%s\n' "$pinned"
}
web_image=$(resolve_image web "${5:?웹 태그가 필요합니다}")
bot_image=$(resolve_image bot "${6:?봇 태그가 필요합니다}")
migrate_image=$(resolve_image migrate "${7:?마이그레이션 태그가 필요합니다}")

backup_dir=$(mktemp -d /var/backups/monkeybot/release-"$(date -u +%Y%m%dT%H%M%SZ)"-XXXXXX)
for path in .env compose.yml compose.app.yml deploy.sh apply-app.sh web-switch.sh nginx caddy prometheus grafana; do
    if [[ -e "$path" ]]; then cp -a "$path" "$backup_dir/"; fi
done
docker compose -f compose.yml exec -T postgres sh -c \
    'exec pg_dump -U "$POSTGRES_USER" -d msm2_main -Fc --no-owner --no-acl' > "$backup_dir/database.dump.part"
mv "$backup_dir/database.dump.part" "$backup_dir/database.dump"
docker compose -f compose.yml exec -T postgres pg_restore --list < "$backup_dir/database.dump" > /dev/null
(cd "$backup_dir" && sha256sum database.dump > database.dump.sha256)
printf '배포 전 백업: %s\n' "$backup_dir"

if [[ "$source_dir" != "$deploy_dir" ]]; then
    cp "$source_dir/compose.yml" "$source_dir/compose.app.yml" "$source_dir/deploy.sh" "$source_dir/apply-app.sh" \
        "$source_dir/web-switch.sh" .
    mkdir -p caddy prometheus grafana
    cp -a "$source_dir/caddy/." caddy/
    cp -a "$source_dir/prometheus/." prometheus/
    cp -a "$source_dir/grafana/." grafana/
fi
# 운영 비밀 파일을 읽거나 변경하지 않고 Compose의 실행 파일·이미지만 갱신한다.
# 웹 색상별 이미지와 활성 색상은 web-switch.sh가 관리하며, 처음 한 번만 두 색상을 채운다.
python3 - "$web_image" "$bot_image" "$migrate_image" <<'PY'
import os, pathlib, sys
path = pathlib.Path('.env')
web, bot, migrate = sys.argv[1:]
keys = {'COMPOSE_FILE', 'MSM2_APP_IMAGE', 'MSM2_WEB_IMAGE', 'MSM2_BOT_IMAGE', 'MSM2_MIGRATE_IMAGE', 'MSM2_MIGRATION_IMAGE'}
lines = path.read_text().splitlines()
values = dict(line.split('=', 1) for line in lines if '=' in line)
colors = [key for key in ('MSM2_WEB_BLUE_IMAGE', 'MSM2_WEB_GREEN_IMAGE') if not values.get(key)]
lines = [line for line in lines if line.split('=', 1)[0] not in keys | set(colors)]
lines.append('COMPOSE_FILE=compose.yml:compose.app.yml')
lines += ['MSM2_BOT_IMAGE=' + bot, 'MSM2_MIGRATE_IMAGE=' + migrate]
lines += [key + '=' + web for key in colors]
temporary = path.with_name('.env.next')
temporary.write_text('\n'.join(lines) + '\n')
temporary.chmod(0o600)
os.replace(temporary, path)
PY
docker compose config --quiet
bash ./web-switch.sh --sync
docker compose pull caddy prometheus
docker compose run --rm --no-deps caddy caddy validate --config /etc/caddy/Caddyfile --adapter caddyfile
docker compose run --rm --no-deps --entrypoint promtool prometheus check config /etc/prometheus/prometheus.yml
# 웹 전환 전에 Caddy 설정을 갱신한다. 설정이 같으면 reload는 아무것도 바꾸지 않으며,
# Caddy 서비스 설정이 바뀐 배포에서만 컨테이너가 재생성된다.
docker compose up -d --no-deps --wait --wait-timeout 60 caddy
docker compose exec -T caddy caddy reload --config /etc/caddy/Caddyfile --adapter caddyfile
bash ./apply-app.sh "$migrate_image" "$web_image"
docker compose up -d --no-deps --wait --wait-timeout 120 prometheus
docker compose up -d --no-deps --wait --wait-timeout 120 grafana
# 자동 인증서의 최초 발급을 기다리며 Cloudflare와 별도로 원본 TLS도 검증한다.
http_status=$(curl --fail --silent --show-error --retry 10 --retry-delay 3 --retry-max-time 90 --retry-all-errors \
    --connect-timeout 3 --max-time 10 --resolve monkeybot.lol:443:127.0.0.1 \
    --output /dev/null --write-out '%{http_code}' https://monkeybot.lol/docs)
if [[ "$http_status" != 200 ]]; then
    printf '원본 /docs 응답: HTTP %s (200 필요)\n' "$http_status" >&2
    exit 1
fi
http_status=$(curl --fail --silent --show-error --connect-timeout 10 --max-time 30 --output /dev/null --write-out '%{http_code}' https://monkeybot.lol/docs)
if [[ "$http_status" != 200 ]]; then
    printf '공개 /docs 응답: HTTP %s (200 필요)\n' "$http_status" >&2
    exit 1
fi
for path in /internal /internal/ /metrics /metrics/; do
    http_status=$(curl --silent --show-error --connect-timeout 3 --max-time 10 \
        --resolve monkeybot.lol:443:127.0.0.1 --output /dev/null --write-out '%{http_code}' "https://monkeybot.lol$path")
    if [[ "$http_status" != 404 ]]; then
        printf '비공개 경로 %s 응답: HTTP %s (404 필요)\n' "$path" "$http_status" >&2
        exit 1
    fi
done
http_status=$(curl --silent --show-error --retry 10 --retry-delay 3 --retry-max-time 60 --retry-all-errors \
    --resolve monkeybot.lol:443:127.0.0.1 --output /dev/null --write-out '%{http_code}' \
    https://monkeybot.lol/grafana/api/health)
if [[ "$http_status" != 200 ]]; then
    printf 'Grafana 상태 응답: HTTP %s (200 필요)\n' "$http_status" >&2
    exit 1
fi
# 서비스 상태를 확인한 뒤 배포된 봇의 정의와 다른 경우에만 전역 명령을 갱신한다.
docker compose exec -T bot node dist/commands/register.js --global
printf '배포 완료: web=%s bot=%s migrate=%s\n' "$web_image" "$bot_image" "$migrate_image"
docker compose ps
