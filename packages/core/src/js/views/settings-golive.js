// Settings → General: go-live notifications (Android phones and tablets; window.lurkbox.goLive*). The state lives in
// the host (the alarms, the instant connection, the muted channels), so the rows are filled in once it has answered.
import { el, button, toast } from '../ui.js';
import { t } from '../i18n.js';
import { pickFromList } from '../modal.js';

/** The go-live rows (in a wrapper filled in when the host answers), or null when the host has no go-live notifications. */
export function goLiveRows({ row }) {
  const lb = window.lurkbox;
  if (!lb.goLiveStatus) return null;
  const box = el('div', { class: 'setting-group golive-settings' });
  const refocus = (key) => { const b = box.querySelector(`[data-setting="${key}"]`); if (b) b.focus(); };
  const draw = (st) => {
    if (!st || !st.supported) { box.replaceChildren(); return; }
    const toggle = button(st.enabled ? t('On') : t('Off'), async () => {
      const next = await lb.goLiveSet(!st.enabled).catch(() => null);
      if (!next) { toast(t('Could not change go-live notifications'), 4000, 'warn'); return; }
      if (!st.enabled && !next.enabled) toast(t('Allow notifications for Lurkbox in Android settings first'), 5000, 'warn');
      draw(next);
      refocus('goLive');
      // Battery saving is what delays them most: offer the exemption right away.
      if (!st.enabled && next.enabled && !next.unrestricted && lb.goLiveAllowBackground) allowBackground();
    }, { class: `toggle ${st.enabled ? 'on' : ''}`, dataset: { setting: 'goLive' } });
    const help = st.enabled && st.permission !== 'granted'
      ? t('Notifications are turned off for Lurkbox in Android settings, so none can show.')
      : t('When a channel you follow with the bell on at Twitch starts streaming. Needs the TV sign-in.');
    const rows = [el('h2', { class: 'section-title settings-section' }, t('Notifications')), row(t('Go-live notifications'), toggle, help)];
    if (st.enabled) {
      const modes = [
        { value: 'check', label: t('Every few minutes (default)') },
        { value: 'instant', label: t('Instant') },
      ];
      const cur = modes.find((m) => m.value === st.mode) || modes[0];
      rows.push(row(t('Speed'), button(cur.label, () => pickFromList({
        title: t('Speed'), items: modes, current: st.mode,
        onPick: async (mode) => { const next = await lb.goLiveSet(true, mode).catch(() => null); if (next) { draw(next); refocus('goLiveMode'); } },
      }), { dataset: { setting: 'goLiveMode' } }), st.mode === 'instant'
        ? t('Stays connected to Twitch\'s own notification feed (the twitch.tv bell), so one comes within seconds. It uses a little more battery.')
        : t('Checks about every 5 minutes, and every 10 to 15 minutes while the phone is idle.')));
      // Android needs a notification while the connection runs; turning its channel off hides it for good.
      if (st.mode === 'instant' && lb.goLiveHideOngoing) {
        rows.push(row(t('Connection notification'), st.ongoingHidden
          ? el('div', { class: 'setting-value' }, t('Hidden'))
          : button(t('Hide'), hideOngoing, { dataset: { setting: 'goLiveOngoing' } }),
        st.ongoingHidden
          ? t('Turned off in Android settings. Instant notifications still come.')
          : t('Android shows a quiet "Watching for go-lives" notification while Lurkbox stays connected. Hide opens Android\'s settings for it: turn it off there, and instant notifications keep coming.')));
      }
      if (lb.goLiveAllowBackground) {
        rows.push(row(t('Run in the background'), st.unrestricted
          ? el('div', { class: 'setting-value' }, t('Unrestricted'))
          : button(t('Allow'), allowBackground, { dataset: { setting: 'goLiveBackground' } }),
        st.unrestricted
          ? t('Android doesn\'t hold back Lurkbox\'s background work.')
          : t('Android\'s battery saving delays or skips Lurkbox\'s checks, often by hours. Allow it to run unrestricted so notifications come on time.')));
      }
    }
    if (st.muted.length) {
      rows.push(row(t('Muted channels'), button(t('Manage ({n})', { n: st.muted.length }), () => pickFromList({
        title: t('Unmute a channel'),
        items: st.muted.map((m) => ({ value: m.id, label: m.name || m.login })),
        onPick: async (id) => {
          const m = st.muted.find((x) => x.id === id);
          const next = await lb.goLiveUnmute(id).catch(() => null);
          if (!next) return;
          toast(t('{name} unmuted', { name: (m && (m.name || m.login)) || id }));
          draw(next);
        },
      }), { dataset: { setting: 'goLiveMuted' } }), t('Channels muted from a notification\'s Mute button. Pick one to get its notifications again.')));
    }
    box.replaceChildren(...rows);
  };
  // Android's dialog answers outside the page: read the state again for a little while after asking.
  const allowBackground = async () => {
    const st = await lb.goLiveAllowBackground().catch(() => null);
    if (st) draw(st);
    let n = 0;
    const poll = setInterval(async () => {
      if (++n > 15 || !box.isConnected) { clearInterval(poll); return; }
      const next = await lb.goLiveStatus().catch(() => null);
      if (next && next.unrestricted) { clearInterval(poll); draw(next); }
    }, 2000);
  };
  // The same for the connection notification's channel, turned off in Android's settings.
  const hideOngoing = async () => {
    const st = await lb.goLiveHideOngoing().catch(() => null);
    if (st) draw(st);
    let n = 0;
    const poll = setInterval(async () => {
      if (++n > 30 || !box.isConnected) { clearInterval(poll); return; }
      const next = await lb.goLiveStatus().catch(() => null);
      if (next && next.ongoingHidden) { clearInterval(poll); draw(next); }
    }, 2000);
  };
  lb.goLiveStatus().then(draw).catch(() => draw(null));
  return box;
}
