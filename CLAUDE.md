# CLAUDE.md

## 프로젝트
비 오는 날 우산 없이 걸을 때 덜 젖는 보행 경로를 찾아주는 포트폴리오용 웹앱. 범위는 노원구 상계동부터 시작해 나중에 확장한다. 사용자와의 대화와 UI 문구는 한국어.

## 작업 방식
- Claude는 `git commit` · `git push`를 절대 하지 않는다. 커밋은 사용자가 직접 한다.
- 단계마다 끝나면 무엇을 바꿨는지 짧게 알리고, 그 단계에 맞는 커밋 메시지(한국어, 한 줄 제목 + 필요하면 본문 몇 줄)를 제안한다.
- 사용자가 "커밋했다"고 말하면 다음 단계로 넘어간다.
- 모르는 것이 있거나 결정이 필요하면 멈추고 묻는다.

## 기술 스택 (결정됨)
- Next.js (App Router) + TypeScript로 처음부터 시작한다. JS나 Vite를 거치지 않는다.
- 지도: react-leaflet 또는 MapLibre (클라이언트 컴포넌트, dynamic import로 SSR 끔).
- 기상청 API는 Next.js API 라우트(Route Handler)로 프록시, 키는 환경변수.
- 배포: Vercel.
- prototype/index.html 의 경로 계산 로직을 TypeScript 모듈(lib/routing.ts 등)로 옮기고, graph.json 형태를 타입으로 정의한다.
- 아직 Next.js 프로젝트는 생성 전. 레포 루트에 create-next-app 으로 만든다 (prototype/, data/ 는 유지).

## 핵심 컨셉 (결정됨)
- 최단 경로 vs 덜 젖는 경로를 나란히 보여준다.
- "돌아가도 괜찮은 시간" 슬라이더(0~10분)로 우회 허용치를 정한다.
- 결론 문장 예: "2분 더 걸으면 비 맞는 거리가 70% 줄어요".
- UI 작업 시 frontend-design 스킬을 사용한다 (사용자 요청).

## 경로 알고리즘 (prototype/index.html 에 구현)
- 각 구간에 가림 정도 cover(0~1): 실내·지하·지붕 1.0, 버스 쉘터 0.8, 차양 0.5, 없음 0.
- 비용 = 길이 + λ · 길이 · (1 − cover). λ 를 여러 값(0~80)으로 돌려 후보 경로를 모으고, 시간 ≤ 최단 + 허용 우회 중 비 맞는 거리 최소를 고른다.
- 개선이 30m 또는 10% 미만이면 최단 경로를 유지한다.
- 걷는 속도 75m/분, 계단은 길이 2배. 맞는 빗물 어림 = 강수량(mm/h) × 노출 시간 × 0.15㎡.

## 데이터
- `data/query.overpassql`: 상계동 bbox (37.6480,127.0520,37.6680,127.0820) 보행로 + covered/tunnel/indoor + 쉘터 + 지하철 출입구.
- `data/build_graph.py`: Overpass JSON → `graph.json` (nodes, edges{a,b,len,cover,kind,name,osm_way,geom}, pois) + 확인용 `graph.geojson`. 외부 라이브러리 없음.
- 가림 판정 규칙은 `cover_of()` 한 곳. 수동 보정은 `overrides.json` (OSM way id → {cover, kind}).
- OSM의 지붕 태그는 매우 드물다. 수동 보강이 이 프로젝트의 차별점이다.
- 원본 `*.osm.json` 은 커밋하지 않는다(.gitignore). `graph.json`, `overrides.json` 은 커밋한다.

## 현재 단계
1단계: Overpass로 상계동 데이터를 받아 `build_graph.py` 로 graph.json 을 만들고, 프로토타입의 도식 그래프를 실제 좌표 그래프 + Leaflet 지도로 바꾸는 중.

## 이후 단계
- 쉘터·지하철 출입구 POI를 가까운 구간에 연결해 cover 반영.
- 기상청 초단기예보(공공데이터포털 serviceKey): 서버 함수(Vercel)로 프록시, 키는 환경변수로만. 위경도→기상청 격자(nx, ny) 변환 필요. RN1(1시간 강수량), PTY(강수형태).
- 배포: Vercel. 화면에 "© OpenStreetMap contributors" 표기.
