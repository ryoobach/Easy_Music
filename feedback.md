# Easy Music Feedback & Build Log

## 2026-11-28 — Initial implementation build

### User-approved design
- Use the selected concept #3 app icon: a music note surrounded by a luminous colored orbit on a dark background.
- Reuse the same icon in the app header, PWA icon, launch/start experience, and About dialog.
- Show the About dialog every time the app launches.
- Display both creator identities and the exact credit line: **Ryoo Jaesang & 최피디**.
- Base music selection applies all day; scheduled selections apply only during their selected times and the base selection resumes outside those ranges.
- The time picker has 48 half-hour slots across 24 hours, displayed as a compact timeline.
- Language, release decade, vocal style, and genre are multi-select lists with an “추가” control.
- BPM selection has separate minimum and maximum rows.
- Add selections using “리스트에 추가”; saved selections appear in a list box.
- Long-press a list item to access “수정” or “삭제”; deletion asks for confirmation. No permanent edit/delete buttons.

### Initial repository review
- Existing repository: `ryoobach/Easy_Music`
- Existing project was a responsive web/PWA skeleton with a GitHub Actions ZIP packaging workflow.
- `BUILD_GUIDELINES.md` and `feedback.md` did not exist at the start of this task; both are being added as required project records.
- Existing icon SVG already follows the selected music-orbit concept.

### Implementation scope for this build
- Refine preset storage/edit/delete behavior and preserve saved settings in browser local storage.
- Persist user-added filter choices.
- Enforce valid BPM ranges and scheduled time ranges.
- Keep time-range selection compact and support ranges that cross midnight.
- Keep the app-info dialog on every launch.
- Package the complete PWA in GitHub Actions.

### Build result
- Status: pending GitHub Actions run.
- Version: 1.00 (initial implementation version; do not increment unless the build succeeds).
- Artifact: pending.
- Failure details: to be appended after the CI result is inspected.


### CI result — 2026-11-28
- Status: **SUCCESS**
- Workflow run: [46156967235](https://github.com/ryoobach/Easy_Music/actions/runs/46156967235)
- Commit: `a1b503a0465acfca7f5b02b004ffa0fe721afd72`
- Validation: passed (`node --check app.js`, manifest JSON validation, required-file checks)
- Packaging: passed; ZIP artifact uploaded successfully.
- Artifact: `Easy_Music_v1.00_web` (ID `15268171467`)
- SHA-256: `891ffa278fefabc8cbc361c2e8133f5ae06103aac8f9a44327d9021c291c3f97`
- Failed steps: none.


## 2026-11-28 — Android and Windows x64 targets added

### User decision
- Easy Music must be delivered in two native platforms: Android and Windows x64.
- Keep one shared HTML/CSS/JavaScript application and the same UI, saved-preset behavior, app identity, and selected music-orbit icon.
- Android package ID: `com.ryoo.easymusic`.
- Windows: portable x64 ZIP package.
- Keep `feedback.md` as the mandatory record for decisions, build outcomes, and failures.

### Implementation
- Added Capacitor Android packaging and Electron Windows x64 packaging.
- Added GitHub Actions workflow `.github/workflows/build-platforms.yml` with independent Android APK and Windows x64 ZIP jobs.
- Added icon preparation from the selected SVG artwork for native packaging.
- Preserved v1.00 because the new native targets have not yet passed both builds. Failed attempts do not consume a version number.

### Build result
- Status: pending Android and Windows x64 GitHub Actions jobs.
- Android artifact: pending.
- Windows x64 artifact: pending.
- Failure details: append after inspecting each CI job.


## 2026-11-28 — 사용자 추가 필터 항목 삭제 기능

### 사용자 피드백
- 언어, 발표 연대, 보컬 형태, 장르에서 사용자가 직접 추가한 항목에 오타가 있으면 삭제할 수 있어야 함.

### 구현
- 사용자가 추가한 항목 옆에 작은 × 삭제 컨트롤 표시.
- 삭제 전 확인창 표시.
- 기본 제공 항목은 삭제할 수 없도록 보호.
- 사용자 추가 항목 삭제 시 저장된 편성 프리셋의 해당 필터 값도 함께 제거.
- 기존 localStorage 데이터와 호환되도록 사용자 추가 항목 목록을 별도 저장.

### 플랫폼 빌드 실패 원인 기록
- Android: setup-android가 더 이상 제공되지 않는 SDK 패키지 이름 'tools' 설치를 시도해 실패.
- Windows x64: setup-node의 npm 캐시 설정이 lock 파일(package-lock.json 등)을 요구했으나 저장소에 lock 파일이 없어 실패.
- 조치: Android SDK 설치 패키지를 명시하고 Windows npm 캐시 옵션을 제거.
- 버전: 두 플랫폼 빌드 성공 전까지 1.00 유지.


## 2026-11-28 — BPM 행 순서 및 추가 항목 삭제 원칙 보완

### 사용자 피드백
- BPM은 두 줄로 표시하며 윗줄은 최고 BPM, 아랫줄은 최저 BPM으로 배치.
- 추가 버튼이 있는 모든 항목은 사용자가 추가한 항목을 삭제할 수 있어야 함.

### 구현
- BPM 영역을 세로 두 행으로 변경: 최고 BPM 위, 최저 BPM 아래.
- 각 행 안의 BPM 선택 버튼은 가로로 배치.
- 사용자 추가 항목이 존재하는 모든 필터(언어, 발표 연대, 보컬 형태, 장르)는 사용자 추가 항목 옆 ×로 삭제하고 확인창을 표시.
- 기본 제공 BPM 버튼은 고정 옵션이며 삭제 대상이 아님. 향후 사용자 정의 BPM 추가 기능이 생기면 동일한 삭제 기능을 반드시 제공.
- BUILD_GUIDELINES.md에 “추가 버튼이 있는 모든 사용자 추가 항목은 삭제 가능해야 한다”는 공통 규칙을 명시.
- 승인된 앱 아이콘 가이드는 ChatGPT 매듭 심벌 안에 JS를 넣은 기존 저장소 아이콘으로 정정.

### 버전 및 빌드
- 버전 1.00 유지. Android APK와 Windows x64 ZIP 빌드가 모두 성공하기 전에는 버전 증가 금지.


## 2026-11-28 — 사용자 추가 필터 항목 관리 방식 변경

### 사용자 피드백
- 추가 버튼으로 등록한 항목은 길게 눌렀을 때 '수정', '삭제' 부메뉴가 표시되어야 함.
- 항목 옆에 상시 삭제 표시를 두는 방식은 원하지 않음.

### 구현
- 사용자 추가 항목의 × 즉시 삭제 표시 제거.
- 사용자 추가 항목을 550ms 길게 누르거나 마우스 오른쪽 클릭하면 기존 부메뉴 위치에 '수정' 및 '삭제' 메뉴 표시.
- 수정 시 중복 이름을 검사하고 현재 선택 상태 및 저장된 편성 프리셋의 참조값도 함께 변경.
- 삭제 시 확인을 받고 현재 선택값과 저장된 편성 프리셋의 참조값에서 제거.
- 기본 제공 항목은 길게 눌러도 관리 메뉴가 뜨지 않으며 수정/삭제할 수 없음.
- BPM의 최고/최저 두 줄 구성은 유지.

### 버전 및 빌드
- 버전 1.00 유지. 플랫폼 빌드 검증 전 버전 증가 금지.


## 2026-11-28 — 시간표 눈금 가독성 개선

### 사용자 피드백
- 시간 표시 글씨가 너무 작음.
- 시간 구간 경계를 없애 하나의 연속된 막대처럼 보이게 하고, 선택은 30분(절반) 단위로 유지하길 원함.

### 구현
- 기존 48개 버튼 안에 시간을 작게 표시하던 방식을 제거.
- 위쪽에 00~23시를 더 큰 글씨로 표시하는 24개 시간 라벨 행 추가.
- 아래쪽은 48개 30분 선택 구간을 경계 간격 없이 이어진 하나의 시간 막대로 표현.
- 각 30분 구간은 독립 선택 가능하며 선택 구간은 색상으로 강조.
- 기존 시작/종료 시간 입력 및 자정 넘김 처리 유지.
- 버전 1.00 유지.


## 2026-11-29 — 필터별 랜덤 선택 설정

### 사용자 피드백
- 시간 항목을 제외한 각 항목 옆에 랜덤 버튼 추가.
- 예: 언어에서 한국어와 영어를 선택하고 랜덤을 켜면 두 언어가 선택 후보가 되어 무작위로 나오도록 함.

### 구현
- 언어, 발표 연대, BPM 범위, 보컬 형태, 장르 제목 옆에 각각 독립적인 '랜덤' 토글 추가.
- 다중 선택 항목은 선택한 값들을 후보군으로 저장하고 랜덤 활성화 상태를 편성별로 보존.
- BPM 랜덤은 지정한 최저~최고 BPM 범위 안에서 곡을 무작위로 선택하도록 설정값 저장.
- 시간 선택에는 랜덤 버튼을 추가하지 않음.
- 편성 수정 시 랜덤 설정을 복원하고, 목록 요약에 랜덤 적용 항목 표시.
- 실제 곡 검색/재생은 아직 연결 전이므로 이번 변경은 랜덤 편성 설정 UI와 저장 기능에 해당함.

### 버전 및 빌드
- 버전 1.00 유지. Android APK와 Windows x64 빌드 성공 전 버전 증가 금지.
- 빌드 결과: 변경 반영 후 GitHub Actions 확인 예정.
