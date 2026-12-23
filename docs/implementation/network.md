# T06 网络测速 · 实施记录

基线为 8f20d16。修改源在 `public/network/index.html`、`public/assets/network.js` 和 `public/assets/network.css`，由原构建脚本同步到 `utilities/connection-speed/index.html`。此次保留原测速端点、两路并发、三档载荷、50 条上限和用户确认直连基准的流程。

| 审查项 | 原行为 | 已实施与验收 |
|---|---|---|
| C03 | 手选 A 对 C，另一页追加记录后选择错位 | 新记录使用随机 ID，旧记录按时间、指标和冲突序号生成兼容 ID，下一次正常写入再持久化。未手选时自动比较最近两次，手选后保留两项，超出 50 条时提示重选并禁用摘要。双标签及本页重测均保持 +90 Mbps。 |
| C04 | 模式与起始机房相同就可能误判可比 | 分别核验参照和对比记录的首末出口、首末机房与模式，标注限制并保留差值。两轮各自稳定时允许跨线路比较。 |
| B01 | 一次复制全部历史，包含个人地址及备注 | 默认只复制所选两行，单条时复制一行，含指标、模式和比较限制。完整导出需主动展开，显示条数及敏感字段，保留原表格 13 列和单元格防护。剪贴板写入与兼容回退均失败时提示手工复制。 |
| B06 | 完成页保留最后阶段曲线，没有阶段说明 | 标注下载或上传、累计平均速率、Mbps、更新顺序及动态纵轴。帮助区说明采样与时间关系。 |
| B07 测速页 | 浅底表单边界不清晰 | 控件边框独立加深，键盘聚焦有清晰外框。窄屏展示摘要行，差值与单位同排。 |

历史读取异常时，先保留本页新记录，避免把读失败当作空库写回。恢复后在下次完整测速时合并。若本机持续无法写入，关闭前需要手动备份。

## 验证

- 严格检查通过。TypeScript 5.9.3 对该脚本启用 JSDoc 检查，命令为 `tsc --noEmit --allowJs --checkJs --strict --moduleDetection force --target ES2022 --module ESNext --moduleResolution Bundler --lib ES2022,DOM,DOM.Iterable public/assets/network.js`。模块识别用于隔离本页原有的 history 等名称，未改变浏览器加载方式。
- `npm run sync`、`npm test`、`npm run build` 和 `git diff --check` 通过。网络单测 11 项通过，其中新增 4 项。保留原同记录比较断言，选择值由索引改为实际记录 ID。
- `e2e/network.spec.cjs` 在 Chromium 158 通过，使用 T01 同一套 Playwright 配置。覆盖同源双标签、单文件、阶段图例、脱敏与完整两种复制、最近记录重选。测试在 `test-results/views/` 输出 320、390、1440 三档截图，均无页面横向溢出，人工检查了图片。
- 测速响应与剪贴板均在测试中隔离模拟，未验证真实线路精度、系统剪贴板权限、Safari 或移动设备实机。浏览器未提供 Web Locks 时仍沿用原有本地存储写入方式，极端并发写入无法保证跨标签原子性。

## 回退

对集成分支上的 T06 提交执行 `git revert <提交号>`，同时恢复源文件、离线副本和测试。原存储键不变，旧版可忽略附加 ID。无需清空历史。回退后完整复制重新成为默认动作，请注意分享范围。

## AI 连接检测

入口在 `/network/#ai`。与带宽测速共用活动锁和停止机制，备注取自原测速设置。全程由网页发送无登录凭据的请求。站点 CSP 在 edgeone.json 中放行目标服务，禁止使用服务器代测，避免测成服务器的出口。单文件版在本机直接打开，受浏览器文件来源及存储策略限制。

- 12 轮并发指每轮向三个目标各发一次请求，合计 36 次，超时 4 秒，轮间等待 1.3 秒。另有 9 次按顺序进行的 12 秒复测和 Claude、Gemini 各 3 次连续访问。浏览器可以复用 TCP、HTTP/2 或 HTTP/3，时限覆盖整个探测请求。中位数按有效响应头到达时间计算，勿直接和命令行新连接的首字节延迟混用。
- claude.ai 和 api.anthropic.com 读取公开 trace，要求 HTTP 成功且含可解析 IP。Gemini 用无凭据跨域 HEAD 探测，浏览器要求跟随跳转，opaque 仅可认定收到响应。状态码、是否进入验证页、账号连通性和 Gemini 出口都不可推断。
- speed.cloudflare.com 在首尾各读一次。可选 UDP 通过 Google 和 Cloudflare 各 4 轮 ICE 收集，仅使用 srflx UDP 候选，关闭每个临时连接，不采集音视频。无可见地址可能源于浏览器限制，不代表 UDP 丢包率。出口变化也可能由分流或双栈引起。网页不能确认 VPN 是否开启。
- 本地记录键 toolbox-ai-checks-v1，保存 10 条摘要。跨次比较仅使用同一来源内加盐的出口摘要。清除操作同时清除盐。CSV 在内存生成，不包含原始 IP、摘要、时间或备注。工具站不收集检测结果。
- 修改页面后执行 `node utilities/connection-speed/build.mjs`、`npm run typecheck`、`npm test`、`npm run build` 和 `npx playwright test e2e/ai-connectivity.spec.cjs e2e/network.spec.cjs`。自动化使用模拟网络，真实验收需另行在浏览器启动。
