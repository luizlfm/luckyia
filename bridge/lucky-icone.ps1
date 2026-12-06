# LUCKY — ícone original de um programa aberto (PNG em base64), para o Monitor PC.
# Programas comuns: ícone do .exe. Apps da Loja (WhatsApp, Prime Video...): logo do pacote do app.
param([Parameter(Mandatory = $true)][ValidatePattern('^[\w.\- ]{1,60}$')][string]$Name)
$ErrorActionPreference = 'SilentlyContinue'

$path = (Get-Process -Name $Name | Where-Object { $_.Path } | Select-Object -First 1).Path
# aberto como administrador (ex.: Gerenciador de Tarefas): o caminho fica oculto; tenta a pasta do Windows
if (-not $path) {
  $guess = Join-Path $env:WINDIR "System32\$Name.exe"
  if (Test-Path -LiteralPath $guess) { $path = $guess }
}
if (-not $path) { exit }

if ($path -match '\\WindowsApps\\') {
  $dir = Split-Path -LiteralPath $path
  while ($dir -and -not (Test-Path -LiteralPath (Join-Path $dir 'AppxManifest.xml'))) { $dir = Split-Path -LiteralPath $dir }
  if ($dir) {
    [xml]$manifest = Get-Content -LiteralPath (Join-Path $dir 'AppxManifest.xml') -Raw
    $visual = @($manifest.Package.Applications.Application)[0].VisualElements
    foreach ($logo in @($visual.Square44x44Logo, $visual.Square150x150Logo, $manifest.Package.Properties.Logo)) {
      if (-not $logo) { continue }
      $base = Join-Path $dir $logo
      $stem = [IO.Path]::GetFileNameWithoutExtension($base)
      $files = @(Get-ChildItem -LiteralPath (Split-Path $base) -Filter "$stem*.png")
      # melhor: tamanho 48 sem fundo; depois 48, 64, 32; senão o maior arquivo
      $pick = $files | Sort-Object @{ Expression = {
          $n = $_.Name
          if ($n -match 'targetsize-48_altform-unplated') { 0 } elseif ($n -match 'targetsize-(48|64)') { 1 } elseif ($n -match 'targetsize-32') { 2 } elseif ($n -match 'scale-(100|150|200)') { 3 } else { 4 }
        } }, @{ Expression = { $_.Length }; Descending = $true } | Select-Object -First 1
      if ($pick) { [Convert]::ToBase64String([IO.File]::ReadAllBytes($pick.FullName)); exit }
    }
  }
}

Add-Type -AssemblyName System.Drawing
$icon = [System.Drawing.Icon]::ExtractAssociatedIcon($path)
if ($icon) {
  $stream = New-Object System.IO.MemoryStream
  $icon.ToBitmap().Save($stream, [System.Drawing.Imaging.ImageFormat]::Png)
  [Convert]::ToBase64String($stream.ToArray())
}
