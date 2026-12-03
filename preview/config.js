const storageKey = 'dragosvsegda-preview-config';
const productionRef = 'iekbkygmbhaogjlewnfk';

export function validateConfig(ref, key) {
  return /^[a-z0-9]{20}$/.test(ref) && ref !== productionRef
    && /^sb_publishable_[\w-]+$/.test(key);
}

let saved;
try { saved = JSON.parse(localStorage.getItem(storageKey)); } catch {}
const configured = Boolean(saved && validateConfig(saved.ref, saved.key));
export const projectUrl = configured ? 'https://' + saved.ref + '.supabase.co' : '';
export const publishableKey = configured ? saved.key : '';

const setup = document.getElementById('previewSetup');
if (setup) {
  setup.onsubmit = event => {
    event.preventDefault();
    const ref = setup.elements.namedItem('ref').value.trim();
    const key = setup.elements.namedItem('key').value.trim();
    const status = document.getElementById('setupStatus');
    if (!validateConfig(ref, key)) {
      status.textContent = 'Укажи ID отдельного тестового проекта и ключ sb_publishable_. Рабочий проект здесь заблокирован.';
      return;
    }
    try {
      localStorage.setItem(storageKey, JSON.stringify({ ref, key }));
      location.assign('account.html');
    } catch {
      status.textContent = 'Разреши этому сайту сохранять настройки в браузере и попробуй снова.';
    }
  };
}
