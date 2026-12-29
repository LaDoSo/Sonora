# Sonora

一款在 Windows 上管理本地采样、跟拍试听和编排音频的桌面应用。可以先把鼓循环放进工作台，在第三拍叠一个短音效，再把对齐的 WAV 逐轨拖进 FL Studio。

**Windows x64** · **中文界面** · [使用指南](使用指南.txt) · [开发与测试](docs/DEVELOPMENT.md) · [MIT](LICENSE)

## 从采样库到工作台

1. **导入文件夹。** Sonora 在本机建立索引，根据实际收录的曲风排列首页卡片。按 `Ctrl + K` 搜索，或按乐器、BPM 和调性筛选。
2. **边听边选。** 点击采样名试听，点加号加入工作台。工作台可参考已有轨道推荐同风格素材，点「跟拍」试听它和当前组合的搭配。
3. **安排落点。** 拖动波形块移动片段，按住 `Shift` 拖动短音效即可在同一轨复制。拖分组底边调高度，按住 `Ctrl` 滚动鼠标缩放时间轴。拖片段边缘默认裁剪，打开「拉伸」可改变播放时长。
4. **带进工程。** 最多编排 32 轨。选择「准备编排逐轨」，把导出的 WAV 一起拖到工程第 1 小节。也可以拖出原件、按分组导出或合成一份混音。

首次启动是空库，请添加自己的采样目录。源音频保留在原位置，索引、收藏、工作台和导出文件默认保存在程序旁的 `data` 目录。迁移前请备份该目录和源音频。

## 从源码运行

请准备 Windows x64、PowerShell 7.2 或更高版本、CPython 3.13.15 x64 标准版、.NET SDK 10.0.401 x64 和 WebView2 Evergreen Runtime。首次构建需要访问 Python 和 NuGet 包源。

```powershell
git clone https://github.com/LaDoSo/Sonora.git
Set-Location Sonora
pwsh -NoProfile -File ./build.ps1
./build-dev/Sonora/Sonora.exe
```

如果没有 `py` 启动器，在构建命令末尾加上 `-PythonExe (Get-Command python).Source`。再次构建时可追加 `-BuildDir build-next`，新副本会出现在 `build-next/Sonora`。离线构建方法见[开发指南](docs/DEVELOPMENT.md)。

## 项目结构

| 目录 | 内容 |
| --- | --- |
| [host](host) | C#、WinForms 和 WebView2 窗口、文件拖放与引擎通信 |
| [engine](engine) | Python 音频分析、SQLite 索引、搜索推荐、时间拉伸和混音导出 |
| [web](web) | 本地界面、波形绘制、播放调度与组合小窗 |
| [tests](tests) | 引擎、Windows 宿主和前端回归测试 |

## 许可与素材

LaDoSo 编写的 Sonora 代码采用 [MIT 许可证](LICENSE)。公开版不附带插画、采样包封面或音频。默认显示简洁图标，可在偏好设置中启用本地采样包的原封面，也可单独选择自己的图片。

[Lucide 和 Feather 图标](Notices/Icons/Lucide-Feather.txt)保留原许可声明。运行库和音频依赖各自适用其许可证。仓库只提供源码与构建资源，不包含个人图库、采样库或编译后的程序。
