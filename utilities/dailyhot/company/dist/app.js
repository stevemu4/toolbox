import { jsx as _jsx } from "hono/jsx/jsx-runtime";
import { Hono } from "hono";
import { cors } from "hono/cors";
import { config } from "./config.js";
import { serveStatic } from "@hono/node-server/serve-static";
import { compress } from "hono/compress";
import { prettyJSON } from "hono/pretty-json";
import { trimTrailingSlash } from "hono/trailing-slash";
import logger from "./utils/logger.js";
import registry from "./registry.js";
import robotstxt from "./robots.txt.js";
import NotFound from "./views/NotFound.js";
import Home from "./views/Home.js";
import Error from "./views/Error.js";
import { release } from "./release.js";
const app = new Hono();
app.get("/healthz", (c) => {
    c.header("Cache-Control", "no-store");
    return c.text(release);
});
// 压缩响应
app.use(compress());
// prettyJSON
app.use(prettyJSON());
// 尾部斜杠重定向
app.use(trimTrailingSlash());
// CORS
app.use("*", cors({
    origin: (origin) => {
        const domain = config.ALLOWED_HOST.trim().toLowerCase();
        if (!domain)
            return config.ALLOWED_DOMAIN === "*" || origin === config.ALLOWED_DOMAIN ? config.ALLOWED_DOMAIN : null;
        try {
            const url = new URL(origin);
            const permittedHost = url.hostname === domain || url.hostname.endsWith("." + domain);
            return (url.protocol === "http:" || url.protocol === "https:") && url.origin === origin && permittedHost ? origin : null;
        }
        catch {
            return null;
        }
    },
    allowMethods: ["POST", "GET", "OPTIONS"],
    allowHeaders: ["X-Custom-Header", "Upgrade-Insecure-Requests"],
    credentials: true,
}));
// 静态资源
app.use("/*", serveStatic({
    root: "./public",
    rewriteRequestPath: (path) => (path === "/favicon.ico" ? "/favicon.png" : path),
}));
// 主路由
app.route("/", registry);
// robots
app.get("/robots.txt", robotstxt);
// 首页
app.get("/", (c) => c.html(_jsx(Home, {})));
// 404
app.notFound((c) => c.html(_jsx(NotFound, {}), 404));
// error
app.onError((err, c) => {
    logger.error(`❌ [ERROR] ${err?.message}`);
    return c.html(_jsx(Error, { error: err?.message }), 500);
});
export default app;
