<script lang="ts">
    import auctionGif from '#lib/assets/docs/auction.gif';
    import auction from '#lib/assets/docs/auction.png';
    import bracket from '#lib/assets/docs/bracket.png';
    import cancel from '#lib/assets/docs/cancel.png';
    import formationGif from '#lib/assets/docs/formation.gif';
    import formation from '#lib/assets/docs/formation.png';
    import recruitGif from '#lib/assets/docs/recruit.gif';
    import recruit from '#lib/assets/docs/recruit.png';
    import roflGif from '#lib/assets/docs/rofl.gif';
    import rofl from '#lib/assets/docs/rofl.png';
    import { SERVICE_NAME } from '#lib/branding.ts';
    import AccessibleAccordion from '#lib/components/common/AccessibleAccordion.svelte';
    import DocExample from '#lib/components/docs/DocExample.svelte';
    import DocLayout from '#lib/components/docs/DocLayout.svelte';
    import DocSection from '#lib/components/docs/DocSection.svelte';
    import { docHeadings } from '#lib/components/docs/toc.ts';
    import SitePageHead from '#lib/components/layout/SitePageHead.svelte';

    // 모든 장을 한 문서로 이어 읽는다. 장 링크(#id)는 공유·뒤로 가기·인쇄를 브라우저 기본 동작에 맡긴다.
    const titles = {
        recruit: '모집 참여',
        teams: '팀 편성',
        bracket: '대진',
        rofl: 'ROFL 업로드',
        operations: '되돌리기·중도 종료',
        faq: '자주 묻는 질문'
    };
    const sections = docHeadings(titles);

    const FAQ = [
        {
            q: '진영이나 순서를 무작위로 고를 수 있나요?',
            a: '서버 메뉴의 미니게임에서 코인토스, 사다리, 룰렛을 사용할 수 있어요. 추첨 결과는 내 화면에만 표시돼요. 실제 경기의 블루·레드 팀은 대진 화면에서 따로 정해 주세요.'
        },
        {
            q: 'ROFL을 올렸는데 기록되지 않았어요.',
            a: '업로드 창의 파일 칸에 이유가 표시돼요. 파일이 손상됐거나 출전자·포지션·팀·승패를 확인할 수 없으면 기록하지 않아요. 경기 상태가 바뀌었거나 연결이 끊겼다면 창을 닫은 뒤 경기 화면에서 실제로 기록됐는지 확인해 주세요.'
        },
        {
            q: '같은 파일을 두 번 올리면 어떻게 되나요?',
            a: '같은 결과를 중복으로 기록하지 않아요. 이미 등록된 파일이라는 안내가 나오면 경기 화면에서 저장된 세트를 확인해 주세요. 마지막 세트를 취소했다면 새로고침 후 같은 세트에 같은 파일을 다시 올려 복구할 수 있어요.'
        },
        {
            q: '승패를 직접 입력할 수는 없나요?',
            a: '결과는 ROFL 파일로만 기록해요. 직접 입력으로 결과를 바꾸는 기능은 없어요.'
        },
        {
            q: '하드 피어리스에서 이미 쓴 챔피언을 골랐어요.',
            a: '경기 화면에 피어리스 표시가 붙고 다음 세트에서 쓸 수 없는 챔피언 목록에 안내돼요. 업로드나 결과 기록은 막지 않아요.'
        },
        {
            q: '선발이 아니라 대기로 표시돼요.',
            a: '일반 참가로 대기 중이면 운영자가 배정해요. 늦게 올 때는 Discord 모집 글의 ‘늦게 합류 · 시각 변경’에서 현재와 예정 시작보다 늦은 한국 시각을 입력하세요. 이미 선발됐다면 대기로 변경할 때 자리를 반납해요. 모집 중에는 합류 시각이 지난 뒤 빈자리가 생기면 자동으로 선발돼요.'
        }
    ];
</script>

<SitePageHead
    path="/docs"
    title={`롤 내전 이용 안내 | ${SERVICE_NAME}`}
    description="내전 참가 신청부터 수동 팀 편성, 팀장 경매, 대진 진행, ROFL 리플레이 업로드까지 참가자와 운영자가 따라 할 수 있는 이용 안내입니다."
/>

<DocLayout title="이용 안내" {sections}>
    <DocSection id="recruit" title={titles.recruit}>
        <h3>웹에서 신청하기</h3>
        <p>
            로그인한 뒤 서버의 <strong>내전</strong> 메뉴에서 참가할 내전을 열어요.
            <strong>내 신청</strong>에서 희망 포지션과 Riot 계정을 확인하세요.
            <strong>신청하기</strong>를 누르면 표시된 내용으로 바로 신청돼요. 희망 포지션이나 연결된 Riot
            계정을 바꾸려면 <strong>수정</strong>을 누르세요. 희망 포지션을 2~4개 고르면
            <strong>주 포지션</strong>을 정할 수 있어요. 주 포지션은 명단에 맨 먼저 표시돼요. 다섯 개를 모두
            고르면 <strong>포지션 무관</strong>이에요.
        </p>
        <DocExample
            title="참가 신청 후 미드를 주 포지션으로 지정"
            alt="신청 수정 창에서 탑과 미드를 체크하고 주 포지션으로 미드를 선택한 화면"
            still={recruit}
            gif={recruitGif}
            width={1008}
            height={536}
        />
        <p>
            선발 자리가 남아 있으면 <strong>선발됨</strong>, 다 찼으면 <strong>대기 중</strong>으로 표시돼요.
            모집이 끝나기 전에는 <strong>신청 철회</strong>도 가능해요.
        </p>
        <h3>Discord에서 신청하기</h3>
        <p>
            모집 글에서 <strong>참가하기</strong>를 누르고 희망 포지션을 골라 제출하세요. 늦게 합류할 때도
            여러 라인을 고를 수 있어요. 비워 두면 <strong>상관없음</strong>으로 신청돼요. 웹 사전 가입이나
            Riot 계정 연결은 필요하지 않아요.
        </p>
    </DocSection>
    <DocSection id="teams" title={titles.teams}>
        <p>
            운영자가 내전 화면의 <strong>편성 방식</strong>에서 수동 편성과 경매 중 하나를 골라요. 모집 중에
            미리 골라 둘 수 있고, 팀 편성을 확정하기 전까지 바꿀 수 있어요. 편성을 시작한 뒤 방식을 바꾸면
            기존 배치나 경매 결과의 적용을 해제하고 새 방식으로 다시 준비해요.
        </p>
        <p>
            방식을 고르면 내전 제목 아래 <strong>팀 편성</strong> 메뉴를 사용할 수 있어요. 모집을 마감하면 해당
            작업판으로 이동하며, 참가자도 여기서 진행 상황을 볼 수 있어요. 팀 이름은 포로팀·칼날부리팀처럼 자동으로
            붙어요.
        </p>
        <h3>수동 편성</h3>
        <p>
            <strong>미배정</strong> 목록의 MMR은 희망 포지션 중 가장 높은 점수예요. 참가자를 고르면 화면 위에
            희망 포지션이 표시돼요. 원하는 팀의 포지션에서 <strong>여기에 배치</strong>를 누르거나 자리로 직접
            끌어 놓으세요. 배치한 뒤에는 해당 포지션의 MMR이 표시돼요. 이미 사람이 있는 자리를 고르면 두
            사람이 서로 자리를 바꿔요.
        </p>
        <DocExample
            title="달빛소나타를 1팀 탑에 배치"
            alt="왼쪽 미배정 명단에서 달빛소나타를 고르면 오른쪽 두 팀의 포지션마다 배치 버튼이 나타나는 화면"
            still={formation}
            gif={formationGif}
            width={1008}
            height={451}
        />
        <p>
            모두 배치하고 <strong>편성 확정</strong>을 누르면 대진 화면으로 이동해요. 2팀 내전도 대진 화면에서
            시작해요.
        </p>
        <h3>경매</h3>
        <p>
            운영자가 팀장과 팀별 시작 포인트를 정한 뒤 경매를 시작해요. 팀장을 추첨하려면 <strong
                >핀볼 추첨</strong
            >에서 제외할 사람을 고르고 <strong>추첨 시작</strong>을 누르세요. 결과를 확인한 뒤
            <strong>팀장 배정</strong>을 눌러요.
        </p>
        <ol>
            <li><strong>다음 후보</strong>를 눌러 경매할 참가자를 불러요.</li>
            <li>
                팀별 입찰가를 입력하거나 <strong>−50</strong>·<strong>−10</strong>·<strong>+10</strong
                >·<strong>+50</strong> 버튼으로 조정해요.
            </li>
            <li>
                영입할 팀의 <strong>낙찰</strong>을 누르세요. 영입할 팀이 없으면 <strong>유찰</strong>을
                눌러요.
            </li>
        </ol>
        <DocExample
            title="1팀이 Ari를 20P에 영입"
            alt="1팀의 입찰가를 10P씩 두 번 올리고 낙찰하면 남은 포인트가 100P에서 80P로 줄어드는 화면"
            still={auction}
            gif={auctionGif}
            width={1008}
            height={530}
        />
        <ul>
            <li>
                현재 후보는 팀으로 끌거나 후보 목록의 <strong>수동 배치</strong>로 가격 없이 배치할 수 있어요.
            </li>
            <li>유찰된 후보도 후보 목록에서 다시 올리거나 팀에 바로 배치할 수 있어요.</li>
        </ul>
        <p>모든 팀이 다 차면 경매가 끝나고 대진 화면으로 이동해요.</p>
    </DocSection>
    <DocSection id="bracket" title={titles.bracket}>
        <p>
            경매 대진에서는 팀을 1세트 블루·레드 자리에 끌어 놓거나, 팀을 선택한 뒤 자리를 눌러요. 같은 경기의
            반대 자리로 옮기면 두 팀의 진영이 바뀌어요. 수동 편성은 양 팀을 배치한 뒤 블루 팀을 골라요.
            라운드별 경기 방식을 정하고 <strong>대진 확정·내전 시작</strong>을 눌러요.
        </p>
        <ul>
            <li>2팀은 결승 한 경기예요.</li>
            <li>4팀은 준결승 두 경기의 승자끼리 결승을 치러요.</li>
        </ul>
        <p>진출 팀이 정해진 결승이나 다음 세트의 블루 팀은 경기 상세에서 정해요. 나머지 팀은 레드예요.</p>
        <DocExample
            title="2팀 내전의 결승 대진"
            alt="진행 중인 3전 2선승 결승에서 두 팀의 선수 명단과 점수를 함께 보여 주는 대진표"
            still={bracket}
            width={1008}
            height={174}
        />
        <p>
            내전이 끝나면 <strong>결과</strong> 메뉴에서 경기별 점수와 진출 결과를 볼 수 있어요. 한 경기로 끝난
            내전은 기록된 세트가 있는 경기 상세로 바로 이동해요.
        </p>
    </DocSection>
    <DocSection id="rofl" title={titles.rofl}>
        <p>
            수동 편성에서 확정한 팀·포지션은 경기에 자동 적용돼요. 경매는 운영자가 경기 화면에서 출전 라인업을
            한 번 확정해요. 한 경기의 모든 세트는 같은 라인업을 사용하며, 서버 관리자와 그 경기에 확정된
            출전자가 결과를 등록할 수 있어요.
        </p>
        <ol>
            <li>세트가 끝나면 League of Legends 클라이언트에서 리플레이 파일(.rofl)을 저장해요.</li>
            <li>
                내전의 <strong>대진·경기</strong>에서 진행 중인 경기를 열고 <strong>ROFL 업로드</strong>를
                눌러요.
            </li>
            <li>
                세트 번호를 확인하고 <strong>ROFL 선택</strong>에서 해당 세트의 파일 하나를 골라요. 파일은
                64MB 이하여야 해요.
            </li>
            <li>
                실제 블루 팀을 선택하고 양 팀 진영이 맞다는 항목에 체크한 뒤 <strong>미리보기</strong>를
                눌러요.
            </li>
            <li>
                승패, 출전자와 Riot 계정을 확인하세요. 맞으면 <strong>이대로 등록</strong>을 누르고, 잘못 고른
                파일이나 진영은 <strong>수정</strong>을 눌러 바꿔요.
            </li>
        </ol>
        <DocExample
            title="블루 1팀의 1세트 승리 기록"
            alt="선택한 ROFL 파일 아래에서 블루 1팀과 레드 2팀의 진영을 확인하고 미리보기를 여는 화면"
            still={rofl}
            gif={roflGif}
            width={1008}
            height={752}
        />
        <p>등록한 세트는 바로 기록되고 한 팀이 과반을 이기면 경기가 끝나요. 원본 파일은 보관하지 않아요.</p>
        <p>
            첫 ROFL 결과를 기록할 때 확정 출전 정보와 선택한 블루 팀을 기준으로 Riot 계정이 연결돼요. 서버별
            연결 계정은 <strong>내 정보</strong>에서 확인할 수 있어요.
        </p>
    </DocSection>
    <DocSection id="operations" title={titles.operations}>
        <p>
            경기 시작 전에는 대진 화면에서 팀 편성을 다시 열 수 있어요. 대진과 진영 선택은 해제되지만 수동
            배정은 그대로 남아요. 경매도 팀장·영입·잔여 포인트를 유지해요. 마지막 영입을 잘못했다면 경매
            화면에서 직전 작업을 되돌리세요. 변경할 내용이 없으면 <strong>경매 편성 확정</strong>으로 대진에
            돌아가세요.
        </p>
        <p>
            모집까지 다시 열면 편성 방식만 유지하고 기존 배정은 지워요. 다른 단계로 돌아갈 때는 다음 차이를
            확인하세요.
        </p>
        <ul>
            <li>
                <strong>방식 다시 고르기</strong>를 누르면 지금까지의 편성을 지우고 편성 방식 선택으로
                돌아가요. 수동 편성과 경매(준비·진행 중) 모두에서 쓸 수 있어요.
            </li>
            <li>
                <strong>팀장 다시 정하기</strong>를 누르면 진행 중인 경매의 낙찰·유찰·수동 배치를 되돌리고
                팀장·시작 포인트 설정으로 돌아가요. 지금 설정은 남아 있어 고친 뒤 다시 시작하면 돼요.
            </li>
        </ul>
        <p>
            남은 경기를 치르지 않고 끝내려면 <strong>중도 종료</strong>를 써요. 5전 3선승 결승을 1:1에서
            끝내도 기록된 세트와 점수는 전적에 남고, 승자는 정하지 않아요. 잘못 끝냈다면
            <strong>진행 중으로 되돌리기</strong>로 다시 열 수 있어요.
        </p>
        <h3>마지막 세트 정정</h3>
        <p>
            서버 관리자는 결과표 아래에서 <strong>마지막 세트 취소</strong>를 눌러 결과와 MMR 반영을 취소할 수
            있어요. 이후 경기나 점수 변경 때문에 취소할 수 없다면 이유가 표시돼요. 취소한 기록은 남고, 올바른
            결과의 새 ROFL 파일을 등록하면 같은 세트 번호로 기록돼요. 같은 파일을 복구할 때는 기존에 기록한
            블루 팀을 유지해야 해요.
        </p>
        <DocExample
            title="세트 취소 전 확인창"
            alt="마지막 세트 취소 창에서 확인을 누르면 해당 세트의 결과와 MMR 반영이 취소돼요."
            still={cancel}
            width={576}
            height={186}
        />
    </DocSection>
    <DocSection id="faq" title={titles.faq}>
        <div class="mt-3">
            <AccessibleAccordion items={FAQ.map((item) => ({ title: item.q }))} border="solid">
                {#snippet children(_item: unknown, index: number)}
                    <p class="mt-0! pb-3 text-sm">{FAQ[index]?.a}</p>
                {/snippet}
            </AccessibleAccordion>
        </div>
    </DocSection>
</DocLayout>
