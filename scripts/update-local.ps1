$ErrorActionPreference = 'Stop'
Push-Location (Split-Path $PSScriptRoot -Parent)
try {
  $manifest = Get-Content -Raw 'plugin/.codex-plugin/plugin.json' | ConvertFrom-Json
  $version = $manifest.version
  $package = Get-Content -Raw 'package.json' | ConvertFrom-Json
  if ($version -ne $package.version -or $version -notmatch '^\d+\.\d+\.\d+$') { throw 'Check plugin and package versions' }
  $homeDir = if ($env:CODEX_HOME) { $env:CODEX_HOME } else { Join-Path $HOME '.codex' }
  $installed = Join-Path $homeDir "plugins/cache/canvas-local/ai-design-canvas/$version"
  $desktop = Join-Path (Get-AppxPackage OpenAI.Codex).InstallLocation 'app/resources/codex.exe'
  pnpm test
  if ($LASTEXITCODE) { throw 'Tests failed' }
  function Get-CanvasDigest([string]$Path) {
    $stream = [System.IO.File]::OpenRead($Path)
    $hash = [System.Security.Cryptography.SHA256]::Create()
    try { return [System.BitConverter]::ToString($hash.ComputeHash($stream)) }
    finally { $stream.Dispose(); $hash.Dispose() }
  }
  function Test-CanvasDistribution {
    $base = (Resolve-Path plugin).Path
    foreach ($item in Get-ChildItem plugin -File -Recurse -Force) {
      $copy = Join-Path $installed $item.FullName.Substring($base.Length + 1)
      if (!(Test-Path -LiteralPath $copy -PathType Leaf)) { return $false }
      if ((Get-CanvasDigest $copy) -ne (Get-CanvasDigest $item.FullName)) { return $false }
    }
    return $true
  }
  if ((Test-Path -LiteralPath $installed) -and !(Test-CanvasDistribution)) {
    throw 'This version already exists with different content. Increment the plugin version before updating.'
  }
  if (!(Test-Path -LiteralPath $installed)) {
    codex plugin add ai-design-canvas@canvas-local
    if ($LASTEXITCODE) { throw 'Plugin install failed' }
  }
  if (!(Test-CanvasDistribution)) { throw 'Installed files differ from plugin' }
  $info = codex mcp get design-canvas
  if ($LASTEXITCODE -or !(($info -join ' ').Contains($installed))) { throw 'Installed MCP path differs from the release' }
  node scripts/check-codex.mjs $desktop
  if ($LASTEXITCODE) { throw 'Codex integration check failed' }
  Write-Output "Verified AI Design Canvas $version"
} finally { Pop-Location }
