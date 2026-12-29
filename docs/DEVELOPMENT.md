# Sonora 开发指南

[返回首页](../README.md) · [使用指南](../使用指南.txt)

## 工作台与试听

- 采样库可点「多选」或按住 Ctrl 单击采样名，再拖到 FL Studio 播放列表。工作台和组合小窗可拖出单轨、整组或全部原件。原件保持原速原调，相同路径只拖一次。
- 「准备对速版」为每轨生成一份完整的 44.1 kHz、24 位立体声 WAV。已知对齐 BPM 的循环跟随工作台速度，单次和未知速度的循环保持原速。每轨单独应用变调，同一原件用两轨也会生成两份。原件和对速版均包含静音轨，独奏不限制拖出范围。对速版不写入步进、偏移、重复、音量、声像或 FX。
- 「准备编排逐轨」为每条可听轨道输出一份 WAV。「…」中的「导出分组」按可听分组各写一份，「导出混音」合为一份。三种导出均保留对速、变调、步进、偏移、重复、音量、声像和已应用的 FX，按组合小节数截断。把 FL 工程设为工作台 BPM，所有文件从第 1 小节对齐。
- 编排逐轨、分组和混音根据同一编排中单轨、分组和混音的最高采样峰值统一调整增益，保留相对音量。采样峰值上限为 0.8，首尾各淡化约 2 毫秒。
- 工作台右侧切到「采样库」，可按本地包名筛选厂牌，查找单个鼓件的循环或单次采样，也能筛选氛围、纹理和拟音。点加号或把卡片拖到指定组。可从主列表跨搜索多选后批量加入，也可用「添加文件」选择库外音频。每个组合最多 32 轨。
- 点击采样名、播放键或时长可试听。暂停组合时点轨道波形可试听单轨，保留组合暂停位置。
- 连续切换时优先准备最后点选的采样。底部播放键转圈时可点它取消。可在采样列表、底部播放器和采样详情的波形上按住并横向拖动，松开后定位。加载时可改位置，最后一次有效。按 Esc 取消当前拖动。1 秒以内的单次采样从头播放。

## 推荐与跟拍

- 在工作台选定参考曲风后，「智能搭配」先找同风格，必要时放宽速度。Heavy Bass 额外支持从 Heavy Dubstep、Tearout、Riddim 和 Dubstep 补位，界面标为「近邻曲风」并保留原曲风。最后才补入符合条件的未标曲风素材。明确指定声音却仍无结果时，未标曲风循环可再放宽速度和长度。其他曲风没有配置近邻。手动排除通用推荐的录音不能用来补位。
- 只在「输入需求」里写 Heavy Bass 且未选参考曲风时，当前查询偏向重型贝斯，其他分组仍按各自的条件推荐。想让整个工作台采用同一参考，请在顶部选择曲风。「严格同风格」始终要求明确标签。
- 「智能搭配」先按标签、乐器、类型、声部、速度、调性和需求筛选。库中同条件的有效曲风参照至少有 3 条才比较音色。有足够一致的循环重音时，也会比较一小节内的节奏分布。系统按索引和本地音频给出搭配建议，不会改动原标注或替用户加入轨道。
- 可听的库内轨道按索引峰值包络估算全段密度。精排最多比较前 8 个候选和 8 条代表轨，每个文件分析开头最多 16 拍或 8 秒，按较短的限制取样。每拍 4 格比较鼓与贝斯的起音、音级关系和五个频段的重叠，考虑对齐速度、移调、增益、声像、偏移、重复和步进。重复触发会重复使用已测部分，长录音的未测后段保留为未知。库外文件、缺少分析结果、嘈杂录音及轨道效果会限制判断。建议结合「跟拍」试听。
- 「严格同风格」需先选参考曲风。「只看通用」也受参考曲风限制。想跨风格浏览，可把参考曲风设为「不限风格」。「放宽风格和速度」忽略参考曲风，同时放宽速度和长度，保留指定鼓件、氛围和调性条件。
- 可输入「温暖钢琴」「水声 氛围」「军鼓，不要底鼓」等需求。每批最多 24 条，同一轮换批排除已经展示的采样，结果用完可再听一轮。
- 采样库搜索和工作台「输入需求」共用水、雨、风、雷、鸟、海、森林七组中英文词。搜「水」「水声」或 water 都会查找这组声音，依据采样名称和标签。库中用空格组合条件，用英文双引号限定原文，或用 -rain 排除雨声。推荐会同时考虑工作台筛选和已有轨道。无需联网或重扫。
- 「自动变调」只影响新推荐。也可选择「原调匹配」或「不限调性」。已有轨道可在「轨道设置」中手动调整 −12 至 +12 个半音。
- 推荐循环可按原速、半速或双速计拍。点「跟拍」或从推荐加入工作台时，都会沿用卡片显示的对齐 BPM。跟拍时点同一张卡片的加号可保留刚听到的节奏。单独试听的「同步」按库内 BPM 和播放器目标速度处理。

## 构建环境

在终端进入包含 build.ps1 的仓库根目录。使用 Windows x64、PowerShell 7.2 或更高版本、CPython 3.13.15 x64 标准版（含 pip 与 venv）和 .NET SDK 10.0.401 x64。桌面窗口还需 Microsoft Edge WebView2 Evergreen Runtime。首次联网构建需可用的 Python 和 NuGet 包源。

## 构建和启动

在 PowerShell 执行以下命令。构建成功后再执行第二行。

    pwsh -NoProfile -File ./build.ps1
    ./build-dev/Sonora/Sonora.exe

未安装 py 启动器时，给第一行追加 -PythonExe (Get-Command python).Source，确保该解释器版本和位数匹配。脚本在新的 build-dev 子目录中安装依赖、构建宿主、冻结引擎并检查临时空库。下次构建可添加 -BuildDir build-next，启动路径相应改为 ./build-next/Sonora/Sonora.exe。已有构建目录会保留。若系统阻止运行下载的脚本，请先核对来源、摘要和脚本内容，再按组织的执行策略处理。

只需调整页面时，将改过的文件从 web 复制到开发副本的 web，关闭并重新启动程序。修改 Python 或 C# 后请在新的目录构建。新增源码或网页文件时同步更新 build.ps1 中的复制清单。

## 离线构建

准备与此源码匹配的平铺目录，包含两个 requirements 文件锁定的 16 个 wheel，以及 nuget.sha256 中每行末尾的 5 个 nupkg 文件。可在相同的 Windows 和 Python 环境中用以下命令备齐 wheel。NuGet 包可从成功构建的专用缓存取出。

    New-Item -ItemType Directory -Path ./packages
    py -3.13 -m pip download --only-binary=:all: --require-hashes -r ./requirements.txt -r ./requirements-audio.txt -d ./packages
    Get-ChildItem -LiteralPath ./build-dev/.nuget -File -Recurse -Filter '*.nupkg' | Copy-Item -Destination ./packages

将 packages 和干净源码分别带到新机器，在源码目录指定包所在位置。以下示例将 packages 放在源码目录内。构建工具和 WebView2 仍需另行安装。

    pwsh -NoProfile -File ./build.ps1 -Packages ./packages -BuildDir build-offline

pip 会检查 wheel 的 SHA-256，宿主编译前会检查五个 NuGet 包的 SHA-256。离线模式只用指定包目录还原依赖，跳过在线 NuGet 公告查询。出现摘要差异时请核对包版本与来源。更换 SDK 或依赖时应同时复核锁定版本、摘要和运行效果。构建出的 exe 可能因环境或构建路径而有不同摘要。

## 回归测试

构建成功后，在含 build.ps1 的源码目录运行引擎测试。若指定了其他构建目录，请相应替换下文的 build-dev。

    $env:PYTHONPATH = (Resolve-Path ./build-dev/engine_pkgs).Path
    ./build-dev/.venv/Scripts/python.exe -B -X utf8 -m unittest discover -s ./tests -p 'test_*.py' -v

界面测试另需 Node.js、npm 和 Microsoft Edge。以下命令将 playwright-core 安装到构建目录，然后用无头浏览器运行测试。脚本模拟宿主接口，实际声卡播放和向 FL Studio 拖放需另测。

    npm install --prefix ./build-dev --no-save --package-lock=false playwright-core@1.62.1
    $env:NODE_PATH = (Resolve-Path ./build-dev/node_modules).Path
    node ./tests/test_bundled_covers.cjs
    node ./tests/test_gallery_exhaustion.cjs
    node ./tests/test_group_placements.cjs
    node ./tests/test_library_ui.cjs
    node ./tests/test_paging.cjs
    node ./tests/test_rapid_preview.cjs
    node ./tests/test_recommendation_supplement.cjs
    node ./tests/test_studio_ui.cjs

运行全部界面与资源测试时，在设置好上文的 `NODE_PATH` 后执行以下命令。测试以仓库根目录为工作目录。

```powershell
Get-ChildItem -LiteralPath ./tests -Filter 'test_*.cjs' -File | Sort-Object Name | ForEach-Object {
    node $_.FullName web
    if ($LASTEXITCODE -ne 0) { throw $_.Name }
}
```

宿主层的媒体范围和文件导入测试可在构建后离线运行。

    pwsh -NoProfile -File ./tests/TestHost.ps1 -PackagesRoot ./build-dev/.nuget

## 本地封面

新库只显示图标。曲风和采样包的自定义图片保存在本机数据目录，构建脚本只复制列出的网页文件。请勿将个人图片、图库清单或运行过的程序目录加入版本控制。

## 开发位置和数据

- host 包含 WinForms 与 WebView2 宿主，负责窗口、资源访问及引擎通信。构建时会使用可选的 host/sonora.ico，并将「使用指南.txt」放在程序旁。
- engine 包含索引、音频分析、推荐、变速和变调处理。server.py 从标准输入读取逐行 JSON。单独调试时在已构建的环境中使用下面的命令，输入一行 {"id":1,"op":"stats"} 后回车，按 Ctrl+Z 再回车结束。第一次会在调试目录创建空数据库。

      $env:PYTHONPATH = (Resolve-Path ./build-dev/engine_pkgs).Path
      ./build-dev/.venv/Scripts/python.exe -B -X utf8 ./engine/server.py --data ./build-dev/debug-data

- 推荐接口仅在 mode 为 smart、style 非空且显式传入布尔值 supplement=true 时启用近邻与未标曲风补位。返回的 match 依次为 exact、related、compatible，计数为 matched、relatedCount、compatibleCount。未指定参考曲风时，文字需求不改变结果的曲风来源。连续发送带 recGen 的请求时，引擎会取消旧请求，前端忽略过期结果。
- active 传入可听轨的 id、path、kind、source、pitch、gain、pan、offset、steps、repeat、positions、beats 和 duration。可选字段 positions 包含当前编排内的绝对拍位，第一拍为 0。提供该数组时，落点以它为准，最多 512 项。source 是对齐 BPM，显式 null 表示原速。offset、repeat 和 beats 以拍为单位，duration 以秒为单位。无步进时 repeat 为 0 表示仅播放一次。分析只从匹配的库内索引读取音频，使用进程内缓存，无需重扫或迁移库。
- advice 给出整组的留白建议，fit 给出单个候选的搭配提示。evidence 中的 timbrePoints 和 accentPoints 为排序分量，groove 和 harmony 表示起音及音级的匹配程度，bandOverlap、subOverlap、sustainedSub 分别表示频段占用、低频占比及持续低频冲突估计，knownCoverage 表示细节分析的覆盖程度。缺少相应证据时可省略这些值。分值不能解释为风格概率或主观质量。
- 采样库长列表滚动时按页回收较远的条目。工作台拖动音量推子时实时反馈，松手后记录一次撤销操作。引擎可复用同一编排的峰值测量结果，命中试听缓存时无需重写音频文件。
- 单条试听的 inspect 和 audio 请求带 listenGen。引擎只保留最新的待处理试听，单独处理缓存读取。cancelListen 取消未完成的试听，claimListen 允许正在加轨的任务继续使用对应音频。导出和工作台轨道处理独立于试听取消。列表和底部播放器尽量原位更新，窗口拖动区域仅在标题栏排除交互控件。
- 旧索引首次升级时按版本修正部分 Pad、踩镲、Exhaust 和单次采样的误判。修正使用已有索引和文件路径，保留相应的手动修改，无需重新解码原件。
- web 是本地 HTML、CSS 和 JavaScript。曲风卡片根据导入内容显示名称和采样数。icons.js 含 Lucide 1.95.0 图标，授权文本在 Notices/Icons/Lucide-Feather.txt。构建无需 npm。

保留开发副本中的 Sonora.exe、engine 和 web 的相对位置。首次启动应看到空库，可用自己的测试音频验证导入、试听、组合和导出。程序优先写入旁边的 data。目录不可写时会使用当前用户的本地应用数据目录。移动程序可能改变数据位置。

在「管理文件夹」底部查看「索引与导出目录」。对速版写入其下的 `Exports/Clips`，编排逐轨写入 `Exports/Tracks`，分组、混音和单轨导出写入 `Exports`。宿主工程可能仍引用原件或导出的 WAV。移动或清理前，先收集工程用到的音频，重新打开工程确认能播放。

采样目录可访问但文件缺失时，更新会保留收藏、手动修改和已保存工作台轨道所引用的记录。移库后在「管理文件夹」中选「重新定位文件夹」，指向完整的新目录。若把原件放回原处，点「更新此文件夹」。缺失的音频仍需原件才能试听。

提交前请检查 git diff --cached，避免把使用过的程序目录、数据库、个人路径、项目缓存或导出的音频带给他人。若另行分发编译产物，还需核对运行库、音频编解码器及其他依赖的许可和随附文件。
