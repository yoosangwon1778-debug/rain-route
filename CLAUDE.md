# CLAUDE.md

## 프로젝트
비 오는 날 우산 없이 걸을 때 덜 젖는 보행 경로를 찾아주는 포트폴리오용 웹앱. 범위는 노원구 상계동부터 시작해 나중에 확장한다. 사용자와의 대화와 UI 문구는 한국어.

## 작업 방식
- Claude는 `git commit` · `git push`를 절대 하지 않는다. 커밋은 사용자가 직접 한다.
- 단계마다 끝나면 무엇을 바꿨는지 짧게 알리고, 그 단계에 맞는 커밋 메시지를 **한국어 한 줄로 하나만** 제안한다 (본문·여러 안 없이).
- 사용자가 "커밋했다"고 말하면 다음 단계로 넘어간다.
- 모르는 것이 있거나 결정이 필요하면 멈추고 묻는다.

## 기술 스택 (결정됨)
- Next.js (App Router) + TypeScript로 처음부터 시작한다. JS나 Vite를 거치지 않는다.
- 지도: 카카오맵 (`react-kakao-maps-sdk`, 클라이언트 컴포넌트, dynamic import로 SSR 끔). 바탕 지도만 카카오, 경로 계산은 OSM 그래프. 키는 `.env.local`의 `NEXT_PUBLIC_KAKAO_MAP_KEY`(JavaScript 키, 값은 어디에도 적거나 출력하지 않음), 카카오 개발자 콘솔에 도메인(http://localhost:3000, 배포 주소) 등록 필요. 화면에 "경로 데이터 © OpenStreetMap contributors" 표기 유지.
- 기상청 API는 Next.js API 라우트(Route Handler)로 프록시, 키는 환경변수.
- 배포: Vercel.
- prototype/index.html 의 경로 계산 로직을 TypeScript 모듈(lib/routing.ts 등)로 옮기고, graph.json 형태를 타입으로 정의한다.
- Next.js 16 프로젝트는 레포 루트에 만들어져 있다 (Tailwind 없음, CSS Modules/일반 CSS, ESLint). prototype/, data/ 는 유지.
- 데이터 스크립트도 TypeScript(`scripts/*.mts`)로 통일했다. Python은 쓰지 않는다. Node 22.18+ 가 `.mts`를 바로 실행한다(타입 지우기, 그래서 tsconfig `erasableSyntaxOnly`: enum·namespace 같은 문법 금지).

## 핵심 컨셉 (결정됨)
- 최단 경로 vs 덜 젖는 경로를 나란히 보여준다.
- "돌아가도 괜찮은 시간" 슬라이더(0~10분)로 우회 허용치를 정한다.
- 결론 문장 예: "2분 더 걸으면 비 맞는 거리가 70% 줄어요".
- UI 작업 시 frontend-design 스킬을 사용한다 (사용자 요청).

## 경로 알고리즘 (`lib/routing.ts`, 원본은 prototype/index.html)
- 그래프 타입은 `lib/types.ts` (스크립트와 웹이 같이 씀). Dijkstra는 이진 힙 우선순위 큐. 테스트 `lib/routing.test.mts`.
- package.json `"type": "module"` (Node가 `lib/*.ts`를 테스트에서 바로 불러오게).
- 각 구간에 가림 정도 cover(0~1): 실내·지하·지붕 1.0, 버스 쉘터 0.8, 차양 0.5, 없음 0.
- 비용 = 길이 + λ · 길이 · (1 − cover). λ 를 여러 값(0~80)으로 돌려 후보 경로를 모으고, 시간 ≤ 최단 + 허용 우회 중 비 맞는 거리 최소를 고른다.
- 개선이 30m 또는 10% 미만이면 최단 경로를 유지한다.
- 걷는 속도 75m/분, 계단은 길이 2배. 맞는 빗물 어림 = 강수량(mm/h) × 노출 시간 × 0.15㎡.

## 데이터
- `data/query.overpassql`: 상계동 bbox (37.6480,127.0520,37.6680,127.0820) 보행로 + covered/tunnel/indoor + 쉘터 + 지하철 출입구.
- 실행 순서: `npm run fetch:osm`(→ `data/sanggye.osm.json`) → `npm run build:graph`(→ `data/graph.json` + 확인용 `data/graph.geojson`) → `npm test`.
- `scripts/fetch-osm.mts`: Overpass 요청. User-Agent가 없거나 기본값이면 406으로 거절당하니 헤더를 붙인다.
- `scripts/build-graph.mts`: Overpass JSON → `graph.json` (nodes, edges{a,b,len,cover,kind,name,osm_way,geom}, pois). 외부 라이브러리 없음. 범위(bbox)는 `query.overpassql`에서 읽어 **범위 밖 점을 잘라 낸다** (Overpass가 걸친 길의 바깥 점까지 줘서 교차점 없는 긴 꼬리가 생기기 때문).
- 그래프 만드는 순서: OSM 구간 → 가장 큰 연결망만 → 쉘터 반영 → 직접 넣은 길 붙이기 (뒤 두 개가 본 연결망에 붙게).
- 쉘터 POI(현재 2개)는 가장 가까운 구간(30m 이내)을 잘라 10m만 cover 0.8, kind `shelter`.
- 건물 출입구(`entrance=*`, 비상구·차고·출입 금지 제외)도 받아 `building_entrance` POI로 두고, 지하철 출입구와 똑같이 실내·지하 길의 입구로 쓴다(`ENTRANCE_KINDS`). 이름은 붙은 건물 이름으로 "909동 입구"(숫자만이면 "동"을 붙임).
- 지하철 출입구 22개는 POI로 둔다 (결정됨, 12/11). 지하·실내 manual-edge(kind가 `ENCLOSED_KINDS` = indoor·underground·passage)의 끝에서 60m 안에 있으면 그 출입구에 붙이고, 출입구 노드는 가까운 보도와 `source: "entrance"` 짧은 구간으로 잇는다. 출입구 POI에 `node`가 생긴다. 실내·지하로 들어가는 경로에는 입구가 반드시 있어야 한다(사용자 요청).
- `data/manual-edges.json`: OSM에 없는 길(환승통로, 연결통로). 좌표 목록 + cover + kind + name + memo{checked_on, source, note}. 양 끝은 가장 가까운 기존 노드에 붙고, 50m 넘게 떨어지면 경고. 지금은 노원역 4·7호선 환승통로 하나(대략 좌표, 사용자가 나중에 현장 확인).
- 가림 판정 규칙은 `coverOf()` 한 곳. 수동 보정은 `data/overrides.json` (OSM way id → {cover, kind}), 있으면 자동으로 읽는다.
- 웹용 사본 `public/data/graph.json`은 `predev`/`prebuild`가 `scripts/copy-graph.mts`로 복사한다. `public/data/`는 커밋하지 않는다.
- OSM의 지붕 태그는 매우 드물다. 수동 보강이 이 프로젝트의 차별점이다.
- 원본 `*.osm.json`, `graph.geojson` 은 커밋하지 않는다(.gitignore). `graph.json`, `overrides.json` 은 커밋한다.

## 현재 단계
- 완료: Next.js 프로젝트 생성, 상계동 graph.json 생성(노드 1,841 · 구간 2,516 · 136.2km), 경로 로직 `lib/routing.ts` 이전 + 쉘터·직접 넣은 길, 지도 화면.
- 지도 화면: `app/page.tsx` → `components/RouteApp.tsx`(상태, `/data/graph.json` fetch) → `components/RainMap.tsx`(카카오맵, `next/dynamic` `ssr: false`, 키가 없거나 SDK가 안 뜨면 원인 안내를 지도 자리에 띄움). 최대 확대(level 1)까지 허용, 경로 선에는 진한 테두리(카카오 큰길 색과 구분), 비 애니메이션 없음(거슬린다는 의견), 오른쪽 위 "지붕 정보 수집 중" 안내, 강수량은 선택 상자 모의값(빗물 mL 계산에만 씀).
- 출발·도착 고르기: 오른쪽 출발 칸(또는 도착 칸)을 누르고 지도를 한 번 누르면 그 칸이 바뀐다. 칸을 안 누르고 지도를 누르면 안내만 나온다. 고르는 동안 지도 아래쪽에 "지도를 눌러 출발 지정" 안내(취소 버튼), 한 줄 화면(≤900px)에서는 칸을 누르면 지도로 스크롤.
- 경로 표시는 네이버·카카오 도보 길찾기 방식: 고른 경로 하나만 진하게(흰+진한 테두리 위에 구간별 노랑·파랑), 다른 경로는 얇은 회색. 기본은 덜 젖는 경로, 오른쪽 카드나 회색 선을 누르면 바뀐다. 경로가 바뀌면 지도를 경로 전체에 맞춘다. 지도 위 글은 줄인다: 말풍선은 경로 가운데 하나("+2초 · 비 86%↓"), 출입구는 번호만 적힌 작은 배지(출입구 위로 띄워 카카오 지도의 출구 그림을 가리지 않음), 출발·도착은 작은 핀. 지하철·건물 출입구 점은 그리지 않는다(카카오 출구 그림이 보이게). 오른쪽 위 일반 지도/스카이뷰 전환.
- 경로가 지하·실내로 들어가고 나오는 곳은 `routeEntrances()`로, 단계 목록은 `routeLegs()` + `legText()`(lib/routing.ts)로 만든다("걸어서 29m, 비 맞음" → "3번 출구로 들어감" → "노원역 4·7호선 환승통로 267m, 안 젖음" → "2번 출구로 나옴"). 단계를 누르면 지도가 그 구간으로(출입구는 level 1로) 간다. 출구를 모르면 "여기서 들어감 (입구 위치 확인 필요)".
- 기본 출발·도착은 좌표로 저장(`DEFAULT_FROM` · `DEFAULT_TO`, 노원역 3번 출구 쪽 → 2번 출구 쪽)하고 가장 가까운 노드에 붙인다. 환승통로를 지나 덜 젖는 경로가 최단과 다르게 보이는 쌍 (+2초, 86% 감소, 3번 출구로 들어가 2번 출구로 나옴).
- 화면 확인은 헤드리스 크롬 + CDP(모바일 흉내 390×844). `--window-size`만 쓰면 최소 창 너비 때문에 모바일이 잘려 보인다.
- 다음: 5단계 (현재 단계 정리, 구간 종류별 km, 보강할 곳 목록).

## 이후 단계
- 쉘터·지하철 출입구 POI를 가까운 구간에 연결해 cover 반영.
- 기상청 초단기예보(공공데이터포털 serviceKey): 서버 함수(Vercel)로 프록시, 키는 환경변수로만. 위경도→기상청 격자(nx, ny) 변환 필요. RN1(1시간 강수량), PTY(강수형태).
- 배포: Vercel. 화면에 "© OpenStreetMap contributors" 표기.
