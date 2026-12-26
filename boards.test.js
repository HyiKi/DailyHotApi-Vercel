import assert from "node:assert/strict";
import test from "node:test";
import { weibo, weiboArchive, gameNews, baidu, zhihu, jianshu, cleanItems } from "./boards.js";
import { boardCache, handle } from "./index.js";

test("Baidu unwraps nested groups, prefers data.cards and reads the home page fallback", () => {
  const items = [{ word: "热榜 A" }, { query: "搜索 B" }];
  for (const content of [items, [{ content: items }]]) {
    const state = { data: { cards: [{ content }] }, cards: [{ content: [{}] }] };
    const result = baidu("<!--s-data:" + JSON.stringify(state) + "-->");
    assert.deepEqual(result.map(x => x.title), ["热榜 A", "搜索 B"]);
    assert.equal(new URL(result[1].mobileUrl).searchParams.get("wd"), "搜索 B");
  }
  const html = '<!--s-data:{}--><ul id="hotsearch-content-wrapper"><li class="hotsearch-item"><span class="title-content-title">备用</span></li></ul>';
  assert.equal(baidu(html)[0].title, "备用");
  assert.throws(() => baidu('<!--s-data:{"cards":[{"content":[{}]}]}-->'));
});

test("Zhihu preserves large ids without thumbnails or metadata", () => {
  const digits = "2119833953964253442";
  const target = { id: Number(digits), title: "测试", url: "https://api.zhihu.com/questions/" + digits };
  const output = zhihu({ data: [{ target }, { target: { title: "无链接" } }] });
  assert.equal(output.length, 1);
  assert.equal(output[0].url, "https://www.zhihu.com/question/" + digits);
});

test("Weibo ignores ads, timestamps the digest and refuses expired copies", () => {
  assert.equal(weibo({ data: { realtime: [{ word: "广告", is_ad: true }, { word: "话题" }] } })[0].title, "话题");
  const digest = "<!-- 最后更新时间 Thu Jan 01 2026 11:00:00 GMT+0800 (China Standard Time) -->\n1. [示例](https://s.weibo.com//weibo?q=test)";
  const now = Date.parse("2026-01-01T04:00:00Z");
  assert.equal(weiboArchive(digest, now).updateTime, "2026-01-01T03:00:00.000Z");
  assert.throws(() => weiboArchive(digest, now + 86400000));
  assert.throws(() => weiboArchive("login", now));
});

test("Jianshu merges reading, hot and recommended items using article links only", () => {
  const items = jianshu('<ul class="note-list"><li><a href="/u/me">用户</a><a class="title" href="/p/abc">重复</a></li></ul>' +
    '<div class="today-selection-list"><h3>热门阅读</h3><a href="/p/abc">A</a></div>' +
    '<div class="today-selection-list"><h3>今日热点</h3><a href="/p/def">B</a></div>');
  assert.deepEqual(items.map(x => x.title), ["A", "B"]);
});

test("Malformed links are removed and single-platform URLs are usable on both platforms", () => {
  const good = { title: "新闻", url: "https://www.163.com/dy/article/undefined.html", mobileUrl: "https://m.163.com/a" };
  const data = cleanItems([good, good, { ...good, mobileUrl: "" }, { url: "javascript:void(0)", title: "X" }]);
  assert.equal(data.length, 1);
  assert.equal(data[0].url, good.mobileUrl);
  assert.throws(() => cleanItems([]));
});

test("Concurrent loads share one fetch and failed refresh can use a recent copy only", async () => {
  let time = 0;
  let calls = 0;
  const get = boardCache({ test: async () => {
    if (++calls > 1) throw new Error("offline");
    return { data: [{ title: "OK" }] };
  } }, () => time);
  await Promise.all([get("test"), get("test")]);
  assert.equal(calls, 1);
  assert.equal((await get("test")).fromCache, true);
  assert.equal((await get("test", true)).stale, true);
  time += 1800001;
  await assert.rejects(get("test"), /offline/);
});

test("Existing route registry still contains all active and disabled providers", async () => {
  const result = await (await handle(new Request("http://localhost/all"))).json();
  assert.ok(result.routes.some(r => r.path === "/zhihu"));
  assert.ok(result.routes.some(r => r.path === "/zhihu-daily"));
  assert.ok(result.routes.some(r => r.name === "52pojie" && !r.path));
});

test("A timeout on the static news endpoint falls back without changing game or category", async () => {
  const hosts = [];
  const load = async url => {
    hosts.push(new URL(url).hostname);
    assert.equal(new URL(url).searchParams.get("gids"), "2");
    assert.equal(new URL(url).searchParams.get("type"), "3");
    if (hosts.length === 1) throw new Error("timeout");
    return JSON.stringify({ data: { list: [{ post: { post_id: "123", subject: "资讯" } }] } });
  };
  const result = await gameNews("genshin", "3", load);
  assert.deepEqual(hosts, ["bbs-api-static.miyoushe.com", "bbs-api.miyoushe.com"]);
  assert.equal(result.data[0].url, "https://www.miyoushe.com/ys/article/123");
  assert.equal(result.data[0].mobileUrl, "https://m.miyoushe.com/ys/#/article/123");
});

test("Announcements and events do not share a cache entry", async () => {
  const get = boardCache({ news: (_, type) => ({ data: [{ id: type }] }) });
  assert.equal((await get("news", false, "1")).data[0].id, "1");
  assert.equal((await get("news", false, "2")).data[0].id, "2");
  assert.equal((await get("news", false, "1")).fromCache, true);
  assert.equal((await handle(new Request("http://localhost/starrail?type=unrecognized"))).status, 400);
});
