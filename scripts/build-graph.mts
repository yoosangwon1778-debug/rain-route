/**
 * OSM(Overpass JSON) -> 비 덜 맞는 길 경로 그래프(JSON)
 *
 * 사용법:
 *   npm run build:graph
 *   node scripts/build-graph.mts <osm.json> <graph.json> [overrides.json]
 *
 * 출력:
 *   graph.json    : { nodes: {id: [lat, lon]}, edges: [...], pois: [...] }
 *   graph.geojson : geojson.io 에 끌어다 놓고 확인하는 용도
 *
 * 외부 라이브러리 없음. Node 22.18+ (타입 지우기로 .mts 바로 실행)
 */
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

export type Tags = Record<string, string>;
export type OsmNode = { type: "node"; id: number; lat: number; lon: number; tags?: Tags };
export type OsmWay = { type: "way"; id: number; nodes: number[]; tags?: Tags };
export type OsmElement = OsmNode | OsmWay | { type: "relation"; id: number; tags?: Tags };
export type LatLon = [number, number];

export type GraphEdge = {
  a: string;
  b: string;
  len: number;
  cover: number;
  kind: string;
  name: string | null;
  osm_way: number;
  geom: LatLon[];
};
export type Poi = { kind: "subway_entrance" | "shelter"; name: string | null; at: LatLon };
export type Graph = { nodes: Record<string, LatLon>; edges: GraphEdge[]; pois: Poi[] };
export type Override = { cover?: number; kind?: string };

type Edge = Omit<GraphEdge, "a" | "b"> & { a: number; b: number };

export const WALKABLE = new Set([
  "footway", "pedestrian", "path", "steps", "living_street", "residential",
  "service", "unclassified", "tertiary", "secondary", "primary", "corridor", "crossing",
]);
export const STEPS_PENALTY = 2.0; // 계단은 실제 길이의 2배로 계산

/** Python round()와 같은 결과 (정확히 반일 때 짝수 쪽으로) */
export function round(x: number, digits: number): number {
  const f = 10 ** digits;
  const scaled = x * f;
  const floor = Math.floor(scaled);
  // 곱셈 오차가 없는 경우에만 '정확히 반'으로 본다
  if (scaled - floor === 0.5 && (floor + 0.5) / f === x) {
    return (floor % 2 === 0 ? floor : floor + 1) / f;
  }
  return Number(x.toFixed(digits));
}

export function haversine(a: LatLon, b: LatLon): number {
  const R = 6371000;
  const rad = Math.PI / 180;
  const [la1, lo1, la2, lo2] = [a[0] * rad, a[1] * rad, b[0] * rad, b[1] * rad];
  const h = Math.sin((la2 - la1) / 2) ** 2 + Math.cos(la1) * Math.cos(la2) * Math.sin((lo2 - lo1) / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(h));
}

/** 태그를 보고 가림 정도(0~1)와 종류를 정한다. 규칙은 여기만 고치면 된다. */
export function coverOf(t: Tags): [number, string] {
  if (t.tunnel === "building_passage") return [1.0, "passage"];
  if (t.tunnel === "yes" || t.highway === "corridor") {
    const below = (t.level ?? "0").startsWith("-") || (t.layer ?? "0").startsWith("-");
    return [1.0, below ? "underground" : "indoor"];
  }
  if (t.indoor === "yes" || t.indoor === "corridor") return [1.0, "indoor"];
  const cov = t.covered;
  if (cov === "yes" || cov === "roof" || cov === "arcade" || cov === "colonnade") return [1.0, "roof"];
  if (cov === "partial") return [0.5, "awning"];
  return [0.0, "open"];
}

/** 경로 그래프에 넣을 길인가 */
export function isWalkableWay(t: Tags): boolean {
  if (!t.highway) return false;
  return WALKABLE.has(t.highway) || coverOf(t)[0] > 0;
}

export type BuildResult = {
  graph: Graph;
  stats: { components: number; keptNodes: number; allNodes: number };
};

/** 범위 [남, 서, 북, 동] */
export type BBox = [number, number, number, number];

/** Overpass 쿼리의 `[bbox:남,서,북,동]`을 읽는다 */
export function bboxFromQuery(query: string): BBox | undefined {
  const m = query.match(/bbox:\s*([-\d.]+)\s*,\s*([-\d.]+)\s*,\s*([-\d.]+)\s*,\s*([-\d.]+)/);
  return m ? [Number(m[1]), Number(m[2]), Number(m[3]), Number(m[4])] : undefined;
}

/**
 * 길의 점 목록을 범위 안에 있는 연속 조각들로 나눈다.
 * Overpass는 범위에 걸친 길의 점을 범위 밖까지 전부 주는데, 밖에 있는 다른 길은 안 주기 때문에
 * 그대로 두면 교차점 없는 긴 꼬리가 생긴다. 그래서 범위 밖 점은 버린다.
 */
function clipToBBox(seq: number[], nodes: Map<number, LatLon>, bbox?: BBox): number[][] {
  if (!bbox) return [seq];
  const [s, w, n, e] = bbox;
  const runs: number[][] = [];
  let cur: number[] = [];
  for (const id of seq) {
    const [lat, lon] = nodes.get(id)!;
    if (lat >= s && lat <= n && lon >= w && lon <= e) cur.push(id);
    else if (cur.length) { runs.push(cur); cur = []; }
  }
  if (cur.length) runs.push(cur);
  return runs;
}

export function buildGraph(
  data: { elements: OsmElement[] },
  overrides: Record<string, Override> = {},
  bbox?: BBox,
): BuildResult {
  const nodes = new Map<number, LatLon>();
  const ways: OsmWay[] = [];
  const pois: Poi[] = [];

  for (const el of data.elements) {
    if (el.type !== "node") continue;
    nodes.set(el.id, [el.lat, el.lon]);
    const t = el.tags ?? {};
    if (t.railway === "subway_entrance") {
      pois.push({ kind: "subway_entrance", name: t.name || t.ref || null, at: [el.lat, el.lon] });
    } else if (t.shelter === "yes" || t.amenity === "shelter") {
      pois.push({ kind: "shelter", name: t.name ?? null, at: [el.lat, el.lon] });
    }
  }
  for (const el of data.elements) {
    if (el.type === "way" && isWalkableWay(el.tags ?? {})) ways.push(el);
  }

  // 여러 길이 만나는 점(교차점)과 끝점만 그래프 노드로 남긴다
  const use = new Map<number, number>();
  for (const w of ways) {
    w.nodes.forEach((n, i) => {
      const end = i === 0 || i === w.nodes.length - 1;
      use.set(n, (use.get(n) ?? 0) + (end ? 2 : 1));
    });
  }
  const isVertex = (n: number) => (use.get(n) ?? 0) >= 2;

  let edges: Edge[] = [];
  for (const w of ways) {
    const t = w.tags ?? {};
    let [cover, kind] = coverOf(t);
    const ov = overrides[String(w.id)];
    if (ov) {
      cover = ov.cover ?? cover;
      kind = ov.kind ?? kind;
    }
    const name = t.name ?? null;
    for (const seq of clipToBBox(w.nodes.filter((n) => nodes.has(n)), nodes, bbox)) {
      let start = 0;
      for (let i = 1; i < seq.length; i++) {
        if (isVertex(seq[i]) || i === seq.length - 1) {
          const part = seq.slice(start, i + 1);
          let length = 0;
          for (let k = 0; k < part.length - 1; k++) length += haversine(nodes.get(part[k])!, nodes.get(part[k + 1])!);
          if (t.highway === "steps") length *= STEPS_PENALTY;
          if (length > 0) {
            edges.push({
              a: part[0], b: part[part.length - 1], len: round(length, 1),
              cover, kind, name, osm_way: w.id,
              geom: part.map((n) => { const p = nodes.get(n)!; return [round(p[0], 6), round(p[1], 6)]; }),
            });
          }
          start = i;
        }
      }
    }
  }

  // 가장 큰 연결 덩어리만 남긴다 (끊긴 조각 제거)
  const adj = new Map<number, Set<number>>();
  const link = (u: number, v: number) => {
    if (!adj.has(u)) adj.set(u, new Set());
    adj.get(u)!.add(v);
  };
  for (const e of edges) { link(e.a, e.b); link(e.b, e.a); }
  const seen = new Set<number>();
  let best = new Set<number>();
  let components = 0;
  for (const s of adj.keys()) {
    if (seen.has(s)) continue;
    components++;
    const comp = new Set<number>();
    const stack = [s];
    while (stack.length) {
      const u = stack.pop()!;
      if (comp.has(u)) continue;
      comp.add(u);
      for (const v of adj.get(u)!) if (!comp.has(v)) stack.push(v);
    }
    for (const u of comp) seen.add(u);
    if (comp.size > best.size) best = comp;
  }
  edges = edges.filter((e) => best.has(e.a));
  const used = new Set<number>();
  for (const e of edges) { used.add(e.a); used.add(e.b); }

  const outNodes: Record<string, LatLon> = {};
  for (const n of used) { const p = nodes.get(n)!; outNodes[String(n)] = [round(p[0], 6), round(p[1], 6)]; }
  return {
    graph: {
      nodes: outNodes,
      edges: edges.map((e) => ({ ...e, a: String(e.a), b: String(e.b) })),
      pois,
    },
    stats: { components, keptNodes: best.size, allNodes: adj.size },
  };
}

export function toGeoJSON(graph: Graph) {
  const stroke = (c: number) => (c >= 1 ? "#f5b700" : c > 0 ? "#9b8cf0" : "#2d63e8");
  return {
    type: "FeatureCollection",
    features: [
      ...graph.edges.map((e) => ({
        type: "Feature",
        properties: {
          cover: e.cover, kind: e.kind, name: e.name, osm_way: e.osm_way,
          stroke: stroke(e.cover), "stroke-width": e.cover > 0 ? 4 : 2,
        },
        geometry: { type: "LineString", coordinates: e.geom.map((p) => [p[1], p[0]]) },
      })),
      ...graph.pois.map((p) => ({
        type: "Feature",
        properties: { kind: p.kind, name: p.name, "marker-color": "#f5b700" },
        geometry: { type: "Point", coordinates: [p.at[1], p.at[0]] },
      })),
    ],
  };
}

export function summarize({ graph, stats }: BuildResult): string {
  const lines: string[] = [];
  const total = graph.edges.reduce((s, e) => s + e.len, 0);
  const by = new Map<string, number>();
  for (const e of graph.edges) by.set(e.kind, (by.get(e.kind) ?? 0) + e.len);
  lines.push(`노드 ${Object.keys(graph.nodes).length}개, 구간 ${graph.edges.length}개, 전체 ${(total / 1000).toFixed(1)}km`);
  for (const [k, v] of [...by.entries()].sort((x, y) => y[1] - x[1])) {
    lines.push(`  ${k.padEnd(12)} ${(v / 1000).toFixed(2).padStart(6)}km (${((v / total) * 100).toFixed(1).padStart(4)}%)`);
  }
  lines.push(`연결 덩어리 ${stats.components}개 중 가장 큰 것만 남김 (노드 ${stats.keptNodes}/${stats.allNodes}개)`);
  lines.push(`쉘터·출입구 지점 ${graph.pois.length}개 (경로에는 아직 안 들어감, 다음 단계에서 연결)`);
  return lines.join("\n");
}

function cli() {
  const [src, dst, ovPath] = process.argv.slice(2);
  if (!src || !dst) {
    console.error("사용법: node scripts/build-graph.mts <osm.json> <graph.json> [overrides.json]");
    process.exit(1);
  }
  let overrides: Record<string, Override> = {};
  if (ovPath) {
    if (existsSync(ovPath)) overrides = JSON.parse(readFileSync(ovPath, "utf-8"));
    else console.log(`(보정 파일 ${ovPath} 없음, 보정 없이 만듦)`);
  }
  // 범위는 같은 폴더의 query.overpassql 에서 읽는다 (범위를 한 곳에서만 관리)
  const queryPath = new URL("../data/query.overpassql", import.meta.url);
  const bbox = existsSync(queryPath) ? bboxFromQuery(readFileSync(queryPath, "utf-8")) : undefined;
  console.log(bbox ? `범위 [남,서,북,동] ${bbox.join(", ")} 밖은 잘라 냄` : "(범위 못 찾음, 자르지 않음)");
  const result = buildGraph(JSON.parse(readFileSync(src, "utf-8")), overrides, bbox);
  writeFileSync(dst, JSON.stringify(result.graph), "utf-8");
  writeFileSync(dst.replace(/\.[^.\\/]+$/, "") + ".geojson", JSON.stringify(toGeoJSON(result.graph)), "utf-8");
  console.log(summarize(result));
}

// 직접 실행했을 때만 CLI로 동작 (테스트에서 import 할 때는 실행 안 함)
if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) cli();
