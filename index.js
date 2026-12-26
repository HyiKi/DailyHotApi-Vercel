import { getRequestListener } from "@hono/node-server";
import original from "dailyhot-api/dist/app.js";
import { config } from "dailyhot-api/dist/config.js";
import getRSS from "dailyhot-api/dist/utils/getRSS.js";
import { handleRoute as netease } from "dailyhot-api/dist/routes/netease-news.js";
import { handleRoute as ithome } from "dailyhot-api/dist/routes/ithome.js";
import { handleRoute as nga } from "dailyhot-api/dist/routes/ngabbs.js";
import { boards, cleanItems } from "./boards.js";

const sources = { ...boards };
for (const [name, load] of Object.entries({ "netease-news": netease, ithome, ngabbs: nga })) {
  sources[name] = async fresh => {
    const result = await load(null, fresh);
    return { ...result, data: cleanItems(result.data) };
  };
}

// Bound each warm instance to one validated snapshot and one in-flight request per board.
// A manual refresh must never erase the last usable result on a transient outage.
export function boardCache(loaders, now = Date.now) {
  const cache = new Map();
  const pending = new Map();
  return async (key, force) => {
    const saved = cache.get(key);
    if (!force && saved && now() - saved.time < 120000) {
      return { ...saved.value, fromCache: true };
    }
    if (!pending.has(key)) {
      const request = Promise.resolve().then(() => loaders[key](force)).then(result => {
        const value = {
          name: key, updateTime: new Date(now()).toISOString(), fromCache: false,
          ...result, total: result.data.length,
        };
        cache.set(key, { value, time: now() });
        return value;
      }).catch(err => {
        if (saved && now() - saved.time < 1800000 && now() - Date.parse(saved.value.updateTime) < 86400000) {
          return { ...saved.value, fromCache: true, stale: true };
        }
        throw err;
      }).finally(() => pending.delete(key));
      pending.set(key, request);
    }
    return pending.get(key);
  };
}

const getBoard = boardCache(sources);

export async function handle(request) {
  const { pathname, searchParams } = new URL(request.url);
  const name = pathname.replace(/^\/|\/$/g, "");
  const otherCategory = name === "baidu" && (searchParams.get("type") || "realtime") !== "realtime";
  if (!Object.hasOwn(sources, name) || otherCategory || !["GET", "HEAD"].includes(request.method)) {
    return original.fetch(request);
  }
  const headers = {
    "Access-Control-Allow-Origin": config.ALLOWED_DOMAIN,
    "Cache-Control": "no-store",
  };
  try {
    const board = await getBoard(name, searchParams.get("cache") === "false");
    const limit = Number(searchParams.get("limit"));
    const data = Number.isSafeInteger(limit) && limit > 0 ? board.data.slice(0, limit) : board.data;
    const result = { ...board, total: data.length, data };
    if (searchParams.get("rss") === "true" || config.RSS_MODE) {
      const rss = getRSS(result);
      if (!rss) throw new Error("RSS generation failed");
      return new Response(rss, { headers: { ...headers, "Content-Type": "application/xml; charset=utf-8" } });
    }
    return Response.json({ code: 200, ...result }, { headers });
  } catch (error) {
    console.warn("Board unavailable", name, error.name);
    return Response.json({ code: 502, name, message: "榜单暂时无法更新，请稍后重试" }, { status: 502, headers });
  }
}

export default getRequestListener(handle);
