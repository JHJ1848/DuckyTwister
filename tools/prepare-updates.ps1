# Offline staging only. A completed folder never becomes a live channel by itself.
[CmdletBinding()]
param(
    [Parameter(Mandatory)][string] $Destination,
    [Parameter(Mandatory)][ValidatePattern('^[a-fA-F0-9]{64}$')][string] $WindowsSignerSha256
)
$ErrorActionPreference = 'Stop'
$root = [IO.Path]::GetFullPath((Join-Path $PSScriptRoot '..'))
$release = Get-Content -LiteralPath (Join-Path $root 'release.json') -Raw -Encoding utf8 | ConvertFrom-Json
$version = $release.version
$track = $release.track
$code = $release.build
$metadata = Get-Item -LiteralPath (Join-Path $root 'dist/build.json')
$build = Get-Content -LiteralPath $metadata.FullName -Raw -Encoding utf8 | ConvertFrom-Json
if ($version -cne (Get-Content -LiteralPath (Join-Path $root 'package.json') -Raw | ConvertFrom-Json).version -or
    $build.channel -cne 'release' -or $build.version -cne $version -or $build.build -ne $code -or
    $build.track -cne $track -or $track -cnotin @('stable','beta','dev') -or $build.origin -cnotmatch '^https://' -or
    $code -isnot [long] -or $code -lt 1 -or $code -gt 65535) {
    throw '必须使用与 release.json 一致的 release 渠道构建，不能分发审样包。'
}
if ($release.notes -isnot [array] -or $release.notes.Count -lt 1 -or $release.notes.Count -gt 20) { throw '请提供 1 至 20 条更新说明。' }
foreach ($line in $release.notes) {
    if ($line -isnot [string] -or -not $line.Trim() -or $line.Length -gt 220 -or $line -match '[\p{Cc}\p{Cf}]') { throw '更新说明格式无效。' }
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
$program = Join-Path $root 'clients/windows/out/stage/DuckyTwister.exe'
$helper = Join-Path $root 'clients/windows/out/helper/Deployment.exe'
$hashes = @{}
foreach ($file in @($windows,$program,$helper,$android)) {
    $item = Get-Item -LiteralPath $file
    if ($item.LinkType -or $item.Length -le 0 -or $item.Length -gt 256MB -or $item.LastWriteTimeUtc -lt $metadata.LastWriteTimeUtc) {
        throw '请使用当前构建重新打包，且不要使用链接文件。'
    }
    $hashes[$file] = (Get-FileHash -LiteralPath $file -Algorithm SHA256).Hash
    if ($file -eq $android) { continue }
    $signature = Get-AuthenticodeSignature -LiteralPath $file
    if ($signature.Status -ne 'Valid' -or -not $signature.SignerCertificate -or
        $signature.SignerCertificate.GetCertHashString([Security.Cryptography.HashAlgorithmName]::SHA256) -ne $WindowsSignerSha256) {
        throw 'Windows 文件签名无效，或与批准的发布证书不符。'
    }
}
$info = [Diagnostics.FileVersionInfo]::GetVersionInfo($windows)
if ("$($info.FileMajorPart).$($info.FileMinorPart).$($info.FileBuildPart).$($info.FilePrivatePart)" -cne "$version.$code") {
    throw 'Windows 安装包四段版本不符。'
}
$stagedInfo = Join-Path $root 'clients/windows/out/stage/site/build.json'
if ((Get-FileHash -LiteralPath $stagedInfo).Hash -ne (Get-FileHash -LiteralPath $metadata.FullName).Hash) {
    throw 'Windows 内置渠道与网页构建不一致。'
}
Push-Location -LiteralPath $root
try {
    & python -X utf8 clients/android/build.py --preflight
    if ($LASTEXITCODE -ne 0) { throw 'Android 包的原位升级、资源或签名预检未通过。' }
} finally { Pop-Location }
$folder = $target + '.partial-' + [Guid]::NewGuid().ToString('N')
New-Item -ItemType Directory -Path $folder -ErrorAction Stop | Out-Null
$manifest = [ordered]@{ schema = 2; track = $track; build = $code; packages = [ordered]@{} }
foreach ($entry in @(@('windows',$windows,'exe'),@('android',$android,'apk'))) {
    $file = Join-Path $folder ("DuckyTwister-$track-$version.$code." + $entry[2])
    [IO.File]::Copy($entry[1], $file, $false)
    $hash = (Get-FileHash -LiteralPath $file -Algorithm SHA256).Hash
    if ($hash -ne $hashes[$entry[1]]) { throw '验证后文件发生变化，停止生成清单。' }
    $manifest.packages[$entry[0]] = [ordered]@{
        version = $version; build = $code; track = $track; notes = $release.notes
        size = (Get-Item -LiteralPath $file).Length; sha256 = $hash.ToLowerInvariant()
    }
}
$json = ConvertTo-Json -InputObject $manifest -Depth 6
[IO.File]::WriteAllText((Join-Path $folder 'bundle.json'), $json, [Text.UTF8Encoding]::new($false))
[IO.Directory]::Move($folder,$target)
$bundleDigest = (Get-FileHash -LiteralPath (Join-Path $target 'bundle.json')).Hash.ToLowerInvariant()
Write-Output "已验证 $version ($code) $track。未上传、未分发。"
Write-Output "bundle.json SHA-256  $bundleDigest"
