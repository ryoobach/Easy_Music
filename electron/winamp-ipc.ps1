param([Parameter(Mandatory = $true)][string]$Payload, [int]$TargetPid = 0)
$ErrorActionPreference = 'Stop'
$script:bridgeLogs = [System.Collections.Generic.List[string]]::new()
function Add-BridgeLog([string]$Message) { $script:bridgeLogs.Add((Get-Date -Format 'yyyy-MM-dd HH:mm:ss.fff') + ' ' + $Message) }
$data = [Text.Encoding]::UTF8.GetString([Convert]::FromBase64String($Payload)) | ConvertFrom-Json

Add-Type -TypeDefinition @'
using System;
using System.Text;
using System.Runtime.InteropServices;

public static class EasyMusicWinampNative {
    [DllImport("user32.dll", CharSet = CharSet.Unicode)]
    public static extern IntPtr FindWindow(string className, string windowName);
    [DllImport("user32.dll", EntryPoint = "SendMessageW", CharSet = CharSet.Unicode)]
    public static extern IntPtr SendMessage(IntPtr hwnd, uint message, IntPtr wParam, IntPtr lParam);
    [DllImport("user32.dll", EntryPoint = "PostMessageW", CharSet = CharSet.Unicode, SetLastError = true)]
    public static extern bool PostMessage(IntPtr hwnd, uint message, IntPtr wParam, IntPtr lParam);
    [DllImport("kernel32.dll", SetLastError = true)]
    public static extern IntPtr GlobalAlloc(uint uFlags, UIntPtr dwBytes);
    [DllImport("kernel32.dll", SetLastError = true)]
    public static extern IntPtr GlobalLock(IntPtr hMem);
    [DllImport("kernel32.dll")]
    public static extern bool GlobalUnlock(IntPtr hMem);
    [DllImport("kernel32.dll")]
    public static extern IntPtr GlobalFree(IntPtr hMem);

    public static int Ipc(IntPtr hwnd, int wParam, int command) {
        return unchecked((int)SendMessage(hwnd, 0x0400, new IntPtr(wParam), new IntPtr(command)).ToInt64());
    }

    public static int DropFiles(IntPtr hwnd, string[] paths) {
        if (hwnd == IntPtr.Zero || paths == null || paths.Length == 0) return 87;
        byte[] pathBytes = Encoding.Unicode.GetBytes(string.Join("\0", paths) + "\0\0");
        int totalSize = 20 + pathBytes.Length;
        IntPtr hGlobal = GlobalAlloc(0x0042, new UIntPtr((uint)totalSize));
        if (hGlobal == IntPtr.Zero) {
            int error = Marshal.GetLastWin32Error();
            return error == 0 ? 8 : error;
        }
        IntPtr ptr = GlobalLock(hGlobal);
        if (ptr == IntPtr.Zero) {
            int error = Marshal.GetLastWin32Error();
            GlobalFree(hGlobal);
            return error == 0 ? 8 : error;
        }
        try {
            Marshal.WriteInt32(ptr, 0, 20);
            Marshal.WriteInt32(ptr, 16, 1);
            Marshal.Copy(pathBytes, 0, IntPtr.Add(ptr, 20), pathBytes.Length);
        } finally {
            GlobalUnlock(hGlobal);
        }
        if (PostMessage(hwnd, 0x0233, hGlobal, IntPtr.Zero)) return 0;
        int postError = Marshal.GetLastWin32Error();
        GlobalFree(hGlobal);
        return postError == 0 ? 31 : postError;
    }
}
'@

function Find-WinampWindow([int]$TargetProcessId = 0) {
  if ($TargetProcessId -gt 0) {
    $target = Get-Process -Id $TargetProcessId -ErrorAction SilentlyContinue
    if ($target -and $target.MainWindowHandle -ne [IntPtr]::Zero) { return [IntPtr]$target.MainWindowHandle }
    return [IntPtr]::Zero
  }
  $w = [EasyMusicWinampNative]::FindWindow('Winamp v1.x', $null)
  if ($w -eq [IntPtr]::Zero) { $w = [EasyMusicWinampNative]::FindWindow($null, 'Winamp') }
  if ($w -eq [IntPtr]::Zero) {
    $p = Get-Process -Name winamp, wacup -ErrorAction SilentlyContinue | Where-Object { $_.MainWindowHandle -ne [IntPtr]::Zero } | Select-Object -First 1
    if ($p) { $w = [IntPtr]$p.MainWindowHandle }
  }
  return $w
}

function Send-WinampDropFiles([IntPtr]$Window, [string[]]$Paths) {
  $errorCode = [EasyMusicWinampNative]::DropFiles($Window, $Paths)
  if ($errorCode -ne 0) {
    throw "WM_DROPFILES 전달 실패: Win32 오류 코드=$errorCode; 파일 수=$($Paths.Count)"
  }
  Add-BridgeLog "WM_DROPFILES 전달 성공: 파일 수=$($Paths.Count)"
}

function Ensure-WinampWindow {
  $w = Find-WinampWindow $TargetPid
  if ($w -ne [IntPtr]::Zero) { return $w }
  if (-not $data.winampPath -or -not (Test-Path -LiteralPath $data.winampPath)) { throw 'Winamp not found.' }
  $started = Start-Process -FilePath $data.winampPath -PassThru
  if ($started) { $script:TargetPid = $started.Id }
  for ($i = 0; $i -lt 80; $i++) {
    Start-Sleep -Milliseconds 250
    $w = Find-WinampWindow $script:TargetPid
    if ($w -ne [IntPtr]::Zero) { return $w }
  }
  throw 'Winamp timeout.'
}

function Wait-WinampPlaylistCount([IntPtr]$Window, [int]$Expected, [int]$TimeoutMs = 4500) {
  $deadline = [DateTime]::UtcNow.AddMilliseconds($TimeoutMs)
  $actual = [EasyMusicWinampNative]::Ipc($Window, 0, 124)
  while ($actual -lt $Expected -and [DateTime]::UtcNow -lt $deadline) {
    Start-Sleep -Milliseconds 120
    $actual = [EasyMusicWinampNative]::Ipc($Window, 0, 124)
  }
  return $actual
}

$action = [string]$data.action
$window = Find-WinampWindow $TargetPid
if ($action -ne 'status' -and $window -eq [IntPtr]::Zero) { $window = Ensure-WinampWindow }
if ($action -eq 'status' -and $window -eq [IntPtr]::Zero) {
  [ordered]@{ ok = $false; error = 'Winamp not running' } | ConvertTo-Json -Compress
  exit 0
}

if ($action -eq 'sync') {
  $items = @($data.items)
  $beforeCount = [EasyMusicWinampNative]::Ipc($window, 0, 124)
  [void][EasyMusicWinampNative]::Ipc($window, 0, 101)
  Start-Sleep -Milliseconds 100
  $urls = @($items | ForEach-Object { [string]$_.url } | Where-Object { $_ })
  if ($urls.Count -gt 0) { Send-WinampDropFiles $window $urls }
  $afterCount = Wait-WinampPlaylistCount $window $items.Count 4500
  if ($afterCount -ne $items.Count) {
    [ordered]@{ ok = $false; count = $items.Count; beforeCount = $beforeCount; afterCount = $afterCount; error = 'Sync mismatch'; logs = @($script:bridgeLogs) } | ConvertTo-Json -Compress
    exit 0
  }
  $index = [int]$data.playIndex
  if ($index -ge 0 -and $items.Count -gt $index) {
    [void][EasyMusicWinampNative]::Ipc($window, $index, 121)
    [void][EasyMusicWinampNative]::Ipc($window, 0, 102)
    Start-Sleep -Milliseconds 250
    $seekSec = [Math]::Max(0, [double]$data.seekSeconds)
    if ($seekSec -gt 0) {
      [void][EasyMusicWinampNative]::Ipc($window, [int][Math]::Min(2147483647, [Math]::Round($seekSec * 1000)), 106)
    }
  }
  [ordered]@{ ok = $true; count = $items.Count; beforeCount = $beforeCount; afterCount = $afterCount; logs = @($script:bridgeLogs) } | ConvertTo-Json -Compress
} elseif ($action -eq 'append') {
  $items = @($data.items)
  $beforeCount = [EasyMusicWinampNative]::Ipc($window, 0, 124)
  $urls = @($items | ForEach-Object { [string]$_.url } | Where-Object { $_ })
  if ($urls.Count -gt 0) { [void][EasyMusicWinampNative]::DropFiles($window, $urls) }
  $afterCount = Wait-WinampPlaylistCount $window ($beforeCount + $items.Count) 4500
  if ($afterCount -ne ($beforeCount + $items.Count)) {
    [ordered]@{ ok = $false; count = $items.Count; beforeCount = $beforeCount; afterCount = $afterCount; error = 'Append mismatch'; logs = @($script:bridgeLogs) } | ConvertTo-Json -Compress
    exit 0
  }
  [void][EasyMusicWinampNative]::Ipc($window, 0, 2)
  [ordered]@{ ok = $true; count = $items.Count; beforeCount = $beforeCount; afterCount = $afterCount; logs = @($script:bridgeLogs) } | ConvertTo-Json -Compress
} elseif ($action -eq 'append-playlist') {
  $playlistPath = [string]$data.path
  if (-not $playlistPath -or -not (Test-Path -LiteralPath $playlistPath)) { throw 'M3U not found' }
  $expectedCount = [Math]::Max(0, [int]$data.expectedCount)
  $beforeCount = [EasyMusicWinampNative]::Ipc($window, 0, 124)

  # Ask the already-running Winamp/WACUP instance to append the completed M3U
  # through its native command-line protocol. This updates the live PL memory;
  # editing winamp.m3u/m3u8 on disk alone does not refresh the open playlist.
  $playerProcess = $null
  if ($TargetPid -gt 0) { $playerProcess = Get-Process -Id $TargetPid -ErrorAction SilentlyContinue }
  $playerExe = if ($playerProcess) { [string]$playerProcess.Path } else { [string]$data.winampPath }
  if (-not $playerExe -or -not (Test-Path -LiteralPath $playerExe)) {
    throw '실행 중인 Winamp/WACUP의 실행 파일 경로를 확인할 수 없습니다.'
  }
  $quotedPlaylist = '"' + $playlistPath + '"'
  Add-BridgeLog "명령줄 /ADD 전달 시작: exe=$playerExe, file=$playlistPath, expected=$expectedCount"
  Start-Process -FilePath $playerExe -ArgumentList @('/ADD', $quotedPlaylist) -WindowStyle Hidden | Out-Null

  $afterCount = Wait-WinampPlaylistCount $window ($beforeCount + $expectedCount) 8000
  if ($afterCount -ne ($beforeCount + $expectedCount)) {
    Add-BridgeLog "명령줄 /ADD 검증 실패: before=$beforeCount, expected=$expectedCount, after=$afterCount"
    [ordered]@{ ok = $false; count = $expectedCount; beforeCount = $beforeCount; afterCount = $afterCount; error = 'Winamp /ADD append mismatch'; logs = @($script:bridgeLogs) } | ConvertTo-Json -Compress
    exit 0
  }
  Add-BridgeLog "명령줄 /ADD 전달 및 PL 검증 성공: before=$beforeCount, added=$expectedCount, after=$afterCount"
  [ordered]@{ ok = $true; count = $expectedCount; beforeCount = $beforeCount; afterCount = $afterCount; logs = @($script:bridgeLogs) } | ConvertTo-Json -Compress
} elseif ($action -eq 'open-playlist') {
  $playlistPath = [string]$data.path
  if (-not $playlistPath -or -not (Test-Path -LiteralPath $playlistPath)) { throw 'M3U not found' }
  $expectedCount = [Math]::Max(0, [int]$data.expectedCount)
  [void][EasyMusicWinampNative]::Ipc($window, 0, 101)
  Start-Sleep -Milliseconds 100
  [void][EasyMusicWinampNative]::DropFiles($window, @($playlistPath))
  $count = Wait-WinampPlaylistCount $window $expectedCount 5000
  if ($expectedCount -gt 0 -and $count -ne $expectedCount) {
    [ordered]@{ ok = $false; count = $count; error = 'M3U load mismatch'; logs = @($script:bridgeLogs) } | ConvertTo-Json -Compress
    exit 0
  }
  $playIndex = [int]$data.playIndex
  if ($playIndex -ge 0 -and $playIndex -lt $count) {
    [void][EasyMusicWinampNative]::Ipc($window, $playIndex, 121)
    [void][EasyMusicWinampNative]::Ipc($window, 0, 102)
    $seekSec = [Math]::Max(0, [double]$data.seekSeconds)
    if ($seekSec -gt 0) {
      Start-Sleep -Milliseconds 300
      [void][EasyMusicWinampNative]::Ipc($window, [int][Math]::Min(2147483647, [Math]::Round($seekSec * 1000)), 106)
    }
  }
  [ordered]@{ ok = $true; count = $count; logs = @($script:bridgeLogs) } | ConvertTo-Json -Compress
} elseif ($action -eq 'show-playlist-window') {
  [void][EasyMusicWinampNative]::Ipc($window, 0, 2)
  [ordered]@{ ok = $true; action = 'show-playlist-window'; logs = @($script:bridgeLogs) } | ConvertTo-Json -Compress
} elseif ($action -eq 'play') {
  $index = [int]$data.index
  [void][EasyMusicWinampNative]::Ipc($window, $index, 121)
  [void][EasyMusicWinampNative]::Ipc($window, 0, 102)
  [ordered]@{ ok = $true; index = $index } | ConvertTo-Json -Compress
} elseif ($action -eq 'pause') {
  if ([EasyMusicWinampNative]::Ipc($window, 0, 104) -eq 1) {
    [void][EasyMusicWinampNative]::SendMessage($window, 0x0111, [IntPtr]40046, [IntPtr]::Zero)
  }
  [ordered]@{ ok = $true } | ConvertTo-Json -Compress
} elseif ($action -eq 'toggle') {
  if ([EasyMusicWinampNative]::Ipc($window, 0, 104) -eq 1) {
    [void][EasyMusicWinampNative]::SendMessage($window, 0x0111, [IntPtr]40046, [IntPtr]::Zero)
  } else {
    [void][EasyMusicWinampNative]::Ipc($window, 0, 102)
  }
  [ordered]@{ ok = $true } | ConvertTo-Json -Compress
} elseif ($action -eq 'volume') {
  $volume = [Math]::Max(0, [Math]::Min(255, [int]$data.volume))
  [void][EasyMusicWinampNative]::Ipc($window, $volume, 122)
  [ordered]@{ ok = $true; volume = $volume } | ConvertTo-Json -Compress
} elseif ($action -eq 'status') {
  $state = [EasyMusicWinampNative]::Ipc($window, 0, 104)
  $index = [EasyMusicWinampNative]::Ipc($window, 0, 125)
  $total = [EasyMusicWinampNative]::Ipc($window, 0, 124)
  $volume = [EasyMusicWinampNative]::Ipc($window, -666, 122)
  $posMs = [EasyMusicWinampNative]::Ipc($window, 0, 105)
  [ordered]@{ ok = $true; playing = ($state -eq 1); paused = ($state -eq 3); index = $index; total = $total; volume = $volume; positionSeconds = [Math]::Max(0, [double]$posMs / 1000.0) } | ConvertTo-Json -Compress
} else {
  throw "Unsupported action: $action"
}
