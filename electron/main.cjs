const { app, BrowserWindow, ipcMain, shell } = require('electron');
const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const { Readable } = require('node:stream');
const { execFile, execFileSync } = require('node:child_process');
const { promisify } = require('node:util');
const execFileAsync = promisify(execFile);

app.setName('Easy Music');
const appRoot = path.resolve(__dirname, '..');
const winampBridgePath = app.isPackaged
  ? path.join(process.resourcesPath, 'winamp-ipc.ps1')
  : path.join(__dirname, 'winamp-ipc.ps1');
const youtubeAppReferer = 'https://com.ryoo.easymusic/';
const invidiousInstances = [
  'https://invidious.nerdvpn.de',
  'https://yt.chocolatemoo53.com',
  'https://invidious.tiekoetter.com',
  'https://inv.nadeko.net'
];
const mimeTypes = {
  '.html': 'text/html; charset=utf-8', '.js': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8', '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml', '.png': 'image/png', '.ico': 'image/x-icon',
  '.webmanifest': 'application/manifest+json'
};
let localServer;
let appUrl;
let mainWindow = null;
let winampQueueIds = [];
let winampQueueInitialized = false;

function findWinampPath() {
  const candidates = [
    path.join(process.env.ProgramFiles || 'C:\\Program Files', 'Winamp', 'winamp.exe'),
    path.join(process.env['ProgramFiles(x86)'] || 'C:\\Program Files (x86)', 'Winamp', 'winamp.exe'),
    path.join(process.env.LOCALAPPDATA || '', 'Programs', 'Winamp', 'winamp.exe'),
    path.join(process.env.APPDATA || '', 'Winamp', 'winamp.exe'),
    'C:\\Winamp\\winamp.exe',
    'D:\\Winamp\\winamp.exe'
  ];
  for (const key of [
    'HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\App Paths\\winamp.exe',
    'HKLM\\Software\\Microsoft\\Windows\\CurrentVersion\\App Paths\\winamp.exe',
    'HKLM\\Software\\WOW6432Node\\Microsoft\\Windows\\CurrentVersion\\App Paths\\winamp.exe'
  ]) {
    try {
      const output = execFileSync('reg.exe', ['query', key, '/ve'], { encoding: 'utf8', windowsHide: true });
      const match = output.match(/REG_SZ\s+(.+)$/mi);
      if (match) candidates.unshift(match[1].trim().replace(/^"|"$/g, ''));
    } catch {}
  }
  try {
    const discovered = execFileSync('powershell.exe', ['-NoLogo', '-NoProfile', '-Command',
      "$roots = @('HKCU:\\Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\*','HKLM:\\Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\*','HKLM:\\Software\\WOW6432Node\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\*'); Get-ItemProperty $roots -ErrorAction SilentlyContinue | Where-Object { $_.DisplayName -match 'Winamp' -and $_.InstallLocation } | ForEach-Object { Join-Path $_.InstallLocation 'winamp.exe' }"],
      { encoding: 'utf8', windowsHide: true, timeout: 7000 });
    candidates.unshift(...discovered.split(/\r?\n/).map(value => value.trim()).filter(Boolean));
  } catch {}
  try {
    const located = execFileSync('where.exe', ['winamp.exe'], { encoding: 'utf8', windowsHide: true });
    candidates.unshift(...located.split(/\r?\n/).map(value => value.trim()).filter(Boolean));
  } catch {}
  try {
    const runningPath = execFileSync('powershell.exe', ['-NoLogo', '-NoProfile', '-Command',
      '(Get-Process -Name winamp -ErrorAction SilentlyContinue | Select-Object -First 1 -ExpandProperty Path)'],
      { encoding: 'utf8', windowsHide: true, timeout: 5000 }).trim();
    if (runningPath) candidates.unshift(runningPath);
  } catch {}
  return candidates.find(candidate => candidate && fs.existsSync(candidate)) || null;
}


function winampPlaylistPath() { return path.join(app.getPath('downloads'), 'Easy_Music_Winamp_Playlist.m3u8'); }
function buildWinampPlaylist(items) {
  if (!appUrl) throw new Error('Easy Music 로컬 오디오 서버가 준비되지 않았습니다.');
  const valid = (Array.isArray(items) ? items : []).slice(0, 500).filter(item => /^[A-Za-z0-9_-]{11}$/.test(String(item?.id || '')));
  const lines = ['#EXTM3U'];
  for (const item of valid) {
    const id = String(item.id);
    const title = String(item.title || 'YouTube 음악').replace(/[\r\n\0]/g, ' ').slice(0, 240);
    const duration = Number(item.durationSeconds) > 0 ? Math.max(1, Math.min(86400, Math.round(Number(item.durationSeconds)))) : -1;
    lines.push('#EXTINF:' + duration + ',' + title);
    // Resolve a fresh AAC URL when Winamp requests the local relay URL.
    lines.push(new URL('winamp-audio/' + id + '.m4a', appUrl).toString());
  }
  return { content: '\uFEFF' + lines.join('\r\n') + '\r\n', count: valid.length, filePath: winampPlaylistPath() };
}
ipcMain.handle('winamp:write-playlist', async (_event, payload = {}) => {
  try {
    const playlist = buildWinampPlaylist(payload.items);
    fs.mkdirSync(path.dirname(playlist.filePath), { recursive: true });
    const tempPath = playlist.filePath + '.tmp';
    fs.writeFileSync(tempPath, playlist.content, 'utf8');
    fs.renameSync(tempPath, playlist.filePath);
    appendWinampDiagnostic('Winamp M3U 재생목록 생성: 곡 수=' + playlist.count + ', 경로=' + playlist.filePath);
    return { ok: true, count: playlist.count, path: playlist.filePath };
  } catch (error) {
    appendWinampDiagnostic('Winamp M3U 재생목록 생성 실패: ' + String(error.message || error));
    return { ok: false, error: String(error.message || error) };
  }
});
ipcMain.handle('winamp:open-playlist', async () => {
  const filePath = winampPlaylistPath();
  if (!fs.existsSync(filePath)) return { ok: false, error: 'Winamp 재생목록 파일이 아직 생성되지 않았습니다.' };
  const result = await runWinampBridge({ action: 'open-playlist', path: filePath });
  if (result?.ok) appendWinampDiagnostic('기존 Winamp 인스턴스에 M3U 파일 열기 요청: ' + filePath);
  return { ...result, path: filePath };
});
ipcMain.handle('winamp:show-playlist', () => {
  const filePath = winampPlaylistPath();
  if (!fs.existsSync(filePath)) return { ok: false, error: 'Winamp 재생목록 파일이 아직 생성되지 않았습니다.' };
  shell.showItemInFolder(filePath);
  return { ok: true, path: filePath };
});

function winampDiagnosticPath() { return path.join(app.getPath('userData'), 'winamp-diagnostics.log'); }
function appendWinampDiagnostic(lines) {
  const list = Array.isArray(lines) ? lines : [String(lines || '')];
  const text = list.filter(Boolean).map(line => '[' + new Date().toISOString() + '] ' + String(line)).join('\\r\\n') + '\\r\\n';
  try { fs.appendFileSync(winampDiagnosticPath(), text, 'utf8'); } catch (error) { console.error('Winamp log write failed:', error); }
}
async function runWinampBridge(data) {
  appendWinampDiagnostic('요청 시작: action=' + data.action + (Array.isArray(data.items) ? ', 곡 수=' + data.items.length : ''));
  if (process.platform !== 'win32') return { ok: false, error: 'Winamp 연동은 Windows에서만 사용할 수 있습니다.' };
  const winampPath = findWinampPath();
  if (!winampPath) return { ok: false, error: 'Winamp 설치 경로를 찾을 수 없습니다.' };
  if (!fs.existsSync(winampBridgePath)) {
    return { ok: false, error: 'Winamp 브리지 스크립트를 찾을 수 없습니다: ' + winampBridgePath };
  }
  const payload = Buffer.from(JSON.stringify({ ...data, winampPath }), 'utf8').toString('base64');
  try {
    // Invoke the script through a guarded PowerShell command so terminating script
    // errors are returned as structured JSON instead of disappearing into stderr.
    // This also forces UTF-8 for redirected output from Windows PowerShell 5.1.
    const quotedScriptPath = winampBridgePath.replace(/'/g, "''");
    const command = "$ErrorActionPreference='Stop'; [Console]::OutputEncoding=New-Object System.Text.UTF8Encoding($false); try { & '" +
      quotedScriptPath + "' -Payload '" + payload +
      "' } catch { $e=$_; $details=[ordered]@{ok=$false;error=[string]$e.Exception.Message;category=[string]$e.CategoryInfo;scriptStackTrace=[string]$e.ScriptStackTrace}; [Console]::Out.WriteLine(($details | ConvertTo-Json -Compress)); exit 0 }";
    const { stdout } = await execFileAsync('powershell.exe', [
      '-NoLogo', '-NoProfile', '-ExecutionPolicy', 'Bypass', '-Command', command
    ], { windowsHide: true, timeout: 30000, maxBuffer: 1024 * 1024, encoding: 'utf8' });
    const line = stdout.trim().split(/\r?\n/).filter(Boolean).pop();
    const result = line ? JSON.parse(line) : { ok: false, error: 'Winamp 응답이 비어 있습니다.' };
    appendWinampDiagnostic(['브리지 응답: ' + JSON.stringify({ action: data.action, ok: result.ok, count: result.count, beforeCount: result.beforeCount, afterCount: result.afterCount, error: result.error, category: result.category, scriptStackTrace: result.scriptStackTrace }), ...(Array.isArray(result.logs) ? result.logs : [])]);
    return result;
  } catch (error) {
    const message = String(error.stderr || error.message || error).trim();
    appendWinampDiagnostic('브리지 실행 예외: ' + message);
    return { ok: false, error: message };
  }
}

ipcMain.handle('winamp:sync', async (_event, payload = {}) => {
  if (!appUrl) return { ok: false, error: 'Easy Music 로컬 서버가 준비되지 않았습니다.' };
  const sourceItems = Array.isArray(payload.items) ? payload.items.slice(0, 500) : [];
  const items = sourceItems.filter(item => /^[A-Za-z0-9_-]{11}$/.test(String(item.id || ''))).map(item => {
    const id = String(item.id);
    return {
      id, url: new URL('winamp-audio/' + id + '.m4a', appUrl).toString(),
      title: String(item.title || 'YouTube 음악').slice(0, 240),
      length: Number(item.durationSeconds) > 0 ? Math.max(1, Math.min(86400, Math.round(Number(item.durationSeconds)))) : -1
    };
  });
  const ids = items.map(item => item.id);
  const replace = !winampQueueInitialized || Boolean(payload.force) || ids.length < winampQueueIds.length ||
    winampQueueIds.some((id, index) => ids[index] !== id);
  const additions = replace ? items : items.slice(winampQueueIds.length);
  if (replace) {
    const requestedIndex = Number.isInteger(payload.currentIndex) ? payload.currentIndex : -1;
    const playIndex = payload.playCurrent && requestedIndex >= 0 && requestedIndex < items.length ? requestedIndex : -1;
    const result = await runWinampBridge({
      action: 'sync', items, playIndex,
      seekSeconds: Math.max(0, Number(payload.seekSeconds) || 0)
    });
    if (!result.ok) return result;
  } else if (additions.length) {
    const result = await runWinampBridge({ action: 'append', items: additions });
    if (!result.ok) return result;
  }
  winampQueueIds = ids;
  winampQueueInitialized = true;
  return { ok: true, replace, added: additions.length };
});
ipcMain.handle('winamp:play', async (_event, payload = {}) => {
  const index = Number(payload.index);
  if (!Number.isInteger(index) || index < 0 || index >= winampQueueIds.length) {
    return { ok: false, error: '재생할 Winamp 목록 위치가 올바르지 않습니다.' };
  }
  return runWinampBridge({ action: 'play', index });
});
ipcMain.handle('winamp:toggle', () => runWinampBridge({ action: 'toggle' }));
ipcMain.handle('winamp:pause', () => runWinampBridge({ action: 'pause' }));
ipcMain.handle('winamp:volume', (_event, payload = {}) => {
  const volume = Math.max(0, Math.min(255, Math.round((Number(payload.volume) || 0) * 2.55)));
  return runWinampBridge({ action: 'volume', volume });
});
ipcMain.handle('winamp:status', () => runWinampBridge({ action: 'status' }));
ipcMain.handle('winamp:read-log', async () => {
  try { const filePath = winampDiagnosticPath(); return { ok: true, path: filePath, content: fs.existsSync(filePath) ? fs.readFileSync(filePath, 'utf8') : '' }; }
  catch (error) { return { ok: false, error: String(error.message || error) }; }
});

async function handleWinampAudio(req, res, videoId) {
  appendWinampDiagnostic("오디오 스트림 요청 시작: id=" + videoId + ", method=" + req.method + (req.headers.range ? ", range=" + req.headers.range : ""));
  if (!/^[A-Za-z0-9_-]{11}$/.test(videoId)) {
    res.writeHead(400, { 'Content-Type': 'text/plain; charset=utf-8' }).end('Invalid video id');
    return;
  }
  let lastError = 'Winamp에서 재생할 수 있는 AAC 오디오 스트림을 찾지 못했습니다.';
  for (const base of invidiousInstances) {
    try {
      const metadataResponse = await fetch(base + '/api/v1/videos/' + encodeURIComponent(videoId) + '?region=KR', {
        headers: { Accept: 'application/json' }
      });
      if (!metadataResponse.ok) { lastError = '음원 정보 요청 실패: HTTP ' + metadataResponse.status; appendWinampDiagnostic("음원 정보 응답 실패: " + base + ", HTTP " + metadataResponse.status); continue; }
      const metadata = await metadataResponse.json();
      const formats = Array.isArray(metadata.adaptiveFormats) ? metadata.adaptiveFormats : [];
      const audioFormats = formats.filter(format => /^audio\/mp4\b/i.test(String(format.type || '')) && format.url)
        .sort((a, b) => (Number(b.bitrate) || 0) - (Number(a.bitrate) || 0));
      if (!audioFormats.length) { lastError = 'Winamp 호환 AAC 오디오 형식이 없습니다.'; appendWinampDiagnostic("AAC 오디오 형식 없음: " + base + ", adaptiveFormats=" + formats.length); continue; }
      appendWinampDiagnostic("AAC 오디오 형식 확인: " + base + ", 후보=" + audioFormats.length);
      for (const format of audioFormats.slice(0, 2)) {
        const requestHeaders = {};
        if (req.headers.range) requestHeaders.Range = req.headers.range;
        const upstream = await fetch(format.url, {
          method: req.method === 'HEAD' ? 'HEAD' : 'GET', headers: requestHeaders, redirect: 'follow'
        });
        if (!upstream.ok) { lastError = '오디오 스트림 요청 실패: HTTP ' + upstream.status; appendWinampDiagnostic("상위 오디오 응답 실패: HTTP " + upstream.status + ", " + base); continue; }
        const headers = {
          'Content-Type': upstream.headers.get('content-type') || format.type || 'audio/mp4',
          'Cache-Control': 'no-store',
          'Accept-Ranges': upstream.headers.get('accept-ranges') || 'bytes'
        };
        for (const name of ['content-length', 'content-range', 'etag', 'last-modified']) {
          const value = upstream.headers.get(name);
          if (value) headers[name] = value;
        }
        appendWinampDiagnostic("오디오 스트림 연결 성공: HTTP " + upstream.status + ", type=" + headers["Content-Type"] + ", length=" + (headers["content-length"] || "unknown"));
        res.writeHead(upstream.status, headers);
        if (req.method === 'HEAD' || !upstream.body) { res.end(); return; }
        const stream = Readable.fromWeb(upstream.body);
        stream.on('error', () => res.destroy());
        res.on('close', () => { if (!res.writableEnded) stream.destroy(); });
        stream.pipe(res);
        return;
      }
    } catch (error) { lastError = String(error.message || error); appendWinampDiagnostic("오디오 스트림 처리 예외: " + base + ", " + lastError); }
  }
  appendWinampDiagnostic("오디오 스트림 최종 실패: id=" + videoId + ", " + lastError);
  res.writeHead(502, { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store' });
  res.end(lastError);
}

function startLocalServer() {
  return new Promise((resolve, reject) => {
    localServer = http.createServer((req, res) => {
      let pathname;
      try { pathname = decodeURIComponent(new URL(req.url, 'http://127.0.0.1').pathname); }
      catch { res.writeHead(400).end('Bad request'); return; }
      if (pathname.startsWith('/winamp-audio/')) {
        void handleWinampAudio(req, res, pathname.slice('/winamp-audio/'.length).replace(/\.m4a$/i, ''));
        return;
      }
      if (pathname === '/') pathname = '/index.html';
      const filePath = path.resolve(appRoot, '.' + pathname);
      const relative = path.relative(appRoot, filePath);
      if (relative.startsWith('..') || path.isAbsolute(relative)) { res.writeHead(403).end('Forbidden'); return; }
      fs.readFile(filePath, (error, data) => {
        if (error) { res.writeHead(error.code === 'ENOENT' ? 404 : 500).end('Not found'); return; }
        res.writeHead(200, {
          'Content-Type': mimeTypes[path.extname(filePath).toLowerCase()] || 'application/octet-stream',
          'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff'
        });
        res.end(data);
      });
    });
    localServer.once('error', reject);
    localServer.listen(0, '127.0.0.1', () => {
      const address = localServer.address();
      appUrl = 'http://127.0.0.1:' + address.port + '/';
      resolve();
    });
  });
}

function createWindow() {
  const win = new BrowserWindow({
    width: 1180, height: 820, minWidth: 360, minHeight: 600,
    title: 'Easy Music', autoHideMenuBar: true, backgroundColor: '#101126',
    icon: path.join(__dirname, '..', 'assets', 'app-icon.png'),
    webPreferences: {
      preload: path.join(__dirname, 'preload.cjs'),
      contextIsolation: true, nodeIntegration: false, sandbox: true,
      autoplayPolicy: 'no-user-gesture-required'
    }
  });
  mainWindow = win;
  win.on('closed', () => { if (mainWindow === win) mainWindow = null; });
  win.webContents.session.webRequest.onBeforeSendHeaders({
    urls: [
      'https://www.youtube.com/*', 'https://youtube.com/*', 'https://*.youtube.com/*',
      'https://*.youtube-nocookie.com/*', 'https://*.ytimg.com/*', 'https://*.googlevideo.com/*'
    ]
  }, (details, callback) => {
    const requestHeaders = { ...details.requestHeaders, Referer: youtubeAppReferer };
    callback({ requestHeaders });
  });
  win.loadURL(appUrl);
}

const hasSingleInstanceLock = app.requestSingleInstanceLock();
if (!hasSingleInstanceLock) {
  app.quit();
} else {
  app.on('second-instance', () => {
    if (!mainWindow) return;
    if (mainWindow.isMinimized()) mainWindow.restore();
    mainWindow.show();
    mainWindow.focus();
  });
  app.whenReady().then(async () => {
    await startLocalServer();
    createWindow();
    app.on('activate', () => {
      if (BrowserWindow.getAllWindows().length === 0) createWindow();
    });
  }).catch(error => {
    console.error('Easy Music local server failed:', error);
    app.quit();
  });
}
app.on('window-all-closed', () => { if (process.platform !== 'darwin') app.quit(); });
app.on('before-quit', () => {
  if (localServer) {
    localServer.closeAllConnections();
    localServer.close();
    localServer = null;
  }
});
