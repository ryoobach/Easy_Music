param([Parameter(Mandatory = $true)][string]$Payload)
$ErrorActionPreference = 'Stop'
$script:bridgeLogs = [System.Collections.Generic.List[string]]::new()
function Add-BridgeLog([string]$Message) { $script:bridgeLogs.Add((Get-Date -Format 'yyyy-MM-dd HH:mm:ss.fff') + ' ' + $Message) }

$data = [Text.Encoding]::UTF8.GetString([Convert]::FromBase64String($Payload)) | ConvertFrom-Json
Add-Type -TypeDefinition @'
using System;
using System.Text;
using System.Runtime.InteropServices;

public static class EasyMusicWinampNative {
    [DllImport("user32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
    public static extern IntPtr FindWindow(string className, string windowName);

    [DllImport("user32.dll", EntryPoint = "SendMessageW", CharSet = CharSet.Unicode)]
    public static extern IntPtr SendMessage(IntPtr hwnd, uint message, IntPtr wParam, IntPtr lParam);

    [DllImport("user32.dll", EntryPoint = "PostMessageW", CharSet = CharSet.Unicode)]
    public static extern bool PostMessage(IntPtr hwnd, uint message, IntPtr wParam, IntPtr lParam);

    [DllImport("kernel32.dll", SetLastError = true)]
    public static extern IntPtr GlobalAlloc(uint uFlags, UIntPtr dwBytes);

    [DllImport("kernel32.dll", SetLastError = true)]
    public static extern IntPtr GlobalLock(IntPtr hMem);

    [DllImport("kernel32.dll", SetLastError = true)]
    public static extern bool GlobalUnlock(IntPtr hMem);

    public static int Ipc(IntPtr hwnd, int wParam, int command) {
        return unchecked((int)SendMessage(hwnd, 0x0400, new IntPtr(wParam), new IntPtr(command)).ToInt64());
    }

    public static bool DropFiles(IntPtr hwnd, string[] paths) {
        if (hwnd == IntPtr.Zero || paths == null || paths.Length == 0) return false;
        string joined = string.Join("\0", paths) + "\0\0";
        byte[] pathBytes = Encoding.Unicode.GetBytes(joined);
        int headerSize = 20; // sizeof(DROPFILES)
        int totalSize = headerSize + pathBytes.Length;
        IntPtr hGlobal = GlobalAlloc(0x0042, new UIntPtr((uint)totalSize)); // GHND
        if (hGlobal == IntPtr.Zero) return false;
        IntPtr ptr = GlobalLock(hGlobal);
        if (ptr == IntPtr.Zero) return false;
        try {
            Marshal.WriteInt32(ptr, 0, headerSize); // pFiles offset
            Marshal.WriteInt32(ptr, 4, 0);          // pt.x
            Marshal.WriteInt32(ptr, 8, 0);          // pt.y
            Marshal.WriteInt32(ptr, 12, 0);         // fNC
            Marshal.WriteInt32(ptr, 16, 1);         // fWide = TRUE (Unicode)
            Marshal.Copy(pathBytes, 0, IntPtr.Add(ptr, headerSize), pathBytes.Length);
        } finally {
            GlobalUnlock(hGlobal);
        }
        return PostMessage(hwnd, 0x0233, hGlobal, IntPtr.Zero); // WM_DROPFILES
    }
}
'@

function Find-WinampWindow {
  $window = [EasyMusicWinampNative]::FindWindow('Winamp v1.x', $null)
  if ($window -eq [IntPtr]::Zero) { $window = [EasyMusicWinampNative]::FindWindow($null, 'Winamp') }
  if ($window -eq [IntPtr]::Zero) {
    $process = Get-Process -Name winamp, wacup -ErrorAction SilentlyContinue |
      Where-Object { $_.MainWindowHandle -ne [IntPtr]::Zero } | Select-Object -First 1
    if ($process) { $window = [IntPtr]$process.MainWindowHandle }
  }
  return $window
}

function Ensure-WinampWindow {
  $window = Find-WinampWindow
  if ($window -ne [IntPtr]::Zero) { return $window }
  if (-not $data.winampPath -or -not (Test-Path -LiteralPath $data.winampPath)) { throw 'Winamp 실행 파일을 찾을 수 없습니다.' }
  Start-Process -FilePath $data.winampPath | Out-Null
  for ($attempt = 0; $attempt -lt 80; $attempt++) {
    Start-Sleep -Milliseconds 250
    $window = Find-WinampWindow
    if ($window -ne [IntPtr]::Zero) { return $window }
  }
  throw 'Winamp 창이 제한 시간 안에 준비되지 않았습니다.'
}

function Wait-WinampPlaylistCount([IntPtr]$Window, [int]$Expected, [int]$TimeoutMilliseconds = 4500) {
  $deadline = [DateTime]::UtcNow.AddMilliseconds($TimeoutMilliseconds)
  $actual = [EasyMusicWinampNative]::Ipc($Window, 0, 124)
  while ($actual -lt $Expected -and [DateTime]::UtcNow -lt $deadline) {
    Start-Sleep -Milliseconds 120
    $actual = [EasyMusicWinampNative]::Ipc($Window, 0, 124)
  }
  return $actual
}

$action = [string]$data.action
$window = Find-WinampWindow
if ($action -ne 'status' -and $window -eq [IntPtr]::Zero) { $window = Ensure-WinampWindow }
if ($action -eq 'status' -and $window -eq [IntPtr]::Zero) {
  [ordered]@{ ok = $false; error = 'Winamp가 실행 중이 아닙니다.' } | ConvertTo-Json -Compress
  exit 0
}

switch ($action) {
  'sync' {
    $items = @($data.items)
    $beforeCount = [EasyMusicWinampNative]::Ipc($window, 0, 124)
    Add-BridgeLog "SYNC 시작: 요청 곡 수=$($items.Count), 기존 Winamp 목록=$beforeCount"
    [void][EasyMusicWinampNative]::Ipc($window, 0, 101)
    Start-Sleep -Milliseconds 100
    $urls = @($items | ForEach-Object { [string]$_.url } | Where-Object { $_ })
    if ($urls.Count -gt 0) {
      [void][EasyMusicWinampNative]::DropFiles($window, $urls)
    }
    $afterCount = Wait-WinampPlaylistCount $window $items.Count 4500
    Add-BridgeLog "SYNC 완료: Winamp 목록 곡 수=$afterCount"
    if ($afterCount -ne $items.Count) {
      [ordered]@{ ok = $false; count = $items.Count; beforeCount = $beforeCount; afterCount = $afterCount; error = "Winamp 목록 검증 실패: 요청 $($items.Count)곡, 실제 $afterCount곡"; logs = @($script:bridgeLogs) } | ConvertTo-Json -Compress
      exit 0
    }
    $index = [int]$data.playIndex
    if ($index -ge 0 -and @($data.items).Count -gt $index) {
      [void][EasyMusicWinampNative]::Ipc($window, $index, 121)
      [void][EasyMusicWinampNative]::Ipc($window, 0, 102)
      Start-Sleep -Milliseconds 250
      $seekSeconds = [Math]::Max(0, [double]$data.seekSeconds)
      if ($seekSeconds -gt 0) {
        $seekMilliseconds = [int][Math]::Min(2147483647, [Math]::Round($seekSeconds * 1000))
        [void][EasyMusicWinampNative]::Ipc($window, $seekMilliseconds, 106)
      }
    }
    [ordered]@{ ok = $true; count = $items.Count; beforeCount = $beforeCount; afterCount = $afterCount; logs = @($script:bridgeLogs) } | ConvertTo-Json -Compress
  }
  'append' {
    $items = @($data.items)
    $beforeCount = [EasyMusicWinampNative]::Ipc($window, 0, 124)
    Add-BridgeLog "APPEND 시작: 요청 곡 수=$($items.Count), 기존 Winamp 목록=$beforeCount"
    $urls = @($items | ForEach-Object { [string]$_.url } | Where-Object { $_ })
    if ($urls.Count -gt 0) {
      [void][EasyMusicWinampNative]::DropFiles($window, $urls)
    }
    $afterCount = Wait-WinampPlaylistCount $window ($beforeCount + $items.Count) 4500
    Add-BridgeLog "APPEND 완료: Winamp 목록 곡 수=$afterCount"
    if ($afterCount -lt ($beforeCount + $items.Count)) {
      [ordered]@{ ok = $false; count = $items.Count; beforeCount = $beforeCount; afterCount = $afterCount; error = "Winamp 목록 검증 실패: 추가 요청 $($items.Count)곡, 실제 증가 $($afterCount - $beforeCount)곡"; logs = @($script:bridgeLogs) } | ConvertTo-Json -Compress
      exit 0
    }
    [void][EasyMusicWinampNative]::Ipc($window, 0, 2)
    [ordered]@{ ok = $true; count = $items.Count; beforeCount = $beforeCount; afterCount = $afterCount; logs = @($script:bridgeLogs) } | ConvertTo-Json -Compress
  }
  'append-playlist' {
    $playlistPath = [string]$data.path
    if (-not $playlistPath -or -not (Test-Path -LiteralPath $playlistPath)) { throw '추가할 M3U 재생목록 파일을 찾을 수 없습니다.' }
    $expectedCount = [Math]::Max(0, [int]$data.expectedCount)
    $beforeCount = [EasyMusicWinampNative]::Ipc($window, 0, 124)
    [void][EasyMusicWinampNative]::DropFiles($window, @($playlistPath))
    Add-BridgeLog "M3U 뒤에 추가(WM_DROPFILES): path=$playlistPath; 요청 곡 수=$expectedCount; 기존 목록=$beforeCount"
    $afterCount = Wait-WinampPlaylistCount $window ($beforeCount + $expectedCount) 5000
    if ($afterCount -lt ($beforeCount + $expectedCount)) {
      [ordered]@{ ok = $false; count = $expectedCount; beforeCount = $beforeCount; afterCount = $afterCount; error = "Winamp 목록 추가 확인 실패: 요청 $expectedCount곡, 실제 증가 $($afterCount - $beforeCount)곡"; logs = @($script:bridgeLogs) } | ConvertTo-Json -Compress
      exit 0
    }
    [ordered]@{ ok = $true; count = $expectedCount; beforeCount = $beforeCount; afterCount = $afterCount; logs = @($script:bridgeLogs) } | ConvertTo-Json -Compress
  }
  'open-playlist' {
    $playlistPath = [string]$data.path
    if (-not $playlistPath -or -not (Test-Path -LiteralPath $playlistPath)) { throw 'Winamp M3U 재생목록 파일을 찾을 수 없습니다.' }
    $expectedCount = [Math]::Max(0, [int]$data.expectedCount)
    [void][EasyMusicWinampNative]::Ipc($window, 0, 101)
    Start-Sleep -Milliseconds 100
    [void][EasyMusicWinampNative]::DropFiles($window, @($playlistPath))
    Add-BridgeLog "M3U 파일 전달(WM_DROPFILES): path=$playlistPath; 기대 곡 수=$expectedCount"
    $count = Wait-WinampPlaylistCount $window $expectedCount 5000
    Add-BridgeLog "M3U 로드 확인: 기대 곡 수=$expectedCount; 실제 Winamp 목록=$count"
    if ($expectedCount -gt 0 -and $count -ne $expectedCount) {
      [ordered]@{ ok = $false; count = $count; error = "M3U 목록 로드 실패: 기대 $expectedCount곡, 실제 $count곡"; logs = @($script:bridgeLogs) } | ConvertTo-Json -Compress
      exit 0
    }
    $playIndex = [int]$data.playIndex
    if ($playIndex -ge 0 -and $playIndex -lt $count) {
      [void][EasyMusicWinampNative]::Ipc($window, $playIndex, 121)
      [void][EasyMusicWinampNative]::Ipc($window, 0, 102)
      $seekSeconds = [Math]::Max(0, [double]$data.seekSeconds)
      if ($seekSeconds -gt 0) {
        Start-Sleep -Milliseconds 300
        $seekMilliseconds = [int][Math]::Min(2147483647, [Math]::Round($seekSeconds * 1000))
        [void][EasyMusicWinampNative]::Ipc($window, $seekMilliseconds, 106)
      }
    }
    [ordered]@{ ok = ($expectedCount -eq 0 -or $count -eq $expectedCount); count = $count; logs = @($script:bridgeLogs) } | ConvertTo-Json -Compress
  }
  'show-playlist-window' {
    [void][EasyMusicWinampNative]::Ipc($window, 0, 2)
    [ordered]@{ ok = $true; action = 'show-playlist-window'; logs = @($script:bridgeLogs) } | ConvertTo-Json -Compress
  }
