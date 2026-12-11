"use client";

import { Fragment, useEffect, useMemo, useRef, useState } from "react";
import { CustomOverlayMap, Map, Polyline, ZoomControl, useKakaoLoader, useMap } from "react-kakao-maps-sdk";
import { stepGeometry, type Route, type RouteEntrance, type RouteResult } from "@/lib/routing";
import type { Graph, LatLon } from "@/lib/types";
import styles from "./RainMap.module.css";

const WET = "#2d63e8";
const DRY = "#f5b700";
const INK = "#16191d";
const GRAY = "#7d848b";

/** 카카오 지도 JavaScript 키. 값은 .env.local 에만 둔다 (화면·로그에 찍지 않음) */
const KAKAO_KEY = process.env.NEXT_PUBLIC_KAKAO_MAP_KEY ?? "";
/** 지도를 불러오는 데 이보다 오래 걸리면 원인 안내를 띄운다 */
const SLOW_MS = 12000;

export type RouteChoice = "dry" | "short";

/** 지도가 맞출 범위. key 가 바뀔 때만 움직인다 (점 하나면 그 자리로 가장 크게 확대) */
export type MapView = { key: number; points: LatLon[] };

type Props = {
  graph: Graph;
  from: LatLon;
  to: LatLon;
  result: RouteResult | null;
  /** 진하게 그릴 경로. 다른 경로는 얇은 회색 */
  selected: RouteChoice;
  onSelect: (c: RouteChoice) => void;
  /** 선택한 경로가 지하·실내로 들어가고 나오는 곳 */
  doors: RouteEntrance[];
  /** 선택한 경로 가운데에 띄울 말풍선 글 */
  bubble: string | null;
  /** 출발이나 도착을 고르는 중이면 커서를 십자로 */
  picking: boolean;
  onPick: (at: LatLon) => void;
  view: MapView;
};

/**
 * 확대·축소 범위. react-kakao-maps-sdk 1.2.2 는 minLevel·maxLevel 프롭을 서로 바꿔 넘겨서
 * (setMinLevel(maxLevel)) 지도가 잠기므로, 카카오 지도에 직접 정한다.
 * 카카오 level 은 숫자가 작을수록 확대: 1 = 카카오맵이 허용하는 가장 큰 확대
 */
const setZoomRange = (map: kakao.maps.Map) => {
  map.setMinLevel(1);
  map.setMaxLevel(5); // 이보다 멀리 축소하면 상계동 경로가 안 보일 만큼 작아짐
};

type Pt = { lat: number; lng: number };
const pt = ([lat, lng]: LatLon): Pt => ({ lat, lng });
const path = (g: LatLon[]) => g.map(pt);

/** 지도가 안 뜰 때 원인 안내 */
function MapProblem({ title, items }: { title: string; items: string[] }) {
  return (
    <div className={styles.problem} role="alert">
      <p className={styles.problemTitle}>{title}</p>
      <ul>{items.map((t) => <li key={t}>{t}</li>)}</ul>
    </div>
  );
}

export default function RainMap(props: Props) {
  if (!KAKAO_KEY) {
    return (
      <MapProblem
        title="카카오 지도 키가 없어서 지도를 열 수 없어요"
        items={[
          "프로젝트 맨 위 폴더의 .env.local 파일에 NEXT_PUBLIC_KAKAO_MAP_KEY=키 한 줄이 있는지 확인해 주세요",
          ".env.local 을 만들거나 고친 뒤에는 개발 서버(npm run dev)를 껐다 켜야 반영돼요",
        ]}
      />
    );
  }
  return <KakaoRainMap {...props} />;
}

function KakaoRainMap(props: Props) {
  const [loading, error] = useKakaoLoader({ appkey: KAKAO_KEY });
  const [slow, setSlow] = useState(false);
  useEffect(() => {
    if (!loading) return;
    const t = setTimeout(() => setSlow(true), SLOW_MS);
    return () => clearTimeout(t);
  }, [loading]);

  const origin = typeof window === "undefined" ? "" : window.location.origin;
  const checks = [
    `카카오 개발자 콘솔 > 앱 > 플랫폼 키 > JavaScript 키의 도메인에 ${origin} 이 등록돼 있는지`,
    "넣은 키가 REST API 키가 아니라 JavaScript 키인지",
    "카카오 개발자 콘솔에서 카카오맵 사용 설정이 켜져 있는지",
    "광고 차단 확장 프로그램이 dapi.kakao.com 을 막고 있지 않은지",
  ];
  if (error) return <MapProblem title="카카오 지도를 불러오지 못했어요" items={checks} />;
  if (loading) {
    return slow
      ? <MapProblem title="카카오 지도가 오래 걸려요" items={["인터넷 연결을 확인해 주세요", ...checks]} />
      : <div className={styles.loading} role="status">지도를 여는 중…</div>;
  }
  return <RouteLayers {...props} />;
}

/** view.key 가 바뀔 때 그 범위로 맞춘다 */
function FitView({ view }: { view: MapView }) {
  const map = useMap();
  const latest = useRef(view);
  useEffect(() => { latest.current = view; });
  useEffect(() => {
    const pts = latest.current.points;
    if (pts.length === 0) return;
    if (pts.length === 1) {
      map.setLevel(1);
      map.setCenter(new kakao.maps.LatLng(pts[0][0], pts[0][1]));
      return;
    }
    const b = new kakao.maps.LatLngBounds();
    for (const [lat, lng] of pts) b.extend(new kakao.maps.LatLng(lat, lng));
    map.setBounds(b, 64, 48, 48, 48);
  }, [view.key, map]);
  return null;
}

type MapKind = "ROADMAP" | "HYBRID";
const MAP_KINDS: { id: MapKind; label: string }[] = [
  { id: "ROADMAP", label: "일반 지도" },
  { id: "HYBRID", label: "스카이뷰" },
];

const routePath = (r: Route) => r.steps.map((s) => path(stepGeometry(s)));

/** 경로를 길이로 반 나눈 자리 (말풍선 위치) */
function midpoint(r: Route): LatLon | null {
  let left = r.length / 2;
  for (const s of r.steps) {
    if (left > s.edge.len) { left -= s.edge.len; continue; }
    const g = stepGeometry(s);
    return g[Math.min(g.length - 1, Math.floor((left / s.edge.len) * (g.length - 1) + 0.5))];
  }
  return null;
}

/** 선택한 경로: 흰 바깥 테두리 + 진한 안쪽 테두리 위에 구간마다 노랑·파랑 */
function SelectedRoute({ route }: { route: Route }) {
  const all = routePath(route);
  return (
    <>
      <Polyline path={all} strokeColor="#ffffff" strokeWeight={12} strokeOpacity={1} zIndex={10} />
      <Polyline path={all} strokeColor={INK} strokeWeight={9} strokeOpacity={1} zIndex={11} />
      {route.steps.map((s, i) => {
        const g = path(stepGeometry(s));
        const c = s.edge.cover;
        if (c > 0 && c < 1) {
          return (
            <Fragment key={i}>
              <Polyline path={g} strokeColor={WET} strokeWeight={6} strokeOpacity={1} zIndex={12} />
              <Polyline path={g} strokeColor={DRY} strokeWeight={6} strokeOpacity={1} strokeStyle="dash" zIndex={13} />
            </Fragment>
          );
        }
        return <Polyline key={i} path={g} strokeColor={c >= 1 ? DRY : WET} strokeWeight={6} strokeOpacity={1} zIndex={12} />;
      })}
    </>
  );
}

function RouteLayers({ graph, from, to, result, selected, onSelect, doors, bubble, picking, onPick, view }: Props) {
  // 처음 중심 (곧바로 FitView 가 경로에 맞춤). 바뀌면 지도가 움직이므로 한 번만 정한다
  const [center] = useState<Pt>(() => pt([(from[0] + to[0]) / 2, (from[1] + to[1]) / 2]));
  const [kind, setKind] = useState<MapKind>("ROADMAP");
  // 회색 선을 누르면 지도 클릭도 같이 들어오므로, 바로 뒤 지도 클릭은 무시
  const lineClickAt = useRef(0);

  // 지붕 데이터 층 (경로와 상관없이 얇게)
  const covered = useMemo(() => graph.edges.filter((e) => e.cover > 0), [graph]);
  const shelters = useMemo(() => graph.pois.filter((p) => p.kind === "shelter"), [graph]);

  const single = !result || result.dry === result.shortest;
  const sel = result ? (selected === "dry" || single ? result.dry : result.shortest) : null;
  const other = result && !single ? (selected === "dry" ? result.shortest : result.dry) : null;
  const otherChoice: RouteChoice = selected === "dry" ? "short" : "dry";
  const mid = sel ? midpoint(sel) : null;

  return (
    <div className={`${styles.wrap} ${picking ? styles.picking : ""}`}>
      <Map
        center={center}
        level={3}
        mapTypeId={kind}
        onCreate={setZoomRange}
        className={styles.map}
        onClick={(_, e) => {
          if (Date.now() - lineClickAt.current < 300) return;
          onPick([e.latLng.getLat(), e.latLng.getLng()]);
        }}
      >
        <ZoomControl position="LEFT" />
        <FitView view={view} />

        {/* 지붕·지하·쉘터: 경로가 아닌 정보 층이라 얇게 */}
        {covered.map((e, i) => (
          <Fragment key={`c${i}`}>
            <Polyline path={path(e.geom)} strokeColor={INK} strokeWeight={5} strokeOpacity={0.45} zIndex={1} />
            <Polyline path={path(e.geom)} strokeColor={DRY} strokeWeight={3} strokeOpacity={0.9}
              strokeStyle={e.kind === "underground" ? "shortdot" : e.cover < 1 ? "shortdash" : "solid"} zIndex={2} />
          </Fragment>
        ))}

        {/* 선택 안 한 경로: 얇은 회색. 누르면 그 경로를 선택 (누르기 쉽게 투명한 넓은 선을 겹침) */}
        {other && (
          <>
            <Polyline path={routePath(other)} strokeColor="#ffffff" strokeWeight={8} strokeOpacity={0.9} zIndex={5} />
            <Polyline path={routePath(other)} strokeColor={GRAY} strokeWeight={4} strokeOpacity={1} zIndex={6} />
            <Polyline path={routePath(other)} strokeColor="#ffffff" strokeWeight={22} strokeOpacity={0.01} zIndex={7}
              onClick={() => { lineClickAt.current = Date.now(); onSelect(otherChoice); }} />
          </>
        )}

        {sel && <SelectedRoute route={sel} />}

        {shelters.map((p, i) => (
          <CustomOverlayMap key={`s${i}`} position={pt(p.at)} zIndex={1}>
            <span className="rr-poi rr-poi-shelter" title={`쉘터 ${p.name ?? ""}`} />
          </CustomOverlayMap>
        ))}

        {/* 출입구: 번호만 적힌 작은 배지. 출입구 바로 위에 떠서 카카오 지도의 출구 표시를 가리지 않음 */}
        {doors.map((d) => (
          <CustomOverlayMap key={`${d.node}-${d.enter}`} position={pt(d.at)} xAnchor={0.5} yAnchor={1} zIndex={4}>
            <span className={`rr-door${d.short ? "" : " rr-door-unknown"}`} title={d.label ?? "입구 위치 확인 필요"}>
              <i aria-hidden="true">{d.enter ? "↓" : "↑"}</i>{d.short ?? "?"}
            </span>
          </CustomOverlayMap>
        ))}

        {bubble && mid && (
          <CustomOverlayMap position={pt(mid)} xAnchor={0.5} yAnchor={1} zIndex={6}>
            <span className={`rr-bubble${selected === "dry" && !single ? " rr-bubble-dry" : ""}`}>{bubble}</span>
          </CustomOverlayMap>
        )}

        {/* 출발·도착: 작은 핀, 아래 꼭짓점이 그 자리 */}
        <CustomOverlayMap position={pt(from)} xAnchor={0.5} yAnchor={1} zIndex={8}><span className="rr-pin rr-pin-from">출</span></CustomOverlayMap>
        <CustomOverlayMap position={pt(to)} xAnchor={0.5} yAnchor={1} zIndex={8}><span className="rr-pin rr-pin-to">도</span></CustomOverlayMap>
      </Map>

      <div className={styles.kinds} role="group" aria-label="지도 종류">
        {MAP_KINDS.map((m) => (
          <button key={m.id} type="button" aria-pressed={kind === m.id} onClick={() => setKind(m.id)}>{m.label}</button>
        ))}
      </div>
      <p className={styles.osm}>경로 데이터 © <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noreferrer">OpenStreetMap</a> contributors</p>
    </div>
  );
}
