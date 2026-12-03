import { createClient } from 'https://esm.sh/@supabase/supabase-js@2';
import { supabasePublishableKey } from './account-config.js';

const url = 'https://iekbkygmbhaogjlewnfk.supabase.co';
const returnTo = 'https://dragosvsegda.online/account.html';
const client = createClient(url, supabasePublishableKey, {
  auth: { flowType: 'pkce', detectSessionInUrl: true }
});
const { auth } = client;
const status = document.getElementById('accountStatus');
const access = document.getElementById('accountAccess');
const signIn = document.getElementById('googleSignIn');
const signOut = document.getElementById('accountSignOut');
const params = new URL(location.href).searchParams;
const callbackFailed = params.has('error') || params.has('error_description');

let accessRequest = 0;

async function showAccess(request) {
  try {
    const { data, error } = await client.rpc('community_account_can_participate');
    if (request !== accessRequest) return;
    if (error) throw error;
    access.textContent = data
      ? 'Аккаунт подтверждён.'
      : 'Для участия в чатах потребуется подтверждение номера. Отправка кодов пока недоступна.';
  } catch {
    if (request === accessRequest) access.textContent = 'Не удалось проверить статус аккаунта.';
  }
}

auth.onAuthStateChange((_event, session) => {
  const request = ++accessRequest;
  access.hidden = !session;
  access.textContent = '';
  signIn.hidden = Boolean(session);
  signOut.hidden = !session;
  status.textContent = session
    ? 'Вход выполнен. ' + (session.user.email || '')
    : callbackFailed ? 'Не удалось завершить вход через Google. Попробуй ещё раз.' : '';
  if (session) setTimeout(() => showAccess(request), 0);
});

signIn.onclick = async () => {
  signIn.disabled = true;
  try {
    const { error } = await auth.signInWithOAuth({
      provider: 'google', options: { redirectTo: returnTo }
    });
    if (error) throw error;
  } catch {
    status.textContent = 'Не удалось начать вход через Google.';
    signIn.disabled = false;
  }
};

signOut.onclick = async () => {
  signOut.disabled = true;
  try {
    const { error } = await auth.signOut({ scope: 'local' });
    if (error) throw error;
  } catch {
    status.textContent = 'Не удалось выйти. Попробуй ещё раз.';
  } finally {
    signOut.disabled = false;
  }
};
