import { projectUrl } from './preview-config.js';

if (projectUrl) {
  import('./my-statistics.js').catch(() => { document.getElementById('mineStats').hidden = true; });
  import('./account.js').catch(() => {
    document.getElementById('accountStatus').textContent = 'Не удалось загрузить форму. Проверь интернет и перезагрузи страницу.';
  });
} else {
  const status = document.getElementById('accountStatus');
  const setup = document.createElement('a');
  setup.href = './';
  setup.textContent = 'Подключить тестовый Supabase';
  status.replaceChildren(setup);
}
