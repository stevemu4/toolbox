# 工具合集

主站提供测速、公众号归档和 Instagram 工具入口。扩展源码在 `wechat-source/`，独立工具在 `utilities/`，海报技能在 `skills/`。 [历史改动说明](./CHANGELOG.md)

## 本机预览

在仓库根目录运行 `npm run dev`，打开 [本机工具站](http://127.0.0.1:8765/)。测速会访问 Cloudflare。公众号需要在电脑 Chrome 中安装页面提供的 2.4.1 扩展。扩展信任本机 8765 端口，独立公众号服务与完整主站可任选一个占用该端口。统计页在本机使用内存数据，预览密码为 `local-preview-only`。

Instagram 下载器有独立的 Sites Worker 与轻量本机网关。主站默认链接到线上下载器。本机联调时先按 [下载器说明](./utilities/instagram-downloader/README.md) 启动本地服务，再以 `INSTAGRAM_PREVIEW_PORT=4318 npm run dev` 启动主站，端口取实际服务的监听端口。

## 生产统计鉴权配置

生产环境不会在代码仓库内置默认查看密码哈希（未配置时 `/api/analytics/report` 返回 `503`）。请在 EdgeOne 项目环境变量中配置 `ANALYTICS_ADMIN_HASH`，推荐使用加盐 `scrypt` 哈希：

```bash
node -e "import('./server/analytics.mjs').then(m => console.log(m.hashAdminSecret('你的强密码')))"
```

## 开发、同步与发布

静态主站无第三方构建依赖。所有多端共享产物以 `wechat-source/` 与 `public/network/` 为单一事实源：

- `npm run sync`：同步 `wechat-source/extension/core.js`、同步 `wechat-source/web/` 到 `public/wechat/`、确定性打包 `public/downloads/wechat-archive-extension-2.4.1.zip`、并从主站源码重新生成离线单文件测速页 `utilities/connection-speed/index.html`。
- `npm run check:sync`：校验所有共享文件、扩展 ZIP、离线单文件测速页与公共设计 Token 一致，且不存在废弃静态资产。
- `npm run build`：先执行 `check:sync`，再将 `public/` 复制到 `dist/`。
- `npm test`：运行同步校验、主站与匿名统计测试、前端交接与离线测速测试、公众号核心测试、Instagram 下载器测试与 `strawberry-stock` 测试。
- 完整扩展 IndexedDB 生命周期测试可在 `wechat-source/` 中运行 `npm ci && npm test`；`utilities/xhs-collector/` 可运行 `python3 -m unittest discover -s tests -v`。

EdgeOne 独立项目 `fiora-toolbox`，区域 overseas。部署目录为本项目根目录，使用 `edgeone makers deploy --name fiora-toolbox --env production --area overseas --json`。不得使用 AUSPEX 的项目名或生产目录。

当前提供网页测速入口，尚未提供自建公共测速 API。后续若需要程序调用，必须单独定义客户端测量协议、流量额度和响应语义；服务器代调用测到的是服务器线路，不是访问者设备线路。

## 添加工具

在 `public/` 下新增工具目录，再在首页新增有真实链接的工具卡片。公共样式为 `assets/site.css`；网络工具独立使用 `network.css` 和 `network.js`（共享色板变量由 `npm run check:sync` 校验）。不添加未实现的入口。
