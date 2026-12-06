const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('easyMusicNative', Object.freeze({
  youtubeAudioUrl: (id, refresh = false) => ipcRenderer.invoke('youtube:audio-url', { id, refresh }),
  winampSync: payload => ipcRenderer.invoke('winamp:sync', payload),
  winampWritePlaylist: payload => ipcRenderer.invoke('winamp:write-playlist', payload),
  winampPrepareNativeDrag: payload => ipcRenderer.invoke('winamp:prepare-native-drag', payload),
  winampBeginNativeDrag: payload => ipcRenderer.send('winamp:begin-native-drag', payload),
  onWinampNativeDragError: callback => { ipcRenderer.on('winamp:native-drag-error', (_event, message) => callback(String(message || '드래그 시작 실패'))); },
  onWinampNativeDragResult: callback => { ipcRenderer.on('winamp:native-drag-result', (_event, result) => callback(result || {})); },
  easySaveStartUrlDrag: payload => ipcRenderer.invoke('easysave:start-url-drag', payload),
  winampOpenPlaylist: () => ipcRenderer.invoke('winamp:open-playlist'),
  winampShowPlaylist: () => ipcRenderer.invoke('winamp:show-playlist'),
  winampShowPlaylistWindow: () => ipcRenderer.invoke('winamp:show-playlist-window'),
  winampAppendToLivePlaylist: payload => ipcRenderer.invoke('winamp:append-to-live-playlist', payload),
  winampPlay: value => ipcRenderer.invoke('winamp:play', typeof value === 'string' ? { id: value } : { index: value }),
  winampToggle: () => ipcRenderer.invoke('winamp:toggle'),
  winampPause: () => ipcRenderer.invoke('winamp:pause'),
  winampVolume: volume => ipcRenderer.invoke('winamp:volume', { volume }),
  winampStatus: () => ipcRenderer.invoke('winamp:status'),
  winampReadLog: () => ipcRenderer.invoke('winamp:read-log'),
  setGitHubToken: token => ipcRenderer.invoke('diagnostics:set-github-token', { token }),
  uploadDiagnostics: payload => ipcRenderer.invoke('diagnostics:upload', payload),
  appendDiagnosticLog: entry => ipcRenderer.invoke('diagnostics:append-renderer-log', entry),
  readDiagnosticLog: () => ipcRenderer.invoke('diagnostics:read-renderer-log'),
  diagnosticsStatus: () => ipcRenderer.invoke('diagnostics:status'),
  appVersion: require('../package.json').version
}));
