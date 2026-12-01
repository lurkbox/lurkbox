// Settings → General: go-live notifications (Android phones and tablets; window.lurkbox.goLive*). The state lives in
// the host (the periodic check and the muted channels), so the rows are filled in once it has answered.
import { el, button, toast } from '../ui.js';
import { t } from '../i18n.js';
import { pickFromList } from '../modal.js';

/** The go-live rows (in a wrapper filled in when the host answers), or null when the host has no go-live notifications. */
export function goLiveRows({ row }) {
  const lb = window.lurkbox;
  if (!lb.goLiveStatus) return null;
  const box = el('div', { class: 'setting-group golive-settings' });
  const draw = (st) => {
    if (!st || !st.supported) { box.replaceChildren(); return; }
    const toggle = button(st.enabled ? t('On') : t('Off'), async () => {
      const next = await lb.goLiveSet(!st.enabled).catch(() => null);
      if (!next) { toast(t('Could not change go-live notifications'), 4000, 'warn'); return; }
      if (!st.enabled && !next.enabled) toast(t('Allow notifications for Lurkbox in Android settings first'), 5000, 'warn');
      draw(next);
      const again = box.querySelector('[data-setting="goLive"]');
      if (again) again.focus();
    }, { class: `toggle ${st.enabled ? 'on' : ''}`, dataset: { setting: 'goLive' } });
    const help = st.enabled && st.permission !== 'granted'
      ? t('Notifications are turned off for Lurkbox in Android settings, so none can show.')
      : t('When a channel you follow with the bell on at Twitch starts streaming. Lurkbox checks about every 15 minutes, so one can come a few minutes late. Needs the TV sign-in.');
    const rows = [row(t('Go-live notifications'), toggle, help)];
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
  lb.goLiveStatus().then(draw).catch(() => draw(null));
  return box;
}
