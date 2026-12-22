// The platform interface: everything @lurkbox/core asks of its host.
//
// The core (this package) is plain browser code. It never uses Node or Electron; its only contact with the
// platform is the `window.lurkbox` object described here, plus the resources listed under "Host-served files".
// Each app implements it:
//   - desktop: apps/desktop/src/preload.js (contextBridge → ipcMain handlers in apps/desktop/src/main/main.js);
//   - Android: apps/android/src/platform-android.js (Capacitor), see docs/android.md.
//
// Rules for hosts:
//   - Every method returns a Promise unless noted; failures resolve to an { ok: false, ... } shape or null as
//     documented rather than rejecting, wherever the desktop host does so today.
//   - `on*` members subscribe to host events: they take a callback and return an unsubscribe function.
//   - Members marked "Optional" are feature-tested by the core (`if (window.lurkbox.x)`), so a host may leave them
//     out; the feature then hides or falls back. Members marked "Desktop" only make sense on SteamOS/Linux; other
//     hosts should omit them (if optional) or implement them as documented no-ops.
//   - Settings patches must be validated with sanitizeSettings() from ./shared/settings.js before they are saved.
//   - Twitch's embedded chat frame (chat style "Twitch chat", rewards, predictions, polls) is drawn at desktop size.
//     Hosts zoom it inside the frame with twitchChatZoom() / zoomFrameSource() from ./shared/tv-zoom.js on every load
//     and settings change; the core widens the panel to match (twitchChatPanelWidth).
//
// Host-served files (same origin as index.html):
//   - /vendor/hls.min.js     hls.js (dist/hls.min.js of the hls.js dependency), loaded by the direct engine;
//   - /vendor/wordmark.json  assets/src/wordmark.json (the logo outlines for the Steam art renderer).
// The official Twitch embed needs the page origin's host name to be `localhost` (its `parent` parameter).
//
// packages/core/src/platform-check.js (run by `npm test`) fails when the core uses a window.lurkbox member that
// is not declared in LurkboxPlatform below, or when a declared member is no longer used; apps/desktop's tests
// check that preload.js exposes exactly these members, and apps/android's that its platform has every required one
// and nothing undocumented.

export type Unsubscribe = () => void;

/** Static facts about this launch. */
export interface AppInfo {
  /** Running in a window rather than fullscreen (desktop `--windowed`). */
  windowed: boolean;
  /** Running under Gamescope (SteamOS Game Mode). */
  gamescope: boolean;
  /** Channel login to open at start (desktop `--channel=`), or null. */
  startChannel: string | null;
  /** VOD id to open at start (desktop `--vod=`), or null. */
  startVod: string | null;
  /** App version string. */
  version: string;
  /** Optional. The host can show the touch layouts (tablet, phone; shared/layout-mode.js): Android sets it, the
   *  desktop leaves it out, so Settings → Layout → Auto is always the TV layout there. Auto still needs a coarse
   *  pointer and no controller, so Android TV gets the TV layout. */
  touch?: boolean;
  /** Optional. The host shows twitch.tv's own pages in its own windows instead of the app's iframes (Android): the
   *  channel-points chat page stays in the host (no hidden iframe; only the "Twitch chat" style's visible panel is an
   *  iframe), the rewards view and the Drops inventory open in the host's window, which takes the controller until it
   *  closes (onPointsEvent 'panel-closed'; the Drops section shows a button that opens it). */
  hostPages?: boolean;
  /** Optional. The host can show the player in a picture-in-picture window when the user leaves the app (Android phones
   *  and tablets, never a TV): Settings shows "Picture-in-picture when leaving the app" (pipOnLeave). */
  pip?: boolean;
  /** Optional, Desktop outside Game Mode. The window can turn into a small always-on-top video (setMiniPlayer). */
  miniPlayer?: boolean;
  /** Optional. Set only in demo mode (desktop: LURKBOX_DEMO=1, for screenshots): the page installs ./js/demo/install.js,
   *  which fakes the clock, chat and emote APIs. mediaBase prefixes the demo's pictures; now is the pinned clock (ms);
   *  touch (LURKBOX_DEMO_TOUCH=1) treats the pointer as a touchscreen, for the touch layout screenshots;
   *  whisperInMs > 0 fakes an incoming whisper that long after start (desktop LURKBOX_DEMO_WHISPER_IN=<s>; 0 or left out: none). */
  demo?: { mediaBase: string; now?: number; touch?: boolean; whisperInMs?: number } | null;
  /** DEFAULT_SETTINGS from ./shared/settings.js. */
  defaults: Settings;
}

/** The saved settings; see DEFAULT_SETTINGS in ./shared/settings.js for every key and its default. */
export type Settings = Record<string, unknown>;

export interface Account {
  id: string;
  login: string;
  display_name: string;
  profile_image_url: string;
  /** The stored token is missing, expired beyond refresh, or lacks scopes. */
  needsSignin: boolean;
}

/** Sign-in state of the Twitch API half (device-code token). */
export interface AuthState {
  hasClientId: boolean;
  signedIn: boolean;
  /** The token lacks scopes that Lurkbox now requests (SCOPES in ./shared/config.js). */
  needsReauth: boolean;
  missingScopes: string[];
  user: { id: string; login: string; display_name?: string; profile_image_url?: string } | null;
  /** Id of the active account, or null. */
  active: string | null;
  accounts: Account[];
  /** The running phone (device-code) flow; null when none runs. */
  deviceFlow: { userCode: string; verificationUri: string; expiresIn: number; status: string } | null;
}

/** A device-code flow event: 'success' (with the user), 'expired' or 'denied'. */
export interface AuthEvent {
  status: 'success' | 'expired' | 'denied' | string;
  user?: { id: string; login: string } | null;
}

/** Sign-in state of the player half (the twitch.tv web session, for subs and Turbo). */
export interface PlayerSessionState {
  signedIn: boolean;
  login: string | null;
  /** A warning when the web session and the API token belong to different users, else null. */
  mismatch: string | null;
}

export interface HelixRequest {
  /** Path under https://api.twitch.tv/helix, e.g. '/streams/followed'. */
  path: string;
  /** Query parameters; arrays repeat the key; empty values are dropped. */
  query?: Record<string, string | number | boolean | Array<string | number> | null | undefined>;
  method?: string;
  body?: unknown;
  /** Account to call as; defaults to the active one. */
  accountId?: string;
}

export type HelixResult =
  | { ok: true; status: number; data: any }
  | { ok: false; status: number; error: string; data: any; resetAt: number | null };

/** A VOD's details stored with its resume position. */
export interface ResumeMeta {
  title?: string;
  login?: string;
  name?: string;
  userId?: string;
  thumb?: string; // Helix thumbnail_url (with %{width}x%{height})
}

/** resumeList(): a saved position (seconds) and when it was saved (ms). */
export interface ResumeEntry extends ResumeMeta {
  id: string;
  position: number;
  duration: number | null;
  at: number;
  /** When the broadcast was (ms); the last watch when unknown. */
  created: number;
}

/** A whisper conversation kept on the device (see ./shared/whispers.js; at most 50 threads of 200 messages). */
export interface WhisperThread {
  /** The other person's user id. */
  id: string;
  login: string;
  name: string;
  /** Unread incoming whispers. */
  unread: number;
  /** The newest message's time (ms). */
  at: number;
  /** Oldest first. me: sent by this account; failed: why Twitch didn't send it. */
  messages: Array<{ id: string; me: boolean; text: string; at: number; failed?: string }>;
}

export interface ChatExtensionStatus {
  key: string;
  name: string;
  installed: string | null;
  latest: string | null;
  status: string;
  error: string | null;
  loaded: boolean;
}

/** A gamepad read by the host outside the Gamepad API (desktop: Linux joydev), in standard-mapping form. */
export interface HostPad {
  index: number;
  id: string;
  gone?: boolean;
  buttons?: Array<{ pressed: boolean; value: number }>;
  axes?: number[];
  [k: string]: unknown;
}

/**
 * Update notifications (./shared/updates.js updateState()): the host checks GitHub's latest Lurkbox release at start and
 * at most once a day (Settings → About → "Check for updates", setting checkUpdates) and caches the answer.
 */
export interface UpdateState {
  /** The running version (x.y.z). */
  current: string;
  /** Settings → "Check for updates" (the scheduled checks; "Check now" works either way). */
  enabled: boolean;
  /** How this copy updates: 'appimage' (download replaces the AppImage, then restart), 'apk' (download, then the system
   *  installer), 'flatpak' (Discover / `flatpak update`), 'manual' (show the release page). */
  install: 'appimage' | 'apk' | 'flatpak' | 'manual';
  checking: boolean;
  /** When the last check succeeded (ms), or null. */
  checkedAt: number | null;
  /** Why the last check failed, or null. */
  error: string | null;
  /** latest is newer than current. */
  available: boolean;
  /** The latest release (url: its GitHub page), or null when none is known. */
  latest: { version: string; url: string; name: string; publishedAt: string | null } | null;
  /** The download of the update: idle → downloading (bytes) → ready (verified against SHA256SUMS.txt) or failed. */
  download: { status: 'idle' | 'downloading' | 'ready' | 'failed'; version?: string; received?: number; total?: number; error?: string };
  /** Something the page should explain: 'flatpak'; 'signature-mismatch' (Android: the APK is signed with another key
   *  than this install, so the installer can't upgrade it: uninstall first); 'install-permission' (Android: allow
   *  installing apps from Lurkbox first). */
  note: string | null;
}

/** Something to open: a channel (a go-live notification, the Decky plugin) or a video from a position in seconds (Google
 *  TV's Continue watching row). */
export type OpenRequest = { channel: string; name: string } | { video: string; t: number };

/** One video for Google TV's Continue watching row (shared/home-row.js): seconds, and when it was watched (ms). */
export interface HomeRowItem {
  id: string;
  title: string;
  channel: string;
  thumb: string;
  position: number;
  duration: number;
  at: number;
}

/** Go-live notifications: supported (not on a TV), on or off, the system permission, and the channels muted here. */
export interface GoLiveState {
  supported: boolean;
  enabled: boolean;
  permission: 'granted' | 'denied';
  /** check: every ~5 minutes (alarms); instant: a connection to Twitch's notification feed. */
  mode: 'check' | 'instant';
  /** Lurkbox runs unrestricted by battery saving, so background work isn't held back. */
  unrestricted: boolean;
  /** Instant mode's connection notification is turned off in Android settings (the connection keeps running). */
  ongoingHidden: boolean;
  muted: { id: string; login: string; name: string }[];
}

export interface LurkboxPlatform {
  // ---- app and window ----

  /** Launch facts and the default settings. Called once at startup. */
  appInfo(): Promise<AppInfo>;
  /** Quit the app (B on home, after the confirm dialog). */
  quit(): Promise<void>;
  /** Optional. Toggle fullscreen (F11, player menu). Desktop: BrowserWindow fullscreen, never exclusive. */
  toggleFullscreen?(): Promise<void>;
  /**
   * Optional, Android. Hide (true) or show the status and navigation bars (immersive: a swipe from an edge shows them
   * for a moment). The core decides when (js/immersive.js): the player, and Settings → Full screen everywhere.
   */
  setImmersive?(on: boolean): Promise<void>;
  /** Optional, Desktop (AppInfo.miniPlayer). Shrink the window to a small always-on-top 16:9 video, or put it back. Resolves whether it is mini now. */
  setMiniPlayer?(on: boolean): Promise<boolean>;
  /** Optional, Desktop. Save a video frame (PNG data URL, ≤ 25 MB) as Pictures/Lurkbox/Lurkbox-<who>-<time>.png. */
  saveScreenshot?(pngDataUrl: string, who: string): Promise<{ ok: boolean; path?: string }>;
  /** Optional, Desktop. Set the window/taskbar icon to the theme-coloured mascot (PNG data URL, ≤ 2 MB). Resolves true when applied. */
  setWindowIcon?(pngDataUrl: string): Promise<boolean>;
  /** Window focus changes (true = focused). Drives "video only while unfocused" and the background quality cap. */
  onWindowFocus(cb: (focused: boolean) => void): Unsubscribe;
  /** Optional. Media buttons from the host for the open player. Android: 'toggle-pause' (the picture-in-picture window's
   *  button), 'pause' (that window was closed), 'play', 'stop' (the audio-only notification). Desktop: 'play', 'pause' and
   *  'stop' from media keys and the system's media controls. */
  onMediaAction?(cb: (action: 'toggle-pause' | 'pause' | 'play' | 'stop' | string) => void): Unsubscribe;
  /** Optional, Desktop. Gamepads read outside the Gamepad API (Linux joydev), merged into input handling. */
  onJoydevPad?(cb: (pad: HostPad) => void): Unsubscribe;
  /** Optional. Append a line to the host's log (desktop: userData/lurkbox.log). Must never throw into the caller. */
  log?(line: string): Promise<void> | void;
  /** Render text as a QR code; resolves an <svg> string (phone sign-in, links). */
  qrSvg(text: string): Promise<string>;
  /**
   * Optional, Desktop. Open the system's on-screen keyboard over the focused text box (desktop: Steam's keyboard, in
   * Game Mode only; it types into the box). Resolves true when it opened; false makes the core show its own keyboard.
   */
  openOnScreenKeyboard?(): Promise<boolean>;

  // ---- settings ----

  /** The saved settings merged over the defaults. */
  getSettings(): Promise<Settings>;
  /** Validate (sanitizeSettings) and save a partial patch; resolves the full new settings and fires onSettingsChanged. */
  setSettings(patch: Partial<Settings>): Promise<Settings>;
  /** Settings changed (by this page or by the host). */
  onSettingsChanged(cb: (settings: Settings) => void): Unsubscribe;

  // ---- accounts and sign-in ----

  /** Current API sign-in state for all accounts. */
  authState(): Promise<AuthState>;
  /** Start the phone (device-code) flow; the code shows via onAuthState(deviceFlow). */
  authStart(): Promise<{ ok: true; flow: unknown } | { ok: false; error: string }>;
  /** Cancel a running device-code flow. */
  authCancel(): Promise<void>;
  /**
   * Sign out an account (default: the active one). It leaves the list and everything kept for it on the device goes
   * (shared/account-data.js removeAccountData): its tokens (revoked) and profile, its twitch.tv session (the live
   * cookies when it is the active one, and its saved jar), resume positions, whispers, the emote index, its entries in
   * the per-account settings (search history, emote recents, multi-view set, my clips) and host files written for it.
   * Global settings stay. The active account falls back to another usable one, or none. Resolves the new active id.
   */
  signOut(id?: string): Promise<unknown>;
  /** Optional. The TV sign-in: twitch.tv login, then Authorize for Lurkbox, in one in-app window. `add` starts signed out for a new account; `accountId` re-signs one. Without it the core uses the phone (device-code) sign-in everywhere and never offers the player sign-in. */
  tvSignIn?(opts?: { add?: boolean; accountId?: string | null }): Promise<
    | { ok: true; id: string; login: string; plan: string }
    | { ok: false; cancelled?: boolean; error?: string; message?: string }
  >;
  /** Per account: is the API token usable, and is the player (web session) signed in as the same user? */
  accountsStatus(): Promise<Array<{ id: string; api: boolean; player: boolean; playerLogin: string | null }>>;
  /** Make another account active (swaps its player session in); the new state arrives via onAuthState. */
  switchAccount(id: string): Promise<unknown>;
  /** Forget an account: the same as signOut(id), everything kept for it goes. */
  removeAccount(id: string): Promise<unknown>;
  /** API sign-in state changed. */
  onAuthState(cb: (state: AuthState) => void): Unsubscribe;
  /** Device-code flow finished: success, expired or denied. */
  onAuthEvent(cb: (event: AuthEvent) => void): Unsubscribe;

  // ---- Twitch API ----

  /**
   * Call the Helix API with the account's token (the token never reaches the page). Refreshes on 401. Chat sending
   * uses it too: POST /chat/messages (user:write:chat) and GET /chat/emotes/user (user:read:emotes); whispers use
   * POST /whispers (user:manage:whispers, 204 with no body); a 429 carries Ratelimit-Reset (seconds since the epoch)
   * as resetAt.
   */
  helix(req: HelixRequest): Promise<HelixResult>;

  // ---- player session (twitch.tv web login, for subs/Turbo in the player) ----

  /** Whether the player half is signed in, and as whom. */
  playerSessionStatus(): Promise<PlayerSessionState>;
  /** Optional. Open the twitch.tv login for the player only; resolves the outcome plus the new state. Without it the core doesn't offer the player sign-in. */
  playerSessionLogin?(): Promise<PlayerSessionState & { ok: boolean; [k: string]: unknown }>;
  /** Sign the player half out. */
  playerSessionSignOut(): Promise<PlayerSessionState>;

  // ---- official embed (fallback engine) ----

  /** Click the embed's content-classification gate (and, with play: true, its play button) inside the cross-origin player frame. Resolves what was clicked, or ''. */
  dismissPlayerGate(opts?: { play?: boolean }): Promise<string>;
  /** Optional. Debug probe of the embed frame (booleans only: viewer logged in, ad showing). */
  probePlayer?(): Promise<{ viewerLoggedIn: boolean | null; adShowing: boolean | null }>;

  // ---- direct engine (Twitch web GQL + usher; see README "Unofficial Twitch interfaces") ----

  /** Fetch the HLS master playlist for a live channel or VOD with the web session's token, so CORS and the auth cookie stay in the host. The desktop rewrites segment URLs through its own proxy scheme. */
  directMaster(req: { login?: string; vodId?: string; codecs?: Array<'av1' | 'h265' | 'h264'> }): Promise<
    | { ok: true; master: string; authed: boolean; anonReason?: string }
    | { ok: false; reason: string; offline?: boolean }
  >;
  /** Optional. Signed out: the live stream's id/start time and its archive VOD, from web GQL. Null on failure. */
  liveInfo?(login: string): Promise<{ stream: { id: string; started_at: string; user_id: string } | null; archive: unknown } | null>;
  /** Optional. VOD scrubbing thumbnails (seekPreviewsURL sprite sheets). Null when unavailable. */
  storyboard?(vodId: string): Promise<{ count: number; width: number; height: number; rows: number; cols: number; interval: number; images: string[] } | null>;
  /**
   * Optional (without it VODs and clips have no chat replay). One page of a VOD's chat (web GQL
   * VideoCommentsByOffsetOrCursor, anonymous; ./shared/vod-chat.js fetchComments): from an offset in seconds or after a
   * cursor. comments are the live chat's message events plus offset (seconds), oldest first; roomId is the channel's id.
   */
  vodComments?(req: { videoId: string; offset?: number; cursor?: string }): Promise<
    | { ok: true; comments: Array<{ id: string; offset: number; [k: string]: unknown }>; cursor: string | null; hasNext: boolean; roomId: string }
    | { ok: false; reason: string }
  >;

  /**
   * Optional. A clip's MP4 qualities with a signed playback token (web GQL VideoAccessToken_Clip, anonymous), best
   * first or in any order: [{ quality: '1080', frameRate: 60, url }]. reason 'not-found' for a deleted clip. Without
   * this member (or when it fails) the core plays Twitch's clip embed (clips.twitch.tv/embed).
   */
  clipSources?(slug: string): Promise<
    | { ok: true; qualities: Array<{ quality: string; frameRate: number; url: string }> }
    | { ok: false; reason: string }
  >;

  // ---- VOD resume positions (per account) ----

  /** Optional. Saved position for a VOD, or null. */
  resumeGet?(videoId: string): Promise<{ position: number; duration: number; at: number } | null>;
  /**
   * Optional. Save a VOD position (0 clears it, e.g. watched to the end) and the video's details for Continue
   * watching (validated with shared/continue-watching.js sanitizeResumeMeta; kept from the last save when left out).
   */
  resumeSet?(videoId: string, position: number, duration?: number, meta?: ResumeMeta): Promise<boolean>;
  /** Optional. Every saved position of the active account with its details (Following → Continue watching). */
  resumeList?(): Promise<ResumeEntry[]>;
  /** Optional. Forget every saved position of the active account (Settings → Clear watch history). */
  resumeClear?(): Promise<boolean>;

  // ---- whispers (history kept on the device, per account) ----

  /** Optional (without it the Whispers section says it isn't available). The account's stored whisper threads, newest first. */
  whispersLoad?(accountId: string): Promise<WhisperThread[]>;
  /**
   * Replace the account's stored threads (an empty list forgets them: Settings → Clear whispers). Hosts validate and
   * cap them with ./shared/whispers.js storeWhispers(); removing an account forgets its whispers too.
   */
  whispersSave(accountId: string, threads: WhisperThread[]): Promise<boolean>;

  // ---- the "seen channels" emote index (per account) ----

  /**
   * Optional. The active account's emote index (Emote search → Seen channels), as last saved, or null:
   * { v: 1, channels: [{ id, login, name, at, emotes: [[provider, id, name, url?]] }] } (shared/emote-index.js).
   */
  emoteIndexGet?(): Promise<unknown | null>;
  /**
   * Optional. Save the active account's emote index (validated with shared/emote-index.js sanitizeEmoteIndex, at most
   * 20,000 emotes); null forgets it (Settings → Chat → Clear emote index).
   */
  emoteIndexSet?(index: unknown | null): Promise<boolean>;

  // ---- channel points (Twitch's embedded chat page, scanned by the host) ----

  /** Optional. Watch the channel's embedded chat frame for the points balance, bonus chest (auto-claim), predictions and polls; null stops. */
  pointsWatch?(login: string | null): Promise<boolean>;
  /** Optional. The chat frame's mode ('hidden', 'panel' or 'modal'): the host zooms it for the TV in the panel and the large view only. */
  pointsMode?(mode: 'hidden' | 'panel' | 'modal'): Promise<boolean>;
  /** The chat frame is shown as the large rewards view: open the rewards popover (rewards: true) or focus the chat's prediction/poll, fitted to the frame, for controller navigation inside it. */
  pointsOpenPanel(opts?: { rewards?: boolean }): Promise<{ ok: boolean; opened?: boolean; reason?: string }>;
  /** Forward a controller key ('up', 'down', 'left', 'right', 'a' or 'b') to the frame's navigation. Resolves the frame's answer ('keyboard' after A on a text box; for 'b', 'back' when a sub-view closed, else 'close'), or null. */
  pointsPad(key: string): Promise<string | null>;
  /** Close the popover and reset in-frame navigation. */
  pointsClosePanel(): Promise<boolean>;
  /** Optional. Points state for the watched channel: { login, signedIn, balance, ... }. */
  onPointsState?(cb: (state: { login: string; signedIn?: boolean; balance: number | null; [k: string]: unknown }) => void): Unsubscribe;
  /** Points events: 'prediction' or 'poll' (one appeared; title), and 'panel-closed' (hostPages: the user closed the host's rewards view). Used together with onPointsState. */
  onPointsEvent(cb: (event: { login: string; type: string; [k: string]: unknown }) => void): Unsubscribe;
  /** Optional. Once a minute while a live stream plays on the direct engine: report a watched minute (earns watch-time points; the host applies the gates). */
  watchMinute?(info: { login: string; channelId: string; broadcastId: string; direct: boolean; live: boolean; rewound: boolean; playing: boolean }): Promise<{ ok: boolean; [k: string]: unknown }>;

  // ---- predictions and polls of the watched channel (./shared/predictions.js) ----

  /**
   * Optional (without it the player shows no prediction/poll card; the toast and Twitch's own view stay). Follow the
   * channel's prediction and poll (null stops): the host polls web GQL (signed in: with the twitch.tv session natively,
   * for your own bet) and reports every change through onPredictionsState.
   */
  predictionsWatch?(login: string | null): Promise<boolean>;
  /** { login, prediction, poll }: parsePredictionsPolls()'s shapes (either may be null), on every change. */
  onPredictionsState(cb: (state: { login: string | null; prediction: any | null; poll: any | null }) => void): Unsubscribe;
  /**
   * Bet channel points on an outcome, by pressing Twitch's own buttons in the channel's chat page (the points frame /
   * hidden page; needs the twitch.tv session). Resolves { ok } or { ok: false, reason } ('no-session', 'closed', or
   * what the page lacked); the state follows through onPredictionsState.
   */
  predictionBet(req: { login: string; eventId: string; outcomeId: string; points: number }): Promise<{ ok: boolean; reason?: string }>;
  /** Vote in the poll the same way; points: an extra vote paid with channel points (when the poll allows it). */
  pollVote(req: { login: string; pollId: string; choiceId: string; points?: boolean }): Promise<{ ok: boolean; reason?: string }>;

  // ---- Twitch Drops (Twitch's own Drops Inventory page with the twitch.tv session; the host auto-claims) ----

  /** Optional (without it the Drops section is hidden). Whether a twitch.tv web session exists (the Drops section shows a sign-in prompt otherwise) and when the background inventory check last ran (ms since the epoch, or null). */
  dropsStatus?(): Promise<{ signedIn: boolean; lastCheckAt: number | null; nextCheckAt: number | null }>;
  /** The Drops section's frame (https://www.twitch.tv/drops/inventory) got the app's focus: zoom it for the TV and start controller navigation inside it. */
  dropsOpen(): Promise<{ ok: boolean; reason?: string }>;
  /** Forward a controller key ('up', 'down', 'left', 'right', 'a' or 'b') to the inventory frame. For 'b', resolves 'back' when a dialog in the page closed, else 'close' (the app leaves the frame). */
  dropsPad(key: string): Promise<string | null>;
  /** The frame lost the app's focus: stop the navigation inside it. */
  dropsClose(): Promise<boolean>;
  /** Optional. Campaigns in progress from the last inventory check, for the player's drops chip: [{ game, name, drops: [{ name, percent, claimable }] }]. */
  dropsProgress?(): Promise<{ checkedAt: number | null; campaigns: { game: string; name: string; drops: { name: string; percent: number | null; claimable: boolean }[] }[] }>;
  /** Optional. Drops events: { type: 'claimed', name } after auto-claim pressed a drop's Claim button and the page took it; { type: 'closed' } when the host's inventory window closed (hostPages). */
  onDropsEvent?(cb: (event: { type: string; name?: string }) => void): Unsubscribe;

  // ---- follow / unfollow (Twitch's own channel page in the twitch.tv session, hidden; the public API has none) ----

  /**
   * Optional. Presses Twitch's own Follow (or, with confirmed: true after the user confirmed, Unfollow) button on the
   * channel's twitch.tv page in a hidden window, and resolves once the button flipped. reason: 'no-session' (no
   * twitch.tv sign-in), 'challenge' (captcha), 'signed-out', 'wrong-channel', 'timeout', 'load', 'busy', 'invalid'.
   */
  followChannel?(req: { login: string; name?: string; action: 'follow' | 'unfollow'; confirmed?: boolean }): Promise<{ ok: boolean; following?: boolean; already?: boolean; reason?: string }>;
  /** Optional. Opens the channel's twitch.tv page in the in-app TV window (controller navigation, B closes); resolves when it closes. */
  openChannelPage?(login: string): Promise<boolean>;
  /**
   * Optional. The user's followed categories on twitch.tv (public, read by login from Twitch's web GQL), in Twitch's
   * order: Helix's game shape plus the slug. ok: false with a reason on a network or GQL error.
   */
  followedCategories?(login: string): Promise<{ ok: boolean; items?: { id: string; name: string; slug: string; box_art_url: string }[]; reason?: string }>;
  /**
   * Optional. Like followChannel, for a category: Twitch's own Follow (or, confirmed, Unfollow) button on the
   * category's twitch.tv page (by slug; the host looks it up from the id when it's missing). Same answers.
   */
  followCategory?(req: { id: string; slug?: string; name?: string; action: 'follow' | 'unfollow'; confirmed?: boolean }): Promise<{ ok: boolean; following?: boolean; already?: boolean; reason?: string }>;
  /** Optional. Opens the category's twitch.tv page in the in-app TV window; resolves when it closes. */
  openCategoryPage?(req: { id: string; slug?: string }): Promise<boolean>;

  // ---- open requests (desktop: from the Decky plugin's go-live toasts; Android: a tapped go-live notification) ----

  /** The page is ready for open requests; resolves one that arrived before it was ready, or null. */
  openReady(): Promise<OpenRequest | null>;
  /** Open this channel now. */
  onOpenChannel(cb: (req: OpenRequest) => void): Unsubscribe;

  // ---- go-live notifications (Android phones and tablets; the desktop has the Decky plugin's toasts) ----

  /** Optional. Notifications for followed channels with Twitch's bell on (checked every few minutes, or instantly). */
  goLiveStatus?(): Promise<GoLiveState>;
  /** Optional. Turns them on (asking for the notification permission first) or off, and sets the mode; the new state. */
  goLiveSet?(enabled: boolean, mode?: 'check' | 'instant'): Promise<GoLiveState>;
  /** Optional. Opens Android's dialog to let Lurkbox run unrestricted by battery saving; the state (ask again later). */
  goLiveAllowBackground?(): Promise<GoLiveState>;
  /** Optional. Opens Android's settings for instant mode's connection notification, to turn it off; the state (ask again later). */
  goLiveHideOngoing?(): Promise<GoLiveState>;
  /** Optional. Notifications for a channel muted from its notification again; the new state. */
  goLiveUnmute?(id: string): Promise<GoLiveState>;

  // ---- Google TV's home screen (Android TV; Google's Engage SDK) ----

  /** Optional. supported: a TV; available: Google's service takes Lurkbox's Continue watching row on this TV. */
  homeRowStatus?(): Promise<{ supported: boolean; available: boolean }>;
  /** Optional. The account's Continue watching videos (at most 10, newest first) for Google TV's Continue watching row;
   *  taking one opens it (openReady / onOpenChannel get { video, t }). */
  homeRowPublish?(accountId: string, items: HomeRowItem[]): Promise<{ ok: boolean; error?: string }>;
  /** Optional. No row (signed out, turned off); without an account, every account's. */
  homeRowClear?(accountId?: string | null): Promise<{ ok: boolean }>;

  // ---- update notifications (GitHub releases; see UpdateState) ----

  /** Optional (without it Settings → About shows only the version). The current update state. */
  updateState?(): Promise<UpdateState>;
  /** Check now (the user's "Check now": ignores the schedule and the setting). Resolves the new state. */
  updateCheck(): Promise<UpdateState>;
  /** Download the newer release (install 'appimage' or 'apk'; checked against SHA256SUMS.txt; progress via onUpdateState). Resolves the state after it. */
  updateDownload(): Promise<UpdateState>;
  /** Use the downloaded update: 'appimage' restarts into it, 'apk' opens the system installer (or the "install unknown
   *  apps" settings first: reason 'permission'). reason 'not-ready' without a verified download. */
  updateInstall(): Promise<{ ok: boolean; reason?: string }>;
  /** The update state changed (a check, download progress). */
  onUpdateState(cb: (state: UpdateState) => void): Unsubscribe;

  // ---- Steam library art (Desktop) ----

  /** Optional, Desktop. Write the theme-coloured capsule, wide, hero, logo and icon to Steam's grid folder (and live, when Steam's debugger is on). Other hosts omit it; the setting is hidden. */
  steamArtApply?(images: { capsule: string; wide: string; hero: string; logo: string; icon: string; key?: string }): Promise<{ ok: boolean; live?: boolean; error?: string; [k: string]: unknown }>;
  /** Optional, Desktop. Put the original Lurkbox art back. Other hosts omit it. */
  steamArtRestore?(): Promise<{ ok: boolean; live?: boolean; error?: string; [k: string]: unknown }>;

  // ---- experimental browser extensions in Twitch chat (Desktop) ----

  /** Optional, Desktop. Status of the real 7TV / BetterTTV / FrankerFaceZ extensions. */
  chatExtensionsStatus?(): Promise<ChatExtensionStatus[]>;
  /** Desktop (called only when chatExtensionsStatus exists). Download/update the extensions and reload the chat frame. */
  chatExtensionsUpdate(): Promise<ChatExtensionStatus[]>;
}

declare global {
  interface Window {
    lurkbox: LurkboxPlatform;
  }
}
