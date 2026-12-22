'use strict';
// Minimal, explicit API surface for the renderer (contextIsolation on, sandboxed).
const { contextBridge, ipcRenderer } = require('electron');

function on(channel) {
  return (cb) => {
    const fn = (_e, payload) => cb(payload);
    ipcRenderer.on(channel, fn);
    return () => ipcRenderer.removeListener(channel, fn);
  };
}

contextBridge.exposeInMainWorld('lurkbox', {
  appInfo: () => ipcRenderer.invoke('app:info'),
  quit: () => ipcRenderer.invoke('app:quit'),
  toggleFullscreen: () => ipcRenderer.invoke('window:toggleFullscreen'),
  setWindowIcon: (pngDataUrl) => ipcRenderer.invoke('window:setIcon', pngDataUrl),
  setMiniPlayer: (on) => ipcRenderer.invoke('window:mini', on),
  saveScreenshot: (pngDataUrl, who) => ipcRenderer.invoke('screenshot:save', pngDataUrl, who),
  getSettings: () => ipcRenderer.invoke('settings:get'),
  setSettings: (patch) => ipcRenderer.invoke('settings:set', patch),
  onSettingsChanged: on('settings:changed'),
  authState: () => ipcRenderer.invoke('auth:state'),
  authStart: () => ipcRenderer.invoke('auth:start'),
  authCancel: () => ipcRenderer.invoke('auth:cancel'),
  signOut: (id) => ipcRenderer.invoke('auth:signOut', id),
  tvSignIn: (opts) => ipcRenderer.invoke('auth:tvSignIn', opts),
  accountsStatus: () => ipcRenderer.invoke('accounts:status'),
  switchAccount: (id) => ipcRenderer.invoke('auth:switch', id),
  removeAccount: (id) => ipcRenderer.invoke('auth:remove', id),
  onAuthState: on('auth:state'),
  onAuthEvent: on('auth:event'),
  helix: (req) => ipcRenderer.invoke('helix', req),
  qrSvg: (text) => ipcRenderer.invoke('qr:svg', text),
  openOnScreenKeyboard: () => ipcRenderer.invoke('keyboard:open'),
  dismissPlayerGate: (opts) => ipcRenderer.invoke('player:dismissGate', opts),
  log: (line) => ipcRenderer.invoke('log:write', line),
  playerSessionStatus: () => ipcRenderer.invoke('player-session:status'),
  playerSessionLogin: () => ipcRenderer.invoke('player-session:login'),
  playerSessionSignOut: () => ipcRenderer.invoke('player-session:signOut'),
  probePlayer: () => ipcRenderer.invoke('player:probe'),
  directMaster: (req) => ipcRenderer.invoke('direct:master', req),
  pointsWatch: (login) => ipcRenderer.invoke('points:watch', login),
  pointsOpenPanel: (opts) => ipcRenderer.invoke('points:openPanel', opts),
  pointsMode: (mode) => ipcRenderer.invoke('points:mode', mode),
  pointsPad: (key) => ipcRenderer.invoke('points:pad', key),
  pointsClosePanel: () => ipcRenderer.invoke('points:closePanel'),
  onPointsState: on('points:state'),
  onPointsEvent: on('points:event'),
  predictionsWatch: (login) => ipcRenderer.invoke('predictions:watch', login),
  onPredictionsState: on('predictions:state'),
  predictionBet: (req) => ipcRenderer.invoke('predictions:bet', req),
  pollVote: (req) => ipcRenderer.invoke('poll:vote', req),
  dropsStatus: () => ipcRenderer.invoke('drops:status'),
  dropsOpen: () => ipcRenderer.invoke('drops:open'),
  dropsPad: (key) => ipcRenderer.invoke('drops:pad', key),
  dropsClose: () => ipcRenderer.invoke('drops:close'),
  dropsProgress: () => ipcRenderer.invoke('drops:progress'),
  followChannel: (req) => ipcRenderer.invoke('follow:run', req),
  openChannelPage: (login) => ipcRenderer.invoke('follow:openPage', login),
  followedCategories: (login) => ipcRenderer.invoke('categories:followed', login),
  followCategory: (req) => ipcRenderer.invoke('categories:follow', req),
  openCategoryPage: (req) => ipcRenderer.invoke('categories:openPage', req),
  onDropsEvent: on('drops:event'),
  watchMinute: (info) => ipcRenderer.invoke('points:minute', info),
  liveInfo: (login) => ipcRenderer.invoke('direct:liveInfo', login),
  clipSources: (slug) => ipcRenderer.invoke('direct:clip', slug),
  storyboard: (vodId) => ipcRenderer.invoke('direct:storyboard', vodId),
  vodComments: (req) => ipcRenderer.invoke('direct:vodComments', req),
  resumeGet: (videoId) => ipcRenderer.invoke('resume:get', videoId),
  resumeSet: (videoId, position, duration, meta) => ipcRenderer.invoke('resume:set', videoId, position, duration, meta),
  resumeList: () => ipcRenderer.invoke('resume:list'),
  resumeClear: () => ipcRenderer.invoke('resume:clear'),
  whispersLoad: (accountId) => ipcRenderer.invoke('whispers:load', accountId),
  whispersSave: (accountId, threads) => ipcRenderer.invoke('whispers:save', accountId, threads),
  emoteIndexGet: () => ipcRenderer.invoke('emote-index:get'),
  emoteIndexSet: (index) => ipcRenderer.invoke('emote-index:set', index),
  onWindowFocus: on('window:focus'),
  onJoydevPad: on('joydev:pad'),
  // Media keys and the system's media controls (MPRIS on Linux), through Chromium's media session.
  onMediaAction: (cb) => {
    const actions = ['play', 'pause', 'stop'];
    for (const a of actions) navigator.mediaSession.setActionHandler(a, () => cb(a));
    return () => { for (const a of actions) navigator.mediaSession.setActionHandler(a, null); };
  },
  // Steam library art: Linux only (it edits Steam's files under ~/.steam).
  steamArtApply: process.platform === 'linux' ? (pngs) => ipcRenderer.invoke('steam-art:apply', pngs) : undefined,
  steamArtRestore: process.platform === 'linux' ? () => ipcRenderer.invoke('steam-art:restore') : undefined,
  openReady: () => ipcRenderer.invoke('open:ready'),
  chatExtensionsStatus: () => ipcRenderer.invoke('chatext:status'),
  chatExtensionsUpdate: () => ipcRenderer.invoke('chatext:update'),
  onOpenChannel: on('open:channel'),
  updateState: () => ipcRenderer.invoke('update:state'),
  updateCheck: () => ipcRenderer.invoke('update:check'),
  updateDownload: () => ipcRenderer.invoke('update:download'),
  updateInstall: () => ipcRenderer.invoke('update:install'),
  onUpdateState: on('update:state'),
});
