# 웹 blue-green 무중단 배포 계획

main CD의 웹 교체를 blue-green으로 바꿔 배포 중 사용자 요청이 실패하지 않게 한다. 구현했으며 운영 절차·규칙은 [배포 안내의 웹 blue-green 전환](deployment.md#웹-blue-green-전환)을 따른다. 이 문서는 방식 선택과 검증 결과를 기록한다.

## 목표와 범위

| 대상 | 결정 |
| --- | --- |
| 웹 | 무중단. 검증 전 트래픽 유입 0, 전환 후 구 버전 신규 요청 0, 새 버전 실패 시 기존 색상 유지 |
| 봇 | 범위 밖. 같은 토큰의 두 Gateway 연결은 같은 상호작용을 중복 처리한다 |
| migration | 위치 유지(웹 전환 전). 직전 웹과 호환되도록 두 릴리스에 나누는 규칙을 둔다 |

## 방식 선택

롤링 교체(`web` scale 2→1)는 채택하지 않았다. Docker DNS는 healthcheck와 무관하게 컨테이너 시작 시점에 `web` 이름을 등록하므로 검증 전의 새 컨테이너가 요청을 받는다. 겹치는 동안 요청이 두 빌드에 섞여 HTML과 JS 청크가 서로 다른 버전으로 갈 수 있다. Caddy가 `web:3000` 하나를 대상으로 하는 한 헬스체크로 이를 막을 수 없다.

blue-green은 `web-blue`·`web-green` 두 서비스를 두고 Caddy가 명시적으로 고른 색상에만 요청을 보낸다. 새 색상은 healthcheck와 Caddy 경유 확인을 통과한 뒤에만 트래픽을 받고, 새 요청은 한 시점에 모두 넘어간다.

| 결정 | 선택 | 이유 |
| --- | --- | --- |
| 트래픽 전환 | Caddy가 요청마다 `{file./etc/caddy/web-active}`를 읽어 `<호스트>:3000`으로 전달. 전환은 파일의 원자적 교체 | reload 없이 전환한다(아래 검증 결과) |
| 내부 주소 `web:3000` | Caddy의 `edge` 별칭 `web`과 비공개 `http://:3000` 사이트 | 봇 설정 검증과 `BOT_API_URL`을 바꾸지 않고 봇·Prometheus도 같은 시점에 전환 |
| 상태의 기준 | `.env`의 `MSM2_WEB_ACTIVE`. `caddy/web-active`·`COMPOSE_PROFILES`는 파생 | 중단된 배포도 다음 배포가 같은 규칙으로 정합화 |
| 대기 색상 기동 방지 | 색상별 profile과 `COMPOSE_PROFILES=web-<활성>` | 수동 `docker compose up -d`가 대기 색상을 띄우지 않음 |
| 구 색상 | 전환 확인 직후 정지, 삭제하지 않음 | 겹침 시간 최소화. 직전 이미지 digest는 롤백 대상 |
| 종료 유예 | `SHUTDOWN_TIMEOUT` 60초, `stop_grace_period` 70초 | 구 색상에는 새 요청이 없으므로 긴 ROFL 업로드를 끝까지 기다려도 중단이 없음 |

## 검증 결과

[선택 배포 검증](../scripts/verify_selective_deployment.sh)으로 확인했다.

- 처음 구현은 생성한 Caddyfile 조각을 바꾸고 `caddy reload`로 전환했다. 전환마다 약 4천 건의 연속 요청 중 1건이 간헐적으로 `Connection reset by peer`로 실패했고, 위치는 항상 구·신 버전 응답 사이였다. upstream 연결 실패라면 Caddy가 502를 반환하므로 원인은 reload의 수신 소켓 교체다.
- 요청마다 파일을 읽는 방식으로 바꾼 뒤 5회 반복 실행(전환 25회, 약 10만 건)에서 실패 0건이었다. 설정이 같은 `caddy reload`는 아무것도 바꾸지 않으며 부하 중에도 실패가 없었다.
- Docker Compose 5.8.1과 운영 VPS와 같은 5.1.1(공식 릴리스, sha256 확인)에서 전체 검증이 통과했다. profile이 꺼진 서비스의 명시적 `up`·`stop`, `COMPOSE_PROFILES`에 따른 기동 범위, 셸 변수의 `.env` 우선, `compose.yml` 목록형 `networks`와 별칭 맵의 병합을 포함한다. `config --hash`는 profile이 꺼진 서비스에 `--profile`이 필요하다.

## 반영 전 확인

2026-12-09에 운영 VPS에서 nginx 컨테이너 없음, 기존 웹 `monkeybot-web-1`(메모리 약 71MiB)과 가용 메모리 1.8GiB, `.env`의 `MSM2_WEB_IMAGE`만 있고 `MSM2_WEB_ACTIVE`가 없는 최초 전환 전 상태를 확인했다.

1. 첫 배포는 Caddy를 한 번 재생성하므로 접속이 적은 시간에, 진행 중인 전체 로직 테스트의 수정 사항과 함께 반영한다.
2. 첫 배포 뒤 활성 색상, 기존 `web` 컨테이너 삭제, 공개·비공개 경로, Prometheus 수집, 봇 내부 API 호출을 확인한다. 이후 최초 전환 분기(`web-switch.sh`의 기존 `web` 컨테이너 처리, `deploy.sh`의 `MSM2_WEB_IMAGE` 정리)를 후속 커밋으로 삭제한다.
