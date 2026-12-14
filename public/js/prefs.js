// Reading settings. Stored only in this browser (localStorage), never sent anywhere.
// They change how the page looks, not what the server sees.
const STORE_NAME = 'ds-reading';
const DEFAULTS = { theme: 'system', text: 'normal', motion: 'full' };

let prefs = { ...DEFAULTS };
try { prefs = { ...DEFAULTS, ...JSON.parse(localStorage.getItem(STORE_NAME) || '{}') }; } catch { /* storage blocked: defaults apply for this visit */ }

export function apply(root = document.documentElement) {
  if (prefs.theme === 'system') delete root.dataset.theme; else root.dataset.theme = prefs.theme;
  if (prefs.text === 'large') root.dataset.text = 'large'; else delete root.dataset.text;
  if (prefs.motion === 'calm') root.dataset.motion = 'calm'; else delete root.dataset.motion;
}
export const get = () => ({ ...prefs });
export function set(patch) {
  prefs = { ...prefs, ...patch };
  try { localStorage.setItem(STORE_NAME, JSON.stringify(prefs)); } catch { /* not persisted */ }
  apply();
}

export const OPTIONS = {
  theme: { label: 'Colour', values: [['system', 'Match my device'], ['light', 'Light'], ['dark', 'Dark']] },
  text: { label: 'Text size', values: [['normal', 'Standard'], ['large', 'Larger']] },
  motion: { label: 'Movement', values: [['full', 'Normal'], ['calm', 'Calm, no animation']] },
};
