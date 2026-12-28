# 网络诊断 V2.1 · 低频采样

基于 bcefe01，发布入口为 https://tools.auspex-ai.cn/network/#ai 。此前测速说明附在后面，仅供沿革参考。

## 维护方式

页面与样式在 public/network/index.html 和 public/assets/network.css。脚本的唯一源文件位于 utilities/connection-speed/src/ 下。state 管理状态、探测目标和类型，diagnostics 管理响应分类、跨次比较与报告，history 维护持久化和展示，speed 管理带宽与负载，ai 管理 AI 请求、出口与隐私探测，controls 管理交互和取消。

运行 `node utilities/connection-speed/build.mjs` 同步站点脚本与可独立打开的单文件版本。生成后的 public/assets/network.js 交给严格模式 tsc 检查。运行 `npm run verify` 验收。测试使用模拟服务，真实网络数据需另存。部署后核对 /network/ 的 Content-Security-Policy 响应头和八目标检测，不要只看本机构建结果。

## 数据口径

- 默认三个目标，可保存目标组合。快速 6 轮，深度 12 轮另加每目标两次串行复测。Claude 网页和 Anthropic API 只在奇数轮采样，每项目标快测 3 次、深测 6 次加 2 次串行，均无周期请求。勾选其中任意一项时，共用一组 Cloudflare 稳定性采样，快测 6 次或深测 12 次加 6 次周期复测，起止出口另查两次。独立统计并导出，不计入 AI 通过率。OpenAI API 和 Gemini API 保留原周期请求。
- 上次 Anthropic 系列请求的发起时间保存在本机。重复测试时提示等待 5 分钟，可手动继续。未勾选这两项、普通测速及倒计时到期均不会触发 Claude 请求。禁用存储时提醒仅在当前页面生效。采用新采样策略的历史记录与旧策略分组。
- 网页跨域只计收到响应。边缘 Trace 需成功且出口有效。模型列表不发额外查询参数，不携带凭据，结构化明确鉴权提示或符合预期的列表计通过。普通 403 可达但未验证，HTTP 拒绝和超时分别计数。
- 以每个目标的有效请求计算中位数、P95 和相邻差。计时从发出请求至收到响应头，超时与异常另列。不能据此推断底层丢包、真实会话或账号风险。负载评级要求两方向各至少三个有效样本。
- IP 地址按地址族对照。双栈、STUN 和 EDNS 均为可选。探测服务回显不能替代客户端分流和 DNS 日志。导出仅保留诊断所需字段，普通测速完整备份包含敏感字段。
- 历史沿用旧存储键，原记录仅供阅读，不填充新通过率。AI 比较要求相同线路备注、目标集合、模式、独立或套件及可选探测组合。天数用本地日历，7 天和 30 天显示窗口内实际有效样本，最多保留 30 次 AI 记录。普通测速单独保留 50 次。
- 主测试、取消流程、报告一致性、独立运行清理、跨线路排除与双栈无同族证据由 e2e/ai-connectivity.spec.cjs 覆盖。纯函数反例位于 tests/network-diagnostics.test.mjs。

---

## 旧版记录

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
