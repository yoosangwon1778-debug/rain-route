// 실행: npm test
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  bboxFromQuery, buildGraph, coverOf, haversine, projectOnPolyline, round, slicePolyline, type OsmElement,
} from "./build-graph.mts";
import type { ManualEdge } from "../lib/types.ts";

/*
 * 작은 예시 지도 (위도 0.001도 = 약 111.2m)
 *
 *            8          10
 *            |  103     |  108 (covered=partial)
 *            7          9
 *            |          |  107 (tunnel=yes, layer=-1)
 *            6          5
 *     102 계단|          |  101 (covered=yes)
 *   1 ---100--2----------3   <- 100은 1-2-3, 2에서 101과 교차
 *              |
 *              4
 *
 *   20 --- 21   (104, 따로 떨어진 조각 → 지워져야 함)
 */
const node = (id: number, lat: number, lon: number, tags?: Record<string, string>): OsmElement =>
  ({ type: "node", id, lat, lon, ...(tags ? { tags } : {}) });
const way = (id: number, nodes: number[], tags: Record<string, string>): OsmElement =>
  ({ type: "way", id, nodes, tags });

const sample: { elements: OsmElement[] } = {
  elements: [
    node(1, 37.65, 127.059), node(2, 37.65, 127.06), node(3, 37.65, 127.061),
    node(4, 37.649, 127.06), node(5, 37.651, 127.06),
    node(6, 37.651, 127.061), node(7, 37.652, 127.061), node(8, 37.653, 127.061),
    node(9, 37.652, 127.06), node(10, 37.653, 127.06),
    node(20, 37.66, 127.07), node(21, 37.661, 127.07),
    node(30, 37.6505, 127.0605, { railway: "subway_entrance", ref: "3" }),
    node(31, 37.6506, 127.0606, { highway: "bus_stop", shelter: "yes", name: "노원역" }),
    way(100, [1, 2, 3], { highway: "footway" }),
    way(101, [4, 2, 5], { highway: "footway", covered: "yes" }),
    way(102, [3, 6], { highway: "steps" }),
    way(103, [6, 7, 8], { highway: "footway", name: "골목" }),
    way(107, [5, 9], { highway: "footway", tunnel: "yes", layer: "-1" }),
    way(108, [9, 10], { highway: "footway", covered: "partial" }),
    way(104, [20, 21], { highway: "footway" }),
    way(105, [1, 4], { highway: "motorway" }), // 걸을 수 없는 길, 가림도 없음 → 빠짐
    way(106, [8, 10], { covered: "yes" }), // highway 없음 → 빠짐
    way(109, [3, 999], { highway: "footway" }), // 없는 노드 999만 이어짐 → 구간 없음
  ],
};

const ONE_MILLI_DEG_LAT = 111.19492664455873; // 6371000 * 0.001 * π / 180

const edgeOf = (g: ReturnType<typeof buildGraph>["graph"], a: string, b: string) =>
  g.edges.find((e) => (e.a === a && e.b === b) || (e.a === b && e.b === a));

test("haversine: 위도 0.001도는 약 111.19m", () => {
  assert.ok(Math.abs(haversine([37.65, 127.06], [37.651, 127.06]) - ONE_MILLI_DEG_LAT) < 1e-6);
});

test("round: Python round()처럼 정확히 반이면 짝수 쪽", () => {
  assert.equal(round(0.25, 1), 0.2);
  assert.equal(round(0.75, 1), 0.8);
  assert.equal(round(111.19492664, 1), 111.2);
  assert.equal(round(37.6512345678, 6), 37.651235);
});

test("coverOf: build_graph.py의 cover_of 규칙", () => {
  assert.deepEqual(coverOf({ tunnel: "building_passage" }), [1, "passage"]);
  assert.deepEqual(coverOf({ tunnel: "yes", layer: "-1" }), [1, "underground"]);
  assert.deepEqual(coverOf({ tunnel: "yes", level: "-2" }), [1, "underground"]);
  assert.deepEqual(coverOf({ tunnel: "yes" }), [1, "indoor"]);
  assert.deepEqual(coverOf({ highway: "corridor" }), [1, "indoor"]);
  assert.deepEqual(coverOf({ indoor: "yes" }), [1, "indoor"]);
  assert.deepEqual(coverOf({ indoor: "corridor" }), [1, "indoor"]);
  for (const c of ["yes", "roof", "arcade", "colonnade"]) assert.deepEqual(coverOf({ covered: c }), [1, "roof"]);
  assert.deepEqual(coverOf({ covered: "partial" }), [0.5, "awning"]);
  assert.deepEqual(coverOf({ covered: "no" }), [0, "open"]);
  assert.deepEqual(coverOf({}), [0, "open"]);
});

test("구간 분할: 교차점(2)에서 나뉘고, 교차하지 않는 중간점(7)은 안 나뉨", () => {
  const { graph } = buildGraph(sample);
  // 100: 1-2, 2-3 / 101: 4-2, 2-5 / 102: 3-6 / 103: 6-8 / 107: 5-9 / 108: 9-10
  assert.equal(graph.edges.length, 8);
  assert.ok(edgeOf(graph, "1", "2") && edgeOf(graph, "2", "3"));
  assert.ok(edgeOf(graph, "4", "2") && edgeOf(graph, "2", "5"));
  const e103 = edgeOf(graph, "6", "8")!;
  assert.equal(e103.geom.length, 3, "중간점 7은 geom에만 들어감");
  assert.equal(graph.nodes["7"], undefined, "중간점 7은 노드가 아님");
  assert.deepEqual(Object.keys(graph.nodes).sort((a, b) => +a - +b), ["1", "2", "3", "4", "5", "6", "8", "9", "10"]);
});

test("거리: 직선 111.2m, 두 칸 222.4m, 계단은 2배", () => {
  const { graph } = buildGraph(sample);
  assert.equal(edgeOf(graph, "2", "5")!.len, 111.2);
  assert.equal(edgeOf(graph, "6", "8")!.len, 222.4);
  assert.equal(edgeOf(graph, "3", "6")!.len, round(ONE_MILLI_DEG_LAT * 2, 1)); // 계단 111.2m → 222.4
});

test("cover: 태그대로 붙고, overrides가 덮어씀", () => {
  const { graph } = buildGraph(sample);
  assert.equal(edgeOf(graph, "1", "2")!.kind, "open");
  assert.equal(edgeOf(graph, "2", "5")!.kind, "roof");
  assert.equal(edgeOf(graph, "5", "9")!.kind, "underground");
  assert.equal(edgeOf(graph, "9", "10")!.cover, 0.5);
  assert.equal(edgeOf(graph, "6", "8")!.name, "골목");

  const fixed = buildGraph(sample, { overrides: { "100": { cover: 1, kind: "roof" } } }).graph;
  assert.equal(edgeOf(fixed, "1", "2")!.kind, "roof");
  assert.equal(edgeOf(fixed, "2", "3")!.cover, 1);
});

test("걸을 수 없는 길(motorway)과 highway 없는 길은 빠짐", () => {
  const { graph } = buildGraph(sample);
  assert.ok(!graph.edges.some((e) => e.osm_way === 105 || e.osm_way === 106 || e.osm_way === 109));
});

test("끊긴 조각 제거: 가장 큰 연결망만 남음", () => {
  const { graph, stats } = buildGraph(sample);
  assert.equal(stats.components, 2);
  assert.equal(graph.nodes["20"], undefined);
  assert.ok(!graph.edges.some((e) => e.osm_way === 104));
});

test("bboxFromQuery: 쿼리에서 범위 읽기", () => {
  assert.deepEqual(bboxFromQuery("[out:json][timeout:90][bbox:37.6480,127.0520,37.6680,127.0820];"), [37.648, 127.052, 37.668, 127.082]);
  assert.equal(bboxFromQuery("[out:json];"), undefined);
});

test("범위 자르기: 범위 밖 점은 버리고, 밖으로 나갔다 들어온 길은 두 조각", () => {
  // 위도 37.652까지만 범위 안 → 103의 7(37.652)까지만, 8과 10은 밖
  const { graph } = buildGraph(sample, { bbox: [37.64, 127.05, 37.652, 127.07] });
  assert.equal(graph.nodes["8"], undefined);
  assert.equal(graph.nodes["10"], undefined);
  assert.equal(edgeOf(graph, "6", "7")!.len, 111.2, "103은 6-7까지만 남음");

  const zigzag: { elements: OsmElement[] } = {
    elements: [
      node(1, 37.65, 127.06), node(2, 37.651, 127.06), node(3, 37.66, 127.06), node(4, 37.652, 127.06), node(5, 37.653, 127.06),
      way(1, [1, 2, 3, 4, 5], { highway: "footway" }),
    ],
  };
  const { stats } = buildGraph(zigzag, { bbox: [37.64, 127.05, 37.655, 127.07] });
  assert.equal(stats.components, 2, "밖에 나간 3에서 끊겨 1-2, 4-5 두 조각");
});

test("POI: 출입구 이름이 없으면 ref, 쉘터 있는 정류장도 포함", () => {
  const { graph } = buildGraph(sample);
  assert.deepEqual(graph.pois, [
    { kind: "subway_entrance", name: "3", at: [37.6505, 127.0605] },
    { kind: "shelter", name: "노원역", at: [37.6506, 127.0606] },
  ]);
});

/* ---------- 쉘터 반영 ---------- */

// 남북으로 곧은 길 1-2 (약 222m), 가운데 옆 5m에 쉘터
const street = (shelterAt: [number, number], extra: OsmElement[] = []): { elements: OsmElement[] } => ({
  elements: [
    node(1, 37.65, 127.06), node(2, 37.652, 127.06),
    node(50, shelterAt[0], shelterAt[1], { highway: "bus_stop", shelter: "yes", name: "정류장" }),
    way(1, [1, 2], { highway: "footway", name: "큰길" }),
    ...extra,
  ],
});
const LON_5M = 5 / (111194.93 * Math.cos((37.651 * Math.PI) / 180)); // 경도 5m

test("쉘터: 가장 가까운 구간을 잘라 10m만 가림 0.8", () => {
  const { graph, log } = buildGraph(street([37.651, 127.06 + LON_5M]));
  assert.equal(graph.edges.length, 3, "앞 · 쉘터 · 뒤 세 조각");
  const sh = graph.edges.filter((e) => e.kind === "shelter");
  assert.equal(sh.length, 1);
  assert.equal(sh[0].cover, 0.8);
  assert.equal(sh[0].source, "shelter");
  assert.equal(sh[0].name, "정류장");
  assert.ok(Math.abs(sh[0].len - 10) < 0.2, `쉘터 구간 길이 ${sh[0].len}`);
  const total = graph.edges.reduce((s, e) => s + e.len, 0);
  assert.ok(Math.abs(total - 2 * ONE_MILLI_DEG_LAT) < 0.3, "자른 뒤에도 전체 길이 그대로");
  // 조각이 이어져 있는지: 1 → 새 점 → 새 점 → 2
  const open = graph.edges.filter((e) => e.kind === "open");
  assert.deepEqual(new Set([open[0].a, open[1].b, sh[0].a, sh[0].b]).size, 4);
  assert.ok(open.some((e) => e.a === "1") && open.some((e) => e.b === "2"));
  assert.match(log[0], /정류장/);
});

test("쉘터: 길 끝 가까이면 끝까지만 자름 (조각 2개)", () => {
  const { graph } = buildGraph(street([37.65, 127.06 + LON_5M]));
  assert.equal(graph.edges.length, 2);
  const sh = graph.edges.find((e) => e.kind === "shelter")!;
  assert.equal(sh.a, "1");
  assert.ok(sh.len > 4 && sh.len < 6, `쉘터 구간 ${sh.len}m (끝에서 5m)`);
});

test("쉘터: 30m보다 멀면 반영 안 함", () => {
  const { graph, log } = buildGraph(street([37.651, 127.06 + LON_5M * 8]));
  assert.equal(graph.edges.length, 1);
  assert.match(log[0], /건너뜀/);
});

/* ---------- 직접 넣은 길 ---------- */

test("직접 넣은 길: 양 끝이 가장 가까운 노드에 붙고, 지름길이 됨", () => {
  const manual: ManualEdge[] = [{
    id: "test-tunnel", name: "시험 지하통로", kind: "underground", cover: 1,
    coords: [[37.6501, 127.0591], [37.6515, 127.0598], [37.6521, 127.0601]], // 1 근처 → 9 근처
    memo: { checked_on: null, source: "테스트" },
  }];
  const { graph, log } = buildGraph(sample, { manualEdges: manual });
  const m = graph.edges.find((e) => e.manual_id === "test-tunnel")!;
  assert.equal(m.a, "1");
  assert.equal(m.b, "9");
  assert.equal(m.source, "manual");
  assert.equal(m.osm_way, null);
  assert.equal(m.cover, 1);
  assert.deepEqual(m.geom[0], graph.nodes["1"], "geom 첫 점은 붙은 노드");
  assert.deepEqual(m.geom.at(-1), graph.nodes["9"]);
  assert.equal(m.geom.length, 5, "노드 + 좌표 3개 + 노드");
  assert.match(log.at(-1)!, /test-tunnel/);
});

test("직접 넣은 길: 너무 멀면 경고, 양 끝이 같은 노드면 건너뜀", () => {
  const far: ManualEdge = {
    id: "far", name: "먼 길", kind: "indoor", cover: 1,
    coords: [[37.64, 127.059], [37.6501, 127.0591]], memo: { checked_on: null, source: "테스트" },
  };
  const same: ManualEdge = { ...far, id: "same", coords: [[37.6501, 127.0591], [37.6502, 127.0592]] };
  const { graph, log } = buildGraph(sample, { manualEdges: [far, same] });
  assert.match(log.find((l) => l.includes('"far"'))!, /확인 필요/);
  assert.match(log.find((l) => l.includes('"same"'))!, /건너뜀/);
  assert.ok(!graph.edges.some((e) => e.manual_id === "same"));
});

test("직접 넣은 지하 길: 끝 가까이(60m 안)에 출입구가 있으면 출입구에 붙고, 출입구는 보도와 이어짐", () => {
  const manual: ManualEdge[] = [{
    id: "to-exit", name: "출구로 가는 통로", kind: "underground", cover: 1,
    coords: [[37.6522, 127.0601], [37.6506, 127.0604]], // 시작은 9 근처(출입구 없음), 끝은 3번 출구 14m 옆
    memo: { checked_on: null, source: "테스트" },
  }];
  const { graph, log } = buildGraph(sample, { manualEdges: manual });
  const exit = graph.pois.find((p) => p.kind === "subway_entrance")!;
  assert.ok(exit.node, "출입구 POI에 노드 id가 생김");
  assert.deepEqual(graph.nodes[exit.node!], [37.6505, 127.0605], "노드는 출입구 자리");

  const m = graph.edges.find((e) => e.manual_id === "to-exit")!;
  assert.equal(m.a, "9", "출입구가 없는 쪽은 가장 가까운 노드");
  assert.equal(m.b, exit.node, "출입구가 있는 쪽은 출입구 노드");

  const link = graph.edges.find((e) => e.source === "entrance")!;
  assert.equal(link.a, exit.node);
  assert.equal(link.cover, 0);
  assert.equal(link.name, "3번 출구 앞");
  assert.ok(graph.nodes[link.b] && link.b !== exit.node, "보도 노드와 이어짐");

  const line = log.find((l) => l.includes('"to-exit"'))!;
  assert.match(line, /3번 출구/);
  assert.match(line, /입구 위치 확인 필요/, "출입구 없는 쪽은 경고");
});

test("건물 출입구: 건물 이름으로 'OO 입구', 실내 길이 지하철 출입구처럼 붙음, 비상구는 뺌", () => {
  const data = {
    elements: [
      ...sample.elements,
      node(40, 37.6521, 127.0612, { entrance: "main" }),
      node(41, 37.6523, 127.0612), node(42, 37.6523, 127.0614),
      node(43, 37.6524, 127.0612, { entrance: "emergency" }),
      way(200, [40, 41, 42, 40], { building: "yes", name: "909동" }),
    ],
  };
  const manual: ManualEdge[] = [{
    id: "lobby", name: "로비 통로", kind: "indoor", cover: 1,
    coords: [[37.6522, 127.0601], [37.6521, 127.0611]], // 9 근처 → 909동 입구 9m 옆
    memo: { checked_on: null, source: "테스트" },
  }];
  const { graph, log } = buildGraph(data, { manualEdges: manual });
  const doors = graph.pois.filter((p) => p.kind === "building_entrance");
  assert.equal(doors.length, 1, "비상구(emergency)는 빠짐");
  assert.equal(doors[0].name, "909동 입구");
  assert.ok(doors[0].node);
  const m = graph.edges.find((e) => e.manual_id === "lobby")!;
  assert.equal(m.b, doors[0].node);
  assert.ok(graph.edges.some((e) => e.source === "entrance" && e.name === "909동 입구 앞"));
  assert.match(log.find((l) => l.includes('"lobby"'))!, /909동 입구/);
  assert.ok(!graph.edges.some((e) => e.osm_way === 200), "건물 외곽선은 길이 아님");
});

test("직접 넣은 지붕 길(roof)은 출입구에 붙지 않음", () => {
  const manual: ManualEdge[] = [{
    id: "roof", name: "지붕 길", kind: "roof", cover: 1,
    coords: [[37.6522, 127.0601], [37.6506, 127.0604]], memo: { checked_on: null, source: "테스트" },
  }];
  const { graph } = buildGraph(sample, { manualEdges: manual });
  assert.ok(!graph.edges.some((e) => e.source === "entrance"));
  assert.equal(graph.pois[0].node, undefined);
});

test("projectOnPolyline / slicePolyline", () => {
  const geom: [number, number][] = [[37.65, 127.06], [37.651, 127.06], [37.652, 127.06]];
  const p = projectOnPolyline([37.6515, 127.06 + LON_5M], geom);
  assert.ok(Math.abs(p.dist - 5) < 0.05);
  assert.ok(Math.abs(p.along - ONE_MILLI_DEG_LAT * 1.5) < 0.05);
  const part = slicePolyline(geom, 50, 150);
  assert.equal(part.length, 3, "중간 꼭짓점 포함");
  assert.ok(Math.abs(haversine(part[0], part[1]) + haversine(part[1], part[2]) - 100) < 0.01);
});
