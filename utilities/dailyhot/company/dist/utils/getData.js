import { createHash } from "node:crypto";
import axios from "axios";
import { config } from "../config.js";
import { getCache, setCache } from "./cache.js";
import logger from "./logger.js";
const request = axios.create({ timeout: config.REQUEST_TIMEOUT, withCredentials: true });
export class InvalidUpstreamData extends Error {
}
async function fetchResult(options, settings, decoder) {
    const { url, headers, noCache, ttl = config.CACHE_TTL, originaInfo = false } = options;
    // Include all representation-changing inputs. Never expose raw headers or bodies as cache keys.
    const variant = options.cacheVariant ?? [headers, settings.params, settings.data];
    // Keep raw and validated responses in separate namespaces, including legacy cache entries.
    const identity = JSON.stringify([settings.method, url, settings.responseType, originaInfo, variant,
        ...(decoder ? ["parsed", decoder.version] : [])]);
    const key = "dailyhot:request:v2:" + createHash("sha256").update(identity).digest("hex");
    if (!noCache) {
        const cached = await getCache(key);
        if (cached)
            return { fromCache: true, updateTime: cached.updateTime, data: cached.data };
    }
    const response = await request({ ...settings, url, headers, timeout: options.timeout ?? config.REQUEST_TIMEOUT });
    const raw = originaInfo ? response : response.data;
    const data = decoder ? decoder.parse(raw) : raw;
    const updateTime = new Date().toISOString();
    // Refresh only after a successful response. An unavailable upstream leaves the last cache intact.
    await setCache(key, { data, updateTime }, ttl);
    logger.info(`✅ [${settings.method} ${response.status}] request was successful`);
    return { fromCache: false, updateTime, data };
}
export const get = (options, decoder) => fetchResult(options, { method: "GET", params: options.params, responseType: options.responseType ?? "json" }, decoder);
export const post = (options) => fetchResult(options, { method: "POST", data: options.body, responseType: "json" });
