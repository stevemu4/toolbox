# 工具合集

主站提供测速、公众号归档和 Instagram 工具入口。扩展源码在 `wechat-source/`，独立工具在 `utilities/`，海报技能在 `skills/`。 [历史改动说明](./CHANGELOG.md)

## 开发与发布

无第三方构建依赖。`npm run build` 将 public 复制到 dist；`npm test` 覆盖连接归因、IPv6、基准确认、历史判断保留、失败与取消。

EdgeOne 独立项目 `fiora-toolbox`，区域 overseas。部署目录为本项目根目录，使用 `edgeone makers deploy --name fiora-toolbox --env production --area overseas --json`。不得使用 AUSPEX 的项目名或生产目录。

当前提供网页测速入口，尚未提供自建公共测速 API。后续若需要程序调用，必须单独定义客户端测量协议、流量额度和响应语义；服务器代调用测到的是服务器线路，不是访问者设备线路。

## 添加工具

在 public 下新增工具目录，再在首页新增有真实链接的工具卡片。公共样式为 assets/site.css；网络工具独立使用 network.css 和 network.js。不添加未实现的入口。
