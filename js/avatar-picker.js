const categories = [
  ["Животные", "🐾 😺 🐶 🦊 🐺 🐻 🐼 🐸 🦉 🐧 🐰 🐯 🦁 🐨 🐹 🦝 🐙 🦋"],
  ["Мистика", "👻 💀 👽 🤖 👾 😈 🎃 🐉 🦄 🧙 🧛 🧟"],
  ["Природа и космос", "🌙 ⭐ ☀️ 🌍 🪐 ☄️ 🔥 ⚡ ❄️ 🌈 🍀 🌸"],
  ["Игры и увлечения", "🎮 🎸 🎵 🎧 🎲 🎯 ♟️ 🏆 🚀 💎 🍕 🍓"],
  ["Эмоции", "😎 😇 😂 🥶 🥸 🤡 🗿 😴 🤔 🥰 🤠 😏"],
];

const avatars = new Set(categories.flatMap(([, emoji]) => emoji.split(' ')));
export const isProfileAvatar = value => avatars.has(value);

export function connectAvatarPicker(nickname, avatar) {
  const options = document.getElementById('avatarOptions');
  const preview = document.getElementById('avatarPreview');

  function render() {
    preview.textContent = avatar.value + ' ' + (nickname.value.trim() || 'Твой никнейм');
    for (const choice of options.querySelectorAll('button')) {
      choice.setAttribute('aria-pressed', String(choice.value === avatar.value));
    }
  }

  for (const [title, emoji] of categories) {
    const group = document.createElement('section');
    const heading = document.createElement('h3');
    heading.textContent = title;
    const grid = document.createElement('div');
    grid.className = 'avatar-grid';
    for (const value of emoji.split(' ')) {
      const choice = document.createElement('button');
      choice.type = 'button';
      choice.value = choice.textContent = value;
      choice.onclick = () => { avatar.value = value; render(); };
      grid.append(choice);
    }
    group.append(heading, grid);
    options.append(group);
  }
  nickname.addEventListener('input', render);
  render();
  return render;
}
