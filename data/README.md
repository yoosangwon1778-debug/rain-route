# 1단계: 상계동 실제 보행 지도 데이터 만들기

목표는 OpenStreetMap(OSM)에서 상계동의 걸을 수 있는 길을 받아, 지금 프로토타입이 쓰는 형태의 경로 그래프(`graph.json`)로 바꾸는 것이에요. 필요한 건 브라우저와 Python 3뿐이고, API 키는 없어도 돼요.

같은 폴더에 있는 파일:

- `query.overpassql`: Overpass 쿼리 (상계동 범위, 보행로, 지붕·지하·실내 태그, 쉘터, 지하철 출입구)
- `build_graph.py`: OSM 데이터를 경로 그래프로 바꾸는 스크립트 (외부 라이브러리 필요 없음)

## 1. 범위 확인하고 데이터 받기 (overpass turbo)

1. https://overpass-turbo.eu 에 접속해요.
2. 왼쪽 편집창 내용을 지우고 `query.overpassql` 내용을 붙여넣어요.
3. 오른쪽 위 **실행(Run)** 을 누르면 지도에 길이 그려져요.
4. 범위를 확인해요. 쿼리 3번째 줄 `bbox:37.6480,127.0520,37.6680,127.0820` 이 (남, 서, 북, 동) 좌표예요. 노원역과 상계역이 모두 들어오는지 보고, 넓히거나 좁히고 싶으면 이 숫자만 바꿔서 다시 실행하면 돼요. 처음엔 작게 시작하는 게 좋아요.
5. **내보내기(Export) → 원본 데이터(raw OSM data)** 를 눌러 JSON으로 받아요. 파일 이름은 `sanggye.osm.json` 으로 저장해요.

터미널이 편하면 이 방법도 돼요:

```bash
curl -X POST --data-urlencode "data@query.overpassql" \
  https://overpass-api.de/api/interpreter -o sanggye.osm.json
```

## 2. 지붕 정보가 얼마나 있는지 먼저 눈으로 보기

overpass turbo에서 쿼리를 아래처럼 바꿔 실행하면 지붕·지하·실내 태그가 붙은 길만 보여요. 아마 거의 없을 텐데, 그게 정상이에요. 이게 3단계(지붕 데이터 보강)의 출발점이에요.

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

받은 파일을 `build_graph.py` 와 같은 폴더에 두고 실행해요.

```bash
python3 build_graph.py sanggye.osm.json graph.json
```

이런 요약이 나와요 (숫자는 예시):

```
노드 1840개, 구간 2610개, 전체 62.3km
  open          60.10km (96.5%)
  underground    1.20km ( 1.9%)
  indoor         0.70km ( 1.1%)
  roof           0.30km ( 0.5%)
쉘터·출입구 지점 35개 (경로에는 아직 안 들어감, 2단계에서 연결)
```

스크립트가 하는 일:

- 보도, 횡단보도, 골목, 일반 도로처럼 걸을 수 있는 길만 남기고 `foot=no`, `access=private` 는 빼요.
- 길이 만나는 교차점에서 구간을 나누고, 위경도로 실제 거리(m)를 계산해요. 계단은 2배 길이로 쳐요.
- 태그를 보고 가림 정도를 붙여요. `tunnel=yes`, `indoor=yes`, `highway=corridor`, `covered=yes` 는 1.0, `covered=partial` 은 0.5, 나머지는 0이에요. 규칙은 `cover_of()` 함수 하나만 고치면 바뀌어요.
- 서로 이어지지 않은 작은 조각은 버리고 가장 큰 연결망만 남겨요.

## 4. 결과 확인하기

`graph.json` 옆에 `graph.geojson` 도 같이 생겨요. https://geojson.io 에 이 파일을 끌어다 놓으면 지도 위에 색으로 보여요.

- 파란 선: 비 맞는 길
- 노란 굵은 선: 지붕·지하·실내
- 보라 선: 차양 같은 일부 가림
- 노란 점: 쉘터, 지하철 출입구

이때 확인할 것:

- 노원역 4호선과 7호선 환승통로가 노란 선으로 이어지는지 (아니면 OSM에 없다는 뜻이라 3단계에서 직접 넣어야 해요)
- 큰길 양쪽 보도가 끊기지 않고 이어지는지
- 아파트 단지 안 길이 들어와 있는지

## 5. 손으로 고치기 (overrides)

OSM 원본을 건드리지 않고 특정 길의 가림 정도만 바꾸고 싶으면 `overrides.json` 을 만들어요. geojson.io에서 길을 누르면 `osm_way` 번호가 보이니 그 번호를 키로 써요.

```json
{
  "123456789": { "cover": 1.0, "kind": "underground" },
  "987654321": { "cover": 0.5, "kind": "awning" }
}
```

```bash
python3 build_graph.py sanggye.osm.json graph.json overrides.json
```

이 파일이 곧 "직접 조사한 지붕 데이터"가 돼요. 현장 확인 날짜나 사진 같은 메모를 따로 남겨두면 포트폴리오에서 설명하기 좋아요.

## 다 됐으면

`graph.json` 과 요약 출력, 그리고 geojson.io 화면 캡처를 이 스레드에 올려주세요. 그다음에 프로토타입의 도식 지도를 실제 좌표 기반으로 바꾸는 작업을 이어서 하면 돼요.

## 참고

- OSM 데이터는 ODbL 라이선스라, 배포할 때 화면에 "© OpenStreetMap contributors" 표기가 필요해요.
- 이 스크립트는 예시 데이터로만 테스트했어요. 실제 상계동 데이터에서 이상한 결과가 나오면 출력과 함께 알려주세요.
