import assert from "node:assert/strict";
import { readFile, readdir } from "node:fs/promises";
import test from "node:test";
import axios from "axios";

process.env.USE_REDIS = "false";
process.env.USE_LOG_FILE = "false";
const history = ["一个事件", "另一事件"].map((title, i) => ({
  title, desc: "正文", year: "2020", link: "https://example.org/article/" + i,
}));
let sequence = 0;
let boardHtml;
let failNext = false;
axios.defaults.adapter = async (request) => {
  if (failNext) { failNext = false; throw Error("upstream unavailable"); }
  let data = ++sequence;
  if (request.url.includes("top.baidu.com")) data = boardHtml;
  if (request.url.includes("eventsOnHistory")) data = { "01": { "0102": history } };
  if (request.url.endsWith("/false")) data = false;
  return { data, status: 200, statusText: "OK", headers: {}, config: request };
};
const { get, post } = await import("../dist/utils/getData.js");
const { setCache } = await import("../dist/utils/cache.js");
const { config } = await import("../dist/config.js");
const { default: logger } = await import("../dist/utils/logger.js");
const { default: app } = await import("../dist/app.js");
logger.silent = true;

test("different query, method, submitted body, headers and response shape have independent cached values", async () => {
  const url = "https://example.org/list";
  const first = await get({ url, params: { day: 1 } });
  const repeat = await get({ url, params: { day: 1 } });
  assert.equal(first.data, repeat.data);
  assert.equal(repeat.fromCache, true);
  const variants = await Promise.all([
    get({ url, params: { day: 2 } }), post({ url, body: { day: 1 } }), post({ url, body: { day: 2 } }),
    get({ url, headers: { "Accept-Language": "zh" } }), get({ url, responseType: "text" }),
    get({ url, originaInfo: true }),
  ]);
  assert(variants.every(value => !value.fromCache));
  assert.equal((await get({ url: url + "/false" })).data, false);
});

test("unsuccessful refresh preserves last good data; successful refresh replaces it", async () => {
  const url = "https://example.org/refresh";
  const initial = await post({ url, body: "same" });
  failNext = true;
  await assert.rejects(post({ url, body: "same", noCache: true }));
  assert.equal((await post({ url, body: "same" })).data, initial.data);
  const next = await post({ url, body: "same", noCache: true });
  assert.notEqual(next.data, initial.data);
  assert.equal((await post({ url, body: "same" })).data, next.data);
});

test("bounded local cache can fill, replace an entry and accept another", async () => {
  for (let i = 0; i <= 105; i++) await setCache("entry:" + i, { data: i, updateTime: "" });
  await setCache("entry:102", { data: 202, updateTime: "" });
  const result = await get({ url: "https://example.org/fill" });
  assert.equal(result.fromCache, false);
  assert.equal((await get({ url: "https://example.org/fill" })).fromCache, true);
});

test("route validates limits before upstream, preserves whole cache, supports zero and RSS", async () => {
  const before = sequence;
  for (const limit of ["-1", "1.5", "1x", "", "012345678901234567890"]) {
    assert.equal((await app.request("/history?limit=" + limit)).status, 400);
  }
  assert.equal(before, sequence);
  const path = "/history?month=1&day=2";
  const one = await (await app.request(path + "&limit=1")).json();
  assert.equal(one.total, 1);
  assert.equal((await (await app.request(path + "&limit=0")).json()).total, 0);
  const full = await (await app.request(path)).json();
  assert.equal(full.data.length, 2);
  assert(full.fromCache);
  assert.match(await (await app.request(path + "&rss=true&limit=1")).text(), /<rss/);
});

test("CORS honors configured host, origins and public mode", async () => {
  const header = async (origin) => (await app.request("/all", { headers: { Origin: origin } })).headers.get("access-control-allow-origin");
  config.ALLOWED_HOST = "example.org";
  config.ALLOWED_DOMAIN = "*";
  assert.equal(await header("https://example.org"), "https://example.org");
  assert.equal(await header("https://news.example.org"), "https://news.example.org");
  assert.equal(await header("https://example.net"), null);
  config.ALLOWED_HOST = "";
  config.ALLOWED_DOMAIN = "https://news.example.net";
  assert.equal(await header("https://news.example.net"), "https://news.example.net");
  assert.equal(await header("https://example.org"), null);
  config.ALLOWED_DOMAIN = "*";
  assert.equal(await header("https://example.net"), "*");
});

test("company bundle contains byte-identical compiled runtime and declarations", async () => {
  const root = new URL("../", import.meta.url);
  const members = async dir => (await readdir(new URL(dir, root), { recursive: true }))
    .filter(name => name.endsWith(".js") || name.endsWith(".d.ts")).sort();
  const compiled = await members("dist/");
  assert.deepEqual(await members("company/dist/"), compiled);
  for (const name of compiled) {
    const [built, packaged] = await Promise.all(["dist/", "company/dist/"].map(dir => readFile(new URL(dir + name, root))));
    assert(built.equals(packaged), name);
  }
});

test("Baidu caches valid lists and legitimate empties, never maintenance pages or broken cards", async () => {
  const board = content => '<!--s-data:' + JSON.stringify({ data: { cards: [{ content }] } }) + '-->';
  const fetchBoard = () => app.request("/baidu?cache=false");
  boardHtml = board([{ word: "有效榜单" }]);
  const first = await (await fetchBoard()).json();
  assert.equal(first.data[0].title, "有效榜单");
  for (const invalid of ["maintenance", "<!--s-data:no JSON-->", "<!--s-data:{}-->", board([{}]), board([null])]) {
    boardHtml = invalid;
    assert.equal((await fetchBoard()).status, 502);
    const previous = await (await app.request("/baidu")).json();
    assert.equal(previous.fromCache, true);
    assert.deepEqual(previous.data, first.data);
    assert.equal(previous.updateTime, first.updateTime);
  }
  boardHtml = board([]);
  assert.deepEqual((await (await fetchBoard()).json()).data, []);
  assert.equal((await (await app.request("/baidu")).json()).total, 0);
  boardHtml = board([{ content: [{ title: "恢复" }] }]);
  assert.equal((await (await fetchBoard()).json()).data[0].title, "恢复");
});

test("local readiness identifies running build without calling upstream", async () => {
  const before = sequence;
  const { release } = await import("../dist/release.js");
  const res = await app.request("/healthz");
  assert.equal(res.headers.get("cache-control"), "no-store");
  assert.equal(await res.text(), release);
  assert.match(release, /^\d+\.\d+\.\d+-[a-f0-9]{16}$/);
  assert.equal(sequence, before);
});
