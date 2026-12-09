# 서버 관리 요청 오류 로그 계획

서버 관리자가 `/g/[guildId]/admin?tab=errors`에서 자기 Discord 서버의 웹 요청 오류를 확인하고, 문의할 때 요청 ID를 전달할 수 있게 한다. 수집 지점은 기존 `hooks.server.ts`다. [현재 서버 훅](../apps/web/src/hooks.server.ts)

기본 수집, 오류 원인 식별, 관리자 상세 표시를 구현했다. 배포 시 0025 마이그레이션을 먼저 적용한다. 기존 로그의 세부 진단값은 NULL로 유지된다.

## SvelteKit 서버 훅

| 훅 | 기록 조건 | 예시 |
| --- | --- | --- |
| `handleError` | SvelteKit이 요청 처리 중 던져진 오류를 훅에 전달하면 Kit의 `kind`와 오류 상태를 기록한다. `unknown`은 Kit 기본값인 500을 쓴다. | `error(403, ...)` → 403, 처리되지 않은 `TypeError` → 500 |
| `handle` | `await resolve(event)`가 돌려준 Fetch `Response`의 `status`가 400~599이면 기록한다. | 폼의 `return fail(409, ...)` → 409, API가 직접 반환한 503 응답 → 503 |

설치된 SvelteKit 3.1.0은 서버의 `handleError`에 `app`, `framework`, `validation`, `unknown`을 전달한다. 오류 응답만 받은 경우에는 `kind`를 비워 둔다. 두 훅에서 같은 요청을 관측하면 기존 `event.locals.requestId`를 고유 키로 한 행에 기록하고, `handleError`가 알려준 오류 상태와 종류를 우선한다. 리다이렉트는 두 기록 조건을 모두 통과하지 않는다. [SvelteKit 훅](https://svelte.dev/docs/kit/hooks#handleError) · [폼 액션](https://svelte.dev/docs/kit/form-actions#Validation-errors) · [Fetch 표준의 Response.status](https://fetch.spec.whatwg.org/#dom-response-status)

### 수집 범위

- 페이지 데이터 요청의 최종 응답이 200이어도 SvelteKit에서 예외를 `handleError`에 전달하면 기록한다.
- `load`에서 실패를 직접 잡아 대체 데이터를 반환하고 200으로 끝내면, 훅에는 성공 응답만 보인다. 이미 `observedSection`이 기록하는 부분 실패는 기존 운영 로그에서 확인한다. [기존 요청 관측](../apps/web/src/lib/server/operations/context.ts)
- SvelteKit이 앱 훅 호출 전에 직접 거부한 요청, 브라우저 예외, 백그라운드 워커·봇·프록시 오류는 이 관리자 탭의 수집 범위 밖이다.

## 저장과 열람 권한

- PostgreSQL에는 요청 ID, 발생 시각, 검증된 길드 ID, 메서드, 라우트 템플릿, 오류 상태, SvelteKit의 오류 종류를 보관한다. 작업·사유와 검증된 대상·버전 등 세부 항목은 아래 표를 따른다. 원본 URL·쿼리·본문·쿠키·예외 메시지·스택은 저장 대상에서 제외한다. 보관 기간은 30일이다. 저장 실패는 기존 운영 로그에 남기고 원래 요청 처리를 계속한다. [운영 로그 정책](deployment.md)
- 길드는 서버에서 확인한 요청 문맥으로 귀속한다. URL의 길드 ID만 있거나 특정 길드에 속하지 않는 오류는 길드 관리자에게 노출하지 않는다. 조회에는 기존 변경 이력과 같은 관리자 검사와 길드 조건을 적용한다. [길드 변경 이력 조회](../apps/web/src/lib/server/guild/audit.ts)

## 관리 화면

- 기존 관리 메뉴의 ‘변경 이력’ 옆에 ‘오류 로그’ 탭을 추가한다. 이 탭을 열 때만 조회하고, 최신순 20건씩 표시한다.
- 행에는 발생 시각과 요청 경로·메서드·오류 상태를 표시한다. 상세에서 요청 ID를 복사할 수 있게 한다. 기존 관리 패널, 모바일 배치, 빈 상태, 조회 실패 시 재시도, 페이지 이동 패턴을 재사용한다. [기존 변경 이력 화면](../apps/web/src/lib/components/admin/GuildAuditHistory.svelte) · [관리 화면 규칙](web/pages/guild.md)

## 구현 순서와 확인 기준

1. 두 서버 훅에 저장을 연결한다. 던져진 403과 500, 일반·향상된 폼의 409, 직접 반환한 503이 요청 ID당 한 번씩 기록되는지 확인한다. 정상 응답·리다이렉트·내부에서 복구한 200은 목록에 추가되지 않아야 한다.
2. 저장·만료와 관리자 조회를 검증한다. 다른 길드와 귀속 미확인 요청이 목록·건수에 섞이지 않는지, 관리자 권한을 회수하면 조회가 거부되는지, 로그 저장이 실패해도 원래 상태와 응답 본문이 유지되는지 확인한다.
3. 데스크톱·모바일에서 정상·빈 목록·조회 실패·페이지 이동을 확인한다. 실제 응답의 `X-Request-ID`로 목록의 동일한 요청을 식별할 수 있어야 한다.

## 오류 원인 식별 개선안

목표는 **웹 서버가 처리하는 모든 API·폼 액션·페이지 조회**에서 오류 한 건으로 실패한 요청과 서버가 확인한 원인을 읽는 것이다. 2026-12-08에 조사한 ROFL 409는 한 경로에서 여러 작업과 실패 사유가 섞이는 사례다. 인증 실패, 잘못된 조회 조건, 외부 API 호출 제한·시간 초과, 예기치 않은 서버 오류도 같은 수집 흐름에 포함한다.

### 적용 범위

| 요청 종류 | 기존 경로 예시 | 로그에서 확인할 내용 |
| --- | --- | --- |
| 조회 API | Riot 계정·LoL 정보, Data Dragon, 서버 랭킹·통계 | 어느 조회가 실패했는지, 잘못된 입력·대상 없음·외부 호출 제한·시간 초과 중 무엇을 서버가 확인했는지 |
| 인증·개인·운영 | Discord 로그인·콜백, 내 정보, 서버 관리, 백오피스 | 인증이 필요한 요청, 운영 권한 거절, 로그인 콜백 검증 실패 |
| 내전 운영 | 내전 모집·신청, 수동 편성·경매·대진, 경기 라인업·ROFL | 어떤 변경 작업인지, 선행 조건·현재 상태·버전 중 어느 검사에서 거절됐는지 |
| 봇 내부 API | 초기 설정·멤버 동기화, 참가 처리, 시즌 관리, 공지 게시·재시도 | 봇이 요청한 작업, 사용자 권한 또는 업무 규칙 위반, Discord 연동 실패 |

현재 경로와 이후 추가되는 경로 모두 전역 훅이 관측한 4xx·5xx 응답 및 Kit 예외에 기본 기록을 남긴다. 한 가지 조회만 제공하는 API는 메서드와 라우트 템플릿으로 식별한다. 한 주소에서 여러 버튼이나 명령을 처리하면 실제 실행된 작업을 추가한다. 정상 리다이렉트와 응답 전송 후 발생한 SSE·백그라운드 오류 등의 관측 경계는 위의 [수집 범위](#수집-범위)를 따른다.

### 기록할 항목

| 항목 | 값의 출처와 용도 |
| --- | --- |
| 업무 오류 코드 `code` | 기존 요청 JSON 로그의 `OperationCode`를 재사용한다. `FORBIDDEN`, `DISCORD_UNAVAILABLE`, `DB_LOCK_UNAVAILABLE`처럼 서버가 식별한 코드로 권한·외부 연동·저장소 오류를 구분한다. |
| 작업 `action` | 실제로 실행된 웹 액션이나 봇 핸들러가 정한 상수다. 경기 상세의 ROFL 미리보기와 등록, 내전 상세의 모집 마감, Discord의 신규 신청·변경·철회를 구분한다. 요청이 핸들러에 도달하기 전에 실패하면 경로와 메서드만 사용한다. |
| 세부 사유 `reason` | 응답을 결정한 분기에서 확인한 허용 코드다. 외부 조회의 `RATE_LIMITED`·`TIMEOUT`처럼 기존 서버 코드가 있으면 재사용한다. 업무 충돌은 경매 후보 변경·포인트 초과, 중복 신청·정원 초과, 경기 버전·진영 불일치처럼 필요한 분기에서 지정한다. |
| 대상과 비교값 | 요청을 처리하면서 같은 길드 소속으로 확인한 내전·경기 ID만 DB에 기록한다. ROFL이면 검증된 요청 세트 번호를, 버전 불일치이면 비교에 사용한 요청 버전과 서버 버전을 함께 남긴다. 이 값이 없는 오류는 해당 칸을 비운다. |

작업과 사유는 서버에서 허용한 값으로 제한한다. 자유 형식 예외 문구, 사용자·Riot 계정 식별자, 파일명·원본 ROFL, 전체 URL·쿼리·요청 본문은 수집 대상에서 제외한다. 대상 ID는 요청 경로를 그대로 복사하지 않고 업무 조회에서 소속이 확인된 값만 사용한다.

### 1단계. 모든 요청에서 공통 오류 기록 남기기

1. `web_request_errors`에 `code`, `action`, `reason`(문자열), `scrim_id`, `match_id`(UUID), `game_number`, `expected_revision`, `actual_revision`(숫자)을 추가한다. 새 열은 모두 NULL을 허용한다. 먼저 추가형 migration을 적용하고, 그다음 새 열을 읽고 쓰는 앱을 적용할 수 있게 한다. 기존 행의 세부 정보는 NULL로 둔다. [DB 스키마](../apps/web/src/lib/server/db/schema.ts)
2. 핸들러가 작업을 선택하면 기존 요청 문맥에 `action`을 설정한다. 업무 조회에서 대상의 길드 소속을 확인하면 해당 ID를, ROFL 요청에서 1~5 범위 검증을 마치면 요청 세트 번호를 붙인다. 이 시점에는 DB에 오류 행을 쓰지 않는다. 요청 문맥은 동시 요청마다 분리된다. [요청 문맥](../apps/web/src/lib/server/operations/context.ts) · [경기 조회와 세트 번호 검증](../apps/web/src/lib/server/matches/state.ts)
3. 실제 검사가 실패하면 `DomainError`에 선택적인 사유 코드를 붙인다. 버전 검사라면 방금 비교한 두 숫자도 넘긴다. `actionFailure`, `routeError`, `botResponse` 등 **그 오류로 응답을 결정한 지점**에서 진단값을 요청에 남긴다. 오류를 내부에서 복구한 `observedSection`의 코드는 기존 운영 관측에만 사용한다. 직접 반환한 오류 응답은 해당 분기가 지정한 코드까지만 사용한다. [폼 오류 변환](../apps/web/src/lib/server/actions.ts) · [봇 응답 변환](../apps/web/src/lib/server/discord/bot-http.ts) · [부분 실패 처리](../apps/web/src/lib/server/operations/section.ts)
4. 서버 훅에서 상태·종류와 그 실패의 진단값을 함께 보관하고, 업무 트랜잭션이 끝난 뒤 기존 `requestId`로 저장한다. 늦게 호출되는 `handleError`도 해당 요청의 값을 쓸 수 있게 `event.locals`에 보관한다. 두 훅이 다른 상태를 관측하면 현재의 Kit 예외 우선 규칙을 따르고, 선택한 실패와 일치하는 사유·비교값만 한 묶음으로 저장한다. 같은 실패를 다시 관측한 경우 이미 기록한 구체적인 사유를 보존한다. [서버 훅](../apps/web/src/hooks.server.ts) · [요청 ID 기준 저장](../apps/web/src/lib/server/guild/request-errors.ts)

**완료 기준.** 세부 코드를 추가하지 않은 조회 API가 직접 반환한 4xx·5xx, 일반·향상된 폼의 409, 봇 JSON 오류, 처리되지 않은 500 각각에서 요청 ID당 한 행이 남는다. 확인된 원인이 없으면 경로 템플릿·메서드·상태와 기본 오류 코드까지만 기록한다. 업무 변경의 롤백, 로그 저장 실패 시 원래 응답, 두 훅의 호출 순서, 동시 요청 간 사유 격리, 기존 행과 30일 만료도 검사한다. [기존 HTTP 테스트](../apps/web/tests/api/hard/http/guild-request-errors.test.ts)

### 2단계. 공통 오류 변환기와 기능별 실패 분기 연결하기

먼저 여러 엔드포인트가 함께 쓰는 오류 변환기를 연결한다. Riot·LoL API의 `riotResponse`는 이미 `RiotError.code`와 HTTP 상태를 알고 JSON을 반환하며 Data Dragon도 이 함수를 사용한다. 이 지점에서 허용된 사유를 한 번 기록하면 모든 호출 경로에 적용된다. Discord 로그인 콜백처럼 직접 `error(...)`로 변환하는 곳은 변환 전에 확인한 진단값을 전달한다. 폼·서버 조회·봇 내부 API는 각각 `actionFailure`, `routeError`, `botResponse`를 사용해 최종 오류를 연결한다. [외부 API 응답](../apps/web/src/lib/server/riot/http.ts) · [Data Dragon 응답](../apps/web/src/lib/server/ddragon/http.ts) · [로그인 콜백](../apps/web/src/routes/auth/discord/callback/+server.ts)

이어서 같은 경로·상태로 여러 업무 실패가 나타나는 곳에 작업명과 세부 사유를 붙인다. 아래 코드는 해당 분기에서 기록한다.

| 순서 | 작업을 정하는 지점 | 사유를 정하는 지점과 검증 사례 |
| --- | --- | --- |
| 2-1. 경기 상세 | 실제 SvelteKit 액션에서 ROFL 미리보기(`rofl_preview`)·등록(`rofl_upload`), 라인업 확정·해제, 진영 지정, 결과 취소를 구분한다. | `assertRevision`에서 `REVISION_MISMATCH`와 비교값을, 다음 세트 검사에서 세트 번호 불일치를 기록한다. ROFL 검사에서는 이미 등록된 파일, 팀 구성 불일치, 실제 포지션 불일치, 미리보기 후 등록값 변경을 각각 구분한다. 팀 구성 불일치만 확인된 경우에는 사용자가 블루 팀을 잘못 선택했다고 추정하지 않는다. |
| 2-2. 내전 상세 | `runAction`이 선택한 참가자 변경·설정·편성 방식 등의 작업을 기록한다. 여러 전환이 `advance`를 공유하므로 모집 마감은 검증된 `close` 분기에서 `closeRecruitment`로 지정한다. | 같은 모집 마감 요청을 두 조건으로 시험한다. 낡은 명단 버전으로 요청하면 `REVISION_MISMATCH`, 최신 버전이어도 선발 인원이 부족하면 `SELECTED_COUNT_MISMATCH`가 남아야 한다. |
| 2-3. Discord 참가 | 내부 API가 메서드와 허용 동작을 확인한 뒤 신규 신청·수정·철회·대기 신청 중 하나를 기록한다. | 공통 신청 서비스에서 이미 신청한 멤버는 `ALREADY_REGISTERED`, 신규 신청자의 정원 초과는 `CAPACITY_FULL`, 마감 후 신청은 `RECRUITMENT_CLOSED`로 기록한다. 같은 Discord 상호작용의 정상 재전송은 기존 성공 결과를 재사용한다. 중복 신청 사례는 서로 다른 상호작용으로 시험한다. |
| 2-4. 편성·대진 | 수동 편성 확정, 경매 낙찰, 대진 배치 등 실행된 액션을 구분한다. | 같은 경매 낙찰 409에서도 현재 후보가 바뀐 경우와 팀의 남은 포인트를 초과한 경우를 구분한다. 대진 확정 뒤 배치 변경은 해당 단계 검사에서 사유를 정한다. |
| 2-5. 조회·인증·관리·봇 연동 | 단일 GET은 경로 템플릿을 사용하고, 서버 관리·백오피스나 봇 요청이 여러 작업을 처리하면 검증된 작업명을 남긴다. | 랭킹 조회의 잘못된 조건(400), 관리자 권한 거절(403), Riot 호출 제한(429), 외부 연동 시간 초과(504)를 확인한다. 제한·시간 초과의 제공자는 서버가 처리한 경로와 연동 코드로 식별한다. |

**완료 기준.** 로컬에서 외부 API의 429·504를 고정 응답으로 검증하고, OAuth 콜백 실패를 기록해도 인증 코드·state·쿠키 값이 남지 않는지 확인한다. 경매 낙찰 409 두 종류의 사유는 달라야 한다. 기존 조사 사례는 오래된 버전으로 2세트 미리보기를 요청해 작업·사유·검증된 경기 ID·세트·두 버전을 한 행에서 확인한다. [외부 API HTTP 테스트](../apps/web/tests/api/hard/http/external-api.test.ts) · [인증 HTTP 테스트](../apps/web/tests/api/hard/http/auth.test.ts) · [경매 규칙](../apps/web/src/lib/server/scrims/auction.ts) · [ROFL 결과 검증](../apps/web/src/lib/server/matches/results.ts)

### 3단계. 관리자 화면에서 읽고 운영 로그로 이어 보기

1. `listGuildRequestErrors`가 새 열을 함께 조회한다. 자기 길드 관리자 권한과 30일·20건 페이지 조건을 적용한다. 길드만 검증된 요청은 대상 ID를 비워 둔다. 로그인 콜백·공용 외부 API 등 길드 귀속이 없는 오류도 운영 DB와 요청 로그에 남고 서비스 운영자가 요청 ID로 조회한다. 길드 관리자 탭은 귀속이 검증된 자기 길드의 오류만 표시한다. 화면용 목 데이터에는 상세 정보가 있는 새 행과 기존 행을 함께 준비한다. [관리자 조회](../apps/web/src/lib/server/guild/request-errors.ts) · [관리 화면 목 데이터](../apps/web/src/lib/mocks/admin.ts)
2. 목록에서 시각·HTTP 상태와 함께 ‘ROFL 미리보기 · 변경 전 버전 불일치’를 읽게 한다. 상세를 열면 경기 ID, ‘요청 세트 2’, ‘요청 버전 1 / 서버 버전 2’, 기술 코드와 요청 ID를 확인할 수 있다. 사유를 모르면 확인된 작업·업무 코드까지만, 새 정보가 모두 비어 있는 기존 행은 메서드·경로로 표시한다. [오류 로그 화면](../apps/web/src/lib/components/admin/GuildRequestErrors.svelte)
3. 운영 JSON 로그에는 같은 실패의 `requestId`, `action`, `reason`을 연결한다. 운영자는 관리자 탭에서 복사한 요청 ID로 처리 시간·DB·외부 호출을 조회한다. 개별 경기 ID와 버전은 DB 상세에서 확인하고, 빈도와 지연 추세는 기존 Prometheus 집계를 사용한다. [요청 로그](../apps/web/src/lib/server/operations/context.ts) · [모니터링 안내](monitoring.md)

**완료 기준.** 테스트 요청의 응답 헤더, 관리자 상세에서 복사한 값, 운영 JSON 로그의 요청 ID가 모두 일치해야 한다. 데스크톱과 모바일에서 새 행·기존 행을 각각 열어 보고, 다른 길드의 기록과 원본 입력에 넣은 비밀 문자열이 화면이나 로그에 노출되지 않는지 확인한다. [관리 화면 테스트](../apps/web/tests/browser/guild-request-errors.test.ts)
