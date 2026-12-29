#requires -Version 7.2
[CmdletBinding()]
param(
    [string]$Packages,
    [ValidatePattern('^[A-Za-z0-9][A-Za-z0-9_-]*$')][string]$BuildDir = 'build-dev',
    [string]$PythonExe
)
$ErrorActionPreference = 'Stop'
if (-not $IsWindows) { throw '需要 Windows x64 环境。' }
if ($Packages) {
    $Packages = (Resolve-Path -LiteralPath $Packages).Path
    if (-not (Test-Path -LiteralPath $Packages -PathType Container)) { throw '请传入离线安装包所在目录。' }
}
if ($PythonExe) { $PythonExe = (Resolve-Path -LiteralPath $PythonExe).Path }
$dest = Join-Path $PSScriptRoot $BuildDir
if (Test-Path -LiteralPath $dest) { throw '构建目录已存在。请用 -BuildDir 指定一个新的名称。' }
$envNames = 'PATH','PYTHONPATH','PYTHONHOME','PYTHONUTF8','PYTHONNOUSERSITE','PYINSTALLER_CONFIG_DIR','DOTNET_CLI_HOME','DOTNET_CLI_TELEMETRY_OPTOUT','DOTNET_CLI_WORKLOAD_UPDATE_NOTIFY_DISABLE','NUGET_PACKAGES'
$saved = @{}
foreach ($name in $envNames) { $saved[$name] = [Environment]::GetEnvironmentVariable($name) }
function Confirm-SonoraStep([string]$Step) {
    if ($LASTEXITCODE -ne 0) { throw "$Step 失败，退出码 $LASTEXITCODE。" }
}
function Copy-SonoraFiles([string]$Subdir, [string]$To, [string[]]$Names) {
    New-Item -ItemType Directory -Path $To | Out-Null
    foreach ($file in $Names) {
        Copy-Item -LiteralPath (Join-Path $PSScriptRoot $Subdir $file) -Destination $To
    }
}
New-Item -ItemType Directory -Path $dest | Out-Null
Push-Location -LiteralPath $dest
try {
    $env:PYTHONPATH = $null
    $env:PYTHONHOME = $null
    $env:PYTHONUTF8 = '1'
    $env:PYTHONNOUSERSITE = '1'
    $env:PYINSTALLER_CONFIG_DIR = Join-Path $dest '.pyinstaller'
    $env:DOTNET_CLI_HOME = Join-Path $dest '.cli'
    $env:DOTNET_CLI_TELEMETRY_OPTOUT = '1'
    $env:DOTNET_CLI_WORKLOAD_UPDATE_NOTIFY_DISABLE = '1'
    $env:NUGET_PACKAGES = Join-Path $dest '.nuget'
    $options = @()
    $feed = @()
    if ($Packages) {
        $options = @('--no-index','--find-links',$Packages)
        $feed = @('--source',$Packages,'-p:NuGetAudit=false')
    }
    Copy-Item -LiteralPath (Join-Path $PSScriptRoot 'package-engine.ps1') -Destination $dest
    Copy-Item -LiteralPath (Join-Path $PSScriptRoot 'global.json') -Destination $dest
    Copy-SonoraFiles 'host' 'host' @('Assets.cs','CoverReader.cs','Engine.cs','FileImports.cs','HostWindow.cs','Program.cs','WindowFrame.cs','Sonora.csproj')
    $icon = Join-Path $PSScriptRoot 'host/sonora.ico'
    if (Test-Path -LiteralPath $icon -PathType Leaf) { Copy-Item -LiteralPath $icon -Destination host }
    Copy-SonoraFiles 'engine' 'engine' @('arrangement.py','catalog.py','character.py','classify_repair.py','dsp.py','ear.py','guidance.py','nature.py','palette.py','parts.py','recommend.py','safeaudio.py','server.py','sonic.py','stretch.py')

    Write-Host '1/4  准备 Windows x64 构建环境'
    $sdk = & dotnet --version
    Confirm-SonoraStep '检查 .NET SDK'
    if (@($sdk)[-1] -ne '10.0.401') { throw '需要 .NET SDK 10.0.401。' }
    if ($PythonExe) { & $PythonExe -I -m venv .venv } else { & py -3.13 -I -m venv .venv }
    Confirm-SonoraStep '创建虚拟环境'
    $env:PATH = (Join-Path $dest '.venv/Scripts') + [IO.Path]::PathSeparator + $env:PATH
    if ((Get-Command python).Path -ne (Join-Path $dest '.venv/Scripts/python.exe')) { throw '当前 python 未指向新环境。' }
    'import sys,sysconfig; sys.exit(0 if sys.version_info[:3]==(3,13,15) and sysconfig.get_platform()=="win-amd64" and not sysconfig.get_config_var("Py_GIL_DISABLED") else 1)' | python -I -
    Confirm-SonoraStep '检查 CPython 3.13.15 x64 标准版'
    $install = @('-I','-m','pip','--isolated','--disable-pip-version-check','install','--only-binary=:all:','--require-hashes')
    python @install @options -r (Join-Path $PSScriptRoot 'requirements.txt')
    Confirm-SonoraStep '安装基础依赖'
    python @install @options --no-deps --target engine_pkgs -r (Join-Path $PSScriptRoot 'requirements-audio.txt')
    Confirm-SonoraStep '安装音频扩展'
    $env:PYTHONPATH = Join-Path $dest 'engine_pkgs'
    python -B -m pip --isolated --disable-pip-version-check check
    Confirm-SonoraStep '检查依赖关系'
    'import numpy, soundfile, python_stretch, _cffi_backend; print("NumPy",numpy.__version__,"SoundFile",soundfile.__version__,"libsndfile",soundfile.__libsndfile_version__)' | python -B -
    Confirm-SonoraStep '加载音频库'

    Write-Host '2/4  构建 Windows 桌面宿主'
    $props = @('-r','win-x64','-p:RuntimeFrameworkVersion=10.0.12','-p:SelfContained=true','-p:Configuration=Release','--disable-build-servers')
    dotnet restore host/Sonora.csproj @props @feed
    Confirm-SonoraStep '还原 NuGet 依赖'
    foreach ($row in Get-Content -LiteralPath (Join-Path $PSScriptRoot 'nuget.sha256')) {
        $hash,$relative = $row -split '  ',2
        $asset = Join-Path $env:NUGET_PACKAGES $relative
        if ((Get-FileHash -LiteralPath $asset -Algorithm SHA256).Hash -ne $hash) { throw "NuGet 包摘要不符，需复核 $relative" }
    }
    dotnet publish host/Sonora.csproj @props --no-restore -o publish
    Confirm-SonoraStep '发布宿主'

    Write-Host '3/4  打包音频引擎'
    & ./package-engine.ps1
    Confirm-SonoraStep '打包引擎'
    New-Item -ItemType Directory -Path Sonora | Out-Null
    Copy-Item -LiteralPath publish/Sonora.exe -Destination Sonora
    Copy-Item -LiteralPath (Join-Path $PSScriptRoot '使用指南.txt') -Destination Sonora
    Copy-Item -LiteralPath (Join-Path $PSScriptRoot 'LICENSE') -Destination Sonora
    Copy-Item -LiteralPath app/sonora-engine -Destination Sonora/engine -Recurse
    Copy-SonoraFiles 'web' 'Sonora/web' @('index.html','style.css','studio.css','step.css','themes.css','fxpanel.css','recommendations.css','themes.js','icons.js','common.js','pack-gallery.js','covers.js','library.js','studio.js','audition.js','fx.js','fxpanel.js','recommendations.js','main.js')
    Copy-SonoraFiles 'Notices/Icons' 'Sonora/Notices/Icons' @('Lucide-Feather.txt')
    foreach ($file in 'Sonora.exe','LICENSE','Notices/Icons/Lucide-Feather.txt','web/index.html','engine/sonora-engine.exe','engine/_internal/base_library.zip','engine/_internal/_soundfile_data/libsndfile_x64.dll') {
        if (-not (Test-Path -LiteralPath (Join-Path 'Sonora' $file) -PathType Leaf)) { throw "产物缺失，需复核 $file" }
    }

    Write-Host '4/4  检查引擎空库响应'
    @'
import json, pathlib, subprocess, tempfile
engine = pathlib.Path('Sonora/engine').resolve()
with tempfile.TemporaryDirectory(dir='.') as scratch:
    root = pathlib.Path(scratch).resolve()
    res = subprocess.run([engine/'sonora-engine.exe', '--data', root], cwd=engine,
                         input='{"id":1,"op":"stats"}\n{"id":2,"op":"recommend","recGen":1}\n',
                         text=True, encoding='utf-8',
                         stdout=subprocess.PIPE, timeout=60, check=True)
    replies = [json.loads(line) for line in res.stdout.splitlines() if line.strip()]
    reply, = [r for r in replies if r.get('id') == 1]
    s = reply.get('result', {})
    if not reply.get('ok') or s.get('total') != 0 or s.get('roots') != [] or pathlib.Path(s['directory']) != root:
        raise RuntimeError('Expected a fresh, empty catalog in the test directory')
    rec, = [r for r in replies if r.get('id') == 2]
    if not rec.get('ok') or rec['result'].get('cancelled') or rec['result'].get('items') != []:
        raise RuntimeError('Expected a successful, empty recommendation page')
'@ | python -I -B -X utf8 -
    Confirm-SonoraStep '检查引擎响应'
    Write-Host "开发副本已就绪。运行 $BuildDir/Sonora/Sonora.exe"
} finally {
    Pop-Location
    foreach ($name in $envNames) { [Environment]::SetEnvironmentVariable($name,$saved[$name]) }
}
