# 커스텀 경매 등장 영상 제작

**연출 한 종류당 영상 하나를 만든다.** 배경·인물·동작·효과는 영상에, 선수 마크·초상·칭호·닉네임·문구는 웹에 둔다. 같은 영상으로 여러 선수를 호명할 수 있고, 프로필이 바뀌어도 다시 생성하지 않는다. 경매 중에는 생성 API를 호출하지 않는다.

## 1. 아이디어 확정 및 이미지 프롬프트(IP)

등장 주체, 재생 시간(기본 5초), 핵심 사건, 시작과 끝의 차이, 칭호와 한 줄 문구를 정한다. 이 공통 아이디어를 바탕으로 **시안마다 대표 장면 한 장**을 묘사하는 `IP`를 쓴다. 주인공의 외형·소품, 배경, 색감·조명, 카메라 높이와 구도를 구체적으로 적는다. 시간에 따른 동작은 4단계에서 쓴다.

프롬프트와 단계별 산출물은 `artifacts/fal-i2v/<연출 키>/`에 보관한다. 직접 만든 원화나 사용 권한이 있는 자료만 쓴다. 업로드 URL을 아는 사람은 파일을 볼 수 있으므로 실제 선수 사진·이름·서버 정보·화면 캡처는 외부 생성 서비스에 보내지 않는다.

## 2. 콘셉트 아트 생성 및 키 이미지 선택(I0)

1. 새 콘셉트를 만들거나 다시 잡을 때마다 **기본 내장 OpenAI Imagegen으로 최소 3안**을 만든다. 같은 그림의 색상만 바꾸지 않고 화풍·인물 디자인·구도 등에서 선택할 차이를 둔다.
2. 시안별 폴더에 `IP.txt`와 `I0.png`를 보관한다. A·B·C처럼 구분해 이미지와 차이점, 로컬 파일 경로를 함께 보여 준다.
3. **사용자가 한 장을 선택해야** 그 원화를 `I0`로 확정하고 3단계로 넘어간다. 이미 선택한 원화로 작업을 재개할 때는 다시 생성하지 않는다.

`I0`는 외형 기준이지 영상의 첫 프레임이나 마지막 프레임이 아니다.

## 3. 첫 프레임(Ii)과 마지막 프레임(If) 생성

확정한 `I0`를 공통 참조로 아래 두 장을 각각 만든다. 인물·의상·소품·공간은 일치시키고, 자세·조명·카메라 거리는 연출에 맞춰 바꾼다.

- `Ii`는 사건이 일어나기 **전**의 첫 장면이다. 핵심 동작이 이미 끝난 자세로 시작하지 않는다.
- `If`는 사건이 끝난 **후** 선수 카드를 띄울 장면이다. 왼쪽에 주인공을 놓고 얼굴 중심을 화면 너비의 45% 이내로 맞춘다. 오른쪽 **가로 60~90%, 세로 14~72%**에는 얼굴·몸·무기·강한 섬광·큰 파편이 들어가지 않게 한다.

두 장을 같은 크기의 16:9 불투명 PNG(예: 1920×1080)로 내보낸다. 카드나 가림막 없이 나란히 보고, 두 장만으로 의도한 변화가 읽히는지 확인한다. 세로 화면에서도 얼굴과 주요 동작이 남아야 한다. `I0`를 단순히 확대하거나 색만 바꿔 동작 전후를 대신하지 않는다.

**다이아의 왕 예시 — 천상의 집행자:** `I0`는 왕관형 투구와 은갑옷, 남색 망토를 걸친 기사왕이다. `Ii`에서는 마스터를 상징하는 보랏빛 하늘에 떠 있다. `If`에서는 하늘이 닫히고, 한쪽 무릎을 꿇은 기사왕의 대검 주위로 푸른 다이아몬드 결정이 솟아 있다.

## 4. 동영상 프롬프트(VP) 생성

`Ii`와 `If`를 확정한 뒤 두 장 사이의 동작과 카메라 이동을 `VP`로 작성한다. `@Image1`은 `Ii`, `@Image2`는 `If`다. 아래 대괄호 안의 묘사와 동작 시점을 장면에 맞게 바꾼다. **두 프레임과 실제 제출할 `VP` 전문을 함께 검토하고 승인받기 전에는 영상을 생성하지 않는다.**

```text
Start the video exactly on @Image1.
One continuous 5-second shot, no cuts. [Camera height, framing and setting.]
[0-2 seconds] [Visible anticipation and light changes.]
[2-3 seconds] [One decisive action, direction, prop in hand, camera response.]
[3-5 seconds] [Impact and final pose] left of center. Hold the pose as the camera settles. Keep the right third open on the background.
No speech. No music. No subtitles.
End the clip on @Image2: [final pose and prop placement].
```

## 5. 실제 동영상 생성(VO)과 검수

유료 제출 전에 입력·견적·예산을 확인한다. 기본 모델은 **Meta Muse Video 2**다. fal의 `meta/muse-video-2/reference-to-video`에 `prompt`로 승인한 `VP`를, `reference_image_urls`로 **[Ii URL, If URL]** 두 장만 순서대로 전달한다. `duration`과 위 예시의 시간 구간을 확정한 길이에 맞추고 `resolution: "720p"`, `aspect_ratio: "16:9"`를 사용한다.

생성된 원본 영상 `VO`를 요청 설정·식별자, 프레임 비교 시트와 함께 보관한다. 응답을 잃으면 기존 작업을 조회한다. 승인된 영상을 다시 생성하지 않는다.

- Muse의 두 이미지는 고정 프레임이 아니라 참조다. 실제 첫 장면과 끝 장면을 각각 `Ii`, `If`와 대조한다.
- 실제 속도로 재생하고 0.1초 간격으로 핵심 동작과 정지 시각을 확인한다. 인물 복제, 컷 전환, 형태가 녹아 바뀌는 현상, 자막·로고, 마지막 1초의 카메라 움직임이 있는지 본다.
- 선수 마크와 문구를 얹은 검토용 시안은 `VO`와 별도로 만든다. 영상과 카드 공개 시점을 승인받은 뒤 코드에 반영한다.

## 6. 코드에 반영

- 가로 화면에서는 핵심 동작에 맞춰 오른쪽을 어둡게 하고 기존 선수 마크와 정보를 띄운다. 세로 화면에서는 인물을 위에, 카드를 아래에 놓는다. 긴 이름과 사진 없는 프로필도 확인한다. 마크 테두리는 초상 중앙이 비어 있는 투명 이미지로 따로 준비한다. 영상에 카드나 가림막을 굽지 않는다.
- 재생을 시작한 시각을 기준으로 카드 공개 시점을 정한다. 종료 0.65초 전부터 배경이 사라지고, 종료 시 카드가 매물 초상으로 돌아간다. 재생을 건너뛰거나 준비가 1.5초를 넘기거나 재생에 실패하면 즉시 매물로 복귀한다. [입찰 시간과 재경매 규칙](pages/scrims.md)은 바꾸지 않는다.
- **원숭이의 왕 예시:** 화과산 봉우리와 중앙 영석에서 시작해 바위가 터지고 전사가 공중제비를 돈다. 3.2초에 왼쪽으로 여의봉을 내리꽂는다. 오른쪽에는 금고리로 감싼 초상, `원숭이의 왕`, 선수 이름, `하늘도 나를 막을 수 없다.`를 표시한다. 원화는 `valley.webp`에 시작은 `monolith.webp`, 종료는 `sage.webp`를 합성한다. 금고리는 `circlet.webp`다.
- **다이아의 왕 예시:** `artifacts/fal-i2v/diamond-king/celestial-executioner/VO.mp4`에서 2.4초에 검이 땅에 닿는다. 기사가 고개를 드는 3.2초에 다이아 날개(`diamond-wings.webp`)로 감싼 초상과 `다이아의 왕`, 선수 이름, `추락이 아니다. 강림이다.`를 띄운다.
- **우디 예시 — 흔들목마의 무법자:** `artifacts/fal-i2v/woody/rocking-horse-outlaw/v2/VO.mp4`에서 카메라가 뒤로 빠지며 흔들목마 받침이 드러난다. 목마가 카우보이를 올려다본 뒤 3.2초에 보안관 배지(`sheriff.webp`)가 회전하며 등장한다. 3.5초에 초상, 3.7초에 `우디`, 선수 이름, `흔들릴 뿐, 물러서진 않는다.`를 공개한다.
- **메전드 예시 — 1메소를 위한 공중전:** `artifacts/fal-i2v/mejend/meso-hunter/A-kerning/steely/v2/VO.mp4`는 8초다. 전투와 메소 회수 후 6.42초에 메소와 뇌전 수리검을 조합한 마크(`meso.webp`)와 초상, 6.62초에 `메전드`, 선수 이름, `메소로 주문좀 하겠습니다`를 공개한다.

승인된 `VO`만 무음 H.264 MP4로 내보낸다. 첫 화면을 빨리 읽도록 메타데이터를 파일 앞에 둔다. 아래는 저장소 루트에서 실행하는 원숭이의 왕 예시다. 새 연출은 입력 경로와 연출 키를 바꾼다.

```sh
src=artifacts/fal-i2v/monkey-king/clips/r2-muse-flf.mp4
dst=apps/web/src/lib/assets/auction/monkey-king/entrance.mp4
gst-launch-1.0 -q filesrc location="$src" ! decodebin ! videoconvert ! video/x-raw,format=I420 \
    ! x264enc pass=qual quantizer=20 speed-preset=slow key-int-max=48 ! h264parse \
    ! mp4mux faststart=true ! filesink location="$dst"
gst-discoverer-1.0 "$dst"
```

영상은 해당 장면에서만 불러온다. [경매 연출 목록](../../apps/web/src/lib/features/scrims/auction-motion-catalog.ts)에는 선택 정보와 재생 시간, [전체 화면 연출](../../apps/web/src/lib/components/teams/AuctionSpotlight.svelte)에는 배경·마크·공개 시점을 둔다. 초상과 이름은 현재 매물의 공개 정보만 사용한다.

```sh
./scripts/studio shot auction-motion --motion monkey-king --device 1280x720,mobile --docker
./scripts/studio video auction-motion --motion monkey-king --device 1280x720 --reuse-build --docker
./scripts/studio check admin-motion --motion monkey-king --device desktop --theme dark --reuse-build --docker
```

[Studio](studio.md)의 정지 화면에서 마크와 얼굴이 겹치지 않는지, 녹화에서 영상과 카드가 함께 끝나는지 본다. 진행자와 관전자 모두 확인한다. 첫 입력으로 건너뛰기, 동작 줄이기, 영상 로딩 실패, 종료 후 9초부터 줄어드는 입찰 시간도 확인한다. 원본·시안·서명된 URL은 배포하지 않는다.
