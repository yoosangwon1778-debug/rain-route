/**
 * data/graph.json -> public/data/graph.json 복사
 *
 * 원본은 data/graph.json 하나만 커밋하고, 웹에서 쓰는 사본은 dev·build 직전에 자동으로 만든다.
 * (package.json 의 predev, prebuild 에서 실행. public/data/ 는 .gitignore)
 */
import { copyFileSync, existsSync, mkdirSync } from "node:fs";

const src = new URL("../data/graph.json", import.meta.url);
const dstDir = new URL("../public/data/", import.meta.url);

if (!existsSync(src)) {
  console.error("data/graph.json 이 없어요. 먼저 npm run build:graph 를 실행하세요.");
  process.exit(1);
}
mkdirSync(dstDir, { recursive: true });
copyFileSync(src, new URL("graph.json", dstDir));
console.log("data/graph.json -> public/data/graph.json 복사");
