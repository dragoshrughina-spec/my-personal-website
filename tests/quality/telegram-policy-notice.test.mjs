import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
const load=p=>readFileSync(new URL('../../'+p,import.meta.url),'utf8');
const version='dsv-policy-2026-12-24.1';

const content={
  ru: {
    basics:/уникальный идентификатор аккаунта, числовой ID, имя, @username и ссылку на фото профиля/,
    stored:/сохраняет только идентификатор привязки, числовой ID и @username при наличии, дату и время привязки/,
    noNamePhoto:/Имя и фото из Telegram не сохраняются/,
    private:/не становятся частью публичного профиля/,
    noPhone:/При привязке или замене Telegram сайт не запрашивает номер телефона/,
    admin:/Только специально уполномоченный администратор может проверить числовой Telegram ID и @username/,
    noStorage:/не использует и не сохраняет номер, его маску либо сведения о подтверждении номера через Telegram/,
    noPenalty:/Номер не требуется для регистрации, игр или записи в «Мой чатик»/,
    unlink:/Отвязать Telegram можно в настройках аккаунта/,
    term:/Сайт не запрашивает номер телефона через Telegram; он не требуется для регистрации, привязки или доступа/,
  },
  en: {
    basics:/unique account identifier, numeric ID, name, @username and profile photo URL/,
    stored:/stores only the link identifier, numeric ID and @username when available, and link date and time/,
    noNamePhoto:/Telegram name and photo are not stored/,
    private:/does not become part of the public website profile/,
    noPhone:/Linking or replacing a Telegram account does not request a phone number/,
    admin:/Only a specifically authorized administrator may check the numeric Telegram ID and @username/,
    noStorage:/does not use or store a phone number, a phone mask or phone verification details through Telegram/,
    noPenalty:/No phone number is required for registration, games or public chat writing/,
    unlink:/You can unlink Telegram in account settings/,
    term:/The site does not request a phone number through Telegram; no number is required for registration, linking or access/,
  },
  ro: {
    basics:/identificatorul unic al contului, ID-ul numeric, numele, @username și adresa fotografiei de profil/,
    stored:/păstrează doar identificatorul legăturii, ID-ul numeric și @username dacă sunt disponibile, data și ora conectării/,
    noNamePhoto:/Numele și fotografia din Telegram nu sunt păstrate/,
    private:/nu devin parte din profilul public/,
    noPhone:/Conectarea sau înlocuirea legăturii Telegram nu solicită numărul de telefon/,
    admin:/Doar un administrator autorizat în mod special poate verifica ID-ul numeric Telegram și @username/,
    noStorage:/nu folosește și nu păstrează numărul, masca acestuia sau datele de verificare a numărului prin Telegram/,
    noPenalty:/Numărul nu este necesar pentru înregistrare, jocuri sau mesaje în chatul public/,
    unlink:/Poți deconecta Telegram din setările contului/,
    term:/Site-ul nu solicită numărul de telefon prin Telegram; acesta nu este necesar pentru înregistrare, conectare sau acces/,
  },
};
for(const [lang,checks] of Object.entries(content)){
  test(lang+' legal notice distinguishes provider fields, private stored link and no Telegram phone collection',()=>{
    const html=load('legal/'+lang+'.html');
    assert(html.includes('lang="'+lang+'"'));
    assert(html.includes(version));assert(html.includes('class="legal-draft"'));
    const privacy=html.match(/<section id="privacy"[\s\S]*?<\/section>/)?.[0];
    const terms=html.match(/<section id="terms"[\s\S]*?<\/section>/)?.[0];
    assert(privacy&&terms);
    for(const id of ['telegram-privacy','telegram-phone','telegram-terms']){
      assert.equal(html.split('id="'+id+'"').length,2,id+' should be unique');
    }
    assert(privacy.includes('id="telegram-privacy"')&&privacy.includes('id="telegram-phone"'));
    assert(terms.includes('id="telegram-terms"')&&terms.includes('href="#telegram-privacy"'));
    for(const [name,phrase] of Object.entries(checks)){
      assert.match(name==='term'?terms:privacy,phrase,lang+': '+name);
    }
    assert(!/после привязки можно самостоятельно выбрать|separate phone verification action|poți alege din proprie inițiativă o acțiune separată/i.test(html),'no obsolete optional phone workflow');
    assert(!html.includes('support@dragosvsegda.online'),'unconfirmed contact must not be invented');
    assert(!/<(?:input|form)\b/i.test(html),'legal notice is not a consent submission');
  });
}
test('draft does not approve or activate the policy or permit phone collection',()=>{
  const migration=load('supabase/migrations/20261224135200_community_policy_gate.sql');
  assert.match(migration,/enabled boolean not null default false/i);
  assert(migration.includes("values('"+version+"')"));
  assert(load('js/policy-state.js').includes(version));
  const doc=load('docs/RELEASE-PRIVACY-42.md');
  assert(doc.includes('неактивному, неутверждённому черновику'));
  assert(doc.includes('Не активировать шлюз'));
  assert(doc.includes('ст. 5–6 Закона 195/2024'));
  assert(doc.includes('ст. 7 требует'));
  assert(doc.includes('phoneConsent:true'));
  assert(doc.includes('не запрашивается и данные номера не используются'));
  assert(doc.includes('Срок')||doc.includes('срок'));
  assert.match(doc,/международн[а-я]+\s+передач/);
  assert(doc.includes('возраст'));
});

test('account and game access hints say the phone is not requested, not optional',()=>{
  const account=load('js/account-policy.js'),game=load('js/policy-game-entry.js');
  for(const text of ['Номер телефона не запрашивается.','No phone number is requested.','Numărul de telefon nu este solicitat.'])assert(account.includes(text));
  for(const text of ['Номер телефона не запрашивается.','No phone number is requested.'])assert(game.includes(text));
  assert(!/Номер телефона необязателен|Phone number is optional|Numărul de telefon este opțional/.test(account+game));
});
