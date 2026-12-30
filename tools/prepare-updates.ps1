# Build the read-only download directory; publishing is a separate operator action.
[CmdletBinding()]
param(
    [Parameter(Mandatory = $true)][string] $Destination
)
$ErrorActionPreference = 'Stop'
$root = [IO.Path]::GetFullPath((Join-Path $PSScriptRoot '..'))
$build = Get-Content -LiteralPath (Join-Path $root 'dist/build.json') -Raw | ConvertFrom-Json
$version = (Get-Content -LiteralPath (Join-Path $root 'package.json') -Raw | ConvertFrom-Json).version
if ($build.channel -ne 'release' -or $build.version -ne $version -or $build.origin -notmatch '^https://') {
    throw '需要同版本的正式渠道构建。审样包不能放入更新服务。'
}
if (-not [IO.Path]::IsPathFullyQualified($Destination) -or (Test-Path -LiteralPath $Destination)) {
    throw '请指定一个尚未创建的绝对路径。'
}
$target = [IO.Path]::GetFullPath($Destination)
$relative = [IO.Path]::GetRelativePath($root, $target)
if (-not $relative.StartsWith('..' + [IO.Path]::DirectorySeparatorChar) -and -not [IO.Path]::IsPathFullyQualified($relative)) {
    throw '正式更新目录应在源码目录之外。'
}
$windows = Join-Path $root "artifacts/windows/Ducky Twister-$version-windows-x64.exe"
$android = Join-Path $root "artifacts/android/Ducky Twister-$version-preview.apk"
$signature = Get-AuthenticodeSignature -LiteralPath $windows
if ($signature.Status -ne 'Valid' -or -not $signature.SignerCertificate) {
    throw 'Windows 安装程序的 Authenticode 签名无效。'
}
if ([Diagnostics.FileVersionInfo]::GetVersionInfo($windows).FileVersion -ne "$version.0") {
    throw 'Windows 安装包版本不符。'
}
if ((Get-Item -LiteralPath $windows).LastWriteTimeUtc -lt (Get-Item -LiteralPath (Join-Path $root 'dist/build.json')).LastWriteTimeUtc) {
    throw '请先根据当前正式构建重新打包。'
}
Push-Location -LiteralPath $root
try {
    & python -X utf8 clients/android/build.py --preflight
    if ($LASTEXITCODE -ne 0) { throw 'Android 包的升级和签名预检未通过。' }
} finally {
    Pop-Location
}
New-Item -ItemType Directory -Path $target -ErrorAction Stop | Out-Null
$manifest = [ordered]@{}
foreach ($entry in @(@('windows',$windows,'exe'),@('android',$android,'apk'))) {
    $file = Join-Path $target ("DuckyTwister-" + $version + '.' + $entry[2])
    [IO.File]::Copy($entry[1], $file, $false)
    $hash = (Get-FileHash -LiteralPath $file -Algorithm SHA256).Hash
    if ($hash -ne (Get-FileHash -LiteralPath $entry[1] -Algorithm SHA256).Hash) { throw '更新包校验失败。' }
    $manifest[$entry[0]] = [ordered]@{ version = $version; size = (Get-Item -LiteralPath $file).Length; sha256 = $hash.ToLowerInvariant() }
}
$json = ConvertTo-Json -InputObject $manifest -Depth 4
[IO.File]::WriteAllText((Join-Path $target 'latest.json'), $json, [Text.UTF8Encoding]::new($false))
Write-Output '正式更新目录已准备好，尚未上传。'
