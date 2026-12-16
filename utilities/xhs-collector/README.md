# XHS Collector

一个保守的小红书只读采集工具，用于把搜索结果、笔记详情、评论存入 JSONL，并可另存 CSV 索引。

它默认使用 `opencli xiaohongshu ...` 作为后端，复用你本机 Chrome 中已登录的小红书状态。工具不会尝试绕过验证码、签名、风控或付费/私密内容；遇到登录失效、验证码或平台限制时会停止并提示人工处理。

## 功能

- 搜索笔记并导出结构化 JSONL
- 读取单篇笔记详情
- 读取公开评论
- 批量关键词搜索
- 可选 CSV 索引，按本次运行覆盖写入。JSONL 追加保存历史记录。

### 评论和详情的导出范围

`comments` 的一次后端响应对应一条记录，返回多条评论时 CSV 仍只有一行索引。评论、笔记详情以及未识别结构的原始数据保存在 JSONL 的 `raw` 字段中。请按来源和笔记 ID 定位，保留原始换行。上游未提供正文时不会补写推测内容。原文件及 URL 可能包含个人资料和临时参数，请先脱敏再分享。
- 默认 3 秒请求间隔，可配置随机抖动
- 所有后端命令都用参数数组调用，不拼接 shell 字符串

## 准备

1. 安装并配置 OpenCLI，并在 Chrome 中登录小红书。
2. 可选安装 YAML 解析依赖：

```bash
python3 -m pip install PyYAML
```

如果没有 `PyYAML`，工具仍会保存原始后端输出，只是搜索结果无法完全规范化。

## 快速使用

```bash
cd utilities/xhs-collector
python3 -m xhs_collector doctor
python3 -m xhs_collector search "露营装备" --limit 20 --out data/notes.jsonl --csv data/notes.csv
python3 -m xhs_collector note "https://www.xiaohongshu.com/explore/..." --out data/detail.jsonl
python3 -m xhs_collector comments "NOTE_ID" --out data/comments.jsonl
```

批量搜索：

```bash
printf "露营装备\n徒步鞋\n防晒衣\n" > keywords.txt
python3 -m xhs_collector batch-search keywords.txt --per-keyword 10 --out data/batch.jsonl
```

读取搜索结果中的详情：

```bash
python3 -m xhs_collector search "咖啡店 上海" --limit 5 --with-detail --out data/coffee.jsonl
```

## 重要边界

- 只采集你有权访问的公开内容。
- 不要高频请求；默认 `--min-delay 3` 是故意保守的。
- 不保存你的 Cookie 或账号密码。
- 不提供发帖、评论、点赞、关注等写操作。
- 小红书详情页通常需要从搜索结果拿到含 `xsec_token` 的完整 URL；裸 `note_id` 可能无法读取详情。

