[CmdletBinding()]
param(
  [Parameter(Mandatory = $true)]
  [string]$SourceAimem,

  [string]$InstallDir = 'C:\tools\aimem',
  [string]$CodexHome = (Join-Path $env:USERPROFILE '.codex'),
  [string]$MemoryRoot = (Join-Path $env:USERPROFILE '.aimem'),
  [string]$UserName = $env:USERNAME,
  [string]$TeamFolder = '',
  [ValidateSet('codex', 'claude', 'both')]
  [string]$Client = 'codex',
  [string]$ClaudeHome = $(if ($env:CLAUDE_CONFIG_DIR) { $env:CLAUDE_CONFIG_DIR } else { Join-Path $env:USERPROFILE '.claude' }),
  # Where the viewer shortcut goes (the Desktop, also when OneDrive moved it). Empty skips the shortcut.
  [string]$ShortcutDir = [Environment]::GetFolderPath('Desktop'),
  [switch]$Apply
)

Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'

if (-not $Apply) { throw 'Pass -Apply to install aimem.' }

function Write-Utf8NoBom {
  param([string]$Path, [string]$Content)
  $parent = Split-Path -Parent $Path
  if ($parent) { [System.IO.Directory]::CreateDirectory($parent) | Out-Null }
  [System.IO.File]::WriteAllText($Path, $Content, [System.Text.UTF8Encoding]::new($false))
}

function Backup-IfExists {
  param([string]$Path, [string]$Stamp)
  if (Test-Path -LiteralPath $Path) {
    Copy-Item -LiteralPath $Path -Destination ($Path + '.aimem-backup-' + $Stamp) -Force
  }
}

# Remove only aimem hooks; an entry that also holds other hooks keeps them, an entry left with no hooks is dropped.
function Remove-AimemHookEntries {
  param([object[]]$Entries, [string]$Needle)
  $kept = @()
  foreach ($entry in @($Entries)) {
    if ($null -eq $entry -or $null -eq $entry.PSObject.Properties['hooks']) { $kept += $entry; continue }
    $all = @($entry.hooks)
    $others = @($all | Where-Object {
      -not ($null -ne $_ -and $null -ne $_.PSObject.Properties['command'] -and [string]$_.command -like ('*aimem.mjs*' + $Needle + '*'))
    })
    if ($others.Count -eq $all.Count) { $kept += $entry }
    elseif ($others.Count -gt 0) { $entry.hooks = $others; $kept += $entry }
  }
  return $kept
}

$source = (Resolve-Path -LiteralPath $SourceAimem).Path
$nodeCommand = Get-Command node -ErrorAction Stop
$nodePath = $nodeCommand.Source
$stamp = Get-Date -Format 'yyyyMMdd-HHmmss'

& $nodePath --check $source
if ($LASTEXITCODE -ne 0) { throw 'aimem source syntax check failed.' }

[System.IO.Directory]::CreateDirectory($InstallDir) | Out-Null
[System.IO.Directory]::CreateDirectory($MemoryRoot) | Out-Null

$instructionsPath = Join-Path $PSScriptRoot 'aimem-agents.md'
if (-not (Test-Path -LiteralPath $instructionsPath)) { throw 'Missing scripts/aimem-agents.md.' }
$normalize = { param($p) ([System.IO.Path]::GetFullPath($p)).TrimEnd('\', '/').ToLowerInvariant() }

$installedAimem = Join-Path $InstallDir 'aimem.mjs'
Copy-Item -LiteralPath $source -Destination $installedAimem -Force

$memoryConfigPath = Join-Path $MemoryRoot 'config.json'
if (-not (Test-Path -LiteralPath $memoryConfigPath)) {
  $nameKey = ([string][char]0xC774) + ([string][char]0xB984)
  $teamKey = ([string][char]0xD300) + ([string][char]0xD3F4) + ([string][char]0xB354)
  $projectKey = ([string][char]0xD504) + ([string][char]0xB85C) + ([string][char]0xC81D) + ([string][char]0xD2B8)
  $memoryConfig = [ordered]@{
    $nameKey = $UserName
    $teamKey = $TeamFolder
    $projectKey = [ordered]@{}
  }
  Write-Utf8NoBom -Path $memoryConfigPath -Content (($memoryConfig | ConvertTo-Json -Depth 10) + "`n")
}

# Viewer: aimem-viewer.cmd opens the memory table in the default browser; closing its window stops it.
$viewerCmd = Join-Path $InstallDir 'aimem-viewer.cmd'
Write-Utf8NoBom -Path $viewerCmd -Content ("@echo off`r`nchcp 65001 >nul`r`n""" + $nodePath + """ """ + $installedAimem + """ view --root """ + $MemoryRoot + """`r`nif errorlevel 1 pause`r`n")
Write-Output ('Viewer: ' + $viewerCmd)
if ($ShortcutDir) {
  [System.IO.Directory]::CreateDirectory($ShortcutDir) | Out-Null
  $shortcutName = 'aimem ' + ([string][char]0xAE30) + ([string][char]0xC5B5) + '.lnk'
  $shortcutPath = Join-Path $ShortcutDir $shortcutName
  $shortcut = (New-Object -ComObject WScript.Shell).CreateShortcut($shortcutPath)
  $shortcut.TargetPath = $viewerCmd
  $shortcut.WorkingDirectory = $InstallDir
  $shortcut.Description = 'aimem viewer'
  $shortcut.Save()
  Write-Output ('Viewer shortcut: ' + $shortcutPath)
}

if ($Client -in @('codex', 'both')) {
  [System.IO.Directory]::CreateDirectory($CodexHome) | Out-Null
  $configPath = Join-Path $CodexHome 'config.toml'
  $hooksPath = Join-Path $CodexHome 'hooks.json'
  $agentsPath = Join-Path $CodexHome 'AGENTS.md'

  Backup-IfExists -Path $configPath -Stamp $stamp
  Backup-IfExists -Path $hooksPath -Stamp $stamp
  Backup-IfExists -Path $agentsPath -Stamp $stamp

  $config = if (Test-Path -LiteralPath $configPath) { [System.IO.File]::ReadAllText($configPath) } else { '' }
  if ($config -notmatch '(?m)^\[mcp_servers\.aimem\]\s*$') {
    $nodeToml = $nodePath.Replace("'", "''")
    $aimemToml = $installedAimem.Replace("'", "''")
    $memoryToml = $MemoryRoot.Replace("'", "''")
    $section = @"

[mcp_servers.aimem]
command = '$nodeToml'
args = ['$aimemToml', 'serve']
default_tools_approval_mode = "approve"

[mcp_servers.aimem.env]
AIMEM_ROOT = '$memoryToml'
"@
    Write-Utf8NoBom -Path $configPath -Content ($config.TrimEnd() + $section + "`n")
  } else {
    # Existing user config is not rewritten; warn if the MCP server would use a different memory folder than the hooks.
    $envMatch = [regex]::Match($config, '(?ms)^\[mcp_servers\.aimem\.env\][^\[]*?^AIMEM_ROOT\s*=\s*[''"]([^''"]*)[''"]')
    $mcpRoot = if ($envMatch.Success) { $envMatch.Groups[1].Value } else { Join-Path $env:USERPROFILE '.aimem' }
    if ((& $normalize $mcpRoot) -ne (& $normalize $MemoryRoot)) {
      Write-Warning ('config.toml [mcp_servers.aimem] uses memory folder "' + $mcpRoot + '" but hooks will use "' + $MemoryRoot + '". Edit AIMEM_ROOT in ' + $configPath + ' so both match.')
    }
  }
  # memory_publish (writes the team folder) and memory_remove (deletes memories) ask the user first; also added to an existing aimem config.
  $config = [System.IO.File]::ReadAllText($configPath)
  $askSections = ''
  foreach ($tool in @('memory_publish', 'memory_remove')) {
    if ($config -notmatch ('(?m)^\[mcp_servers\.aimem\.tools\.' + $tool + '\]\s*$')) {
      $askSections += "`n[mcp_servers.aimem.tools.$tool]`napproval_mode = `"prompt`"`n"
    }
  }
  if ($askSections) { Write-Utf8NoBom -Path $configPath -Content ($config.TrimEnd() + "`n" + $askSections) }

  if (Test-Path -LiteralPath $hooksPath) {
    $rawHooks = [System.IO.File]::ReadAllText($hooksPath)
    $hooksDocument = if ($rawHooks.Trim()) { $rawHooks | ConvertFrom-Json } else { [pscustomobject]@{} }
  } else {
    $hooksDocument = [pscustomobject]@{}
  }
  if ($null -eq $hooksDocument.PSObject.Properties['hooks']) {
    $hooksDocument | Add-Member -NotePropertyName hooks -NotePropertyValue ([pscustomobject]@{})
  }
  if ($null -eq $hooksDocument.hooks.PSObject.Properties['SessionStart']) {
    $hooksDocument.hooks | Add-Member -NotePropertyName SessionStart -NotePropertyValue @()
  }
  if ($null -eq $hooksDocument.hooks.PSObject.Properties['Stop']) {
    $hooksDocument.hooks | Add-Member -NotePropertyName Stop -NotePropertyValue @()
  }
  if ($null -eq $hooksDocument.hooks.PSObject.Properties['UserPromptSubmit']) {
    $hooksDocument.hooks | Add-Member -NotePropertyName UserPromptSubmit -NotePropertyValue @()
  }

  # Codex runs hook commands via `powershell -Command`, where a leading quoted path is a syntax error; start with bare `node` (resolved from PATH above).
  $nodeQuoted = 'node'
  $aimemQuoted = '"' + $installedAimem + '"'
  $rootQuoted = '"' + $MemoryRoot + '"'
  $sessionCommand = "$nodeQuoted $aimemQuoted hook session-start --root $rootQuoted"
  $stopCommand = "$nodeQuoted $aimemQuoted hook save-transcript --root $rootQuoted"
  $promptCommand = "$nodeQuoted $aimemQuoted hook check-prompt --root $rootQuoted"

  # Replace earlier aimem hook entries (e.g. 0.1.1's quoted-path commands) instead of keeping them.
  $sessionEntry = [pscustomobject][ordered]@{
    matcher = 'startup|resume|compact'
    hooks = @([pscustomobject][ordered]@{
      type = 'command'
      command = $sessionCommand
      timeout = 10
      statusMessage = 'Loading aimem memory...'
    })
  }
  $hooksDocument.hooks.SessionStart = @(Remove-AimemHookEntries -Entries @($hooksDocument.hooks.SessionStart) -Needle 'hook session-start') + @($sessionEntry)

  $stopEntry = [pscustomobject][ordered]@{
    hooks = @([pscustomobject][ordered]@{
      type = 'command'
      command = $stopCommand
      timeout = 10
      statusMessage = 'Saving aimem transcript...'
    })
  }
  $hooksDocument.hooks.Stop = @(Remove-AimemHookEntries -Entries @($hooksDocument.hooks.Stop) -Needle 'hook save-transcript') + @($stopEntry)

  $promptEntry = [pscustomobject][ordered]@{
    hooks = @([pscustomobject][ordered]@{
      type = 'command'
      command = $promptCommand
      timeout = 10
      statusMessage = 'Checking aimem memory...'
    })
  }
  $hooksDocument.hooks.UserPromptSubmit = @(Remove-AimemHookEntries -Entries @($hooksDocument.hooks.UserPromptSubmit) -Needle 'hook check-prompt') + @($promptEntry)
  Write-Utf8NoBom -Path $hooksPath -Content (($hooksDocument | ConvertTo-Json -Depth 20) + "`n")

  # The instruction block is replaced on reinstall (Korean text is handled in Node; Windows PowerShell reads this script as ANSI).
  & $nodePath (Join-Path $PSScriptRoot 'merge-instructions.mjs') $agentsPath $instructionsPath
  if ($LASTEXITCODE -ne 0) { throw 'AGENTS.md instructions merge failed.' }

  Write-Output ('Codex config merged: ' + $configPath)
  Write-Output ('Codex hooks merged: ' + $hooksPath)
  Write-Output ('Codex instructions merged: ' + $agentsPath)
  Write-Output 'Codex next: run codex in a terminal, open /hooks, and trust all three aimem hooks. Codex Desktop needs this too: it skips untrusted hooks without asking.'
}

if ($Client -in @('claude', 'both')) {
  [System.IO.Directory]::CreateDirectory($ClaudeHome) | Out-Null
  $claudeSettingsPath = Join-Path $ClaudeHome 'settings.json'
  $claudeMdPath = Join-Path $ClaudeHome 'CLAUDE.md'
  Backup-IfExists -Path $claudeSettingsPath -Stamp $stamp
  Backup-IfExists -Path $claudeMdPath -Stamp $stamp

  # settings.json holds the user's own settings; merge it with Node so formatting and characters are kept as JSON.
  # The script builds the hook commands itself (Windows PowerShell cannot pass arguments that contain double quotes).
  & $nodePath (Join-Path $PSScriptRoot 'merge-claude-settings.mjs') $claudeSettingsPath $installedAimem $MemoryRoot
  if ($LASTEXITCODE -ne 0) { throw 'Claude settings.json merge failed.' }

  $mcpAddHint = 'claude mcp add --scope user aimem -e "AIMEM_ROOT=' + $MemoryRoot + '" -- node "' + $installedAimem + '" serve'
  $claudeCli = Get-Command claude -ErrorAction SilentlyContinue
  if ($null -eq $claudeCli) {
    # No CLI (the Claude desktop app alone): add the same user-scope entry to .claude.json directly.
    # It sits next to the config folder by default (%USERPROFILE%\.claude.json), inside it when CLAUDE_CONFIG_DIR moves it.
    $claudeJsonPath = if ((& $normalize $ClaudeHome) -eq (& $normalize (Join-Path $env:USERPROFILE '.claude'))) { Join-Path $env:USERPROFILE '.claude.json' } else { Join-Path $ClaudeHome '.claude.json' }
    # A running app rewrites this file and can drop the new entry.
    if (Get-Process -Name claude -ErrorAction SilentlyContinue) {
      Write-Warning 'Claude is running. If aimem tools do not show up after restarting it, close Claude completely and run this installer again.'
    }
    Backup-IfExists -Path $claudeJsonPath -Stamp $stamp
    & $nodePath (Join-Path $PSScriptRoot 'merge-claude-mcp.mjs') $claudeJsonPath $installedAimem $MemoryRoot
    if ($LASTEXITCODE -ne 0) { throw ('Claude MCP registration failed. Register it yourself: ' + $mcpAddHint) }
  } else {
    # A non-default config folder is passed to the CLI through CLAUDE_CONFIG_DIR (the MCP entry then lives in <folder>\.claude.json).
    $previousConfigDir = $env:CLAUDE_CONFIG_DIR
    if ((& $normalize $ClaudeHome) -ne (& $normalize (Join-Path $env:USERPROFILE '.claude'))) { $env:CLAUDE_CONFIG_DIR = $ClaudeHome }
    $previousPreference = $ErrorActionPreference
    $ErrorActionPreference = 'Continue'
    try {
      $existing = (& $claudeCli.Source mcp get aimem 2>&1 | Out-String)
      if ($LASTEXITCODE -eq 0) {
        # An existing registration is not rewritten; warn if it points at a different memory folder.
        $rootMatch = [regex]::Match($existing, 'AIMEM_ROOT=([^\r\n]+)')
        $mcpRoot = if ($rootMatch.Success) { $rootMatch.Groups[1].Value.Trim() } else { Join-Path $env:USERPROFILE '.aimem' }
        if ((& $normalize $mcpRoot) -ne (& $normalize $MemoryRoot)) {
          Write-Warning ('Claude MCP server "aimem" uses memory folder "' + $mcpRoot + '" but hooks will use "' + $MemoryRoot + '". Run: claude mcp remove aimem -s user, then ' + $mcpAddHint)
        }
      } else {
        & $claudeCli.Source mcp add --scope user aimem -e ('AIMEM_ROOT=' + $MemoryRoot) '--' node $installedAimem serve | Out-Null
        if ($LASTEXITCODE -ne 0) { throw ('claude mcp add failed. Run it yourself: ' + $mcpAddHint) }
      }
    } finally {
      $ErrorActionPreference = $previousPreference
      $env:CLAUDE_CONFIG_DIR = $previousConfigDir
    }
  }

  & $nodePath (Join-Path $PSScriptRoot 'merge-instructions.mjs') $claudeMdPath $instructionsPath
  if ($LASTEXITCODE -ne 0) { throw 'CLAUDE.md instructions merge failed.' }

  Write-Output ('Claude settings merged: ' + $claudeSettingsPath)
  Write-Output ('Claude instructions merged: ' + $claudeMdPath)
  Write-Output 'Claude next: restart Claude Code (or the Claude desktop app) so the new hooks and MCP server load.'
}

Write-Output ('aimem installed: ' + $installedAimem)
Write-Output ('memory root: ' + $MemoryRoot)
