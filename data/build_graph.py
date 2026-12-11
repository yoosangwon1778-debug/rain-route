#!/usr/bin/env python3
"""OSM(Overpass JSON) -> 비 덜 맞는 길 경로 그래프(JSON)

사용법:
  python3 build_graph.py sanggye.osm.json graph.json [overrides.json]

출력:
  graph.json   : {"nodes": {id: [lat, lon]}, "edges": [...], "pois": [...]}
  graph.geojson: geojson.io 에 끌어다 놓고 확인하는 용도
"""
import json, math, sys
from collections import defaultdict

WALKABLE = {"footway", "pedestrian", "path", "steps", "living_street", "residential",
            "service", "unclassified", "tertiary", "secondary", "primary", "corridor", "crossing"}
STEPS_PENALTY = 2.0  # 계단은 실제 길이의 2배로 계산


def haversine(a, b):
    R = 6371000
    la1, lo1, la2, lo2 = map(math.radians, (a[0], a[1], b[0], b[1]))
    h = math.sin((la2 - la1) / 2) ** 2 + math.cos(la1) * math.cos(la2) * math.sin((lo2 - lo1) / 2) ** 2
    return 2 * R * math.asin(math.sqrt(h))


def cover_of(t):
    """태그를 보고 가림 정도(0~1)와 종류를 정한다. 규칙은 여기만 고치면 된다."""
    if t.get("tunnel") == "building_passage":
        return 1.0, "passage"
    if t.get("tunnel") == "yes" or t.get("highway") == "corridor":
        return 1.0, "underground" if t.get("level", "0").startswith("-") or t.get("layer", "0").startswith("-") else "indoor"
    if t.get("indoor") in ("yes", "corridor"):
        return 1.0, "indoor"
    cov = t.get("covered")
    if cov in ("yes", "roof", "arcade", "colonnade"):
        return 1.0, "roof"
    if cov == "partial":
        return 0.5, "awning"
    return 0.0, "open"


def main(src, dst, ov_path=None):
    data = json.load(open(src, encoding="utf-8"))
    nodes, ways, pois = {}, [], []
    for el in data["elements"]:
        if el["type"] == "node":
            nodes[el["id"]] = (el["lat"], el["lon"])
            t = el.get("tags", {})
            if t.get("railway") == "subway_entrance":
                pois.append({"kind": "subway_entrance", "name": t.get("name") or t.get("ref"), "at": [el["lat"], el["lon"]]})
            elif t.get("shelter") == "yes" or t.get("amenity") == "shelter":
                pois.append({"kind": "shelter", "name": t.get("name"), "at": [el["lat"], el["lon"]]})
    for el in data["elements"]:
        if el["type"] != "way":
            continue
        t = el.get("tags", {})
        if t.get("highway") in WALKABLE or cover_of(t)[0] > 0 and t.get("highway"):
            ways.append(el)

    # 여러 길이 만나는 점(교차점)과 끝점만 그래프 노드로 남긴다
    use = defaultdict(int)
    for w in ways:
        for i, n in enumerate(w["nodes"]):
            use[n] += 2 if i in (0, len(w["nodes"]) - 1) else 1
    is_vertex = lambda n: use[n] >= 2

    overrides = json.load(open(ov_path, encoding="utf-8")) if ov_path else {}
    edges = []
    for w in ways:
        t = w.get("tags", {})
        cover, kind = cover_of(t)
        ov = overrides.get(str(w["id"]))
        if ov:
            cover, kind = ov.get("cover", cover), ov.get("kind", kind)
        name = t.get("name")
        seq = [n for n in w["nodes"] if n in nodes]
        start = 0
        for i in range(1, len(seq)):
            if is_vertex(seq[i]) or i == len(seq) - 1:
                part = seq[start:i + 1]
                length = sum(haversine(nodes[part[k]], nodes[part[k + 1]]) for k in range(len(part) - 1))
                if t.get("highway") == "steps":
                    length *= STEPS_PENALTY
                if length > 0:
                    edges.append({"a": part[0], "b": part[-1], "len": round(length, 1),
                                  "cover": cover, "kind": kind, "name": name, "osm_way": w["id"],
                                  "geom": [[round(nodes[n][0], 6), round(nodes[n][1], 6)] for n in part]})
                start = i

    # 가장 큰 연결 덩어리만 남긴다 (끊긴 조각 제거)
    adj = defaultdict(set)
    for e in edges:
        adj[e["a"]].add(e["b"]); adj[e["b"]].add(e["a"])
    seen, best = set(), set()
    for s in adj:
        if s in seen:
            continue
        comp, stack = set(), [s]
        while stack:
            u = stack.pop()
            if u in comp:
                continue
            comp.add(u); stack.extend(adj[u] - comp)
        seen |= comp
        if len(comp) > len(best):
            best = comp
    edges = [e for e in edges if e["a"] in best]
    used = {e["a"] for e in edges} | {e["b"] for e in edges}

    out = {"nodes": {str(n): [round(nodes[n][0], 6), round(nodes[n][1], 6)] for n in used},
           "edges": [{**e, "a": str(e["a"]), "b": str(e["b"])} for e in edges], "pois": pois}
    json.dump(out, open(dst, "w", encoding="utf-8"), ensure_ascii=False, separators=(",", ":"))

    gj = {"type": "FeatureCollection", "features": [
        {"type": "Feature", "properties": {"cover": e["cover"], "kind": e["kind"], "name": e["name"], "osm_way": e["osm_way"],
                                           "stroke": "#f5b700" if e["cover"] >= 1 else "#9b8cf0" if e["cover"] > 0 else "#2d63e8",
                                           "stroke-width": 4 if e["cover"] > 0 else 2},
         "geometry": {"type": "LineString", "coordinates": [[p[1], p[0]] for p in e["geom"]]}} for e in edges] + [
        {"type": "Feature", "properties": {"kind": p["kind"], "name": p["name"], "marker-color": "#f5b700"},
         "geometry": {"type": "Point", "coordinates": [p["at"][1], p["at"][0]]}} for p in pois]}
    json.dump(gj, open(dst.rsplit(".", 1)[0] + ".geojson", "w", encoding="utf-8"), ensure_ascii=False)

    total = sum(e["len"] for e in edges)
    by = defaultdict(float)
    for e in edges:
        by[e["kind"]] += e["len"]
    print(f"노드 {len(used)}개, 구간 {len(edges)}개, 전체 {total/1000:.1f}km")
    for k, v in sorted(by.items(), key=lambda x: -x[1]):
        print(f"  {k:12s} {v/1000:6.2f}km ({v/total*100:4.1f}%)")
    print(f"쉘터·출입구 지점 {len(pois)}개 (경로에는 아직 안 들어감, 2단계에서 연결)")


if __name__ == "__main__":
    if len(sys.argv) < 3:
        sys.exit(__doc__)
    main(*sys.argv[1:4])
