# 상계동 실제 보행 지도 데이터 만들기

OpenStreetMap(OSM)에서 상계동의 걸을 수 있는 길을 받아, 경로 계산에 쓰는 그래프(`graph.json`)로 바꾸는 과정이에요. 필요한 건 Node.js(22.18 이상)뿐이고, API 키는 없어도 돼요.

| 파일 | 하는 일 | 커밋 |
|---|---|---|
| `query.overpassql` | Overpass 쿼리 (상계동 범위, 보행로, 지붕·지하·실내 태그, 쉘터, 지하철 출입구) | O |
| `sanggye.osm.json` | Overpass에서 받은 원본 | X (.gitignore) |
| `graph.json` | 경로 그래프 (웹에서 쓰는 결과) | O |
| `graph.geojson` | 확인용 지도 파일 | X (.gitignore) |
| `overrides.json` | 직접 조사한 가림 정보 보정 (있을 때만) | O |

스크립트는 `scripts/` 폴더에 있어요.

- `scripts/fetch-osm.mts`: 쿼리로 원본 받기
- `scripts/build-graph.mts`: 원본 → 그래프 변환 (외부 라이브러리 없음)
- `scripts/build-graph.test.mts`: 변환 규칙 테스트
- `scripts/copy-graph.mts`: `graph.json` → `public/data/graph.json` 복사

## 한 번에 하기

```bash
npm run fetch:osm      # data/sanggye.osm.json 받기 (30초~1분)
npm run build:graph    # data/graph.json, data/graph.geojson 만들기
npm test               # 변환 규칙 테스트
```

웹에서 쓰는 `public/data/graph.json`은 `npm run dev`와 `npm run build`가 시작될 때 자동으로 복사돼요(`predev`, `prebuild`). 그래서 `data/graph.json` 하나만 커밋하면 돼요.

## 1. 범위 확인하고 데이터 받기

범위는 `query.overpassql` 3번째 줄 `bbox:37.6480,127.0520,37.6680,127.0820` 이에요. 순서는 (남, 서, 북, 동)이에요. 이 숫자만 바꾸면 받는 범위와 그래프를 자르는 범위가 같이 바뀌어요(`build-graph`가 이 줄을 읽어요).

눈으로 먼저 보고 싶으면 https://overpass-turbo.eu 에 쿼리를 붙여넣고 **실행(Run)** 을 눌러요. 노원역과 상계역이 모두 들어오는지 확인할 수 있어요.

받는 건 `npm run fetch:osm` 이에요. 터미널에서 직접 받을 때는 User-Agent를 꼭 붙여요. 기본값이면 Overpass가 `406 Not Acceptable`로 거절할 때가 있어요.

```bash
curl -X POST -A "rain-route-dev/0.1" --data-urlencode "data@data/query.overpassql" \
  https://overpass-api.de/api/interpreter -o data/sanggye.osm.json
```

## 2. 지붕 정보가 얼마나 있는지 먼저 눈으로 보기

overpass turbo에서 쿼리를 아래처럼 바꿔 실행하면 지붕·지하·실내 태그가 붙은 길만 보여요. 거의 없는 게 정상이에요. 이게 지붕 데이터 보강의 출발점이에요.

```
[out:json][bbox:37.6480,127.0520,37.6680,127.0820];
(
  way["covered"];
  way["tunnel"]["highway"];
  way["indoor"];
  way["highway"="corridor"];
);
(._;>;);
out body;
```

## 3. 경로 그래프로 변환하기

```bash
npm run build:graph
```

이런 요약이 나와요 (2026-12-11 실제 결과):

```
범위 [남,서,북,동] 37.648, 127.052, 37.668, 127.082 밖은 잘라 냄
노드 1835개, 구간 2509개, 전체 135.9km
  open         135.55km (99.7%)
  roof           0.33km ( 0.2%)
  underground    0.03km ( 0.0%)
연결 덩어리 10개 중 가장 큰 것만 남김 (노드 1835/1860개)
쉘터·출입구 지점 24개 (경로에는 아직 안 들어감, 다음 단계에서 연결)
```

스크립트가 하는 일:

- 걸을 수 있는 길(`footway` `pedestrian` `path` `steps` `living_street` `residential` `service` `unclassified` `tertiary` `secondary` `primary` `corridor` `crossing`)과, 가림 태그가 있는 `highway` 길만 남겨요. `foot=no`, `access=no/private` 는 쿼리에서 빠져요.
- **범위 밖 점은 잘라 내요.** Overpass는 범위에 걸친 길의 점을 범위 밖까지 전부 주는데, 밖에 있는 다른 길은 안 줘요. 그대로 두면 교차점 없는 긴 꼬리(최대 2.3km)가 생겨서 잘라요.
- 길이 만나는 교차점에서 구간을 나누고, 위경도로 실제 거리(m)를 계산해요. 계단은 2배 길이로 쳐요.
- 태그를 보고 가림 정도를 붙여요. 규칙은 `coverOf()` 함수 하나만 고치면 바뀌어요.

  | 태그 | cover | kind |
  |---|---|---|
  | `tunnel=building_passage` | 1.0 | passage |
  | `tunnel=yes` 또는 `highway=corridor` (`level`·`layer`가 음수) | 1.0 | underground |
  | `tunnel=yes` 또는 `highway=corridor` (그 밖) | 1.0 | indoor |
  | `indoor=yes/corridor` | 1.0 | indoor |
  | `covered=yes/roof/arcade/colonnade` | 1.0 | roof |
  | `covered=partial` | 0.5 | awning |
  | 없음 | 0 | open |

- 서로 이어지지 않은 작은 조각은 버리고 가장 큰 연결망만 남겨요.

## 4. 결과 확인하기

`graph.json` 옆에 `graph.geojson` 도 같이 생겨요. https://geojson.io 에 이 파일을 끌어다 놓으면 지도 위에 색으로 보여요.

- 파란 선: 비 맞는 길
- 노란 굵은 선: 지붕·지하·실내
- 보라 선: 차양 같은 일부 가림
- 노란 점: 쉘터, 지하철 출입구

이때 확인할 것:

- 노원역 4호선과 7호선 환승통로가 노란 선으로 이어지는지 (아니면 OSM에 없다는 뜻이라 직접 넣어야 해요)
- 큰길 양쪽 보도가 끊기지 않고 이어지는지
- 아파트 단지 안 길이 들어와 있는지

## 5. 손으로 고치기 (overrides)

OSM 원본을 건드리지 않고 특정 길의 가림 정도만 바꾸고 싶으면 `data/overrides.json` 을 만들어요. geojson.io에서 길을 누르면 `osm_way` 번호가 보이니 그 번호를 키로 써요.

```json
{
  "123456789": { "cover": 1.0, "kind": "underground" },
  "987654321": { "cover": 0.5, "kind": "awning" }
}
```

파일이 있으면 `npm run build:graph` 가 자동으로 읽어요. 없으면 보정 없이 만들어요.

이 파일이 곧 "직접 조사한 지붕 데이터"가 돼요. 현장 확인 날짜나 사진 같은 메모를 따로 남겨두면 포트폴리오에서 설명하기 좋아요.

## 참고

- OSM 데이터는 ODbL 라이선스라, 배포할 때 화면에 "© OpenStreetMap contributors" 표기가 필요해요.
- 원래 Python(`build_graph.py`)으로 만들었다가 프로젝트를 TypeScript로 통일하면서 `scripts/build-graph.mts`로 옮겼어요. 규칙은 같고, 범위 자르기만 더했어요.
