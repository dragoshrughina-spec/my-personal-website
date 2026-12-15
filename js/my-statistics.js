import { client } from './community-session.js';
import { friendsRpc, observeFriendsAuth } from './friend-session.js';
import { clearRecord, showRecord } from './friend-record.js';
import { socialText as t } from './social-locale.js';

const panel = document.getElementById('mineStats');
const line = panel.querySelector('p');
const matches = document.getElementById('mineMatches');
let version = 0;
if (client) observeFriendsAuth(client, (event,session) => {
  const current = ++version;
  panel.hidden = !session?.user?.id || event === 'SIGNED_OUT';
  line.textContent = '';
  clearRecord(matches);
  if (panel.hidden) return;
  line.textContent = t('Загрузка…','Loading…');
  setTimeout(async () => {
    if (current !== version) return;
    void showRecord(matches, () => friendsRpc(client, 'friend_match_record', {}), true);
    try {
      const {data,error} = await friendsRpc(client, 'button_stats', {});
      if (current !== version) return;
      if (error || !data) throw Error('Unavailable');
      line.textContent = t('Нажатия: ','Clicks: ') + data.mine + t(' · Место: ',' · Rank: ') + (data.place ?? '—');
    } catch {
      if (current === version) line.textContent = t('Не удалось загрузить статистику.', 'Statistics unavailable.');
    }
  }, 0);
});
