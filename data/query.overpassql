/* 노원구 상계동 (노원역~상계역 일대) 보행 데이터
   bbox 순서: 남, 서, 북, 동 */
[out:json][timeout:90][bbox:37.6480,127.0520,37.6680,127.0820];
(
  // 사람이 걸을 수 있는 길
  way["highway"~"^(footway|pedestrian|path|steps|living_street|residential|service|unclassified|tertiary|secondary|primary|corridor|crossing)$"]
     ["foot"!~"^(no|private)$"]["access"!~"^(no|private)$"];
  // 지붕·지하·실내 단서가 있는 길 (highway가 없어도 포함)
  way["covered"~"^(yes|arcade|colonnade|roof|partial)$"];
  way["tunnel"~"^(yes|building_passage)$"]["highway"];
  way["indoor"~"^(yes|corridor)$"];
  // 버스정류장 쉘터 (점 데이터)
  node["highway"="bus_stop"]["shelter"="yes"];
  node["amenity"="shelter"];
  way["amenity"="shelter"];
  // 지하철 출입구 (점 데이터)
  node["railway"="subway_entrance"];
  // 건물 출입구 (점 데이터): 실내 길의 입구로 쓴다. 비상구·차고·출입 금지는 뺌
  node["entrance"]["entrance"!~"^(no|emergency|garage|service)$"]["access"!~"^(no|private)$"];
)->.base;
// 건물 출입구가 붙은 건물 (이름으로 "OO 입구"를 만들려고)
way(bn.base)["building"]->.bld;
(.base; .bld;);
(._;>;);
out body;
