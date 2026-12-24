// Local-only display. Empty, invalid or incorrectly zoned dates never show a countdown.
const ZONE = 'Europe/Chisinau';
const root = document.querySelector('[data-release-at]');

function plannedInstant(value) {
  const match = /^(\d{4}-\d{2}-\d{2})T(\d{2}:\d{2})(?::(\d{2}))?([+-]\d{2}:\d{2})$/.exec(value);
  if (!match) return null;
  const instant = Date.parse(value);
  if (!Number.isFinite(instant)) return null;
  // Comparing civil time in the named zone also rejects normalized invalid dates, gaps
  // and a summer/winter offset that would announce the wrong local hour.
  const parts = Object.fromEntries(new Intl.DateTimeFormat('en-GB', {
    timeZone: ZONE, year: 'numeric', month: '2-digit', day: '2-digit',
    hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23'
  }).formatToParts(instant).map(({type, value}) => [type, value]));
  const day = [parts.year, parts.month, parts.day].join('-');
  const wall = [parts.hour, parts.minute, parts.second].join(':');
  return day === match[1] && wall === match[2] + ':' + (match[3] || '00') ? instant : null;
}

function mount(box) {
  const instant = plannedInstant(box.dataset.releaseAt);
  if (instant === null) return;
  const label = box.querySelector('[data-release-label]');
  const clock = box.querySelector('[data-release-clock]');
  const date = box.querySelector('[data-release-date]');
  date.dateTime = box.dataset.releaseAt;
  let timeout, lastLang, lastDone;
  function update() {
    clearTimeout(timeout);
    const en = /^en(?:-|$)/i.test(document.documentElement.lang);
    const ms = instant - Date.now();
    const done = ms <= 0;
    if (en !== lastLang || done !== lastDone) {
      label.textContent = done
        ? (en ? '4.2 countdown finished' : 'Отсчёт до 4.2 завершён')
        : (en ? 'Until update 4.2' : 'До обновления 4.2');
      const formatted = new Intl.DateTimeFormat(en ? 'en-GB' : 'ru-RU', {
        timeZone: ZONE, day: 'numeric', month: 'long', year: 'numeric',
        hour: '2-digit', minute: '2-digit', hourCycle: 'h23'
      }).format(instant);
      date.textContent = formatted + (en ? ' · Chișinău time' : ' · по Кишинёву');
      box.setAttribute('aria-label', label.textContent);
      clock.hidden = done;
      lastLang = en;
      lastDone = done;
    }
    if (!done) {
      const secs = Math.ceil(ms / 1000);
      const days = Math.floor(secs / 86400);
      const hms = [Math.floor(secs / 3600) % 24, Math.floor(secs / 60) % 60, secs % 60]
        .map(number => String(number).padStart(2, '0')).join(':');
      clock.textContent = (days ? days + (en ? 'd ' : ' дн. ') : '') + hms;
      if (!document.hidden) timeout = setTimeout(update, ms % 1000 || 1000);
    } else {
      clock.textContent = '';
    }
    box.hidden = false;
  }
  update();
  new MutationObserver(update).observe(document.documentElement, {attributes:true, attributeFilter:['lang']});
  document.addEventListener('visibilitychange', update);
  window.addEventListener('pageshow', update);
}
if (root) mount(root);
