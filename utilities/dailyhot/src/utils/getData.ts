import { createHash } from "node:crypto";
import axios, { type AxiosRequestConfig } from "axios";
import type { Get, Post } from "../types.js";
import { config } from "../config.js";
import { getCache, setCache } from "./cache.js";
import logger from "./logger.js";

const request = axios.create({ timeout: config.REQUEST_TIMEOUT, withCredentials: true });

export interface RequestResult<T = unknown> {
  fromCache: boolean;
  updateTime: string;
  data: T;
}

async function fetchResult<T>(options: Get | Post, settings: AxiosRequestConfig): Promise<RequestResult<T>> {
  const { url, headers, noCache, ttl = config.CACHE_TTL, originaInfo = false } = options;
  // Include all representation-changing inputs. Never expose raw headers or bodies as cache keys.
  const variant = options.cacheVariant ?? [headers, settings.params, settings.data];
  const identity = JSON.stringify([settings.method, url, settings.responseType, originaInfo, variant]);
  const key = "dailyhot:request:v2:" + createHash("sha256").update(identity).digest("hex");
  if (!noCache) {
    const cached = await getCache(key);
    if (cached) return { fromCache: true, updateTime: cached.updateTime, data: cached.data as T };
  }

  const response = await request({ ...settings, url, headers, timeout: options.timeout ?? config.REQUEST_TIMEOUT });
  const data = (originaInfo ? response : response.data) as T;
  const updateTime = new Date().toISOString();
  // Refresh only after a successful response. An unavailable upstream leaves the last cache intact.
  await setCache(key, { data, updateTime }, ttl);
  logger.info(`✅ [${settings.method} ${response.status}] request was successful`);
  return { fromCache: false, updateTime, data };
}

export const get = <T = unknown>(options: Get): Promise<RequestResult<T>> =>
  fetchResult<T>(options, { method: "GET", params: options.params, responseType: options.responseType ?? "json" });

export const post = <T = unknown>(options: Post): Promise<RequestResult<T>> =>
  fetchResult<T>(options, { method: "POST", data: options.body, responseType: "json" });
