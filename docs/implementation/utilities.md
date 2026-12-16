# T15 独立工具实施记录

本组使用隔离工作树，基线 8f20d16。无真实业务调用，无部署。按编号可用 `git log --oneline -- docs/implementation/utilities.md` 追溯提交。回退时仅撤销对应提交，保留本机业务文件。

## C07 草莓备货

模拟首批 100 箱、每箱 2 瓶、用途奶、10 ml、100% 应产率，修前主表 2 万杯而卡片固定提示 3 项待补。改用当前字段逐项提示，并单独说明首批为零时无法算比例。历史数据说明标注原始口径。公式未改。

- 新增 UI 回归。整套参数、逐项清空用途/销售箱规/首批/来货箱规、首批零值均通过，旧代码复现失败。
- 原生 JS 无 TypeScript 阶段。node --check、子项目 build.mjs、根 npm run build 及 npm test 通过。Chromium 离线打开构建结果，填写 BOM 并提交，核对表格及卡片，1440/390/320 px 已截图。

## D07 小红书命令行导出

保持 CSV 索引字段兼容。在 --csv 帮助、运行提示和说明文档中明确，本次索引覆盖写入，评论及详情原文留在追加写入的 JSONL raw 字段。未擅自增加敏感原文导出。

- 使用含换行、两条带文本评论和一条未知结构的模拟响应，验证原文留存、提示和 CSV 行数。旧 CLI 的提示断言失败，修改后 Python unittest 5 项和 compileall 均通过。根构建和回归通过。
- 命令行程序没有浏览器界面、独立编译构建或配置的类型检查。执行了 comments --help，没有连接后端。

## C11 历史 Sites 下载器

TypeScript 的实际 glob 声明来自 next/types/global.d.ts，eager 结果是 Record<string, unknown>。去除该声明不接受的泛型参数，继续用 typeof 检查真实文件正文。Vite 配置函数明确返回 Promise<UserConfig>，避免 publicDir: false 被推宽为 boolean。

- 增加 npm run typecheck，接入 prebuild 自动拦截类型回归。不修改 tsconfig、排除目录或忽略错误。干净 npm ci 后原始 tsc 复现 TS2558/TS2769，修复后构建前后 tsc --noEmit --incremental false、构建、69 项测试、根同步构建和回归通过。原有 instagram-html.test.mjs 未用变量 probe 警告仍在。
- Wrangler 本地模式运行构建结果，Chromium 仅允许本地请求。HTML、CSS、SVG、三份 JS 均返回 200。提交无效输入时页面显示链接提示，没有发起接口请求。未联通云端数据或真实上游。

## D08 百度榜单缓存

将百度榜单解析前移至缓存提交之前。解析后结果按版本与旧原始 HTML 缓存隔离，其他路由原键不变。首次部署会重取一次。维护页面、无效 JSON、缺字段和无效榜单项返回明确 502，不更新缓存或延长旧条目的 TTL。合法空榜可更新。

- 新增故障恢复测试，旧代码返回 200，修改后 DailyHot 严格 tsc 编译及 7 项测试、根测试和构建通过。公司镜像 JS 与声明文件同步。
- 仅在本地 Hono 服务上使用 Chromium 读取模拟榜单。强刷维护页返回 502，普通读取保持最后一次成功的时间戳和条目。未接入 Redis 或真实百度，未改变其他站点解析。
