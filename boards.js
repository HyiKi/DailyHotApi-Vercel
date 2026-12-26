import { load } from "cheerio";

// Do not treat a 200 login/verification page or an empty upstream payload as a board.
async function read(url, timeout = 4000) {
  const response = await fetch(url, {
    headers: {
      "User-Agent": "DailyHot/1.0 (+https://daily-hot.hyiki.sbs/)",
      "Accept-Language": "zh-CN,zh;q=0.9",
    },
    signal: AbortSignal.timeout(timeout),
  });
  if (!response.ok) throw new Error("HTTP " + response.status);
  return response.text();
}

function usable(value) {
  if (typeof value !== "string" || /(?:^|[/?=&])(undefined|null)(?:[./?&#]|$)/i.test(value)) return false;
  try {
    const url = new URL(value);
    return /^https?:$/.test(url.protocol) && !url.username && !url.password;
  } catch {
    return false;
  }
}

export function cleanItems(items) {
  const seen = new Set();
  const result = [];
  for (const item of items || []) {
    const title = typeof item?.title === "string" ? item.title.trim() : "";
    const url = usable(item?.url) ? item.url : item?.mobileUrl;
    if (!title || !usable(url) || seen.has(url)) continue;
    seen.add(url);
    result.push({ ...item, title, url, mobileUrl: usable(item.mobileUrl) ? item.mobileUrl : url });
  }
  if (!result.length) throw new Error("No valid items");
  return result;
}

function topic(title, fields = {}) {
  return { ...fields, title, url: "https://s.weibo.com/weibo?q=" + encodeURIComponent(title) };
}

export function weibo(json) {
  return cleanItems((json?.data?.realtime ?? []).filter(v => v?.word && !v.is_ad).map(v =>
    topic(v.word, { id: v.mid || v.word, hot: Number(v.num) || null, desc: v.note, timestamp: Number(v.onboard_time) * 1000 || null })
  ));
}

// This public archive reports collection time in CST. It is a daily digest, not a live ranking.
export function weiboArchive(text, now = Date.now()) {
  const updated = Date.parse(text.match(/最后更新时间\s+([^\n]+?GMT[+-]\d{4})/)?.[1] || "");
  if (!Number.isFinite(updated) || now - updated > 24 * 3600000 || updated > now + 300000) {
    throw new Error("Missing or expired archive date");
  }
  const entries = [...text.matchAll(/^\d+\. \[(.+)\]\(https:\/\/s\.weibo\.com\/+weibo\?q=[^\n]+\)/gm)];
  const data = cleanItems(entries.map(([, title]) => topic(title, { id: title })));
  return {
    type: "热搜汇总",
    source: "justjavac/weibo-trending-hot-search",
    sourceUrl: "https://github.com/justjavac/weibo-trending-hot-search",
    description: "微博热搜公开归档，按收录时间更新",
    updateTime: new Date(updated).toISOString(),
    data,
  };
}

export function zhihu(json) {
  const items = [];
  for (const entry of json?.data || []) {
    const q = entry?.target;
    // A question id can exceed Number.MAX_SAFE_INTEGER. Preserve the URL's exact digits.
    const id = q?.url?.match(/\/questions?\/(\d+)(?:[/?#]|$)/)?.[1] ||
      (typeof q?.id === "string" || Number.isSafeInteger(q?.id) ? String(q.id) : "");
    if (!/^\d+$/.test(id)) continue;
    const heat = entry.detail_text?.match(/^([\d.]+)\s*(万)?/);
    items.push({
      id, title: q.title, desc: q.excerpt, cover: entry.children?.[0]?.thumbnail,
      timestamp: Number(q.created) * 1000 || null,
      hot: heat ? Math.round(Number(heat[1]) * (heat[2] ? 10000 : 1)) : null,
      url: "https://www.zhihu.com/question/" + id,
    });
  }
  return cleanItems(items);
}

function search(title, fields = {}) {
  return { ...fields, title, url: "https://www.baidu.com/s?wd=" + encodeURIComponent(title) };
}

export function baidu(html) {
  const raw = html.match(/<!--\s*s-data:([\s\S]*?)-->/)?.[1];
  if (!raw || html.includes('id="hotsearch-content-wrapper"')) {
    const $ = load(html);
    return cleanItems($("#hotsearch-content-wrapper .hotsearch-item").toArray().map((el, index) =>
      search($(el).find(".title-content-title").text().trim(), { id: index + 1 })
    ));
  }
  const payload = JSON.parse(raw.replace(/\\-/g, "-"));
  const cards = payload.data?.cards ?? payload.cards ?? [];
  const card = cards.find(v => v.typeName === "realtime") ?? cards[0];
  // Both flat PC results and grouped mobile results have been served here.
  const items = [];
  function walk(list, depth) {
    if (!Array.isArray(list) || depth > 4) return;
    for (const v of list) {
      if (Array.isArray(v?.content)) walk(v.content, depth + 1);
      else if (v?.word || v?.query) items.push(search(v.word || v.query, {
        id: v.index ?? items.length + 1, desc: v.desc, cover: v.img, hot: Number(v.hotScore) || null,
      }));
    }
  }
  walk(card?.content, 0);
  return cleanItems(items);
}

export function jianshu(html) {
  const $ = load(html);
  const data = [];
  function add(el) {
    const anchor = $(el);
    const id = anchor.attr("href")?.match(/^\/p\/([a-z0-9]+)(?:[?#]|$)/i)?.[1];
    if (!id) return;
    const li = anchor.closest("li");
    data.push({
      id, title: anchor.text().trim(), author: li.find("a.nickname").text().trim(),
      desc: li.find("p.abstract").text().trim(), url: "https://www.jianshu.com/p/" + id,
    });
  }
  for (const heading of ["热门阅读", "今日热点"]) {
    $(".today-selection-list").filter((_, block) => $(block).find("h3").text().includes(heading))
      .find('a[href^="/p/"]').each((_, el) => add(el));
  }
  $("ul.note-list li a.title").each((_, el) => add(el));
  return cleanItems(data);
}

async function archivedWeibo() {
  const repo = "justjavac/weibo-trending-hot-search";
  try {
    return weiboArchive(await read("https://raw.githubusercontent.com/" + repo + "/master/README.md", 2400));
  } catch {
    const json = JSON.parse(await read("https://api.github.com/repos/" + repo + "/readme", 2400));
    return weiboArchive(Buffer.from(json.content, "base64").toString("utf8"));
  }
}

// Both official endpoints publish the same article IDs. Keep each game and category separate.
export async function gameNews(game, category, loadText = read) {
  const [id, section, title, home] = game === "genshin"
    ? [2, "ys", "原神", 28]
    : [6, "sr", "崩坏：星穹铁道", 53];
  const path = "/painter/wapi/getNewsList?client_type=4&gids=" + id + "&page_size=20&type=" + category;
  for (const host of ["bbs-api-static.miyoushe.com", "bbs-api.miyoushe.com"]) {
    try {
      const payload = JSON.parse(await loadText("https://" + host + path, 4000));
      const items = (payload.data?.list || []).flatMap(({ post, user }) => {
        if (!/^\d+$/.test(post?.post_id)) return [];
        return [{
          id: post.post_id, title: post.subject, desc: post.content, author: user?.nickname,
          cover: post.cover || post.images?.[0], timestamp: Number(post.created_at) * 1000 || null,
          hot: post.view_status,
          url: "https://www.miyoushe.com/" + section + "/article/" + post.post_id,
          mobileUrl: "https://m.miyoushe.com/" + section + "/#/article/" + post.post_id,
        }];
      });
      return {
        title, type: "最新动态", source: host,
        link: "https://www.miyoushe.com/" + section + "/home/" + home,
        params: { type: { name: "榜单分类", type: { 1: "公告", 2: "活动", 3: "资讯" } } },
        data: cleanItems(items),
      };
    } catch (error) {
      if (host === "bbs-api.miyoushe.com") throw error;
    }
  }
}


export const boards = {
  genshin: (_, type) => gameNews("genshin", type),
  starrail: (_, type) => gameNews("starrail", type),
  weibo: async () => {
    const info = { title: "微博", type: "热搜榜", link: "https://s.weibo.com/top/summary/" };
    try {
      const data = weibo(JSON.parse(await read("https://weibo.com/ajax/side/hotSearch", 2500)));
      return { ...info, data, source: "weibo.com" };
    } catch {
      return { ...info, ...(await archivedWeibo()) };
    }
  },
  zhihu: async () => ({
    title: "知乎", type: "热榜", link: "https://www.zhihu.com/hot", source: "api.zhihu.com",
    data: zhihu(JSON.parse(await read("https://api.zhihu.com/topstory/hot-lists/total?limit=50", 6000))),
  }),
  baidu: async () => {
    const info = { title: "百度", type: "热搜榜", link: "https://top.baidu.com/board?tab=realtime" };
    try {
      return { ...info, source: "top.baidu.com", data: baidu(await read(info.link, 4000)) };
    } catch {
      return { ...info, source: "www.baidu.com", data: baidu(await read("https://www.baidu.com/")) };
    }
  },
  jianshu: async () => ({
    title: "简书", type: "热门推荐", link: "https://www.jianshu.com/", source: "www.jianshu.com",
    data: jianshu(await read("https://www.jianshu.com/", 6500)),
  }),
};
