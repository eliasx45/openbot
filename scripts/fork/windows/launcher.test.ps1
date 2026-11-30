# Tests the launcher's never-older rule. No network: GitHub's answer is faked, and the end-to-end
# runs point -Api at a closed port. Windows PowerShell 5.1:
#   powershell -NoProfile -ExecutionPolicy Bypass -File scripts/fork/windows/launcher.test.ps1
#   ... -Live   also asks the real GitHub API about two known commits of the fork's main
param([switch]$Live)
$ErrorActionPreference = "Stop"
$launcher = Join-Path $PSScriptRoot "launcher.ps1"
$tmp = Join-Path ([IO.Path]::GetTempPath()) ("openbot-fork-test-" + [guid]::NewGuid().ToString("N"))
New-Item -ItemType Directory -Force -Path $tmp | Out-Null
$realLocalAppData = $env:LOCALAPPDATA
$realAppData = $env:APPDATA
$script:Failures = 0
function Check([string]$Name, [bool]$Ok) {
    if ($Ok) { Write-Host "ok   $Name" } else { Write-Host "FAIL $Name"; $script:Failures++ }
}

$A = "1111111111111111111111111111111111111111"
$B = "2222222222222222222222222222222222222222"
try {
    # Everything the launcher touches (its folder, the database backup check) stays in $tmp.
    $env:LOCALAPPDATA = $tmp
    $env:APPDATA = Join-Path $tmp "Roaming"
    . $launcher -NoLaunch -Quiet -Source $tmp

    # --- the decision, with GitHub's answer faked ---
    $script:Answer = ""
    $script:Asked = 0
    function Get-CommitOrder([string]$From, [string]$To) { $script:Asked++; return $script:Answer }
    $script:Answer = "ahead"
    Check "nothing installed: install" (Test-UpdateAllowed "" $A).Ok
    Check "descendant: update" (Test-UpdateAllowed $A $B).Ok
    foreach ($answer in @("behind", "diverged", "identical", "no answer (timeout)", "")) {
        $script:Answer = $answer
        Check "GitHub says '$answer': keep the installed build" (-not (Test-UpdateAllowed $A $B).Ok)
    }
    $script:Answer = "ahead"
    $script:Asked = 0
    Check "same commit: no update" (-not (Test-UpdateAllowed $A $A).Ok)
    Check "release without a commit: no update" (-not (Test-UpdateAllowed $A "").Ok)
    Check "release with a garbled commit: no update" (-not (Test-UpdateAllowed $A "<html>Not Found</html>").Ok)
    Check "no GitHub call for those" ($script:Asked -eq 0)

    # --- the real launcher, end to end ---
    $releaseDir = Join-Path $tmp "source"
    $forkDir = Join-Path $tmp "OpenBotFork"
    function New-Release([string]$Commit, [string]$ZipCommit) {
        Remove-Item -LiteralPath $releaseDir -Recurse -Force -ErrorAction SilentlyContinue
        $build = Join-Path $tmp "build"
        Remove-Item -LiteralPath $build -Recurse -Force -ErrorAction SilentlyContinue
        New-Item -ItemType Directory -Force -Path $releaseDir, $build | Out-Null
        Set-Content -LiteralPath (Join-Path $build "OpenBot.exe") -Value "fake $ZipCommit"
        if ($ZipCommit) { Set-Content -LiteralPath (Join-Path $build "fork-commit.txt") -Value $ZipCommit -NoNewline }
        Add-Type -AssemblyName System.IO.Compression.FileSystem
        [System.IO.Compression.ZipFile]::CreateFromDirectory($build, (Join-Path $releaseDir "OpenBot-fork-win-x64.zip"))
        Set-Content -LiteralPath (Join-Path $releaseDir "commit.txt") -Value $Commit -NoNewline
        Copy-Item -LiteralPath $launcher -Destination $releaseDir
    }
    function Invoke-Launcher([string[]]$More) {
        $ErrorActionPreference = "Continue"
        & (Join-Path $PSHOME "powershell.exe") -NoProfile -ExecutionPolicy Bypass -File $launcher -NoLaunch -Quiet -Source $releaseDir -Api "http://127.0.0.1:9" @More 2>$null | Out-Null
        return $LASTEXITCODE
    }
    function Get-Installed { if (Test-Path (Join-Path $forkDir "installed-commit")) { return (Get-Content -Raw (Join-Path $forkDir "installed-commit")).Trim() } return "" }

    New-Release $A $B
    Check "first install, zip of another commit: refused" (((Invoke-Launcher) -ne 0) -and -not (Get-Installed) -and -not (Test-Path (Join-Path $forkDir "app\OpenBot.exe")))
    New-Release $A ""
    Check "first install, zip without its commit: refused" (((Invoke-Launcher) -ne 0) -and -not (Get-Installed))
    New-Release $A $A
    Check "first install, matching zip: installed" (((Invoke-Launcher) -eq 0) -and ((Get-Installed) -eq $A))
    New-Release $B $B
    $out = & (Join-Path $PSHOME "powershell.exe") -NoProfile -ExecutionPolicy Bypass -File $launcher -NoLaunch -Quiet -DryRun -Source $releaseDir -Api "http://127.0.0.1:9" | Out-String
    Check "dry run: says no update without GitHub, changes nothing" (($out -match "would update: False") -and ((Get-Installed) -eq $A))
    Check "other release, GitHub unreachable: installed build kept" (((Invoke-Launcher) -eq 0) -and ((Get-Installed) -eq $A) -and ((Get-Content -Raw (Join-Path $forkDir "app\OpenBot.exe")) -match $A))
    Check "the refusal is logged" ((Get-Content -Raw (Join-Path $forkDir "launcher.log")) -match "no update: $B is not newer than the installed $A")

    if ($Live) {
        # Two commits of the fork's main: a420462 (30 Nov 12:00) is an ancestor of 9a6487c.
        $old = "a420462dec7c45860309b1a277903bec63880406"
        $new = "9a6487c06d187c44223d104f277277f685a69c64"
        $Api = "https://api.github.com/repos/eliasx45/openbot"
        Remove-Item Function:\Get-CommitOrder
        . $launcher -NoLaunch -Quiet -Source $tmp
        Check "live: newer main build allowed" (Test-UpdateAllowed $old $new).Ok
        $back = Test-UpdateAllowed $new $old
        Check "live: older main build refused ($($back.Why))" (-not $back.Ok)
    }
} finally {
    $env:LOCALAPPDATA = $realLocalAppData
    $env:APPDATA = $realAppData
    Remove-Item -LiteralPath $tmp -Recurse -Force -ErrorAction SilentlyContinue
}
if ($script:Failures) { Write-Host "$($script:Failures) failed"; exit 1 }
Write-Host "all passed"
exit 0
