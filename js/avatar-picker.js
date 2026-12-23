import { socialText as t } from './social-locale.js';

export const AVATAR_CATEGORIES = Object.freeze([
  ['Животные', 'Animals', '🐾 😺 🐶 🦊 🐺 🐻 🐼 🐸 🦉 🐧 🐰 🐯 🦁 🐨 🐹 🦝 🐙 🦋'],
  ['Мистика', 'Fantasy', '👻 💀 👽 🤖 👾 😈 🎃 🐉 🦄 🧙 🧛 🧟'],
  ['Природа и космос', 'Nature & Space', '🌙 ⭐ ☀️ 🌍 🪐 ☄️ 🔥 ⚡ ❄️ 🌈 🍀 🌸'],
  ['Игры и увлечения', 'Games & Hobbies', '🎮 🎸 🎵 🎧 🎲 🎯 ♟️ 🏆 🚀 💎 🍕 🍓'],
  ['Эмоции', 'Moods', '😎 😇 😂 🥶 🥸 🤡 🗿 😴 🤔 🥰 🤠 😏'],
]);

const avatars = new Set(AVATAR_CATEGORIES.flatMap(([, , emoji]) => emoji.split(' ')));
export const isProfileAvatar = value => typeof value === 'string' && avatars.has(value);

export function connectAvatarPicker(nickname, avatar, options = {}) {
  const container = document.getElementById('avatarOptions');
  const preview = document.getElementById('avatarPreview');
  const triggers = (Array.isArray(options.triggers) ? options.triggers : []).filter(Boolean);
  const onChange = typeof options.onChange === 'function' ? options.onChange : null;

  let lastTrigger = null;

  // Build accessible modal <dialog> once (hidden/closed by default).
  const dialog = document.createElement('dialog');
  dialog.id = 'avatarPickerDialog';
  dialog.className = 'avatar-dialog';
  dialog.setAttribute('aria-labelledby', 'avatarPickerTitle');
  dialog.setAttribute('aria-modal', 'true');

  const card = document.createElement('div');
  card.className = 'avatar-dialog-card';

  const header = document.createElement('div');
  header.className = 'avatar-dialog-head';
  const title = document.createElement('h2');
  title.id = 'avatarPickerTitle';
  title.textContent = t('Выбери эмодзи профиля', 'Choose profile emoji');
  const closeTop = document.createElement('button');
  closeTop.type = 'button';
  closeTop.id = 'avatarPickerClose';
  closeTop.className = 'again avatar-dialog-close';
  closeTop.setAttribute('aria-label', t('Закрыть выбор эмодзи', 'Close emoji picker'));
  closeTop.textContent = '✕';
  header.append(title, closeTop);

  const selectedBar = document.createElement('div');
  selectedBar.className = 'avatar-dialog-selected';
  selectedBar.setAttribute('role', 'status');
  selectedBar.setAttribute('aria-live', 'polite');
  const selectedEmoji = document.createElement('span');
  selectedEmoji.className = 'avatar-dialog-selected-emoji';
  selectedEmoji.setAttribute('aria-hidden', 'true');
  const selectedCopy = document.createElement('span');
  selectedCopy.className = 'avatar-dialog-selected-copy';
  selectedBar.append(selectedEmoji, selectedCopy);

  const body = document.createElement('div');
  body.className = 'avatar-dialog-body';

  const choiceButtons = [];
  const groupHeaders = [];
  for (const [titleRu, titleEn, emojiList] of AVATAR_CATEGORIES) {
    const group = document.createElement('section');
    group.className = 'avatar-group';
    const heading = document.createElement('h3');
    groupHeaders.push([heading,titleRu,titleEn]);
    heading.textContent = t(titleRu, titleEn);
    const grid = document.createElement('div');
    grid.className = 'avatar-grid';
    for (const value of emojiList.split(' ')) {
      const choice = document.createElement('button');
      choice.type = 'button';
      choice.className = 'avatar-choice';
      choice.value = value;
      choice.textContent = value;
      choice.setAttribute('aria-label', t('Эмодзи ', 'Emoji ') + value);
      choice.setAttribute('aria-pressed', 'false');
      choice.addEventListener('click', () => {
        const changed = avatar.value !== value;
        avatar.value = value;
        render();
        if (changed && onChange) onChange(value);
      });
      grid.append(choice);
      choiceButtons.push(choice);
    }
    group.append(heading, grid);
    body.append(group);
  }

  const footer = document.createElement('div');
  footer.className = 'avatar-dialog-foot';
  const doneBtn = document.createElement('button');
  doneBtn.type = 'button';
  doneBtn.id = 'avatarPickerDone';
  doneBtn.className = 'again avatar-dialog-done';
  doneBtn.textContent = t('Готово', 'Done');
  footer.append(doneBtn);

  card.append(header, selectedBar, body, footer);
  dialog.append(card);
  document.body.append(dialog);

  // Compact inline trigger inside #avatarOptions (keeps preview/auth/account.html clean too).
  let inlineTrigger = null;
  if (container) {
    inlineTrigger = document.createElement('button');
    inlineTrigger.type = 'button';
    inlineTrigger.id = 'avatarPickerOpenBtn';
    inlineTrigger.className = 'again avatar-picker-trigger';
    inlineTrigger.textContent = t('Выбрать эмодзи', 'Choose emoji');
    inlineTrigger.setAttribute('aria-haspopup', 'dialog');
    inlineTrigger.setAttribute('aria-controls', 'avatarPickerDialog');
    inlineTrigger.setAttribute('aria-expanded', 'false');
    container.replaceChildren(inlineTrigger);
    triggers.push(inlineTrigger);
  }

  function syncExpanded(isOpen) {
    for (const trigger of triggers) {
      trigger.setAttribute('aria-expanded', String(isOpen));
    }
  }

  function render() {
    const currentEmoji = avatar.value || '🐾';
    const displayName = nickname?.value?.trim() || t('Твой никнейм', 'Your nickname');
    if (preview) {
      preview.textContent = currentEmoji + ' ' + displayName;
    }
    selectedEmoji.textContent = currentEmoji;
    selectedCopy.textContent = t('Выбрано: ', 'Selected: ') + displayName;
    for (const choice of choiceButtons) {
      const selected = choice.value === currentEmoji;
      choice.setAttribute('aria-pressed', String(selected));
      choice.tabIndex = selected ? 0 : -1;
    }
    if (!choiceButtons.some(btn => btn.tabIndex === 0) && choiceButtons[0]) {
      choiceButtons[0].tabIndex = 0;
    }
  }

  function open(triggerEl) {
    if (dialog.open) return;
    lastTrigger = triggerEl || document.activeElement;
    render();
    if (typeof dialog.showModal === 'function') dialog.showModal();
    else dialog.setAttribute('open', '');
    syncExpanded(true);
    const activeChoice = choiceButtons.find(btn => btn.value === avatar.value) || choiceButtons[0];
    activeChoice?.focus();
  }

  function close({ restoreFocus = true } = {}) {
    if (dialog.open && typeof dialog.close === 'function') {
      dialog.close();
    } else if (dialog.hasAttribute('open')) {
      dialog.removeAttribute('open');
    }
    syncExpanded(false);
    if (restoreFocus && lastTrigger && typeof lastTrigger.focus === 'function' && lastTrigger.isConnected) {
      lastTrigger.focus();
    }
    lastTrigger = null;
  }

  for (const trigger of triggers) {
    trigger.setAttribute('aria-haspopup', 'dialog');
    trigger.setAttribute('aria-controls', 'avatarPickerDialog');
    trigger.setAttribute('aria-expanded', 'false');
    trigger.addEventListener('click', () => open(trigger));
  }

  closeTop.addEventListener('click', () => close());
  doneBtn.addEventListener('click', () => close());

  // Close on Escape (native dialog cancel event) and restore focus cleanly.
  dialog.addEventListener('cancel', event => {
    event.preventDefault();
    close();
  });

  // Close when clicking the backdrop outside the dialog card.
  dialog.addEventListener('click', event => {
    if (event.target === dialog) close();
  });

  dialog.addEventListener('close', () => {
    syncExpanded(false);
  });

  // Keyboard navigation across emoji choices inside the picker.
  body.addEventListener('keydown', event => {
    const idx = choiceButtons.indexOf(document.activeElement);
    if (idx === -1) return;
    let next = -1;
    if (event.key === 'ArrowRight') next = (idx + 1) % choiceButtons.length;
    else if (event.key === 'ArrowLeft') next = (idx - 1 + choiceButtons.length) % choiceButtons.length;
    else if (event.key === 'ArrowDown') next = Math.min(choiceButtons.length - 1, idx + 6);
    else if (event.key === 'ArrowUp') next = Math.max(0, idx - 6);
    else if (event.key === 'Home') next = 0;
    else if (event.key === 'End') next = choiceButtons.length - 1;
    if (next !== -1) {
      event.preventDefault();
      choiceButtons[idx].tabIndex = -1;
      choiceButtons[next].tabIndex = 0;
      choiceButtons[next].focus();
    }
  });

  window.addEventListener('dsv:languagechange', () => {
    title.textContent = t('Выбери эмодзи профиля', 'Choose profile emoji');
    closeTop.setAttribute('aria-label', t('Закрыть выбор эмодзи', 'Close emoji picker'));
    for (const [heading,ru,en] of groupHeaders) heading.textContent = t(ru,en);
    for (const btn of choiceButtons) btn.setAttribute('aria-label', t('Эмодзи ', 'Emoji ') + btn.value);
    if (inlineTrigger) inlineTrigger.textContent = t('Выбрать эмодзи','Choose emoji');
    doneBtn.textContent = t('Готово','Done');
    render();
  });
  nickname?.addEventListener('input', render);
  render();

  render.open = open;
  render.close = close;
  render.dialog = dialog;
  return render;
}
