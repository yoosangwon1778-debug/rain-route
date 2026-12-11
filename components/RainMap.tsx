"use client";

import "leaflet/dist/leaflet.css";
import L from "leaflet";
import { useEffect, useMemo, useRef } from "react";
import {
  CircleMarker, MapContainer, Marker, Pane, Polyline, TileLayer, Tooltip, useMap, useMapEvents,
} from "react-leaflet";
import { stepGeometry, type RouteEntrance, type RouteResult } from "@/lib/routing";
import type { Graph, LatLon } from "@/lib/types";
import styles from "./RainMap.module.css";

const WET = "#2d63e8";
const DRY = "#f5b700";
const INK = "#16191d";

type Props = {
  graph: Graph;
  from: LatLon;
  to: LatLon;
  result: RouteResult | null;
  /** 경로가 지하·실내로 들어가고 나오는 곳 */
  entrances: RouteEntrance[];
  /** 출발이나 도착을 고르는 중이면 커서를 십자로 */
  picking: boolean;
  onPick: (at: LatLon) => void;
  /** 바뀌면 경로에 맞춰 화면을 다시 맞춤 */
  fitKey: number;
};

function ClickToPick({ onPick }: { onPick: (at: LatLon) => void }) {
  useMapEvents({ click: (e) => onPick([e.latlng.lat, e.latlng.lng]) });
  return null;
}

/** fitKey 가 바뀔 때만 (처음, '처음 예시로') 두 경로가 다 보이게 맞춘다. 사용자가 고를 때는 화면을 그대로 둔다 */
function FitToRoute({ fitKey, points }: { fitKey: number; points: LatLon[] }) {
  const map = useMap();
  const latest = useRef(points);
  useEffect(() => { latest.current = points; });
  useEffect(() => {
    if (latest.current.length < 2) return;
    map.fitBounds(L.latLngBounds(latest.current), { padding: [56, 56], maxZoom: 18 });
  }, [fitKey, map]);
  return null;
}

const pin = (label: string, kind: "from" | "to") =>
  L.divIcon({
    className: "rr-pin-wrap",
    html: `<span class="rr-pin rr-pin-${kind}">${label}</span>`,
    iconSize: [30, 30],
    iconAnchor: [15, 15],
  });
const FROM_ICON = pin("출", "from");
const TO_ICON = pin("도", "to");

const door = (e: RouteEntrance) =>
  L.divIcon({
    className: "rr-door-wrap",
    html: `<span class="rr-door${e.label ? "" : " rr-door-unknown"}"><b>${e.enter ? "들어감" : "나옴"}</b>${e.label ?? "입구 확인 필요"}</span>`,
    iconSize: [0, 0],
    iconAnchor: [0, 0],
  });

export default function RainMap({ graph, from, to, result, entrances, picking, onPick, fitKey }: Props) {
  const routePoints = useMemo<LatLon[]>(() => {
    const pts: LatLon[] = [from, to];
    if (result) for (const r of [result.shortest, result.dry]) for (const s of r.steps) pts.push(...s.edge.geom);
    return pts;
  }, [from, to, result]);

  // 그래프 전체 범위로 처음 화면을 맞추고, 너무 멀리 끌고 가지 못하게 막는다
  const bounds = useMemo(() => {
    const pts = Object.values(graph.nodes);
    const lats = pts.map((p) => p[0]), lons = pts.map((p) => p[1]);
    return L.latLngBounds([Math.min(...lats), Math.min(...lons)], [Math.max(...lats), Math.max(...lons)]);
  }, [graph]);

  // 지붕 데이터 층 (경로와 상관없이 늘 보임)
  const covered = useMemo(() => graph.edges.filter((e) => e.cover > 0), [graph]);

  return (
    <div className={`${styles.wrap} ${picking ? styles.picking : ""}`}>
      <MapContainer
        className={styles.map}
        bounds={bounds.pad(-0.18)}
        maxBounds={bounds.pad(0.25)}
        minZoom={14}
        maxZoom={19}
        zoomSnap={0.5}
        scrollWheelZoom
        attributionControl
      >
        <TileLayer
          url="https://tile.openstreetmap.org/{z}/{x}/{y}.png"
          attribution='&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors'
          maxZoom={19}
        />
        <ClickToPick onPick={onPick} />
        <FitToRoute fitKey={fitKey} points={routePoints} />

        <Pane name="covers" style={{ zIndex: 410 }}>
          {covered.map((e, i) => (
            <Polyline
              key={i}
              positions={e.geom}
              pathOptions={{
                color: DRY,
                weight: e.kind === "underground" ? 4 : 6,
                opacity: e.cover >= 1 ? 0.75 : 0.6,
                dashArray: e.kind === "underground" ? "2 8" : e.cover < 1 ? "5 6" : undefined,
                lineCap: "round",
              }}
            >
              <Tooltip sticky>{`${e.name ?? "이름 없는 길"} (가림 ${e.cover})${e.source === "manual" ? ", 직접 넣은 길" : ""}`}</Tooltip>
            </Polyline>
          ))}
          {graph.pois.map((p, i) => (
            <CircleMarker
              key={i}
              center={p.at}
              radius={p.kind === "shelter" ? 6 : 4}
              pathOptions={{
                color: INK, weight: 1.5,
                fillColor: p.kind === "shelter" ? DRY : "#ffffff", fillOpacity: 1,
              }}
            >
              <Tooltip>{p.kind === "shelter" ? `쉘터 ${p.name ?? ""}` : `지하철 출입구 ${p.name ?? ""}`}</Tooltip>
            </CircleMarker>
          ))}
        </Pane>

        {result && (
          <>
            <Pane name="dry" style={{ zIndex: 420 }}>
              {/* 덜 젖는 경로: 먹색 테두리 위에 구간마다 노랑·파랑 */}
              <Polyline
                positions={result.dry.steps.map(stepGeometry)}
                pathOptions={{ color: INK, weight: 13, opacity: 0.28, lineCap: "round", lineJoin: "round" }}
                interactive={false}
              />
              {result.dry.steps.map((s, i) => {
                const g = stepGeometry(s);
                const c = s.edge.cover;
                return c > 0 && c < 1 ? (
                  <Polyline key={i} positions={g} interactive={false}
                    pathOptions={{ color: DRY, weight: 7, dashArray: "6 6", lineCap: "butt" }} />
                ) : (
                  <Polyline key={i} positions={g} interactive={false}
                    pathOptions={{ color: c >= 1 ? DRY : WET, weight: 7, lineCap: "round", lineJoin: "round" }} />
                );
              })}
              {/* 일부 가림 구간은 파랑 바탕 위에 노랑 점선 */}
              {result.dry.steps.filter((s) => s.edge.cover > 0 && s.edge.cover < 1).map((s, i) => (
                <Polyline key={`h${i}`} positions={stepGeometry(s)} interactive={false}
                  pathOptions={{ color: WET, weight: 7, opacity: 0.9, dashArray: "6 6", dashOffset: "6", lineCap: "butt" }} />
              ))}
            </Pane>
            <Pane name="shortest" style={{ zIndex: 430 }}>
              {/* 색 있는 바탕 지도 위에서도 점선이 보이게 흰 테두리 */}
              <Polyline
                positions={result.shortest.steps.map(stepGeometry)}
                pathOptions={{ color: "#ffffff", weight: 7, opacity: 0.75, lineCap: "round", lineJoin: "round" }}
                interactive={false}
              />
              <Polyline
                positions={result.shortest.steps.map(stepGeometry)}
                pathOptions={{ color: INK, weight: 3, dashArray: "1 8", lineCap: "round", opacity: 0.9 }}
                interactive={false}
              />
            </Pane>
          </>
        )}

        <Pane name="doors" style={{ zIndex: 590 }}>
          {entrances.map((e) => (
            <Marker key={`${e.node}-${e.enter}`} position={e.at} icon={door(e)} keyboard={false} interactive={false} pane="doors" />
          ))}
        </Pane>

        <Marker position={from} icon={FROM_ICON} keyboard={false} interactive={false} />
        <Marker position={to} icon={TO_ICON} keyboard={false} interactive={false} />
      </MapContainer>
    </div>
  );
}
