# 工具合集

主站提供测速、公众号归档和 Instagram 工具入口。扩展源码在 `wechat-source/`，独立工具在 `utilities/`，海报技能在 `skills/`。 [历史改动说明](./CHANGELOG.md)

## 本机预览

在仓库根目录运行 `npm run dev`，打开 [本机工具站](http://127.0.0.1:8765/)。测速会访问 Cloudflare。公众号需要在电脑 Chrome 中安装页面提供的 2.4.1 扩展。扩展信任本机 8765 端口，独立公众号服务与完整主站可任选一个占用该端口。统计页在本机使用内存数据，预览密码为 `local-preview-only`。

Instagram 下载器有独立的 Sites Worker。主站默认链接到线上下载器。本机联调时先按 [下载器说明](./utilities/instagram-downloader/README.md) 启动 Worker，再以 `INSTAGRAM_PREVIEW_PORT=4179 npm run dev` 启动主站，端口取实际 Worker 的监听端口。

## 开发与发布

静态主站无第三方构建依赖。`npm run build` 将 `public/` 复制到 `dist/`。`npm test` 验证测速、历史兼容和匿名统计。扩展测试在 `wechat-source/` 中运行 `npm ci` 和 `npm test`。离线单文件测速页由 `node utilities/connection-speed/build.mjs` 从主站源码生成。

EdgeOne 独立项目 `fiora-toolbox`，区域 overseas。部署目录为本项目根目录，使用 `edgeone makers deploy --name fiora-toolbox --env production --area overseas --json`。不得使用 AUSPEX 的项目名或生产目录。

当前提供网页测速入口，尚未提供自建公共测速 API。后续若需要程序调用，必须单独定义客户端测量协议、流量额度和响应语义；服务器代调用测到的是服务器线路，不是访问者设备线路。

## 添加工具

在 public 下新增工具目录，再在首页新增有真实链接的工具卡片。公共样式为 assets/site.css；网络工具独立使用 network.css 和 network.js。不添加未实现的入口。
