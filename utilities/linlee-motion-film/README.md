# 林里鸭短片

本工具在 macOS 15+（Sequoia）上使用 Chrome 渲染镜头，使用 Swift 和 AVFoundation 合成 MP4。静帧需要 Logo 和六张姿势图，成片还需要原工程配乐。重新剪辑配乐时需要原始 WAV。

将「AI提效工具组-林里鸭多动作版-4K源工程.zip」解压。如果素材就在本目录，可以直接打开 `a.html` 预览。使用其他位置的素材时，在终端指定解压目录后运行导出命令。

```sh
export MOTION_ASSET_DIR="/原工程解压目录"
node render.mjs check-export
node render.mjs stills ./预览帧 2.4 52.8
bash export.sh ./成片.mp4
```

目录应包含 `linlee-duck-source.png`、`poses/`、`A_music.m4a`。仅运行 `node music.mjs` 时还需 `reference_audio.wav`。
