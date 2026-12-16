import type { RouterData, ListContext, Options, RouterResType } from "../types.js";
import { get, InvalidUpstreamData } from "../utils/getData.js";

const typeMap: Record<string, string> = {
  realtime: "热搜",
  novel: "小说",
  movie: "电影",
  teleplay: "电视剧",
  car: "汽车",
  game: "游戏",
};

export const handleRoute = async (c: ListContext, noCache: boolean) => {
  const type = c.req.query("type") || "realtime";
  const listData = await getList({ type }, noCache);
  const routeData: RouterData = {
    name: "baidu",
    title: "百度",
    type: typeMap[type],
    params: {
      type: {
        name: "热搜类别",
        type: typeMap,
      },
    },
    link: "https://top.baidu.com/board",
    total: listData.data?.length || 0,
    ...listData,
  };
  return routeData;
};

interface BaiduItem {
  index?: number;
  word?: string;
  title?: string;
  desc?: string;
  img?: string;
  imgInfo?: { src: string };
  show?: string;
  hotScore?: string;
  hotTag?: string;
  query?: string;
  rawUrl?: string;
  url?: string;
  content?: BaiduItem[];
}

interface BaiduSData {
  data?: { cards?: Array<{ content?: BaiduItem[] }> };
  cards?: Array<{ content?: BaiduItem[] }>;
}

const getList = async (options: Options, noCache: boolean): Promise<RouterResType> => {
  const { type } = options;
  const url = `https://top.baidu.com/board?tab=${type}`;
  return get({
    url,
    noCache,
    headers: {
      "User-Agent":
        "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/121.0.0.0 Safari/537.36",
    },
  }, { version: "baidu-board-v1", parse: parseBoard });
};

function parseBoard(raw: unknown): RouterResType["data"] {
  const invalid = () => new InvalidUpstreamData("百度榜单格式异常，请稍后重试");
  const payload = typeof raw === "string" && raw.match(/<!--s-data:(.*?)-->/s)?.[1];
  if (!payload) throw invalid();
  let sData: BaiduSData;
  try {
    sData = JSON.parse(payload);
  } catch {
    throw invalid();
  }
  const cards = sData?.data?.cards ?? sData?.cards;
  const content = Array.isArray(cards) && cards[0]?.content;
  if (!Array.isArray(content)) throw invalid();
  const items = Array.isArray(content[0]?.content) ? content[0].content : content;
  return items.map((v, index) => {
    const title = v?.word ?? v?.title;
    if (typeof title !== "string" || !title.trim()) throw invalid();
    const query = v.query ?? title;
    if (typeof query !== "string") throw invalid();
    return {
      id: v.index ?? index + 1,
      title,
      desc: v.desc ?? "",
      cover: v.img ?? v.imgInfo?.src ?? "",
      author: v.show?.length ? v.show : "",
      timestamp: 0,
      hot: parseInt(String(v.hotScore ?? v.hotTag ?? "0"), 10) || 0,
      url: `https://www.baidu.com/s?wd=${encodeURIComponent(query)}`,
      mobileUrl: v.rawUrl ?? v.url ?? "",
    };
  });
}
