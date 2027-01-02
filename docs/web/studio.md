# Monkeybot Studio

AI 또는 운영자가 Discord에 로그인하지 않고 로컬에서 화면을 재현하는 도구다. 가상 서버에 테스트 사용자를 만들고 기존 세션 발급과 권한 검사를 거쳐 실제 웹 빌드를 연다. 운영 로그인 경로와 인증 코드는 변경하지 않는다.

## 시작하기

저장소 루트에서 실행한다. CI와 같은 Node.js 24, 프로젝트 의존성, Playwright Chromium이 필요하다. 처음 준비하는 환경이라면 다음 순서로 진행한다.

```sh
pnpm install --frozen-lockfile
pnpm --filter @msm2/web exec playwright install chromium
./scripts/studio list --json
./scripts/studio doctor --docker
./scripts/studio shot admin-motion-menu --device mobile --docker
```

- `--docker`는 로컬 Docker에 임시 PostgreSQL 17을 띄우고 종료 시 정리한다. 처음 실행하면 이미지 다운로드가 필요할 수 있다.
- 이미 전용 테스트 DB가 있으면 환경 변수 또는 `apps/web/.env.test`의 `TEST_DATABASE_URL`을 사용하고 `--docker`를 생략한다. 운영 DB를 지정하지 않는다. 앱의 `DATABASE_URL`을 대신 읽지 않는다.
- `doctor`는 출력 경로, Chromium, 오디오 합성 도구, 격리 DB와 앱 응답을 확인한다. 웹 빌드가 있으면 재사용한다.
- 촬영과 검사는 기본적으로 현재 작업 트리를 새로 빌드한다. 웹 코드가 그대로라면 `--reuse-build`로 시간을 줄일 수 있다. 이때 보고서에는 기존 빌드로 표시한다.
- `shot`과 `check`는 장면 이름을 쉼표로 연결할 수 있다. 한 번 빌드하고 각 장면과 화면 조합마다 새 DB 스키마와 로컬 앱을 만든다. 여러 프로세스에서 동시에 웹 빌드를 갱신하지 않는다.

## 자주 쓰는 명령

| 목적 | 명령 |
| --- | --- |
| 장면과 옵션 조회 | `./scripts/studio list`, `./scripts/studio --help` |
| 화면을 직접 띄우고 조작 | `./scripts/studio open admin-members --headed --docker` |
| 관리자 화면 2종, 2개 폭, 두 테마 촬영 | `./scripts/studio shot admin-members,admin-motion-menu --device desktop,mobile --theme both --docker` |
| 카피바라 호명 | `./scripts/studio shot auction-motion --motion capybara --device mobile --docker` |
| 연출 저장부터 관전과 복원까지 | `./scripts/studio check admin-motion --docker` |
| 다른 관리자가 먼저 저장한 경우 | `./scripts/studio check admin-motion --profile recovery --data stress --device mobile --theme dark --docker` |
| 선발과 대기 신청 | `./scripts/studio check scrim-recruiting,scrim-full --role member --docker` |
| 핀볼 스킬 장면 | `./scripts/studio shot pinball-20 --stage skill --seed 4158848036 --docker` |
| 핀볼 완주 녹화 | `./scripts/studio video pinball-20 --audio --device laptop --docker` |
| 작업 트리와 기준 버전 비교 | `./scripts/studio compare admin-motion-menu --base main --device mobile --docker` |

기본 역할은 서버 관리자 `manager`다. 일반 멤버 `member`, 비로그인 `visitor`, 다른 서버 사용자 `outsider`, 서버 관리 권한이 없는 서비스 운영자 `serviceAdmin`도 지원한다. 예를 들어 `shot admin-members --role member`는 접근 거부 화면을 촬영한다. 연출 지정·호명과 핀볼처럼 관리자 조작이 필요한 장면은 관리자 역할로 시작한다.

## 화면과 영상

- 기본 촬영은 데스크톱 다크 테마의 뷰포트다. `--device`는 `desktop`, `mobile`, `small`, `phone`, `tablet`, `laptop`, `fhd`, `qhd` 또는 `412x915`처럼 직접 지정한다. `--theme`은 `light`, `dark`, `both`다. `open`과 `video`는 한 조합씩 실행한다.
- `--full-page`로 문서 전체를 찍거나 `shot`과 `compare`에서 `--region main|dialog|menu`로 보이는 한 영역을 고른다. 첫 화면의 조작 가능 여부는 뷰포트 원본에서 따로 확인한다.
- 기본 `--data showcase`는 가상 닉네임을 사용한다. `standard`는 번호가 붙은 이름, `stress`는 긴 한글과 영문 이름을 포함한다.
- 경매 연출은 `--motion monkey-king|diamond-king|woody|mejend|capybara|s-class`로 고른다. `auction-motion`은 호명 장면을 보여 주고 `check admin-motion`은 관리자 화면에서 실제로 지정한다.
- `pinball-10`, `pinball-20`의 정지 화면과 비교는 `--stage select|ready|skill|finish|result`를 지원한다. 추첨 워커의 시드를 고정하고 지정한 시점으로 재생 시계를 이동한다.
- `video`는 기본 FHD WebM이다. 일반 장면은 4초, 경매 호명은 6초(메전드는 9초)이며 `--duration`으로 최장 120초까지 지정한다. 핀볼은 실제 시간으로 완주까지 녹화한다. `--audio`는 핀볼에서만 지원하고 FFmpeg 또는 GStreamer가 필요하다. 탭의 Web Audio 출력을 복제하고 녹음 신호를 확인한다. 마이크와 시스템 오디오는 사용하지 않는다.

## 이용 안내 시연 촬영

`./scripts/studio guide --docker`는 1280×880 PC 화면에서 멤버의 참가 신청·수정, 운영자의 수동 배치·경매 낙찰·ROFL 등록을 실제로 조작한다. 가상 경기의 리플레이로 등록을 마치고 취소 확인창까지만 연다. 각 클릭 위치에 포인터를 표시한다. GIF를 만들 때 로컬 FFmpeg가 필요하다.

실행 로그에 출력된 `artifacts/studio/guide-<실행 ID>/`에서 GIF 4개와 PNG 6개를 확인한다. PNG는 시연별 정지 화면 4개와 대진표·세트 취소 확인창이다. 하위 폴더의 프레임은 검토용이다. 촬영 도구는 서비스 파일을 자동으로 덮어쓰지 않는다.

1. 검토한 실행 폴더 최상단의 GIF와 PNG만 `apps/web/src/lib/assets/docs/`로 복사한다. 촬영 영역이 달라졌다면 `/docs`의 `DocExample` 크기도 갱신한다.
2. `./scripts/studio shot docs --role visitor --device desktop,mobile --theme both --docker`로 새 빌드에서 공개 페이지를 확인한다.
3. 배포에는 문서에서 사용하는 파일만 포함된다. 서버에서 FFmpeg를 실행하거나 테스트 계정을 준비할 필요가 없다.

## 탐색형 UI/UX 검토

대화형 터미널에서 `./scripts/studio open guild-home --device mobile --docker`를 실행한다. 창이 필요한 경우에만 `--headed`를 추가한다. 같은 프로세스에 한 줄씩 입력하고 다음 `준비 완료`를 기다린다.

| 입력 | 동작 |
| --- | --- |
| `tree`, `shot` | 접근성 트리 확인, 현재 화면 저장 |
| `click button 메뉴`, `click link 관리` | 역할과 접근 가능한 이름으로 클릭 |
| `fill 멤버 이름 검색 = Ari`, `select 라벨 = 항목` | 입력 또는 선택 |
| `key Escape`, `key Shift+Tab`, `scroll 480` | 키보드와 화면 중앙에서 스크롤 |
| `go /경로`, `back` | 같은 로컬 앱의 경로로 이동하거나 뒤로 가기 |
| `role member`, `role manager` | 첫 전환은 현재 URL에서 새 세션을 열고 이후에는 각 역할의 이전 화면으로 복귀 |
| `reset`, `exit` | 새 데이터로 처음부터 다시 시작하거나 종료 |

발견 가능성을 살펴볼 때는 서버 홈에서 시작해 화면 단서만 따라간다. 미리 메뉴를 연 사진으로 사용자가 메뉴를 쉽게 찾을 수 있다고 판단하지 않는다. 구체적인 조작, 망설인 지점, 화면상 근거, 복구 가능성을 기록한다. 실제 사용자 행동에 관한 판단은 검증할 가설로 남긴다.

## 자동 검사와 판독

`check`는 진입 상태, 테마, 문서 가로 넘침과 앱 오류를 확인한다. 관리 화면은 다섯 역할의 직접 접근 상태와 서버 홈 관리 메뉴 노출도 확인한다. 역할별 예상 응답은 관리자 200, 일반 멤버와 서비스 운영자 403, 비로그인 401, 비소속 404다.

| 장면 | 추가 검사 |
| --- | --- |
| `admin-motion-menu` | 연출 목록, Escape, 포커스 복귀 |
| `admin-motion` | 지정과 새로고침 유지, 관리자 호명과 별도 관전자 갱신, 자동 복원, 변경 이력 2건 |
| `pinball-10`, `pinball-20` | 참가자 제외, BGM 끄기, 카메라 전환, 건너뛰기와 동작 줄이기 결과 일치, 미배정 종료 |
| `scrim-recruiting`, `scrim-full`의 `member` | 연속 제출 요청 수, 선발·대기 유지, 신청 철회 |
| `manual-formation`의 `manager` | 넓은 화면에서 끌어 놓기, 좁은 화면에서 키보드 배치, 새로고침 후 저장 확인 |

기본 `quick`은 1440×900과 390×844에 라이트·다크를 적용한다. `full`은 320×640, 360×760, 1280×720과 셸 전환 경계 양쪽을 추가한다. 일반 화면에서는 360px에서 글자를 확대하고 1280px에서 사이드바가 있으면 접었다 펼친다. `--device`나 `--theme`을 지정하면 해당 축을 대체한다. `recovery`는 `admin-motion`에서 동시 수정 충돌, 핀볼에서 Web Audio 불가 상황을 재현한다.

`compare`는 신뢰하는 로컬 Git 커밋을 지정한다. 기본값은 `main`이다. 작업 트리를 전환하지 않고 임시 디렉터리에 기준 버전을 빌드한다. 잠금 파일이나 DB 마이그레이션이 다르면 중단한다. 비교용 PNG에서만 무작위로 움직이는 배경 빗줄기를 숨긴다. 이미지 크기가 같으면 RGB 채널 차이가 16을 넘는 픽셀을 강조한다. 상대 시각·애니메이션·렌더링 편차도 포함되므로 차이 자체를 결함으로 판정하지 않는다.

## 결과와 범위

`artifacts/studio/<장면>-<실행 ID>/` 아래의 `index.html`을 브라우저로 열거나 `manifest.json`에서 실행 조건과 단계, 재현 명령, 증거 파일을 확인한다. 실패 시 가능한 경우 마지막 화면을 저장하고 0이 아닌 종료 코드를 돌려준다. 이미지 누락, 가림, 잘린 문구, 이름 누락, 같은 목적지 링크 등은 직접 확인할 후보로 표시한다. 색 대비, 중복된 의미, 읽기 순서와 실제 기기의 조작감은 별도 검토한다.

운영 웹과 봇의 이미지 입력에는 이 도구가 포함되지 않는다. Discord·Riot 응답은 테스트용이며 외부 아바타와 게임 아이콘은 로컬 대체 이미지다. OAuth 동의, 실서버 권한, 실데이터, 외부 CDN 상태는 검증하지 않는다. 각 역할은 분리된 Chromium 컨텍스트를 사용한다. 종료나 Ctrl+C 시 실행 자원을 정리한다. 강제 종료 뒤에는 `docker ps --filter label=monkeybot.studio=true`로 이번 실행의 컨테이너를 식별한 뒤 정리한다.

## 확장하기

[Studio 소스](../../apps/web/tests/studio/)의 `options.ts`에 장면 이름과 옵션을 선언한다. `scenes.ts`에서 기존 테스트 도우미로 시작 데이터를 만들고 `browser.ts`에서 실제 UI의 준비 상태를 기다린다. 반복 검사가 필요하면 `checks.ts`에 기대 결과를 추가한다. `pnpm check:tests`, `pnpm check`, `pnpm test`와 해당 장면을 실행한다.

AI용 [로컬 스킬](../../apps/web/tests/studio/monkeybot-studio/SKILL.md)은 선택 사항이다. 새 작업 공간에서 사용하려면 루트에서 다음 명령으로 연결한다. `.agents/`는 Git에서 제외된다.

```sh
mkdir -p .agents/skills
ln -s ../../apps/web/tests/studio/monkeybot-studio .agents/skills/monkeybot-studio
```
