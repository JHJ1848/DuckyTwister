param(
    [switch]$NoInstaller,
    [switch]$AllowMissingSite,
    [switch]$NativeOnly,
    [switch]$Isolated,
    [string]$SigningScript
)

$ErrorActionPreference = 'Stop'
$client = (Get-Item -LiteralPath $PSScriptRoot).FullName.TrimEnd('\')
$duckytwister = (Resolve-Path -LiteralPath (Join-Path $client '..\..')).Path.TrimEnd('\')
$site = Join-Path $duckytwister 'dist'
$release = Get-Content (Join-Path $duckytwister 'release.json') -Raw | ConvertFrom-Json
if ($release.version -cne '0.6.0' -or $release.build -isnot [long] -or $release.build -lt 106 -or $release.build -gt 65535 -or
    $release.track -cnotin @('beta','stable','dev')) { throw 'release.json 版本、渠道或构建号异常。' }
$fileVersion = "$($release.version).$($release.build)"
$out = Join-Path $client $(if ($Isolated) { 'out\isolated' } else { 'out' })
$publish = Join-Path $out 'publish'
$stage = Join-Path $out 'stage'
$helper = Join-Path $out 'helper'
$build = Join-Path $out 'build'
$artifact = if ($Isolated) { Join-Path $out 'windows' } else { Join-Path $duckytwister 'artifacts\windows' }

function Invoke-PrivateSigner([string]$Target) {
    if (-not $SigningScript) { return }
    $script = (Get-Item -LiteralPath $SigningScript).FullName
    if ($script.StartsWith($duckytwister + '\', [StringComparison]::OrdinalIgnoreCase) -or
        [IO.Path]::GetExtension($script) -ne '.ps1') {
        throw '签名脚本必须是仓库外的私有 PowerShell 脚本。'
    }
    & $script $Target
    if ((Get-AuthenticodeSignature -LiteralPath $Target).Status -ne 'Valid') {
        throw "Authenticode 校验未通过：$Target"
    }
}

function Assert-Site([string]$Path) {
    foreach ($entry in Get-ChildItem -LiteralPath $Path -Recurse -Force) {
        $name = [IO.Path]::GetRelativePath($Path, $entry.FullName)
        if ($entry.LinkType -or $name -match '(^|\\)(\.|private(\\|$)|data(\\|$)|mailbox(\\|$))') {
            throw "拒绝打包隐藏、私有或重定向路径：$name"
        }
        if (-not $entry.PSIsContainer -and $name -cnotin @('build.json','update-public.json') -and
            $entry.Extension -notin @('.js','.css','.html','.webmanifest','.webp','.svg','.png','.txt','.woff2','.jpg','.avif','.gif','.mp3','.wav','.ico')) {
            throw "拒绝打包未知网页文件：$name"
        }
    }
    $metadata = Join-Path $Path 'build.json'
    if (-not (Test-Path -LiteralPath $metadata -PathType Leaf)) {
        if ($Isolated) { Write-Warning '仅隔离回归允许缺少 build.json 的历史前端。'; return }
        throw '请先构建 0.6.0 的 dist/build.json。'
    }
    $json = Get-Content -LiteralPath $metadata -Raw
    $info = $json | ConvertFrom-Json -AsHashtable
    if ($info.version -cne '0.6.0' -or $info.channel -cnotin @('preview', 'candidate', 'release') -or
        $info.origin -isnot [string] -or $info.Count -ne 5 -or $info.build -isnot [long] -or $info.build -ne $release.build -or $info.track -cne $release.track -or
        $json.Trim() -cne (ConvertTo-Json -InputObject $info -Compress)) {
        throw 'dist/build.json 的版本或字段不符合要求。'
    }
    if ($info.channel -in @('candidate', 'release')) {
        $uri = [Uri]$info.origin
        if ($uri.Scheme -ne 'https' -or $uri.HostNameType -ne 'Dns' -or $uri.Host -notlike '*.*' -or
            $uri.UserInfo -or $info.origin -cnotin @($uri.GetLeftPart([UriPartial]::Authority), ($uri.GetLeftPart([UriPartial]::Authority) + '/ducky')) -or
            $uri.Host -match '(^|\.)(localhost|local|internal|invalid|test|example|example\.(org|net|com))$') {
            throw '正式通道只允许公开的 HTTPS 域名。'
        }
        if ($info.channel -eq 'release' -and -not $SigningScript) { throw '正式通道需要仓库外的私有签名脚本 -SigningScript。' }
    } elseif ($info.origin -cne '') { throw '内测通道不应携带上线地址。' }
}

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

if (-not $NativeOnly -and -not (Test-Path -LiteralPath (Join-Path $site 'index.html'))) {
    if (-not $AllowMissingSite) { throw "找不到 $site\index.html。前端 dist 就绪后再打内测包。" }
    Write-Warning '尚无 duckytwister/dist/index.html；仅编译原生壳，不会生成可安装包。'
}

Remove-OwnedBuildDirectory $publish
dotnet restore (Join-Path $client 'DuckyTwister.Windows.csproj') -r win-x64 -p:NuGetAudit=false --artifacts-path $build
if ($LASTEXITCODE -ne 0) { throw 'dotnet restore 失败。' }
$manifestArguments = @()
if (-not $NativeOnly -and (Test-Path -LiteralPath (Join-Path $site 'build.json'))) {
    Assert-Site $site
    $manifestArguments += "-p:PublicBuildManifest=$(Join-Path $site 'build.json')"
    $updateKey = Join-Path $site 'update-public.json'
    if (Test-Path -LiteralPath $updateKey -PathType Leaf) {
        $manifestArguments += "-p:PublicUpdateKey=$updateKey"
    }
}
$publishArguments = @(
    'publish',
    (Join-Path $client 'DuckyTwister.Windows.csproj'),
    '-c', 'Release',
    '-r', 'win-x64',
    '--no-restore', '--artifacts-path', $build,
    "-p:FileVersion=$fileVersion",
    "-p:AssemblyVersion=$fileVersion",
    '-p:DebugType=none',
    '-p:DebugSymbols=false',
    '-p:GenerateDocumentationFile=false',
    '-p:PublishDocumentationFile=false',
    '-o', $publish
)
& dotnet @publishArguments @manifestArguments
if ($LASTEXITCODE -ne 0) { throw 'dotnet publish 失败。' }

if ($NativeOnly) {
    Write-Host "已仅编译 Windows 原生壳：$publish"
    return
}

if (-not (Test-Path -LiteralPath (Join-Path $site 'index.html'))) { return }

Assert-Site $site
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
$assets = Get-Content -LiteralPath (Join-Path $build 'obj\DuckyTwister.Windows\project.assets.json') -Raw | ConvertFrom-Json -AsHashtable
$webViewPackage = @($assets.libraries.Keys | Where-Object { $_ -like 'Microsoft.Web.WebView2/*' })
if ($webViewPackage.Count -ne 1) { throw '无法定位 WebView2 依赖。' }
$packageDir = $assets.packageFolders.Keys | ForEach-Object {
    Join-Path $_ $assets.libraries[$webViewPackage[0]].path
} | Where-Object { Test-Path -LiteralPath (Join-Path $_ 'LICENSE.txt') } | Select-Object -First 1
if (-not $packageDir) { throw '缺少 WebView2 许可文本。' }
$notices = @($webViewPackage[0], (Get-Content -LiteralPath (Join-Path $packageDir 'LICENSE.txt') -Raw),
    (Get-Content -LiteralPath (Join-Path $packageDir 'NOTICE.txt') -Raw))
Set-Content -LiteralPath (Join-Path $stage 'WebView2-NOTICES.txt') -Encoding utf8 -Value $notices

Invoke-PrivateSigner (Join-Path $stage 'DuckyTwister.exe')
if ($NoInstaller) {
    Write-Host "已准备可运行文件和本地网页：$stage"
    return
}

Remove-OwnedBuildDirectory $helper
dotnet publish (Join-Path $client 'Setup\Deployment.csproj') -c Release --artifacts-path $build -o $helper -p:NuGetAudit=false
if ($LASTEXITCODE -ne 0) { throw '安装辅助程序编译失败。' }
Invoke-PrivateSigner (Join-Path $helper 'Deployment.exe')
New-Item -ItemType Directory -Path $artifact -Force | Out-Null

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

$installerName = 'Ducky Twister-0.6.0-windows-x64.exe'
$nsisArguments = @(
    '/INPUTCHARSET', 'UTF8',
    "/DCLIENT=$client",
    "/DBUILD=$($release.build)",
    "/DTRACK=$($release.track)",
    "/DSTAGE=$stage",
    "/DHELPER=$helper",
    "/DARTIFACT=$artifact"
)
$nsisArguments += (Join-Path $client 'installer.nsi')
& $nsisPath @nsisArguments
if ($LASTEXITCODE -ne 0) { throw 'NSIS 打包失败。' }

$installer = Join-Path $artifact $installerName
if (-not (Test-Path -LiteralPath $installer)) { throw "NSIS 未生成安装包：$installer" }
Invoke-PrivateSigner $installer
if ($SigningScript) {
    $main = Get-AuthenticodeSignature -LiteralPath (Join-Path $stage 'DuckyTwister.exe')
    $setup = Get-AuthenticodeSignature -LiteralPath $installer
    if ($main.SignerCertificate.Thumbprint -ne $setup.SignerCertificate.Thumbprint) { throw '应用与安装器签名不一致。' }
}
if (-not $SigningScript) { Write-Warning '未指定私有签名脚本，本次生成未签名内测包。' }
$installerSize = [math]::Round((Get-Item -LiteralPath $installer).Length / 1MB, 2)
$portable = Join-Path $artifact 'Ducky Twister-0.6.0-windows-x64-portable.zip'
Compress-Archive -Path (Join-Path $stage '*') -DestinationPath $portable -CompressionLevel Optimal -Force
Write-Host "内测安装包：$installer ($installerSize MB)"
Write-Host "免安装包：$portable"
Write-Host '测试安装/卸载：.\verify-installer.ps1'
