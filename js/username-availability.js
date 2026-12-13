export const normalizeUsername = value => value.trim().toLowerCase();

export function usernameProblem(value) {
  if (!/^[a-z0-9_]{3,24}$/.test(value)) return 'Для @username нужны 3–24 латинские буквы, цифры или подчёркивания.';
  if (value === 'dragos') return 'Это имя пользователя зарезервировано.';
}

export function createUsernameCheck(check, show, delay = 600) {
  let timer;
  let revision = 0;
  function reset() {
    clearTimeout(timer);
    revision++;
    show('', '');
  }
  return {
    reset,
    input(value, current) {
      reset();
      const name = normalizeUsername(value);
      if (!name) return;
      const problem = usernameProblem(name);
      if (problem) return show('taken', problem);
      if (name === normalizeUsername(current)) return show('available', '✓ Твоё текущее имя');
      show('', 'Проверяем имя…');
      const request = revision;
      timer = setTimeout(async () => {
        try {
          const { data, error } = await check(name);
          if (request !== revision) return;
          if (error || typeof data !== 'boolean') throw new Error();
          if (data) show('available', '✓ Имя свободно');
          else show('taken', '✕ Имя уже занято');
        } catch {
          if (request === revision) show('', 'Не удалось проверить имя. Оно будет проверено при сохранении.');
        }
      }, delay);
    }
  };
}
