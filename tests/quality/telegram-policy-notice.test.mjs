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
    noPhone:/Обычная привязка и замена Telegram не запрашивают номер телефона/,
    separate:/Уже после привязки можно самостоятельно выбрать отдельное подтверждение номера/,
    notAgreement:/Принятие условий сайта, чтение этой политики и обычная привязка не означают согласия/,
    consent:/отдельного разрешения в Telegram/,
    noPenalty:/без номера доступны те же игры и запись в «Мой чатик»/,
    mask:/только последние четыре цифры в маске, факт и время подтверждения/,
    raw:/Полный номер и токены Telegram сайт не сохраняет/,
    decline:/Если номер не подтверждён или не передан, маска не сохраняется/,
    revoke:/заменой привязки без телефона либо снятием привязки/,
    term:/Подтверждение телефона не является требованием регистрации, привязки или доступа/,
  },
  en: {
    basics:/unique account identifier, numeric ID, name, @username and profile photo URL/,
    stored:/stores only the link identifier, numeric ID and @username when available, and link date and time/,
    noNamePhoto:/Telegram name and photo are not stored/,
    private:/does not become part of the public website profile/,
    noPhone:/Ordinary Telegram linking and replacement do not request a phone number/,
    separate:/Once linked, you can independently choose a separate phone verification action/,
    notAgreement:/Accepting the site terms, reading this notice and ordinary linking do not mean consenting/,
    consent:/separate permission in Telegram/,
    noPenalty:/the same games and public chat writing remain available without a number/,
    mask:/only a mask showing the last four digits, the verification status and time/,
    raw:/does not retain the full number or Telegram tokens/,
    decline:/If the number is not verified or shared, no mask is stored/,
    revoke:/replacing the link without sharing a phone number or by unlinking/,
    term:/Phone verification is not a registration, linking or access requirement/,
  },
  ro: {
    basics:/identificatorul unic al contului, ID-ul numeric, numele, @username și adresa fotografiei de profil/,
    stored:/păstrează doar identificatorul legăturii, ID-ul numeric și @username dacă sunt disponibile, data și ora conectării/,
    noNamePhoto:/Numele și fotografia din Telegram nu sunt păstrate/,
    private:/nu devin parte din profilul public/,
    noPhone:/Conectarea obișnuită și înlocuirea legăturii Telegram nu solicită numărul de telefon/,
    separate:/După conectare, poți alege din proprie inițiativă o acțiune separată/,
    notAgreement:/Acceptarea condițiilor, citirea acestei politici și conectarea obișnuită nu înseamnă consimțământ/,
    consent:/permisiunea separată acordată în Telegram/,
    noPenalty:/aceleași jocuri și mesaje în chatul public rămân disponibile fără număr/,
    mask:/doar o mască cu ultimele patru cifre, starea și momentul verificării/,
    raw:/Site-ul nu păstrează numărul complet sau tokenurile Telegram/,
    decline:/Dacă numărul nu este verificat sau transmis, masca nu se păstrează/,
    revoke:/înlocuirea reușită a legăturii fără transmiterea numărului ori prin deconectarea/,
    term:/Verificarea numărului nu este o condiție pentru înregistrare, conectare sau acces/,
  },
};
for(const [lang,checks] of Object.entries(content)){
  test(lang+' legal notice distinguishes provider fields, private stored link and later optional phone consent',()=>{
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
    assert(!html.includes('support@dragosvsegda.online'),'unconfirmed contact must not be invented');
    assert(!/<(?:input|form)\b/i.test(html),'legal notice is not a consent submission');
  });
}
test('draft does not approve or activate the policy or replace provider consent',()=>{
  const migration=load('supabase/migrations/20261224135200_community_policy_gate.sql');
  assert.match(migration,/enabled boolean not null default false/i);
  assert(migration.includes("values('"+version+"')"));
  assert(load('js/policy-state.js').includes(version));
  const doc=load('docs/RELEASE-PRIVACY-42.md');
  assert(doc.includes('неактивному, неутверждённому черновику'));
  assert(doc.includes('Не активировать шлюз'));
  assert(doc.includes('ст. 6(1)(a)'));
  assert(doc.includes('phone_consent_at'));
  assert(doc.includes('Срок')||doc.includes('срок'));
  assert(doc.includes('международную передачу'));
  assert(doc.includes('возраст'));
});
