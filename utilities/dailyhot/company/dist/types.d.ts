import type { Context } from "hono";
import type { ResponseType } from "axios";
export type ListContext = Context;
export interface ListItem {
    id: number | string;
    title: string;
    cover?: string;
    author?: string;
    desc?: string;
    hot: number | undefined;
    timestamp: number | undefined;
    url: string;
    mobileUrl: string;
}
export interface RouterResType {
    updateTime: string | number;
    fromCache: boolean;
    data: ListItem[];
    message?: string;
}
export interface RouterData extends RouterResType {
    name: string;
    title: string;
    type: string;
    description?: string;
    params?: Record<string, string | object>;
    total: number;
    link?: string;
}
export interface Get {
    url: string;
    headers?: Record<string, string | string[]>;
    params?: Record<string, string | number>;
    /** Public representation for requests carrying per-request transport metadata. */
    cacheVariant?: string;
    timeout?: number;
    noCache?: boolean;
    ttl?: number;
    originaInfo?: boolean;
    responseType?: ResponseType;
}
export interface Post {
    url: string;
    headers?: Record<string, string | string[]>;
    body?: string | object | Buffer | undefined;
    /** Public representation for requests carrying per-request transport metadata. */
    cacheVariant?: string;
    timeout?: number;
    noCache?: boolean;
    ttl?: number;
    originaInfo?: boolean;
}
export interface Options {
    [key: string]: string | number | undefined;
}
//# sourceMappingURL=types.d.ts.map