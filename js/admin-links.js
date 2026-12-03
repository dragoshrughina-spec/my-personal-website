import { ref, onValue, push, runTransaction } from 'https://www.gstatic.com/firebasejs/11.10.0/firebase-database.js';
import { changeLinks, defaultLinks, isLinkColor, safeHttps, sortedLinks } from './links.js';

export function connectLinksEditor(database) {
  const root = ref(database, 'links');
  const get = id => document.getElementById(id);
  const panel = get('linksEditor');
  const list = get('linksList');
  const status = get('linksStatus');
  const form = get('linkForm');
  const add = get('addLink');
  const customColor = form.elements.namedItem('customColor');
  const color = form.elements.namedItem('color');
  customColor.onchange = () => { color.disabled = !customColor.checked; };
  let stop;
  let session = 0;
  let items = null;
  let busy = false;
  let editing = null;

  function button(label, handler, disabled = false) {
    const element = document.createElement('button');
    element.type = 'button';
    element.className = 'again';
    element.textContent = label;
    element.disabled = busy || disabled;
    element.onclick = handler;
    return element;
  }

  function render() {
    const entries = sortedLinks(items ?? {});
    list.replaceChildren();
    add.disabled = busy || items === null;
    get('linkFields').disabled = busy || items === null;
    entries.forEach(([id, link], index) => {
      const row = document.createElement('li');
      const label = document.createElement('strong');
      label.textContent = [link.icon, link.title].filter(Boolean).join(' ');
      const visibility = document.createElement('span');
      visibility.textContent = link.visible ? ' — видна' : ' — скрыта';
      const actions = document.createElement('div');
      actions.append(
        button('Редактировать', () => openForm(id, link)),
        button(link.visible ? 'Скрыть' : 'Показать', () =>
          save({ type: 'visibility', id, visible: !link.visible })),
        button('Выше', () => save({ type: 'move', id, direction: -1 }), index === 0),
        button('Ниже', () => save({ type: 'move', id, direction: 1 }), index === entries.length - 1),
        button('Удалить', () => {
          if (window.confirm(`Удалить ссылку «${link.title}»?`)) save({ type: 'delete', id });
        })
      );
      if (isLinkColor(link.color)) {
        const swatch = document.createElement('span');
        swatch.className = 'link-swatch';
        swatch.style.backgroundColor = link.color;
        swatch.setAttribute('aria-hidden', 'true');
        row.append(swatch);
      }
      row.append(label, visibility, actions);
      list.append(row);
    });
  }

  function openForm(id, link = {}) {
    editing = id;
    get('linkFormTitle').textContent = id ? 'Редактировать ссылку' : 'Новая ссылка';
    for (const name of ['title', 'url', 'icon', 'description']) {
      form.elements.namedItem(name).value = link[name] ?? '';
    }
    customColor.checked = isLinkColor(link.color);
    color.value = customColor.checked ? link.color : '#c9b8ff';
    color.disabled = !customColor.checked;
    form.hidden = false;
    form.elements.namedItem('title').focus();
  }

  async function save(action, closeForm = false) {
    if (busy || items === null || panel.hidden) return;
    const activeSession = session;
    busy = true;
    status.textContent = 'Сохранение…';
    render();
    try {
      const result = await runTransaction(root, current => changeLinks(current, action), { applyLocally: false });
      if (activeSession !== session) return;
      status.textContent = result.committed ? 'Изменения сохранены.' : 'Список изменился. Повтори действие.';
      if (result.committed && closeForm) form.hidden = true;
    } catch (error) {
      if (activeSession === session) status.textContent = 'Ошибка сохранения — ' + (error.code || error.message);
    } finally {
      if (activeSession === session) {
        busy = false;
        render();
      }
    }
  }

  add.onclick = () => openForm(null);
  get('cancelLink').onclick = () => { form.hidden = true; };
  form.onsubmit = event => {
    event.preventDefault();
    const data = new FormData(form);
    const title = data.get('title').trim();
    const url = safeHttps(data.get('url').trim());
    if (!title || !url) {
      status.textContent = 'Укажи название и действительный адрес HTTPS без логина и пароля.';
      return;
    }
    const link = { title, url, icon: data.get('icon').trim(), description: data.get('description').trim() };
    if (customColor.checked) link.color = color.value;
    const action = editing
      ? { type: 'edit', id: editing, link }
      : { type: 'add', id: push(ref(database, 'links/items')).key, link: { ...link, visible: true } };
    save(action, true);
  };

  return allowed => {
    stop?.();
    const activeSession = ++session;
    panel.hidden = !allowed;
    form.hidden = true;
    items = null;
    busy = false;
    render();
    if (!allowed) return;
    status.textContent = 'Загрузка…';
    stop = onValue(root, snapshot => {
      if (activeSession !== session) return;
      const value = snapshot.val();
      const firstRead = items === null;
      items = value?.initialized ? value.items ?? {} : defaultLinks;
      if (firstRead) status.textContent = '';
      render();
    }, error => {
      if (activeSession !== session) return;
      items = null;
      status.textContent = 'Не удалось прочитать ссылки. Проверь правила Firebase — ' + error.code;
      render();
    });
  };
}
