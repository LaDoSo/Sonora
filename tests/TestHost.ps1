#requires -Version 7.2
<#
.SYNOPSIS
离线编译并运行宿主的媒体范围与文件导入测试。无需启动窗口或音频引擎。
.PARAMETER PackagesRoot
NuGet 解压缓存的根目录。默认使用 build.ps1 创建的 build-dev/.nuget。
.EXAMPLE
pwsh -NoProfile -File ./tests/TestHost.ps1
.EXAMPLE
pwsh -NoProfile -File ./tests/TestHost.ps1 -PackagesRoot ./build-next/.nuget
#>
[CmdletBinding()]
param([string]$PackagesRoot)
$ErrorActionPreference = 'Stop'
if (-not $IsWindows) { throw '宿主测试需要 Windows 和项目指定的 .NET SDK。' }

$root = Split-Path -Parent $PSScriptRoot
if (-not $PackagesRoot) { $PackagesRoot = Join-Path $root 'build-dev/.nuget' }
[xml]$project = Get-Content -Raw -LiteralPath (Join-Path $root 'host/Sonora.csproj')
$tfm = $project.Project.PropertyGroup.TargetFramework.Split('-')[0]
$version = $project.SelectSingleNode("//PackageReference[@Include='Microsoft.Web.WebView2']").Version
$core = Join-Path $PackagesRoot "microsoft.web.webview2/$version/lib_manual/netcoreapp3.0/Microsoft.Web.WebView2.Core.dll"
if (-not (Test-Path -LiteralPath $core -PathType Leaf)) {
    throw "找不到 WebView2 $version。请先运行 build.ps1，或用 -PackagesRoot 指定已解压的 NuGet 缓存。缺少 $core"
}
$core = (Resolve-Path -LiteralPath $core).ProviderPath

$dotnet = (Get-Command dotnet.exe -CommandType Application | Select-Object -First 1).Path
$dotnetRoot = Split-Path -Parent $dotnet
$sdkVersion = (Get-Content -Raw -LiteralPath (Join-Path $root 'global.json') | ConvertFrom-Json).sdk.version
$sdk = Join-Path $dotnetRoot "sdk/$sdkVersion"
$compiler = Join-Path $sdk 'Roslyn/bincore/csc.dll'
if (-not (Test-Path -LiteralPath $compiler -PathType Leaf)) { throw "找不到 .NET SDK $sdkVersion，请检查 $dotnetRoot。" }
[xml]$bundled = Get-Content -Raw -LiteralPath (Join-Path $sdk 'Microsoft.NETCoreSdk.BundledVersions.props')
$fx = $bundled.SelectSingleNode("//KnownFrameworkReference[@Include='Microsoft.NETCore.App' and @TargetFramework='$tfm']")
if (-not $fx) { throw "SDK $sdkVersion 不支持 $tfm。" }
$pack = Join-Path $dotnetRoot "packs/$($fx.TargetingPackName)/$($fx.TargetingPackVersion)/ref/$tfm"
$references = Get-ChildItem -LiteralPath $pack -Filter '*.dll' -File | ForEach-Object { '-r:"' + $_.FullName + '"' }
$sources = 'host/Assets.cs','host/FileImports.cs','tests/TestMediaRanges.cs','tests/TestFileImports.cs' |
    ForEach-Object { Join-Path $root $_ }

# 每次独立存放编译结果、CLI 缓存和测试文件。
$saved = @{}
foreach ($name in 'TMP','TEMP','DOTNET_CLI_HOME','DOTNET_CLI_TELEMETRY_OPTOUT','DOTNET_CLI_WORKLOAD_UPDATE_NOTIFY_DISABLE') {
    $saved[$name] = [Environment]::GetEnvironmentVariable($name)
}
$temp = [IO.Path]::TrimEndingDirectorySeparator([IO.Path]::GetFullPath([IO.Path]::GetTempPath()))
$work = (New-Item -ItemType Directory -Path (Join-Path $temp ('sonora-host-' + [guid]::NewGuid().ToString('N')))).FullName
try {
    $env:TMP = $env:TEMP = $env:DOTNET_CLI_HOME = $work
    $env:DOTNET_CLI_TELEMETRY_OPTOUT = $env:DOTNET_CLI_WORKLOAD_UPDATE_NOTIFY_DISABLE = '1'
    $assembly = (Copy-Item -LiteralPath $core -Destination $work -PassThru).FullName
    $references += '-r:"' + $assembly + '"'
    $references | Set-Content -LiteralPath (Join-Path $work 'refs.rsp') -Encoding utf8NoBOM
    $app = Join-Path $work 'TestHost.dll'
    Write-Host "SDK $sdkVersion, $tfm $($fx.TargetingPackVersion), WebView2 $version"
    & $dotnet $compiler -nologo -noconfig -nostdlib+ -nullable:enable -target:exe -main:TestFileImports `
        "-out:$app" "@$work/refs.rsp" @sources
    if ($LASTEXITCODE -ne 0) { throw "宿主测试编译失败，退出码 $LASTEXITCODE。" }
    $framework = @{ name = $fx.RuntimeFrameworkName; version = $fx.TargetingPackVersion }
    @{ runtimeOptions = @{ tfm = $tfm; framework = $framework } } | ConvertTo-Json -Depth 4 |
        Set-Content -LiteralPath (Join-Path $work 'TestHost.runtimeconfig.json') -Encoding utf8NoBOM
    & $dotnet $app
    if ($LASTEXITCODE -ne 0) { throw "宿主测试失败，退出码 $LASTEXITCODE。" }
} finally {
    foreach ($name in $saved.Keys) { Set-Item -LiteralPath "Env:$name" -Value $saved[$name] }
    $actual = (Resolve-Path -LiteralPath $work).ProviderPath
    if ($actual -ne $work -or [IO.Path]::GetDirectoryName($actual) -ne $temp) { throw "临时目录发生变化，已保留 $work。" }
    Remove-Item -LiteralPath $actual -Recurse -Force
}
