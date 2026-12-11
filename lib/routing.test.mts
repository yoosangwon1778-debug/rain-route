// 실행: npm test
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import {
  edgeCost, findRoutes, formatMinutes, nearestNode, prepareGraph, rainMl, routeEntrances, routeLegs, legText, shortMinutes, shortestPath, stepGeometry, verdictText,
} from "./routing.ts";
import type { Graph, GraphEdge, LatLon } from "./types.ts";

/** 좌표는 그리기용일 뿐, 경로 계산은 len 만 쓴다 */
const g = (edges: [string, string, number, number, string?][]): Graph => {
  const nodes: Record<string, LatLon> = {};
  let i = 0;
  const out: GraphEdge[] = edges.map(([a, b, len, cover, kind]) => {
    for (const id of [a, b]) if (!nodes[id]) nodes[id] = [37.65 + i++ * 0.001, 127.06];
    return { a, b, len, cover, kind: kind ?? (cover >= 1 ? "roof" : cover > 0 ? "awning" : "open"), name: null, osm_way: null, geom: [nodes[a], nodes[b]] };
  });
  return { nodes, edges: out, pois: [] };
};

/*
 *  S ──300m 비── B ──300m 비── T        (최단 600m, 다 젖음)
 *  S ──200m 지붕── D ──460m 지붕── T    (660m, 안 젖음 → 60m = 0.8분 더)
 */
const city = prepareGraph(g([
  ["S", "B", 300, 0], ["B", "T", 300, 0],
  ["S", "D", 200, 1], ["D", "T", 460, 1],
]));

test("최단 경로: λ=0이면 길이가 가장 짧은 길", () => {
  const r = shortestPath(city, "S", "T", 0)!;
  assert.deepEqual(r.steps.map((s) => s.to), ["B", "T"]);
  assert.equal(r.length, 600);
  assert.equal(r.wet, 600);
  assert.equal(r.minutes, 8);
});

test("덜 젖는 경로: 우회 허용 1분이면 지붕 길, 0분이면 최단 유지", () => {
  const r1 = findRoutes(city, "S", "T", 1)!;
  assert.deepEqual(r1.dry.steps.map((s) => s.to), ["D", "T"]);
  assert.equal(r1.dry.wet, 0);
  assert.equal(r1.cutPercent, 100);
  assert.ok(Math.abs(r1.extraMinutes - 0.8) < 1e-9);
  assert.equal(verdictText(r1), "48초 더 걸으면 비 맞는 거리가 100% 줄어요".replace("48초", formatMinutes(0.8)));

  const r0 = findRoutes(city, "S", "T", 0)!;
  assert.equal(r0.dry, r0.shortest);
  assert.equal(r0.betterWithMinutes, 1);
  assert.equal(verdictText(r0), "최단 경로가 지금은 최선이에요. 1분까지 돌아가면 더 덜 젖어요");
});

test("개선이 30m 미만이면 최단 유지", () => {
  // 최단 300m 다 젖음 / 다른 길 310m 중 25m만 지붕 → 25m 덜 젖음 (< 30m)
  const rg = prepareGraph(g([["S", "T", 300, 0], ["S", "M", 25, 1], ["M", "T", 285, 0]]));
  const r = findRoutes(rg, "S", "T", 10)!;
  assert.equal(r.dry, r.shortest);
  assert.equal(r.betterWithMinutes, null);
  assert.equal(verdictText(r), "이 구간은 최단 경로가 가장 덜 젖는 길이에요");
});

test("개선이 10% 미만이면 최단 유지 (30m는 넘어도)", () => {
  // 최단 1000m 다 젖음 / 다른 길 1010m 중 50m 지붕 → 50m(5%) 덜 젖음
  const rg = prepareGraph(g([["S", "T", 1000, 0], ["S", "M", 50, 1], ["M", "T", 960, 0]]));
  assert.equal(findRoutes(rg, "S", "T", 10)!.dry.wet, 1000);
  // 120m(12%)면 바뀜
  const rg2 = prepareGraph(g([["S", "T", 1000, 0], ["S", "M", 120, 1], ["M", "T", 890, 0]]));
  assert.equal(findRoutes(rg2, "S", "T", 10)!.dry.wet, 890);
});

test("허용 시간 안에서 가장 덜 젖는 후보를 고름", () => {
  // 최단 600m 다 젖음 / A 길: +1분(675m), 절반 젖음 / C 길: +5분(975m), 안 젖음
  const rg = prepareGraph(g([
    ["S", "T", 600, 0],
    ["S", "A", 337.5, 1], ["A", "T", 337.5, 0],
    ["S", "C", 900, 1], ["C", "T", 75, 1],
  ]));
  assert.equal(findRoutes(rg, "S", "T", 1)!.dry.steps[0].to, "A");
  assert.equal(findRoutes(rg, "S", "T", 5)!.dry.steps[0].to, "C");
});

test("이미 거의 안 젖으면 그렇게 말함, 출발=도착이면 null", () => {
  const rg = prepareGraph(g([["S", "T", 300, 1]]));
  assert.equal(verdictText(findRoutes(rg, "S", "T", 3)!), "최단 경로가 이미 비를 거의 안 맞아요");
  assert.equal(findRoutes(rg, "S", "S", 3), null);
});

test("이어지지 않은 곳이면 null", () => {
  const rg = prepareGraph(g([["S", "A", 10, 0], ["B", "T", 10, 0]]));
  assert.equal(findRoutes(rg, "S", "T", 3), null);
});

test("맞는 빗물: 5mm/h로 150m(2분) 젖으면 25mL", () => {
  const r = shortestPath(prepareGraph(g([["S", "T", 150, 0]])), "S", "T", 0)!;
  assert.equal(rainMl(r, 5), 25);
  assert.equal(formatMinutes(2), "2분");
  assert.equal(formatMinutes(2.5), "2분 30초");
  assert.equal(formatMinutes(2.999), "3분");
});

test("geom 방향: 거꾸로 걸으면 좌표도 뒤집힘", () => {
  const r = shortestPath(city, "T", "S", 0)!;
  const first = r.steps[0];
  assert.equal(first.forward, false);
  assert.deepEqual(stepGeometry(first)[0], city.coords[city.index.get("T")!]);
});

/* ---------- 우선순위 큐 Dijkstra = 단순 Dijkstra ---------- */

function naiveCost(graph: Graph, s: string, t: string, lambda: number): number {
  const d: Record<string, number> = {};
  const done = new Set<string>();
  for (const k in graph.nodes) d[k] = Infinity;
  d[s] = 0;
  while (true) {
    let u: string | null = null, best = Infinity;
    for (const k in d) if (!done.has(k) && d[k] < best) { best = d[k]; u = k; }
    if (u === null || u === t) break;
    done.add(u);
    for (const e of graph.edges) {
      const v = e.a === u ? e.b : e.b === u ? e.a : null;
      if (v !== null && d[u] + edgeCost(e, lambda) < d[v]) d[v] = d[u] + edgeCost(e, lambda);
    }
  }
  return d[t];
}

test("우선순위 큐 Dijkstra가 단순 Dijkstra와 같은 비용 (무작위 그래프 60개)", () => {
  let seed = 7;
  const rand = () => ((seed = (seed * 1103515245 + 12345) % 2 ** 31) / 2 ** 31);
  for (let trial = 0; trial < 60; trial++) {
    const n = 8 + Math.floor(rand() * 25);
    const edges: [string, string, number, number][] = [];
    for (let i = 1; i < n; i++) edges.push([`n${Math.floor(rand() * i)}`, `n${i}`, 5 + rand() * 200, [0, 0, 0.5, 0.8, 1][Math.floor(rand() * 5)]]);
    for (let k = 0; k < n; k++) edges.push([`n${Math.floor(rand() * n)}`, `n${Math.floor(rand() * n)}`, 5 + rand() * 200, [0, 1][Math.floor(rand() * 2)]]);
    const graph = g(edges.filter(([a, b]) => a !== b));
    const rg = prepareGraph(graph);
    const s = "n0", t = `n${n - 1}`;
    for (const lambda of [0, 1, 20]) {
      const r = shortestPath(rg, s, t, lambda)!;
      const cost = r.steps.reduce((sum, x) => sum + edgeCost(x.edge, lambda), 0);
      assert.ok(Math.abs(cost - naiveCost(graph, s, t, lambda)) < 1e-6, `trial ${trial} λ=${lambda}`);
      // 경로가 실제로 이어져 있는지
      r.steps.forEach((x, i) => { if (i > 0) assert.equal(x.from, r.steps[i - 1].to); });
    }
  }
});

/* ---------- 실제 상계동 그래프 ---------- */

const real = JSON.parse(readFileSync(new URL("../data/graph.json", import.meta.url), "utf-8")) as Graph;
const realRg = prepareGraph(real);

test("상계동: 무작위 30쌍 모두 길이 있고, 덜 젖는 길은 규칙을 지킴", () => {
  let seed = 11;
  const rand = () => ((seed = (seed * 1103515245 + 12345) % 2 ** 31) / 2 ** 31);
  const t0 = performance.now();
  for (let i = 0; i < 30; i++) {
    const s = realRg.ids[Math.floor(rand() * realRg.ids.length)];
    const t = realRg.ids[Math.floor(rand() * realRg.ids.length)];
    if (s === t) continue;
    const r = findRoutes(realRg, s, t, 3)!;
    assert.ok(r, `${s}→${t} 길 없음`);
    assert.ok(r.dry.wet <= r.shortest.wet + 1e-9);
    assert.ok(r.dry.minutes <= r.shortest.minutes + 3 + 1e-9);
    assert.equal(r.shortest.steps[0].from, s);
    assert.equal(r.shortest.steps.at(-1)!.to, t);
  }
  const ms = (performance.now() - t0) / 30;
  assert.ok(ms < 200, `한 번에 ${ms.toFixed(1)}ms (λ 13번 포함)`);
});

test("상계동: 노원역 환승통로 양 끝 사이는 통로로 감 (직접 넣은 길이 쓰임)", () => {
  const tunnel = real.edges.find((e) => e.manual_id === "nowon-transfer-4-7");
  assert.ok(tunnel, "manual-edges.json 의 환승통로가 graph.json 에 있어야 함");
  const withTunnel = findRoutes(realRg, tunnel.a, tunnel.b, 10)!;
  assert.ok(withTunnel.dry.steps.some((s) => s.edge.manual_id === "nowon-transfer-4-7"));
  assert.equal(withTunnel.dry.wet, 0);

  // 통로를 빼면 땅 위로 돌아가야 해서 비를 맞음
  const noTunnel = prepareGraph({ ...real, edges: real.edges.filter((e) => e !== tunnel) });
  const without = findRoutes(noTunnel, tunnel.a, tunnel.b, 10)!;
  assert.ok(without.dry.wet > 0, `통로 없이 젖는 거리 ${without.dry.wet.toFixed(0)}m`);
});

test("상계동: 클릭한 곳에서 가장 가까운 노드", () => {
  const id = realRg.ids[100];
  const near = nearestNode(realRg, [real.nodes[id][0] + 0.00001, real.nodes[id][1]]);
  assert.equal(near.id, id);
  assert.ok(near.meters < 2);
});

test("routeEntrances: 지하·실내로 들어가고 나오는 곳만, 출구 이름은 POI에서", () => {
  //  S ─비─ A ═지하═ B ─지붕─ C ─비─ T   (A는 3번 출구 노드, B 근처에는 출입구 없음)
  const graph = g([
    ["S", "A", 50, 0], ["A", "B", 100, 1, "underground"], ["B", "C", 40, 1, "roof"], ["C", "T", 30, 0],
  ]);
  graph.pois = [{ kind: "subway_entrance", name: "3", at: graph.nodes["A"], node: "A" }];
  graph.edges[1].name = "환승통로";
  const rg = prepareGraph(graph);
  const r = shortestPath(rg, "S", "T", 0)!;
  const doors = routeEntrances(rg, r, graph.pois);
  assert.deepEqual(
    doors.map((d) => [d.enter, d.node, d.label, d.via]),
    [[true, "A", "3번 출구", "환승통로"], [false, "B", null, "환승통로"]],
    "지붕(roof) 구간 B-C는 입구가 필요 없음",
  );

  // 반대로 걸으면 들어감 · 나옴이 바뀜
  const back = routeEntrances(rg, shortestPath(rg, "T", "S", 0)!, graph.pois);
  assert.deepEqual(back.map((d) => [d.enter, d.node]), [[true, "B"], [false, "A"]]);

  // 지하에서 끝나면 끝점이 나오는 곳
  const inside = routeEntrances(rg, shortestPath(rg, "S", "B", 0)!, graph.pois);
  assert.deepEqual(inside.map((d) => [d.enter, d.node]), [[true, "A"], [false, "B"]]);
});

test("실제 데이터: 기본 쌍의 덜 젖는 경로는 출구로 들어가고 나옴", () => {
  const real = JSON.parse(readFileSync(new URL("../data/graph.json", import.meta.url), "utf8")) as Graph;
  const rg = prepareGraph(real);
  const from = nearestNode(rg, [37.654981, 127.060271]).id;
  const to = nearestNode(rg, [37.656045, 127.062539]).id;
  const r = findRoutes(rg, from, to, 3)!;
  assert.notEqual(r.dry, r.shortest);
  const doors = routeEntrances(rg, r.dry, real.pois);
  assert.equal(doors.length, 2);
  assert.ok(doors[0].enter && !doors[1].enter);
  for (const d of doors) assert.match(d.label ?? "", /번 출구$/);
});

test("routeLegs: 젖는 정도·실내 여부로 묶고 출입구 단계를 끼움, 문장", () => {
  //  S ─비 50─ E ─출구 앞 5─ A ═지하 100═ B ─지붕 40─ C ─비 30─ T
  const graph = g([
    ["S", "E", 50, 0], ["E", "A", 5, 0], ["A", "B", 100, 1, "underground"], ["B", "C", 40, 1, "roof"], ["C", "T", 30, 0],
  ]);
  graph.pois = [{ kind: "subway_entrance", name: "3", at: graph.nodes["A"], node: "A" }];
  graph.edges[0].name = "동일로";
  graph.edges[1].name = "3번 출구 앞";
  graph.edges[1].source = "entrance";
  graph.edges[2].name = "환승통로";
  const rg = prepareGraph(graph);
  const legs = routeLegs(rg, shortestPath(rg, "S", "T", 0)!, graph.pois);
  assert.deepEqual(legs.map(legText), [
    "동일로 따라 55m, 비 맞음",
    "3번 출구로 들어감",
    "환승통로 100m, 안 젖음",
    "여기서 나옴 (입구 위치 확인 필요)",
    "지붕 아래 40m, 안 젖음",
    "걸어서 30m, 비 맞음",
  ]);
  const walk = legs[0];
  assert.ok(walk.type === "walk" && walk.points.length === 3);
  const door = legs[1];
  assert.ok(door.type === "door" && door.door.short === "3");
  assert.equal(shortMinutes(0.03), "2초");
  assert.equal(shortMinutes(2.5), "2분 30초");
});
