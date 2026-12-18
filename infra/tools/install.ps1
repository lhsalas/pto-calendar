param([switch]$Mcp, [switch]$Skill, [switch]$Uninstall)
$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
$Arch = [System.Runtime.InteropServices.RuntimeInformation]::OSArchitecture.ToString()
switch ($Arch) {
    'X64' { $Target = 'win32-x64'; $Expected = '@win32-x64@' }
    'Arm64' { $Target = 'win32-arm64'; $Expected = '@win32-arm64@' }
    default { throw 'Unsupported architecture.' }
}
$Base = 'https://github.com/lhsalas/pto-calendar/releases/download/tools-v@version@'
$Temp = Join-Path ([System.IO.Path]::GetTempPath()) ([guid]::NewGuid().ToString())
$Archive = Join-Path $Temp 'pto.tar.gz'
$Bundle = Join-Path $Temp 'bundle'
$OldOptions = $env:NODE_OPTIONS
$OldPath = $env:NODE_PATH
try {
    New-Item -ItemType Directory -Path $Bundle | Out-Null
    Invoke-WebRequest -UseBasicParsing -Uri "$Base/pto-@version@-$Target.tar.gz" -OutFile $Archive
    if ((Get-FileHash -Algorithm SHA256 -LiteralPath $Archive).Hash -ne $Expected) {
        throw 'PTO archive verification failed.'
    }
    & "$env:SystemRoot\System32\tar.exe" -xzf $Archive -C $Bundle
    if ($LASTEXITCODE -ne 0) { throw 'PTO extraction failed.' }
    $Options = @()
    if ($Mcp) { $Options += '--mcp' }
    if ($Skill) { $Options += '--skill' }
    if ($Uninstall) { $Options += '--uninstall' }
    $env:NODE_OPTIONS = $null
    $env:NODE_PATH = $null
    & "$Bundle\node.exe" "$Bundle\app\setup.mjs" @Options
    if ($LASTEXITCODE -ne 0) { throw 'PTO setup failed.' }
    $Bin = Join-Path $env:USERPROFILE '.pto-calendar\tools\bin'
    $Scope = 'User'
    $Paths = @([Environment]::GetEnvironmentVariable('Path', $Scope) -split ';' | Where-Object { $_ -and $_ -ne $Bin })
    if (!$Uninstall) { $Paths += $Bin }
    [Environment]::SetEnvironmentVariable('Path', ($Paths -join ';'), $Scope)
} finally {
    $env:NODE_OPTIONS = $OldOptions
    $env:NODE_PATH = $OldPath
    Remove-Item -LiteralPath $Temp -Recurse -Force
}
