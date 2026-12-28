# MonkeyScrimManager2

## Project Documentation

- `docs/purpose.md`: Project vision, goals, and constraints.
- `docs/web/README.md`: Frontend doc index, terminology, enum → UI label/`Tag` state mapping, service-wide open policies.
- `docs/web/routing.md`: Routes, layout hierarchy, header/navigation, URL state.
- `docs/web/design-system.md`: 소환사의 협곡 전술 상황판 토큰·타이포그래피·네이티브 프리미티브 선택표·셸·테마 규칙. UI를 쓰기 전에 읽는다.
- `docs/web/patterns.md`: State, form, overlay, list, responsive, and accessibility patterns plus the UI completion checklist.
- `docs/web/pages/*.md`: Page-specific actions, permissions, state transitions, recovery rules, and open decisions.
- `docs/web/studio.md`: Monkeybot 화면 촬영·녹화와 역할별 UI/UX 검토에 사용하는 로컬 도구. `./scripts/studio list --json`으로 지원 장면을 확인한다. 격리된 테스트 데이터와 세션을 사용한다.

Consult the relevant documents when making product,
feature, or architectural decisions.

## Naming and Branding

- `MonkeyScrimManager2` (`MSM2`) is the internal project name. Use it for the repository, packages, and development documentation.
- The user-facing service name is **`Monkeybot`**. Preserve this exact spelling; `Monketbot` is a typo.
- Use `Monkeybot` in UI headers, headings, navigation, browser titles, metadata, and user-facing bot messages. Do not display the internal project name in these places.
- In web code, import `SERVICE_NAME` from `#lib/branding.ts` for the service name instead of repeating a literal string.
- Render the `Monkeybot` wordmark with the `font-brand` font. Keep body text, navigation, and controls in Noto Sans KR.
- Before completing UI changes, check visible text and metadata and run `pnpm check:branding` (also included in `pnpm check`). The check rejects internal project names, `Monketbot`, and direct `Monkeybot` literals in web `.svelte` and `.html` files.

## Project Principles

- MSM2 rewrites the application structure while reusing MSM1's service logic as closely as possible.
- MSM1(https://github.com/Longcat2957/MonkeyScrimManager) is the default reference for recruitment, formation, auctions, brackets, records, MMR, and correction rules. Read its actual implementation before redefining an existing rule.
- Treat the final result input as the main workflow replacement: ROFL supplies results instead of manual result entry. Match context, set numbers, confirmed lineups, result processing, and MMR retain MSM1's rules unless the user explicitly changes them.
- Preserve the explicitly agreed MSM2 changes: public viewing, guild-scoped Riot account connections, and game-side handling of bans and picks. Reuse business behavior without copying the old application architecture or known defects.
- Prefer simple, maintainable solutions.
- Avoid unnecessary complexity and abstractions.
- Implement external API endpoints only when a currently agreed service feature needs them. Identify the consuming feature before adding an endpoint; upstream API completeness, parity with MSM1, and possible future use are not sufficient reasons.

## Service Workflow

- `/초기설정`은 현재 서버의 봇을 제외한 멤버를 내부 사용자·서버 멤버십으로 등록·갱신한다. 서버 별명은 서버별로 보관하고, 표시 이름은 서버 별명 → Discord 전역 표시 이름 → 사용자명 순으로 사용한다.
- 운영자는 같은 서버의 실제 멤버를 내전에 수동 추가할 수 있다. 웹 가입·Riot 계정 연결 없이 본인 신청과 같은 정원·대기·중복·마감 규칙을 적용하며, 대리 신청자는 실제 운영자로 기록한다.
- 내전 신청은 웹 사전 가입이나 Riot 계정 연결을 요구하지 않는다. Discord 참가 버튼을 누르면 실제 서버 멤버를 검증하고 내부 사용자·멤버십·참가 기록을 자동 생성한다. 희망 포지션을 정하지 않은 최초 신청은 포지션 무관이며, 확정 출전 포지션을 대신하지 않는다.
- 첫 ROFL 결과는 확정 팀·출전 포지션·업로드 시 선택한 블루 팀으로 실제 Riot 계정을 연결하고 다음 경기에서 재사용한다. Discord에 없는 사람을 ROFL만으로 가짜 Discord 사용자로 만들거나 배열·닉네임으로 귀속을 추정하지 않는다.
- 서비스는 모집·참가자 관리·팀 편성(수동 또는 경매)·대진 운영을 담당한다. 밴픽·픽 순서·경기 중 진행 과정은 게임에서 처리하며 서비스의 입력·진행 관리 대상으로 만들지 않는다.
- 전적은 ROFL의 최종 결과로 자동 기록한다. 정상 파일은 서버가 권한·참가자 연결·중복·데이터를 검증한 뒤 저장하며, 수동 결과 입력이나 매번 사람의 승인을 요구하지 않는다. 연결 실패·데이터 충돌 등은 예외로 처리한다.
- 경기·다음 세트 번호·확정 출전 라인업은 서비스가 관리한다. ROFL에 절대 경기 시각이나 포지션이 없다는 이유로 이 운영 문맥까지 미확정으로 취급하지 않는다. 실제 시각은 모르면 null이며, 희망 포지션은 확정 출전 포지션을 대신하지 않는다.
- 출전 라인업은 MSM1처럼 한 경기(BO 시리즈)에 적용한다. 세트마다 다시 확정하게 만들지 않는다. 일반 수동 편성에서 이미 확정한 엔트리는 경기 생성 시 그대로 사용하고, 경매는 경기별 라인업을 한 번 확정한다. 화면에서 BO 전체는 경기/시리즈, 그 안의 한 판은 세트로 구분한다.
- 하드 피어리스는 이전 경기의 실제 사용 챔피언을 기준으로 안내하며, 위반을 이유로 ROFL 업로드나 결과 등록을 막지 않는다.

## Code Comments

- 직접 관리하는 코드와 설정은 공백 4칸 들여쓰기를 사용한다. `.editorconfig`와 Oxfmt 설정을 따르고 `pnpm check:format`으로 확인한다. 잠금 파일과 생성 산출물은 생성 도구의 형식을 유지한다.

- 코드 주석은 한국어로 작성한다. 한 줄·블록 주석, JSDoc/TSDoc, 테스트·설정·SQL의 설명 주석에 모두 적용하며, 주석을 추가하거나 수정할 때 이 규칙을 따른다.
- 식별자, 공식 기술명, URL, 컴파일러·린터 등의 도구 지시문은 원문을 유지한다.

## 변경 반영

- 사용자의 전체 로직 테스트 중에는 지적 사항을 로컬에 모아 수정·검증한다. 개별 수정마다 push하거나 GitHub Actions·배포를 실행하지 않으며, 모인 지적 사항을 모두 처리한 뒤 한 번에 반영한다.

## Frontend Implementation

- 반복되는 UI·동작은 역할 단위의 컴포넌트로 모아 코드 중복을 줄인다. 실제 반복과 공통 책임이 확인된 범위만 공통화하며, 줄 수를 줄이기 위한 과도한 추상화나 읽기 어려운 축약은 피한다.
- UI는 Tailwind CSS와 네이티브 HTML 요소(`<dialog>`, Popover API, 폼 컨트롤)로 구현한다. STDF를 포함한 UI 컴포넌트 라이브러리를 추가하지 않는다.
- 버튼·입력·다이얼로그 같은 서비스 공통 프리미티브는 `apps/web/src/lib/components/common/`에 한 번만 만들고 화면에서 재사용한다.
- 페이지는 화면 조립, 컴포넌트는 표현과 상호작용, 라우트의 데이터 로딩은 데이터 준비를 담당한다. 컴포넌트는 필요한 데이터를 전달받아 사용하며 목 데이터나 API의 구체적인 조회 방식에 의존하지 않는다.
- 색상·폰트·간격 등 반복되는 디자인 값은 Tailwind `@theme` 전역 토큰으로 관리한다. 개별 화면의 CSS 예외는 필요한 범위로 제한한다.
- 화면을 설계할 때 정상·로딩·빈 데이터·오류·비활성 상태를 함께 고려하고 해당 기능에 필요한 상태를 제공한다.
- 반응형 배치와 접근성을 처음부터 고려한다. 모바일 화면, 키보드 조작, 보이는 포커스, 입력 라벨과 접근 가능한 이름을 확인한다.

## Frontend Mock Data

- 프론트 목 데이터는 `apps/web/src/lib/mocks/`에서 관리하며 페이지·컴포넌트 안에 흩어 놓지 않는다.
- 준비 단계에서는 보관 위치만 정한다. 실제 데이터·타입·조회 함수는 해당 화면을 구현할 때 필요한 만큼 추가한다.

## Web UI and Content Rules

- Evaluate the complete rendered page, including the shared header, body, footer, menus, and dialogs.
- **One function, one control:** provide one user-operable control for the same action and target on a page, including settings and navigation destinations. Do not duplicate it in another region or under a different label. Reusing the same component source does not justify rendering the same control multiple times.
- **One explanation, one place:** state each fact or instruction once, where it is needed. Paraphrasing it in a heading, subtitle, card, help text, tooltip, or notice still counts as duplication.
- Desktop and mobile variants must be mutually exclusive; two versions of the same control or explanation must never be simultaneously visible, keyboard-accessible, or operable.
- Add UI and copy only when they support a distinct user action, decision, or necessary feedback. Do not fill space with redundant cards, badges, descriptions, repeated status messages, speculative links, or controls without a working purpose. Keep implementation and development details out of product screens.
- Labels, accessible names, and result feedback must serve their own interaction purpose, without repeating an existing explanation.
- Before completing web work, review the rendered page in each relevant viewport and interaction state. Check for duplicate operations and repeated meaning across shared components and page content; consolidate or remove them. Do not treat different wording or separate component files as proof that the UI is distinct.

## Application Structure

- `apps/web`: SvelteKit full-stack application.
- `apps/bot`: Bot application.
- `deploy/`: Deployment configurations.
