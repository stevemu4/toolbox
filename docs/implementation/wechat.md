# 微信存档实施记录

每次先运行 npm run sync 和 Node 语法检查，再跑根目录 npm test、子项目 npm test --prefix wechat-source 以及 npm run build。子项目是纯 JavaScript，无 TypeScript 配置。浏览器测试使用隔离 Chromium、模拟 Chrome API、本地拦截资源，不会读取真实微信文章。以下各步均通过上述检查，个别边界另列。

## T02 · D01

首读失败后执行 start 的测试在修改前失败。现将扩展写入锁定到状态重读成功，并拒绝格式异常索引。Node 的 55 项子项目测试及无头浏览器的模拟首读异常、阻断写入、状态恢复旧批次均通过。空安装由生命周期测试覆盖。此提交仅为开发中间状态，不独立发布其旧包，后续 T03 升版。
