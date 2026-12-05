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
    [DllImport("user32.dll", SetLastError = true)]
    public static extern bool GetWindowRect(IntPtr hwnd, out RECT rect);
    [StructLayout(LayoutKind.Sequential)]
    public struct RECT { public int Left; public int Top; public int Right; public int Bottom; }
    [DllImport("kernel32.dll", SetLastError = true)]
    public static extern IntPtr GlobalAlloc(uint uFlags, UIntPtr dwBytes);
    [DllImport("kernel32.dll", SetLastError = true)]
    public static extern IntPtr GlobalLock(IntPtr hMem);
    [DllImport("kernel32.dll")]
    public static extern bool GlobalUnlock(IntPtr hMem);
    [DllImport("kernel32.dll")]
    public static extern IntPtr GlobalFree(IntPtr hMem);

    public static IntPtr EnqueuePath(IntPtr hwnd, string playlistPath) {
        byte[] bytes = Encoding.Default.GetBytes(playlistPath + "\0");
        IntPtr data = Marshal.AllocHGlobal(bytes.Length);
        IntPtr cdsPtr = IntPtr.Zero;
        try {
            Marshal.Copy(bytes, 0, data, bytes.Length);
            COPYDATASTRUCT cds = new COPYDATASTRUCT();
            cds.dwData = new IntPtr(100); // IPC_ENQUEUEFILE
            cds.cbData = bytes.Length;
            cds.lpData = data;
            cdsPtr = Marshal.AllocHGlobal(Marshal.SizeOf(typeof(COPYDATASTRUCT)));
            Marshal.StructureToPtr(cds, cdsPtr, false);
            return SendMessage(hwnd, 0x004A, IntPtr.Zero, cdsPtr); // WM_COPYDATA
        } finally {
            if (cdsPtr != IntPtr.Zero) Marshal.FreeHGlobal(cdsPtr);
            Marshal.FreeHGlobal(data);
        }
    }

    [StructLayout(LayoutKind.Sequential)]
    public struct COPYDATASTRUCT {
        public IntPtr dwData;
        public int cbData;
        public IntPtr lpData;
    }

    public static int Ipc(IntPtr hwnd, int wParam, int command) {
        return unchecked((int)SendMessage(hwnd, 0x0400, new IntPtr(wParam), new IntPtr(command)).ToInt64());
    }

    public static int DropFiles(IntPtr hwnd, string[] paths) {
        if (hwnd == IntPtr.Zero || paths == null || paths.Length == 0) return 87;
        RECT rect;
        if (!GetWindowRect(hwnd, out rect)) return Marshal.GetLastWin32Error();
        int dropX = rect.Left + Math.Max(8, (rect.Right - rect.Left) / 2);
        int dropY = rect.Bottom - 8;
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
            Marshal.WriteInt32(ptr, 4, dropX);
            Marshal.WriteInt32(ptr, 8, dropY);
            Marshal.WriteInt32(ptr, 12, 1);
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

function Send-WinampEnqueuePath([IntPtr]$Window, [string]$PlaylistPath) {
  if ($Window -eq [IntPtr]::Zero) { throw 'Winamp main window not found.' }
  if (-not (Test-Path -LiteralPath $PlaylistPath -PathType Leaf)) { throw "M3U not found: $PlaylistPath" }
  # Winamp SDK IPC_ENQUEUEFILE (100) via WM_COPYDATA is append-only:
  # it enqueues a file/playlist without clearing the current PL or changing playback.
  $result = [EasyMusicWinampNative]::EnqueuePath($Window, $PlaylistPath)
  Add-BridgeLog "IPC_ENQUEUEFILE/WM_COPYDATA 전송: result=$result, path=$PlaylistPath"
  if ($result -eq [IntPtr]::Zero) {
    # Some compatible players do not expose a useful WM_COPYDATA return value;
    # the caller verifies the actual playlist count before reporting success.
    Add-BridgeLog "WM_COPYDATA 반환값 0: 응답값만으로 실패 판정하지 않고 PL 개수로 최종 검증합니다."
  }
  return $result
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

function Find-WinampPlaylistEditor {
  $pe = [EasyMusicWinampNative]::FindWindow('Winamp PE', $null)
  if ($pe -eq [IntPtr]::Zero) { $pe = [EasyMusicWinampNative]::FindWindow('Winamp Playlist Editor', $null) }
  return $pe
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
   # Send only verified local MP3 paths to the already-running player.
   $playlistLines = [System.IO.File]::ReadAllLines($playlistPath, [System.Text.Encoding]::UTF8)
   $audioPaths = @($playlistLines | ForEach-Object { [string]$_ } | Where-Object { $_ -and $_ -notmatch '^\s*#' })
   if ($audioPaths.Count -ne $expectedCount) { throw "M3U entry count mismatch: expected=$expectedCount, actual=$($audioPaths.Count)" }
   foreach ($audioPath in $audioPaths) {
     if ($audioPath -match '^https?://' -or -not (Test-Path -LiteralPath $audioPath -PathType Leaf)) { throw "M3U entry is not a saved local audio file: $audioPath" }
   }
   $beforeIndex = [EasyMusicWinampNative]::Ipc($window, 0, 125)
   $beforeState = [EasyMusicWinampNative]::Ipc($window, 0, 104)
   Add-BridgeLog "Winamp SDK IPC_ENQUEUEFILE로 append 시작: before=$beforeCount, expected=$expectedCount, index=$beforeIndex, state=$beforeState"
   # Send the M3U to the main player window. Unlike WM_DROPFILES, the official
   # IPC_ENQUEUEFILE contract explicitly appends the playlist and preserves playback.
   [void](Send-WinampEnqueuePath $window $playlistPath)
   $afterCount = Wait-WinampPlaylistCount $window ($beforeCount + $expectedCount) 7000
   if ($afterCount -eq $beforeCount) {
     # WACUP-compatible fallback: if IPC_ENQUEUEFILE is ignored, deliver the
     # verified local MP3 paths through WM_DROPFILES without clearing the PL.
     Add-BridgeLog "IPC_ENQUEUEFILE 반영 없음: WM_DROPFILES append 대체 경로 시도"
     $missingPaths = @($audioPaths)
     [void][EasyMusicWinampNative]::DropFiles($window, [string[]]$missingPaths)
     $afterCount = Wait-WinampPlaylistCount $window ($beforeCount + $expectedCount) 9000
   } elseif ($afterCount -gt $beforeCount -and $afterCount -lt ($beforeCount + $expectedCount)) {
     # If the first method appended only part of the M3U, send only the missing tail.
     $alreadyAdded = $afterCount - $beforeCount
     $missingPaths = @($audioPaths | Select-Object -Skip $alreadyAdded)
     Add-BridgeLog "부분 append 감지: 기존=$alreadyAdded, 누락=$($missingPaths.Count), 누락 곡만 WM_DROPFILES 전달"
     if ($missingPaths.Count -gt 0) {
       [void][EasyMusicWinampNative]::DropFiles($window, [string[]]$missingPaths)
       $afterCount = Wait-WinampPlaylistCount $window ($beforeCount + $expectedCount) 9000
     }
   }
   $afterIndex = [EasyMusicWinampNative]::Ipc($window, 0, 125)
   $afterState = [EasyMusicWinampNative]::Ipc($window, 0, 104)
   if ($afterCount -ne ($beforeCount + $expectedCount)) {
     Add-BridgeLog "append 최종 검증 실패: before=$beforeCount, expected=$expectedCount, after=$afterCount"
     [ordered]@{ ok = $false; count = $expectedCount; beforeCount = $beforeCount; afterCount = $afterCount; error = 'Append verification mismatch after IPC_ENQUEUEFILE and WM_DROPFILES fallback'; logs = @($script:bridgeLogs) } | ConvertTo-Json -Compress
     exit 0
   }
   $autoResumed = $false
   if ($data.resumeIfAtEnd -and $beforeState -eq 0 -and $beforeCount -gt 0 -and $beforeIndex -ge ($beforeCount - 1) -and $expectedCount -gt 0) {
     Add-BridgeLog "끝곡 도달 후 정지 상태 감지: 새로 추가된 첫 곡 index=$beforeCount 에서 자동 재개"
     [void][EasyMusicWinampNative]::Ipc($window, $beforeCount, 121)
     [void][EasyMusicWinampNative]::Ipc($window, 0, 102)
     Start-Sleep -Milliseconds 250
     $autoResumed = $true
   }
   $afterIndex = [EasyMusicWinampNative]::Ipc($window, 0, 125)
   $afterState = [EasyMusicWinampNative]::Ipc($window, 0, 104)
   Add-BridgeLog "IPC_ENQUEUEFILE append 검증 성공: before=$beforeCount, added=$expectedCount, after=$afterCount, index=$afterIndex, state=$afterState, autoResumed=$autoResumed"
   [ordered]@{ ok = $true; count = $expectedCount; beforeCount = $beforeCount; afterCount = $afterCount; beforeIndex = $beforeIndex; afterIndex = $afterIndex; beforeState = $beforeState; afterState = $afterState; autoResumed = $autoResumed; playbackPreserved = (-not $autoResumed -and $afterIndex -eq $beforeIndex -and $afterState -eq $beforeState); logs = @($script:bridgeLogs) } | ConvertTo-Json -Compress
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
