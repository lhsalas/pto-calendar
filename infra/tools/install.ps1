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
    function Update-PtoPath([string]$Value) {
        $Paths = @($Value -split ';' | Where-Object { $_ -ne $Bin })
        if (!$Uninstall) { $Paths += $Bin }
        return ($Paths -join ';').Trim(';')
    }
    if ($Scope -eq 'User') {
        # Keep unexpanded %VARIABLE% entries and the existing registry type.
        $Key = [Microsoft.Win32.Registry]::CurrentUser.CreateSubKey('Environment')
        try {
            $Value = $Key.GetValue('Path', $null, [Microsoft.Win32.RegistryValueOptions]::DoNotExpandEnvironmentNames)
            $Kind = if ($null -eq $Value) { [Microsoft.Win32.RegistryValueKind]::ExpandString } else { $Key.GetValueKind('Path') }
            $Key.SetValue('Path', (Update-PtoPath $Value), $Kind)
        } finally {
            $Key.Dispose()
        }
        if (!('PTO.PtoPathNotification' -as [type])) {
            Add-Type -Name PtoPathNotification -Namespace PTO -MemberDefinition '[System.Runtime.InteropServices.DllImport("user32.dll", CharSet=System.Runtime.InteropServices.CharSet.Unicode)] public static extern IntPtr SendMessageTimeout(IntPtr window, uint msg, UIntPtr param, string name, uint flags, uint timeout, out UIntPtr result);'
        }
        $Result = [UIntPtr]::Zero
        [void][PTO.PtoPathNotification]::SendMessageTimeout([IntPtr]65535, 26, [UIntPtr]::Zero, 'Environment', 2, 1000, [ref]$Result)
    }
    $env:Path = Update-PtoPath $env:Path
} finally {
    $env:NODE_OPTIONS = $OldOptions
    $env:NODE_PATH = $OldPath
    Remove-Item -LiteralPath $Temp -Recurse -Force
}
