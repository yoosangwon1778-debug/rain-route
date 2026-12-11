"use client";

import dynamic from "next/dynamic";
import { useEffect, useMemo, useRef, useState } from "react";
import {
  findRoutes, formatMinutes, legText, nearestNode, prepareGraph, rainMl, routeEntrances, routeLegs,
  shortMinutes, stepGeometry, verdictText,
  type Route, type RouteLeg, type RouteResult, type RoutingGraph,
} from "@/lib/routing";
import type { Graph, LatLon } from "@/lib/types";
import type { MapView, RouteChoice } from "./RainMap";
import styles from "./RouteApp.module.css";

// 카카오 지도 SDK는 브라우저에서만 돌아서 서버에서 그리지 않는다
const RainMap = dynamic(() => import("./RainMap"), {
  ssr: false,
  loading: () => <div className={styles.mapLoading}>지도를 여는 중…</div>,
});

/** 처음 열었을 때: 노원역 3번 출구 쪽 → 2번 출구 쪽 (환승통로를 지나는 쌍). 좌표로 두고 가장 가까운 노드에 붙인다 */
const DEFAULT_FROM: LatLon = [37.654981, 127.060271];
const DEFAULT_TO: LatLon = [37.656045, 127.062539];
const DEFAULT_DETOUR = 3;
/** 이보다 멀리 누르면 길이 아닌 곳으로 본다 */
const MAX_PICK_M = 150;

const RAIN_OPTIONS = [
  { value: 1, label: "약한 비 1mm/h" },
  { value: 5, label: "보통 비 5mm/h" },
  { value: 15, label: "강한 비 15mm/h" },
  { value: 30, label: "매우 강한 비 30mm/h" },
];

type Ends = { from: string; to: string };
type Slot = "from" | "to";
const SLOT_NAME: Record<Slot, string> = { from: "출발", to: "도착" };

/** 노드에 붙은 길 이름 (없으면 null) */
function placeName(rg: RoutingGraph, id: string): string | null {
  const i = rg.index.get(id);
  if (i === undefined) return null;
  for (const [, k] of rg.adj[i]) {
    const name = rg.edges[k].name;
    if (name) return name;
  }
  return null;
}

/** 구간 비율 띠: 같은 가림끼리 이어 붙인다 */
function stripParts(r: Route) {
  const parts: { cover: number; len: number }[] = [];
  for (const { edge } of r.steps) {
    const cover = edge.cover >= 1 ? 1 : edge.cover > 0 ? 0.5 : 0;
    const last = parts.at(-1);
    if (last && last.cover === cover) last.len += edge.len;
    else parts.push({ cover, len: edge.len });
  }
  return parts;
}

/** 경로 카드. 누르면 그 경로를 지도에 진하게 그린다 */
function RouteCard({ title, variant, route, mm, selected, onSelect }: {
  title: string; variant: RouteChoice; route: Route; mm: number; selected: boolean; onSelect: () => void;
}) {
  return (
    <button type="button" className={styles.card} aria-pressed={selected} onClick={onSelect}>
      <span className={styles.cardTitle}>
        <i className={variant === "short" ? styles.swShort : styles.swDry} aria-hidden="true" />
        {title}
        {selected && <em className={styles.cardOn}>지도에 표시 중</em>}
      </span>
      <span className={styles.nums}>
        <span><b>{formatMinutes(route.minutes)}</b><small>걷는 시간</small></span>
        <span><b>{Math.round(route.wet)}m</b><small>비 맞는 거리</small></span>
        <span><b>{rainMl(route, mm)}mL</b><small>맞는 빗물(어림)</small></span>
      </span>
      <span className={styles.strip} aria-hidden="true">
        {stripParts(route).map((p, i) => (
          <span
            key={i}
            style={{ width: `${(p.len / route.length) * 100}%` }}
            className={p.cover >= 1 ? styles.dry : p.cover > 0 ? styles.half : styles.wet}
          />
        ))}
      </span>
    </button>
  );
}

/** 지도 위 말풍선: 경로 가운데에 하나만 */
function bubbleText(r: RouteResult, selected: RouteChoice): string {
  if (r.dry === r.shortest) return r.shortest.wet < 1 ? "비 거의 안 맞음" : "최단이 가장 덜 젖어요";
  if (selected === "short") return `최단 · 비 ${Math.round(r.shortest.wet)}m`;
  return `+${shortMinutes(r.extraMinutes)} · 비 ${r.cutPercent}%↓`;
}

/** 단계 하나를 지도에서 보여 줄 범위 */
const legView = (leg: RouteLeg): LatLon[] => (leg.type === "door" ? [leg.door.at] : leg.points);

export default function RouteApp() {
  const [graph, setGraph] = useState<Graph | null>(null);
  const [loadError, setLoadError] = useState(false);
  const [ends, setEnds] = useState<Ends | null>(null);
  /** 지금 고르는 칸. 칸을 누르면 정해지고, 지도를 한 번 누르면 풀린다 */
  const [picking, setPicking] = useState<Slot | null>(null);
  const [detour, setDetour] = useState(DEFAULT_DETOUR);
  const [mm, setMm] = useState(5);
  const [notice, setNotice] = useState("");
  /** 지도에 진하게 그릴 경로. 기본은 덜 젖는 경로 */
  const [selected, setSelected] = useState<RouteChoice>("dry");
  /** 지도가 맞출 범위. points 가 null 이면 경로 전체 */
  const [focus, setFocus] = useState<{ key: number; points: LatLon[] | null }>({ key: 0, points: null });
  const mapBoxRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    let alive = true;
    fetch("/data/graph.json")
      .then((r) => { if (!r.ok) throw new Error(String(r.status)); return r.json() as Promise<Graph>; })
      .then((g) => { if (alive) setGraph(g); })
      .catch(() => { if (alive) setLoadError(true); });
    return () => { alive = false; };
  }, []);

  const rg = useMemo(() => (graph ? prepareGraph(graph) : null), [graph]);

  const defaultEnds = useMemo<Ends | null>(
    () => (rg ? { from: nearestNode(rg, DEFAULT_FROM).id, to: nearestNode(rg, DEFAULT_TO).id } : null),
    [rg],
  );
  const current = ends ?? defaultEnds;

  const result = useMemo(
    () => (rg && current ? findRoutes(rg, current.from, current.to, detour) : null),
    [rg, current, detour],
  );

  const coveredKm = useMemo(() => {
    if (!graph) return 0;
    return graph.edges.reduce((s, e) => s + (e.cover >= 1 ? e.len : 0), 0) / 1000;
  }, [graph]);
  const shelterCount = graph?.pois.filter((p) => p.kind === "shelter").length ?? 0;

  // 경로가 바뀌면 덜 젖는 경로를 다시 고르고, 지도를 경로 전체에 맞춘다
  const [seen, setSeen] = useState(result);
  if (seen !== result) {
    setSeen(result);
    setSelected("dry");
    setFocus((f) => ({ key: f.key + 1, points: null }));
  }

  const selRoute = result ? (selected === "short" ? result.shortest : result.dry) : null;
  const doors = useMemo(
    () => (rg && graph && selRoute ? routeEntrances(rg, selRoute, graph.pois) : []),
    [rg, graph, selRoute],
  );
  const legs = useMemo(
    () => (rg && graph && selRoute ? routeLegs(rg, selRoute, graph.pois) : []),
    [rg, graph, selRoute],
  );

  // 두 경로와 출발·도착이 모두 들어오는 범위
  const allPoints = useMemo(() => {
    if (!rg || !current) return [];
    const pts: LatLon[] = [rg.coords[rg.index.get(current.from)!], rg.coords[rg.index.get(current.to)!]];
    if (result) for (const r of [result.shortest, result.dry]) for (const s of r.steps) pts.push(...stepGeometry(s));
    return pts;
  }, [rg, current, result]);
  const view: MapView = { key: focus.key, points: focus.points ?? allPoints };

  /** 지도를 보이게 한다 (한 줄 화면에서는 지도가 위에 있어 올려 준다) */
  function showMap() {
    if (!window.matchMedia("(max-width: 900px)").matches) return;
    const smooth = !window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    mapBoxRef.current?.scrollIntoView({ behavior: smooth ? "smooth" : "auto", block: "start" });
  }

  function select(c: RouteChoice) {
    setSelected(c);
    setFocus((f) => ({ key: f.key + 1, points: null }));
  }

  function zoomTo(leg: RouteLeg) {
    setFocus((f) => ({ key: f.key + 1, points: legView(leg) }));
    showMap();
  }

  function pick(at: LatLon) {
    if (!rg || !current) return;
    if (!picking) {
      setNotice("출발이나 도착 칸을 먼저 누른 뒤 지도를 눌러 주세요");
      return;
    }
    const near = nearestNode(rg, at);
    if (near.meters > MAX_PICK_M) {
      setNotice("길에서 너무 멀어요. 길 가까이를 눌러 주세요");
      return;
    }
    setEnds(picking === "from" ? { ...current, from: near.id } : { ...current, to: near.id });
    setNotice(`${SLOT_NAME[picking]}을 바꿨어요`);
    setPicking(null);
  }

  function choose(slot: Slot) {
    const on = picking !== slot;
    setPicking(on ? slot : null);
    setNotice(on ? `지도에서 ${SLOT_NAME[slot]} 위치를 눌러 주세요` : "");
    // 한 줄 화면(모바일)에서는 칸이 지도 아래에 있으니 지도로 올려 준다
    if (on) showMap();
  }

  function swap() {
    if (!current) return;
    setEnds({ from: current.to, to: current.from });
    setPicking(null);
  }

  function reset() {
    setEnds(null);
    setPicking(null);
    setDetour(DEFAULT_DETOUR);
    setNotice("처음 예시로 돌아왔어요");
    setSelected("dry");
    setFocus((f) => ({ key: f.key + 1, points: null }));
  }

  const fromName = rg && current ? placeName(rg, current.from) : null;
  const toName = rg && current ? placeName(rg, current.to) : null;

  return (
    <div className={styles.app}>
      <header className={styles.head}>
        <div>
          <h1 className={styles.title}>비 덜 맞는 길</h1>
          <p className={styles.sub}>노원구 상계동, 우산 없이 걷는 날</p>
        </div>
        <label className={styles.wx} title="기상청 초단기예보 RN1(1시간 강수량) 형식의 모의값">
          <span>지금 비</span>
          <select value={mm} onChange={(e) => setMm(Number(e.target.value))} aria-label="강수량">
            {RAIN_OPTIONS.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
          </select>
        </label>
      </header>

      <div className={styles.main}>
        <div className={styles.mapBox} ref={mapBoxRef}>
          {graph && rg && current ? (
            <RainMap
              graph={graph}
              from={rg.coords[rg.index.get(current.from)!]}
              to={rg.coords[rg.index.get(current.to)!]}
              result={result}
              selected={selected}
              onSelect={select}
              doors={doors}
              bubble={result ? bubbleText(result, selected) : null}
              picking={picking !== null}
              onPick={pick}
              view={view}
            />
          ) : (
            <div className={styles.mapLoading} role="status">
              {loadError ? "지도 데이터를 불러오지 못했어요. 새로고침해 주세요" : "지도 데이터를 불러오는 중…"}
            </div>
          )}
          <p className={styles.collecting}>
            지붕 정보 수집 중: 노원역 주변부터
            <span>지금 지붕·지하 {coveredKm.toFixed(1)}km, 쉘터 {shelterCount}곳</span>
          </p>
          {picking && (
            <div className={styles.pickBanner} role="status">
              <b className={picking === "from" ? styles.pinFrom : styles.pinTo} aria-hidden="true">{picking === "from" ? "출" : "도"}</b>
              지도를 눌러 {SLOT_NAME[picking]} 지정
              <button type="button" onClick={() => { setPicking(null); setNotice(""); }}>취소</button>
            </div>
          )}
        </div>

        <aside className={styles.panel}>
          <div className={styles.od}>
            <div className={styles.odRows}>
              <button type="button" className={styles.odRow} aria-pressed={picking === "from"} onClick={() => choose("from")}>
                <b className={styles.pinFrom} aria-hidden="true">출</b>
                <span><small>{picking === "from" ? "지도에서 출발을 눌러 주세요" : "출발"}</small>{fromName ?? "지도에서 고른 곳"}</span>
              </button>
              <button type="button" className={styles.odRow} aria-pressed={picking === "to"} onClick={() => choose("to")}>
                <b className={styles.pinTo} aria-hidden="true">도</b>
                <span><small>{picking === "to" ? "지도에서 도착을 눌러 주세요" : "도착"}</small>{toName ?? "지도에서 고른 곳"}</span>
              </button>
            </div>
            <button type="button" className={styles.swap} onClick={swap} aria-label="출발과 도착 바꾸기">⇅</button>
          </div>
          <p className={styles.hint} role="status">
            {notice || "출발이나 도착 칸을 누른 뒤 지도를 누르면 바뀌어요"}
          </p>

          <p className={styles.verdict} aria-live="polite">
            {result ? verdictText(result) : current && rg ? "이어지는 길을 찾지 못했어요. 다른 곳을 눌러 주세요" : " "}
          </p>

          <div className={styles.slider}>
            <div className={styles.sliderRow}>
              <label htmlFor="detour">돌아가도 괜찮은 시간</label>
              <b>+{detour}분까지</b>
            </div>
            <input
              id="detour" type="range" min={0} max={10} step={1} value={detour}
              onChange={(e) => setDetour(Number(e.target.value))}
            />
          </div>

          {result && (
            result.dry === result.shortest ? (
              <RouteCard title="최단이자 덜 젖는 경로" variant="dry" route={result.dry} mm={mm} selected onSelect={() => select("dry")} />
            ) : (
              <div className={styles.cards} role="group" aria-label="경로 고르기">
                <RouteCard title="덜 젖는 경로" variant="dry" route={result.dry} mm={mm}
                  selected={selected === "dry"} onSelect={() => select("dry")} />
                <RouteCard title="최단 경로" variant="short" route={result.shortest} mm={mm}
                  selected={selected === "short"} onSelect={() => select("short")} />
              </div>
            )
          )}

          {legs.length > 0 && (
            <section className={styles.steps} aria-label="가는 길">
              <h2 className={styles.stepsTitle}>가는 길 <small>누르면 지도에서 그 구간을 보여 줘요</small></h2>
              <ol>
                <li className={styles.stepEnd}><b className={styles.pinFrom} aria-hidden="true">출</b>{fromName ?? "출발"}</li>
                {legs.map((leg, i) => (
                  <li key={i}>
                    <button type="button" onClick={() => zoomTo(leg)}>
                      {leg.type === "door" ? (
                        <i className={`${styles.stepDoor}${leg.door.short ? "" : ` ${styles.stepDoorUnknown}`}`} aria-hidden="true">
                          {leg.door.enter ? "↓" : "↑"}{leg.door.short && /^\d+$/.test(leg.door.short) ? leg.door.short : ""}
                        </i>
                      ) : (
                        <i className={`${styles.stepLine} ${styles[leg.wet]}`} aria-hidden="true" />
                      )}
                      {legText(leg)}
                    </button>
                  </li>
                ))}
                <li className={styles.stepEnd}><b className={styles.pinTo} aria-hidden="true">도</b>{toName ?? "도착"}</li>
              </ol>
            </section>
          )}

          <ul className={styles.legend}>
            <li><i className={styles.dry} />지붕·실내·지하</li>
            <li><i className={styles.half} />차양·쉘터(일부 가림)</li>
            <li><i className={styles.wet} />비 맞는 구간</li>
            <li><i className={styles.gray} />고르지 않은 경로 (누르면 바뀜)</li>
          </ul>

          <button type="button" className={styles.reset} onClick={reset}>처음 예시로 돌아가기</button>
        </aside>
      </div>
    </div>
  );
}
