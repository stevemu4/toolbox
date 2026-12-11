import { pathToFileURL } from "node:url";
import { serve } from "@hono/node-server";
import { config } from "./config.js";
import logger from "./utils/logger.js";
import app from "./app.js";
// 启动服务器
const serveHotApi = (port = config.PORT) => {
    try {
        const apiServer = serve({
            fetch: app.fetch,
            hostname: config.HOST,
            port,
        });
        logger.info(`🔥 DailyHot API successfully runs on ${config.HOST}:${port}`);
        logger.info(`🔗 Local: 👉 http://${config.HOST}:${port}`);
        return apiServer;
    }
    catch (error) {
        logger.error(error);
    }
};
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
    serveHotApi(config.PORT);
}
export default serveHotApi;
