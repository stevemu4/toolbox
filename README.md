# 轻工具

独立工具网站，目标域名 `tools.auspex-ai.cn`。与 AUSPEX 的项目、登录、数据及部署分开。

## 页面

- `/`：工具合集，目前只有已实现的网络测速。
- `/network/`：浏览器直接访问 Cloudflare 测速服务，展示下载、上传、HTTPS 往返延迟、出口 IP 估计地区、直连基准与50条历史记录。

测速只在手动点击后进行。上传使用随机字节，不上传用户文件。历史保存在当前浏览器 localStorage，不传到本站后端；不同域名、浏览器与设备之间不自动同步。出口变化不能单独证明使用了 VPN，机房代码是测速服务位置。

## 开发与发布

无第三方构建依赖。`npm run build` 将 public 复制到 dist；`npm test` 覆盖连接归因、IPv6、基准确认、历史判断保留、失败与取消。

EdgeOne 独立项目 `fiora-toolbox`，区域 overseas。部署目录为本项目根目录，使用 `edgeone makers deploy --name fiora-toolbox --env production --area overseas --json`。不得使用 AUSPEX 的项目名或生产目录。

当前提供网页测速入口，尚未提供自建公共测速 API。后续若需要程序调用，必须单独定义客户端测量协议、流量额度和响应语义；服务器代调用测到的是服务器线路，不是访问者设备线路。

## 添加工具

在 public 下新增工具目录，再在首页新增有真实链接的工具卡片。公共样式为 assets/site.css；网络工具独立使用 network.css 和 network.js。不添加未实现的入口。
