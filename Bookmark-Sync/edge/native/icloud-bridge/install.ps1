$ErrorActionPreference = 'Stop'

Write-Host 'LuQi Bookmark Sync - iCloud Drive Bridge installer' -ForegroundColor Cyan
$extensionId = Read-Host '请输入 Edge 扩展 ID（edge://extensions 中复制）'
if ($extensionId -notmatch '^[a-p]{32}$') { throw '扩展 ID 格式不正确，应为 32 位 a-p 字符。' }

$node = (Get-Command node -ErrorAction SilentlyContinue).Source
if (-not $node) { throw '未找到 Node.js。请先安装 Node.js 20 或更高版本。' }

$icloudDirectory = Read-Host '请输入 iCloud Drive 中用于保存书签的文件夹完整路径'
if ([string]::IsNullOrWhiteSpace($icloudDirectory)) { throw '必须填写 iCloud Drive 文件夹路径。' }
if (-not (Test-Path -LiteralPath $icloudDirectory -PathType Container)) {
  New-Item -ItemType Directory -Path $icloudDirectory -Force | Out-Null
}

$installRoot = Join-Path $env:LOCALAPPDATA 'LuQiBookmarkSync\ICloudBridge'
New-Item -ItemType Directory -Path $installRoot -Force | Out-Null
Copy-Item (Join-Path $PSScriptRoot 'host.mjs') (Join-Path $installRoot 'host.mjs') -Force
$configJson = @{ icloudDirectory = (Resolve-Path -LiteralPath $icloudDirectory).Path } | ConvertTo-Json
[System.IO.File]::WriteAllText((Join-Path $installRoot 'config.json'), $configJson, [System.Text.UTF8Encoding]::new($false))

$manifest = @{
  name = 'com.luqi.bookmarksync.icloud'
  description = 'LuQi Bookmark Sync iCloud Drive bridge'
  path = $node
  type = 'stdio'
  args = @((Join-Path $installRoot 'host.mjs'))
  allowed_origins = @("chrome-extension://$extensionId/")
}
$manifestPath = Join-Path $installRoot 'com.luqi.bookmarksync.icloud.json'
$manifestJson = $manifest | ConvertTo-Json -Depth 5
[System.IO.File]::WriteAllText($manifestPath, $manifestJson, [System.Text.UTF8Encoding]::new($false))

$registryPath = 'HKCU:\Software\Microsoft\Edge\NativeMessagingHosts\com.luqi.bookmarksync.icloud'
New-Item -Path $registryPath -Force | Out-Null
Set-Item -Path $registryPath -Value $manifestPath

Write-Host ''
Write-Host '安装完成。请重启 Edge，然后在扩展设置中启用 iCloud Drive。' -ForegroundColor Green
Write-Host "Bridge: $installRoot"
Write-Host "iCloud folder: $icloudDirectory"
