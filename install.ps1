<#
.SYNOPSIS
  Offline installer / uninstaller for a DSH plugin.

.DESCRIPTION
  Copies this plugin folder into a DSH profile (Desktop client or an
  npx-launched web server profile), wires the profile manifest
  (dependencies["<name>"] = "link:plugins/<name>" and
  dsh.profile.bundles), backs the manifest up, and synchronizes
  node_modules with pnpm (junction fallback when pnpm is unavailable).

  The plugin identity is read from the package.json beside this script, so
  the same script is reused verbatim in every packaged plugin.

.PARAMETER Target
  auto (default) | desktop | web | both. auto = desktop profile when it
  exists, otherwise web.

.PARAMETER Profile
  Explicit profile name under <DSH home>\profiles (e.g. a custom profile).

.PARAMETER ProfilePath
  Explicit profile directory. Overrides -Profile and the target resolution;
  intended for testing and custom layouts. Only one profile can be handled.

.PARAMETER Uninstall
  Reverse the installation instead of performing it.

.PARAMETER NoPnpm
  Skip `pnpm install` and always create the node_modules junction.

.PARAMETER Restart
  Best effort: close and relaunch DSH Desktop when a Desktop profile was
  processed. Web servers are never killed automatically.

.EXITCODES
  0 success, 1 failure, 2 profile missing.
#>
[CmdletBinding()]
param(
  [ValidateSet('auto', 'desktop', 'web', 'both')]
  [string]$Target = 'auto',
  [string]$Profile = '',
  [string]$ProfilePath = '',
  [switch]$Uninstall,
  [switch]$NoPnpm,
  [switch]$Restart
)

$ErrorActionPreference = 'Stop'

# Chinese console output must survive cmd.exe / redirected stdout.
try {
  $script:Utf8NoBom = New-Object System.Text.UTF8Encoding($false)
  [Console]::OutputEncoding = $script:Utf8NoBom
  $OutputEncoding = $script:Utf8NoBom
} catch {
  # A host without a console still writes through [Console]::Out; leave it.
}

$script:PackageRoot = $PSScriptRoot
if ([string]::IsNullOrEmpty($script:PackageRoot)) {
  $script:PackageRoot = Split-Path -Parent $MyInvocation.MyCommand.Definition
}

# Files owned by the installer itself; never copied into a profile.
$script:InstallerFiles = @('install.ps1', 'install.cmd', 'uninstall.cmd', 'uninstall.ps1')
$script:PluginName = ''
$script:PluginVersion = 'unknown'

# --------------------------------------------------------------------------
# Output helpers
# --------------------------------------------------------------------------

function Write-Banner([string]$Mode, [string]$Name, [string]$Version) {
  Write-Host ''
  Write-Host '============================================================' -ForegroundColor Cyan
  Write-Host ("  DSH - {0} - {1} {2}" -f $Name, $Mode, $Version) -ForegroundColor Cyan
  Write-Host '============================================================' -ForegroundColor Cyan
}

function Write-Step([string]$Message) {
  Write-Host ''
  Write-Host ('==> ' + $Message) -ForegroundColor Cyan
}

function Write-Ok([string]$Message) {
  Write-Host ('  [OK] ' + $Message) -ForegroundColor Green
}

function Write-Warn([string]$Message) {
  Write-Host ('  [!!] ' + $Message) -ForegroundColor Yellow
}

function Write-Fail([string]$Message) {
  Write-Host ('  [XX] ' + $Message) -ForegroundColor Red
}

function Write-Info([string]$Message) {
  Write-Host ('       ' + $Message) -ForegroundColor Gray
}

# --------------------------------------------------------------------------
# JSON read / write (Windows PowerShell 5.1 has no 2-space pretty printer)
# --------------------------------------------------------------------------

function Read-JsonFile([string]$Path) {
  $text = [System.IO.File]::ReadAllText($Path, [System.Text.Encoding]::UTF8)
  return ($text | ConvertFrom-Json)
}

function Format-JsonString([string]$Value) {
  $builder = New-Object System.Text.StringBuilder
  [void]$builder.Append('"')
  foreach ($character in $Value.ToCharArray()) {
    $code = [int]$character
    if ($code -eq 34) { [void]$builder.Append('\"') }
    elseif ($code -eq 92) { [void]$builder.Append('\\') }
    elseif ($code -eq 8) { [void]$builder.Append('\b') }
    elseif ($code -eq 12) { [void]$builder.Append('\f') }
    elseif ($code -eq 10) { [void]$builder.Append('\n') }
    elseif ($code -eq 13) { [void]$builder.Append('\r') }
    elseif ($code -eq 9) { [void]$builder.Append('\t') }
    elseif ($code -lt 32) { [void]$builder.Append(('\u{0:x4}' -f $code)) }
    else { [void]$builder.Append($character) }
  }
  [void]$builder.Append('"')
  return $builder.ToString()
}

function ConvertTo-DshJsonNode($Value, [int]$Indent) {
  $pad = ' ' * $Indent
  $padInner = ' ' * ($Indent + 2)
  if ($null -eq $Value) { return 'null' }
  if ($Value -is [bool]) {
    if ($Value) { return 'true' }
    return 'false'
  }
  if ($Value -is [string]) { return (Format-JsonString $Value) }
  if ($Value -is [int] -or $Value -is [long] -or $Value -is [int16] -or $Value -is [byte] -or $Value -is [uint32] -or $Value -is [uint64]) {
    return [string]$Value
  }
  if ($Value -is [double] -or $Value -is [single]) {
    return ([double]$Value).ToString('R', [System.Globalization.CultureInfo]::InvariantCulture)
  }
  if ($Value -is [decimal]) {
    return ([decimal]$Value).ToString([System.Globalization.CultureInfo]::InvariantCulture)
  }
  if ($Value -is [System.Collections.IEnumerable]) {
    $items = @($Value)
    if ($items.Count -eq 0) { return '[]' }
    $lines = New-Object System.Collections.Generic.List[string]
    foreach ($item in $items) {
      $lines.Add($padInner + (ConvertTo-DshJsonNode $item ($Indent + 2)))
    }
    return "[`n" + ($lines -join ",`n") + "`n" + $pad + ']'
  }
  $properties = @($Value.PSObject.Properties)
  if ($properties.Count -eq 0) { return '{}' }
  $memberLines = New-Object System.Collections.Generic.List[string]
  foreach ($property in $properties) {
    $memberLines.Add($padInner + (Format-JsonString $property.Name) + ': ' + (ConvertTo-DshJsonNode $property.Value ($Indent + 2)))
  }
  return "{`n" + ($memberLines -join ",`n") + "`n" + $pad + '}'
}

function Write-JsonFile([string]$Path, $Value) {
  $text = ConvertTo-DshJsonNode $Value 0
  [System.IO.File]::WriteAllText($Path, $text + "`n", (New-Object System.Text.UTF8Encoding($false)))
}

function Get-JsonProperty($Object, [string]$Name) {
  if ($null -eq $Object) { return $null }
  $property = $Object.PSObject.Properties[$Name]
  if ($null -eq $property) { return $null }
  return $property.Value
}

function Set-JsonProperty($Object, [string]$Name, $Value) {
  $property = $Object.PSObject.Properties[$Name]
  if ($null -ne $property) {
    $property.Value = $Value
    return
  }
  $Object | Add-Member -MemberType NoteProperty -Name $Name -Value $Value
}

function Remove-JsonProperty($Object, [string]$Name) {
  if ($null -eq $Object) { return }
  $property = $Object.PSObject.Properties[$Name]
  if ($null -ne $property) { [void]$Object.PSObject.Properties.Remove($Name) }
}

# --------------------------------------------------------------------------
# Plugin identity and profile paths
# --------------------------------------------------------------------------

function Get-PluginIdentity {
  $manifestPath = Join-Path $script:PackageRoot 'package.json'
  if (-not (Test-Path -LiteralPath $manifestPath)) {
    throw "安装包不完整：缺少 $manifestPath"
  }
  $manifest = Read-JsonFile $manifestPath
  $name = [string](Get-JsonProperty $manifest 'name')
  if ([string]::IsNullOrWhiteSpace($name)) {
    throw "安装包不完整：$manifestPath 缺少 name 字段"
  }
  $version = [string](Get-JsonProperty $manifest 'version')
  if ([string]::IsNullOrWhiteSpace($version)) { $version = 'unknown' }
  return @{ Name = $name; Version = $version; Manifest = $manifest }
}

function Get-DshHome {
  if ($null -ne $env:DSH_HOME -and $env:DSH_HOME.Trim().Length -gt 0) {
    return $env:DSH_HOME.Trim()
  }
  if ([string]::IsNullOrEmpty($env:USERPROFILE)) {
    throw '无法解析 DSH home：%USERPROFILE% 未定义。'
  }
  return (Join-Path $env:USERPROFILE '.dsh')
}

function Get-ProfilesRoot {
  return (Join-Path (Get-DshHome) 'profiles')
}

function Get-ProfileDirByName([string]$Name) {
  return (Join-Path (Get-ProfilesRoot) $Name)
}

function Get-ProfileKind([string]$Directory) {
  $leaf = Split-Path -Leaf $Directory
  if ($leaf -ieq 'desktop') { return 'desktop' }
  if ($leaf -ieq 'web') { return 'web' }
  return 'custom'
}

function Test-ProfileInitialized([string]$Directory) {
  return (Test-Path -LiteralPath (Join-Path $Directory 'package.json'))
}

# --------------------------------------------------------------------------
# File-system helpers (links are deleted without following them)
# --------------------------------------------------------------------------

function Get-ReparseTarget([string]$Path) {
  if (-not (Test-Path -LiteralPath $Path)) { return $null }
  $item = Get-Item -LiteralPath $Path -Force
  if (-not ($item.Attributes -band [System.IO.FileAttributes]::ReparsePoint)) { return $null }
  return [string]$item.Target
}

function Remove-FsEntry([string]$Path) {
  if (-not (Test-Path -LiteralPath $Path)) { return }
  $item = Get-Item -LiteralPath $Path -Force
  if ($item.Attributes -band [System.IO.FileAttributes]::ReparsePoint) {
    # Delete the link itself; never recurse through a junction.
    if ($item.PSIsContainer) { [System.IO.Directory]::Delete($Path, $false) }
    else { [System.IO.File]::Delete($Path) }
    return
  }
  Remove-Item -LiteralPath $Path -Recurse -Force
}

function Test-PluginLink([string]$ProfileDir, [string]$PluginDir) {
  $linkPath = Join-Path (Join-Path $ProfileDir 'node_modules') $script:PluginName
  $target = Get-ReparseTarget $linkPath
  if ([string]::IsNullOrEmpty($target)) { return $false }
  $expected = (Resolve-Path -LiteralPath $PluginDir).Path.TrimEnd('\')
  return ($target.TrimEnd('\') -ieq $expected)
}

function Ensure-PluginLink([string]$ProfileDir, [string]$PluginDir) {
  $modulesDir = Join-Path $ProfileDir 'node_modules'
  if (-not (Test-Path -LiteralPath $modulesDir)) {
    New-Item -ItemType Directory -Path $modulesDir -Force | Out-Null
  }
  $linkPath = Join-Path $modulesDir $script:PluginName
  if (Test-Path -LiteralPath $linkPath) { Remove-FsEntry $linkPath }
  New-Item -ItemType Junction -Path $linkPath -Target $PluginDir | Out-Null
  return (Test-PluginLink $ProfileDir $PluginDir)
}

function Copy-PluginFiles([string]$ProfileDir) {
  $pluginsDir = Join-Path $ProfileDir 'plugins'
  if (-not (Test-Path -LiteralPath $pluginsDir)) {
    New-Item -ItemType Directory -Path $pluginsDir -Force | Out-Null
  }
  $destination = Join-Path $pluginsDir $script:PluginName
  if (Test-Path -LiteralPath $destination) { Remove-FsEntry $destination }
  New-Item -ItemType Directory -Path $destination -Force | Out-Null
  $items = @(Get-ChildItem -LiteralPath $script:PackageRoot -Force | Where-Object {
      ($script:InstallerFiles -notcontains $_.Name) -and ($_.Name -notlike '*.bak-dsh-plugin-*')
    })
  foreach ($item in $items) {
    if ($item.PSIsContainer) {
      Copy-Item -LiteralPath $item.FullName -Destination $destination -Recurse -Force
    } else {
      Copy-Item -LiteralPath $item.FullName -Destination $destination -Force
    }
  }
  if (-not (Test-Path -LiteralPath (Join-Path $destination 'package.json'))) {
    throw "复制插件文件失败：$destination\package.json 不存在"
  }
  return $destination
}

# --------------------------------------------------------------------------
# Manifest editing
# --------------------------------------------------------------------------

function Get-BundleList($Manifest) {
  $dsh = Get-JsonProperty $Manifest 'dsh'
  if ($null -eq $dsh) { return @() }
  $profile = Get-JsonProperty $dsh 'profile'
  if ($null -eq $profile) { return @() }
  $raw = Get-JsonProperty $profile 'bundles'
  if ($null -eq $raw) { return @() }
  return @($raw)
}

function Set-BundleList($Manifest, [string[]]$Bundles) {
  $dsh = Get-JsonProperty $Manifest 'dsh'
  if ($null -eq $dsh) {
    $dsh = New-Object PSObject
    Set-JsonProperty $Manifest 'dsh' $dsh
  }
  $profile = Get-JsonProperty $dsh 'profile'
  if ($null -eq $profile) {
    $profile = New-Object PSObject
    Set-JsonProperty $dsh 'profile' $profile
  }
  $list = @()
  foreach ($entry in $Bundles) { $list += $entry }
  Set-JsonProperty $profile 'bundles' $list
}

function Set-InstalledManifest([string]$ManifestPath) {
  $manifest = Read-JsonFile $ManifestPath
  $dependencies = Get-JsonProperty $manifest 'dependencies'
  if ($null -eq $dependencies) {
    $dependencies = New-Object PSObject
    Set-JsonProperty $manifest 'dependencies' $dependencies
  }
  Set-JsonProperty $dependencies $script:PluginName ('link:plugins/' + $script:PluginName)
  $bundles = @(Get-BundleList $manifest)
  $alreadyListed = $false
  foreach ($entry in $bundles) {
    if ([string]$entry -eq $script:PluginName) { $alreadyListed = $true }
  }
  if (-not $alreadyListed) {
    $bundles = @($bundles) + $script:PluginName
    Set-BundleList $manifest $bundles
  }
  Write-JsonFile $ManifestPath $manifest
}

function Set-UninstalledManifest([string]$ManifestPath) {
  $manifest = Read-JsonFile $ManifestPath
  $dependencies = Get-JsonProperty $manifest 'dependencies'
  if ($null -ne $dependencies) { Remove-JsonProperty $dependencies $script:PluginName }
  $bundles = @(Get-BundleList $manifest)
  $remaining = @()
  foreach ($entry in $bundles) {
    if ([string]$entry -ne $script:PluginName) { $remaining += $entry }
  }
  Set-BundleList $manifest $remaining
  Write-JsonFile $ManifestPath $manifest
}

function Test-InstalledManifest([string]$ManifestPath) {
  try {
    $manifest = Read-JsonFile $ManifestPath
    $dependencies = Get-JsonProperty $manifest 'dependencies'
    if ($null -eq $dependencies) { return $false }
    if ([string](Get-JsonProperty $dependencies $script:PluginName) -ne ('link:plugins/' + $script:PluginName)) { return $false }
    $bundles = @(Get-BundleList $manifest)
    return ($bundles -contains $script:PluginName)
  } catch {
    return $false
  }
}

function Test-RemovedManifest([string]$ManifestPath) {
  try {
    $manifest = Read-JsonFile $ManifestPath
    $dependencies = Get-JsonProperty $manifest 'dependencies'
    if ($null -ne $dependencies) {
      if ($null -ne (Get-JsonProperty $dependencies $script:PluginName)) { return $false }
    }
    $bundles = @(Get-BundleList $manifest)
    return (-not ($bundles -contains $script:PluginName))
  } catch {
    return $false
  }
}

# --------------------------------------------------------------------------
# pnpm / node_modules synchronization
# --------------------------------------------------------------------------

function Find-Tool([string]$Name) {
  foreach ($extension in @('.exe', '.cmd')) {
    $command = Get-Command ($Name + $extension) -ErrorAction SilentlyContinue
    if ($null -ne $command) { return $command.Source }
  }
  $command = Get-Command $Name -ErrorAction SilentlyContinue
  if ($null -ne $command) { return $command.Source }
  return $null
}

function Invoke-PnpmInstall([string]$ProfileDir) {
  $pnpm = Find-Tool 'pnpm'
  if ($null -eq $pnpm) {
    Write-Warn '未找到 pnpm，跳过依赖同步。'
    return $false
  }
  Write-Info ("运行 pnpm install --prefer-offline（目录：" + $ProfileDir + '）')
  $exitCode = 1
  Push-Location -LiteralPath $ProfileDir
  try {
    & $pnpm install --prefer-offline
    $exitCode = $LASTEXITCODE
  } finally {
    Pop-Location
  }
  if ($exitCode -ne 0) {
    Write-Warn ("pnpm install 失败（退出码 " + $exitCode + '），稍后回退到 junction。')
    return $false
  }
  Write-Ok 'pnpm install 完成'
  return $true
}

function Sync-PluginLink([string]$ProfileDir, [string]$PluginDir) {
  if ($NoPnpm) {
    Write-Info '指定了 -NoPnpm，跳过 pnpm install。'
  } else {
    [void](Invoke-PnpmInstall $ProfileDir)
  }
  if (Test-PluginLink $ProfileDir $PluginDir) {
    Write-Ok ('node_modules\' + $script:PluginName + ' -> plugins\' + $script:PluginName)
    return $true
  }
  Write-Warn 'node_modules 中没有正确的插件联接，创建 junction。'
  if (Ensure-PluginLink $ProfileDir $PluginDir) {
    Write-Ok ('已创建 junction：node_modules\' + $script:PluginName)
    return $true
  }
  Write-Fail '无法创建 node_modules 联接。'
  return $false
}

# --------------------------------------------------------------------------
# Profile install / uninstall
# --------------------------------------------------------------------------

function Install-IntoProfile([string]$ProfileDir, [string]$Kind) {
  Write-Step ('[' + $Kind + '] 安装到 ' + $ProfileDir)
  $manifestPath = Join-Path $ProfileDir 'package.json'
  if (-not (Test-Path -LiteralPath $manifestPath)) {
    Write-Fail 'profile 不存在：找不到 package.json。'
    return 'missing'
  }
  $backupPath = $manifestPath + '.bak-dsh-plugin-' + (Get-Date -Format 'yyyyMMdd-HHmmss')
  Copy-Item -LiteralPath $manifestPath -Destination $backupPath -Force
  Write-Info ('已备份 profile 清单：' + (Split-Path -Leaf $backupPath))

  $pluginDir = Copy-PluginFiles $ProfileDir
  Write-Ok ('插件文件已复制到 ' + $pluginDir)

  Set-InstalledManifest $manifestPath
  Write-Ok 'package.json 已更新（dependencies + dsh.profile.bundles）'

  if (-not (Sync-PluginLink $ProfileDir $pluginDir)) { return 'failed' }
  if (-not (Test-InstalledManifest $manifestPath)) {
    Write-Fail '安装校验失败：profile 清单中没有预期的依赖或 bundle 条目。'
    return 'failed'
  }
  Write-Ok '安装校验通过'
  return 'ok'
}

function Uninstall-FromProfile([string]$ProfileDir, [string]$Kind) {
  Write-Step ('[' + $Kind + '] 从 ' + $ProfileDir + ' 卸载')
  $manifestPath = Join-Path $ProfileDir 'package.json'
  if (-not (Test-Path -LiteralPath $manifestPath)) {
    Write-Warn 'profile 不存在，无需卸载。'
    return 'ok'
  }
  $backupPath = $manifestPath + '.bak-dsh-plugin-' + (Get-Date -Format 'yyyyMMdd-HHmmss')
  Copy-Item -LiteralPath $manifestPath -Destination $backupPath -Force
  Write-Info ('已备份 profile 清单：' + (Split-Path -Leaf $backupPath))

  Set-UninstalledManifest $manifestPath
  Write-Ok 'package.json 已更新（移除依赖与 bundle 条目）'

  $linkPath = Join-Path (Join-Path $ProfileDir 'node_modules') $script:PluginName
  if (Test-Path -LiteralPath $linkPath) {
    Remove-FsEntry $linkPath
    Write-Ok ('已移除 node_modules\' + $script:PluginName)
  }

  $pluginDir = Join-Path (Join-Path $ProfileDir 'plugins') $script:PluginName
  if (Test-Path -LiteralPath $pluginDir) {
    Remove-FsEntry $pluginDir
    Write-Ok ('已移除插件副本：plugins\' + $script:PluginName)
  }

  if ($NoPnpm) {
    Write-Info '指定了 -NoPnpm，跳过 pnpm install。'
  } else {
    [void](Invoke-PnpmInstall $ProfileDir)
  }

  if (-not (Test-RemovedManifest $manifestPath)) {
    Write-Fail '卸载校验失败：profile 清单中仍残留依赖或 bundle 条目。'
    return 'failed'
  }
  Write-Ok '卸载校验通过'
  return 'ok'
}

# --------------------------------------------------------------------------
# Web profile bootstrap (missing profile only)
# --------------------------------------------------------------------------

function Initialize-WebProfile {
  $profileDir = Get-ProfileDirByName 'web'
  Write-Step '未找到 web profile，尝试自动初始化'
  $linkSpec = 'link:' + $script:PackageRoot
  $dsh = Find-Tool 'dsh'
  $exitCode = 1
  if ($null -ne $dsh) {
    Write-Info ('运行：dsh plugin --profile web add ' + $linkSpec)
    try {
      & $dsh plugin --profile web add $linkSpec
      $exitCode = $LASTEXITCODE
    } catch {
      Write-Warn ('dsh 调用失败：' + $_.Exception.Message)
      $exitCode = 1
    }
  } else {
    $npx = Find-Tool 'npx'
    if ($null -eq $npx) {
      Write-Warn '未找到 dsh 或 npx，无法自动初始化 web profile。'
      return $false
    }
    Write-Info ('运行：npx --yes @deepseek-ai/dsh plugin --profile web add ' + $linkSpec + '（需要网络）')
    try {
      & $npx --yes '@deepseek-ai/dsh' plugin --profile web add $linkSpec
      $exitCode = $LASTEXITCODE
    } catch {
      Write-Warn ('npx 调用失败：' + $_.Exception.Message)
      $exitCode = 1
    }
  }
  if ($exitCode -ne 0) {
    Write-Warn ('初始化命令退出码 ' + $exitCode)
  }
  if (Test-ProfileInitialized $profileDir) {
    Write-Ok ('已初始化 web profile：' + $profileDir)
    return $true
  }
  Write-Warn 'web profile 仍未生成。'
  return $false
}

# --------------------------------------------------------------------------
# Restart guidance / best-effort Desktop relaunch
# --------------------------------------------------------------------------

function Write-RestartGuidance([string[]]$Kinds) {
  Write-Step '重启后生效'
  if (($Kinds -contains 'desktop') -or ($Kinds -contains 'custom')) {
    Write-Info 'DSH Desktop：请完全退出客户端（包括托盘进程）后重新打开。'
  }
  if ($Kinds -contains 'web') {
    Write-Info 'Web 服务器：请先停止当前的 npx @deepseek-ai/dsh web 进程（Ctrl+C），再重新运行 npx @deepseek-ai/dsh web。'
  }
}

function Invoke-DshDesktopRestart {
  $candidates = @(Get-Process -ErrorAction SilentlyContinue | Where-Object {
      ($_.ProcessName -match 'DeepSeek|Harness') -and ($_.MainWindowHandle -ne 0)
    })
  if ($candidates.Count -eq 0) {
    Write-Warn '未发现正在运行的 DSH Desktop，跳过自动重启。'
    return
  }
  $process = $candidates[0]
  $executable = $null
  try { $executable = $process.Path } catch { $executable = $null }
  if ([string]::IsNullOrEmpty($executable)) {
    Write-Warn '无法读取 DSH Desktop 可执行文件路径，请手工重启。'
    return
  }
  Write-Info ('正在关闭 DSH Desktop（PID ' + $process.Id + '）...')
  $closed = $false
  try { $closed = $process.CloseMainWindow() } catch { $closed = $false }
  if (-not $closed) {
    Write-Warn '无法自动关闭 DSH Desktop，请手工重启。'
    return
  }
  [void]$process.WaitForExit(20000)
  Start-Sleep -Milliseconds 500
  Write-Info ('重新启动：' + $executable)
  Start-Process -FilePath $executable | Out-Null
}

# --------------------------------------------------------------------------
# Target resolution
# --------------------------------------------------------------------------

$script:TargetEntries = @()
$script:MissingEntries = @()

function Add-TargetEntry([string]$Kind, [string]$Directory) {
  $script:TargetEntries += @{ Kind = $Kind; Dir = $Directory }
}

function Add-MissingEntry([string]$Kind, [string]$Directory, [string]$Reason) {
  $script:MissingEntries += @{ Kind = $Kind; Dir = $Directory; Reason = $Reason }
}

function Get-MissingGuidance([hashtable]$Entry) {
  $lines = @()
  $lines += ('未找到 ' + $Entry.Kind + ' profile：' + $Entry.Dir)
  if ($Entry.Kind -eq 'desktop') {
    $lines += 'DSH Desktop 首次启动时才会生成 desktop profile。'
    $lines += '请先打开一次 DSH Desktop 客户端，再重新运行本安装脚本。'
  } elseif ($Entry.Kind -eq 'web') {
    if ($Entry.Reason -ne '') { $lines += $Entry.Reason }
    $lines += '请先运行一次 npx @deepseek-ai/dsh web（或打开 DSH Desktop 生成 profile），再重新运行本安装脚本。'
  } else {
    $lines += '请检查 -Profile / -ProfilePath 指向的 profile 是否已初始化（目录内应有 package.json）。'
  }
  return $lines
}

function Resolve-AutoEntry([string]$DesktopDir, [string]$WebDir) {
  if (Test-ProfileInitialized $DesktopDir) {
    Add-TargetEntry 'desktop' $DesktopDir
    Write-Info ('Target auto -> desktop（' + $DesktopDir + '）')
    return
  }
  if (Test-ProfileInitialized $WebDir) {
    Add-TargetEntry 'web' $WebDir
    Write-Info ('Target auto -> web（' + $WebDir + '）')
    return
  }
  Write-Warn '未找到 desktop 或 web profile。'
  Add-MissingEntry 'desktop' $DesktopDir ''
  Add-MissingEntry 'web' $WebDir ''
}

function Resolve-SingleKind([string]$Kind, [string]$Directory) {
  $exists = Test-ProfileInitialized $Directory
  if (-not $exists -and (-not $Uninstall) -and ($Kind -eq 'web')) {
    [void](Initialize-WebProfile)
    $exists = Test-ProfileInitialized $Directory
    if ($exists) {
      Add-TargetEntry $Kind $Directory
      return
    }
    Add-MissingEntry $Kind $Directory '已尝试通过 dsh / npx 自动初始化，但未成功。'
    return
  }
  if ($exists) {
    Add-TargetEntry $Kind $Directory
    return
  }
  if ($Uninstall) {
    Add-MissingEntry $Kind $Directory ''
    return
  }
  Add-MissingEntry $Kind $Directory ''
}

function Resolve-Targets {
  if ($ProfilePath -ne '') {
    if ($Profile -ne '') { throw '不能同时指定 -ProfilePath 与 -Profile。' }
    if ($Target -eq 'both') { throw '-ProfilePath 只能处理单个 profile，不能与 -Target both 一起使用。' }
    $resolvedPath = $null
    if (Test-Path -LiteralPath $ProfilePath) {
      $resolvedPath = (Resolve-Path -LiteralPath $ProfilePath).Path
    }
    if ($null -eq $resolvedPath) {
      $kind = if ($Target -eq 'auto') { 'custom' } else { $Target }
      Add-MissingEntry $kind ([System.IO.Path]::GetFullPath($ProfilePath)) ''
      return
    }
    $kind = if ($Target -eq 'auto') { Get-ProfileKind $resolvedPath } else { $Target }
    if (Test-ProfileInitialized $resolvedPath) {
      Add-TargetEntry $kind $resolvedPath
    } else {
      Add-MissingEntry $kind $resolvedPath ''
    }
    return
  }

  if ($Profile -ne '') {
    if ($Target -eq 'both') { throw '不能同时指定 -Target both 与 -Profile。' }
    $directory = Get-ProfileDirByName $Profile
    Resolve-SingleKind (Get-ProfileKind $directory) $directory
    return
  }

  $desktopDir = Get-ProfileDirByName 'desktop'
  $webDir = Get-ProfileDirByName 'web'
  if ($Target -eq 'auto') {
    Resolve-AutoEntry $desktopDir $webDir
    return
  }
  if ($Target -eq 'both') {
    Resolve-SingleKind 'desktop' $desktopDir
    Resolve-SingleKind 'web' $webDir
    return
  }
  if ($Target -eq 'desktop') { Resolve-SingleKind 'desktop' $desktopDir; return }
  Resolve-SingleKind 'web' $webDir
}

# --------------------------------------------------------------------------
# Main
# --------------------------------------------------------------------------

$exitCode = 0
try {
  $identity = Get-PluginIdentity
  $script:PluginName = $identity.Name
  $script:PluginVersion = $identity.Version
  $mode = if ($Uninstall) { 'uninstall' } else { 'install' }
  Write-Banner $mode $script:PluginName $script:PluginVersion
  Write-Info ('DSH home：' + (Get-DshHome))
  Write-Info ('Target：' + $Target)
  if ($Profile -ne '') { Write-Info ('Profile：' + $Profile) }
  if ($ProfilePath -ne '') { Write-Info ('ProfilePath：' + $ProfilePath) }

  Resolve-Targets

  $failureCount = 0
  $processedKinds = @()
  foreach ($entry in $script:MissingEntries) {
    Write-Step ('[' + $entry.Kind + '] 缺少 profile')
    foreach ($line in (Get-MissingGuidance $entry)) { Write-Warn $line }
  }
  foreach ($entry in $script:TargetEntries) {
    try {
      $result = if ($Uninstall) {
        Uninstall-FromProfile $entry.Dir $entry.Kind
      } else {
        Install-IntoProfile $entry.Dir $entry.Kind
      }
    } catch {
      Write-Fail ('处理失败：' + $_.Exception.Message)
      if ($_.ScriptStackTrace) { Write-Info $_.ScriptStackTrace }
      $result = 'failed'
    }
    if ($result -eq 'ok') { $processedKinds += $entry.Kind }
    if ($result -eq 'failed') { $failureCount++ }
  }

  if (($script:TargetEntries.Count -gt 0) -and ($failureCount -eq 0)) {
    Write-RestartGuidance $processedKinds
  }

  if ($Restart -and ($failureCount -eq 0) -and ($script:MissingEntries.Count -eq 0)) {
    Write-Step '自动重启'
    if (($processedKinds -contains 'desktop') -or ($processedKinds -contains 'custom')) {
      Invoke-DshDesktopRestart
    } else {
      Write-Info 'web 服务器不会被自动停止，请按上面的提示手工重启。'
    }
  }

  Write-Host ''
  if ($failureCount -gt 0) {
    Write-Fail ("{0} 失败：{1} 个 profile 处理出错。" -f $script:PluginName, $failureCount)
    $exitCode = 1
  } elseif ($script:MissingEntries.Count -gt 0) {
    Write-Warn ('{0} 未完成：{1} 个 profile 缺失。' -f $script:PluginName, $script:MissingEntries.Count)
    $exitCode = 2
  } else {
    Write-Ok ("{0} {1}完成。" -f $script:PluginName, $mode)
    $exitCode = 0
  }
} catch {
  Write-Fail ('发生错误：' + $_.Exception.Message)
  if ($_.ScriptStackTrace) { Write-Info $_.ScriptStackTrace }
  $exitCode = 1
}

exit $exitCode
