$ErrorActionPreference = "Stop"
$root = [System.IO.Path]::GetFullPath($PSScriptRoot)
$listener = [System.Net.Sockets.TcpListener]::new([System.Net.IPAddress]::Loopback, 0)
$profileRoot = Join-Path $env:TEMP ("EasyMusic-" + [guid]::NewGuid().ToString("N"))
$browserProcess = $null
$listener.Start()
$port = $listener.LocalEndpoint.Port
$url = "http://127.0.0.1:$port/"
$mime = @{
  ".html" = "text/html; charset=utf-8"
  ".js" = "application/javascript; charset=utf-8"
  ".css" = "text/css; charset=utf-8"
  ".json" = "application/json; charset=utf-8"
  ".svg" = "image/svg+xml"
  ".png" = "image/png"
  ".ico" = "image/x-icon"
  ".webmanifest" = "application/manifest+json"
}

try {
  # Use a private browser profile so this Easy Music window never attaches to
  # or terminates the user's normal Chrome/Edge session.
  $browserCandidates = @(
    "$env:ProgramFiles\Google\Chrome\Application\chrome.exe",
    "${env:ProgramFiles(x86)}\Google\Chrome\Application\chrome.exe",
    "$env:LOCALAPPDATA\Google\Chrome\Application\chrome.exe",
    "${env:ProgramFiles(x86)}\Microsoft\Edge\Application\msedge.exe",
    "$env:ProgramFiles\Microsoft\Edge\Application\msedge.exe"
  )
  $browserPath = $browserCandidates | Where-Object { -not [string]::IsNullOrWhiteSpace($_) -and [System.IO.File]::Exists($_) } | Select-Object -First 1
  if (-not $browserPath) {
    throw "Google Chrome 또는 Microsoft Edge를 찾을 수 없습니다."
  }

  New-Item -ItemType Directory -Path $profileRoot -Force | Out-Null
  $browserProcess = Start-Process -FilePath $browserPath -ArgumentList @(
    "--app=$url",
    "--user-data-dir=`"$profileRoot`"",
    "--no-first-run",
    "--disable-background-mode",
    "--disable-session-crashed-bubble"
  ) -PassThru

  # Serve only while the dedicated Easy Music browser process is alive.
  while ($true) {
    $browserProcess.Refresh()
    if ($browserProcess.HasExited) { break }
    if (-not $listener.Pending()) {
      Start-Sleep -Milliseconds 25
      continue
    }

    $client = $listener.AcceptTcpClient()
    try {
      $client.ReceiveTimeout = 1200
      $client.SendTimeout = 5000
      $stream = $client.GetStream()
      $reader = [System.IO.StreamReader]::new($stream, [System.Text.Encoding]::ASCII, $false, 1024, $true)
      $requestLine = $reader.ReadLine()
      if ([string]::IsNullOrWhiteSpace($requestLine)) { continue }
      while ($true) {
        $headerLine = $reader.ReadLine()
        if ($null -eq $headerLine -or $headerLine.Length -eq 0) { break }
      }
      $parts = $requestLine.Split(" ")
      if ($parts.Length -lt 2 -or ($parts[0] -ne "GET" -and $parts[0] -ne "HEAD")) {
        $status = "405 Method Not Allowed"
        $body = [System.Text.Encoding]::UTF8.GetBytes("Method not allowed")
        $contentType = "text/plain; charset=utf-8"
      } else {
        $uri = [System.Uri]::new("http://127.0.0.1" + $parts[1])
        $relative = [System.Uri]::UnescapeDataString($uri.AbsolutePath.TrimStart("/"))
        if ([string]::IsNullOrWhiteSpace($relative)) { $relative = "index.html" }
        $candidate = [System.IO.Path]::GetFullPath([System.IO.Path]::Combine($root, $relative))
        $rootPrefix = $root.TrimEnd([System.IO.Path]::DirectorySeparatorChar) + [System.IO.Path]::DirectorySeparatorChar
        if (-not $candidate.StartsWith($rootPrefix, [System.StringComparison]::OrdinalIgnoreCase) -or -not [System.IO.File]::Exists($candidate)) {
          $status = "404 Not Found"
          $body = [System.Text.Encoding]::UTF8.GetBytes("Not found")
          $contentType = "text/plain; charset=utf-8"
        } else {
          $status = "200 OK"
          $body = [System.IO.File]::ReadAllBytes($candidate)
          $extension = [System.IO.Path]::GetExtension($candidate).ToLowerInvariant()
          $contentType = if ($mime.ContainsKey($extension)) { $mime[$extension] } else { "application/octet-stream" }
        }
      }
      $head = "HTTP/1.1 $status`r`nContent-Type: $contentType`r`nContent-Length: $($body.Length)`r`nCache-Control: no-store`r`nReferrer-Policy: strict-origin-when-cross-origin`r`nConnection: close`r`n`r`n"
      $headBytes = [System.Text.Encoding]::ASCII.GetBytes($head)
      $stream.Write($headBytes, 0, $headBytes.Length)
      if ($parts[0] -ne "HEAD" -and $body.Length -gt 0) { $stream.Write($body, 0, $body.Length) }
      $stream.Flush()
    } catch {
      Write-Host "Request handling error: $($_.Exception.Message)"
    } finally {
      $client.Close()
    }
  }
} finally {
  # The browser may leave helper processes alive briefly after its window closes.
  # Match only this launch's unique profile; never touch the user's normal browser.
  try {
    $ownedProcesses = @(Get-CimInstance Win32_Process -ErrorAction SilentlyContinue |
      Where-Object { $_.CommandLine -and $_.CommandLine.Contains($profileRoot) })
    foreach ($owned in $ownedProcesses) {
      # /T terminates Chromium's complete child-process tree, releasing profile locks.
      & taskkill.exe /PID $owned.ProcessId /T /F 2>$null | Out-Null
    }
    $deadline = [DateTime]::UtcNow.AddSeconds(8)
    do {
      Start-Sleep -Milliseconds 150
      $remaining = @(Get-CimInstance Win32_Process -ErrorAction SilentlyContinue |
        Where-Object { $_.CommandLine -and $_.CommandLine.Contains($profileRoot) })
    } while ($remaining.Count -gt 0 -and [DateTime]::UtcNow -lt $deadline)
  } catch {
    Write-Host "Browser cleanup warning: $($_.Exception.Message)"
  } finally {
    $listener.Stop()
    if (Test-Path $profileRoot) {
      # Retry briefly because Windows may release the final handle asynchronously.
      for ($attempt = 0; $attempt -lt 8 -and (Test-Path $profileRoot); $attempt++) {
        try {
          Remove-Item -LiteralPath $profileRoot -Recurse -Force -ErrorAction Stop
        } catch {
          Start-Sleep -Milliseconds 250
        }
      }
    }
  }
}
