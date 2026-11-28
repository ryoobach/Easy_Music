const $ = id => document.getElementById(id);

const defaults = {
  languages: ["한국어", "영어", "일본어", "중국어"],
  decades: ["1960년대", "1970년대", "1980년대", "1990년대", "2000년대", "2010년대", "2020년대"],
  vocals: ["남성 보컬", "여성 보컬", "듀엣", "그룹·합창", "연주곡"],
  genres: ["발라드", "댄스", "팝", "록", "트로트", "재즈", "클래식", "힙합·랩"]
};
const bpmMin = [60,70,80,90,100,110,120,130,140,150];
const bpmMax = [90,100,110,120,130,140,150,160,170,180];

function loadState() {
  try {
    const saved = JSON.parse(localStorage.getItem("easyMusic.state") || "{}");
    return {
      presets: Array.isArray(saved.presets) ? saved.presets : [],
      customChoices: Object.fromEntries(Object.keys(defaults).map(k => [k, Array.isArray(saved.customChoices?.[k]) ? [...new Set(saved.customChoices[k].filter(v => !defaults[k].includes(v)))] : (Array.isArray(saved.choices?.[k]) ? saved.choices[k].filter(v => !defaults[k].includes(v)) : [])])),
      choices: Object.fromEntries(Object.keys(defaults).map(k => [k, Array.isArray(saved.choices?.[k]) ? [...new Set([...defaults[k], ...saved.choices[k]])] : [...defaults[k]]]))
    };
  } catch {
    return { presets: [], customChoices: Object.fromEntries(Object.keys(defaults).map(k => [k, []])), choices: structuredClone(defaults) };
  }
}
const state = loadState();
let mode = "all";
let editingId = null;
let activePresetId = null;
let longPressTimer = null;
let timelineAnchor = null;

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
  const start = timeSlot($("startTime").value);
  const end = timeSlot($("endTime").value);
  $("timeline").querySelectorAll(".slot").forEach((slot, i) => {
    const inside = start === end ? false : start < end ? i >= start && i < end : i >= start || i < end;
    slot.classList.toggle("active", inside);
  });
}
function buildTimeline() {
  const hours = $("timelineHours");
  const el = $("timeline");
  hours.replaceChildren();
  el.replaceChildren();
  for (let hour = 0; hour < 24; hour++) {
    const label = document.createElement("span");
    label.textContent = String(hour).padStart(2, "0");
    hours.append(label);
  }
  for (let i = 0; i < 48; i++) {
    const b = document.createElement("button");
    b.type = "button";
    b.className = "slot";
    b.title = slotTime(i) + "부터 30분";
    b.setAttribute("aria-label", slotTime(i) + "부터 30분 선택");
    b.addEventListener("click", () => {
      if (timelineAnchor === null) {
        timelineAnchor = i;
        $("startTime").value = slotTime(i);
        $("endTime").value = slotTime((i + 1) % 48);
      } else {
        $("endTime").value = slotTime((i + 1) % 48);
        timelineAnchor = null;
      }
      markRange();
    });
    el.append(b);
  }
  markRange();
}
$("startTime").addEventListener("change", () => { timelineAnchor = null; markRange(); });
$("endTime").addEventListener("change", () => { timelineAnchor = null; markRange(); });
buildTimeline();

function randomSettings() {
  return Object.fromEntries(["languages", "decades", "bpm", "vocals", "genres"].map(key => [key, $("random-" + key).getAttribute("aria-pressed") === "true"]));
}
function applyRandomSettings(settings = {}) {
  ["languages", "decades", "bpm", "vocals", "genres"].forEach(key => {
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
  return {
    mode,
    random: randomSettings(),
    time: mode === "all" ? "하루 종일" : $("startTime").value + "–" + $("endTime").value,
    languages: selectedValues("languages"),
    decades: selectedValues("decades"),
    minBpm: min,
    maxBpm: max,
    vocals: selectedValues("vocals"),
    genres: selectedValues("genres")
  };
}
function summary(p) {
  const tags = [...p.languages, ...p.decades, ...p.vocals, ...p.genres];
  tags.push("BPM " + p.minBpm + "–" + p.maxBpm);
  const randomLabels = { languages: "언어", decades: "연대", bpm: "BPM", vocals: "보컬", genres: "장르" };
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
    time.textContent = p.time;
    detail.append(name, description);
    row.append(detail, time);
    row.addEventListener("pointerdown", event => {
      clearTimeout(longPressTimer);
      longPressTimer = setTimeout(() => openMenu(event, p.id), 550);
    });
    ["pointerup", "pointerleave", "pointercancel"].forEach(type => row.addEventListener(type, () => clearTimeout(longPressTimer)));
    row.addEventListener("contextmenu", event => { event.preventDefault(); openMenu(event, p.id); });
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
      state.presets = state.presets.filter(p => p.id !== menuTarget.id);
      saveState();
      renderList();
    }
  } else if (action === "edit") {
    editingId = preset.id;
    fillForm(preset);
    $("addPreset").textContent = "수정 내용 저장";
    $("addPreset").scrollIntoView({ behavior: "smooth", block: "center" });
  }
});
function fillForm(p) {
  setMode(p.mode);
  applyRandomSettings(p.random || {});
  renderAllChips(p);
  renderBpm("minBpm", bpmMin, p.minBpm);
  renderBpm("maxBpm", bpmMax, p.maxBpm);
  if (p.mode === "scheduled") {
    const [start, end] = p.time.split("–");
    $("startTime").value = start;
    $("endTime").value = end;
    markRange();
  }
}
function resetForm() {
  editingId = null;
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
  resetForm();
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
showAbout();


/* YouTube official IFrame Player API */
const YT_QUEUE_KEY="easyMusic.youtubeQueue";
let youtubeQueue=[],currentQueueIndex=-1,youtubePlayer=null,youtubeApiReady=false,pendingVideoId=null,currentVideoId=null;
function loadYoutubeQueue(){try{const v=JSON.parse(localStorage.getItem(YT_QUEUE_KEY)||"[]");return Array.isArray(v)?v.filter(x=>x&&/^[A-Za-z0-9_-]{11}$/.test(x.id)):[]}catch{return[]}}
function saveYoutubeQueue(){localStorage.setItem(YT_QUEUE_KEY,JSON.stringify(youtubeQueue))}
function extractYoutubeId(raw){try{const u=new URL(raw.trim());if(!["youtube.com","www.youtube.com","m.youtube.com","youtu.be","www.youtu.be","youtube-nocookie.com","www.youtube-nocookie.com"].includes(u.hostname))return null;let id="";if(u.hostname.includes("youtu.be"))id=u.pathname.split("/").filter(Boolean)[0]||"";else if(u.pathname==="/watch")id=u.searchParams.get("v")||"";else if(/^\/(embed|shorts|live)\//.test(u.pathname))id=u.pathname.split("/")[2]||"";return/^[A-Za-z0-9_-]{11}$/.test(id)?id:null}catch{return null}}
function playerMessage(v){$("playerMessage").textContent=v}
function playerControls(v){["playYoutube","pauseYoutube","stopYoutube","addYoutube"].forEach(id=>$(id).disabled=!v)}
function ensureYoutubeApi(){if(window.YT&&window.YT.Player){youtubeApiReady=true;createYoutubePlayer();return}if(document.getElementById("youtube-iframe-api"))return;const s=document.createElement("script");s.id="youtube-iframe-api";s.src="https://www.youtube.com/iframe_api";document.head.append(s)}
window.onYouTubeIframeAPIReady=()=>{youtubeApiReady=true;createYoutubePlayer()};
function createYoutubePlayer(){if(!youtubeApiReady||!pendingVideoId||youtubePlayer)return;const id=pendingVideoId;pendingVideoId=null;$("youtubePlayerWrap").classList.remove("hidden");youtubePlayer=new YT.Player("youtubePlayer",{width:"100%",height:"100%",videoId:id,playerVars:{playsinline:1,rel:0,controls:1,fs:1},events:{onReady:()=>{playerControls(true);playerMessage("영상이 준비됐습니다. 재생 버튼을 눌러 들으세요.")},onStateChange:e=>{if(e.data===YT.PlayerState.ENDED&&youtubeQueue.length)playQueueItem((currentQueueIndex+1)%youtubeQueue.length);else if(e.data===YT.PlayerState.PLAYING)playerMessage("재생 중");else if(e.data===YT.PlayerState.PAUSED)playerMessage("일시정지")},onError:e=>{playerControls(false);playerMessage("이 동영상은 재생할 수 없습니다. 다른 YouTube 주소를 사용해 주세요. (오류 "+e.data+")")}}})}
function startYoutubeVideo(id){currentVideoId=id;pendingVideoId=id;$("youtubePlayerWrap").classList.remove("hidden");if(youtubePlayer&&youtubePlayer.loadVideoById){pendingVideoId=null;youtubePlayer.loadVideoById(id);playerControls(true);return}playerControls(false);ensureYoutubeApi()}
function renderYoutubeQueue(){$("queueCount").textContent=youtubeQueue.length+"곡";const list=$("youtubeQueue");list.replaceChildren();if(!youtubeQueue.length){const p=document.createElement("p");p.className="empty";p.textContent="아직 추가된 곡이 없습니다.";list.append(p);return}youtubeQueue.forEach((item,i)=>{const row=document.createElement("div");row.className="queue-item"+(i===currentQueueIndex?" active":"");const title=document.createElement("span");title.textContent=item.title||("YouTube 곡 "+(i+1));const play=document.createElement("button");play.type="button";play.textContent="▶";play.setAttribute("aria-label","재생");play.addEventListener("click",()=>playQueueItem(i));const del=document.createElement("button");del.type="button";del.className="remove-queue";del.textContent="×";del.setAttribute("aria-label","목록에서 삭제");del.addEventListener("click",()=>{youtubeQueue.splice(i,1);if(i<currentQueueIndex)currentQueueIndex--;else if(i===currentQueueIndex)currentQueueIndex=-1;saveYoutubeQueue();renderYoutubeQueue()});row.append(title,play,del);list.append(row)})}
function playQueueItem(i){if(!youtubeQueue.length)return;currentQueueIndex=(i+youtubeQueue.length)%youtubeQueue.length;const item=youtubeQueue[currentQueueIndex];$("youtubeUrl").value="https://www.youtube.com/watch?v="+item.id;renderYoutubeQueue();startYoutubeVideo(item.id);playerMessage("재생 준비 중: "+(item.title||"YouTube 음악")+" — 영상이 준비되면 재생을 누르세요.")}
$("loadYoutube").addEventListener("click",()=>{const id=extractYoutubeId($("youtubeUrl").value);if(!id){playerMessage("올바른 YouTube 동영상 주소를 입력해 주세요.");return}playerControls(false);startYoutubeVideo(id);playerMessage("YouTube 플레이어를 연결하고 있습니다. 잠시 기다려 주세요.")});
$("youtubeUrl").addEventListener("keydown",e=>{if(e.key==="Enter")$("loadYoutube").click()});
$("playYoutube").addEventListener("click",()=>{if(youtubePlayer&&youtubePlayer.playVideo)youtubePlayer.playVideo();else if(currentVideoId)startYoutubeVideo(currentVideoId)});
$("pauseYoutube").addEventListener("click",()=>{if(youtubePlayer&&youtubePlayer.pauseVideo)youtubePlayer.pauseVideo()});
$("stopYoutube").addEventListener("click",()=>{if(youtubePlayer&&youtubePlayer.stopVideo)youtubePlayer.stopVideo();playerMessage("정지됨")});
$("addYoutube").addEventListener("click",()=>{const id=extractYoutubeId($("youtubeUrl").value);if(!id){playerMessage("먼저 올바른 YouTube 주소를 불러와 주세요.");return}if(!youtubeQueue.some(x=>x.id===id)){youtubeQueue.push({id,title:"YouTube 음악"});saveYoutubeQueue();renderYoutubeQueue()}currentQueueIndex=youtubeQueue.findIndex(x=>x.id===id);renderYoutubeQueue();playerMessage("재생 목록에 추가했습니다.")});
youtubeQueue=loadYoutubeQueue();renderYoutubeQueue();

