/**
 * graph.json 형태. scripts/build-graph.mts 가 만들고, 웹(lib/routing.ts)이 읽는다.
 * 타입과, 스크립트·웹이 같이 쓰는 작은 상수·함수만 둔다.
 */

/** [위도, 경도] */
export type LatLon = [number, number];

/** 가림 종류 */
export type CoverKind =
  | "open" // 비 맞음
  | "awning" // 차양 (0.5)
  | "shelter" // 버스정류장 쉘터 (0.8)
  | "roof" // 지붕·고가 아래 (1.0)
  | "indoor" // 실내 (1.0)
  | "underground" // 지하 (1.0)
  | "passage"; // 건물 관통 통로 (1.0)

/** 구간이 어디서 왔나 (entrance = 출입구와 보도를 잇는 짧은 연결) */
export type EdgeSource = "osm" | "shelter" | "manual" | "entrance";

/** 들어가고 나올 때 입구가 필요한 종류 (지붕·쉘터·차양은 옆이 트여 있어 필요 없음) */
export const ENCLOSED_KINDS: readonly string[] = ["indoor", "underground", "passage"];

export type GraphEdge = {
  /** 양 끝 노드 id (graph.nodes 의 키) */
  a: string;
  b: string;
  /** 길이(m). 계단은 2배로 계산된 값 */
  len: number;
  /** 가림 정도 0~1 */
  cover: number;
  kind: CoverKind | string;
  name: string | null;
  /** OSM way id. 직접 넣은 구간은 null */
  osm_way: number | null;
  /** a에서 b 방향 좌표 목록 */
  geom: LatLon[];
  /** osm 이 아니면 표시. 없으면 osm */
  source?: EdgeSource;
  /** source 가 manual 일 때 manual-edges.json 의 id */
  manual_id?: string;
};

export type PoiKind = "subway_entrance" | "building_entrance" | "shelter";

/** 실내·지하 길의 입구로 쓰는 POI */
export const ENTRANCE_KINDS: readonly PoiKind[] = ["subway_entrance", "building_entrance"];

/** 화면과 기록에 쓰는 출입구 이름: 지하철 "3" → "3번 출구", 건물 → "909동 입구" */
export function entranceLabel(p: Poi): string {
  if (p.kind === "subway_entrance") return p.name ? (/^\d+$/.test(p.name) ? `${p.name}번 출구` : p.name) : "지하철 출구";
  return p.name ?? "건물 입구";
}

export type Poi = {
  kind: PoiKind;
  name: string | null;
  at: LatLon;
  /** 그래프 노드로 쓰인 출입구면 그 노드 id */
  node?: string;
};

export type Graph = {
  nodes: Record<string, LatLon>;
  edges: GraphEdge[];
  pois: Poi[];
};

/** data/overrides.json : OSM way id → 가림 보정 */
export type Overrides = Record<string, { cover?: number; kind?: CoverKind | string }>;

/** data/manual-edges.json : OSM에 없는 길을 직접 넣기 */
export type ManualEdge = {
  /** 고유 이름표 (영문, 겹치지 않게) */
  id: string;
  name: string;
  kind: CoverKind;
  cover: number;
  /** 길을 따라 찍은 좌표 [위도, 경도]. 첫 점과 끝 점은 가장 가까운 기존 노드에 붙는다 */
  coords: LatLon[];
  memo: {
    /** 현장 확인 날짜 (YYYY-MM-DD). 아직이면 null */
    checked_on: string | null;
    /** 출처: 현장 조사, 역 안내도, 지도 서비스 등 */
    source: string;
    note?: string;
  };
};

export type ManualEdgesFile = { edges: ManualEdge[] };
