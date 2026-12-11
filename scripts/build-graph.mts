/**
 * OSM(Overpass JSON) -> 비 덜 맞는 길 경로 그래프(JSON)
 *
 * 사용법:
 *   npm run build:graph
 *   node scripts/build-graph.mts <osm.json> <graph.json> [overrides.json]
 *
 * 함께 읽는 파일 (있을 때만):
 *   data/query.overpassql  : 범위(bbox). 범위 밖 점은 잘라 낸다
 *   data/manual-edges.json : OSM에 없는 길 (환승통로 등)
 *
 * 출력:
 *   graph.json    : lib/types.ts 의 Graph
 *   graph.geojson : geojson.io 에 끌어다 놓고 확인하는 용도
 *
 * 외부 라이브러리 없음. Node 22.18+ (타입 지우기로 .mts 바로 실행)
 */
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { ENCLOSED_KINDS, ENTRANCE_KINDS, entranceLabel } from "../lib/types.ts";
import type { Graph, GraphEdge, LatLon, ManualEdge, ManualEdgesFile, Overrides, Poi } from "../lib/types.ts";

export type Tags = Record<string, string>;
export type OsmNode = { type: "node"; id: number; lat: number; lon: number; tags?: Tags };
export type OsmWay = { type: "way"; id: number; nodes: number[]; tags?: Tags };
export type OsmElement = OsmNode | OsmWay | { type: "relation"; id: number; tags?: Tags };

/** 계산 중에는 노드 id를 숫자로 쓴다 (새로 만든 점은 음수) */
type Edge = Omit<GraphEdge, "a" | "b"> & { a: number; b: number };

export const WALKABLE = new Set([
  "footway", "pedestrian", "path", "steps", "living_street", "residential",
  "service", "unclassified", "tertiary", "secondary", "primary", "corridor", "crossing",
]);
export const STEPS_PENALTY = 2.0; // 계단은 실제 길이의 2배로 계산
export const SHELTER_COVER = 0.8;
export const SHELTER_LEN_M = 10; // 쉘터 하나가 가려 주는 길이
export const SHELTER_MAX_SNAP_M = 30; // 쉘터가 길에서 이보다 멀면 반영하지 않음
export const MANUAL_WARN_SNAP_M = 50; // 직접 넣은 길 끝이 노드에서 이보다 멀면 경고
export const ENTRANCE_SNAP_M = 60; // 지하·실내 길 끝에서 이 안에 지하철 출입구가 있으면 출입구에 붙임

const M_PER_DEG = (6371000 * Math.PI) / 180;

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

const roundPt = (p: LatLon): LatLon => [round(p[0], 6), round(p[1], 6)];

export function haversine(a: LatLon, b: LatLon): number {
  const R = 6371000;
  const rad = Math.PI / 180;
  const [la1, lo1, la2, lo2] = [a[0] * rad, a[1] * rad, b[0] * rad, b[1] * rad];
  const h = Math.sin((la2 - la1) / 2) ** 2 + Math.cos(la1) * Math.cos(la2) * Math.sin((lo2 - lo1) / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(h));
}

const polylineLength = (pts: LatLon[]) => {
  let s = 0;
  for (let i = 0; i < pts.length - 1; i++) s += haversine(pts[i], pts[i + 1]);
  return s;
};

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

/* ---------- 선 위의 점 계산 (쉘터 자르기용) ---------- */

/** 점 p에서 선(geom)까지 가장 가까운 곳: 거리(m)와 선 시작에서 그곳까지의 거리(m, geom 기준) */
export function projectOnPolyline(p: LatLon, geom: LatLon[]): { dist: number; along: number } {
  const cos = Math.cos((p[0] * Math.PI) / 180);
  const xy = (q: LatLon) => [(q[1] - p[1]) * M_PER_DEG * cos, (q[0] - p[0]) * M_PER_DEG];
  let best = { dist: Infinity, along: 0 };
  let acc = 0;
  for (let i = 0; i < geom.length - 1; i++) {
    const [x1, y1] = xy(geom[i]);
    const [x2, y2] = xy(geom[i + 1]);
    const dx = x2 - x1, dy = y2 - y1;
    const seg2 = dx * dx + dy * dy;
    const t = seg2 === 0 ? 0 : Math.max(0, Math.min(1, -(x1 * dx + y1 * dy) / seg2));
    const d = Math.hypot(x1 + t * dx, y1 + t * dy);
    const segLen = haversine(geom[i], geom[i + 1]);
    if (d < best.dist) best = { dist: d, along: acc + t * segLen };
    acc += segLen;
  }
  return best;
}

/** 선(geom)의 from~to(m) 부분 좌표 */
export function slicePolyline(geom: LatLon[], from: number, to: number): LatLon[] {
  const out: LatLon[] = [];
  let acc = 0;
  const at = (i: number, t: number): LatLon =>
    [geom[i][0] + (geom[i + 1][0] - geom[i][0]) * t, geom[i][1] + (geom[i + 1][1] - geom[i][1]) * t];
  for (let i = 0; i < geom.length - 1; i++) {
    const segLen = haversine(geom[i], geom[i + 1]);
    const s0 = acc, s1 = acc + segLen;
    if (s1 >= from && s0 <= to && segLen > 0) {
      const t0 = Math.max(0, (from - s0) / segLen);
      const t1 = Math.min(1, (to - s0) / segLen);
      if (out.length === 0) out.push(at(i, t0));
      out.push(at(i, t1));
    }
    acc = s1;
  }
  return out;
}

/* ---------- 그래프 만들기 ---------- */

export type BuildOptions = {
  overrides?: Overrides;
  bbox?: BBox;
  manualEdges?: ManualEdge[];
};

export type BuildResult = {
  graph: Graph;
  stats: { components: number; keptNodes: number; allNodes: number };
  /** 사람이 읽을 기록 (쉘터·직접 넣은 길이 어디에 붙었는지) */
  log: string[];
};

export function buildGraph(data: { elements: OsmElement[] }, opts: BuildOptions = {}): BuildResult {
  const { overrides = {}, bbox, manualEdges = [] } = opts;
  const log: string[] = [];
  const nodes = new Map<number, LatLon>();
  const ways: OsmWay[] = [];
  const pois: Poi[] = [];

  // 건물 출입구 이름을 만들려고: 점 id → 그 점이 붙은 건물 이름
  const buildingOf = new Map<number, string>();
  for (const el of data.elements) {
    if (el.type === "way" && el.tags?.building && el.tags.name) for (const n of el.nodes) buildingOf.set(n, el.tags.name);
  }

  for (const el of data.elements) {
    if (el.type !== "node") continue;
    nodes.set(el.id, [el.lat, el.lon]);
    const t = el.tags ?? {};
    if (t.railway === "subway_entrance") {
      pois.push({ kind: "subway_entrance", name: t.name || t.ref || null, at: [el.lat, el.lon] });
    } else if (t.entrance && !/^(no|emergency|garage|service)$/.test(t.entrance) && !/^(no|private)$/.test(t.access ?? "")) {
      const raw = buildingOf.get(el.id);
      const bld = raw && /^\d+$/.test(raw) ? `${raw}동` : raw; // 아파트 동 번호만 있는 이름 "209" → "209동"
      const ref = t.ref ? `${t.ref}번 ` : "";
      const name = t.name || (bld ? `${bld} ${ref}입구` : t.ref ? `${t.ref}번 입구` : null);
      pois.push({ kind: "building_entrance", name, at: [el.lat, el.lon] });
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
              geom: part.map((n) => roundPt(nodes.get(n)!)),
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

  let nextId = -1;
  const newNode = (p: LatLon) => { const id = nextId--; nodes.set(id, roundPt(p)); return id; };

  // 쉘터: 가장 가까운 구간을 쉘터 위치에서 잘라, 쉘터 길이만큼만 가림 0.8
  for (const poi of pois) {
    if (poi.kind !== "shelter") continue;
    const label = poi.name ?? "이름 없는 쉘터";
    let bi = -1, bp = { dist: Infinity, along: 0 };
    edges.forEach((e, i) => { const p = projectOnPolyline(poi.at, e.geom); if (p.dist < bp.dist) { bp = p; bi = i; } });
    if (bi < 0 || bp.dist > SHELTER_MAX_SNAP_M) {
      log.push(`쉘터 "${label}": 가장 가까운 길이 ${bp.dist.toFixed(0)}m 떨어져 있어 건너뜀`);
      continue;
    }
    const e = edges[bi];
    if (e.cover >= SHELTER_COVER) {
      log.push(`쉘터 "${label}": 이미 가려진 길(${e.kind}) 위라 그대로 둠`);
      continue;
    }
    const geomLen = polylineLength(e.geom);
    const scale = e.len / geomLen; // 계단이면 2
    const s0 = Math.max(0, bp.along - SHELTER_LEN_M / 2);
    const s1 = Math.min(geomLen, bp.along + SHELTER_LEN_M / 2);
    const pieces: { from: number; to: number; shelter: boolean }[] = [];
    if (s0 > 0.5) pieces.push({ from: 0, to: s0, shelter: false });
    pieces.push({ from: s0 > 0.5 ? s0 : 0, to: geomLen - s1 > 0.5 ? s1 : geomLen, shelter: true });
    if (geomLen - s1 > 0.5) pieces.push({ from: s1, to: geomLen, shelter: false });

    const replaced: Edge[] = [];
    let from = e.a;
    pieces.forEach((pc, k) => {
      const geom = slicePolyline(e.geom, pc.from, pc.to);
      const to = k === pieces.length - 1 ? e.b : newNode(geom[geom.length - 1]);
      geom[0] = nodes.get(from)!;
      geom[geom.length - 1] = nodes.get(to)!;
      replaced.push({
        ...e, a: from, b: to,
        len: round(polylineLength(geom) * scale, 1),
        geom: geom.map(roundPt),
        ...(pc.shelter ? { cover: SHELTER_COVER, kind: "shelter", name: poi.name ?? "쉘터", source: "shelter" as const } : {}),
      });
      from = to;
    });
    edges.splice(bi, 1, ...replaced);
    log.push(`쉘터 "${label}": ${e.name ?? "이름 없는 길"}(way ${e.osm_way})에서 ${bp.dist.toFixed(1)}m, ${(s1 - s0).toFixed(1)}m 구간을 가림 ${SHELTER_COVER}로`);
  }

  // 직접 넣은 길: 양 끝을 붙인다
  //  - 지하·실내 길이고 끝에서 60m 안에 출입구(지하철·건물)가 있으면 → 출입구에 붙이고, 출입구는 가장 가까운 보도 노드와 짧게 잇는다
  //  - 아니면 → 가장 가까운 기존 노드에 붙인다
  const entranceNode = new Map<number, number>(); // pois 번호 → 노드 id
  const nearestGraphNode = (p: LatLon) => {
    let id = 0, d = Infinity;
    for (const e of edges) {
      for (const n of [e.a, e.b]) { const dd = haversine(p, nodes.get(n)!); if (dd < d) { d = dd; id = n; } }
    }
    return { id, d };
  };
  const attachEntrance = (pi: number): number => {
    const known = entranceNode.get(pi);
    if (known !== undefined) return known;
    const poi = pois[pi];
    const street = nearestGraphNode(poi.at);
    const id = newNode(poi.at);
    entranceNode.set(pi, id);
    poi.node = String(id);
    const geom: LatLon[] = [nodes.get(id)!, nodes.get(street.id)!];
    edges.push({
      a: id, b: street.id, len: Math.max(round(polylineLength(geom), 1), 0.1),
      cover: 0, kind: "open", name: `${entranceLabel(poi)} 앞`, osm_way: null, geom, source: "entrance",
    });
    return id;
  };

  for (const m of manualEdges) {
    if (m.coords.length < 2) { log.push(`직접 넣은 길 "${m.id}": 좌표가 2개 미만이라 건너뜀`); continue; }
    const enclosed = ENCLOSED_KINDS.includes(m.kind);
    const attach = (p: LatLon) => {
      if (enclosed) {
        let pi = -1, d = Infinity;
        pois.forEach((poi, i) => {
          if (!ENTRANCE_KINDS.includes(poi.kind)) return;
          const dd = haversine(p, poi.at);
          if (dd < d) { d = dd; pi = i; }
        });
        if (pi >= 0 && d <= ENTRANCE_SNAP_M) {
          return { id: attachEntrance(pi), text: `${entranceLabel(pois[pi])}(${d.toFixed(1)}m)`, warn: false };
        }
      }
      const n = nearestGraphNode(p);
      return {
        id: n.id,
        text: `노드(${n.d.toFixed(1)}m)${enclosed ? " ⚠ 근처에 출입구 없음, 입구 위치 확인 필요" : ""}`,
        warn: n.d > MANUAL_WARN_SNAP_M,
      };
    };
    const A = attach(m.coords[0]);
    const B = attach(m.coords[m.coords.length - 1]);
    if (A.id === B.id) { log.push(`직접 넣은 길 "${m.id}": 양 끝이 같은 노드에 붙어 건너뜀`); continue; }
    const geom: LatLon[] = [nodes.get(A.id)!, ...m.coords, nodes.get(B.id)!];
    edges.push({
      a: A.id, b: B.id, len: round(polylineLength(geom), 1),
      cover: m.cover, kind: m.kind, name: m.name, osm_way: null,
      geom: geom.map(roundPt), source: "manual", manual_id: m.id,
    });
    const warn = A.warn || B.warn ? `  ⚠ ${MANUAL_WARN_SNAP_M}m 넘게 떨어진 노드에 붙음, 좌표 확인 필요` : "";
    log.push(`직접 넣은 길 "${m.id}": 시작 ${A.text}, 끝 ${B.text}에 붙임 (${round(polylineLength(geom), 1)}m)${warn}`);
  }

  const used = new Set<number>();
  for (const e of edges) { used.add(e.a); used.add(e.b); }
  const outNodes: Record<string, LatLon> = {};
  for (const n of used) outNodes[String(n)] = roundPt(nodes.get(n)!);
  return {
    graph: {
      nodes: outNodes,
      edges: edges.map((e) => ({ ...e, a: String(e.a), b: String(e.b) })),
      pois,
    },
    stats: { components, keptNodes: best.size, allNodes: adj.size },
    log,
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
          cover: e.cover, kind: e.kind, name: e.name, osm_way: e.osm_way, source: e.source ?? "osm",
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

export function summarize({ graph, stats, log }: BuildResult): string {
  const lines: string[] = [];
  const total = graph.edges.reduce((s, e) => s + e.len, 0);
  const by = new Map<string, number>();
  for (const e of graph.edges) by.set(e.kind, (by.get(e.kind) ?? 0) + e.len);
  lines.push(`노드 ${Object.keys(graph.nodes).length}개, 구간 ${graph.edges.length}개, 전체 ${(total / 1000).toFixed(1)}km`);
  for (const [k, v] of [...by.entries()].sort((x, y) => y[1] - x[1])) {
    lines.push(`  ${k.padEnd(12)} ${(v / 1000).toFixed(2).padStart(6)}km (${((v / total) * 100).toFixed(1).padStart(4)}%)`);
  }
  lines.push(`연결 덩어리 ${stats.components}개 중 가장 큰 것만 남김 (노드 ${stats.keptNodes}/${stats.allNodes}개)`);
  const count = (k: string) => graph.pois.filter((p) => p.kind === k).length;
  lines.push(`POI: 쉘터 ${count("shelter")}개, 지하철 출입구 ${count("subway_entrance")}개, 건물 출입구 ${count("building_entrance")}개`);
  lines.push(...log);
  return lines.join("\n");
}

function readJson<T>(url: URL | string): T | undefined {
  return existsSync(url) ? (JSON.parse(readFileSync(url, "utf-8")) as T) : undefined;
}

function cli() {
  const [src, dst, ovPath] = process.argv.slice(2);
  if (!src || !dst) {
    console.error("사용법: node scripts/build-graph.mts <osm.json> <graph.json> [overrides.json]");
    process.exit(1);
  }
  let overrides: Overrides = {};
  if (ovPath) {
    overrides = readJson<Overrides>(ovPath) ?? {};
    if (!existsSync(ovPath)) console.log(`(보정 파일 ${ovPath} 없음, 보정 없이 만듦)`);
  }
  // 범위는 query.overpassql 에서 읽는다 (범위를 한 곳에서만 관리)
  const queryPath = new URL("../data/query.overpassql", import.meta.url);
  const bbox = existsSync(queryPath) ? bboxFromQuery(readFileSync(queryPath, "utf-8")) : undefined;
  console.log(bbox ? `범위 [남,서,북,동] ${bbox.join(", ")} 밖은 잘라 냄` : "(범위 못 찾음, 자르지 않음)");
  const manual = readJson<ManualEdgesFile>(new URL("../data/manual-edges.json", import.meta.url));
  console.log(manual ? `직접 넣은 길 ${manual.edges.length}개 읽음 (data/manual-edges.json)` : "(data/manual-edges.json 없음)");

  const result = buildGraph(JSON.parse(readFileSync(src, "utf-8")), { overrides, bbox, manualEdges: manual?.edges });
  writeFileSync(dst, JSON.stringify(result.graph), "utf-8");
  writeFileSync(dst.replace(/\.[^.\\/]+$/, "") + ".geojson", JSON.stringify(toGeoJSON(result.graph)), "utf-8");
  console.log(summarize(result));
}

// 직접 실행했을 때만 CLI로 동작 (테스트에서 import 할 때는 실행 안 함)
if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) cli();
