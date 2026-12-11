# Instagram 照片下载器（Sites Worker）

轻工具站的独立 Instagram 公开帖子照片解析与下载服务，前端静态页位于 `public/instagram/` 与 `public/assets/`，后端 API 入口位于 `app/api/instagram/route.ts`（调用 `lib/instagram-cloud.js` 与 Cloudflare D1 缓存）。

## 本机预览与联调

### 方式一：轻量本机网关（无需 Cloudflare 依赖）

```bash
node scripts/instagram-gateway.mjs
```

默认监听 `http://127.0.0.1:4318/instagram/`。在仓库根目录联调主站交接页时运行：

```bash
INSTAGRAM_PREVIEW_PORT=4318 npm run dev
```

环境变量：
- `IG_GATEWAY_HOST`（默认 `127.0.0.1`）
- `IG_GATEWAY_PORT`（默认 `4318`）
- `IG_GATEWAY_TOKEN`（绑定非环回地址时必须提供至少 32 字符的 Bearer Token）

### 方式二：Sites Worker 本地运行

```bash
npm run install:ci
npm run build
npm run start
```

D1 建表迁移文件位于 `drizzle/0000_lively_mandarin.sql`（对应 `db/schema.ts` 中的 `instagram_state` 表）。

## 运行测试

```bash
npm test
```

或直接运行：

```bash
node --test tests/*.test.mjs
```

## 安全与缓存说明

- 仅解析公开帖子（`instagram.com/p|reel|reels|tv/<shortcode>` 及 `/<username>/p/<shortcode>`），拒绝私密账号与非 CDN 图片地址。
- `POST /api/instagram` 通过 D1 租约串行化上游读取并缓存结果（最长 1 小时，且不超过 CDN `oe` 签名有效期）。
- `GET /api/instagram?image=...` 仅代理已记录在当前缓存中的 Instagram CDN 图片，单张限制 24 MB，并校验 `Sec-Fetch-Site`。
