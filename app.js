const $ = id => document.getElementById(id);
let youtubeMuted=false,lastYoutubeVolume=70,lastQueueRefillAttemptAt=0;
let nativeAudioPausedByVideo=false;
let nativeAudioPlayer=null,nativeAudioRetryCount=0,nativeAudioTrackId=null;

const diagnosticLogEntries = [];
let diagnosticLogSequence = 0;
let lastAutoUploadedSequence = 0;
let autoDiagnosticUploadTimer = null;
let autoDiagnosticUploadInProgress = false;
let lastAutoDiagnosticUploadAt = 0;
let autoTokenPromptDismissed = false;
function recordDiagnosticLog(level, message, detail = "") {
  const entry = {
    sequence: ++diagnosticLogSequence,
    time: new Date().toLocaleString("ko-KR", { hour12: false }),
    level: String(level || "INFO").toUpperCase(),
    message: String(message || ""),
    detail: String(detail || "")
  };
  diagnosticLogEntries.push(entry);
  const nativeLogger = window.easyMusicNative;
  if (nativeLogger?.appendDiagnosticLog) {
    void nativeLogger.appendDiagnosticLog(entry).then(result => {
      if (!result?.ok) console.error("Easy Music 진단 로그 저장 실패:", result?.error || "unknown");
    }).catch(error => console.error("Easy Music 진단 로그 IPC 실패:", error));
  }
  if (diagnosticLogEntries.length > 80) diagnosticLogEntries.shift();
  if (entry.level === "ERROR") scheduleAutoDiagnosticUpload(30000);
}
function buildDiagnosticLog(sinceSequence = null) {
  const entries = diagnosticLogEntries.filter(item => sinceSequence === null || item.sequence > sinceSequence);
  if (sinceSequence !== null && entries.length === 0) return "";
  const lines = [
    "Easy Music 진단 로그",
    "기록 시각: " + new Date().toLocaleString("ko-KR", { hour12: false }),
    "앱 버전: " + (window.easyMusicNative?.appVersion || "알 수 없음"),
    "플랫폼: " + (window.easyMusicNative ? "Windows Electron" : /Android/i.test(navigator.userAgent) ? "Android/WebView" : "Web"),
    "브라우저: " + navigator.userAgent,
    "M3U/M3U8 자동 갱신: true",
    "Winamp 연결 상태: " + Boolean(winampOutputActive),
    "",
    "최근 오류 및 작업 기록:"
  ];
  lines.push(...entries.map(item => "[" + item.time + "] " + item.level + " " + item.message + (item.detail ? "\n" + item.detail : "")));
  return lines.join("\n");
}
function scheduleAutoDiagnosticUpload(delay = 30000) {
  if (!window.easyMusicNative?.uploadDiagnostics || autoDiagnosticUploadTimer) return;
  autoDiagnosticUploadTimer = window.setTimeout(() => {
    autoDiagnosticUploadTimer = null;
    autoUploadDiagnosticLogs();
  }, delay);
}
async function autoUploadDiagnosticLogs() {
  const native = window.easyMusicNative;
  if (!native?.uploadDiagnostics || autoDiagnosticUploadInProgress) return;
  const now = Date.now();
  if (now - lastAutoDiagnosticUploadAt < 120000) {
    scheduleAutoDiagnosticUpload(120000 - (now - lastAutoDiagnosticUploadAt));
    return;
  }
  autoDiagnosticUploadInProgress = true;
  lastAutoDiagnosticUploadAt = now;
  const sequenceAtStart = diagnosticLogSequence;
  try {
    const localLog = await native.readDiagnosticLog?.();
    const rendererLog = localLog?.ok && localLog.content ? localLog.content : buildDiagnosticLog(lastAutoUploadedSequence);
    let result = await native.uploadDiagnostics({ rendererLog });
    if (result?.needsToken) {
      const status = $("diagnosticUploadStatus");
      if (status) status.textContent = "GitHub 토큰 미등록: 최초 1회 등록이 필요합니다.";
      if (autoTokenPromptDismissed) return;
      autoTokenPromptDismissed = true;
      const token = await promptForGitHubToken();
      if (!token) return;
      const saved = await native.setGitHubToken(token);
      if (!saved?.ok) throw new Error(saved?.error || "GitHub 토큰을 안전하게 저장하지 못했습니다.");
      result = await native.uploadDiagnostics({ rendererLog });
    }
    if (!result?.ok) throw new Error(result?.error || "자동 로그 전송 실패");
    lastAutoUploadedSequence = Math.max(lastAutoUploadedSequence, sequenceAtStart);
    if (!result.skipped) {
      const status = $("diagnosticUploadStatus");
      if (status) status.textContent = "로그 자동 저장: " + result.path;
    }
  } catch (error) {
    recordDiagnosticLog("ERROR", "로그 자동 전송 실패", error?.stack || error?.message || String(error));
  } finally {
    autoDiagnosticUploadInProgress = false;
  }
}
async function uploadLogReport({ buttonId, statusId, reportTitle, mode = "easy-music", extraLog = "" }) {
  const button = $(buttonId);
  const status = $(statusId);
  const native = window.easyMusicNative;
  if (!native?.uploadDiagnostics || !native?.setGitHubToken) {
    if (status) status.textContent = "GitHub 로그 전송은 Windows 데스크톱 앱에서 사용할 수 있습니다.";
    return;
  }
  if (button) button.disabled = true;
  if (status) status.textContent = reportTitle + "을(를) GitHub에 전송하고 있습니다…";
  try {
    const sequenceAtStart = diagnosticLogSequence;
    let rendererLog = "";
    if (mode !== "winamp") {
      const localLog = await native.readDiagnosticLog?.();
      rendererLog = (localLog?.ok && localLog.content ? localLog.content : buildDiagnosticLog());
      if (!rendererLog.trim()) throw new Error("Easy Music 로그가 비어 있습니다.");
    }
    const request = { mode, rendererLog, extraLog };
    let result = await native.uploadDiagnostics(request);
    if (result?.needsToken) {
      const token = await promptForGitHubToken();
      if (!token) {
        if (status) status.textContent = "로그 전송을 취소했습니다.";
        return;
      }
      const saved = await native.setGitHubToken(token);
      if (!saved?.ok) throw new Error(saved?.error || "GitHub 토큰을 안전하게 저장하지 못했습니다.");
      result = await native.uploadDiagnostics(request);
    }
    if (!result?.ok) throw new Error(result?.error || "GitHub 로그 전송에 실패했습니다.");
    if (!Array.isArray(result.paths) || !result.paths.length) throw new Error("GitHub가 저장 경로를 반환하지 않았습니다. 빈 로그를 성공으로 처리하지 않았습니다.");
    if (mode !== "winamp") lastAutoUploadedSequence = Math.max(lastAutoUploadedSequence, sequenceAtStart);
    if (status) status.textContent = "저장 완료: " + result.paths.join(" · ");
    void refreshDiagnosticStatus();
    recordDiagnosticLog("INFO", reportTitle + " GitHub 전송 완료", result.paths.join(" | "));
  } catch (error) {
    if (status) status.textContent = "로그 전송 실패: " + (error?.message || String(error));
    recordDiagnosticLog("ERROR", reportTitle + " GitHub 전송 실패", error?.stack || error?.message || String(error));
  } finally {
    if (button) button.disabled = false;
  }
}
async function refreshDiagnosticStatus() {
  const statusElement = $("diagnosticTokenStatus");
  if (!window.easyMusicNative?.diagnosticsStatus) return;
  try {
    const status = await window.easyMusicNative.diagnosticsStatus();
    if (!status?.ok) throw new Error(status?.error || "진단 상태를 확인하지 못했습니다.");
    if (statusElement) {
      statusElement.textContent = status.tokenConfigured
        ? "로그 저장 준비 완료 · Easy Music " + status.rendererLogBytes + "B / WinAmp " + status.winampLogBytes + "B"
        : "GitHub 토큰 미등록 · 로그는 PC에 저장 중이며 자동 전송은 최초 권한 등록 후 시작됩니다.";
    }
  } catch (error) {
    if (statusElement) statusElement.textContent = "로그 상태 확인 실패: " + (error?.message || String(error));
  }
}
let githubTokenPromptPromise=null;
let githubTokenPromptResolve=null;
function finishGithubTokenPrompt(value){
  if(!githubTokenPromptResolve)return;
  const resolve=githubTokenPromptResolve;
  githubTokenPromptResolve=null;
  githubTokenPromptPromise=null;
  $("githubTokenModal")?.classList.add("hidden");
  resolve(value);
}
function promptForGitHubToken(){
  if(githubTokenPromptPromise)return githubTokenPromptPromise;
  const modal=$("githubTokenModal"),input=$("githubTokenInput"),status=$("githubTokenPromptStatus");
  if(!modal||!input)return Promise.resolve(null);
  githubTokenPromptPromise=new Promise(resolve=>{githubTokenPromptResolve=resolve});
  input.value="";
  if(status)status.textContent="토큰은 이 PC의 Windows 안전 저장소에 암호화해 저장됩니다.";
  modal.classList.remove("hidden");
  window.setTimeout(()=>input.focus(),50);
  return githubTokenPromptPromise;
}
$("githubTokenSave")?.addEventListener("click",()=>{
  const value=$("githubTokenInput")?.value?.trim()||"";
  if(!value){$("githubTokenPromptStatus").textContent="GitHub 토큰을 입력해 주세요.";return}
  finishGithubTokenPrompt(value);
});
$("githubTokenCancel")?.addEventListener("click",()=>finishGithubTokenPrompt(null));
$("githubTokenClose")?.addEventListener("click",()=>finishGithubTokenPrompt(null));
$("githubTokenModal")?.addEventListener("click",event=>{
  if(event.target===$("githubTokenModal"))finishGithubTokenPrompt(null);
});
$("githubTokenInput")?.addEventListener("keydown",event=>{
  if(event.key==="Enter"){event.preventDefault();$("githubTokenSave")?.click()}
  if(event.key==="Escape"){event.preventDefault();finishGithubTokenPrompt(null)}
});
async function uploadDiagnosticLog() {
  return uploadLogReport({ buttonId: "uploadDiagnosticLog", statusId: "diagnosticUploadStatus", reportTitle: "Easy Music 진단 로그", mode: "easy-music" });
}
async function uploadWinampLog() {
  return uploadLogReport({
    buttonId: "uploadWinampLog",
    statusId: "winampUploadStatus",
    reportTitle: "WinAmp/WACUP 및 MP3 공급 로그",
    mode: "winamp"
  });
}
async function copyDiagnosticLog(statusId = "diagnosticCopyStatus") {
  const text = buildDiagnosticLog();
  try {
    if (navigator.clipboard?.writeText) await navigator.clipboard.writeText(text);
    else {
      const area = document.createElement("textarea");
      area.value = text; area.style.position = "fixed"; area.style.opacity = "0";
      document.body.append(area); area.select();
      const copied = document.execCommand("copy"); area.remove();
      if (!copied) throw new Error("클립보드 복사를 허용하지 않았습니다.");
    }
    const status = document.getElementById(statusId);
    if (status) status.textContent = "진단 로그를 클립보드에 복사했습니다.";
  } catch (error) {
    recordDiagnosticLog("WARN", "진단 로그 클립보드 복사 제한", error?.stack || error?.message || String(error));
    const status = document.getElementById(statusId);
    if (status) status.textContent = "직접 복사 창을 열었습니다. Ctrl+A 후 Ctrl+C를 눌러 주세요.";
    window.prompt("브라우저가 자동 복사를 차단했습니다. 아래 내용을 선택해 Ctrl+C로 복사하세요.", text);
  }
}
window.addEventListener("error", event => recordDiagnosticLog("ERROR", event.message || "JavaScript 오류", (event.filename || "") + ":" + (event.lineno || "") + ":" + (event.colno || "") + (event.error?.stack ? "\\n" + event.error.stack : "")));
window.addEventListener("unhandledrejection", event => recordDiagnosticLog("ERROR", "처리되지 않은 비동기 오류", event.reason?.stack || event.reason?.message || String(event.reason)));


const defaults = {
  languages: ["한국어", "영어", "일본어", "중국어"],
  vocals: ["남성 보컬", "여성 보컬", "듀엣", "그룹·합창", "연주곡"],
  genres: ["발라드", "댄스", "팝", "록"]
};
const bpmMin = [60,70,80,90,100,110,120,130,140,150];
const bpmMax = [90,100,110,120,130,140,150,160,170,180];

function loadState() {
  try {
    const saved = JSON.parse(localStorage.getItem("easyMusic.state") || "{}");
    const removedBuiltInGenres = new Set(["트로트", "재즈", "클래식", "힙합·랩"]);
    const customChoices = Object.fromEntries(Object.keys(defaults).map(k => {
      const prior = Array.isArray(saved.customChoices?.[k]) ? saved.customChoices[k] : (Array.isArray(saved.choices?.[k]) ? saved.choices[k].filter(v => !defaults[k].includes(v)) : []);
      // A removed built-in may still be a user-added custom value (for example, 트로트).
      return [k, [...new Set(prior.filter(v => !defaults[k].includes(v)))]];
    }));
    const choices = Object.fromEntries(Object.keys(defaults).map(k => {
      const prior = Array.isArray(saved.choices?.[k]) ? saved.choices[k] : defaults[k];
      return [k, [...new Set([...defaults[k], ...prior].filter(v => !(k === "genres" && removedBuiltInGenres.has(v) && !customChoices[k].includes(v))))]];
    }));
    // Preserve every saved preset condition, including custom genres that share a former built-in label.
    const presets = Array.isArray(saved.presets) ? saved.presets : [];
    return { presets, customChoices, choices };
  } catch {
    return { presets: [], customChoices: Object.fromEntries(Object.keys(defaults).map(k => [k, []])), choices: structuredClone(defaults) };
  }
}
const state = loadState();
function normalizeFilterText(value) {
  return String(value || "").normalize("NFKC").toLocaleLowerCase();
}
// Search topic syntax: plain terms search; -term values exclude results.
function parseSearchTopic(value) {
  const raw = String(value || "").trim();
  const exclusions = [];
  const query = raw.replace(/-("([^"]+)"|([^\s,;]+))/g, (match, quoted, phrase, word) => {
    const term = String(phrase || word || "").trim();
    if (term) exclusions.push(term);
    return " ";
  }).replace(/\s+/g, " ").trim();
  return { query, exclusions };
}
function matchesTopicExclusions(value, exclusions) {
  const text = normalizeFilterText(value);
  const safeExclusions = Array.isArray(exclusions) ? exclusions : [];
  return safeExclusions.some(term => text.includes(normalizeFilterText(term)));
}
const WINAMP_OUTPUT_KEY = "easyMusic.winampOutput.v2";
let winampOutputActive = false;
let winampSyncChain = Promise.resolve();
let winampTransitionChain = Promise.resolve();
let lastWinampPositionSeconds = 0;
let lastWinampPlaying = false;
let winampDeliveredQueueIds = new Set();
let winampAppendInProgress = false;
let lastWinampAppendRetryAt = 0;
function winampQueueItems() {
  return youtubeQueue.map(item => ({
    id: item.id,
    title: item.title || "YouTube 음악",
    durationSeconds: Number(item.durationSeconds) || 0
  }));
}
let winampPlaylistWriteChain = Promise.resolve();
let winampPlaylistWriteSequence = 0;
async function writeWinampPlaylistFile(allowEmpty = false, reason = "목록 변경") {
  const native = window.easyMusicNative;
  if (!native?.winampWritePlaylist) return { ok: false, skipped: true };
  const allItems = winampQueueItems();
  const items = allItems;
  const sequence = ++winampPlaylistWriteSequence;
  const source = activePlaylistPresetId ? "클립 " + activePlaylistPresetId : "일반 재생목록";
  recordDiagnosticLog("INFO", "M3U 갱신 예약", "이유=" + reason + ", 원본=" + source + ", 클립 큐=" + youtubeQueue.length + "곡, 전달=" + items.length + "곡");
  // Serialize short rolling-window writes so an older snapshot cannot overwrite a newer one.
  const write = async () => {
    try {
      if (sequence !== winampPlaylistWriteSequence) {
        recordDiagnosticLog("INFO", "오래된 M3U 스냅샷 생략", "순번=" + sequence + ", 최신 순번=" + winampPlaylistWriteSequence);
        return { ok: true, skipped: true };
      }
      const result = await native.winampWritePlaylist({ items, allowEmpty });
      recordDiagnosticLog(result?.ok ? "INFO" : "ERROR", "Winamp M3U/M3U8 파일 생성",
        "요청 곡 수=" + items.length + ", 기록 곡 수=" + (result?.count ?? 0) +
        ", 순번=" + sequence + ", 이유=" + reason + ", M3U=" + (result?.path || "") + ", M3U8=" + (result?.path8 || "") +
        ", 수정 시각=" + (result?.modifiedAt || "미확인") +
        ", M3U 항목=" + (result?.m3uCount ?? "미확인") + ", M3U8 항목=" + (result?.m3u8Count ?? "미확인") +
        ", 파일 내용 동일=" + (result?.identical ?? "미확인") + ", MP3 준비 실패=" + (result?.failedCount ?? 0) + "곡" +
        (result?.preserved ? ", 빈 목록 덮어쓰기 방지" : "") + (result?.error ? ", 오류=" + result.error : ""));
      return result;
    } catch (error) {
      recordDiagnosticLog("ERROR", "Winamp M3U/M3U8 파일 생성 예외", error?.stack || error?.message || String(error));
      return { ok: false, error: error?.message || String(error) };
    }
  };
  winampPlaylistWriteChain = winampPlaylistWriteChain.catch(() => {}).then(write);
  return winampPlaylistWriteChain;
}
function syncWinampQueue(force = false) {
  const native = window.easyMusicNative;
  if (!winampOutputActive || !native?.winampSync) {
    recordDiagnosticLog("INFO", "Winamp 목록 동기화 건너뜀", "연결 비활성 또는 Windows 브리지 없음");
    return Promise.resolve({ ok: true, skipped: true });
  }
  const items = winampQueueItems();
  recordDiagnosticLog("INFO", "Winamp 목록 동기화 요청", "전달 대상 " + items.length + "곡, 현재 인덱스 " + currentQueueIndex + ", 전체 교체=" + force);
  winampSyncChain = winampSyncChain.catch(() => {}).then(async () => {
    const result = await native.winampSync({ items, currentIndex: currentQueueIndex, force, playCurrent: playerIsPlaying });
    recordDiagnosticLog(result?.ok ? "INFO" : "ERROR", "Winamp 목록 동기화 응답",
      "요청 " + items.length + "곡; 추가 " + (result?.added ?? result?.count ?? "미확인") + "곡; 교체=" + Boolean(result?.replace) +
      (result?.error ? "\n오류: " + result.error : "") +
      (Array.isArray(result?.logs) ? "\n" + result.logs.join("\n") : ""));
    if (!result?.ok) throw new Error(result?.error || "Winamp 목록 동기화 실패");
    winampDeliveredQueueIds = new Set(items.map(item => String(item.id)));
    recordDiagnosticLog("INFO", "Winamp 전달 이력 갱신", "전달 완료 추적=" + winampDeliveredQueueIds.size + "곡");
    return result;
  }).catch(error => { recordDiagnosticLog("ERROR", "Winamp 목록 동기화 예외", error?.stack || error?.message || String(error)); throw error; });
  return winampSyncChain;
}

async function syncWinampQueueAfterChange(reason, addedItems = []) {
  if (!winampOutputActive) return true;
  const native = window.easyMusicNative;
  const candidates = (Array.isArray(addedItems) ? addedItems : [])
    .filter(item => item && /^[A-Za-z0-9_-]{11}$/.test(String(item.id || "")));
  const items = candidates.filter(item => !winampDeliveredQueueIds.has(String(item.id)));
  if (!items.length) return true;
  if (!native?.winampAppendToLivePlaylist) {
    recordDiagnosticLog("ERROR", "자동 곡 WACUP 전달 실패", "append 기능을 찾을 수 없습니다.");
    playerMessage("새 곡은 이지뮤직 목록에 추가됐지만 WACUP 전달 기능을 찾지 못했습니다. 현재 재생은 유지합니다.");
    return false;
  }
  if (winampAppendInProgress) {
    recordDiagnosticLog("WARN", "Winamp append 중복 요청 보류", "다른 append가 끝난 뒤 감시 주기에서 다시 확인합니다.");
    return false;
  }
  winampAppendInProgress = true;
  recordDiagnosticLog("INFO", "자동 곡 WACUP 직접 추가 시작",
    "이유=" + (reason || "자동 보충") + ", 신규 미전달 곡=" + items.length + "곡; IPC_ENQUEUEFILE append 경로");
  try {
    const result = await native.winampAppendToLivePlaylist({
      items, trackQueue: true,
      resumeIfAtEnd: /자동|누락/.test(String(reason || ""))
    });
    recordDiagnosticLog(result?.ok ? "INFO" : "ERROR", "자동 곡 WACUP 직접 추가 결과",
      "요청=" + items.length + "곡, 추가=" + (result?.count ?? "미확인") +
      ", 기존 PL=" + (result?.beforeCount ?? "미확인") + ", 이후 PL=" + (result?.afterCount ?? "미확인") +
      ", 재생 유지=" + (result?.playbackPreserved ?? "미확인") +
      ", 끝곡 자동 재개=" + Boolean(result?.autoResumed) +
      (result?.error ? ", 오류=" + result.error : ""));
    if (!result?.ok) throw new Error(result?.error || "WACUP 재생목록 추가 확인 실패");
    const addedIds = Array.isArray(result.addedIds) ? result.addedIds.map(String) : items.map(item => String(item.id));
    for (const id of addedIds) winampDeliveredQueueIds.add(id);
    const failedCount = Array.isArray(result.failed) ? result.failed.length : 0;
    recordDiagnosticLog("INFO", "자동 곡 WACUP 전달 완료",
      (reason || "자동 보충") + ", 실제 추가=" + result.count + "곡, 준비 실패=" + failedCount + "곡, 누적 추적=" + winampDeliveredQueueIds.size + "곡");
    if (failedCount) playerMessage("준비된 " + result.count + "곡은 PL에 추가했고, 실패한 " + failedCount + "곡은 다시 시도합니다.");
    return true;
  } catch (error) {
    recordDiagnosticLog("ERROR", "자동 곡 WACUP 전달 실패",
      (reason || "자동 보충") + "\n" + (error?.stack || error?.message || String(error)));
    playerMessage("새 곡을 WACUP에 추가하지 못했습니다. 자동 감시가 다시 전달을 시도합니다.");
    return false;
  } finally {
    winampAppendInProgress = false;
  }
}
async function setWinampOutput(enabled) {
  const toggle = $("winampOutput");
  const native = window.easyMusicNative;
  if (enabled) {
    if (!native?.winampSync) throw new Error("Winamp 연동은 Windows 데스크톱 앱에서만 사용할 수 있습니다.");
    const startIndex = currentQueueIndex >= 0 ? currentQueueIndex : (youtubeQueue.length ? 0 : -1);
    const youtubePosition = currentQueueIndex >= 0
      ? Math.max(0, Number(nativeAudioPlayer?.currentTime ?? youtubePlayer?.getCurrentTime?.()) || 0) : 0;
    const wasYoutubePlaying = Boolean(playerIsPlaying || (nativeAudioPlayer && !nativeAudioPlayer.paused) || youtubePlayer?.getPlayerState?.() === 1);
    // Winamp receives the complete queue only after every item is saved as MP3.
    const outgoingItems = winampQueueItems();
    recordDiagnosticLog("INFO", "Winamp 연결 및 재생목록 전송 시작", "전체 대기곡=" + outgoingItems.length + ", 전체 MP3 저장 후 한 번에 전달, 시작 인덱스=" + startIndex + ", 재생 위치=" + youtubePosition.toFixed(1) + "초");
    const result = await native.winampSync({
      items: outgoingItems, currentIndex: startIndex, force: true,
      playCurrent: startIndex >= 0, seekSeconds: youtubePosition
    });
    recordDiagnosticLog(result?.ok ? "INFO" : "ERROR", "Winamp 연결/목록 전송 결과",
      "성공=" + Boolean(result?.ok) + ", 추가=" + (result?.added ?? result?.count ?? "미확인") +
      (result?.error ? "\n오류: " + result.error : "") +
      (Array.isArray(result?.logs) ? "\n" + result.logs.join("\n") : ""));
    if (!result?.ok) {
      if (youtubePlayer?.unMute) youtubePlayer.unMute();
      recordDiagnosticLog("WARN", "Easy Music 음소거 해제", "Winamp 연결 실패로 YouTube 소리를 복구했습니다.");
      if (startIndex >= 0) startYoutubeVideo(youtubeQueue[startIndex].id, wasYoutubePlaying, youtubePosition);
      throw new Error(result?.error || "Winamp 연결에 실패했습니다.");
    }
    if (youtubePlayer?.mute) youtubePlayer.mute();
    if (youtubePlayer?.pauseVideo) youtubePlayer.pauseVideo();
    if (nativeAudioPlayer && !nativeAudioPlayer.paused) nativeAudioPlayer.pause();
    recordDiagnosticLog("INFO", "YouTube 재생 전환", "Winamp M3U 로드 확인 후 YouTube 플레이어를 일시정지하고 음소거했습니다.");
    winampOutputActive = true;
    winampDeliveredQueueIds = new Set((Array.isArray(result.addedIds) ? result.addedIds : []).map(String));
    recordDiagnosticLog("INFO", "최초 Winamp 전달 이력 설정", "전달 완료 추적=" + winampDeliveredQueueIds.size + "곡");
    currentQueueIndex = startIndex;
    lastWinampPositionSeconds = youtubePosition;
    lastWinampPlaying = wasYoutubePlaying;
    playerIsPlaying = startIndex >= 0;
    await native.winampVolume(Number($("youtubeVolume")?.value || 70));
    renderYoutubeQueue(); syncPlayToggle();
    if (startIndex >= 0 && youtubeQueue.length - startIndex - 1 <= 5) refillPresetQueue();
    playerMessage(startIndex >= 0
      ? "Winamp 재생목록에 곡을 보내고 현재 위치부터 재생합니다."
      : "Winamp가 실행됐습니다. 곡을 추가하면 Winamp 재생목록으로 보냅니다.");
  } else {
    // Switch routing to YouTube immediately so a clip click during the
    // Winamp shutdown/status wait cannot be sent to the still-closing Winamp.
    winampOutputActive = false;
    if (youtubePlayer?.unMute) youtubePlayer.unMute();
    recordDiagnosticLog("INFO", "Winamp 송출 해제 시작", "YouTube 재생 경로를 먼저 활성화했습니다.");
    let resumeSeconds = lastWinampPositionSeconds;
    let resumePlaying = lastWinampPlaying;
    try {
      const status = await native?.winampStatus?.();
      if (status?.ok) {
        const index = Number(status.index);
        if (index >= 0 && index < youtubeQueue.length) currentQueueIndex = index;
        resumeSeconds = Math.max(0, Number(status.positionSeconds) || 0);
        resumePlaying = Boolean(status.playing);
      }
    } catch {}
    try { if (native?.winampPause) await native.winampPause(); } catch {}
    if (currentQueueIndex >= 0 && youtubeQueue[currentQueueIndex]) {
      startYoutubeVideo(youtubeQueue[currentQueueIndex].id, resumePlaying, resumeSeconds);
    }
    playerIsPlaying = resumePlaying;
    lastWinampPositionSeconds = 0; lastWinampPlaying = false;
    syncPlayToggle();
    playerMessage("Winamp 송출을 해제했습니다. 현재 곡의 재생 위치에서 이어 듣습니다.");
  }
  try { localStorage.setItem(WINAMP_OUTPUT_KEY, String(enabled)); } catch {}
  if (toggle) toggle.checked = enabled;
}
function requestWinampOutput(enabled) {
  winampTransitionChain = winampTransitionChain.catch(() => {}).then(() => setWinampOutput(enabled));
  return winampTransitionChain;
}
function bindWinampOutputPreference() {
  const toggle = $("winampOutput");
  if (!toggle) return;
  const label = toggle.closest(".winamp-output-toggle");
  const note = document.querySelector(".winamp-output-note");
  if (!window.easyMusicNative?.winampSync) {
    if (label) label.classList.add("hidden");
    if (note) note.classList.add("hidden");
    toggle.checked = false;
    try { localStorage.setItem(WINAMP_OUTPUT_KEY, "false"); } catch {}
    return;
  }
  let savedPreference = null;
  try { savedPreference = localStorage.getItem(WINAMP_OUTPUT_KEY); } catch {}
  toggle.checked = savedPreference === "true";
  toggle.addEventListener("change", async () => {
    try {
      await requestWinampOutput(toggle.checked);
    } catch (error) {
      winampOutputActive = false;
      toggle.checked = false;
      try { localStorage.setItem(WINAMP_OUTPUT_KEY, "false"); } catch {}
      if (youtubePlayer?.unMute) youtubePlayer.unMute();
      recordDiagnosticLog("ERROR", "Winamp 연결 실패", error?.stack || error?.message || String(error));
      playerMessage("Winamp 연결 실패: " + error.message + " To Winamp 설정은 유지했습니다. Winamp 설치 상태를 확인한 뒤 체크를 껐다가 다시 켜 주세요.");
    }
  });
  if (toggle.checked) {
    setTimeout(() => requestWinampOutput(true).catch(error => {
      winampOutputActive = false;
      toggle.checked = false;
      try { localStorage.setItem(WINAMP_OUTPUT_KEY, "false"); } catch {}
      if (youtubePlayer?.unMute) youtubePlayer.unMute();
      recordDiagnosticLog("ERROR", "Winamp 자동 연결 실패", error?.stack || error?.message || String(error));
      playerMessage("Winamp 자동 연결 실패: " + error.message + " To Winamp 설정은 유지했습니다. Winamp 설치 상태를 확인한 뒤 체크를 껐다가 다시 켜 주세요.");
    }), 600);
  }
}
let mode = "all";
let editingId = null;
let activePresetId = null;
let longPressTimer = null;
let timelineAnchor = null;
let selectedSlots = new Set();

function saveState() {
  localStorage.setItem("easyMusic.state", JSON.stringify(state));
}
function selectedValues(id) {
  return [...$(id).querySelectorAll(".chip.active")].map(b => b.dataset.value);
}
function renderChips(id, selected = []) {
  const el = $(id);
  el.replaceChildren();
  state.choices[id].forEach(value => {
    const custom = state.customChoices[id].includes(value);
    const wrap = document.createElement("span");
    wrap.className = custom ? "custom-chip-wrap" : "chip-wrap";
    const b = document.createElement("button");
    b.type = "button";
    b.className = "chip" + (selected.includes(value) ? " active" : "");
    b.textContent = value;
    b.dataset.value = value;
    b.setAttribute("aria-pressed", String(selected.includes(value)));
    b.addEventListener("click", () => {
      b.classList.toggle("active");
      b.setAttribute("aria-pressed", String(b.classList.contains("active")));
    });
    if (custom) {
      let choicePressTimer = null;
      let choiceLongPressed = false;
      b.addEventListener("pointerdown", event => {
        choiceLongPressed = false;
        clearTimeout(choicePressTimer);
        choicePressTimer = setTimeout(() => {
          choiceLongPressed = true;
          openChoiceMenu(event, id, value);
        }, 550);
      });
      ["pointerup", "pointerleave", "pointercancel"].forEach(type =>
        b.addEventListener(type, () => clearTimeout(choicePressTimer))
      );
      b.addEventListener("contextmenu", event => {
        event.preventDefault();
        choiceLongPressed = true;
        openChoiceMenu(event, id, value);
      });
      b.addEventListener("click", event => {
        if (choiceLongPressed) {
          event.preventDefault();
          event.stopImmediatePropagation();
          choiceLongPressed = false;
        }
      }, true);
      b.title = "길게 눌러 수정 또는 삭제";
    }
    wrap.append(b);
    el.append(wrap);
  });
  const add = document.createElement("button");
  add.type = "button";
  add.className = "chip add";
  add.textContent = "＋ 추가";
  add.addEventListener("click", () => {
    const value = prompt("추가할 항목을 입력하세요.");
    const clean = value?.trim();
    if (!clean) return;
    if (state.choices[id].includes(clean)) {
      alert("이미 등록된 항목입니다.");
      return;
    }
    state.choices[id].push(clean);
    state.customChoices[id].push(clean);
    saveState();
    renderChips(id, [...selectedValues(id), clean]);
  });
  el.append(add);
}
function renderAllChips(selected = {}) {
  Object.keys(defaults).forEach(id => renderChips(id, selected[id] || []));
}
function syncBpmLabels() {
  $("maxBpmValue").textContent = $("maxBpm").querySelector(".active")?.textContent || "130";
  $("minBpmValue").textContent = $("minBpm").querySelector(".active")?.textContent || "80";
}
function renderBpm(id, options, selected) {
  const el = $(id);
  el.replaceChildren();
  options.forEach(value => {
    const b = document.createElement("button");
    b.type = "button";
    b.className = "chip" + (Number(value) === Number(selected) ? " active" : "");
    b.textContent = value;
    b.addEventListener("click", () => {
      const min = id === "minBpm" ? value : Number($("minBpm").querySelector(".active")?.textContent || 80);
      const max = id === "maxBpm" ? value : Number($("maxBpm").querySelector(".active")?.textContent || 130);
      if (Number(min) > Number(max)) {
        alert("최저 BPM은 최고 BPM보다 클 수 없습니다.");
        return;
      }
      el.querySelectorAll(".chip").forEach(x => x.classList.remove("active"));
      b.classList.add("active");
    });
    el.append(b);
  });
}
function setMode(value) {
  mode = value;
  $("allDayMode").classList.toggle("selected", value === "all");
  $("scheduledMode").classList.toggle("selected", value === "scheduled");
  $("timePanel").classList.toggle("hidden", value !== "scheduled");
}
$("allDayMode").addEventListener("click", () => setMode("all"));
$("scheduledMode").addEventListener("click", () => setMode("scheduled"));

function slotTime(index) {
  const n = ((index % 48) + 48) % 48;
  return String(Math.floor(n / 2)).padStart(2, "0") + ":" + (n % 2 ? "30" : "00");
}
function timeSlot(value) {
  const [h, m] = value.split(":").map(Number);
  return h * 2 + (m >= 30 ? 1 : 0);
}
function markRange() {
  $("timeline").querySelectorAll(".slot").forEach((slot, i) => slot.classList.toggle("active", selectedSlots.has(i)));
}
function buildTimeline() {
  const hours = $("timelineHours"), el = $("timeline");
  hours.replaceChildren(); el.replaceChildren();
  for (let hour = 0; hour < 24; hour++) {
    const label = document.createElement("span");
    label.textContent = String(hour).padStart(2, "0"); hours.append(label);
  }
  for (let i = 0; i < 48; i++) {
    const b = document.createElement("button");
    b.type = "button"; b.className = "slot";
    b.title = slotTime(i) + "부터 30분";
    b.setAttribute("aria-label", slotTime(i) + "부터 30분 선택/해제");
    b.setAttribute("aria-pressed", "false");
    b.addEventListener("click", () => {
      if (selectedSlots.has(i)) selectedSlots.delete(i); else selectedSlots.add(i);
      b.setAttribute("aria-pressed", String(selectedSlots.has(i)));
      markRange();
    });
    el.append(b);
  }
  markRange();
}
$("startTime").addEventListener("change", () => {});
$("endTime").addEventListener("change", () => {});
buildTimeline();

function randomSettings() {
  return Object.fromEntries(["languages", "bpm", "vocals", "genres"].map(key => [key, $("random-" + key).getAttribute("aria-pressed") === "true"]));
}
function applyRandomSettings(settings = {}) {
  ["languages", "bpm", "vocals", "genres"].forEach(key => {
    const button = $("random-" + key);
    const active = Boolean(settings[key]);
    button.classList.toggle("active", active);
    button.setAttribute("aria-pressed", String(active));
  });
}
document.querySelectorAll(".random-toggle").forEach(button => {
  button.addEventListener("click", () => {
    const active = button.getAttribute("aria-pressed") !== "true";
    button.classList.toggle("active", active);
    button.setAttribute("aria-pressed", String(active));
  });
});

function collect() {
  const min = Number($("minBpm").querySelector(".active")?.textContent || 80);
  const max = Number($("maxBpm").querySelector(".active")?.textContent || 130);
  if (min > max) throw new Error("최저 BPM은 최고 BPM보다 클 수 없습니다.");
  const defaultRandom = mode === "all" || selectedSlots.size === 0;
  return {
    mode: defaultRandom ? "all" : "scheduled",
    topic: $("searchTopic").value.trim(),
    random: defaultRandom ? {languages:true,bpm:true,vocals:true,genres:true} : randomSettings(),
    time: defaultRandom ? "하루 종일 · 기본 랜덤" : [...selectedSlots].sort((a,b)=>a-b).map(slotTime).join(", "),
    slots: defaultRandom ? [] : [...selectedSlots].sort((a,b)=>a-b),
    languages: selectedValues("languages"),
    minBpm: min,
    maxBpm: max,
    vocals: selectedValues("vocals"),
    genres: selectedValues("genres")
  };
}
function summary(p) {
  const tags = [p.topic, ...p.languages, ...p.vocals, ...p.genres].filter(Boolean);
  tags.push("BPM " + p.minBpm + "–" + p.maxBpm);
  const randomLabels = { languages: "언어", bpm: "BPM", vocals: "보컬", genres: "장르" };
  Object.keys(randomLabels).filter(key => p.random?.[key]).forEach(key => tags.push(randomLabels[key] + " 랜덤"));
  return tags.join(" · ") || "취향 조건 없음";
}
function renderList() {
  $("presetCount").textContent = state.presets.length + "개";
  const list = $("presetList");
  list.replaceChildren();
  if (!state.presets.length) {
    const empty = document.createElement("div");
    empty.className = "empty";
    empty.textContent = "아직 편성 항목이 없습니다. 위에서 취향을 선택하고 리스트에 추가해 주세요.";
    list.append(empty);
    return;
  }
  state.presets.forEach(p => {
    const row = document.createElement("div");
    row.className = "preset";
    row.dataset.id = p.id;
    const detail = document.createElement("div");
    const name = document.createElement("strong");
    const description = document.createElement("small");
    const time = document.createElement("span");
    name.textContent = p.name;
    description.textContent = summary(p);
    time.className = "tag";
    time.textContent = p.time || "하루 종일";
    detail.append(name, description);
    const actions=document.createElement("button");
    actions.type="button";
    actions.className="preset-menu-button";
    actions.textContent="⋯";
    actions.setAttribute("aria-label",p.name+" 편집 메뉴");
    actions.title="수정 또는 삭제";
    ["pointerdown","pointerup"].forEach(type=>actions.addEventListener(type,event=>event.stopPropagation()));
    actions.addEventListener("click",event=>{
      event.preventDefault();event.stopPropagation();
      openMenu({clientX:event.clientX,clientY:event.clientY},p.id);
    });
    row.append(detail, time, actions);
    let didLongPress = false;
    row.addEventListener("pointerdown", event => {
      didLongPress = false; clearTimeout(longPressTimer);
      longPressTimer = setTimeout(() => { didLongPress = true; openMenu(event, p.id); }, 550);
    });
    row.addEventListener("pointerup", event => {
      clearTimeout(longPressTimer);
      if (!didLongPress) openPresetPlaylist(p.id);
    });
    ["pointerleave", "pointercancel"].forEach(type => row.addEventListener(type, () => clearTimeout(longPressTimer)));
    row.addEventListener("contextmenu", event => { event.preventDefault(); didLongPress = true; openMenu(event, p.id); });
    list.append(row);
  });
}
let menuTarget = { type: "preset" };
function positionContextMenu(event) {
  const menu = $("contextMenu");
  const x = event.clientX || window.innerWidth / 2;
  const y = event.clientY || window.innerHeight / 2;
  menu.style.left = Math.max(8, Math.min(x, window.innerWidth - 140)) + "px";
  menu.style.top = Math.max(8, Math.min(y, window.innerHeight - 110)) + "px";
  menu.classList.remove("hidden");
}
function openMenu(event, id) {
  menuTarget = { type: "preset", id };
  positionContextMenu(event);
}
function openChoiceMenu(event, category, value) {
  menuTarget = { type: "choice", category, value };
  positionContextMenu(event);
}
$("contextMenu").addEventListener("click", event => {
  const action = event.target.dataset.action;
  if (!action) return;
  $("contextMenu").classList.add("hidden");
  if (menuTarget.type === "choice") {
    const { category, value } = menuTarget;
    if (action === "edit") {
      const next = prompt("항목 이름을 수정하세요.", value);
      const clean = next?.trim();
      if (!clean || clean === value) return;
      if (state.choices[category].includes(clean)) {
        alert("이미 등록된 항목입니다.");
        return;
      }
      state.choices[category] = state.choices[category].map(v => v === value ? clean : v);
      state.customChoices[category] = state.customChoices[category].map(v => v === value ? clean : v);
      state.presets.forEach(p => {
        if (Array.isArray(p[category])) p[category] = p[category].map(v => v === value ? clean : v);
      });
      const selected = selectedValues(category).map(v => v === value ? clean : v);
      saveState();
      renderChips(category, selected);
      renderList();
    } else if (action === "delete") {
      if (!confirm("직접 추가한 항목 '" + value + "'을(를) 삭제할까요?\n저장된 편성에서도 이 항목이 제거됩니다.")) return;
      const selected = selectedValues(category).filter(v => v !== value);
      state.choices[category] = state.choices[category].filter(v => v !== value);
      state.customChoices[category] = state.customChoices[category].filter(v => v !== value);
      state.presets.forEach(p => {
        if (Array.isArray(p[category])) p[category] = p[category].filter(v => v !== value);
      });
      saveState();
      renderChips(category, selected);
      renderList();
    }
    return;
  }
  const preset = state.presets.find(p => p.id === menuTarget.id);
  if (!preset) return;
  if (action === "delete") {
    if (confirm("이 편성 항목을 삭제할까요?")) {
      const deletedId = menuTarget.id;
      state.presets = state.presets.filter(p => p.id !== deletedId);
      delete presetQueues[deletedId];
      if (activePlaylistPresetId === deletedId) {
        activePlaylistPresetId = null;
        youtubeQueue = [];
        currentQueueIndex = -1;
        queueSelectedIndices.clear();
        queueSelectionAnchor = -1;
        saveYoutubeQueue();
        recordDiagnosticLog("INFO","활성 클립 삭제","Easy Music 큐만 비우고 WinAmp/WACUP의 기존 PL 파일과 재생 상태는 변경하지 않습니다.");
        renderYoutubeQueue();
      }
      if (editingId === deletedId) resetForm();
      savePresetQueues();
      saveState();
      renderList();
    }
  } else if (action === "edit") {
    closePlaylistPopup();
    editingId = preset.id;
    fillForm(preset);
    $("addPreset").textContent = "수정 내용 저장";
    $("addPreset").scrollIntoView({ behavior: "smooth", block: "center" });
  }
});
function legacySlotsFromTime(time) {
  if (!time || !time.includes("–")) return [];
  const [start,end]=time.split("–"), a=timeSlot(start), b=timeSlot(end), out=[];
  for(let i=0;i<48;i++){const inside=a===b?false:a<b?i>=a&&i<b:i>=a||i<b;if(inside)out.push(i)}
  return out;
}
function fillForm(p) {
  setMode(p.mode);
  $("searchTopic").value = p.topic || "";
  applyRandomSettings(p.random || {});
  renderAllChips(p);
  renderBpm("minBpm", bpmMin, p.minBpm);
  renderBpm("maxBpm", bpmMax, p.maxBpm);
  selectedSlots = new Set(Array.isArray(p.slots) ? p.slots : legacySlotsFromTime(p.time));
  markRange();
}
function resetForm() {
  editingId = null;
  $("searchTopic").value = "";
  applyRandomSettings();
  renderAllChips();
  renderBpm("minBpm", bpmMin, 80);
  renderBpm("maxBpm", bpmMax, 130);
  $("startTime").value = "08:00";
  $("endTime").value = "10:00";
  timelineAnchor = null;
  markRange();
  setMode("all");
  $("addPreset").textContent = "＋ 리스트에 추가";
}
$("addPreset").addEventListener("click", () => {
  // A deleted preset must never leave the form in a stale edit state.
  if (editingId && !state.presets.some(p => p.id === editingId)) resetForm();
  let preset;
  try { preset = collect(); } catch (error) { alert(error.message); return; }
  if (preset.mode === "scheduled" && preset.time.split("–")[0] === preset.time.split("–")[1]) {
    alert("시작 시간과 종료 시간을 다르게 설정해 주세요.");
    return;
  }
  if (editingId) {
    const old = state.presets.find(p => p.id === editingId);
    preset.id = editingId;
    preset.name = old?.name || "선택";
    state.presets = state.presets.map(p => p.id === editingId ? preset : p);
  } else {
    preset.id = (crypto.randomUUID ? crypto.randomUUID() : String(Date.now()));
    if (preset.mode === "all") {
      if (state.presets.some(p => p.mode === "all")) {
        alert("하루 종일 적용하는 기본 음악은 하나만 등록할 수 있습니다. 기존 기본 음악을 수정해 주세요.");
        return;
      }
      preset.name = "기본 음악";
    } else {
      const next = state.presets.filter(p => p.mode === "scheduled").length + 2;
      preset.name = "선택 " + next;
    }
    state.presets.push(preset);
  }
  saveState();
  renderList();
  const savedPresetId = preset.id;
  if (editingId) {
    delete presetQueues[editingId];
    savePresetQueues();
  }
  // Saving a new clip must never interrupt a track already in progress.
  // Treat playing, paused, buffering, and not-yet-ready autoplay as an active track.
  const playerState = youtubePlayer && typeof youtubePlayer.getPlayerState === "function"
    ? youtubePlayer.getPlayerState()
    : -1;
  const preserveCurrentTrack = Boolean(
    currentVideoId &&
    currentQueueIndex >= 0 &&
    (playerIsPlaying || pendingVideoId || pendingAutoPlay || [1, 2, 3].includes(playerState))
  );
  resetForm();
  if (preserveCurrentTrack) {
    playerMessage("새 음악 클립을 저장했습니다. 현재 곡이 끝난 뒤 시간 편성에 따라 전환됩니다.");
  } else {
    openPlaylistPopup(savedPresetId);
  }
});

function showAbout() { $("aboutModal").classList.remove("hidden"); }
function hideAbout() { $("aboutModal").classList.add("hidden"); }
$("closeAbout").addEventListener("click", hideAbout);
$("aboutButton").addEventListener("click", showAbout);
$("aboutModal").addEventListener("click", event => {
  if (event.target === $("aboutModal")) hideAbout();
});
window.addEventListener("keydown", event => {
  if (event.key === "Escape") hideAbout();
});
window.addEventListener("click", event => {
  if (!event.target.closest("#contextMenu") && !event.target.closest(".preset")) $("contextMenu").classList.add("hidden");
});
renderAllChips();
renderBpm("minBpm", bpmMin, 80);
renderBpm("maxBpm", bpmMax, 130);
renderList();
requestAnimationFrame(()=>showAbout());


/* YouTube official IFrame Player API and playlist popup */
const YT_QUEUE_KEY="easyMusic.youtubeQueue";
const PRESET_QUEUES_KEY="easyMusic.presetQueues";
const PRESET_QUEUE_FILTER_VERSION="11";
let youtubeQueue=[],currentQueueIndex=-1,youtubePlayer=null,youtubeApiReady=false,pendingVideoId=null,pendingAutoPlay=false,pendingStartSeconds=0,currentVideoId=null,activePlaylistPresetId=null,playerIsPlaying=false,draggedQueueIndex=-1,consecutivePlaybackErrors=0;
let queueSelectedIndices=new Set(),queueSelectionAnchor=-1,bulkMenuTarget=null,bulkMenuTimer=null;
let presetQueues={};
let searchFilterGeneration=0;
function resetAutomaticSearchQueuesForExcludedWords() {
  searchFilterGeneration++;
  presetQueues = {};
  savePresetQueues();
  if (!activePlaylistPresetId) return;
  const currentItem = currentQueueIndex >= 0 ? youtubeQueue[currentQueueIndex] : null;
  youtubeQueue = currentItem ? [currentItem] : [];
  currentQueueIndex = currentItem ? 0 : -1;
  queueRefillPage = 1;
  persistActiveQueue();
  renderYoutubeQueue();
  playerMessage(currentItem
    ? "검색 조건을 변경했습니다. 현재 곡이 끝나면 새 조건으로 검색합니다."
    : "검색 조건을 변경했습니다. 목록을 다시 열면 새 조건으로 검색합니다.");
}
function loadYoutubeQueue(){
  try{
    const v=JSON.parse(localStorage.getItem(YT_QUEUE_KEY)||"[]");
    if(!Array.isArray(v))return[];
    const seenIds=new Set(),seenTitles=new Set();
    return v.filter(item=>{
      if(!item||!/^[A-Za-z0-9_-]{11}$/.test(item.id)||seenIds.has(item.id)||isKnownUnplayable(item.id))return false;
      const titleKey=normalizeSongDedupeKey(item.title);
      if(titleKey&&seenTitles.has(titleKey))return false;
      seenIds.add(item.id);if(titleKey)seenTitles.add(titleKey);
      return true;
    });
  }catch{return[]}
}
function saveYoutubeQueue(){localStorage.setItem(YT_QUEUE_KEY,JSON.stringify(youtubeQueue))}
const UNPLAYABLE_VIDEO_KEY="easyMusic.unplayableVideos";
const UNPLAYABLE_VIDEO_TTL=30*24*60*60*1000;
function loadUnplayableVideos(){
  try{
    const saved=JSON.parse(localStorage.getItem(UNPLAYABLE_VIDEO_KEY)||"{}");
    const now=Date.now(),clean={};
    for(const [id,stamp] of Object.entries(saved)){
      if(/^[A-Za-z0-9_-]{11}$/.test(id)&&Number.isFinite(Number(stamp))&&now-Number(stamp)<UNPLAYABLE_VIDEO_TTL)clean[id]=Number(stamp);
    }
    localStorage.setItem(UNPLAYABLE_VIDEO_KEY,JSON.stringify(clean));
    return clean;
  }catch{return{}}
}
let unplayableVideos=loadUnplayableVideos();
function isKnownUnplayable(id){return Boolean(unplayableVideos[id])}
function rememberUnplayableVideo(id){
  if(!/^[A-Za-z0-9_-]{11}$/.test(id||""))return;
  unplayableVideos[id]=Date.now();
  try{localStorage.setItem(UNPLAYABLE_VIDEO_KEY,JSON.stringify(unplayableVideos))}catch{}
}

function loadPresetQueues(){
  try{
    const savedVersion=localStorage.getItem("easyMusic.presetQueueFilterVersion");
    if(savedVersion!==PRESET_QUEUE_FILTER_VERSION){
      localStorage.removeItem(PRESET_QUEUES_KEY);
      localStorage.setItem("easyMusic.presetQueueFilterVersion",PRESET_QUEUE_FILTER_VERSION);
      return {};
    }
    const v=JSON.parse(localStorage.getItem(PRESET_QUEUES_KEY)||"{}");
    if(!v||typeof v!=="object")return {};
    const clean={};
    for(const [key,items] of Object.entries(v)){
      if(!Array.isArray(items))continue;
      const seen=new Set(),seenTitles=new Set();
      clean[key]=items.filter(item=>{
        if(!item||!/^[A-Za-z0-9_-]{11}$/.test(item.id||"")||seen.has(item.id)||isKnownUnplayable(item.id)||COMPILATION_TITLE_FILTER.test(String(item.title||"")))return false;
        const titleKey=normalizeSongDedupeKey(item.title);
        if(titleKey&&seenTitles.has(titleKey))return false;
        seen.add(item.id);if(titleKey)seenTitles.add(titleKey);return true;
      });
    }
    return clean;
  }catch{return{}}
}
function savePresetQueues(){localStorage.setItem(PRESET_QUEUES_KEY,JSON.stringify(presetQueues))}
function extractYoutubeId(raw){try{const u=new URL(raw.trim());if(!["youtube.com","www.youtube.com","m.youtube.com","youtu.be","www.youtu.be","youtube-nocookie.com","www.youtube-nocookie.com"].includes(u.hostname))return null;let id="";if(u.hostname.includes("youtu.be"))id=u.pathname.split("/").filter(Boolean)[0]||"";else if(u.pathname==="/watch")id=u.searchParams.get("v")||"";else if(/^\/(embed|shorts|live)\//.test(u.pathname))id=u.pathname.split("/")[2]||"";return/^[A-Za-z0-9_-]{11}$/.test(id)?id:null}catch{return null}}
function playerMessage(v){$("playerMessage").textContent=v}
function ensureYoutubeApi(){if(window.YT&&window.YT.Player){youtubeApiReady=true;createYoutubePlayer();return}if(document.getElementById("youtube-iframe-api"))return;const s=document.createElement("script");s.id="youtube-iframe-api";s.src="https://www.youtube.com/iframe_api";document.head.append(s)}
window.onYouTubeIframeAPIReady=()=>{youtubeApiReady=true;createYoutubePlayer()};
function createYoutubePlayer(){
  if(!youtubeApiReady||!pendingVideoId||youtubePlayer)return;
  const id=pendingVideoId;pendingVideoId=null;
  $("youtubePlayerWrap").classList.remove("hidden");
  requestAnimationFrame(()=>clampVideoWindow());
  youtubePlayer=new YT.Player("youtubePlayer",{
    width:"100%",height:"100%",videoId:id,
    playerVars:{playsinline:1,rel:0,controls:1,fs:1,mute:1,origin:window.location.origin,widget_referrer:window.location.href},
    events:{
      onReady:()=>{
        const frame=youtubePlayer.getIframe();
        if(frame)frame.setAttribute("referrerpolicy","strict-origin-when-cross-origin");
        if(window.easyMusicNative?.youtubeAudioUrl){youtubePlayer.mute();youtubePlayer.setVolume(0);}
        else if(youtubeMuted)youtubePlayer.mute();else youtubePlayer.setVolume(lastYoutubeVolume);
        if(pendingStartSeconds>0)youtubePlayer.seekTo(pendingStartSeconds,true);
        pendingStartSeconds=0;
        if(pendingAutoPlay){pendingAutoPlay=false;youtubePlayer.playVideo()}
        else playerMessage("영상이 준비됐습니다. 아래 음표 버튼으로 재생하세요.")
      },
      onStateChange:e=>{
        if(winampOutputActive)return;
        if(window.easyMusicNative?.youtubeAudioUrl){
          // The YouTube iframe is the visible video; HTML Audio carries the sound.
          youtubePlayer?.mute?.();youtubePlayer?.setVolume?.(0);
          if(e.data===YT.PlayerState.PAUSED){
            nativeAudioPausedByVideo=true;
            if(nativeAudioPlayer&&!nativeAudioPlayer.paused)nativeAudioPlayer.pause();
            playerIsPlaying=false;syncPlayToggle();renderYoutubeQueue();playerMessage("일시정지");
          }else if(e.data===YT.PlayerState.PLAYING&&nativeAudioPausedByVideo){
            nativeAudioPausedByVideo=false;
            if(nativeAudioPlayer?.src&&nativeAudioPlayer.paused&&!nativeAudioPlayer.ended){
              nativeAudioPlayer.play().catch(error=>recordDiagnosticLog("ERROR","영상 재개 후 오디오 재생 실패",error?.message||String(error)));
            }
          }
          return;
        }
        if(e.data===YT.PlayerState.ENDED){playerIsPlaying=false;syncPlayToggle();advanceQueue()}
        else if(e.data===YT.PlayerState.PLAYING){consecutivePlaybackErrors=0;rememberActivePlayback(youtubeQueue[currentQueueIndex]);playerIsPlaying=true;syncPlayToggle();renderYoutubeQueue();playerMessage("재생 중")}
        else if(e.data===YT.PlayerState.PAUSED){playerIsPlaying=false;syncPlayToggle();renderYoutubeQueue();playerMessage("일시정지")}
      },
      onError:e=>{
        if(window.easyMusicNative?.youtubeAudioUrl){
          recordDiagnosticLog("WARN","영상 표시 재생 오류","오디오 스트림 재생은 별도로 유지합니다. YouTube 영상 오류 코드="+e.data);
          return;
        }
        handleYoutubePlaybackError(e.data);
      }
    }
  });
}
function handleYoutubePlaybackError(code){
  playerIsPlaying=false;
  pendingAutoPlay=false;
  pendingVideoId=null;
  syncPlayToggle();
  // 153 is a player/client identification problem, not evidence that this song is defective.
  if(code===153){
    playerMessage("YouTube 플레이어 구성 오류 (코드 153)입니다. 플레이어 연결 문제이므로 곡은 삭제하지 않았습니다.");
    return;
  }
  // 100/101/150 mean this particular video is unavailable or embedding is disabled.
  if([100,101,150].includes(code)){
    const failedId=currentVideoId;
    if(!failedId){playerMessage("재생할 수 없는 영상입니다. (오류 "+code+")");return;}
    rememberUnplayableVideo(failedId);
    const failedIndex=youtubeQueue.findIndex(item=>item.id===failedId);
    for(const [presetId,items] of Object.entries(presetQueues)){
      presetQueues[presetId]=Array.isArray(items)?items.filter(item=>item.id!==failedId):[];
    }
    if(failedIndex>=0){
      youtubeQueue.splice(failedIndex,1);
      if(failedIndex<=currentQueueIndex)currentQueueIndex=failedIndex-1;
    }
    persistActiveQueue();
    savePresetQueues();
    currentVideoId=null;
    renderYoutubeQueue();
    playerMessage("재생할 수 없는 곡을 목록에서 제외했습니다. 다음 곡으로 넘어갑니다.");
    if(youtubeQueue.length){
      playQueueItem(Math.min(Math.max(0,currentQueueIndex+1),youtubeQueue.length-1));
    }else if(activePlaylistPresetId){
      refillPresetQueue(true).then(()=>{
        if(!activePlaylistPresetId)return;
        if(youtubeQueue.length)playQueueItem(0);
        else{playerIsPlaying=false;syncPlayToggle();playerMessage("재생 가능한 새 곡을 찾지 못했습니다.")}
      });
    }else{
      playerMessage("재생할 수 없는 곡을 목록에서 제외했습니다. 목록이 비어 있습니다.");
    }
    return;
  }
  playerMessage("동영상을 재생할 수 없습니다. (오류 "+code+") 곡은 자동 삭제하지 않았습니다.");
}
function getNativeAudioPlayer(){
  if(nativeAudioPlayer)return nativeAudioPlayer;
  nativeAudioPlayer=new Audio();
  nativeAudioPlayer.preload="none";
  nativeAudioPlayer.addEventListener("playing",()=>{
    nativeAudioRetryCount=0;
    if(youtubeQueue[currentQueueIndex]?.id===nativeAudioTrackId)rememberActivePlayback(youtubeQueue[currentQueueIndex]);
    playerIsPlaying=true;syncPlayToggle();renderYoutubeQueue();playerMessage("오디오 스트림 재생 중");
  });
  nativeAudioPlayer.addEventListener("pause",()=>{
    if(nativeAudioPlayer.ended||winampOutputActive)return;
    playerIsPlaying=false;syncPlayToggle();renderYoutubeQueue();
  });
  nativeAudioPlayer.addEventListener("ended",()=>{
    playerIsPlaying=false;syncPlayToggle();advanceQueue();
  });
  nativeAudioPlayer.addEventListener("error",()=>{
    if(!currentVideoId||winampOutputActive||nativeAudioTrackId!==currentVideoId)return;
    const failedId=nativeAudioTrackId;
    if(nativeAudioRetryCount<1){
      nativeAudioRetryCount++;
      recordDiagnosticLog("WARN","오디오 스트림 재연결","주소를 새로 추출해 한 번 더 시도합니다: "+failedId);
      startYoutubeVideo(failedId,true,0,true);
      return;
    }
    playerIsPlaying=false;syncPlayToggle();
    recordDiagnosticLog("ERROR","오디오 스트림 재생 실패","재추출 후에도 재생되지 않아 다음 곡으로 이동합니다: "+failedId);
    playerMessage("오디오 스트림 재생 실패. 다음 곡으로 넘어갑니다.");
    advanceQueue();
  });
  return nativeAudioPlayer;
}
async function startYoutubeVideo(id,autoPlay=false,startSeconds=0,refreshStream=false){
  currentVideoId=id;
  pendingAutoPlay=Boolean(autoPlay);
  pendingStartSeconds=Math.max(0,Number(startSeconds)||0);
  if(window.easyMusicNative?.youtubeAudioUrl){
    const audio=getNativeAudioPlayer();
    nativeAudioPausedByVideo=false;
    $("youtubePlayerWrap").classList.remove("hidden");
    requestAnimationFrame(()=>clampVideoWindow());
    if(youtubePlayer?.loadVideoById){
      youtubePlayer.mute();
      youtubePlayer.setVolume(0);
      const video={videoId:id,startSeconds:pendingStartSeconds};
      if(autoPlay){youtubePlayer.loadVideoById(video);youtubePlayer.playVideo();}
      else youtubePlayer.cueVideoById(video);
    }else{
      pendingVideoId=id;
      ensureYoutubeApi();
    }
    try{
      audio.pause();
      const result=await window.easyMusicNative.youtubeAudioUrl(id,refreshStream);
      if(currentVideoId!==id)return;
      if(!result?.ok||!result.url)throw new Error(result?.error||"오디오 스트림 주소를 받지 못했습니다.");
      if(startSeconds>0){
        audio.addEventListener("loadedmetadata",()=>{try{audio.currentTime=Math.min(startSeconds,Math.max(0,audio.duration||startSeconds))}catch{}},{once:true});
      }
      nativeAudioTrackId=id;
      audio.src=result.url;
      audio.volume=Math.max(0,Math.min(1,lastYoutubeVolume/100));
      audio.muted=youtubeMuted;
      audio.load();
      if(autoPlay){
        await audio.play();
        recordDiagnosticLog("INFO","yt-dlp 오디오 스트림 재생 시작","videoId="+id+", 재생 위치="+startSeconds);
      }else{
        playerMessage("오디오 스트림이 준비됐습니다. 재생 버튼을 누르세요.");
      }
    }catch(error){
      recordDiagnosticLog("ERROR","오디오 스트림 시작 실패",error?.stack||error?.message||String(error));
      playerMessage("오디오 스트림 연결 실패: "+(error?.message||String(error)));
      if(autoPlay)advanceQueue();
    }
    pendingStartSeconds=0;
    return;
  }
  $("youtubePlayerWrap").classList.remove("hidden");
  requestAnimationFrame(()=>clampVideoWindow());
  if(youtubePlayer&&youtubePlayer.loadVideoById){
    const video={videoId:id,startSeconds:pendingStartSeconds};
    if(autoPlay){
      youtubePlayer.loadVideoById(video);
      youtubePlayer.playVideo();
      recordDiagnosticLog("INFO","YouTube 곡 재생 명령","loadVideoById 후 playVideo 호출: "+id);
    }else{
      youtubePlayer.cueVideoById(video);
      recordDiagnosticLog("INFO","YouTube 곡 큐 등록","cueVideoById 호출: "+id);
    }
    pendingStartSeconds=0;
    return;
  }
  pendingVideoId=id;
  ensureYoutubeApi();
}
function syncPlayToggle(){const b=$("playPauseToggle");if(!b)return;b.textContent=playerIsPlaying?"Ⅱ":"▶";b.setAttribute("aria-label",playerIsPlaying?"일시정지":"재생");b.title=playerIsPlaying?"일시정지":"재생"}
const SEARCH_INSTANCES=["https://invidious.nerdvpn.de","https://yt.chocolatemoo53.com","https://invidious.tiekoetter.com","https://inv.nadeko.net"];
function buildPresetSearchQueries(p){
  const topic=parseSearchTopic(p.topic).query;
  const groups=["languages","vocals","genres"]
    .map(key=>(Array.isArray(p[key])?p[key]:[]).map(value=>String(value).trim()).filter(Boolean))
    .filter(values=>values.length);
  if(!groups.length)return [topic||"Korean music"];
  // Multi-select values in one category are alternatives, not mandatory
  // simultaneous title terms. Search combinations so every value is queried.
  const variants=new Map();
  const addVariant=values=>{
    const query=[...new Set([topic,...values,"music"].filter(Boolean))].join(" ").trim();
    if(query)variants.set(query,query);
  };
  groups.forEach((values,groupIndex)=>{
    values.forEach(value=>{
      addVariant(groups.map((items,index)=>index===groupIndex?value:items[0]));
    });
  });
  const walk=(index,chosen)=>{
    if(variants.size>=64)return;
    if(index>=groups.length){addVariant(chosen);return;}
    for(const value of groups[index]){
      walk(index+1,[...chosen,value]);
      if(variants.size>=64)return;
    }
  };
  walk(0,[]);
  return [...variants.keys()];
}
const COMPILATION_TITLE_FILTER=/(연속\s*듣기|재생목록|플레이\s*목록|곡\s*리스트|노래\s*플레이리스트|연속\s*재생|무한\s*재생|메들리|모음곡|노래\s*모음|곡\s*모음|음악\s*모음|명곡\s*모음|인기가요\s*모음|플레이\s*리스트|플레이리스트|전곡\s*듣기|전곡\s*재생|全曲|作業用|作業用bgm|作業用BGM|作業用音楽|1\s*시간|2\s*시간|3\s*시간|4\s*시간|5\s*시간|6\s*시간|8\s*시간|10\s*시간|30\s*분|60\s*분|120\s*분|논스톱|모음\s*영상|노래\s*리스트|음악\s*리스트|인기곡\s*모음|히트곡|명곡\s*모음|가요\s*모음|베스트\s*곡|top\s*\d+|best\s*\d+|\d{1,3}\s*(?:곡|songs?|tracks?)|(?:곡|songs?|tracks?)\s*\d{1,3}|음악\s*예능|음악\s*토크|토크쇼|토크\s*클립|방송\s*클립|방송\s*하이라이트|하이라이트|선공개|비하인드|패널|심사위원|진행자|출연진|출연자\s*토크|게스트\s*토크|인터뷰|리액션|예능\s*클립|예고편|티저|making\s*film|behind\s*the\s*scenes|interview|reaction|talk\s*show|panelists?|highlight|preview|teaser|mix|radio|non[- ]?stop|medley|playlist|compilation|full\s*album|continuous\s*(play|music)|long\s*play|greatest\s*hits|best\s*songs|song\s*collection|music\s*collection)/i;
function normalizeSongDedupeKey(title){
  return String(title||"")
    .normalize("NFKC")
    .toLocaleLowerCase("ko-KR")
    // Treat common alternate upload labels as the same composition:
    // live/studio, remaster, lyrics/video/audio, acoustic, cover, karaoke, etc.
    .replace(/[\[（(【「『][^\]）)】」』]*[\]）)】」』]/gu," ")
    .replace(/\b(?:official|music|video|audio|mv|lyrics?|hd|uhd|4k|live|concert|remaster(?:ed)?|remix|acoustic|unplugged|cover|karaoke|instrumental|performance|version|ver\.?|音源|라이브|리마스터|리믹스|어쿠스틱|언플러그드|커버|가사|공식|영상|오디오|뮤직비디오)\b/giu," ")
    .replace(/공식\s*(?:뮤직)?비디오|공식\s*오디오|가사\s*영상|뮤직비디오|라이브\s*버전|리마스터\s*버전/giu," ")
    .replace(/(?:^|\s)(?:라이브|리마스터|리믹스|어쿠스틱|언플러그드|커버|가사|공식|음원|오디오|뮤직비디오)(?=\s|$)/giu," ")
    .replace(/[^\p{L}\p{N}]+/gu," ")
    .trim()
    .split(/\s+/)
    .filter(Boolean)
    .sort()
    .join(" ");
}
const RECENT_PLAYED_KEY="easyMusic.recentPlayedSongs.v1";
const RECENT_PLAYED_LIMIT=20;
function loadRecentPlayedSongs(){
  try{
    const saved=JSON.parse(localStorage.getItem(RECENT_PLAYED_KEY)||"[]");
    return Array.isArray(saved)?saved.filter(item=>item&&/^[A-Za-z0-9_-]{11}$/.test(String(item.id||""))).slice(0,RECENT_PLAYED_LIMIT):[];
  }catch{return[]}
}
let recentPlayedSongs=loadRecentPlayedSongs();
function rememberPlayedSong(item){
  if(!item||!/^[A-Za-z0-9_-]{11}$/.test(String(item.id||"")))return;
  const key=normalizeSongDedupeKey(item.title);
  recentPlayedSongs=[{id:String(item.id),title:String(item.title||""),key,playedAt:Date.now()},...recentPlayedSongs.filter(old=>old.id!==item.id&&(!key||old.key!==key))].slice(0,RECENT_PLAYED_LIMIT);
  try{localStorage.setItem(RECENT_PLAYED_KEY,JSON.stringify(recentPlayedSongs))}catch{}
}
function isRecentlyPlayed(item){
  if(!item)return false;
  const key=normalizeSongDedupeKey(item.title);
  return recentPlayedSongs.some(old=>old.id===item.id||(key&&(old.key||normalizeSongDedupeKey(old.title))===key));
}
let lastRememberedPlaybackId=null;
function rememberActivePlayback(item){
  if(!item||!item.id||lastRememberedPlaybackId===item.id)return;
  lastRememberedPlaybackId=item.id;
  rememberPlayedSong(item);
  recordDiagnosticLog("INFO","최근 재생 이력 저장","title="+(item.title||"YouTube 음악")+", videoId="+item.id+", 최근 "+RECENT_PLAYED_LIMIT+"곡 유지");
}
const DPRK_PROPAGANDA_TITLE_FILTER=/(?:북한|북조선|조선민주주의인민공화국|조선인민군|조선중앙tv|조선중앙텔레비죤|우리민족끼리|내나라|주체사상|우리식\s*사회주의|공화국찬가|김일성|김정일|김정은|수령님|장군님|위대한\s*영도자|인민의\s*어버이|혁명의\s*수도|모란봉악단|보천보전자악단|은하수관현악단|조선의\s*별|조선의\s*힘|사회주의\s*조국|인민의\s*낙원|조국찬가|조선\s*노래|북한\s*노래|북한\s*음악|혁명\s*가요|충성\s*맹세|수령\s*찬양|장군\s*찬양|김정은\s*찬양|김일성\s*찬양|김정일\s*찬양)/i;
const DPRK_PROPAGANDA_CONTEXT_FILTER=/(?:북한|북조선|조선민주주의인민공화국|조선중앙tv|우리민족끼리|주체사상|김일성|김정일|김정은|수령님|장군님|모란봉악단|보천보전자악단|은하수관현악단)[\s\S]{0,100}(?:찬양|칭송|충성|영도|위대|영광|승리|혁명|선전|찬가|송가|맹세|장군|수령)|(?:찬양|칭송|충성|영도|위대|영광|승리|혁명|선전|찬가|송가|맹세)[\s\S]{0,100}(?:북한|북조선|조선민주주의인민공화국|조선중앙tv|우리민족끼리|주체사상|김일성|김정일|김정은|수령님|장군님)/i;
function isDprkPropagandaResult(x,title,description){
  const author=String(x.author||x.authorName||"");
  const combined=title+"\n"+description.slice(0,1800)+"\n"+author;
  return DPRK_PROPAGANDA_TITLE_FILTER.test(title)||DPRK_PROPAGANDA_CONTEXT_FILTER.test(combined);
}
function isSingleSongResult(x,topicExclusions=[]){
  if (!Array.isArray(topicExclusions)) topicExclusions = [];
  if(!x||x.type!=="video"||!/^[A-Za-z0-9_-]{11}$/.test(x.videoId||""))return false;
  if(x.liveNow===true||x.isUpcoming===true||x.videoIsUnavailable===true||x.isListed===false||x.error)return false;
  if(isKnownUnplayable(x.videoId))return false;
  const title=String(x.title||"");
  if(COMPILATION_TITLE_FILTER.test(title))return false;
  const description=String(x.description||x.descriptionHtml||"")
    .replace(/<br\s*\/?\s*>/gi,"\n")
    .replace(/<[^>]*>/g," ")
    .replace(/&nbsp;/gi," ");
  const descriptionHead=description.slice(0,5000);
  if(isDprkPropagandaResult(x,title,descriptionHead))return false;
  if(matchesTopicExclusions(title+"\n"+descriptionHead,topicExclusions))return false;
  // Accept a single live/broadcast performance, but reject talk/interview formats.
  const nonSongFormat=/(?:인터뷰|대담|토크쇼|출연자\s*토크|게스트\s*토크|리액션|반응\s*영상|팟캐스트|강연|연설|뉴스\s*보도|기자회견|비하인드|메이킹\s*필름|예고편|티저|홍보\s*영상|광고|질의응답|interview|talk\s*show|podcast|reaction\s*(?:video|to)|commentary|lecture|speech|news\s*report|press\s*conference|behind\s*the\s*scenes|making\s*of|trailer|teaser|promo(?:tional)?\s*video|advertisement|Q\s*&\s*A|red\s*carpet|documentary|discussion|panel\s*discussion)/i;
  if(nonSongFormat.test(title)||nonSongFormat.test(descriptionHead))return false;
  // A track-list, multi-song chapter list, or compilation is not a one-song result.
  if(/트랙\s*리스트|track\s*list|set\s*list|재생\s*목록|여러\s*곡|수록곡|곡\s*모음|노래\s*모음|playlist|medley|non[- ]?stop|compilation|full\s*album|greatest\s*hits|song\s*collection|music\s*collection/i.test(descriptionHead))return false;
  const chapterLines=description.match(/^\s*(?:\d{1,2}:)?\d{1,2}:\d{2}\s+\S+/gm)||[];
  if(chapterLines.length>=2)return false;
  const seconds=Number(x.lengthSeconds);
  if(seconds>0&&(seconds<60||seconds>7*60))return false;
  return true;
}
async function searchPresetSongs(p,excludeIds=[],startPage=1,limit=20,excludeTitles=[]){
  const generation=searchFilterGeneration;
  const queries=buildPresetSearchQueries(p),topicExclusions=parseSearchTopic(p.topic).exclusions,errors=[];
  const seen=new Set([...excludeIds,...Object.keys(unplayableVideos),...recentPlayedSongs.map(item=>item.id)]);
  const seenTitles=new Set([...excludeTitles,...recentPlayedSongs.map(item=>item.title)].map(normalizeSongDedupeKey).filter(Boolean));
  const items=[];
  let nextPage=startPage;
  async function searchOne(query,page){
    for(const base of SEARCH_INSTANCES){
      try{
        const url=base+"/api/v1/search?q="+encodeURIComponent(query)+"&type=video&region=KR&hl=ko&page="+page;
        const response=await fetch(url,{headers:{"Accept":"application/json"}});
        if(!response.ok)throw new Error("HTTP "+response.status);
        const data=await response.json();
        if(!Array.isArray(data))throw new Error("검색 응답 형식 오류");
        for(const x of data.filter(x=>isSingleSongResult(x,topicExclusions))){
          const title=x.title||"제목 없는 음악";
          const titleKey=normalizeSongDedupeKey(title);
          if(seen.has(x.videoId)||isKnownUnplayable(x.videoId)||(titleKey&&seenTitles.has(titleKey)))continue;
          seen.add(x.videoId);
          if(titleKey)seenTitles.add(titleKey);
          items.push({id:x.videoId,title,durationSeconds:Number(x.lengthSeconds)||0});
          if(items.length>=limit)break;
        }
        return true;
      }catch(error){errors.push(query+" / "+base+" page "+page+": "+error.message)}
    }
    return false;
  }
  // Query every selected-value combination before requesting later pages.
  for(const query of queries){
    if(items.length>=limit)break;
    if(generation!==searchFilterGeneration)throw new Error("검색 조건이 변경되었습니다. 다시 검색해 주세요.");
    await searchOne(query,startPage);
  }
  if(items.length<limit){
    for(let page=startPage+1;page<startPage+5&&items.length<limit;page++){
      nextPage=page+1;
      for(const query of queries){
        if(items.length>=limit)break;
        if(generation!==searchFilterGeneration)throw new Error("검색 조건이 변경되었습니다. 다시 검색해 주세요.");
        await searchOne(query,page);
      }
    }
  }else nextPage=startPage+1;
  if(generation!==searchFilterGeneration)throw new Error("검색 조건이 변경되었습니다. 다시 검색해 주세요.");
  if(items.length)return {query:queries.join(" | "),items:items.slice(0,limit),source:"selected conditions",nextPage};
  throw new Error(errors.join(" / ")||"선택한 조건에 맞는 중복되지 않는 개별 곡을 찾지 못했습니다.");
}
let queueRefillPromise=null,queueRefillPage=2;
async function openPlaylistPopup(presetId){
  const preset=state.presets.find(p=>p.id===presetId);
  $("playlistTitle").textContent=(preset?.name||"음악")+" 노래 목록";
  $("playlistModal").classList.remove("hidden");
  // Reopening the currently active playlist only reveals its popup. Keep the
  // current queue index and YouTube player instance/time; never restart track 1.
  if(activePlaylistPresetId===presetId&&youtubeQueue.length){
    renderYoutubeQueue();
    refillPresetQueue();
    return;
  }
  activePlaylistPresetId=presetId;
  youtubeQueue=Array.isArray(presetQueues[presetId])?presetQueues[presetId].slice():[];
  if (youtubeQueue.length) void writeWinampPlaylistFile(false, "클립 선택 및 저장 목록 복원");
  else recordDiagnosticLog("INFO", "M3U 생성 대기", "선택한 클립에 저장된 곡 목록이 없어 검색 결과를 기다립니다.");
  currentQueueIndex=-1;
  queueRefillPromise=null;
  queueRefillPage=Math.max(2,Math.floor(youtubeQueue.length/20)+1);
  renderYoutubeQueue();enrichQueueDurations();
  if(youtubeQueue.length){playQueueItem(0);refillPresetQueue(true);return}
  playerMessage("편성 조건으로 노래를 검색하고 있습니다…");
  try{
    const found=await searchPresetSongs(preset||{},[],1,2);
    if(activePlaylistPresetId!==presetId)return;
    youtubeQueue=found.items;
    void writeWinampPlaylistFile(false, "클립 초기 검색 완료");
    queueRefillPage=found.nextPage||2;
    presetQueues[presetId]=youtubeQueue.slice();
    savePresetQueues();
    renderYoutubeQueue();enrichQueueDurations();
    playerMessage(found.items.length+"곡을 찾았습니다. 첫 곡을 자동 재생합니다.");
    playQueueItem(0);
    refillPresetQueue(true);
  }catch(error){
    if(activePlaylistPresetId!==presetId)return;
    playerMessage("자동 검색에 연결하지 못했습니다. 잠시 후 다시 시도해 주세요. ("+error.message+")");
  }
}
function openPresetPlaylist(presetId){openPlaylistPopup(presetId)}
function closePlaylistPopup(){$("playlistModal").classList.add("hidden")}
function persistActiveQueue(syncPlayer=true){if(activePlaylistPresetId){presetQueues[activePlaylistPresetId]=youtubeQueue.slice();savePresetQueues()}else saveYoutubeQueue();void writeWinampPlaylistFile(false, "클립 곡 추가·삭제·순서·정보 변경");if(syncPlayer&&winampOutputActive)syncWinampQueue().catch(error=>playerMessage("Winamp 재생목록 갱신 실패: "+error.message))}
function removeQueueItem(i){
  if(i<0||i>=youtubeQueue.length)return;
  youtubeQueue.splice(i,1);
  if(i<currentQueueIndex)currentQueueIndex--;
  else if(i===currentQueueIndex)currentQueueIndex=i-1;
  persistActiveQueue();renderYoutubeQueue();
}
function formatTrackDuration(seconds){
  const value=Number(seconds);
  if(!Number.isFinite(value)||value<=0)return "";
  const total=Math.floor(value),hours=Math.floor(total/3600),minutes=Math.floor((total%3600)/60),secs=total%60;
  return hours>0?hours+":"+String(minutes).padStart(2,"0")+":"+String(secs).padStart(2,"0"):minutes+":"+String(secs).padStart(2,"0");
}
let durationLookupRunning=false;
async function lookupTrackDuration(videoId){
  for(const base of SEARCH_INSTANCES){
    try{
      const response=await fetch(base+"/api/v1/videos/"+encodeURIComponent(videoId),{headers:{"Accept":"application/json"}});
      if(!response.ok)continue;
      const data=await response.json(),seconds=Number(data.lengthSeconds);
      if(Number.isFinite(seconds)&&seconds>0)return seconds;
    }catch(error){}
  }
  return 0;
}
async function enrichQueueDurations(){
  if(durationLookupRunning)return;
  const missing=youtubeQueue.filter(item=>!Number(item.durationSeconds)&&item.id);
  if(!missing.length)return;
  durationLookupRunning=true;
  try{
    let cursor=0;
    const workers=Array.from({length:Math.min(4,missing.length)},async()=>{
      while(cursor<missing.length){
        const item=missing[cursor++];
        const seconds=await lookupTrackDuration(item.id);
        if(seconds>0){
          const current=youtubeQueue.find(x=>x.id===item.id);
          if(current){current.durationSeconds=seconds;persistActiveQueue();renderYoutubeQueue()}
        }
      }
    });
    await Promise.all(workers);
  }finally{durationLookupRunning=false}
}
function updateQueueSelection(){
  $("youtubeQueue").querySelectorAll(".queue-item").forEach((row,i)=>{
    row.classList.toggle("selected",queueSelectedIndices.has(i));
    const check=row.querySelector(".queue-select-check");
    if(check)check.checked=queueSelectedIndices.has(i);
  });
}
function selectQueueIndex(index,event,checked){
  if(event.shiftKey&&queueSelectionAnchor>=0){
    const lo=Math.min(queueSelectionAnchor,index),hi=Math.max(queueSelectionAnchor,index);
    for(let i=lo;i<=hi;i++)queueSelectedIndices.add(i);
  }else{
    if(checked)queueSelectedIndices.add(index);else queueSelectedIndices.delete(index);
    queueSelectionAnchor=index;
  }
  updateQueueSelection();
}
const winampDragReady=new Map();
const winampDragPending=new Map();
function winampDragItemsKey(items){return (Array.isArray(items)?items:[]).map(item=>String(item?.id||"")).filter(Boolean).join("|")}
function prepareWacupDragFromItems(items){
  const native=window.easyMusicNative;
  const selected=(Array.isArray(items)?items:[]).filter(track=>track&&/^[A-Za-z0-9_-]{11}$/.test(String(track.id||"")));
  if(!native?.winampPrepareNativeDrag){playerMessage("네이티브 드래그 준비 기능을 찾지 못했습니다.");return Promise.resolve(null)}
  if(!selected.length){playerMessage("전달할 곡이 없습니다.");return Promise.resolve(null)}
  const key=winampDragItemsKey(selected);
  if(winampDragReady.has(key))return Promise.resolve(winampDragReady.get(key));
  if(winampDragPending.has(key))return winampDragPending.get(key);
  playerMessage(selected.length+"곡의 MP3를 미리 준비하고 있습니다. 완료 메시지가 나오면 음표 아이콘을 다시 끌어주세요.");
  recordDiagnosticLog("INFO","WACUP 드래그 MP3 사전 준비 시작","요청="+selected.length+"곡");
  const task=native.winampPrepareNativeDrag({items:selected}).then(result=>{
    if(!result?.ok)throw new Error(result?.error||"드래그용 MP3 준비 실패");
    winampDragReady.set(key,result);
    playerMessage("드래그 준비 완료: "+result.count+"곡. 음표 아이콘을 다시 끌어 PL에 놓으세요.");
    recordDiagnosticLog("INFO","WACUP 드래그 MP3 준비 완료","준비="+result.count+"곡, 실패="+(result.failed?.length||0)+"곡, M3U="+result.path);
    return result;
  }).catch(error=>{
    const detail=String(error?.message||error);
    playerMessage("드래그 준비 실패: "+detail);
    recordDiagnosticLog("ERROR","WACUP 드래그 MP3 준비 실패",detail);
    return null;
  }).finally(()=>winampDragPending.delete(key));
  winampDragPending.set(key,task);
  return task;
}
function startWacupDragFromItems(items,event){
  const native=window.easyMusicNative;
  const selected=(Array.isArray(items)?items:[]).filter(track=>track&&/^[A-Za-z0-9_-]{11}$/.test(String(track.id||"")));
  event.preventDefault();event.stopPropagation();
  if(!native?.winampBeginNativeDrag){playerMessage("네이티브 드래그 시작 기능을 찾지 못했습니다.");return}
  if(!selected.length){playerMessage("전달할 곡이 없습니다.");return}
  const key=winampDragItemsKey(selected);
  const prepared=winampDragReady.get(key);
  if(!prepared){
    void prepareWacupDragFromItems(selected);
    playerMessage("곡 파일을 준비 중입니다. 준비 완료 메시지가 나오면 다시 끌어주세요.");
    return;
  }
  winampDragReady.delete(key);
  native.winampBeginNativeDrag({path:prepared.path});
  playerMessage(prepared.count+"곡의 드래그를 시작했습니다. WACUP PL의 원하는 위치에 놓으세요.");
  recordDiagnosticLog("INFO","WACUP 네이티브 드래그 시작 요청","곡="+prepared.count+"곡, M3U="+prepared.path);
}
window.easyMusicNative?.onWinampNativeDragError?.(message=>{
  playerMessage("WACUP 드래그 실패: "+message);
  recordDiagnosticLog("ERROR","WACUP 네이티브 드래그 시작 실패",message);
});
function startEasySaveUrlDragFromItems(items,event){
  event.preventDefault();
  event.stopPropagation();
  const selected=(Array.isArray(items)?items:[]).filter(track=>track&&/^[A-Za-z0-9_-]{11}$/.test(String(track.id||"")));
  if(!selected.length){playerMessage("전달할 YouTube 주소가 없습니다.");return}
  const native=window.easyMusicNative;
  if(native?.easySaveStartUrlDrag){
    playerMessage(selected.length+"곡의 YouTube 주소 바로가기를 이지세이브로 전달합니다.");
    native.easySaveStartUrlDrag({items:selected.map(track=>({id:track.id,title:track.title||"YouTube 음악"}))}).then(result=>{
      if(!result?.ok)throw new Error(result?.error||"주소 바로가기 드래그를 시작하지 못했습니다.");
      playerMessage(result.count+"곡의 주소를 드래그 중입니다. 이지세이브 창에 놓으세요.");
      recordDiagnosticLog("INFO","Easy Save 주소 바로가기 네이티브 드래그 시작","곡 수="+result.count);
    }).catch(error=>{
      playerMessage("이지세이브 전달 실패: "+(error?.message||String(error)));
      recordDiagnosticLog("ERROR","Easy Save 주소 드래그 실패",error?.stack||error?.message||String(error));
    });
    return;
  }
  const urls=[...new Set(selected.map(track=>"https://www.youtube.com/watch?v="+track.id))];
  event.dataTransfer.effectAllowed="copy";
  event.dataTransfer.setData("text/uri-list",urls.join("\r\n"));
  event.dataTransfer.setData("text/plain",urls.join("\r\n"));
  event.dataTransfer.setData("text/html",urls.map(url=>'<a href="'+url+'">'+url+'</a>').join("<br>"));
  playerMessage(urls.length+"개의 YouTube 주소를 전달할 준비가 됐습니다.");
}
function renderYoutubeQueue(){
  const list=$("youtubeQueue"),count=$("queueCount");
  queueSelectedIndices=new Set([...queueSelectedIndices].filter(i=>i>=0&&i<youtubeQueue.length));
  count.textContent=youtubeQueue.length+"곡";list.replaceChildren();
  if(!youtubeQueue.length){const p=document.createElement("p");p.className="empty";p.textContent="아직 노래가 없습니다.";list.append(p);return}
  youtubeQueue.forEach((item,i)=>{
    const row=document.createElement("div");row.className="queue-item"+(i===currentQueueIndex?" active":"")+(queueSelectedIndices.has(i)?" selected":"");row.draggable=true;row.dataset.index=i;
    const select=document.createElement("input");select.type="checkbox";select.className="queue-select-check";select.checked=queueSelectedIndices.has(i);select.setAttribute("aria-label","곡 선택");
    let shiftSelecting=false;
    select.addEventListener("click",event=>{event.stopPropagation();shiftSelecting=event.shiftKey});
    select.addEventListener("change",event=>{event.stopPropagation();selectQueueIndex(i,{shiftKey:shiftSelecting},select.checked);shiftSelecting=false});
    const grip=document.createElement("span");grip.className="queue-grip";grip.textContent="⠿";grip.draggable=true;grip.title="목록 안에서 순서 변경";
    grip.addEventListener("dragstart",event=>{event.stopPropagation();draggedQueueIndex=i;event.dataTransfer.effectAllowed="move";event.dataTransfer.setData("text/plain",String(i));row.classList.add("dragging")});
    const title=document.createElement("span");title.className="queue-title";title.textContent=item.title||("YouTube 곡 "+(i+1));
    const duration=document.createElement("span");duration.className="queue-duration";duration.textContent=formatTrackDuration(item.durationSeconds)||"—:—";duration.setAttribute("aria-label",duration.textContent==="—:—"?"재생시간 확인 중":"재생시간 "+duration.textContent);
    const dragOut=document.createElement("span");dragOut.className="queue-drag-out";dragOut.textContent="♫";dragOut.draggable=true;dragOut.title="WACUP 재생목록에 추가";dragOut.setAttribute("aria-label","WACUP 재생목록에 추가");
    dragOut.addEventListener("pointerdown",()=>{
      const indices=queueSelectedIndices.has(i)?[...queueSelectedIndices].sort((a,b)=>a-b):[i];
      const items=indices.map(index=>youtubeQueue[index]).filter(Boolean).map(track=>({id:track.id,title:track.title||"YouTube 음악",durationSeconds:Number(track.durationSeconds)||0}));
      void prepareWacupDragFromItems(items);
    });
    dragOut.addEventListener("dragstart",event=>{
      event.stopPropagation();
      const indices=queueSelectedIndices.has(i)?[...queueSelectedIndices].sort((a,b)=>a-b):[i];
      const items=indices.map(index=>youtubeQueue[index]).filter(Boolean).map(track=>({id:track.id,title:track.title||"YouTube 음악",durationSeconds:Number(track.durationSeconds)||0}));
      startWacupDragFromItems(items,event);
    });
    const urlDragOut=document.createElement("a");urlDragOut.className="queue-url-drag-out";urlDragOut.textContent="↗";urlDragOut.href="https://www.youtube.com/watch?v="+item.id;urlDragOut.draggable=true;urlDragOut.title="이지세이브로 YouTube 주소 전달";urlDragOut.setAttribute("aria-label","이지세이브로 YouTube 주소 전달");
    urlDragOut.addEventListener("click",event=>{event.preventDefault();event.stopPropagation()});
    urlDragOut.addEventListener("dragstart",event=>{
      const indices=queueSelectedIndices.has(i)?[...queueSelectedIndices].sort((a,b)=>a-b):[i];
      const items=indices.map(index=>youtubeQueue[index]).filter(Boolean);
      startEasySaveUrlDragFromItems(items,event);
    });
    row.append(select,dragOut,urlDragOut,grip,title,duration);
    row.addEventListener("pointerdown",event=>{
      if(event.button!==0||event.target.closest(".queue-grip,.queue-select-check,.queue-url-drag-out"))return;
      const indices=queueSelectedIndices.has(i)?[...queueSelectedIndices].sort((a,b)=>a-b):[i];
      const items=indices.map(index=>youtubeQueue[index]).filter(Boolean).map(track=>({id:track.id,title:track.title||"YouTube 음악",durationSeconds:Number(track.durationSeconds)||0}));
      void prepareWacupDragFromItems(items);
    });
    row.addEventListener("click",event=>{
      if(event.target.closest(".queue-title"))playQueueItem(i);
    });
    row.addEventListener("contextmenu",event=>{event.preventDefault();openBulkMenu(event,"queue")});
    row.addEventListener("dragstart",event=>{
      if(event.target.closest(".queue-grip"))return;
      const indices=queueSelectedIndices.has(i)?[...queueSelectedIndices].sort((a,b)=>a-b):[i];
      const items=indices.map(index=>youtubeQueue[index]).filter(Boolean).map(track=>({id:track.id,title:track.title||"YouTube 음악",durationSeconds:Number(track.durationSeconds)||0}));
      draggedQueueIndex=-1;
      startWacupDragFromItems(items,event);
    });
    row.addEventListener("dragover",event=>event.preventDefault());
    row.addEventListener("drop",event=>{
      event.preventDefault();if(draggedQueueIndex<0||draggedQueueIndex===i)return;
      const moved=youtubeQueue.splice(draggedQueueIndex,1)[0];youtubeQueue.splice(i,0,moved);
      if(currentQueueIndex===draggedQueueIndex)currentQueueIndex=i;
      else if(draggedQueueIndex<i&&currentQueueIndex>=draggedQueueIndex&&currentQueueIndex<i)currentQueueIndex--;
      else if(draggedQueueIndex>i&&currentQueueIndex>i&&currentQueueIndex<=draggedQueueIndex)currentQueueIndex++;
      draggedQueueIndex=-1;queueSelectedIndices.clear();queueSelectionAnchor=-1;persistActiveQueue();renderYoutubeQueue();
    });
    row.addEventListener("dragend",()=>{draggedQueueIndex=-1;row.classList.remove("dragging")});list.append(row);
  });
}
function openBulkMenu(event,target){
  bulkMenuTarget=target;
  const menu=$("bulkContextMenu");
  menu.replaceChildren();
  const actions=[["selectAll","전체 선택"],["deleteSelected","삭제"]];
  actions.forEach(([action,label])=>{
    const button=document.createElement("button");button.type="button";button.dataset.action=action;button.textContent=label;
    button.addEventListener("click",()=>{
      menu.classList.add("hidden");
      if(action==="selectAll"){
        queueSelectedIndices=new Set(youtubeQueue.map((_,i)=>i));
        queueSelectionAnchor=youtubeQueue.length?0:-1;
        updateQueueSelection();
      }else if(action==="deleteSelected")deleteQueueItems("selected");
    });
    menu.append(button);
  });
  menu.classList.remove("hidden");
  const x=Math.min(event.clientX,window.innerWidth-160),y=Math.min(event.clientY,window.innerHeight-110);
  menu.style.left=Math.max(6,x)+"px";menu.style.top=Math.max(6,y)+"px";
}
function deleteQueueItems(){
  const indices=[...queueSelectedIndices].sort((a,b)=>a-b);
  if(!indices.length){playerMessage("삭제할 곡을 먼저 체크하거나 우클릭 메뉴에서 전체 선택해 주세요.");return}
  const label="선택한 "+indices.length+"곡";
  if(!confirm(label+"을 삭제할까요?"))return;
  const removedBefore=indices.filter(i=>i<currentQueueIndex).length;
  const currentRemoved=indices.includes(currentQueueIndex);
  for(const i of [...indices].sort((a,b)=>b-a))youtubeQueue.splice(i,1);
  currentQueueIndex=currentRemoved?-1:currentQueueIndex-removedBefore;
  queueSelectedIndices.clear();queueSelectionAnchor=-1;persistActiveQueue();renderYoutubeQueue();
  playerMessage(label+"을 삭제했습니다.");
}
async function playQueueItem(i){
  if(!youtubeQueue.length)return;
  currentQueueIndex=(i+youtubeQueue.length)%youtubeQueue.length;
  nativeAudioRetryCount=0;
  const item=youtubeQueue[currentQueueIndex];
  recordDiagnosticLog("INFO", "클립 재생 선택", "index="+currentQueueIndex+", Winamp 활성="+winampOutputActive+", player 준비="+Boolean(youtubePlayer)+", videoId="+item.id);
  if(winampOutputActive){
    try{
      const synced=await syncWinampQueue();
      if(!synced?.ok)throw new Error(synced?.error||"Winamp 재생목록 갱신 실패");
      const result=await window.easyMusicNative.winampPlay(currentQueueIndex);
      if(!result?.ok)throw new Error(result?.error||"Winamp 재생 명령 실패");
      playerIsPlaying=true;syncPlayToggle();renderYoutubeQueue();
      playerMessage("Winamp 재생 중: "+(item.title||"YouTube 음악"));
    }catch(error){playerMessage("Winamp 재생 실패: "+error.message)}
  }else{
    startYoutubeVideo(item.id,true);
    renderYoutubeQueue();
    playerMessage("재생 준비 중: "+(item.title||"YouTube 음악"));
  }
  if(youtubeQueue.length-currentQueueIndex-1<=5)refillPresetQueue();
}
async function refillPresetQueue(force=false){
  if(!activePlaylistPresetId)return;
  if(queueRefillPromise)return queueRefillPromise;
  const remaining=youtubeQueue.length-currentQueueIndex-1;
  if(!force&&remaining>5)return;
  const presetId=activePlaylistPresetId,preset=state.presets.find(p=>p.id===presetId);
  if(!preset)return;
  const excluded=youtubeQueue.map(item=>item.id),excludedTitles=youtubeQueue.map(item=>item.title||"");
  const page=queueRefillPage;
  lastQueueRefillAttemptAt=Date.now();
  recordDiagnosticLog("INFO","자동 곡 보충 검색 시작","남은 곡="+remaining+", 검색 페이지="+page+", 클립="+presetId);
  queueRefillPromise=(async()=>{
    try{
      const found=await searchPresetSongs(preset,excluded,page,10,excludedTitles);
      if(activePlaylistPresetId!==presetId)return;
      const known=new Set(youtubeQueue.map(item=>item.id));
      const knownTitles=new Set(youtubeQueue.map(item=>normalizeSongDedupeKey(item.title)).filter(Boolean));
      const fresh=found.items.filter(item=>{
        const titleKey=normalizeSongDedupeKey(item.title);
        if(known.has(item.id)||(titleKey&&knownTitles.has(titleKey))||isKnownUnplayable(item.id)||isRecentlyPlayed(item))return false;
        known.add(item.id);if(titleKey)knownTitles.add(titleKey);return true;
      });
      if(fresh.length){
        youtubeQueue.push(...fresh);queueRefillPage=found.nextPage||page+1;
        persistActiveQueue(false);renderYoutubeQueue();
        const delivered=await syncWinampQueueAfterChange("자동 검색으로 "+fresh.length+"곡 추가",fresh);
        playerMessage(delivered?fresh.length+"곡을 WACUP 재생목록 끝에 추가했습니다. 재생은 계속됩니다.":fresh.length+"곡은 이지뮤직 목록에 준비됐지만 WACUP 전달은 실패했습니다. 기존 재생은 유지됩니다.");
      }else queueRefillPage=found.nextPage||page+1;
    }catch(error){
      queueRefillPage=page+1;
      recordDiagnosticLog("ERROR","자동 곡 보충 검색 실패","검색 페이지="+page+", 다음 페이지="+queueRefillPage+"\\n"+(error?.stack||error?.message||String(error)));
      if(activePlaylistPresetId===presetId)playerMessage("다음 곡 검색 실패: "+(error?.message||"검색 서버 응답 없음")+". 재생 중 다시 시도합니다.");
    }
  })();
  try{await queueRefillPromise}finally{queueRefillPromise=null}
}
function advanceQueue(){
  const now=new Date(),minute=now.getHours()*60+now.getMinutes(),slot=Math.floor(minute/30);
  const active=state.presets.find(p=>p.mode==="scheduled"&&Array.isArray(p.slots)&&p.slots.includes(slot))||state.presets.find(p=>p.mode==="all");
  const selectedPreset=activePlaylistPresetId?state.presets.find(p=>p.id===activePlaylistPresetId):null;
  // A manually selected clip remains playable even when it is not the currently scheduled preset.
  // Only switch away when another scheduled preset is actually active; stop only if the selected preset was deleted.
  if(activePlaylistPresetId&&!selectedPreset){playerIsPlaying=false;syncPlayToggle();playerMessage("선택한 편성이 삭제되어 재생을 중단했습니다.");return}
  if(activePlaylistPresetId&&active&&active.id!==activePlaylistPresetId){openPlaylistPopup(active.id);return}
  const next=currentQueueIndex+1;
  if(next<youtubeQueue.length){playQueueItem(next);return}
  if(selectedPreset){
    playerMessage("다음 곡을 준비하고 있습니다…");
    refillPresetQueue(true).then(()=>{
      if(activePlaylistPresetId!==selectedPreset.id)return;
      if(currentQueueIndex+1<youtubeQueue.length)playQueueItem(currentQueueIndex+1);
      else{playerIsPlaying=false;syncPlayToggle();playerMessage("중복되지 않는 새 곡을 더 찾지 못했습니다.")}
    });
    return;
  }
  playerIsPlaying=false;syncPlayToggle();playerMessage("재생목록이 끝났습니다.");
}
$("youtubeVolume").addEventListener("input",event=>{
  const volume=Math.max(0,Math.min(100,Number(event.target.value)||0));
  lastYoutubeVolume=volume;
  if(window.easyMusicNative?.youtubeAudioUrl){
    youtubePlayer?.mute?.();
    youtubePlayer?.setVolume?.(0);
  }else if(youtubePlayer?.setVolume)youtubePlayer.setVolume(volume);
  if(nativeAudioPlayer)nativeAudioPlayer.volume=volume/100;
  event.target.setAttribute("aria-valuetext",volume+"%");
});
$("youtubeMuteToggle").addEventListener("click",()=>{
  youtubeMuted=!youtubeMuted;
  if(window.easyMusicNative?.youtubeAudioUrl){
    // Electron: YouTube iframe is video-only. Never unmute it; HTML Audio is the sole sound source.
    youtubePlayer?.mute?.();
    youtubePlayer?.setVolume?.(0);
    if(nativeAudioPlayer)nativeAudioPlayer.muted=youtubeMuted;
    if(nativeAudioPlayer&&!youtubeMuted)nativeAudioPlayer.volume=lastYoutubeVolume/100;
  }else if(youtubeMuted){
    youtubePlayer?.mute?.();
  }else{
    youtubePlayer?.unMute?.();
    youtubePlayer?.setVolume?.(lastYoutubeVolume);
  }
  if(!window.easyMusicNative?.youtubeAudioUrl&&nativeAudioPlayer)nativeAudioPlayer.muted=youtubeMuted;
  $("youtubeMuteToggle").textContent=youtubeMuted?"소리 켜기":"무음";
  $("youtubeMuteToggle").setAttribute("aria-pressed",String(youtubeMuted));
  recordDiagnosticLog("INFO",youtubeMuted?"음소거 활성":"음소거 해제",window.easyMusicNative?.youtubeAudioUrl?"HTML Audio만 음성 출력, YouTube 영상은 항상 음소거":"YouTube 플레이어 음량을 변경했습니다.");
});
function formatVideoClock(seconds){
  const value=Math.max(0,Math.floor(Number(seconds)||0));
  const h=Math.floor(value/3600),m=Math.floor((value%3600)/60),s=value%60;
  return h>0?h+":"+String(m).padStart(2,"0")+":"+String(s).padStart(2,"0"):m+":"+String(s).padStart(2,"0");
}
function updateYoutubeProgress(){
  try{
    if(nativeAudioPlayer&&nativeAudioPlayer.src){
      const duration=Math.max(0,Number(nativeAudioPlayer.duration)||0);
      const current=Math.max(0,Number(nativeAudioPlayer.currentTime)||0);
      $("youtubeProgressCurrent").textContent="현재 "+formatVideoClock(current);
      $("youtubeProgressTotal").textContent="전체 "+formatVideoClock(duration);
      $("youtubeSeekBar").value=duration>0?String(Math.round(Math.min(1,current/duration)*1000)):"0";
      $("youtubeSeekBar").disabled=duration<=0;
      return;
    }
    if(!youtubePlayer?.getCurrentTime||!youtubePlayer?.getDuration)return;
    const duration=Math.max(0,Number(youtubePlayer.getDuration())||0);
    const current=Math.max(0,Number(youtubePlayer.getCurrentTime())||0);
    $("youtubeProgressCurrent").textContent="현재 "+formatVideoClock(current);
    $("youtubeProgressTotal").textContent="전체 "+formatVideoClock(duration);
    $("youtubeSeekBar").value=duration>0?String(Math.round(Math.min(1,current/duration)*1000)):"0";
    $("youtubeSeekBar").disabled=duration<=0;
  }catch{}
}
$("youtubeSeekBar").addEventListener("change",event=>{
  if(nativeAudioPlayer&&nativeAudioPlayer.src){
    const duration=Number(nativeAudioPlayer.duration)||0;
    if(duration>0)nativeAudioPlayer.currentTime=duration*(Number(event.target.value)||0)/1000;
    return;
  }
  const duration=Number(youtubePlayer?.getDuration?.())||0;
  if(duration>0)youtubePlayer.seekTo(duration*(Number(event.target.value)||0)/1000,true);
});
setInterval(updateYoutubeProgress,500);
function clampVideoWindow(){
  const wrap=$("youtubePlayerWrap");if(!wrap||wrap.classList.contains("hidden"))return;
  const rect=wrap.getBoundingClientRect();
  const left=Math.max(0,Math.min(Math.max(0,window.innerWidth-rect.width),rect.left));
  const top=Math.max(0,Math.min(Math.max(0,window.innerHeight-rect.height),rect.top));
  wrap.style.left=left+"px";wrap.style.top=top+"px";wrap.style.right="auto";wrap.style.bottom="auto";
}
(function enableVideoWindowDragAndResize(){
  const wrap=$("youtubePlayerWrap"),handle=$("youtubeVideoDragHandle"),resizeHandle=$("youtubeVideoResizeHandle"),stage=document.querySelector(".youtube-video-stage");
  if(!wrap||!handle||!resizeHandle||!stage)return;
  // v5 keeps the video undistorted and lets the corner handle resize the complete window width.
  const key="easyMusic.videoWindowGeometry.v5";let saved={};
  try{saved=JSON.parse(localStorage.getItem(key)||"{}")||{};}catch{}
  const applyRatio=ratio=>{
    const safe=ratio==="4:3"?"4:3":"16:9";
    stage.style.aspectRatio=safe==="4:3"?"4 / 3":"16 / 9";
    handle.querySelectorAll("[data-video-ratio]").forEach(b=>{
      const active=b.dataset.videoRatio===safe;b.classList.toggle("active",active);b.setAttribute("aria-pressed",String(active));
    });
    wrap.dataset.videoRatio=safe;
  };
  const maxWidth=()=>Math.max(180,window.innerWidth-20);
  wrap.style.width=Math.min(maxWidth(),Math.max(180,Number(saved.width)||220))+"px";
  applyRatio(saved.ratio);
  if(Number.isFinite(saved.left)&&Number.isFinite(saved.top)){
    wrap.style.left=saved.left+"px";wrap.style.top=saved.top+"px";wrap.style.right="auto";wrap.style.bottom="auto";
  }
  const save=()=>{
    const r=wrap.getBoundingClientRect();
    try{localStorage.setItem(key,JSON.stringify({left:r.left,top:r.top,width:r.width,ratio:wrap.dataset.videoRatio||"16:9"}));}catch{}
  };
  let drag=null,resize=null;
  handle.addEventListener("pointerdown",e=>{
    if(e.button!==0||e.target.closest("button"))return;
    const r=wrap.getBoundingClientRect();drag={x:e.clientX,y:e.clientY,left:r.left,top:r.top};
    wrap.style.left=r.left+"px";wrap.style.top=r.top+"px";wrap.style.right="auto";wrap.style.bottom="auto";
    handle.setPointerCapture?.(e.pointerId);e.preventDefault();
  });
  handle.addEventListener("pointermove",e=>{
    if(!drag)return;const r=wrap.getBoundingClientRect();
    wrap.style.left=Math.max(0,Math.min(window.innerWidth-r.width,drag.left+e.clientX-drag.x))+"px";
    wrap.style.top=Math.max(0,Math.min(window.innerHeight-r.height,drag.top+e.clientY-drag.y))+"px";
  });
  const stopDrag=()=>{if(drag){drag=null;save();}};
  handle.addEventListener("pointerup",stopDrag);handle.addEventListener("pointercancel",stopDrag);
  resizeHandle.addEventListener("pointerdown",e=>{
    if(e.button!==0)return;const r=wrap.getBoundingClientRect();
    resize={x:e.clientX,width:r.width};resizeHandle.setPointerCapture?.(e.pointerId);e.preventDefault();e.stopPropagation();
  });
  window.addEventListener("pointermove",e=>{
    if(!resize)return;
    const width=Math.max(180,Math.min(maxWidth(),resize.width+e.clientX-resize.x));
    wrap.style.width=Math.round(width)+"px";
  });
  const stopResize=()=>{if(resize){resize=null;clampVideoWindow();save();}};
  window.addEventListener("pointerup",stopResize);window.addEventListener("pointercancel",stopResize);
  handle.querySelectorAll("[data-video-ratio]").forEach(b=>b.addEventListener("click",()=>{
    applyRatio(b.dataset.videoRatio);clampVideoWindow();save();
  }));
  window.addEventListener("resize",()=>{clampVideoWindow();save();});
})();
$("showWinampPlaylistWindow")?.addEventListener("click",async()=>{
  try{const result=await window.easyMusicNative?.winampShowPlaylistWindow?.();if(!result?.ok)throw new Error(result?.error||"Winamp PL 창을 열지 못했습니다.");playerMessage("현재 Winamp의 PL 재생목록 창을 표시했습니다. 기존 재생목록은 유지됩니다.");}
  catch(error){playerMessage("Winamp PL 창 열기 실패: "+(error?.message||String(error)));}
});
$("appendWinampLivePlaylist")?.addEventListener("click",async()=>{
  const button=$("appendWinampLivePlaylist");
  if(!button||button.disabled)return;
  const resetButton=()=>{button.disabled=false;button.removeAttribute("aria-busy");button.textContent="현재 곡들을 PL에 추가";};
  button.disabled=true;
  button.setAttribute("aria-busy","true");
  button.textContent="PL 추가 요청 중…";
  playerMessage("PL 추가 요청을 시작했습니다.");
  recordDiagnosticLog("INFO","수동 PL 추가 버튼 클릭","앱 버전="+(window.easyMusicNative?.appVersion||"알 수 없음")+", Easy Music 큐="+youtubeQueue.length+"곡");
  try{
    await new Promise(resolve=>window.requestAnimationFrame(resolve));
    const items=winampQueueItems();
    if(!items.length)throw new Error("현재 클립에 추가할 곡이 없습니다.");
    if(!window.easyMusicNative?.winampAppendToLivePlaylist)throw new Error("Windows 앱의 PL 추가 IPC 연결을 찾을 수 없습니다. 설치된 앱 버전을 확인해 주세요.");
    button.textContent="곡 파일 준비 중 ("+items.length+"곡)…";
    playerMessage("기존 WinAmp/WACUP 목록은 유지합니다. "+items.length+"곡의 MP3 파일을 준비하고 있습니다.");
    recordDiagnosticLog("INFO","수동 PL 추가 IPC 호출","요청 곡="+items.length);
    const result=await window.easyMusicNative.winampAppendToLivePlaylist({items,trackQueue:true});
    if(!result?.ok)throw new Error(result?.error||"WinAmp/WACUP에서 추가 결과를 확인하지 못했습니다.");
    const before=Number(result.beforeCount),after=Number(result.afterCount),count=Number(result.count);
    if(!Number.isFinite(before)||!Number.isFinite(after)||!Number.isFinite(count)||after-before!==count){
      throw new Error("실제 PL 곡 수 검증 실패: 추가 전 "+(Number.isFinite(before)?before:"확인 불가")+"곡, 추가 후 "+(Number.isFinite(after)?after:"확인 불가")+"곡, 요청 "+(Number.isFinite(count)?count:"확인 불가")+"곡");
    }
    const addedIds=Array.isArray(result.addedIds)?result.addedIds.map(String):[];
    for(const id of addedIds)winampDeliveredQueueIds.add(id);
    const failed=Array.isArray(result.failed)?result.failed:[];
    button.textContent="PL 반영 확인 완료 ("+count+"곡)";
    playerMessage("완료: 실행 중인 WinAmp/WACUP PL이 "+before+"곡에서 "+after+"곡으로 증가했습니다. 준비 실패 "+failed.length+"곡.");
    recordDiagnosticLog("INFO","수동 PL 추가 성공","추가 전="+before+", 추가="+count+", 추가 후="+after+", 준비 실패="+failed.length+", 현재 재생 유지="+Boolean(result.playbackPreserved));
    await new Promise(resolve=>window.setTimeout(resolve,failed.length?2200:1400));
  }catch(error){
    button.textContent="PL 추가 실패";
    playerMessage("PL 추가 실패: "+(error?.message||String(error)));
    recordDiagnosticLog("ERROR","현재 WinAmp/WACUP PL 추가 실패",error?.stack||error?.message||String(error));
    await new Promise(resolve=>window.setTimeout(resolve,1800));
  }finally{resetButton();}
});
$("playlistClose").addEventListener("click",closePlaylistPopup);
$("playlistModal").addEventListener("click",event=>{if(event.target===$("playlistModal"))closePlaylistPopup()});
$("playPauseToggle").addEventListener("click",()=>{
  if(winampOutputActive){
    window.easyMusicNative.winampToggle().then(()=>pollWinampStatus()).catch(error=>playerMessage("Winamp 조작 실패: "+error.message));
    return;
  }
  if(nativeAudioPlayer&&nativeAudioPlayer.src){
    if(!nativeAudioPlayer.paused){
      nativeAudioPlayer.pause();
      youtubePlayer?.pauseVideo?.();
      return;
    }
    nativeAudioPausedByVideo=false;
    nativeAudioPlayer.play().then(()=>youtubePlayer?.playVideo?.()).catch(error=>playerMessage("오디오 재생 실패: "+error.message));
    return;
  }
  const state= youtubePlayer?.getPlayerState ? youtubePlayer.getPlayerState() : -1;
  if(playerIsPlaying||state===window.YT?.PlayerState?.PLAYING){youtubePlayer?.pauseVideo?.();return}
  // Resume the loaded track only while it is still paused/buffering/cued.
  // If the previous track has ended (or the queue has no current index), start the queue's first item.
  if(currentQueueIndex>=0&&currentVideoId&&[window.YT?.PlayerState?.PAUSED,window.YT?.PlayerState?.BUFFERING,window.YT?.PlayerState?.CUED].includes(state)){
    youtubePlayer.playVideo();return;
  }
  if(youtubeQueue.length){playQueueItem(0);return}
  if(currentVideoId&&youtubePlayer){youtubePlayer.playVideo();return}
  playerMessage("재생할 노래가 없습니다.");
});

const SONG_SEARCH_HISTORY_KEY="easyMusic.songSearchHistory";
const SONG_SEARCH_HISTORY_LIMIT=20;
function loadSongSearchHistory(){
  try{
    const saved=JSON.parse(localStorage.getItem(SONG_SEARCH_HISTORY_KEY)||"[]");
    return Array.isArray(saved)?[...new Set(saved.map(value=>String(value).trim()).filter(Boolean))].slice(0,SONG_SEARCH_HISTORY_LIMIT):[];
  }catch{return []}
}
let songSearchHistory=loadSongSearchHistory();
function renderSongSearchHistory(){
  const list=$("songSearchHistory");
  if(!list)return;
  list.replaceChildren();
  songSearchHistory.forEach(query=>{
    const option=document.createElement("option");
    option.value=query;
    list.append(option);
  });
}
function rememberSongSearch(query){
  const value=String(query||"").trim();
  if(!value)return;
  songSearchHistory=[value,...songSearchHistory.filter(item=>item!==value)].slice(0,SONG_SEARCH_HISTORY_LIMIT);
  try{localStorage.setItem(SONG_SEARCH_HISTORY_KEY,JSON.stringify(songSearchHistory))}catch{}
  renderSongSearchHistory();
}
let songSearchResults=[];
function openSongSearch(){
  $("songSearchModal").classList.remove("hidden");
  $("songSearchResults").replaceChildren();
  $("songSearchStatus").textContent="검색을 준비하고 있습니다…";
}
function closeSongSearch(){$("songSearchModal").classList.add("hidden")}
let searchSelectionAnchor=-1;
let searchSelectedIndices=new Set();
function updateSearchAddButton(){
  const count=searchSelectedIndices.size;
  const button=$("addSelectedSearchResults");
  button.textContent=count+"곡 추가";
  button.disabled=count===0;
  const selectAllButton=$("selectAllSearchResults");
  if(selectAllButton){
    selectAllButton.disabled=songSearchResults.length===0;
    selectAllButton.textContent=songSearchResults.length>0&&count===songSearchResults.length?"전체 해제":"전체 선택";
    selectAllButton.setAttribute("aria-pressed",String(songSearchResults.length>0&&count===songSearchResults.length));
  }
}
function selectAllSearchResults(){
  const allIndices=songSearchResults.map((_,index)=>index);
  const alreadyAll=allIndices.length>0&&searchSelectedIndices.size===allIndices.length;
  searchSelectionAnchor=alreadyAll||!allIndices.length?-1:0;
  setSearchSelection(alreadyAll?[]:allIndices);
  $("songSearchStatus").textContent=!allIndices.length
    ?"선택할 검색 결과가 없습니다."
    :alreadyAll?"전체 선택을 해제했습니다.":"전체 "+allIndices.length+"곡을 선택했습니다.";
}
function setSearchSelection(indices){
  const values=Array.from(indices??[],value=>Number(value));
  const valid=[...new Set(values.filter(index=>Number.isInteger(index)&&index>=0&&index<songSearchResults.length))];
  searchSelectedIndices=new Set(valid);
  const checks=[...$("songSearchResults").querySelectorAll(".search-result-check")];
  checks.forEach(check=>{
    const index=Number(check.value);
    const selected=searchSelectedIndices.has(index);
    check.checked=selected;
    check.indeterminate=false;
    check.setAttribute("aria-checked",String(selected));
    const row=check.closest(".search-result-row");
    if(row)row.classList.toggle("selected",selected);
  });
  updateSearchAddButton();
}
function renderSongSearchResults(){
  const list=$("songSearchResults");list.replaceChildren();searchSelectionAnchor=-1;searchSelectedIndices.clear();updateSearchAddButton();
  if(!songSearchResults.length){const empty=document.createElement("p");empty.className="empty";empty.textContent="검색 결과가 없습니다.";list.append(empty);return}
  songSearchResults.forEach((item,index)=>{
    const row=document.createElement("div");row.className="search-result-row";row.draggable=true;row.title="선택한 곡을 WACUP 재생목록에 추가";
    const check=document.createElement("input");check.type="checkbox";check.className="search-result-check";check.value=String(index);check.setAttribute("aria-label",item.title+" 선택");check.setAttribute("aria-checked","false");
    check.addEventListener("click",event=>{
      event.stopPropagation();
      const selected=new Set(searchSelectedIndices);
      if(event.shiftKey&&searchSelectionAnchor>=0){
        const lo=Math.min(searchSelectionAnchor,index),hi=Math.max(searchSelectionAnchor,index);
        if(!event.ctrlKey&&!event.metaKey)selected.clear();
        for(let i=lo;i<=hi;i++)selected.add(i);
      }else if(check.checked){
        selected.add(index);
      }else{
        selected.delete(index);
      }
      searchSelectionAnchor=index;
      setSearchSelection(selected);
    });
    row.addEventListener("click",event=>{
      if(event.target===check)return;
      const selected=new Set(searchSelectedIndices);
      if(selected.has(index))selected.delete(index);
      else selected.add(index);
      searchSelectionAnchor=index;
      setSearchSelection(selected);
    });
    const title=document.createElement("span");title.className="search-result-title";title.textContent=item.title;
    const duration=document.createElement("span");duration.className="search-result-duration";duration.textContent=formatTrackDuration(item.durationSeconds);
    const dragOut=document.createElement("span");dragOut.className="search-drag-out";dragOut.textContent="♫";dragOut.draggable=true;dragOut.title="WACUP 재생목록에 추가";dragOut.setAttribute("aria-label","WACUP 재생목록에 추가");
    dragOut.addEventListener("click",event=>event.stopPropagation());
    dragOut.addEventListener("dragstart",event=>{
      event.stopPropagation();
      const indices=searchSelectedIndices.has(index)?[...searchSelectedIndices].sort((a,b)=>a-b):[index];
      const items=indices.map(selectedIndex=>songSearchResults[selectedIndex]).filter(Boolean).map(track=>({id:track.id,title:track.title||"YouTube 음악",durationSeconds:Number(track.durationSeconds)||0}));
      startWacupDragFromItems(items,event);
    });
    const urlDragOut=document.createElement("a");urlDragOut.className="search-url-drag-out";urlDragOut.textContent="↗";urlDragOut.href="https://www.youtube.com/watch?v="+songSearchResults[index].id;urlDragOut.draggable=true;urlDragOut.title="이지세이브로 YouTube 주소 전달";urlDragOut.setAttribute("aria-label","이지세이브로 YouTube 주소 전달");
    urlDragOut.addEventListener("click",event=>{event.preventDefault();event.stopPropagation()});
    urlDragOut.addEventListener("dragstart",event=>{
      const indices=searchSelectedIndices.has(index)?[...searchSelectedIndices].sort((a,b)=>a-b):[index];
      const items=indices.map(selectedIndex=>songSearchResults[selectedIndex]).filter(Boolean);
      startEasySaveUrlDragFromItems(items,event);
    });
    row.addEventListener("dragstart",event=>{
       const indices=searchSelectedIndices.has(index)?[...searchSelectedIndices].sort((a,b)=>a-b):[index];
       const items=indices.map(selectedIndex=>songSearchResults[selectedIndex]).filter(Boolean).map(track=>({id:track.id,title:track.title||"YouTube 음악",durationSeconds:Number(track.durationSeconds)||0}));
       startWacupDragFromItems(items,event);
     });
     row.append(check,dragOut,urlDragOut,title,duration);
    // 검색 결과 전체 선택은 검색창 상단의 전용 버튼으로만 제공한다.
    list.append(row);
  });
}
async function runSongSearch(){
  const query=$("songSearchInput").value.trim();
  if(!query){$("songSearchInput").focus();$("songSearchStatus").textContent="검색어를 입력해 주세요.";return}
  rememberSongSearch(query);
  $("songSearchInput").value="";
  const button=$("openSongSearch");button.disabled=true;
  $("songSearchResults").replaceChildren();
  $("songSearchStatus").textContent="노래 검색 중입니다. 잠시 기다려 주세요.";
  songSearchResults=[];
  const seenIds=new Set([...youtubeQueue.map(item=>item.id),...recentPlayedSongs.map(item=>item.id)]);
  const seenTitles=new Set([...youtubeQueue.map(item=>item.title),...recentPlayedSongs.map(item=>item.title)].map(normalizeSongDedupeKey).filter(Boolean));
  const errors=[];
  let successfulPages=0;
  const searchDeadline=Date.now()+25000;
  recordDiagnosticLog("INFO","노래 검색 시작","검색어="+query+", 검색 서버 수="+SEARCH_INSTANCES.length);
  try{
    for(let page=1;page<=4&&songSearchResults.length<40&&Date.now()<searchDeadline;page++){
      let pageLoaded=false;
      for(const base of SEARCH_INSTANCES){
        if(Date.now()>=searchDeadline)break;
        try{
          const url=base+"/api/v1/search?q="+encodeURIComponent(query)+"&type=video&region=KR&hl=ko&page="+page;
          const controller=new AbortController();
          const timeoutId=window.setTimeout(()=>controller.abort(),5500);
          let response;
          try{response=await fetch(url,{headers:{"Accept":"application/json"},signal:controller.signal});}
          finally{window.clearTimeout(timeoutId)}
          if(!response.ok)throw new Error("HTTP "+response.status);
          const data=await response.json();if(!Array.isArray(data))throw new Error("검색 응답 형식 오류");
          for(const item of data.filter(item=>isSingleSongResult(item, []))){
            const key=normalizeSongDedupeKey(item.title);
            if(seenIds.has(item.videoId)||(key&&seenTitles.has(key))||isRecentlyPlayed({id:item.videoId,title:item.title}))continue;
            seenIds.add(item.videoId);if(key)seenTitles.add(key);
            songSearchResults.push({id:item.videoId,title:item.title||"제목 없는 음악",durationSeconds:Number(item.lengthSeconds)||0});
            if(songSearchResults.length>=40)break;
          }
          pageLoaded=true;
          successfulPages++;
          recordDiagnosticLog("INFO","노래 검색 페이지 수신","페이지="+page+", 서버="+base+", 응답 항목="+data.length+", 누적 곡="+songSearchResults.length);
          break;
        }catch(error){
          errors.push(base+" page "+page+": "+error.message);
          recordDiagnosticLog("WARN","노래 검색 서버 요청 실패","페이지="+page+", 서버="+base+", 오류="+(error?.stack||error?.message||String(error)));
        }
      }
      if(!pageLoaded&&page===1)throw new Error(errors.join(" / ")||(Date.now()>=searchDeadline?"검색 시간 제한을 초과했습니다.":"검색 서버에 연결할 수 없습니다."));
      if(!pageLoaded)break;
    }
    renderSongSearchResults();
    $("songSearchStatus").textContent=songSearchResults.length
      ? songSearchResults.length+"곡을 찾았습니다. 원하는 곡을 선택해 현재 클립에 추가하세요."
      :"조건에 맞는 개별 노래를 찾지 못했습니다. 다른 검색어를 입력해 보세요.";
    recordDiagnosticLog("INFO","노래 검색 완료","검색어="+query+", 결과="+songSearchResults.length+"곡, 성공 페이지="+successfulPages+", 서버 오류="+errors.length);
  }catch(error){
    recordDiagnosticLog("ERROR","노래 검색 실패","검색어="+query+", 오류="+(error?.stack||error?.message||String(error))+"\n서버 기록="+errors.join(" / "));
    $("songSearchStatus").textContent="검색에 실패했습니다. "+error.message;
  }
  finally{button.disabled=false}
}
async function addSearchResults(mode="selected"){
  const selected=mode==="all"?songSearchResults.slice():[...searchSelectedIndices].sort((a,b)=>a-b)
    .map(index=>songSearchResults[index]).filter(Boolean);
  if(!selected.length){$("songSearchStatus").textContent=mode==="all"?"추가할 검색 결과가 없습니다.":"현재 클립에 추가할 곡을 먼저 선택해 주세요.";return}
  const ids=new Set(youtubeQueue.map(item=>item.id));
  const titles=new Set(youtubeQueue.map(item=>normalizeSongDedupeKey(item.title)).filter(Boolean));
  const fresh=selected.filter(item=>{
    const key=normalizeSongDedupeKey(item.title);
    if(ids.has(item.id)||(key&&titles.has(key))||isRecentlyPlayed(item))return false;
    ids.add(item.id);if(key)titles.add(key);return true;
  });
  recordDiagnosticLog("INFO","검색 결과 클립 추가 처리","선택="+selected.length+"곡, 신규="+fresh.length+"곡, 중복="+(selected.length-fresh.length)+"곡");
  if(fresh.length){
    youtubeQueue.push(...fresh);persistActiveQueue(false);renderYoutubeQueue();enrichQueueDurations();
    await syncWinampQueueAfterChange("검색 결과에서 "+fresh.length+"곡 추가",fresh);
  }
  $("songSearchStatus").textContent=fresh.length
    ?fresh.length+"곡을 현재 클립의 재생 대기열 뒤에 추가했습니다."+(fresh.length<selected.length?" 중복 "+(selected.length-fresh.length)+"곡은 제외했습니다.":"")
    :"선택한 곡은 이미 현재 클립에 들어 있습니다.";
  const playerState=youtubePlayer?.getPlayerState?youtubePlayer.getPlayerState():-1;
  const loadedTrackStillActive=Boolean(currentVideoId&&[1,2,3,5].includes(playerState));
  if(currentQueueIndex<0&&(!loadedTrackStillActive||winampOutputActive)&&youtubeQueue.length)playQueueItem(0);
  if(fresh.length)closeSongSearch();
}
function addSelectedSearchResults(){addSearchResults("selected")}
$("uploadDiagnosticLog")?.addEventListener("click", uploadDiagnosticLog);
$("uploadWinampLog")?.addEventListener("click", uploadWinampLog);
$("copySongSearchDiagnosticLog")?.addEventListener("click", () => copyDiagnosticLog("songSearchDiagnosticCopyStatus"));
async function prepareWinampPlaylistFile() {
  const native = window.easyMusicNative;
  if (!native?.winampWritePlaylist) throw new Error("Winamp 파일 기능은 Windows 데스크톱 앱에서만 사용할 수 있습니다.");
  const result = await native.winampWritePlaylist({ items: winampQueueItems() });
  if (!result?.ok) throw new Error(result?.error || "재생목록 파일 생성 실패");
  if (!result.count) throw new Error("재생목록에 곡이 없습니다. 먼저 노래를 목록에 추가해 주세요.");
  return result;
}
$("openWinampPlaylist")?.addEventListener("click", async () => {
  try {
    const file = await prepareWinampPlaylistFile();
    const opened = await window.easyMusicNative.winampOpenPlaylist();
    if (!opened?.ok) throw new Error(opened?.error || "Winamp에서 파일을 열지 못했습니다.");
    playerMessage("Winamp에 재생목록 파일을 전달했습니다. (" + file.count + "곡)");
  } catch (error) { playerMessage("Winamp 파일 열기 실패: " + (error?.message || String(error))); }
});
$("showWinampPlaylist")?.addEventListener("click", async () => {
  try {
    await prepareWinampPlaylistFile();
    const shown = await window.easyMusicNative.winampShowPlaylist();
    if (!shown?.ok) throw new Error(shown?.error || "파일 위치를 열지 못했습니다.");
  } catch (error) { playerMessage("Winamp 파일 위치 열기 실패: " + (error?.message || String(error))); }
});

$("viewWinampLog")?.addEventListener("click", openWinampDiagnosticLog);
$("closeWinampDiagnostic")?.addEventListener("click", () => $("winampDiagnosticModal")?.classList.add("hidden"));
$("winampDiagnosticModal")?.addEventListener("click", event => { if (event.target === $("winampDiagnosticModal")) $("winampDiagnosticModal").classList.add("hidden"); });
$("copyWinampDiagnostic")?.addEventListener("click", async () => {
  const logText = $("winampDiagnosticText")?.textContent || "";
  try {
    if (!navigator.clipboard?.writeText) throw new Error("Clipboard API unavailable");
    await navigator.clipboard.writeText(logText);
    $("winampDiagnosticCopyStatus").textContent = "Winamp 로그 파일 내용을 복사했습니다.";
  } catch (error) {
    $("winampDiagnosticCopyStatus").textContent = "직접 복사 창을 열었습니다. Ctrl+A 후 Ctrl+C를 눌러 주세요.";
    window.prompt("브라우저가 자동 복사를 차단했습니다. 아래 내용을 선택해 Ctrl+C로 복사하세요.", logText);
  }
});
$("openSongSearch").addEventListener("click",()=>{openSongSearch();runSongSearch()});
$("songSearchClose").addEventListener("click",closeSongSearch);
$("songSearchModal").addEventListener("click",event=>{if(event.target===$("songSearchModal"))closeSongSearch()});

$("songSearchInput").addEventListener("keydown",event=>{if(event.key==="Enter"){event.preventDefault();openSongSearch();runSongSearch()}});
$("addSelectedSearchResults").addEventListener("click",addSelectedSearchResults);
$("selectAllSearchResults").addEventListener("click",selectAllSearchResults);
updateSearchAddButton();
presetQueues=loadPresetQueues();youtubeQueue=loadYoutubeQueue();renderYoutubeQueue();
if(youtubeQueue.length)void writeWinampPlaylistFile(false,"앱 시작 시 저장된 일반 재생목록 복원");
else recordDiagnosticLog("INFO","앱 시작 M3U 생성 보류","활성 클립이 선택되기 전에는 빈 재생목록을 만들지 않습니다.");
syncPlayToggle();recordDiagnosticLog("INFO","M3U 자동 갱신 활성","Winamp 실행 여부와 관계없이 클립 재생목록 파일을 갱신합니다.");
let winampStatusChecking=false;
let lastWinampObservedIndex=null;
let lastWinampObservedTotal=null;
async function pollWinampStatus(){
  if(!winampOutputActive||winampStatusChecking||!window.easyMusicNative?.winampStatus)return;
  winampStatusChecking=true;
  try{
    const status=await window.easyMusicNative.winampStatus();
    if(status?.ok){
      const index=Number(status.index);
      const total=Math.max(0,Number(status.total)||0);
      const validIndex=Number.isInteger(index)&&index>=0&&index<Math.max(total,1);
      const playerRemaining=validIndex?Math.max(0,total-index-1):Number.POSITIVE_INFINITY;
      if(index!==lastWinampObservedIndex||total!==lastWinampObservedTotal){
        recordDiagnosticLog("INFO","WinAmp/WACUP 실제 PL 위치 감지",
          "현재 곡="+(validIndex?(index+1):"미선택")+"/"+total+
          ", 남은 곡="+(Number.isFinite(playerRemaining)?playerRemaining:"미확인")+
          ", 재생="+Boolean(status.playing)+", 일시정지="+Boolean(status.paused));
        lastWinampObservedIndex=index;
        lastWinampObservedTotal=total;
      }
      const playerTrackId=validIndex&&Array.isArray(status.queueIds)?String(status.queueIds[index]||""):"";
      const sourceQueueIndex=playerTrackId?youtubeQueue.findIndex(item=>String(item?.id||"")===playerTrackId):index;
      if(validIndex&&sourceQueueIndex>=0&&sourceQueueIndex<youtubeQueue.length&&sourceQueueIndex!==currentQueueIndex){
        currentQueueIndex=sourceQueueIndex;
        renderYoutubeQueue();
        playerMessage("Winamp 재생 중: "+(youtubeQueue[sourceQueueIndex].title||"YouTube 음악"));
        recordDiagnosticLog("INFO","WinAmp 곡 전환 감지",
          "PL 위치="+(index+1)+"/"+total+", Easy Music 원본 위치="+(sourceQueueIndex+1)+
          ", 남은 PL 곡="+playerRemaining+"; 기존 PL을 유지하고 전체 목록 교체는 실행하지 않음");
      }
      const playing=Boolean(status.playing);
      if(playing&&validIndex&&sourceQueueIndex>=0&&sourceQueueIndex<youtubeQueue.length)rememberActivePlayback(youtubeQueue[sourceQueueIndex]);
      lastWinampPositionSeconds=Math.max(0,Number(status.positionSeconds)||0);
      lastWinampPlaying=playing;
      if(playerIsPlaying!==playing){playerIsPlaying=playing;syncPlayToggle()}
      const missingWinampItems = youtubeQueue.filter(item => item?.id && !winampDeliveredQueueIds.has(String(item.id)));
      if(missingWinampItems.length&&!winampAppendInProgress&&Date.now()-lastWinampAppendRetryAt>5000){
        lastWinampAppendRetryAt=Date.now();
        recordDiagnosticLog("WARN","WinAmp PL 미전달 곡 감지",
          "Easy Music 큐="+youtubeQueue.length+"곡, 미전달="+missingWinampItems.length+
          "곡, 실제 PL="+total+"곡, 현재="+(validIndex?(index+1):"미선택")+
          ", 남은 PL="+(Number.isFinite(playerRemaining)?playerRemaining:"미확인"));
        void syncWinampQueueAfterChange("자동 PL 누락 항목 재전달",missingWinampItems);
      }
      const queueRemaining=youtubeQueue.length-currentQueueIndex-1;
      const playerNeedsRefill=Number.isFinite(playerRemaining)&&playerRemaining<=5;
      const queueNeedsRefill=queueRemaining<=5;
      if(activePlaylistPresetId&&(playerNeedsRefill||queueNeedsRefill)&&!queueRefillPromise&&Date.now()-lastQueueRefillAttemptAt>20000){
        recordDiagnosticLog("INFO","실제 WinAmp PL 기준 자동 곡 보충 시작",
          "WinAmp PL="+(validIndex?(index+1):"미선택")+"/"+total+
          ", 플레이어 남은 곡="+(Number.isFinite(playerRemaining)?playerRemaining:"미확인")+
          ", Easy Music 큐 남은 곡="+queueRemaining+
          ", 기준="+(playerNeedsRefill?"실제 PL 잔여 5곡 이하":"Easy Music 큐 잔여 5곡 이하"));
        void refillPresetQueue(true);
      }
    }
  }catch(error){
    recordDiagnosticLog("WARN","WinAmp 상태 조회 실패",error?.message||String(error));
  }finally{winampStatusChecking=false}
}
setInterval(()=>{void pollWinampStatus()},1200);
setInterval(()=>{
  if(!activePlaylistPresetId||!youtubeQueue.length||!youtubePlayer?.getPlayerState)return;
  const state=youtubePlayer.getPlayerState(),remaining=youtubeQueue.length-currentQueueIndex-1;
  if(state===1&&remaining<=5&&!queueRefillPromise&&Date.now()-lastQueueRefillAttemptAt>20000){
    recordDiagnosticLog("INFO","재생 중 자동 곡 보충 감시","현재 인덱스="+currentQueueIndex+", 남은 곡="+remaining);
    void refillPresetQueue(true);
  }
},12000);
requestAnimationFrame(()=>setTimeout(()=>enrichQueueDurations(),700));
$("bulkContextMenu").addEventListener("click",event=>event.stopPropagation());
window.addEventListener("click",event=>{if(!event.target.closest("#bulkContextMenu"))$("bulkContextMenu").classList.add("hidden")});


// GitHub diagnostics are uploaded automatically in small batches. The first
// upload is attempted after startup; subsequent batches run every 15 minutes.
if (window.easyMusicNative?.uploadDiagnostics) {
  void refreshDiagnosticStatus();
  window.setTimeout(() => autoUploadDiagnosticLogs(), 60000);
  window.setInterval(() => autoUploadDiagnosticLogs(), 15 * 60 * 1000);
  window.addEventListener("pagehide", () => { autoUploadDiagnosticLogs(); });
}
