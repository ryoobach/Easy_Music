param([Parameter(Mandatory = $true)][string]$Payload)
$ErrorActionPreference = 'Stop'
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
        return SendMessage(hwnd, 0x0400, new IntPtr(wParam), new IntPtr(command)).ToInt32();
    }
    public static void Enqueue(IntPtr hwnd, string url, string title, int length) {
        IntPtr filePtr = Marshal.StringToHGlobalUni(url);
        IntPtr titlePtr = Marshal.StringToHGlobalUni(title);
        IntPtr structPtr = IntPtr.Zero;
        try {
            EnqueueFileWithMetaStructW item = new EnqueueFileWithMetaStructW();
            item.filename = filePtr; item.title = titlePtr; item.length = length;
            structPtr = Marshal.AllocHGlobal(Marshal.SizeOf(typeof(EnqueueFileWithMetaStructW)));
            Marshal.StructureToPtr(item, structPtr, false);
            SendMessage(hwnd, 0x0400, structPtr, new IntPtr(1100));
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
$action = [string]$data.action
$window = Find-WinampWindow
if ($action -ne 'status' -and $window -eq [IntPtr]::Zero) { $window = Ensure-WinampWindow }
if ($action -eq 'status' -and $window -eq [IntPtr]::Zero) {
  [ordered]@{ ok = $false; error = 'Winamp가 실행 중이 아닙니다.' } | ConvertTo-Json -Compress
  exit 0
}
switch ($action) {
  'sync' {
    [void][EasyMusicWinampNative]::Ipc($window, 0, 101)
    foreach ($item in @($data.items)) {
      [EasyMusicWinampNative]::Enqueue($window, [string]$item.url, [string]$item.title, [int]$item.length)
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
    [ordered]@{ ok = $true; count = @($data.items).Count } | ConvertTo-Json -Compress
  }
  'append' {
    foreach ($item in @($data.items)) {
      [EasyMusicWinampNative]::Enqueue($window, [string]$item.url, [string]$item.title, [int]$item.length)
    }
    [ordered]@{ ok = $true; count = @($data.items).Count } | ConvertTo-Json -Compress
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
