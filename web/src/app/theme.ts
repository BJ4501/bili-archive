export type ThemePreference = 'system' | 'light' | 'dark';

const STORAGE_KEY = 'bili-archive.theme';
const DARK_QUERY = '(prefers-color-scheme: dark)';

function loadPreference(): ThemePreference {
  try {
    const value = localStorage.getItem(STORAGE_KEY);
    return value === 'light' || value === 'dark' ? value : 'system';
  } catch {
    return 'system';
  }
}

let preference = loadPreference();

export const getThemePreference = (): ThemePreference => preference;

function applyTheme(): void {
  document.documentElement.dataset.theme =
    preference === 'system' ? (window.matchMedia(DARK_QUERY).matches ? 'dark' : 'light') : preference;
}

export function initializeTheme(): () => void {
  const media = window.matchMedia(DARK_QUERY);
  applyTheme();
  media.addEventListener('change', applyTheme);
  return () => media.removeEventListener('change', applyTheme);
}

export function setThemePreference(value: ThemePreference): boolean {
  preference = value;
  applyTheme();
  try {
    localStorage.setItem(STORAGE_KEY, value);
    return true;
  } catch {
    return false;
  }
}
