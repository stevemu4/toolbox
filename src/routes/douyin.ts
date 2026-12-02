import type { RouterData } from "../types.js";
import { get } from "../utils/getData.js";
import { getTime } from "../utils/getTime.js";

export const handleRoute = async (_: undefined, noCache: boolean) => {
  const listData = await getList(noCache);
  const routeData: RouterData = {
    name: "douyin",
    title: "抖音",
    type: "热榜",
    description: "实时上升热点",
    link: "https://www.douyin.com",
    total: listData.data?.length || 0,
    ...listData,
  };
  return routeData;
};

interface DyCookieResponse {
  headers: {
    "set-cookie"?: string[];
  };
}

// 获取抖音临时 Cookie；取不到时仍可尝试公开热榜接口。
const getDyCookies = async () => {
  try {
    const cookisUrl = "https://www.douyin.com/passport/general/login_guiding_strategy/?aid=6383";
    const { data } = await get<DyCookieResponse>({ url: cookisUrl, originaInfo: true });
    return data.headers["set-cookie"]?.[0]?.match(/passport_csrf_token=([^;]+)/)?.[1];
  } catch {
    return undefined;
  }
};

interface DouyinWordItem {
  sentence_id: string;
  word: string;
  event_time: string;
  hot_value: number;
}

interface DouyinResponse {
  data?: {
    word_list?: DouyinWordItem[];
  };
}

const getList = async (noCache: boolean) => {
  const url =
    "https://www.douyin.com/aweme/v1/web/hot/search/list/?device_platform=webapp&aid=6383&channel=channel_pc_web&detail_list=1";
  const cookie = await getDyCookies();
  const headers = {
    Referer: "https://www.douyin.com/",
    "User-Agent":
      "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/126 Safari/537.36",
    ...(cookie ? { Cookie: `passport_csrf_token=${cookie}` } : {}),
  };
  let result = await get<DouyinResponse>({
    url,
    noCache,
    headers,
  });
  let list = result.data?.data?.word_list;
  if (!Array.isArray(list)) {
    result = await get<DouyinResponse>({ url, noCache: true, headers });
    list = result.data?.data?.word_list;
  }
  return {
    ...result,
    data: (list || []).map((v) => ({
      id: v.sentence_id,
      title: v.word,
      timestamp: getTime(v.event_time),
      hot: v.hot_value,
      url: `https://www.douyin.com/hot/${v.sentence_id}`,
      mobileUrl: `https://www.douyin.com/hot/${v.sentence_id}`,
    })),
  };
};
