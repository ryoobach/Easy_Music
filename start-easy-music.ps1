$ErrorActionPreference = "Stop"
$root = [System.IO.Path]::GetFullPath($PSScriptRoot)
$listener = [System.Net.Sockets.TcpListener]::new([System.Net.IPAddress]::Loopback, 0)
$listener.Start()
$port = $listener.LocalEndpoint.Port
$url = "http://127.0.0.1:$port/"
Write-Host "Easy Music is running at $url"
Write-Host "Keep this window open. Closing it will stop the Easy Music web server."
Start-Process $url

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
  while ($true) {
    $client = $listener.AcceptTcpClient()
    try {
      # Ignore speculative browser preconnects quickly instead of blocking the
      # single-threaded local server while waiting indefinitely for a request.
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
  $listener.Stop()
}
