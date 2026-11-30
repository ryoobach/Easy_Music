param([Parameter(Mandatory = $true)][string]$Payload)
$ErrorActionPreference = 'Stop'
$script:bridgeLogs = [System.Collections.Generic.List[string]]::new()
function Add-BridgeLog([string]$Message) { $script:bridgeLogs.Add((Get-Date -Format 'yyyy-MM-dd HH:mm:ss.fff') + ' ' + $Message) }
# Winamp IPC_ENQUEUEFILEW (Unicode playlist entry) uses command value 1100.
$data = [Text.Encoding]::UTF8.GetString([Convert]::FromBase64String($Payload)) | ConvertFrom-Json
Add-Type -TypeDefinition @'
using System;
using System.Runtime.InteropServices;
public static class EasyMusicWinampNative {
    [StructLayout(LayoutKind.Sequential)]
    public struct EnqueueFileWithMetaStructW {
        public IntPtr filename;
        public IntPtr title;
        public int length;
    }
    [DllImport("user32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
    public static extern IntPtr FindWindow(string className, string windowName);
    [DllImport("user32.dll", EntryPoint = "SendMessageW", CharSet = CharSet.Unicode)]
    public static extern IntPtr SendMessage(IntPtr hwnd, uint message, IntPtr wParam, IntPtr lParam);
    public static int Ipc(IntPtr hwnd, int wParam, int command) {
        // SendMessage returns pointer-sized LRESULT. Winamp IPC values are 32-bit; preserve the low 32 bits without IntPtr.ToInt32() overflow on x64.
        return unchecked((int)SendMessage(hwnd, 0x0400, new IntPtr(wParam), new IntPtr(command)).ToInt64());
    }
    public static long Enqueue(IntPtr hwnd, string url, string title, int length) {
        IntPtr filePtr = Marshal.StringToHGlobalUni(url);
        IntPtr titlePtr = Marshal.StringToHGlobalUni(title);
        IntPtr structPtr = IntPtr.Zero;
        try {
            EnqueueFileWithMetaStructW item = new EnqueueFileWithMetaStructW();
            item.filename = filePtr; item.title = titlePtr; item.length = length;
            structPtr = Marshal.AllocHGlobal(Marshal.SizeOf(typeof(EnqueueFileWithMetaStructW)));
            Marshal.StructureToPtr(item, structPtr, false);
            return SendMessage(hwnd, 0x0400, structPtr, new IntPtr(1100)).ToInt64();
        } finally {
            if (structPtr != IntPtr.Zero) Marshal.FreeHGlobal(structPtr);
            Marshal.FreeHGlobal(filePtr); Marshal.FreeHGlobal(titlePtr);
        }
    }
}
'@
function Find-WinampWindow {
  $window = [EasyMusicWinampNative]::FindWindow('Winamp v1.x', $null)
  if ($window -eq [IntPtr]::Zero) { $window = [EasyMusicWinampNative]::FindWindow($null, 'Winamp') }
  if ($window -eq [IntPtr]::Zero) {
    $process = Get-Process -Name winamp -ErrorAction SilentlyContinue |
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
function Wait-WinampPlaylistCount([IntPtr]$Window, [int]$Expected, [int]$TimeoutMilliseconds = 2000) {
  $deadline = [DateTime]::UtcNow.AddMilliseconds($TimeoutMilliseconds)
  $actual = [EasyMusicWinampNative]::Ipc($Window, 0, 124)
  while ($actual -lt $Expected -and [DateTime]::UtcNow -lt $deadline) {
    Start-Sleep -Milliseconds 100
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
    foreach ($item in $items) {
      $title = [string]$item.title
      $result = [EasyMusicWinampNative]::Enqueue($window, [string]$item.url, $title, [int]$item.length)
      Add-BridgeLog "곡 전달 호출: title=$title; length=$([int]$item.length); IPC 결과=$result"
    }
    $afterCount = Wait-WinampPlaylistCount $window $items.Count 2000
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
    foreach ($item in $items) {
      $title = [string]$item.title
      $result = [EasyMusicWinampNative]::Enqueue($window, [string]$item.url, $title, [int]$item.length)
      Add-BridgeLog "곡 추가 호출: title=$title; length=$([int]$item.length); IPC 결과=$result"
    }
    Start-Sleep -Milliseconds 300
    $afterCount = [EasyMusicWinampNative]::Ipc($window, 0, 124)
    Add-BridgeLog "APPEND 완료: Winamp 목록 곡 수=$afterCount"
    if ($afterCount -lt ($beforeCount + $items.Count)) {
      [ordered]@{ ok = $false; count = $items.Count; beforeCount = $beforeCount; afterCount = $afterCount; error = "Winamp 목록 검증 실패: 추가 요청 $($items.Count)곡, 실제 증가 $($afterCount - $beforeCount)곡"; logs = @($script:bridgeLogs) } | ConvertTo-Json -Compress
      exit 0
    }
    [ordered]@{ ok = $true; count = $items.Count; beforeCount = $beforeCount; afterCount = $afterCount; logs = @($script:bridgeLogs) } | ConvertTo-Json -Compress
  }
  'open-playlist' {
    $playlistPath = [string]$data.path
    if (-not $playlistPath -or -not (Test-Path -LiteralPath $playlistPath)) { throw 'Winamp M3U 재생목록 파일을 찾을 수 없습니다.' }
    [void][EasyMusicWinampNative]::Ipc($window, 0, 101)
    $result = [EasyMusicWinampNative]::Enqueue($window, $playlistPath, 'Easy Music 재생목록', -1)
    Add-BridgeLog "M3U 파일 전달: path=$playlistPath; IPC 결과=$result"
    Start-Sleep -Milliseconds 350
    $count = [EasyMusicWinampNative]::Ipc($window, 0, 124)
    if ($count -gt 0) {
      [void][EasyMusicWinampNative]::Ipc($window, 0, 121)
      [void][EasyMusicWinampNative]::Ipc($window, 0, 102)
    }
    [ordered]@{ ok = ($count -gt 0); count = $count; error = $(if ($count -le 0) { 'Winamp가 M3U 파일의 곡을 목록에 추가하지 못했습니다.' } else { $null }); logs = @($script:bridgeLogs) } | ConvertTo-Json -Compress
  }
  'play' {
    $index = [int]$data.index
    [void][EasyMusicWinampNative]::Ipc($window, $index, 121)
    [void][EasyMusicWinampNative]::Ipc($window, 0, 102)
    [ordered]@{ ok = $true; index = $index } | ConvertTo-Json -Compress
  }
  'pause' {
    if ([EasyMusicWinampNative]::Ipc($window, 0, 104) -eq 1) {
      [void][EasyMusicWinampNative]::SendMessage($window, 0x0111, [IntPtr]40046, [IntPtr]::Zero)
    }
    [ordered]@{ ok = $true } | ConvertTo-Json -Compress
  }
  'toggle' {
    if ([EasyMusicWinampNative]::Ipc($window, 0, 104) -eq 1) {
      [void][EasyMusicWinampNative]::SendMessage($window, 0x0111, [IntPtr]40046, [IntPtr]::Zero)
    } else {
      [void][EasyMusicWinampNative]::Ipc($window, 0, 102)
    }
    [ordered]@{ ok = $true } | ConvertTo-Json -Compress
  }
  'volume' {
    $volume = [Math]::Max(0, [Math]::Min(255, [int]$data.volume))
    [void][EasyMusicWinampNative]::Ipc($window, $volume, 122)
    [ordered]@{ ok = $true; volume = $volume } | ConvertTo-Json -Compress
  }
  'status' {
    $state = [EasyMusicWinampNative]::Ipc($window, 0, 104)
    $index = [EasyMusicWinampNative]::Ipc($window, 0, 125)
    $volume = [EasyMusicWinampNative]::Ipc($window, -666, 122)
    $positionMilliseconds = [EasyMusicWinampNative]::Ipc($window, 0, 105)
    # IPC_GETOUTPUTTIME (mode 0) returns milliseconds, while the renderer seeks in seconds.
    $positionSeconds = [Math]::Max(0, [double]$positionMilliseconds / 1000.0)
    [ordered]@{ ok = $true; playing = ($state -eq 1); paused = ($state -eq 3); index = $index; volume = $volume; positionSeconds = $positionSeconds } | ConvertTo-Json -Compress
  }
  default { throw "지원하지 않는 Winamp 작업입니다: $action" }
}
