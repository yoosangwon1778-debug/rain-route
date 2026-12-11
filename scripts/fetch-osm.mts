/**
 * data/query.overpassql 로 Overpass API에서 원본 데이터를 받아 data/sanggye.osm.json 에 저장
 *
 * 사용법: npm run fetch:osm
 * (원본 *.osm.json 은 커밋하지 않는다. 받는 데 30초~1분 걸림)
 */
import { readFileSync, writeFileSync } from "node:fs";

const ENDPOINT = "https://overpass-api.de/api/interpreter";
const query = readFileSync(new URL("../data/query.overpassql", import.meta.url), "utf-8");
const dst = new URL("../data/sanggye.osm.json", import.meta.url);

console.log("Overpass에 요청하는 중...");
const res = await fetch(ENDPOINT, {
  method: "POST",
  // User-Agent 가 없거나 흔한 기본값이면 Overpass가 406으로 거절할 때가 있다
  headers: { "Content-Type": "application/x-www-form-urlencoded", "User-Agent": "rain-route-dev/0.1" },
  body: new URLSearchParams({ data: query }),
});
if (!res.ok) {
  console.error(`실패: ${res.status} ${res.statusText}\n${(await res.text()).slice(0, 500)}`);
  process.exit(1);
}
const text = await res.text();
const { elements } = JSON.parse(text) as { elements: { type: string }[] };
writeFileSync(dst, text, "utf-8");
const count = (t: string) => elements.filter((e) => e.type === t).length;
console.log(`data/sanggye.osm.json 저장 (${(text.length / 1024).toFixed(0)}KB, 점 ${count("node")}개, 길 ${count("way")}개)`);
