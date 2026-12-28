param(
    [switch]$NoInstaller,
    [switch]$AllowMissingSite
)

$ErrorActionPreference = 'Stop'
$client = (Get-Item -LiteralPath $PSScriptRoot).FullName.TrimEnd('\')
$duckytwister = (Resolve-Path -LiteralPath (Join-Path $client '..\..')).Path.TrimEnd('\')
$site = Join-Path $duckytwister 'dist'
$publish = Join-Path $client 'out\publish'
$stage = Join-Path $client 'out\stage'
$stageList = Join-Path $client 'out\stage-files.nsh'
$artifact = Join-Path $duckytwister 'artifacts\windows'

function Get-FullPath([string]$Path) {
    return [System.IO.Path]::GetFullPath($Path).TrimEnd('\')
}

function Assert-PathUnder([string]$Path, [string]$Parent) {
    $fullPath = Get-FullPath $Path
    $fullParent = Get-FullPath $Parent
    $prefix = $fullParent + [System.IO.Path]::DirectorySeparatorChar
    if (-not $fullPath.StartsWith($prefix, [System.StringComparison]::OrdinalIgnoreCase)) {
        throw "拒绝访问允许目录之外的路径：$fullPath"
    }
}

function Remove-OwnedBuildDirectory([string]$Path) {
    if (-not (Test-Path -LiteralPath $Path)) { return }
    Assert-PathUnder $Path $client
    $item = Get-Item -LiteralPath $Path -Force
    if (($item.Attributes -band [System.IO.FileAttributes]::ReparsePoint) -ne 0) {
        throw "拒绝递归清理重解析点：$($item.FullName)"
    }
    Remove-Item -LiteralPath $item.FullName -Recurse -Force
}

function Escape-NsisPath([string]$Path) {
    if ($Path.Contains('"') -or $Path.Contains([char]13) -or $Path.Contains([char]10)) {
        throw "Windows 文件名无法安全写入 NSIS 清单：$Path"
    }
    return $Path.Replace('$', '$$')
}

if (-not (Test-Path -LiteralPath (Join-Path $site 'index.html'))) {
    if (-not $AllowMissingSite) { throw "找不到 $site\index.html。前端 dist 就绪后再打内测包。" }
    Write-Warning '尚无 duckytwister/dist/index.html；仅编译原生壳，不会生成可安装包。'
}

Remove-OwnedBuildDirectory $publish
dotnet restore (Join-Path $client 'DuckyTwister.Windows.csproj') -r win-x64 -p:NuGetAudit=false
if ($LASTEXITCODE -ne 0) { throw 'dotnet restore 失败。' }
$publishArguments = @(
    'publish',
    (Join-Path $client 'DuckyTwister.Windows.csproj'),
    '-c', 'Release',
    '-r', 'win-x64',
    '--no-restore',
    '-p:DebugType=none',
    '-p:DebugSymbols=false',
    '-p:GenerateDocumentationFile=false',
    '-p:PublishDocumentationFile=false',
    '-o', $publish
)
& dotnet @publishArguments
if ($LASTEXITCODE -ne 0) { throw 'dotnet publish 失败。' }

if (-not (Test-Path -LiteralPath (Join-Path $site 'index.html'))) { return }

Remove-OwnedBuildDirectory $stage
New-Item -ItemType Directory -Path (Join-Path $stage 'site') -Force | Out-Null

$publishFiles = Get-ChildItem -LiteralPath $publish -File -Recurse | Where-Object {
    $_.Extension -notin @('.pdb', '.xml') -and
    $_.Name -notmatch 'WebView2\.Wpf' -and
    $_.FullName -notmatch '\\runtimes\\win-x64\\native\\WebView2Loader\.dll$'
}
foreach ($file in $publishFiles) {
    $relative = [System.IO.Path]::GetRelativePath($publish, $file.FullName)
    $destination = Join-Path $stage $relative
    $destinationDirectory = Split-Path -Parent $destination
    New-Item -ItemType Directory -Path $destinationDirectory -Force | Out-Null
    Copy-Item -LiteralPath $file.FullName -Destination $destination -Force
}
Get-ChildItem -LiteralPath $site -Force | Copy-Item -Destination (Join-Path $stage 'site') -Recurse -Force

# Ship the distribution notices for the WebView2 assemblies and native loader.
$assets = Get-Content -LiteralPath (Join-Path $client 'obj\project.assets.json') -Raw | ConvertFrom-Json -AsHashtable
$webViewPackage = @($assets.libraries.Keys | Where-Object { $_ -like 'Microsoft.Web.WebView2/*' })
if ($webViewPackage.Count -ne 1) { throw '无法定位 WebView2 依赖。' }
$packageDir = $assets.packageFolders.Keys | ForEach-Object {
    Join-Path $_ $assets.libraries[$webViewPackage[0]].path
} | Where-Object { Test-Path -LiteralPath (Join-Path $_ 'LICENSE.txt') } | Select-Object -First 1
if (-not $packageDir) { throw '缺少 WebView2 许可文本。' }
$notices = @($webViewPackage[0], (Get-Content -LiteralPath (Join-Path $packageDir 'LICENSE.txt') -Raw),
    (Get-Content -LiteralPath (Join-Path $packageDir 'NOTICE.txt') -Raw))
Set-Content -LiteralPath (Join-Path $stage 'WebView2-NOTICES.txt') -Encoding utf8 -Value $notices

$stageFiles = @(Get-ChildItem -LiteralPath $stage -File -Recurse | Sort-Object FullName)
$stageDirectories = @(Get-ChildItem -LiteralPath $stage -Directory -Recurse | Sort-Object {
    $_.FullName.Length
} -Descending)
$lines = [System.Collections.Generic.List[string]]::new()
$lines.Add('!macro InstallPayload')
foreach ($file in $stageFiles) {
    $relative = [System.IO.Path]::GetRelativePath($stage, $file.FullName)
    $parent = Split-Path -Parent $relative
    $relativeNsis = Escape-NsisPath $relative
    if ([string]::IsNullOrEmpty($parent)) {
        $lines.Add('  SetOutPath "$INSTDIR"')
    } else {
        $lines.Add(('  SetOutPath "$INSTDIR\{0}"' -f (Escape-NsisPath $parent)))
    }
    $lines.Add('  File "${STAGE}\' + $relativeNsis + '"')
}
$lines.Add('!macroend')
$lines.Add('')
$lines.Add('!macro CheckUninstallPaths')
$lines.Add('  !insertmacro CheckFolder "$INSTDIR"')
foreach ($directory in $stageDirectories) {
    $relative = [System.IO.Path]::GetRelativePath($stage, $directory.FullName)
    $lines.Add(('  !insertmacro CheckFolder "$INSTDIR\{0}"' -f (Escape-NsisPath $relative)))
}
foreach ($file in $stageFiles) {
    $relative = [System.IO.Path]::GetRelativePath($stage, $file.FullName)
    $lines.Add(('  !insertmacro CheckDeleteAccess "$INSTDIR\{0}"' -f (Escape-NsisPath $relative)))
}
$lines.Add('!macroend')
$lines.Add('!macro UninstallPayload')
foreach ($file in $stageFiles) {
    $relative = [System.IO.Path]::GetRelativePath($stage, $file.FullName)
    if ($relative -eq 'DuckyTwister.exe') { continue }
    $lines.Add(('  Delete "$INSTDIR\{0}"' -f (Escape-NsisPath $relative)))
    $lines.Add(('  IfFileExists "$INSTDIR\{0}" uninstall_busy' -f (Escape-NsisPath $relative)))
}
$lines.Add('!macroend')
$lines.Add('!macro RemoveEmptyDirs')
foreach ($directory in $stageDirectories) {
    $relative = [System.IO.Path]::GetRelativePath($stage, $directory.FullName)
    $lines.Add(('  RMDir "$INSTDIR\{0}"' -f (Escape-NsisPath $relative)))
}
$lines.Add('!macroend')
[System.IO.File]::WriteAllLines($stageList, $lines, [System.Text.UTF8Encoding]::new($false))

New-Item -ItemType Directory -Path $artifact -Force | Out-Null
if ($NoInstaller) {
    Write-Host "已准备可运行文件和本地网页：$stage"
    return
}

$nsisCandidates = @(
    (Join-Path $client 'tools\nsis\makensis.exe'),
    (Join-Path $client 'tools\makensis.exe'),
    (Join-Path $env:LOCALAPPDATA 'electron-builder\Cache\nsis\nsis-3.0.4.1\makensis.exe'),
    (Join-Path $env:LOCALAPPDATA 'electron-builder\Cache\nsis\nsis-3.0.4.1\Bin\makensis.exe'),
    'C:\Program Files (x86)\NSIS\makensis.exe',
    'C:\Program Files\NSIS\makensis.exe'
)
$nsisCommand = Get-Command makensis.exe -ErrorAction SilentlyContinue
if ($nsisCommand) {
    $nsisPath = $nsisCommand.Source
} else {
    $nsisPath = $nsisCandidates | Where-Object { Test-Path -LiteralPath $_ } | Select-Object -First 1
}
if (-not $nsisPath) { throw '找不到 NSIS makensis.exe（PATH、windows/tools 或标准安装目录）。' }

$nsisArguments = @(
    "/DCLIENT=$client",
    "/DSTAGE=$stage",
    "/DFILELIST=$stageList",
    "/DARTIFACT=$artifact",
    (Join-Path $client 'installer.nsi')
)
& $nsisPath @nsisArguments
if ($LASTEXITCODE -ne 0) { throw 'NSIS 打包失败。' }

$installer = Join-Path $artifact 'Ducky Twister-0.1.0-windows-x64.exe'
if (-not (Test-Path -LiteralPath $installer)) { throw "NSIS 未生成安装包：$installer" }
$installerSize = [math]::Round((Get-Item -LiteralPath $installer).Length / 1MB, 2)
$portable = Join-Path $artifact 'Ducky Twister-0.1.0-windows-x64-portable.zip'
Compress-Archive -Path (Join-Path $stage '*') -DestinationPath $portable -CompressionLevel Optimal -Force
Write-Host "内测安装包：$installer ($installerSize MB)"
Write-Host "免安装包：$portable"
Write-Host '测试安装/卸载：.\verify-installer.ps1'
