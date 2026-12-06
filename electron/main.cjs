const { app, BrowserWindow, ipcMain, shell, nativeImage, safeStorage } = require('electron');
const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const { Readable } = require('node:stream');
const { execFile, execFileSync, spawn } = require('node:child_process');
const { promisify } = require('node:util');
const execFileAsync = promisify(execFile);

app.setName('Easy Music');

// Keep Chromium media and renderer work active when the Easy Music window is
// fully occluded by another application window (for example, a browser).
app.commandLine.appendSwitch('disable-backgrounding-occluded-windows');
app.commandLine.appendSwitch('disable-renderer-backgrounding');
const appRoot = path.resolve(__dirname, '..');
const winampBridgePath = app.isPackaged
  ? path.join(process.resourcesPath, 'winamp-ipc.ps1')
  : path.join(__dirname, 'winamp-ipc.ps1');
const nativeDragHelperPath = app.isPackaged
  ? path.join(process.resourcesPath, 'EasyMusicNativeDrag.exe')
  : path.join(__dirname, 'native-drag', 'publish', 'EasyMusicNativeDrag.exe');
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
let winampBackgroundSyncPromise = Promise.resolve();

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

const ytDlpAudioUrlCache = new Map();
function winampDefaultPlaylistDirectory() {
  const roaming = process.env.APPDATA || path.join(require('node:os').homedir(), 'AppData', 'Roaming');
  return path.join(roaming, 'Winamp');
}
function wacupDefaultPlaylistDirectory() {
  const roaming = process.env.APPDATA || path.join(require('node:os').homedir(), 'AppData', 'Roaming');
  return path.join(roaming, 'WACUP');
}
function winampPlaylistPath() { return path.join(winampDefaultPlaylistDirectory(), 'winamp.m3u'); }
function winampPlaylist8Path() { return path.join(winampDefaultPlaylistDirectory(), 'winamp.m3u8'); }
function wacupPlaylistPath() { return path.join(wacupDefaultPlaylistDirectory(), 'winamp.m3u'); }
function wacupPlaylist8Path() { return path.join(wacupDefaultPlaylistDirectory(), 'winamp.m3u8'); }
function winampAudioStreamUrl(videoId) {
  if (!appUrl) throw new Error('로컬 오디오 서버가 아직 준비되지 않았습니다.');
  return new URL('/youtube-audio/' + encodeURIComponent(videoId) + '.m4a', appUrl).toString();
}

function ytDlpExecutablePath() {
  return app.isPackaged ? path.join(process.resourcesPath, 'yt-dlp.exe') : path.join(appRoot, 'electron', 'yt-dlp.exe');
}

function requireDirectCdnAudioUrl(value) {
  const parsed = new URL(String(value || ''));
  if (!/^https?:$/.test(parsed.protocol)) throw new Error('실제 CDN 오디오 주소가 아닙니다.');
  const host = parsed.hostname.toLowerCase();
  if (host === 'localhost' || host === '127.0.0.1' || host === '::1' ||
      host.endsWith('.localhost') || /\/youtube-audio\//i.test(parsed.pathname)) {
    throw new Error('Easy Music 내부 중계 주소는 Winamp에 전달할 수 없습니다.');
  }
  return parsed.toString();
}

async function resolveYoutubeAudioUrl(videoId, forceRefresh = false) {
  if (!/^[A-Za-z0-9_-]{11}$/.test(videoId)) throw new Error('잘못된 YouTube 영상 ID입니다.');
  const cached = ytDlpAudioUrlCache.get(videoId);
  if (!forceRefresh && cached && cached.expiresAt > Date.now()) return cached.url;
  const executable = ytDlpExecutablePath();
  if (!fs.existsSync(executable)) throw new Error('yt-dlp 실행 파일을 찾을 수 없습니다.');
  const format = 'bestaudio[ext=m4a]/bestaudio[acodec^=mp4a]/bestaudio';
  const videoUrl = 'https://www.youtube.com/watch?v=' + encodeURIComponent(videoId);
  const { stdout } = await execFileAsync(executable, ['--no-warnings', '--no-playlist', '--get-url', '--format', format, videoUrl], {
    windowsHide: true, timeout: 45000, maxBuffer: 1024 * 1024, encoding: 'utf8'
  });
  const streamUrl = String(stdout || '').trim().split(/\r?\n/).map(value => value.trim()).find(value => /^https?:\/\//i.test(value));
  if (!streamUrl) throw new Error('yt-dlp가 오디오 스트림 주소를 반환하지 않았습니다.');
  ytDlpAudioUrlCache.set(videoId, { url: streamUrl, expiresAt: Date.now() + 4 * 60 * 1000 });
  appendWinampDiagnostic('yt-dlp 오디오 주소 추출 완료: id=' + videoId + ', 캐시=4분');
  return streamUrl;
}

ipcMain.handle('youtube:audio-url', async (_event, payload = {}) => {
  try {
    const id = String(payload.id || '');
    const url = winampAudioStreamUrl(id) + (payload.refresh ? '?refresh=1' : '');
    return { ok: true, url };
  } catch (error) {
    appendWinampDiagnostic('오디오 스트림 주소 생성 실패: ' + String(error.message || error));
    return { ok: false, error: String(error.message || error) };
  }
});
function writePlaylistFileAtomic(filePath, content) {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  const tempPath = filePath + '.' + process.pid + '.tmp';
  fs.writeFileSync(tempPath, content, 'utf8');
  fs.renameSync(tempPath, filePath);
}
const mp3PreparationPromises = new Map();
function winampAudioCacheDirectory() { return path.join(app.getPath('userData'), 'music-cache'); }
function ffmpegExecutablePath() {
  const executable = app.isPackaged ? path.join(process.resourcesPath, 'ffmpeg.exe') : require('ffmpeg-static');
  if (!executable || !fs.existsSync(executable)) throw new Error('MP3 변환용 ffmpeg.exe를 찾을 수 없습니다.');
  return executable;
}
async function writeMp3Id3Tags(sourcePath, outputPath, item) {
  const title = String(item?.title || 'YouTube 음악').replace(/[\r\n\0]/g, ' ').trim().slice(0, 240);
  const artistFromItem = String(item?.artist || item?.author || item?.uploader || '').replace(/[\r\n\0]/g, ' ').trim().slice(0, 160);
  const artistFromTitle = title.match(/^(.+?)\s+[-–—]\s+(.+)$/);
  const artist = artistFromItem || (artistFromTitle ? artistFromTitle[1].trim() : '');
  const args = ['-y','-i',sourcePath,'-map','0:a:0','-c:a','copy','-id3v2_version','3','-write_id3v1','1',
    '-metadata','title='+title];
  if (artist) args.push('-metadata','artist='+artist);
  args.push(outputPath);
  await execFileAsync(ffmpegExecutablePath(), args, { windowsHide:true, timeout:120000, maxBuffer:2*1024*1024, encoding:'utf8' });
  const stat = fs.statSync(outputPath);
  if (!stat.isFile() || stat.size < 48*1024) throw new Error('ID3 태그 기록 후 MP3 파일이 비정상입니다.');
  return { title, artist, size: stat.size };
}
async function prepareWinampMp3(item) {
  const id = String(item?.id || '');
  if (!/^[A-Za-z0-9_-]{11}$/.test(id)) throw new Error('잘못된 YouTube 영상 ID입니다.');
  const directory = winampAudioCacheDirectory(), finalPath = path.join(directory, id + '.mp3');
  const tagMarker = finalPath + '.id3-v1';
  fs.mkdirSync(directory, { recursive: true });
  try {
    const stat = fs.statSync(finalPath);
    if (stat.isFile() && stat.size >= 48 * 1024 && fs.existsSync(tagMarker)) {
      appendWinampDiagnostic('ID3 태그가 적용된 MP3 캐시 재사용: id=' + id + ', bytes=' + stat.size);
      return finalPath;
    }
  } catch {}
  if (mp3PreparationPromises.has(id)) return mp3PreparationPromises.get(id);
  const task = (async () => {
    const ytdlp = ytDlpExecutablePath();
    if (!fs.existsSync(ytdlp)) throw new Error('yt-dlp 실행 파일을 찾을 수 없습니다.');
    const ffmpeg = ffmpegExecutablePath();
    const work = path.join(directory, '.work-' + id + '-' + process.pid + '-' + Date.now());
    fs.mkdirSync(work, { recursive: true });
    try {
      appendWinampDiagnostic('MP3 다운로드/변환 및 ID3 태그 준비 시작: id=' + id);
      let sourcePath = finalPath;
      let cached = false;
      try { const stat = fs.statSync(finalPath); cached = stat.isFile() && stat.size >= 48 * 1024; } catch {}
      if (!cached) {
        await execFileAsync(ytdlp, [
          '--no-warnings','--no-playlist','--no-progress','--no-part','--force-overwrites','--embed-metadata',
          '--format','bestaudio[ext=m4a]/bestaudio','--extract-audio','--audio-format','mp3','--audio-quality','0',
          '--ffmpeg-location',ffmpeg,'--output',path.join(work,id+'.%(ext)s'),
          'https://www.youtube.com/watch?v='+encodeURIComponent(id)
        ], { windowsHide:true, timeout:12*60*1000, maxBuffer:2*1024*1024, encoding:'utf8' });
        sourcePath=fs.readdirSync(work).map(name=>path.join(work,name)).find(file=>file.toLowerCase().endsWith('.mp3')&&fs.statSync(file).isFile());
        if(!sourcePath)throw new Error('yt-dlp/ffmpeg가 MP3 파일을 만들지 못했습니다.');
        const sourceStat=fs.statSync(sourcePath);
        if(sourceStat.size<48*1024)throw new Error('변환된 MP3 파일 크기가 비정상적으로 작습니다: '+sourceStat.size);
      }
      const taggedPath=path.join(work,id+'.tagged.mp3');
      const tagged=await writeMp3Id3Tags(sourcePath,taggedPath,item);
      if(fs.existsSync(finalPath))fs.unlinkSync(finalPath);
      fs.renameSync(taggedPath,finalPath);
      fs.writeFileSync(tagMarker,'ID3v2.3 title/artist '+new Date().toISOString(),'utf8');
      appendWinampDiagnostic('MP3 제목 태그 기록 완료: id='+id+', title='+tagged.title+', artist='+(tagged.artist||'(미확인)')+', bytes='+tagged.size);
      appendWinampDiagnostic((cached?'기존 MP3 캐시':'신규 MP3')+' 저장 및 태그 적용 완료: id='+id+', path='+finalPath);
      return finalPath;
    } catch(error) { appendWinampDiagnostic('MP3 다운로드/변환/태그 실패: id='+id+', '+String(error.message||error)); throw error; }
    finally { try{fs.rmSync(work,{recursive:true,force:true})}catch{} }
  })();
  mp3PreparationPromises.set(id,task);
  try{return await task}finally{mp3PreparationPromises.delete(id)}
}
async function mapWithConcurrency(items, concurrency, worker) {
  const results=new Array(items.length);let cursor=0;
  await Promise.all(Array.from({length:Math.min(concurrency,items.length)},async()=>{
    while(true){const index=cursor++;if(index>=items.length)return;results[index]=await worker(items[index],index)}
  }));
  return results;
}
function pruneWinampAudioCache(protectedIds=[]) {
  const directory=winampAudioCacheDirectory();if(!fs.existsSync(directory))return;
  const protectedSet=new Set(protectedIds.map(String));
  const files=fs.readdirSync(directory).filter(name=>/^[A-Za-z0-9_-]{11}\.mp3$/i.test(name)).map(name=>{
    const filePath=path.join(directory,name),stat=fs.statSync(filePath);
    return{id:path.basename(name,'.mp3'),path:filePath,size:stat.size,mtimeMs:stat.mtimeMs};
  }).sort((a,b)=>a.mtimeMs-b.mtimeMs);
  let count=files.length,bytes=files.reduce((sum,file)=>sum+file.size,0);
  for(const file of files){
    if(count<=100&&bytes<=500*1024*1024)break;
    if(protectedSet.has(file.id))continue;
    try{fs.unlinkSync(file.path);try{fs.unlinkSync(file.path+'.id3-v1')}catch{}count--;bytes-=file.size;appendWinampDiagnostic('비활성 MP3 캐시 정리: id='+file.id+', bytes='+file.size)}
    catch(error){appendWinampDiagnostic('MP3 캐시 정리 실패: id='+file.id+', '+String(error.message||error))}
  }
  appendWinampDiagnostic('MP3 캐시 현황: 곡='+count+', 용량='+bytes+', 보호된 현재 재생목록='+protectedSet.size);
}
async function buildWinampPlaylist(items) {
  const unique=new Map();
  for(const item of (Array.isArray(items)?items:[]).slice(0,500)){
    const id=String(item?.id||'');if(/^[A-Za-z0-9_-]{11}$/.test(id)&&!unique.has(id))unique.set(id,item);
  }
  const valid=[...unique.values()],failed=[],prepared=[];
  const results=await mapWithConcurrency(valid,4,async item=>{
    const id=String(item.id),title=String(item.title||'YouTube 음악').replace(/[\r\n\0]/g,' ').slice(0,240);
    const duration=Number(item.durationSeconds)>0?Math.max(1,Math.min(86400,Math.round(Number(item.durationSeconds)))):-1;
    try{return{ok:true,id,title,duration,filePath:await prepareWinampMp3(item)}}
    catch(error){return{ok:false,id,title,error:String(error.message||error)}}
  });
  const lines=['#EXTM3U','#EXTENC:UTF-8'];
  for(const result of results){
    if(!result?.ok){failed.push({id:result.id,title:result.title,error:result.error});continue}
    lines.push('#EXTINF:'+result.duration+','+result.title,result.filePath);
    prepared.push({id:result.id,path:result.filePath,title:result.title,length:result.duration});
  }
  const content='\uFEFF'+lines.join('\r\n')+'\r\n';
  return{content,count:prepared.length,fallbackCount:0,failed,prepared,requestedCount:valid.length,filePath:winampPlaylistPath(),filePath8:winampPlaylist8Path(),wacupFilePath:wacupPlaylistPath(),wacupFilePath8:wacupPlaylist8Path()};
}
function writeWinampPlaylistFiles(playlist, allowEmpty = false) {
  const targets = [
    { label: 'Winamp', m3u: playlist.filePath, m3u8: playlist.filePath8 },
    { label: 'WACUP', m3u: playlist.wacupFilePath, m3u8: playlist.wacupFilePath8 }
  ];
  if (playlist.count === 0 && !allowEmpty) {
    const existing = targets.some(target => [target.m3u, target.m3u8].some(file => fs.existsSync(file) && fs.statSync(file).size > 20));
    if (existing) {
      const existingPath = targets.flatMap(target => [target.m3u, target.m3u8]).find(file => fs.existsSync(file) && fs.statSync(file).size > 20);
      const stat = fs.statSync(existingPath);
      return { preserved: true, modifiedAt: stat.mtime.toISOString(), mtimeMs: stat.mtimeMs, sizeBytes: stat.size, m3uCount: null, m3u8Count: null, identical: true, targets };
    }
  }
  for (const target of targets) {
    writePlaylistFileAtomic(target.m3u, playlist.content);
    writePlaylistFileAtomic(target.m3u8, playlist.content);
  }
  const countEntries = value => value.replace(/^\uFEFF/, '').split(/\r?\n/).filter(line => line && !line.startsWith('#')).length;
  const verification = targets.map(target => {
    const contentM3u = fs.readFileSync(target.m3u, 'utf8');
    const contentM3u8 = fs.readFileSync(target.m3u8, 'utf8');
    const m3uCount = countEntries(contentM3u), m3u8Count = countEntries(contentM3u8);
    if (contentM3u !== playlist.content || contentM3u8 !== playlist.content || m3uCount !== playlist.count || m3u8Count !== playlist.count) {
      throw new Error(target.label + ' M3U/M3U8 검증 불일치: 기록 대상=' + playlist.count + ', M3U=' + m3uCount + ', M3U8=' + m3u8Count + ', 두 파일 동일=' + (contentM3u === contentM3u8));
    }
    const stat = fs.statSync(target.m3u);
    return { label: target.label, modifiedAt: stat.mtime.toISOString(), sizeBytes: stat.size, m3uCount, m3u8Count, identical: contentM3u === contentM3u8 };
  });
  const stat = fs.statSync(playlist.filePath);
  return { preserved: false, modifiedAt: stat.mtime.toISOString(), mtimeMs: stat.mtimeMs, sizeBytes: stat.size, m3uCount: verification[0].m3uCount, m3u8Count: verification[0].m3u8Count, identical: verification.every(item => item.identical), targets, verification };
}

ipcMain.handle('winamp:write-playlist', async (_event, payload = {}) => {
  try {
    const playlist = await buildWinampPlaylist(payload.items);
    const writeResult = writeWinampPlaylistFiles(playlist, Boolean(payload.allowEmpty));
    appendWinampDiagnostic('Winamp/WACUP 기본 PL 갱신: 요청=' + playlist.requestedCount + '곡, 기록=' + playlist.count + '곡, Winamp=' + playlist.filePath + ' / ' + playlist.filePath8 + ', WACUP=' + playlist.wacupFilePath + ' / ' + playlist.wacupFilePath8 + ', 검증=' + JSON.stringify(writeResult.verification || []) + ', 빈 목록 보호=' + Boolean(writeResult.preserved));
    const complete = playlist.count === playlist.requestedCount;
    return { ok: complete, count: playlist.count, requestedCount: playlist.requestedCount, failedCount: playlist.failed.length, failed: playlist.failed, m3uCount: writeResult.m3uCount, m3u8Count: writeResult.m3u8Count, identical: writeResult.identical, fallbackCount: playlist.fallbackCount, modifiedAt: writeResult.modifiedAt, mtimeMs: writeResult.mtimeMs, sizeBytes: writeResult.sizeBytes, path: playlist.filePath, path8: playlist.filePath8, wacupPath: playlist.wacupFilePath, wacupPath8: playlist.wacupFilePath8, preserved: writeResult.preserved, error: complete ? null : ('실제 오디오 주소 추출 실패 ' + playlist.failed.length + '곡; 유효한 곡만 기록했습니다.') };
  } catch (error) {
    appendWinampDiagnostic('Winamp M3U/M3U8 재생목록 생성 실패: ' + String(error.message || error));
    return { ok: false, error: String(error.message || error) };
  }
});
ipcMain.handle('winamp:prepare-native-drag', async (_event, payload = {}) => {
  try {
    if (process.platform !== 'win32') throw new Error('Winamp/WACUP 위치 삽입 드래그는 Windows 데스크톱 앱에서만 사용할 수 있습니다.');
    const items = (Array.isArray(payload.items) ? payload.items : []).slice(0, 100);
    if (!items.length) throw new Error('끌어다 놓을 곡이 없습니다.');
    appendWinampDiagnostic('Winamp PL 위치 삽입용 MP3 사전 준비 시작: 요청=' + items.length + '곡');
    const playlist = await buildWinampPlaylist(items);
    if (!playlist.count) {
      const detail = playlist.failed.slice(0, 5).map(item => item.error).join(' / ');
      throw new Error('드래그할 MP3를 준비하지 못했습니다. ' + detail);
    }
    if (playlist.failed.length) appendWinampDiagnostic('드래그 준비 일부 실패: 준비=' + playlist.count + '곡, 실패=' + playlist.failed.length + '곡');
    const files = playlist.prepared.map(item => item.path).filter(filePath => {
      try { return fs.statSync(filePath).isFile() && path.extname(filePath).toLowerCase() === '.mp3'; } catch { return false; }
    });
    const urls = items.map(item => String(item?.id || '')).filter(id => /^[A-Za-z0-9_-]{11}$/.test(id))
      .map(id => 'https://www.youtube.com/watch?v=' + id);
    if (!files.length) throw new Error('드래그할 실제 MP3 파일이 준비되지 않았습니다.');
    appendWinampDiagnostic('OLE 드래그 데이터 준비 완료: MP3=' + files.length + ', URL=' + urls.length + ', 실패=' + playlist.failed.length);
    return { ok: true, count: files.length, files, urls, failed: playlist.failed };
  } catch (error) {
    appendWinampDiagnostic('Winamp PL 드래그 파일 준비 실패: ' + String(error.message || error));
    return { ok: false, error: String(error.message || error) };
  }
});
ipcMain.on('winamp:begin-native-drag', (event, payload = {}) => {
  const sendResult = result => {
    if (!event.sender.isDestroyed()) event.sender.send('winamp:native-drag-result', result);
  };
  try {
    if (process.platform !== 'win32') throw new Error('OLE 드래그는 Windows 데스크톱 앱에서만 사용할 수 있습니다.');
    if (!fs.existsSync(nativeDragHelperPath)) throw new Error('Windows OLE 드래그 도우미가 패키지에 없습니다: ' + nativeDragHelperPath);
    const cacheRoot = path.resolve(winampAudioCacheDirectory()) + path.sep;
    const files = [...new Set((Array.isArray(payload.files) ? payload.files : []).map(value => path.resolve(String(value || ''))))];
    const urls = [...new Set((Array.isArray(payload.urls) ? payload.urls : []).map(value => String(value || '')))];
    if (!files.length && !urls.length) throw new Error('전달할 MP3 파일이나 URL이 없습니다.');
    for (const file of files) {
      if (!file.startsWith(cacheRoot) || path.extname(file).toLowerCase() !== '.mp3' || !fs.existsSync(file) || !fs.statSync(file).isFile()) {
        throw new Error('허용된 음악 캐시의 MP3 파일이 아닙니다: ' + file);
      }
    }
    for (const url of urls) {
      if (!/^https:\/\/www\.youtube\.com\/watch\?v=[A-Za-z0-9_-]{11}$/.test(url)) {
        throw new Error('허용되지 않은 YouTube URL 형식입니다.');
      }
    }
    const payloadBase64 = Buffer.from(JSON.stringify({ files, urls }), 'utf8').toString('base64');
    appendWinampDiagnostic('Windows OLE 드래그 시작: CF_HDROP MP3=' + files.length + ', UniformResourceLocatorW/CF_UNICODETEXT/text/uri-list URL=' + urls.length);
    const child = spawn(nativeDragHelperPath, ['--payload', payloadBase64], { windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
    let stdout = '', stderr = '';
    child.stdout.setEncoding('utf8'); child.stderr.setEncoding('utf8');
    child.stdout.on('data', chunk => { stdout = (stdout + chunk).slice(-12000); });
    child.stderr.on('data', chunk => { stderr = (stderr + chunk).slice(-12000); });
    child.once('error', error => {
      appendWinampDiagnostic('OLE 드래그 도우미 실행 실패: ' + String(error.message || error));
      sendResult({ ok: false, error: String(error.message || error) });
    });
    child.once('close', (code, signal) => {
      let result = null;
      try { result = JSON.parse(stdout.trim().split(/\r?\n/).filter(Boolean).at(-1) || 'null'); } catch {}
      if (result?.ok) {
        appendWinampDiagnostic('OLE 드래그 완료: 결과=' + result.result + ', 효과=' + result.effect + ', 대상 요청 형식=' + JSON.stringify(result.requestedFormats || []));
      } else {
        appendWinampDiagnostic('OLE 드래그 종료/취소: exit=' + code + ', signal=' + signal + ', stderr=' + stderr + ', stdout=' + stdout);
      }
      sendResult(result || { ok: false, error: stderr || ('OLE 드래그가 완료되지 않았습니다. exit=' + code + ', signal=' + signal) });
    });
  } catch (error) {
    appendWinampDiagnostic('Windows OLE 드래그 시작 실패: ' + String(error.message || error));
    sendResult({ ok: false, error: String(error.message || error) });
  }
});
ipcMain.handle('easysave:start-url-drag', async (event, payload = {}) => {
  try {
    if (process.platform !== 'win32') throw new Error('Easy Save 주소 전달은 Windows 데스크톱 앱에서 사용할 수 있습니다.');
    const items = (Array.isArray(payload.items) ? payload.items : []).slice(0, 100);
    const valid = items.filter(item => /^[A-Za-z0-9_-]{11}$/.test(String(item?.id || '')));
    if (!valid.length) throw new Error('전달할 YouTube 주소가 없습니다.');
    const directory = path.join(app.getPath('temp'), 'EasyMusic-EasySave-URLs');
    fs.mkdirSync(directory, { recursive: true });
    const files = [];
    for (let i = 0; i < valid.length; i++) {
      const id = String(valid[i].id);
      const filePath = path.join(directory, 'Easy_Music_' + String(i + 1).padStart(3, '0') + '_' + id + '.url');
      const url = 'https://www.youtube.com/watch?v=' + id;
      fs.writeFileSync(filePath, '[InternetShortcut]\r\nURL=' + url + '\r\n', 'ascii');
      files.push(filePath);
    }
    const iconCandidates = [path.join(appRoot, 'assets', 'our-icon.png'), path.join(appRoot, 'assets', 'app-icon.png'), path.join(appRoot, 'assets', 'icon.ico')];
    const validIconPath = iconCandidates.find(p => fs.existsSync(p));
    const dragIcon = validIconPath ? nativeImage.createFromPath(validIconPath) : nativeImage.createEmpty();
    if (event.sender.isDestroyed()) throw new Error('드래그를 시작할 앱 창이 이미 닫혔습니다.');
    event.sender.startDrag({ files, icon: dragIcon });
    appendWinampDiagnostic('Easy Save 주소 전달용 Windows URL 바로가기 드래그 시작: 곡=' + files.length);
    return { ok: true, count: files.length };
  } catch (error) {
    appendWinampDiagnostic('Easy Save 주소 전달 드래그 실패: ' + String(error.message || error));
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
ipcMain.handle('winamp:show-playlist-window', async () => runWinampBridge({ action: 'show-playlist-window' }));
ipcMain.handle('winamp:append-to-live-playlist', async (_event, payload = {}) => {
  try {
    const source = Array.isArray(payload.items) ? payload.items.slice(0, 500) : [];
    if (!source.length) return { ok: false, error: '추가할 곡이 없습니다.' };
    appendWinampDiagnostic('현재 WinAmp/WACUP PL 추가 IPC 수신: 요청=' + source.length + '곡');
    const playlist = await buildWinampPlaylist(source);
    if (!playlist.count) {
      const detail = playlist.failed.slice(0, 8).map(item => (item.title || item.id) + ': ' + item.error).join(' / ');
      const error = '준비된 MP3가 없어 PL을 변경하지 않았습니다.' + (detail ? ' ' + detail : '');
      appendWinampDiagnostic(error);
      return { ok: false, error, count: 0, requestedCount: playlist.requestedCount, failed: playlist.failed, addedIds: [] };
    }
    if (playlist.failed.length) appendWinampDiagnostic('일부 MP3 준비 실패: 성공한 ' + playlist.count + '곡은 계속 전달하고 실패 ' + playlist.failed.length + '곡은 별도 보고합니다.');
    const addedIds = playlist.prepared.map(item => String(item.id));
    const tempAppendPath = path.join(app.getPath('temp'), 'Easy_Music_Live_Append_' + Date.now() + '.m3u');
    writePlaylistFileAtomic(tempAppendPath, playlist.content);
    appendWinampDiagnostic('실행 중 플레이어에 append 명령 전송: M3U=' + tempAppendPath + ', 곡=' + playlist.count);
    const result = await runWinampBridge({ action: 'append-playlist', path: tempAppendPath, expectedCount: playlist.count, resumeIfAtEnd: payload.resumeIfAtEnd === true });
    const before = Number(result?.beforeCount), after = Number(result?.afterCount);
    const countVerified = Number.isFinite(before) && Number.isFinite(after) && after - before === playlist.count;
    const success = Boolean(result?.ok) && countVerified;
    appendWinampDiagnostic('현재 WinAmp/WACUP PL append 검증: 요청=' + playlist.requestedCount + ', 준비=' + playlist.count +
      ', 기존 목록=' + (result?.beforeCount ?? '미확인') + ', 추가 후=' + (result?.afterCount ?? '미확인') +
      ', 실제 증가=' + (countVerified ? after - before : '불일치') + ', 성공=' + success);
    if (!success) return { ...result, ok: false, error: result?.error || '플레이어의 실제 재생목록 곡 수가 요청한 만큼 증가하지 않았습니다.', count: playlist.count, failed: playlist.failed, addedIds: [], path: tempAppendPath };
    if (payload.trackQueue === true && winampQueueInitialized) {
      winampQueueIds = [...winampQueueIds, ...addedIds.filter(id => !winampQueueIds.includes(id))];
      appendWinampDiagnostic('수동 PL 전달 이력 동기화: ' + addedIds.length + '곡, Easy Music 추적=' + winampQueueIds.length + '곡');
    }
    return { ...result, ok: true, count: playlist.count, requestedCount: playlist.requestedCount, failed: playlist.failed, addedIds, path: tempAppendPath };
  } catch (error) {
    appendWinampDiagnostic('현재 WinAmp/WACUP PL 추가 실패: ' + String(error.message || error));
    return { ok: false, error: String(error.message || error) };
  }
});
ipcMain.handle('winamp:show-playlist', () => {
  const filePath = winampPlaylistPath();
  if (!fs.existsSync(filePath)) return { ok: false, error: 'Winamp 재생목록 파일이 아직 생성되지 않았습니다.' };
  shell.showItemInFolder(filePath);
  return { ok: true, path: filePath };
});

function diagnosticLogsDirectory() { return path.join(app.getPath('userData'), 'logs'); }
function winampDiagnosticPath() { return path.join(diagnosticLogsDirectory(), 'winamp-wacup-diagnostics.log'); }
function rendererDiagnosticPath() { return path.join(diagnosticLogsDirectory(), 'easy-music-diagnostics.log'); }
ipcMain.handle('diagnostics:append-renderer-log', async (_event, entry = {}) => {
  try {
    fs.mkdirSync(path.dirname(rendererDiagnosticPath()), { recursive: true });
    const record = {
      time: String(entry.time || new Date().toISOString()),
      level: String(entry.level || 'INFO').slice(0, 16),
      message: sanitizeDiagnosticText(entry.message || '').slice(0, 2000),
      detail: sanitizeDiagnosticText(entry.detail || '').slice(0, 12000)
    };
    fs.appendFileSync(rendererDiagnosticPath(), JSON.stringify(record) + '\r\n', 'utf8');
    return { ok: true };
  } catch (error) {
    return { ok: false, error: String(error.message || error) };
  }
});
ipcMain.handle('diagnostics:read-renderer-log', async () => {
  try {
    const filePath = rendererDiagnosticPath();
    return { ok: true, path: filePath, content: fs.existsSync(filePath) ? fs.readFileSync(filePath, 'utf8') : '' };
  } catch (error) {
    return { ok: false, error: String(error.message || error) };
  }
});
ipcMain.handle('diagnostics:status', async () => {
  try {
    const rendererPath = rendererDiagnosticPath();
    const winampPath = winampDiagnosticPath();
    let tokenConfigured = false;
    try { tokenConfigured = Boolean(readGithubToken()); } catch {}
    return {
      ok: true,
      tokenConfigured,
      encryptionAvailable: safeStorage.isEncryptionAvailable(),
      rendererLogBytes: fs.existsSync(rendererPath) ? fs.statSync(rendererPath).size : 0,
      winampLogBytes: fs.existsSync(winampPath) ? fs.statSync(winampPath).size : 0
    };
  } catch (error) {
    return { ok: false, error: String(error.message || error) };
  }
});
function githubTokenPath() { return path.join(app.getPath('userData'), 'github-token.enc'); }
function diagnosticUploadStatePath() { return path.join(app.getPath('userData'), 'diagnostic-upload-state.json'); }
function readDiagnosticUploadOffset() {
  try {
    const state = JSON.parse(fs.readFileSync(diagnosticUploadStatePath(), 'utf8'));
    return Math.max(0, Number(state.winampLogOffset) || 0);
  } catch { return 0; }
}
function writeDiagnosticUploadOffset(offset) {
  const filePath = diagnosticUploadStatePath();
  const tempPath = filePath + '.tmp';
  fs.writeFileSync(tempPath, JSON.stringify({ winampLogOffset: Math.max(0, Number(offset) || 0), updatedAt: new Date().toISOString() }), 'utf8');
  fs.renameSync(tempPath, filePath);
}
function readGithubToken() {
  if (!safeStorage.isEncryptionAvailable()) throw new Error('Windows 안전 저장소를 사용할 수 없습니다.');
  const filePath = githubTokenPath();
  if (!fs.existsSync(filePath)) return '';
  return safeStorage.decryptString(fs.readFileSync(filePath));
}
function sanitizeDiagnosticText(value) {
  let text = String(value || '');
  const replacements = [
    [app.getPath('userData'), '%EASYMUSIC_USERDATA%'],
    [app.getPath('appData'), '%APPDATA%'],
    [app.getPath('home'), '%USERPROFILE%'],
    [app.getPath('temp'), '%TEMP%'],
    [process.env.USERPROFILE || '', '%USERPROFILE%'],
    [process.env.APPDATA || '', '%APPDATA%'],
    [process.env.LOCALAPPDATA || '', '%LOCALAPPDATA%']
  ].filter(([source]) => source && source.length > 3).sort((a, b) => b[0].length - a[0].length);
  for (const [source, replacement] of replacements) {
    text = text.split(source).join(replacement);
    text = text.split(source.replace(/\\/g, '/')).join(replacement);
  }
  text = text.replace(/github_pat_[A-Za-z0-9_]{20,}|gh[pousr]_[A-Za-z0-9_]{20,}/g, '[REDACTED_GITHUB_TOKEN]');
  text = text.replace(/Bearer\s+[A-Za-z0-9._-]+/gi, 'Bearer [REDACTED]');
  text = text.replace(/[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/gi, '[REDACTED_EMAIL]');
  return text;
}
ipcMain.handle('diagnostics:set-github-token', async (_event, payload = {}) => {
  try {
    const token = String(payload.token || '').trim();
    if (!/^(github_pat_|ghp_)[A-Za-z0-9_]{20,}$/.test(token)) {
      throw new Error('GitHub 토큰 형식이 올바르지 않습니다. Fine-grained token 또는 classic token을 확인해 주세요.');
    }
    if (!safeStorage.isEncryptionAvailable()) throw new Error('이 PC에서 Windows 안전 저장소를 사용할 수 없습니다.');
    fs.mkdirSync(path.dirname(githubTokenPath()), { recursive: true });
    fs.writeFileSync(githubTokenPath(), safeStorage.encryptString(token));
    return { ok: true };
  } catch (error) {
    return { ok: false, error: String(error.message || error) };
  }
});
ipcMain.handle('diagnostics:upload', async (_event, payload = {}) => {
  try {
    const token = readGithubToken();
    if (!token) return { ok: false, needsToken: true };
    const mode = ['easy-music', 'winamp', 'both'].includes(String(payload.mode || '')) ? String(payload.mode) : 'both';
    const now = new Date();
    const stamp = now.toISOString().replace(/[-:.]/g, '').replace('T', '-');
    const datePath = now.toISOString().slice(0, 10).replace(/-/g, '/');
    const rendererLog = mode === 'winamp' ? '' : String(payload.rendererLog || '').slice(-400000);
    const extraLog = String(payload.extraLog || '').slice(-200000);
    let winampLog = '';
    let nextWinampLogOffset = readDiagnosticUploadOffset();
    if (mode !== 'easy-music') {
      const filePath = winampDiagnosticPath();
      if (fs.existsSync(filePath)) {
        const buffer = fs.readFileSync(filePath);
        if (mode === 'winamp') {
          winampLog = buffer.subarray(Math.max(0, buffer.length - 400000)).toString('utf8');
        } else {
          const startOffset = buffer.length < nextWinampLogOffset ? 0 : nextWinampLogOffset;
          const available = buffer.length - startOffset;
          const cappedStart = available > 400000 ? buffer.length - 400000 : startOffset;
          winampLog = (cappedStart > startOffset ? '[이전 미전송 로그 일부 생략: ' + (cappedStart - startOffset) + ' bytes]\\r\\n' : '') +
            buffer.subarray(cappedStart).toString('utf8');
          nextWinampLogOffset = buffer.length;
        }
      }
    }
    const environment = [
      '앱 버전: ' + app.getVersion(),
      '개발 환경: Windows ' + process.arch + ', Electron ' + process.versions.electron + ', Node ' + process.versions.node,
      '보고 시각(UTC): ' + now.toISOString()
    ].join('\\r\\n');
    const uploads = [];
    const uploadOne = async (fileName, body, label) => {
      const repoPath = 'logs/' + datePath + '/' + fileName;
      const safeBody = sanitizeDiagnosticText(body).slice(-800000);
      const response = await fetch('https://api.github.com/repos/ryoobach/Easy_Music/contents/' + repoPath.split('/').map(encodeURIComponent).join('/'), {
        method: 'PUT',
        headers: { 'Accept': 'application/vnd.github+json', 'Authorization': 'Bearer ' + token,
          'X-GitHub-Api-Version': '2022-11-28', 'Content-Type': 'application/json', 'User-Agent': 'Easy-Music-Diagnostics' },
        body: JSON.stringify({ message: 'Upload ' + label + ' diagnostics ' + now.toISOString(),
          content: Buffer.from(safeBody, 'utf8').toString('base64'), branch: 'main' })
      });
      const result = await response.json().catch(() => ({}));
      if (!response.ok) {
        const message = response.status === 401 || response.status === 403
          ? 'GitHub 인증 또는 저장소 Contents 쓰기 권한이 없습니다. 토큰 권한을 확인해 주세요.'
          : String(result.message || ('GitHub 업로드 실패: HTTP ' + response.status));
        throw new Error(label + ' 로그 저장 실패: ' + message);
      }
      uploads.push({ label, path: repoPath, url: result.content?.html_url || ('https://github.com/ryoobach/Easy_Music/blob/main/' + repoPath) });
    };
    if (mode !== 'winamp') {
      if (!rendererLog.trim()) throw new Error('Easy Music 진단 로그가 비어 있습니다.');
      await uploadOne('easy-music-' + stamp + '.log', ['===== EASY MUSIC APP LOG =====', environment, '', rendererLog].join('\\r\\n'), 'Easy Music');
    }
    if (mode !== 'easy-music') {
      if (!winampLog.trim() && !extraLog.trim()) {
        if (mode === 'winamp') throw new Error('전송할 WinAmp/WACUP 로그가 아직 없습니다. WACUP 상태를 한 번 조회한 뒤 다시 전송해 주세요.');
      } else {
        await uploadOne('winamp-wacup-' + stamp + '.log', [
          '===== WINAMP / WACUP LOG =====', environment, '',
          winampLog || '(이번 전송분 WinAmp/WACUP 로그 없음)', '', extraLog || ''
        ].join('\\r\\n'), 'WinAmp/WACUP');
        if (mode === 'both') writeDiagnosticUploadOffset(nextWinampLogOffset);
      }
    }
    if (!uploads.length) return { ok: false, error: '업로드할 로그가 없습니다.' };
    const paths = uploads.map(item => item.path);
    appendWinampDiagnostic('진단 로그 GitHub 업로드 완료: ' + paths.join(', '));
    return { ok: true, path: paths.join(' | '), paths, urls: uploads.map(item => item.url) };
  } catch (error) {
    appendWinampDiagnostic('진단 로그 GitHub 업로드 실패: ' + String(error.message || error));
    return { ok: false, error: String(error.message || error) };
  }
});
function appendWinampDiagnostic(lines) {
  const list = Array.isArray(lines) ? lines : [String(lines || '')];
  const text = list.filter(Boolean).map(line => '[' + new Date().toISOString() + '] ' + String(line)).join('\r\n') + '\r\n';
  try { fs.mkdirSync(diagnosticLogsDirectory(), { recursive: true }); fs.appendFileSync(winampDiagnosticPath(), text, 'utf8'); }
  catch (error) { console.error('Winamp log write failed:', error); }
}
async function runWinampBridge(data) {
  appendWinampDiagnostic('요청 시작: action=' + data.action + (Array.isArray(data.items) ? ', 곡 수=' + data.items.length : ''));
  if (process.platform !== 'win32') return { ok: false, error: 'Winamp 연동은 Windows에서만 사용할 수 있습니다.' };
  if (!fs.existsSync(winampBridgePath)) return { ok: false, error: 'Winamp 브리지 스크립트를 찾을 수 없습니다: ' + winampBridgePath };
  let targetPids = [];
  try {
    const output = await execFileAsync('powershell.exe', ['-NoLogo','-NoProfile','-Command',
      "$p=Get-Process -Name wacup -ErrorAction SilentlyContinue | Where-Object { $_.MainWindowHandle -ne [IntPtr]::Zero } | Select-Object -First 1; if(-not $p){$p=Get-Process -Name winamp -ErrorAction SilentlyContinue | Where-Object { $_.MainWindowHandle -ne [IntPtr]::Zero } | Select-Object -First 1}; if($p){$p.Id}"
    ], { windowsHide:true, timeout:7000, maxBuffer:128*1024, encoding:'utf8' });
    targetPids = String(output.stdout || '').split(/[,\r\n]+/).map(value => Number(value.trim())).filter(value => Number.isInteger(value) && value > 0).slice(0,1);
  } catch {}
  const invokeTarget = async targetPid => {
    const winampPath = findWinampPath();
    if (!targetPid && !winampPath) return { ok:false, error:'Winamp 또는 WACUP 설치 경로를 찾을 수 없습니다.' };
    const payload = Buffer.from(JSON.stringify({ ...data, winampPath }), 'utf8').toString('base64');
    try {
      const quotedScriptPath = winampBridgePath.replace(/'/g, "''");
      const targetArg = targetPid ? ' -TargetPid ' + String(targetPid) : '';
      const command = "$ErrorActionPreference='Stop'; [Console]::OutputEncoding=New-Object System.Text.UTF8Encoding($false); try { & '" +
        quotedScriptPath + "' -Payload '" + payload + "'" + targetArg +
        " } catch { $e=$_; $details=[ordered]@{ok=$false;error=[string]$e.Exception.Message;category=[string]$e.CategoryInfo;scriptStackTrace=[string]$e.ScriptStackTrace}; [Console]::Out.WriteLine(($details | ConvertTo-Json -Compress)); exit 0 }";
      const { stdout } = await execFileAsync('powershell.exe',['-NoLogo','-NoProfile','-ExecutionPolicy','Bypass','-Command',command],
        {windowsHide:true,timeout:30000,maxBuffer:1024*1024,encoding:'utf8'});
      const line=stdout.trim().split(/\r?\n/).filter(Boolean).pop();
      return line?JSON.parse(line):{ok:false,error:'Winamp 응답이 비어 있습니다.'};
    } catch(error) { return {ok:false,error:String(error.stderr||error.message||error).trim()}; }
  };
  const targets=targetPids.length?targetPids:[0], results=[];
  for(const pid of targets){
    const result=await invokeTarget(pid);
    results.push({pid:pid||null,...result});
    appendWinampDiagnostic('플레이어별 브리지 응답: pid='+(pid||'자동감지')+', action='+data.action+
      ', ok='+Boolean(result.ok)+', before='+(result.beforeCount??'미확인')+', after='+(result.afterCount??'미확인')+
      ', total='+(result.total??'미확인')+(result.error?', error='+result.error:''));
    if(Array.isArray(result.logs))appendWinampDiagnostic(result.logs);
  }
  const primary=results[0]||{ok:false,error:'실행 중인 Winamp/WACUP을 찾지 못했습니다.'};
  const allOk=results.length>0&&results.every(result=>result.ok);
  return {...primary,ok:allOk,players:results,playerCount:results.length,
    logs:results.flatMap(result=>Array.isArray(result.logs)?result.logs:[]),
    error:allOk?null:results.filter(result=>!result.ok).map(result=>'PID '+(result.pid||'auto')+': '+(result.error||'실패')).join(' / ')};
}

function appendWinampPlaylistFiles(playlist) {
  const targets = [
    { label: 'Winamp', m3u: playlist.filePath, m3u8: playlist.filePath8 },
    { label: 'WACUP', m3u: playlist.wacupFilePath, m3u8: playlist.wacupFilePath8 }
  ];
  const entries = playlist.content.replace(/^\uFEFF/, '').split(/\r?\n/).slice(2).filter(Boolean).join('\r\n');
  const countEntries = value => value.replace(/^\uFEFF/, '').split(/\r?\n/).filter(line => line && !line.startsWith('#')).length;
  const verification = [];
  for (const target of targets) {
    for (const filePath of [target.m3u, target.m3u8]) {
      let existing = fs.existsSync(filePath) ? fs.readFileSync(filePath, 'utf8').replace(/^\uFEFF/, '').trimEnd() : '';
      if (!existing) existing = '#EXTM3U\r\n#EXTENC:UTF-8';
      const content = '\uFEFF' + existing + '\r\n' + entries + '\r\n';
      writePlaylistFileAtomic(filePath, content);
    }
    const m3u = fs.readFileSync(target.m3u, 'utf8');
    const m3u8 = fs.readFileSync(target.m3u8, 'utf8');
    const m3uCount = countEntries(m3u), m3u8Count = countEntries(m3u8);
    if (m3u !== m3u8 || m3uCount !== m3u8Count) throw new Error(target.label + ' M3U/M3U8 append 검증 불일치');
    verification.push({ label: target.label, m3uCount, m3u8Count, identical: true });
  }
  const stat = fs.statSync(playlist.filePath);
  return { modifiedAt: stat.mtime.toISOString(), verification };
}

async function appendWinampQueueInBackground(sourceItems, startAt) {
  const snapshot = Array.isArray(sourceItems) ? sourceItems.slice(0, 500) : [];
  const run = async () => {
    let cursor = Math.max(0, startAt, winampQueueIds.length);
    while (cursor < snapshot.length) {
      if (winampQueueIds.some((id, index) => String(snapshot[index]?.id || '') !== id)) {
        appendWinampDiagnostic('백그라운드 곡 공급 중단: 현재 클립과 공급 큐의 앞부분이 달라졌습니다.');
        return;
      }
      const batch = snapshot.slice(cursor, Math.min(snapshot.length, cursor + 2))
        .filter(item => /^[A-Za-z0-9_-]{11}$/.test(String(item?.id || '')));
      if (!batch.length) return;
      const playlist = await buildWinampPlaylist(batch);
      if (playlist.count !== batch.length) {
        appendWinampDiagnostic('백그라운드 실제 오디오 주소 추출 실패: 요청=' + batch.length +
          ', 성공=' + playlist.count + ', 실패=' + JSON.stringify(playlist.failed));
        return;
      }
      const appendPath = path.join(app.getPath('temp'), 'Easy_Music_Winamp_Background_' + Date.now() + '.m3u');
      writePlaylistFileAtomic(appendPath, playlist.content);
      appendWinampPlaylistFiles(playlist);
      const result = await runWinampBridge({ action: 'append-playlist', path: appendPath, expectedCount: playlist.count });
      if (!result?.ok) {
        appendWinampDiagnostic('백그라운드 곡 전달 실패: ' + String(result?.error || 'Winamp/WACUP 응답 실패'));
        return;
      }
      winampQueueIds = [...winampQueueIds, ...batch.map(item => String(item.id))];
      cursor += batch.length;
      appendWinampDiagnostic('백그라운드 곡 공급 완료: 이번 ' + batch.length + '곡, 누적 전달 ' +
        winampQueueIds.length + '/' + snapshot.length + '곡');
    }
  };
  winampBackgroundSyncPromise = winampBackgroundSyncPromise.catch(() => {}).then(run);
  return winampBackgroundSyncPromise;
}

ipcMain.handle('winamp:sync', async (_event, payload = {}) => {
  try {
    const sourceItems = Array.isArray(payload.items) ? payload.items.slice(0, 500) : [];
    const currentIndex = Number.isInteger(payload.currentIndex) ? Math.max(0, payload.currentIndex) : 0;
    const items = sourceItems.filter(item => /^[A-Za-z0-9_-]{11}$/.test(String(item?.id || '')));
    const ids = items.map(item => String(item.id));
    const liveStatus = await runWinampBridge({ action: 'status' });
    const livePlaylistCount = liveStatus?.ok && Number.isFinite(Number(liveStatus.total))
      ? Math.max(0, Number(liveStatus.total)) : null;
    const livePlaylistMismatch = livePlaylistCount !== null && winampQueueInitialized &&
      livePlaylistCount !== winampQueueIds.length;
    const deliveredSet = new Set(winampQueueIds);
    const currentDeliveredOrder = ids.filter(id => deliveredSet.has(id));
    const knownPrefixChanged = currentDeliveredOrder.length !== winampQueueIds.length ||
      currentDeliveredOrder.some((id, index) => id !== winampQueueIds[index]);
    const replace = !winampQueueInitialized || Boolean(payload.force) || livePlaylistMismatch ||
      ids.length < winampQueueIds.length || knownPrefixChanged;
    const additions = replace ? items : items.filter(item => !deliveredSet.has(String(item.id)));
    appendWinampDiagnostic('최초/증분 PL 공급 판정: 요청=' + items.length + ', 이미 전달=' + winampQueueIds.length +
      ', 이번 준비 대상=' + additions.length + ', 전체 교체=' + replace + ', 플레이어 PL=' +
      (livePlaylistCount === null ? '미확인' : livePlaylistCount));
    if (!additions.length && !replace) {
      return { ok: true, replace: false, livePlaylistCount, added: 0, count: winampQueueIds.length,
        queuedCount: sourceItems.length, addedIds: [], failed: [], logs: [] };
    }
    const playlist = await buildWinampPlaylist(additions);
    if (!playlist.count) {
      const detail = playlist.failed.slice(0, 8).map(item => (item.title || item.id) + ': ' + item.error).join(' / ');
      const error = '재생 가능한 MP3를 한 곡도 준비하지 못했습니다. 기존 PL은 변경하지 않았습니다.' + (detail ? ' ' + detail : '');
      appendWinampDiagnostic(error);
      return { ok: false, error, failed: playlist.failed, addedIds: [] };
    }
    if (playlist.failed.length) {
      appendWinampDiagnostic('일부 곡의 MP3 준비 실패: 준비 성공 ' + playlist.count + '곡은 전달하고 실패 ' +
        playlist.failed.length + '곡은 다음 감시에서 재시도합니다.');
    }
    const preparedIds = playlist.prepared.map(item => String(item.id));
    let result = { ok: true, logs: [] };
    let writeResult = null;
    const currentId = String(items[currentIndex]?.id || '');
    let playIndex = payload.playCurrent ? playlist.prepared.findIndex(item => String(item.id) === currentId) : -1;
    if (payload.playCurrent && playIndex < 0 && playlist.count > 0) playIndex = 0;
    const seekSeconds = Math.max(0, Number(payload.seekSeconds) || 0);
    if (replace) {
      writeResult = writeWinampPlaylistFiles(playlist);
      result = await runWinampBridge({ action: 'open-playlist', path: playlist.filePath,
        expectedCount: playlist.count, playIndex, seekSeconds });
    } else {
      const appendPath = path.join(app.getPath('temp'), 'Easy_Music_Winamp_Append_' + Date.now() + '.m3u');
      writePlaylistFileAtomic(appendPath, playlist.content);
      writeResult = appendWinampPlaylistFiles(playlist);
      result = await runWinampBridge({ action: 'append-playlist', path: appendPath, expectedCount: playlist.count });
    }
    if (!result?.ok) return { ...result, failed: playlist.failed, addedIds: [] };
    winampQueueIds = replace ? preparedIds : [...winampQueueIds, ...preparedIds.filter(id => !winampQueueIds.includes(id))];
    winampQueueInitialized = true;
    if (replace) pruneWinampAudioCache(ids);
    appendWinampDiagnostic('Winamp 점진 전달 완료: 현재 원본 인덱스=' + currentIndex + ', 요청=' +
      sourceItems.length + '곡, 실제 전달=' + winampQueueIds.length + '곡, 이번 추가=' + playlist.count +
      '곡, 준비 실패=' + playlist.failed.length + '곡');
    return { ok: true, replace, livePlaylistCount, added: playlist.count, count: winampQueueIds.length,
      queuedCount: sourceItems.length, addedIds: preparedIds, failed: playlist.failed,
      modifiedAt: writeResult?.modifiedAt, path: playlist.filePath, path8: playlist.filePath8,
      queueIds: [...winampQueueIds], logs: result.logs || [] };
  } catch (error) {
    appendWinampDiagnostic('Winamp 동기화/PL 전달 예외: ' + String(error.message || error));
    return { ok: false, error: String(error.message || error) };
  }
});
ipcMain.handle('winamp:play', async (_event, payload = {}) => {
  const requestedId = String(payload.id || '');
  const index = requestedId ? winampQueueIds.indexOf(requestedId) : Number(payload.index);
  if (!Number.isInteger(index) || index < 0 || index >= winampQueueIds.length) {
    return { ok: false, error: '선택한 곡은 현재 Winamp/WACUP PL에 준비되지 않았습니다. MP3 준비 실패 여부를 로그에서 확인해 주세요.' };
  }
  return runWinampBridge({ action: 'play', index });
});
ipcMain.handle('winamp:toggle', () => runWinampBridge({ action: 'toggle' }));
ipcMain.handle('winamp:pause', () => runWinampBridge({ action: 'pause' }));
ipcMain.handle('winamp:volume', (_event, payload = {}) => {
  const volume = Math.max(0, Math.min(255, Math.round((Number(payload.volume) || 0) * 2.55)));
  return runWinampBridge({ action: 'volume', volume });
});
ipcMain.handle('winamp:status', async () => {
  const result = await runWinampBridge({ action: 'status' });
  return { ...result, queueIds: [...winampQueueIds] };
});
ipcMain.handle('winamp:read-log', async () => {
  try { const filePath = winampDiagnosticPath(); return { ok: true, path: filePath, content: fs.existsSync(filePath) ? fs.readFileSync(filePath, 'utf8') : '' }; }
  catch (error) { return { ok: false, error: String(error.message || error) }; }
});

async function handleYoutubeAudio(req, res, videoId) {
  if (!/^[A-Za-z0-9_-]{11}$/.test(videoId)) {
    res.writeHead(400, { 'Content-Type': 'text/plain; charset=utf-8' }).end('Invalid video id');
    return;
  }
  const forceRefresh = new URL(req.url, 'http://127.0.0.1').searchParams.get('refresh') === '1';
  try {
    let streamUrl = await resolveYoutubeAudioUrl(videoId, forceRefresh);
    const requestHeaders = {
      'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/131.0.0.0 Safari/537.36',
      'Referer': 'https://www.youtube.com/',
      ...(req.headers.range ? { Range: req.headers.range } : {})
    };
    let upstream = await fetch(streamUrl, { method: req.method === 'HEAD' ? 'HEAD' : 'GET', redirect: 'follow', headers: requestHeaders });
    if ([403, 410].includes(upstream.status)) {
      ytDlpAudioUrlCache.delete(videoId);
      streamUrl = await resolveYoutubeAudioUrl(videoId, true);
      upstream = await fetch(streamUrl, { method: req.method === 'HEAD' ? 'HEAD' : 'GET', redirect: 'follow', headers: requestHeaders });
    }
    if (!upstream.ok) throw new Error('YouTube 오디오 스트림 응답 실패: HTTP ' + upstream.status);
    const headers = {
      'Content-Type': upstream.headers.get('content-type') || 'audio/mp4',
      'Cache-Control': 'no-store',
      'Accept-Ranges': upstream.headers.get('accept-ranges') || 'bytes'
    };
    for (const key of ['content-length', 'content-range']) {
      const value = upstream.headers.get(key);
      if (value) headers[key] = value;
    }
    res.writeHead(upstream.status, headers);
    if (req.method === 'HEAD' || !upstream.body) { res.end(); return; }
    const stream = Readable.fromWeb(upstream.body);
    res.on('close', () => { try { stream.destroy(); } catch {} });
    stream.on('error', error => {
      appendWinampDiagnostic('YouTube 오디오 중계 스트림 오류: id=' + videoId + ', ' + String(error.message || error));
      if (!res.destroyed) res.destroy(error);
    });
    stream.pipe(res);
    appendWinampDiagnostic('YouTube 오디오 스트림 연결: id=' + videoId + ', upstream=' + (upstream.headers.get('content-type') || 'unknown') + ', status=' + upstream.status);
  } catch (error) {
    ytDlpAudioUrlCache.delete(videoId);
    appendWinampDiagnostic('yt-dlp 오디오 스트림 실패: id=' + videoId + ', ' + String(error.message || error));
    if (!res.headersSent) res.writeHead(502, { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store' });
    if (!res.destroyed) res.end(String(error.message || error));
  }
}

function startLocalServer() {
  return new Promise((resolve, reject) => {
    localServer = http.createServer((req, res) => {
      let pathname;
      try { pathname = decodeURIComponent(new URL(req.url, 'http://127.0.0.1').pathname); }
      catch { res.writeHead(400).end('Bad request'); return; }
      if (pathname.startsWith('/youtube-audio/') || pathname.startsWith('/winamp-audio/')) {
        const prefix = pathname.startsWith('/youtube-audio/') ? '/youtube-audio/' : '/winamp-audio/';
        const cleanId = pathname.slice(prefix.length).replace(/\.(m4a|mp3)$/i, '');
        void handleYoutubeAudio(req, res, cleanId);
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
      autoplayPolicy: 'no-user-gesture-required',
      backgroundThrottling: false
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
