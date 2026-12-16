import type { Get, Post } from "../types.js";
export interface RequestResult<T = unknown> {
    fromCache: boolean;
    updateTime: string;
    data: T;
}
export declare class InvalidUpstreamData extends Error {
}
interface Decoder<T> {
    version: string;
    parse(raw: unknown): T;
}
export declare const get: <T = unknown>(options: Get, decoder?: Decoder<T>) => Promise<RequestResult<T>>;
export declare const post: <T = unknown>(options: Post) => Promise<RequestResult<T>>;
export {};
//# sourceMappingURL=getData.d.ts.map