# DRAGOSVSEGDA — Telegram link MVP (закрытая ветка 4.2.17)

**Статус:** тестовый кандидат 4.2.17, не опубликован, миграции не применялись к Preview/production. Это привязка к существующей подтверждённой сессии Supabase, а не новый вход или доступ бота к переписке. По последнему решению владельца привязка Telegram нужна для игр и записи в публичный «Мой чатик» после отдельной активации серверного gate и принятия условий. Обычный вход, чтение гостем, профиль, Friends без игр и права Legends сохраняются. Телефон **не запрашивается, не проверяется и не хранится через Telegram**. Новый UI/Edge и schema guard должны пройти отдельную приёмку; сведения о первоначальных тестах ниже исторические, не подтверждение нового релиза.

## Протокол и настройки

Официальные документы проверены 24.12.2026: [Telegram Login OIDC](https://core.telegram.org/bots/telegram-login), [discovery JSON](https://oauth.telegram.org/.well-known/openid-configuration), [Supabase Edge Auth](https://supabase.com/docs/guides/functions/auth).

* Используется Authorization Code Flow + PKCE S256, не устаревший Telegram Login Widget. Только фиксированные Telegram endpoints, обязательный state (в БД хранится его SHA-256, входная строка криптографически случайная), nonce и пятиминутный one-use ticket, привязанный к текущей Supabase identity. Сервер обменивает code через Basic Auth. `jose` проверяет RS256 с ключом Telegram, issuer, audience, expiry, iat, sub, nonce. Сервер отклоняет токен без nonce либо с неправильной audience/issuer/expiry; ID token не принимается из браузера. Discovery не перечисляет nonce среди claims, хотя Telegram документирует nonce в Login SDK. **Реальный OIDC возврат с nonce должен быть подтверждён тестовым ботом до включения функции**; если провайдер не возвращает nonce, не отключать проверку.
* Бот и Client ID/Secret не создавались. В будущем владелец регистрирует точный origin и redirect URI в @BotFather Login Widget → Allowed URLs. Настраивает Edge server-only env:
  - `TELEGRAM_WEB_ORIGIN`: одно точное HTTPS origin приложения, например `https://dragosvsegda.online`; для Preview отдельный HTTPS origin;
  - `TELEGRAM_REDIRECT_URI`: строго `<TELEGRAM_WEB_ORIGIN>/account.html?telegram=callback`;
  - `TELEGRAM_CLIENT_ID`, `TELEGRAM_CLIENT_SECRET`: из настроек бота, **никогда в JS/UI/git/логах**;
  - `TELEGRAM_LINK_ENABLED=1`: только после миграции в отдельном Preview и реальной приёмки; по умолчанию выключено. При выключении старт/завершение недоступны, но self status/unlink продолжают работать при настроенном origin.
  - `TELEGRAM_ADMIN_FIREBASE_PROJECT`, `TELEGRAM_ADMIN_FIREBASE_UID`: необязательная, отдельная owner-only конфигурация **того же окружения**. Если не задано, Firebase owner не распознаётся; не подставлять production project в Preview.
* В функции `telegram-link` `verify_jwt=false` нужен из-за двух проверяемых issuer для admin-status: Supabase существующего пользователя и Firebase существующего владельца. Все операции требуют bearer и собственную серверную проверку. Обычный пользователь проверяется официальным `auth.getUser(token)`; в админской операции отдельный Firebase owner JWT проходит только проверку RS256 с Google JWKS, issuer/aud/sub/iat/auth_time/exp и точный конфиг. Unlink/start/finish **никогда** не разрешаются Firebase owner вместо Supabase пользователя. При желании отказаться от Firebase admin card, после отдельной проверки настроить standard gateway JWT accordingly.
* Доступ только с одного явно настроенного HTTPS origin, CORS/POST/JSON/no-store/referrer; нет универсального redirect, query-параметров на API, произвольных scope, входа по коду без Supabase JWT, отправки писем/SMS/сообщений или bot_access.

## Контракт для фронтенда (ru/en)

`POST <supabase-function-url>/telegram-link` с заголовками `Authorization: Bearer <текущая Supabase session access_token>`, `apikey: <publishable key>`, `Content-Type: application/json`. Можно использовать `client.functions.invoke("telegram-link", { body })`; referrer policy уже из RC. Для existing Firebase owner admin status использовать проверенный ID token владельца как bearer, без передачи owner UID клиентом.

Успешные self-ответы `status`, `finish`, `unlink` (связь после unlink отсутствует):
```json
{"ok":true,"enabled":true,"link":{"username":"example_name","linkedAt":"2026-12-24T13:00:00Z"}}
```
Только разрешённый `admin-status` может также вернуть числовой Telegram ID:
```json
{"ok":true,"enabled":true,"link":{"telegramId":"123456789","username":"example_name","linkedAt":"2026-12-24T13:00:00Z"}}
```
`link:null` означает нет привязки; username и числовой Telegram ID (в админском ответе) могут быть `null` (OIDC sub сохраняется закрыто, не возвращается). `enabled:false` означает start/finish заблокированы, но статус и отвязка существуют. Поля номера, маски и статуса подтверждения телефона отсутствуют в ответах.

* `{"action":"status"}`: только собственная карточка текущего Supabase пользователя.
* `{"action":"start","replace":false}` → `{"ok":true,"authorizationUrl":"https://oauth.telegram.org/auth?...","expiresAt":"..."}`. `replace` по умолчанию false. Для совместимости с прежним клиентом `phoneConsent:false` допустим, `phoneConsent:true` отклоняется INVALID до создания попытки/вызова провайдера. Scope всегда только `openid profile`. Никаких checkbox, дополнительных действий подтверждения номера или скрытых запросов. `location.assign(authorizationUrl)` осуществляет переход. Не записывать authorizationUrl, state/nonce/code в analytics/localStorage/logs; не выводить URL в консоль или третьим сторонам.
* На возврате `account.html?telegram=callback&code=...&state=...`: извлечь code/state в память, сразу убрать их из URL через `history.replaceState`, не сохранять после закрытия страницы; только затем вызвать `{"action":"finish","state":"...","code":"..."}` с текущей Supabase session. Если сессия отсутствует или сменился аккаунт — отменить и начать заново из правильного аккаунта; не пытаться переслать чужую попытку. При callback error/denied не передавать error_description серверу, не открывать ссылку повторно, просто очистить URL и предложить новый старт. Сетевая ошибка — новая попытка, не повторная отправка кода.
* При текущей привязке start без явного `replace:true` вернёт `ALREADY_LINKED`. Подтверждать replace отдельным осознанным действием; старое связывание сохраняется при отмене, истечении или конфликте другого Telegram.
* `{"action":"unlink","confirm":true}` по явному подтверждению: убирает связь и любые незавершённые попытки. Не удаляет обычный вход, друзей, статистику и другие данные. При включённом gate отвязка прекратит только доступ к играм и записи в публичный чат до новой привязки.
* `{"action":"admin-status","userId":"<точный UUID карточки>" }`: только существующий проверенный Firebase owner либо подтверждённый Supabase actor с **новым доступом `accounts.telegram.read`**. Миграция регистрирует permission, но никому его автоматически не даёт; пользователь роли/модераторы по умолчанию не получают Telegram данные. Чтение ограниченной карточки (числовой Telegram ID, @username и время привязки; без телефона и OIDC subject) фиксируется в admin audit (actor, target, action, время, без данных Telegram). Не предоставлять поиск или список по Telegram ID/телефону.

Ошибки всегда `{"ok":false,"error":"CODE"}`:

| HTTP | CODE | UI |
| --- | --- | --- |
| 400 | INVALID | Ошибка формата; начать заново. |
| 401 | UNAUTHORIZED | Войти в правильный аккаунт; админский доступ закрыт. |
| 403 | NOT_ELIGIBLE | Нужен действующий подтверждённый аккаунт. |
| 409 | STATE_EXPIRED | Начать новую попытку; предыдущая использована/истекла/заменена. |
| 409 | ALREADY_LINKED | Предложить подтвердить замену. |
| 409 | TELEGRAM_UNAVAILABLE | Telegram нельзя привязать. Не показывать чей аккаунт. |
| 429 | RATE_LIMITED | Подождать не менее 3 секунд и начать новую попытку. |
| 502 | UPSTREAM | Не удалось подтвердить Telegram; начать новую попытку. |
| 503 | DISABLED / UNAVAILABLE | Связка выключена или временно недоступна. |

## Серверный предикат для следующего спринта terms/gate

`private_community.telegram_link_active(p_actor uuid) returns boolean` — стабильный узкий SQL-предикат, true только если аккаунт email-confirmed, не забанен/не заблокирован и в `private_community.telegram_links` есть успешно завершённая связь. Ни числовой profile ID, ни username не обязательны; номер телефона не обрабатывается. Вызывать из доверенной SECURITY DEFINER функции/серверного SQL, беря actor из `auth.uid()` (или из уже проверенной сервером сессии), а не из запроса клиента. EXECUTE отозван у public, anon, authenticated, service_role, поэтому произвольный клиент не может проверять чужих пользователей. Self статус остаётся через Edge `{"action":"status"}` (`public.telegram_link_status(p_actor)` — service_role only). Шлюз принятия условий и допуск к играм/публичному чату описаны в POLICY-GATE-4217.md и остаются выключенными до отдельного разрешения; гостей и legacy login эта привязка не меняет.

## Приватность и полномочия

* Приватные таблицы с RLS, без прямых grants даже service_role, изменяются только узкими SECURITY DEFINER RPC с пустым search_path и EXECUTE service_role. Игровые/публичные роли не меняются. Edge не доверяет userId из поля запроса для self: он берётся из проверенной Auth сессии.
* Сохраняем canonical Telegram OIDC sub (unique) и, если предоставлен корректный numeric Telegram ID (также unique), @username при наличии и время. Сериализация попыток для пользователя, атомарное завершение и ограничения UNIQUE защищают от одновременной привязки. Claim одноразовый, поздний ответ после unlink/нового start не изменит связь, ошибка уникальности оставляет предыдущую связь. Удаление аккаунта каскадно удаляет ссылку и попытку.
* Не сохраняем Telegram access/refresh/ID tokens, картинку, имя, фамилию; не делаем userinfo-запросов, не просим право отправки сообщений. Только `openid profile`, без scope `phone`. Telegram может вернуть имя и URL картинки в профиле, но сайт их не сохраняет и не показывает. Неожиданные телефонные claims не обрабатываются и не передаются в SQL, ответы Edge или админку. Старые nullable поля маски/согласия/верификации сохраняются в staged схеме лишь для миграционной совместимости; CHECK требует NULL в этих полях и want_phone=false. SQL start/finish также отклоняют попытки сохранить телефон. Доступ к ним не предоставляется. Перед запуском сверить, что нет старых телефонных записей/попыток; любое требуемое устранение исторических данных требует отдельно согласованного безопасного плана, не считать его уже выполненным. Legacy SMS phone_verifications не изменяется.
* Попытки хранятся не дольше срока действия с точки зрения полномочий (5 минут; старые строки логически недействительны) и удаляются при успешном finish/abort/unlink/account delete или перезаписываются на start. Для физического удаления просроченных строк предусмотрен bounded service-only RPC `telegram_link_purge_expired(1000)`. **Настроить проверяемую периодическую очистку перед включением, без выполнения в текущей ветке**.
* Телефонная верификация, полный номер, маска, reveal button, дедупликация или поиск по номеру, использование номера для SMS и нового входа **не входят** в кандидат. Не добавлять эти сценарии в UI, Edge или тестовый Preview; решение о другой обработке, если оно когда-либо изменится, требует отдельной оценки и явного согласования.

## Политика конфиденциальности до включения

RU/EN/RO описывают, какие данные может передать Telegram (ID, @username,
имя и URL фото), что сохраняется (закрытый subject, доступные ID/@username,
время привязки; не имя и фото), кто видит ограниченную карточку (свой
аккаунт и отдельно уполномоченный администратор), отсутствие любой
обработки телефона через Telegram, замену/отвязку и неизменность аккаунта.
При закрытии юридических вопросов подтвердить операции удаления, сроки
и международные передачи; см. RELEASE-PRIVACY-42.md. Версия условий
не утверждена, шлюз выключен, сайт не опубликован.

## Приёмка перед отдельным разрешением на публикацию

Изолированная синтетическая база и локальный Deno HTTP/JWT doubles (без сети) покрывают вход, токен, state, nonce, S256, проверку scope, приватность, удаление, админские права, обычные ошибки и уникальность. Настоящие Telegram callback/nonce/доступ к Telegram ID пока не проверены: нет созданного бота/секретов; реальные конкурирующие независимые PostgreSQL connections и hosted Supabase Auth также не проверены этой веткой. Не включать функцию до одобренной приёмки Preview на двух синтетических аккаунтах с реальным тестовым ботом; предварительно сверить schema/grants/RLS, отдельные HTTPS origin/redirect, корректный nonce, отсутствие внешней аналитики/логов, очищенный URL, все варианты user cancellation/replace/unlink/revoked roles, expiry maintenance. Production, публичный v2, existing site-posts v16, DNS, реальные аккаунты и Firebase не изменены.



### Исторический результат первоначальной локальной проверки 24.12.2026 (до отказа от телефонного сценария)

- PGlite, 6 групп SQL-контрактов PASS (включая сохранение предыдущей привязки на конфликте, revocation, expiry, каскад).
- Deno 2.9.9: typecheck новой функции по frozen lock, 5/5 тестов PASS с `--deny-net`: реальный `jose` на локально подписанном fixture, HTTP doubles для token/JWKS, state/nonce/S256, прежний phone consent (исторический сценарий, исключён из нового кандидата), disabled status/unlink, actual mounted Edge с mock официального Supabase Auth. Версии и integrity в deno.lock не обновлялись; добавлены точные specifier-алиасы. Прямой Deno registry в этой cloud-среде не отвечал; зависимости той же версии получены официальным npm, затем typecheck/test выполнены в отдельном manual-mode node_modules офлайн.
- Добавлен CI gate для четырёх многосессионных PostgreSQL race cases (`tests/telegram-link-concurrency.mjs`), который обязан доказать реальное ожидание блокировки одного отдельного PID другим. Локально не выполнен: PostgreSQL binaries здесь отсутствуют. CI не запускался, потому что эта ветка не отправлялась в GitHub.
- Базовый Node suite 110/110 PASS, статическая сверка JS/HTML/ссылок PASS; сигнатурный scan потенциальных секретов PASS. Внешние реальные токены/бот/пользователи и UI в Antigravity не проверялись.
