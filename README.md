# 工具合集

主站提供测速、公众号归档和 Instagram 照片下载。扩展源码在 `wechat-source/`，独立工具在 `utilities/`，海报技能在 `skills/`。 [历史改动说明](./CHANGELOG.md)

## 本机预览

在仓库根目录运行 `npm run dev`，打开 [本机工具站](http://127.0.0.1:8765/)。手动测速按选择访问 cdn.npmmirror.com 和 speed.cloudflare.com。公众号需要在电脑 Chrome 中安装页面提供的 2.5.0 扩展。扩展信任本机 8765 端口，独立公众号服务与完整主站可任选一个占用该端口。统计页在本机使用内存数据，预览密码为 `local-preview-only`。

Instagram 下载器在主站同域提供页面和 API，EdgeOne Edge Functions 将请求转给 Cloudflare Workers。SQLite Durable Object 保存短时缓存、图片白名单、匿名读取状态与限流记录。本机运行 `npm run dev` 即可在 `/instagram/` 联调，本地缓存仅保存在内存中。

## 国内和海外测速

默认依次读取国内镜像和 Cloudflare。国内端只读取公开文件的指定字节段，校验 206、长度和实收字节，不执行下载内容。延迟取预热后三次单字节请求的中位数，下载包含一次 HTTPS 请求开销。省流量模式取 1 MB，其他模式取 4 MB。海外按原方案测延迟、下载及有回执的上传。双测有效载荷上限分别约 9 / 60 / 228 MB。接入点位置受 CDN 调度影响。

关闭代理后确认并保存国内直连基准。此操作仅请求国内镜像。连上节点后在同一浏览器、同一来源、同一模式下对比。网页不会切换设备路由。仅当客户端实际分流时，国内本次读数才可能代表直连。更换 Wi-Fi 后重测。基准仅保存在本机，不随测速摘要导出。单文件版与网站的浏览器存储独立。

## AI 连接稳定性

在 `/network/#ai` 或 `utilities/connection-speed/index.html` 手动开始。网页直接检测本机到目标的连接，不经工具站后端。普通测速不触发这项检测。勾选 UDP 检测后会向 Google 和 Cloudflare 的 STUN 服务发起 WebRTC 取址。最近 10 次摘要与本地加盐出口摘要存于浏览器，CSV 不含 IP、线路备注和时间。完整方法、限制和测试命令见 [网络测速实施说明](docs/implementation/network.md)。

## 批次与本地验证

从首页「我的批次」或 /batches/ 建立本机批次。混合链接按照片、文章分别保存。读取后工作台保留选择与必要的核对信息，公众号清单由用户确认后合并到归档草稿。不要把本机批次作为文件备份。单次操作仍可直接用原入口。

完整验证需要 Node 24、npm、unzip 和 Chromium。在仓库根执行 npm ci、npm ci --prefix wechat-source 和 npx playwright install chromium，然后执行 npm run verify。可用 CHROMIUM 指向本机浏览器。预览模式下的手动操作可能访问上游，自动测试使用本机模拟。实施清单、测试范围和回退见 [候选版说明](./docs/implementation/RELEASE.md)。

## 生产统计鉴权配置

生产环境不会在代码仓库内置默认查看密码哈希（未配置时 `/api/analytics/report` 返回 `503`）。请在 CloudBase 的工具站函数环境变量中配置 `ANALYTICS_ADMIN_HASH`，推荐使用加盐 `scrypt` 哈希：

```bash
node -e "import('./server/analytics.mjs').then(m => console.log(m.hashAdminSecret('你的强密码')))"
```

## 后端部署

- 浏览器继续请求同域的 `/api/analytics/*` 和 `/api/instagram`。EdgeOne 项目同时配置 `STATS_KEY` 与 `IG_KEY`。各生成独立的 32 字节随机密钥，使用 64 位小写十六进制字符串，并分别与对应后端的环境变量匹配。前端和仓库内不能存放密钥。
- 统计使用上海 CloudBase 个人版的 PostgreSQL。首次安装在空目标表环境执行 `infra/cloudbase/schema.sql`。表的主键由环境和事件键组成，旧事件按原键追加，重复键保持原值。预览和正式数据隔离，匿名客户端无表权限。
- 在仓库根执行 `node scripts/package-stats.mjs`。以 `.cloudbase-build/functions/toolbox-stats-v1` 为 CloudBase HTTP 函数目录，运行时 Nodejs20.19，256 MB，超时 25 秒，云端安装依赖。配置 `STATS_ENV`、`STATS_KEY`、`TEST_HASH` 和 `ANALYTICS_ADMIN_HASH`。预览和正式看板使用独立密码哈希。网关路径 `/toolbox-stats-v1` 绑定同名函数，类型为 `WEB_SCF`。验证无密钥直接请求返回 403，未登录报表返回 401。
- 在 `infra/cloudflare` 使用 Wrangler 部署 `wrangler.jsonc`，以 Worker Secret 注入 `IG_KEY`。Cloudflare 保存临时帖子缓存。只允许访问已解析的公开照片，遇到上游拒绝时暂停。工具站通过 `server/edge.mjs` 中固定的 HTTPS 服务地址转发。
- 预览验证图片和报表后才发布主站。旧适配器移到 `legacy-cloud-functions` 仅供回查。历史 Blob 保留，旧 EdgeOne 云函数额度受限时回滚到旧适配器会再次触发 429。

## 开发、同步与发布

静态主站无第三方构建依赖。共享文件按各工具源码生成。

- 照片工具以 `utilities/instagram-downloader/public/` 为准。批次工作台由 `scripts/batches.html` 与照片页的工作区共同生成。修改后执行 `npm run sync`。
- `npm run sync`：同步 `wechat-source/extension/core.js`、同步 `wechat-source/web/` 到 `public/wechat/`、确定性打包 `public/downloads/wechat-archive-extension-2.5.0.zip`、并从主站源码重新生成离线单文件测速页 `utilities/connection-speed/index.html`。
- `npm run check:sync`：校验所有共享文件、扩展 ZIP、离线单文件测速页与公共设计 Token 一致，且不存在废弃静态资产。
- `npm run build`：先执行 `check:sync`，再将 `public/` 复制到 `dist/`。
- `npm test`：运行同步校验、主站与匿名统计测试、前端交接与离线测速测试、公众号核心测试、Instagram 下载器测试与 `strawberry-stock` 测试。
- 完整扩展 IndexedDB 生命周期测试可在 `wechat-source/` 中运行 `npm ci && npm test`；`utilities/xhs-collector/` 可运行 `python3 -m unittest discover -s tests -v`。

EdgeOne 独立项目 `fiora-toolbox`，区域 overseas。部署目录为本项目根目录，使用 `edgeone makers deploy --name fiora-toolbox --env production --area overseas --json`。不得使用 AUSPEX 的项目名或生产目录。

当前提供网页测速入口，尚未提供自建公共测速 API。后续若需要程序调用，必须单独定义客户端测量协议、流量额度和响应语义；服务器代调用测到的是服务器线路，不是访问者设备线路。

## 添加工具

在 `public/` 下新增工具目录，再在首页新增有真实链接的工具卡片。公共样式为 `assets/site.css`；网络工具独立使用 `network.css` 和 `network.js`（共享色板变量由 `npm run check:sync` 校验）。不添加未实现的入口。
