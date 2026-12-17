import { socialText as t } from './social-locale.js';
import { palette } from './pixel-palette.js';

const element = (tag, text) => {
  const node = document.createElement(tag);
  if (text != null) node.textContent = text;
  return node;
};
function button(text, handler) {
  const node = element('button', text);
  node.type = 'button';
  node.className = 'again';
  node.onclick = handler;
  return node;
}
function label(text, input) {
  const node = element('label', text);
  node.append(input);
  return node;
}
const states = {
  active:t('Идёт игра','Active'), paused:t('Пауза','Paused'),
  finished:t('Завершено','Finished'), archived:t('Архив','Archived')
};
const actions = {
  pause:t('Приостановить','Pause'), resume:t('Возобновить','Resume'),
  finish:t('Завершить','Finish'), archive:t('Сохранить в архив','Archive')
};

export function mountPixelAdmin(root, {current,request,board}) {
  const status = element('p');
  status.setAttribute('role','status');
  const controls = element('fieldset');
  const picker = element('select');
  const description = element('p');
  const toolbar = element('div');
  const preview = element('div');
  const history = element('div');
  const refresh = button(t('Обновить','Refresh'),()=>run(()=>load(picker.value)));
  const create = element('details');
  const form = eventEditor(create);
  controls.append(label(t('Событие','Event'),picker),refresh,description,toolbar,preview,history,create);
  root.replaceChildren(status,controls);
  let events = [];

  async function run(task) {
    if (!current() || controls.disabled) return;
    controls.disabled = true;
    status.textContent = t('Загрузка…','Loading…');
    try {
      await task();
      if (current()) status.textContent = '';
    } catch {
      if (current()) status.textContent = t('Не удалось подтвердить результат. Обнови список перед повтором.',
        'Result unconfirmed. Refresh the list before retrying.');
    } finally {
      if (current()) controls.disabled = false;
    }
  }

  async function load(preferred) {
    const list = await request('list',{});
    if (!current()) return;
    events = list;
    picker.replaceChildren(...events.map(event=>new Option(event.title+' · '+states[event.status],event.eventId)));
    if (events.some(e=>e.eventId===preferred)) picker.value = preferred;
    picker.disabled = !events.length;
    create.hidden = events.some(event=>['active','paused'].includes(event.status));
    show();
  }

  function show() {
    const event = events.find(e=>e.eventId===picker.value);
    toolbar.replaceChildren();
    preview.replaceChildren();
    history.replaceChildren();
    if (!event) {
      description.textContent = t('Событий пока нет.','No events yet.');
      return;
    }
    const {eventId,size,title,palette:colors,cooldown,status:phase} = event;
    description.textContent = [size+'×'+size,colors.length+t(' цветов',' colors'),cooldown+t(' сек.',' s'),
      new Date(event.createdAt).toLocaleString()].join(' · ');
    if (phase==='active' || phase==='paused') {
      const delay=element('input');
      delay.name='runtimeCooldown';
      delay.type='number'; delay.min='1'; delay.max='86400'; delay.step='1'; delay.required=true;
      delay.value=String(cooldown);
      const save=button(t('Изменить интервал','Change interval'),()=>{
        if (!current() || !delay.reportValidity()) return;
        const seconds=delay.valueAsNumber;
        if (seconds===cooldown || !confirm(t('Новый интервал от последнего хода каждого игрока: ',
          'New interval from each player’s last move: ')+seconds+t(' с?',' s?'))) return;
        run(async()=>{
          await request('cooldown',{eventId,cooldown:seconds,confirm:true});
          if (current()) await load(eventId);
        });
      });
      toolbar.append(label(t('Секунд между ходами (1–86400)','Seconds between moves (1–86400)'),delay),save);
    }
    const transitions = {active:['pause','finish'],paused:['resume','finish'],finished:['archive'],archived:[]};
    for (const op of transitions[phase]) {
      toolbar.append(button(actions[op],()=>{
        const prompt = actions[op]+' «'+title+'»?';
        const warning = op==='finish' ? t(' Рисование завершится навсегда.',' Painting will stop permanently.')
          : op==='archive' ? t(' Архив нельзя изменить.',' The archive cannot be edited.') : '';
        if (confirm(prompt+warning)) run(async()=>{
          await request(op,{eventId,confirm:true});
          if (current()) await load(eventId);
        });
      }));
    }
    toolbar.append(button(t('Показать поле','View board'),()=>run(async()=>{
      const {data,error} = await board(eventId);
      if (!current()) return;
      if (error || data?.eventId!==eventId) throw Error('Board unavailable');
      const canvas = element('canvas');
      canvas.setAttribute('role','img');
      canvas.setAttribute('aria-label',title+' · '+size+'×'+size);
      canvas.width = canvas.height = size;
      const context = canvas.getContext('2d');
      for (const [x,y,color] of data.cells) {
        if (color<0) continue;
        context.fillStyle = colors[color];
        context.fillRect(x,y,1,1);
      }
      preview.replaceChildren(canvas);
    })));
    toolbar.append(button(t('История','History'),()=>run(()=>showHistory(event))));
  }

  async function showHistory(event,before) {
    const {eventId,status:phase} = event;
    const rows = await request('history',before ? {eventId,before} : {eventId});
    if (!current()) return;
    const list = element('ol');
    const undo = button(t('Отменить выбранные ходы','Undo selected moves'),()=>{
      const revisions = Array.from(list.querySelectorAll('input:checked'),node=>Number(node.value));
      if (!revisions.length || revisions.length>20) return;
      if (!confirm(t('Отменить ходы','Undo moves')+' '+revisions.map(r=>'#'+r).join(', ')+'?')) return;
      run(async()=>{
        await request('undo',{eventId,revisions,confirm:true});
        if (current()) await showHistory(event,before);
      });
    });
    undo.disabled = true;
    for (const move of rows) {
      const li = element('li');
      const color = event.palette[move.color];
      const text = ['#'+move.revision,new Date(move.at).toLocaleString(),
        move.username ? '@'+move.username : '—','('+move.x+', '+move.y+')',color].join(' · ');
      if (phase==='archived' || move.undone) {
        li.textContent = text+(move.undone ? t(' · отменён',' · undone') : '');
      } else {
        const pick = element('input');
        pick.type = 'checkbox';
        pick.value = move.revision;
        pick.onchange = ()=>{
          const count = list.querySelectorAll('input:checked').length;
          undo.disabled = !count || count>20;
        };
        li.append(label(text,pick));
      }
      list.append(li);
    }
    history.replaceChildren(element('h3',t('История ходов','Move history')),list);
    if (!rows.length) history.append(element('p',t('Нет ходов.','No moves.')));
    if (rows.length && phase!=='archived') {
      history.append(element('p',t('За один раз можно отменить до 20 ходов.','Undo up to 20 moves at a time.')),undo);
    }
    if (before) history.append(button(t('К последним','Latest'),()=>run(()=>showHistory(event))));
    if (rows.length===50) history.append(button(t('Раньше','Older'),()=>run(()=>showHistory(event,rows.at(-1).revision))));
  }

  picker.onchange = show;
  form.onsubmit = e=>{
    e.preventDefault();
    const title = form.elements.title.value.trim();
    const colors = form.elements.palette.value.toUpperCase().trim().split(/[\s,]+/);
    if (!title || colors.length<2 || colors.length>64 || colors.some(c=>!/^#[A-F0-9]{6}$/.test(c)) ||
        new Set(colors).size!==colors.length) {
      status.textContent = t('Укажи название и от 2 до 64 разных цветов #RRGGBB.',
        'Enter a title and 2–64 distinct #RRGGBB colors.');
      return;
    }
    const size = Number(form.elements.size.value);
    const cooldown = Number(form.elements.cooldown.value);
    if (!confirm(t('Начать событие','Start event')+' «'+title+'» '+size+'×'+size+'?')) return;
    run(async()=>{
      const created = await request('create',{title,size,cooldown,palette:colors});
      if (!current()) return;
      form.reset();
      create.open = false;
      await load(created.eventId);
    });
  };
  run(()=>load());
}

function eventEditor(container) {
  const form = element('form');
  const title = element('input');
  title.name = 'title';
  title.maxLength = 60;
  title.required = true;
  const size = element('select');
  size.name = 'size';
  for (const n of [50,100,200]) size.append(new Option(n+'×'+n,n,n===100,n===100));
  const cooldown = element('input');
  cooldown.name = 'cooldown';
  cooldown.type = 'number';
  cooldown.min = 1;
  cooldown.max = 86400;
  cooldown.defaultValue = '60';
  cooldown.required = true;
  const colors = element('textarea');
  colors.name = 'palette';
  colors.rows = 5;
  colors.defaultValue = palette.join(' ');
  colors.required = true;
  const submit = element('button',t('Создать событие','Create event'));
  submit.className = 'again';
  form.append(label(t('Название','Title'),title),label(t('Размер поля','Board size'),size),
    label(t('Задержка в секундах','Cooldown in seconds'),cooldown),
    label(t('Палитра — 2–64 цвета #RRGGBB через пробел','Palette — 2–64 space-separated #RRGGBB colors'),colors),
    element('p',t('Размер и палитра задаются при создании. Интервал можно менять во время игры.',
      'Size and palette are fixed. The interval can change during play.')),submit);
  container.append(element('summary',t('Новое событие','New event')),form);
  return form;
}
