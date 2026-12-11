import { serve } from "@hono/node-server";
import { config } from "./config.js";
import logger from "./utils/logger.js";
import app from "./app.js";

// 启动服务器
const serveHotApi: (port?: number) => void = (port: number = config.PORT) => {
  try {
    const apiServer = serve({
      fetch: app.fetch,
      hostname: config.HOST,
      port,
    });
    logger.info(`🔥 DailyHot API successfully runs on ${config.HOST}:${port}`);
    logger.info(`🔗 Local: 👉 http://${config.HOST}:${port}`);
    return apiServer;
  } catch (error) {
    logger.error(error);
  }
};

if (process.env.NODE_ENV === "development" || process.env.NODE_ENV === "docker" || process.env.NODE_ENV === "production") {
  serveHotApi(config.PORT);
}

export default serveHotApi;
