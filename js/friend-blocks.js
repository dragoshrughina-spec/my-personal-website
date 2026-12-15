import { socialText as t } from './social-locale.js';

// No independent SDK or identity cache. Every operation goes through the controller's
// authenticated facade. Dialog tickets also protect against closing and reopening.
export function connectFriendBlocks({ doc, available, call, authFailure, changed, isId }) {
  const byId = id => doc.getElementById(id);
  const open = byId('friendBlocksOpen');
  const dialog = byId('friendBlocksDialog');
  const block = byId('profileBlockButton');
  if (!open || !dialog || !block) return null;
  const list = byId('friendBlocksList');
  const status = byId('friendBlocksStatus');
  const report = byId('friendBlocksResult');
  const profileStatus = byId('profileDialogStatus');
  const more = byId('friendBlocksMore');
  const blockText = t('Заблокировать','Block');
  const unblockText = t('Разблокировать','Unblock');
  const failure = t('Нет подтверждения от сервера. Обнови список блокировок.',
    'No confirmation from the server. Refresh the blocked list.');
  const notice = t('Блокировка скроет вас друг от друга в Друзьях и приостановит заявки и игры. Чаты останутся прежними.',
    'Blocking hides both profiles from each other in Friends and pauses requests and games. Chats are unchanged.');
  const restore = t('После снятия блокировки прежние связи и действующие приглашения могут снова появиться.',
    'Unblocking may restore past connections and invitations that are still valid.');
  let session = 0, reads = 0, current = null, cursor = null, armed = null, writing = false;
  open.textContent = byId('friendBlocksTitle').textContent = t('Блокировки','Blocked users');
  byId('friendBlocksHint').textContent = t('Имена указаны на момент блокировки. ','Names shown as of the block date. ') + restore;
  byId('friendBlocksClose').textContent = t('Закрыть','Close');
  more.textContent = t('Ещё','More');

  function disarm() {
    if (armed) armed.button.textContent = armed.label;
    armed = null;
  }
  function clearList() {
    reads++;
    disarm();
    cursor = null;
    list.replaceChildren();
    more.hidden = true;
    status.textContent = '';
  }
  function profile(user) {
    disarm();
    current = user;
    block.textContent = blockText;
    block.hidden = !user || !available() || !isId(user.userId);
    block.disabled = writing;
  }
  function reset() {
    session++;
    writing = false;
    list.inert = false;
    if (dialog.open) dialog.close();
    clearList();
    profile(null);
    open.hidden = true;
    report.textContent = '';
  }
  function showError(error, output) {
    if (!authFailure(error)) {
      output.textContent = error?.code === 'NOT_FOUND'
        ? t('Контакт недоступен. Обнови список.', 'Contact unavailable. Refresh the list.') : failure;
    }
  }
  async function change(button, id, adding) {
    if (!available() || writing || !isId(id) || !button.isConnected || button.hidden) return;
    const output = adding ? profileStatus : status;
    if (armed?.button !== button || armed.id !== id) {
      disarm();
      armed = { button, id, label:button.textContent };
      button.textContent = adding ? t('Подтвердить блокировку','Confirm block') : t('Подтвердить снятие','Confirm unblock');
      output.textContent = adding ? notice : restore;
      return;
    }
    disarm();
    const generation = session;
    writing = true;
    block.disabled = more.disabled = list.inert = true;
    output.textContent = t('Сохраняем…','Saving…');
    const origin = current;
    try {
      const data = await call(adding ? 'blockUser' : 'unblockUser',id);
      if (session !== generation || !available()) return;
      if (data?.userId !== id || data?.status !== (adding ? 'blocked' : 'unblocked')) throw Error();
      // Clear prior lists and any older requests before announcing a confirmed change.
      changed();
      report.textContent = adding ? t('Контакт заблокирован.','Contact blocked.')
        : t('Твоя блокировка снята.','Your block was lifted.');
      open.focus();
    } catch (error) {
      if (session === generation) showError(error, (adding ? origin === current && current : dialog.open) ? output : report);
    } finally {
      if (session === generation) {
        writing = false;
        block.disabled = more.disabled = list.inert = false;
      }
    }
  }

  function row(item) {
    if (!isId(item?.userId) || !Number.isFinite(Date.parse(item.blockedAt))) throw Error();
    const li = doc.createElement('li');
    const label = doc.createElement('span');
    const name = item.username ? '@' + item.username : t('Скрытый профиль','Hidden profile');
    label.textContent = name + ' · ' + new Date(item.blockedAt).toLocaleDateString(t('ru','en'));
    const button = doc.createElement('button');
    button.className = 'again friends-btn-secondary friends-btn-sm';
    button.type = 'button';
    button.textContent = unblockText;
    button.onclick = () => void change(button,item.userId,false);
    li.append(label,button);
    return li;
  }

  async function load(after) {
    if (!dialog.open || !available() || writing) return;
    const ticket = ++reads;
    more.disabled = true;
    list.inert = true;
    status.textContent = t('Загружаем…','Loading…');
    try {
      const data = await call('listBlockedUsers',after);
      if (ticket !== reads || !dialog.open || !available()) return;
      if (!Array.isArray(data?.items) || (data.next !== null && !isId(data.next))) throw Error();
      list.append(...data.items.map(row));
      cursor = data.next;
      more.hidden = !cursor;
      status.textContent = list.childElementCount ? '' : t('Блокировок нет.','No blocked users.');
    } catch (error) {
      if (ticket === reads && dialog.open) showError(error,status);
    } finally {
      if (ticket === reads) more.disabled = list.inert = false;
    }
  }
  open.onclick = () => {
    if (!available() || writing || dialog.open) return;
    clearList();
    report.textContent = '';
    dialog.showModal();
    void load();
  };
  block.onclick = () => {
    if (current && byId('friendProfileDialog').open) void change(block,current.userId,true);
  };
  more.onclick = () => { if (cursor && !more.disabled) void load(cursor); };
  byId('friendBlocksClose').onclick = () => { dialog.close(); clearList(); };
  dialog.addEventListener('close', () => { if (!dialog.open) clearList(); });
  return { reset, profile, enable(on) { open.hidden = !on || !available(); } };
}
