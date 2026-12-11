/**
 * 비 덜 맞는 길 경로 계산 (prototype/index.html 의 path · run 을 옮김)
 *
 * - 구간 비용 = 길이 + (λ + 0.001) · 길이 · (1 − cover)
 *   λ = 0 이면 최단 경로(같은 길이면 덜 젖는 쪽), λ 가 클수록 비 맞는 거리를 피함
 * - λ 여러 값으로 후보 경로를 모으고, 걷는 시간 ≤ 최단 + 허용 우회 시간 안에서 비 맞는 거리가 가장 짧은 것을 고른다
 * - 비 맞는 거리 개선이 30m 또는 10% 미만이면 최단 경로를 유지한다
 *
 * 외부 라이브러리 없음. 브라우저와 Node(테스트) 둘 다에서 돈다.
 */
import { ENCLOSED_KINDS } from "./types.ts";
import type { Graph, GraphEdge, LatLon, Poi } from "./types.ts";

export const WALK_M_PER_MIN = 75;
/** 비를 맞는 몸 위·앞면 넓이(㎡) */
export const BODY_AREA_M2 = 0.15;
export const LAMBDAS = [0.25, 0.5, 1, 1.5, 2, 3, 5, 8, 12, 20, 40, 80];
export const MIN_GAIN_M = 30;
export const MIN_GAIN_RATIO = 0.1;

/** 경로 계산용으로 바꾼 그래프 (노드 id를 0부터 번호로) */
export type RoutingGraph = {
  ids: string[];
  index: Map<string, number>;
  coords: LatLon[];
  edges: GraphEdge[];
  /** adj[노드번호] = [이웃 노드번호, 구간 번호] 목록 */
  adj: [number, number][][];
};

export function prepareGraph(g: Graph): RoutingGraph {
  const ids = Object.keys(g.nodes);
  const index = new Map(ids.map((id, i) => [id, i]));
  const adj: [number, number][][] = ids.map(() => []);
  g.edges.forEach((e, k) => {
    const a = index.get(e.a), b = index.get(e.b);
    if (a === undefined || b === undefined) return;
    adj[a].push([b, k]);
    adj[b].push([a, k]);
  });
  return { ids, index, coords: ids.map((id) => g.nodes[id]), edges: g.edges, adj };
}

export type RouteStep = {
  edge: GraphEdge;
  from: string;
  to: string;
  /** 구간 geom 방향(a→b)과 걷는 방향이 같은가 */
  forward: boolean;
};

export type Route = {
  steps: RouteStep[];
  /** 걷는 거리(m) */
  length: number;
  /** 비 맞는 거리(m) = Σ 길이 · (1 − cover) */
  wet: number;
  /** 걷는 시간(분) */
  minutes: number;
  /** 같은 경로인지 비교하는 열쇠 */
  key: string;
};

/* ---------- 우선순위 큐 (이진 최소 힙) ---------- */

class MinHeap {
  private keys: number[] = [];
  private vals: number[] = [];
  get size() { return this.keys.length; }
  push(key: number, val: number) {
    const k = this.keys, v = this.vals;
    let i = k.length;
    k.push(key); v.push(val);
    while (i > 0) {
      const p = (i - 1) >> 1;
      if (k[p] <= key) break;
      k[i] = k[p]; v[i] = v[p];
      i = p;
    }
    k[i] = key; v[i] = val;
  }
  /** 가장 작은 [key, val] 꺼내기 */
  pop(): [number, number] {
    const k = this.keys, v = this.vals;
    const top: [number, number] = [k[0], v[0]];
    const lastK = k.pop()!, lastV = v.pop()!;
    const n = k.length;
    if (n > 0) {
      let i = 0;
      while (true) {
        let c = 2 * i + 1;
        if (c >= n) break;
        if (c + 1 < n && k[c + 1] < k[c]) c++;
        if (k[c] >= lastK) break;
        k[i] = k[c]; v[i] = v[c];
        i = c;
      }
      k[i] = lastK; v[i] = lastV;
    }
    return top;
  }
}

/** 구간 비용 (프로토타입과 같음) */
export const edgeCost = (e: GraphEdge, lambda: number) => e.len + (lambda + 0.001) * e.len * (1 - e.cover);

/** λ 하나로 Dijkstra. 길이 없으면 null */
export function shortestPath(rg: RoutingGraph, source: string, target: string, lambda: number): Route | null {
  const s = rg.index.get(source), t = rg.index.get(target);
  if (s === undefined || t === undefined) return null;
  const n = rg.ids.length;
  const dist = new Float64Array(n).fill(Infinity);
  const prevNode = new Int32Array(n).fill(-1);
  const prevEdge = new Int32Array(n).fill(-1);
  const done = new Uint8Array(n);
  const heap = new MinHeap();
  dist[s] = 0;
  heap.push(0, s);
  while (heap.size) {
    const [d, u] = heap.pop();
    if (done[u]) continue; // 이미 더 짧게 확정된 노드 (힙에 남은 옛 값)
    if (u === t) break;
    done[u] = 1;
    for (const [v, k] of rg.adj[u]) {
      if (done[v]) continue;
      const nd = d + edgeCost(rg.edges[k], lambda);
      if (nd < dist[v]) {
        dist[v] = nd; prevNode[v] = u; prevEdge[v] = k;
        heap.push(nd, v);
      }
    }
  }
  if (s !== t && prevNode[t] === -1) return null;

  const steps: RouteStep[] = [];
  const edgeIdx: number[] = [];
  for (let v = t; v !== s; v = prevNode[v]) {
    const edge = rg.edges[prevEdge[v]];
    const from = rg.ids[prevNode[v]], to = rg.ids[v];
    steps.push({ edge, from, to, forward: edge.a === from });
    edgeIdx.push(prevEdge[v]);
  }
  steps.reverse();
  edgeIdx.reverse();
  let length = 0, wet = 0;
  for (const { edge } of steps) { length += edge.len; wet += edge.len * (1 - edge.cover); }
  return { steps, length, wet, minutes: length / WALK_M_PER_MIN, key: edgeIdx.join(",") };
}

export type RouteResult = {
  shortest: Route;
  /** 덜 젖는 경로 (나을 게 없으면 shortest 와 같은 객체) */
  dry: Route;
  candidates: Route[];
  /** 덜 젖는 경로가 더 걸리는 시간(분) */
  extraMinutes: number;
  /** 비 맞는 거리 감소율(%) */
  cutPercent: number;
  /** 지금 허용치로는 최단이 최선일 때, 몇 분 더 돌아가면 의미 있게 덜 젖는지 (없으면 null) */
  betterWithMinutes: number | null;
};

const meaningfulGain = (shortest: Route, r: Route) =>
  shortest.wet - r.wet >= Math.max(MIN_GAIN_M, shortest.wet * MIN_GAIN_RATIO);

/** 최단 경로와 덜 젖는 경로 찾기. detourMinutes = 돌아가도 괜찮은 시간(분) */
export function findRoutes(rg: RoutingGraph, source: string, target: string, detourMinutes: number): RouteResult | null {
  if (source === target) return null;
  const shortest = shortestPath(rg, source, target, 0);
  if (!shortest) return null;
  const candidates = [shortest];
  for (const l of LAMBDAS) {
    const r = shortestPath(rg, source, target, l);
    if (r && !candidates.some((c) => c.key === r.key)) candidates.push(r);
  }
  const budget = shortest.minutes + detourMinutes + 1e-9;
  const dry = candidates
    .filter((c) => c.minutes <= budget && (c === shortest || meaningfulGain(shortest, c)))
    .sort((a, b) => a.wet - b.wet || a.minutes - b.minutes)[0];

  let betterWithMinutes: number | null = null;
  if (dry === shortest) {
    const more = candidates.filter((c) => meaningfulGain(shortest, c)).sort((a, b) => a.minutes - b.minutes)[0];
    if (more) betterWithMinutes = Math.ceil(more.minutes - shortest.minutes);
  }
  return {
    shortest, dry, candidates,
    extraMinutes: dry.minutes - shortest.minutes,
    cutPercent: shortest.wet > 0 ? Math.round((1 - dry.wet / shortest.wet) * 100) : 0,
    betterWithMinutes,
  };
}

/** 맞는 빗물 어림(mL) = 강수량(mm/h) × 노출 시간(h) × 몸 넓이(㎡) × 1000 */
export function rainMl(route: Route, mmPerHour: number): number {
  const hours = route.wet / WALK_M_PER_MIN / 60;
  return Math.round(mmPerHour * hours * BODY_AREA_M2 * 1000);
}

/** 3.5 → "3분 30초" */
export function formatMinutes(m: number): string {
  const mm = Math.floor(m), ss = Math.round((m - mm) * 60);
  if (ss === 60) return `${mm + 1}분`;
  return `${mm}분${ss ? ` ${ss}초` : ""}`;
}

/** 결론 문장 (프로토타입과 같은 말) */
export function verdictText(r: RouteResult): string {
  const { shortest, dry } = r;
  if (dry === shortest) {
    if (shortest.wet < 1) return "최단 경로가 이미 비를 거의 안 맞아요";
    if (r.betterWithMinutes !== null) return `최단 경로가 지금은 최선이에요. ${r.betterWithMinutes}분까지 돌아가면 더 덜 젖어요`;
    return "이 구간은 최단 경로가 가장 덜 젖는 길이에요";
  }
  if (r.extraMinutes < 0.5) return `거의 같은 시간에 비 맞는 거리가 ${r.cutPercent}% 줄어요`;
  return `${formatMinutes(r.extraMinutes)} 더 걸으면 비 맞는 거리가 ${r.cutPercent}% 줄어요`;
}

/** 걷는 방향으로 맞춘 구간별 좌표 (지도에 그릴 때) */
export function stepGeometry(step: RouteStep): LatLon[] {
  return step.forward ? step.edge.geom : [...step.edge.geom].reverse();
}

/** 클릭한 곳에서 가장 가까운 노드 */
export function nearestNode(rg: RoutingGraph, at: LatLon): { id: string; meters: number } {
  const cos = Math.cos((at[0] * Math.PI) / 180);
  let best = -1, bestD = Infinity;
  rg.coords.forEach(([lat, lon], i) => {
    const dy = lat - at[0], dx = (lon - at[1]) * cos;
    const d = dy * dy + dx * dx;
    if (d < bestD) { bestD = d; best = i; }
  });
  return { id: rg.ids[best], meters: Math.sqrt(bestD) * 111194.93 };
}

/* ---------- 지하·실내 들어가고 나오는 곳 ---------- */

/** 지하·실내 길 끝에서 이만큼 안에 있는 출입구는 그 출입구로 본다 */
export const ENTRANCE_NEAR_M = 25;

export type RouteEntrance = {
  /** 들어가는 곳이면 true, 나오는 곳이면 false */
  enter: boolean;
  node: string;
  at: LatLon;
  /** "3번 출구" 같은 이름. 모르면 null (입구 위치 확인 필요) */
  label: string | null;
  /** 들어가거나 나오는 길 이름 (예: 노원역 4·7호선 환승통로) */
  via: string | null;
};

const isEnclosed = (e: GraphEdge) => ENCLOSED_KINDS.includes(e.kind);

export const entranceName = (p: Poi) => (p.name ? (/^\d+$/.test(p.name) ? `${p.name}번 출구` : p.name) : "출입구");

/** 경로에서 지하·실내로 들어가고 나오는 곳 (지붕·쉘터·차양은 입구가 필요 없어서 뺌) */
export function routeEntrances(rg: RoutingGraph, route: Route, pois: Poi[]): RouteEntrance[] {
  const out: RouteEntrance[] = [];
  const at = (id: string) => rg.coords[rg.index.get(id)!];
  const label = (id: string): string | null => {
    const own = pois.find((p) => p.node === id);
    if (own) return entranceName(own);
    const here = at(id);
    const cos = Math.cos((here[0] * Math.PI) / 180);
    let best: Poi | null = null, bestM = Infinity;
    for (const p of pois) {
      if (p.kind !== "subway_entrance") continue;
      const dy = p.at[0] - here[0], dx = (p.at[1] - here[1]) * cos;
      const m = Math.sqrt(dy * dy + dx * dx) * 111194.93;
      if (m < bestM) { bestM = m; best = p; }
    }
    return best && bestM <= ENTRANCE_NEAR_M ? entranceName(best) : null;
  };
  route.steps.forEach((s, i) => {
    const inside = isEnclosed(s.edge);
    const before = i > 0 && isEnclosed(route.steps[i - 1].edge);
    if (inside && !before) out.push({ enter: true, node: s.from, at: at(s.from), label: label(s.from), via: s.edge.name });
    if (!inside && before) {
      const prev = route.steps[i - 1].edge;
      out.push({ enter: false, node: s.from, at: at(s.from), label: label(s.from), via: prev.name });
    }
  });
  const last = route.steps.at(-1);
  if (last && isEnclosed(last.edge)) out.push({ enter: false, node: last.to, at: at(last.to), label: label(last.to), via: last.edge.name });
  return out;
}
