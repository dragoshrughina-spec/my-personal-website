# Проверки разработки

Из корня репозитория с Node.js 24 LTS выполните

```sh
node scripts/quality/check.mjs
node --test tests/quality/*.test.mjs tests/stage3-*.test.mjs
```

Скрипт запускает Node --check для каждого .js, .mjs, .cjs и проверяет страницы .html и .htm. Ошибка содержит путь и даёт ненулевой код. Пропускаются .git, node_modules, dist, build, coverage, work, tmp, .cache, .stage3-release и .playwright-mcp. Символические ссылки требуют отдельного рассмотрения.

Проверяются doctype, язык, заголовок, body или main (допустим пропуск тега body), viewport и статические href, src, poster, object data и простые srcset. Корневые ссылки разрешаются от корня сайта. Внешние схемы, параметры и фрагменты не требуют обращения к сети. Это упрощённый разбор. Вне покрытия остаются динамический DOM, inline JS, граф импортов, CSS url(), base, сложные srcset с data URI и проверка якорей. Регистр путей сравнивается по списку файлов.

Для preview/setup.html и preview/auth/account.html пути считаются относительно корня результата. Генерируемый preview-config.js проверяется в составе сборки. Тест запускает preview/build.mjs во временном каталоге, сверяет 21 файл, ищет известные признаки конфигурации, проверяет выбор проекта с фиктивным ключом и отказ перезаписи. После теста каталог удаляется. Проверка по шаблонам не гарантирует поиск произвольного секрета. Тесты не проверяют работающую авторизацию и облачные политики.

Quality запускается на PR и push для dev, codex/reconcile-dev-v41, codex/ultra-development-v42, codex/*integration* и antigravity/*, а также через workflow_dispatch при доступности workflow в основной ветке GitHub. Доступ только contents: read. На ubuntu-latest проверки Node, Deno, PostgreSQL, PGlite и Playwright обязательны. Добавляйте сценарии в tests/quality/*.test.mjs через node:test, используйте временные файлы и синтетические данные.

## Edge 4.1

В CI используется Deno 2.9.9 с deno.lock. Первому запуску нужен доступ к npm для получения зависимостей.

```sh
deno check --lock=deno.lock --frozen supabase/functions/site-posts/index.ts
deno test --lock=deno.lock --frozen --deny-net --allow-env=SUPABASE_URL,SUPABASE_ANON_KEY,SUPABASE_SERVICE_ROLE_KEY tests/*edge*.test.ts
```

Обработчик вызывается в памяти. Тесты задают фиктивные значения в процессе Deno, проверяют допустимые origin 4.1, права и привязку профиля. Реальные БД, RLS и провайдеры входа не проверяются.

## Браузерные регрессионные проверки 4.1 (локально и в CI)

Нужны локальный Playwright и Chromium. Если playwright вне пути Node, задайте PLAYWRIGHT_PATH абсолютным путём к его index.js. Вместо BROWSER укажите путь к исполняемому файлу Chromium или Edge.

```sh
node tests/preview-auth.mjs "BROWSER"
node tests/chat-session.mjs "BROWSER"
node tests/game-center-mobile.mjs . "BROWSER"
node tests/game-admin-release.mjs . HEAD "BROWSER"
```

`chat-replies.mjs` исполняет настоящие функции PostgreSQL в PGlite и опционально подключает браузер через локальный адаптер, без внешних запросов. Проверяются маски видимости, ответ на свой тип комнаты, выдача имени другому аккаунту, несколько упоминаний и доступ без права писать. JWT-маршрутизация проверяется отдельно в Deno с подменой транспорта.

`chat-session.mjs` подменяет только внешние SDK и транспорт. Он проверяет смену пользователя до отправки и после ответа, отзыв доступа и скрытие закрытой ленты на 360 px. `tests/quality/chat-identity.test.mjs` дополнительно проверяет приоритет владельца и цикл A → B → A.

Используются временные профили. Вход, регистрация, восстановление, смена пароля, редирект Google и обмен PKCE проверяются на собранном Preview с имитацией SDK и перехватом запросов. Игры проверяются на рабочем дереве, административная статистика на указанном коммите (для локальных незакоммиченных правок вместо SHA допустим `WORKTREE`). Проверяются четыре уровня доступа, смена карточки и выход при задержке ответа на ширине 390 px. Данные рейтинга и сессии имитируются. Запросы во внешние сервисы из страниц блокируются. Проверка комнат ограничена интерфейсом.

Preview собирается командой `node preview/build.mjs work/account-preview` в пустой каталог. Для модератора требуется настройка тестового проекта через index.html. По умолчанию вход владельца отключён. Для него допустима только отдельная тестовая конфигурация preview/firebase.json с PREVIEW_FIREBASE_WEB_KEY. Не публикуйте эту сборку вместе с сайтом.

## Friends 04C.4

После сборки в пустой каталог выполните `node tests/friends-integration.mjs work/account-preview PGLITE BROWSER` с абсолютными путями к dist/index.js установленного PGlite и браузеру. Для Playwright используется тот же PLAYWRIGHT_PATH. Тест перехватывает обращения страницы, заменяет SDK синтетическими сессиями и передаёт именованные аргументы RPC в PostgreSQL в памяти. Не проверяет облачные Auth, PostgREST и Firebase. SQL не входит в публичные файлы Preview.

## 4.2 · проверка интеграции

Из корня на Windows, после установки путей $pg (абсолютный путь к PGlite dist/index.js), $edge (msedge.exe) и $env:PLAYWRIGHT_PATH (playwright/index.js). При ненулевом коде остановитесь.

```powershell
node scripts/quality/secrets.mjs
node scripts/quality/check.mjs
node --test tests/quality/*.test.mjs tests/stage3-*.test.mjs tests/friends-api.test.mjs
foreach ($test in 'friends-db','friends-schema','friend-rooms','friend-notifications','friends-remediation-sql') {
  node "tests/$test.mjs" $pg
  if ($LASTEXITCODE -ne 0) { throw $test }
}
$build = Join-Path $env:TEMP ("friends-check-" + [guid]::NewGuid())
node preview/build.mjs $build
node tests/friends-integration.mjs $build $pg $edge
node tests/friends-regressions.mjs $build $edge
node tests/ultra-preview.mjs $edge
node tests/demo-invites.mjs $edge
node tests/mega-mobile.mjs $edge
node tests/bot-browser.mjs $edge
node tests/button-integration.mjs $pg $edge
node tests/pixel-db.mjs $pg
node tests/pixel-browser.mjs $edge
node tests/pixel-admin.mjs $edge
node tests/pixel-owner-flow.mjs $pg $edge
node tests/multiplayer-preview.mjs $pg $edge
node tests/chess-browser.mjs $edge
node tests/chess-drag-v4212.mjs $pg $edge
node tests/chess-layout-v4212.mjs $pg $edge
node tests/preview-auth.mjs $edge
node tests/chat-session.mjs $edge
node tests/chat-replies.mjs $pg $edge
node tests/friend-blocks.mjs $pg
node tests/game-center-mobile.mjs . $edge
node tests/game-admin-release.mjs . HEAD $edge
git diff --check
```

CI устанавливает только во временный каталог runner PGlite 0.6.1, pg 8.16.3 и Playwright 1.58.2, использует системный Chrome и не требует секретов проекта. Для Deno см. команды выше. Сканер `scripts/quality/secrets.mjs` проверяет отслеживаемые и новые неотслеживаемые (не игнорируемые `.gitignore`) текстовые файлы рабочего дерева, безопасно пропуская удалённые пути, без печати найденных значений. Фильтр эвристический, история Git, бинарные файлы и произвольные форматы секретов вне покрытия.

`tests/friend-notifications.mjs` проверяет в том числе настройку категорий на заполненном списке. В Preview браузер проверяет сохранение, повторное чтение, выход до отправки и старую схему без новой функции.

В PGlite SQL выполняется в памяти с синтетическими схемами и ролями. Friends проверяет десять миграций 4.2 после шести базовых. Pixel Battle и многопользовательская сборка добавляют одиннадцатую миграцию 4.2. Браузерная интеграция передаёт именованные аргументы в PostgreSQL без HTTP PostgREST. Вторая сборка полностью автономна, см. [запуск демо](docs/ultra-sprint/PREVIEW.md). Для настоящего облачного теста требуется [отдельный допуск](docs/ultra-sprint/FRIENDS_PREVIEW.md). Не запускать эти шаги на рабочей базе.

<a id="locale-4214"></a>
### Локализация и номер версии 4.2.14

```powershell
node tests/language-version-v4214.mjs $edge
node tests/game-locale-live-v4214.mjs $edge
node tests/social-language-v4214.mjs $edge
```

Сценарии строят автономный стенд, блокируют внешние запросы и проверяют шапку, сохранение выбора, футер, ввод, смену языка в партии и исходный пользовательский контент. Можно передать адрес уже запущенного локального демо вторым аргументом. Не используются облачные аккаунты или production.

<a id="catalog-4213"></a>
### Игровой каталог 4.2.13

```powershell
node --test tests/quality/game-catalog.test.mjs
node tests/game-catalog-v4213.mjs $edge
node tests/friend-xo-game-route-v4211.mjs $pg $edge
node tests/login-return-v425.mjs $pg $edge
node tests/direct-room-login.mjs $pg $edge
node tests/auth-invite-return-v427.mjs $edge
```

Каталог проверяется в новой автономной сборке либо с дополнительным аргументом `http://127.0.0.1:8813/` для уже запущенного демо. Проверяются пять переходов, RU/EN, касания, мышь, ответы бота, победа на одном устройстве и безопасные адреса старых закладок. На 320/390 px одна колонка, 800 px две, 1280 px три. При 1186×686 видны обе строки. Для сетевых сценариев используется локальный Multiplayer с PGlite. Статический демосервер не подключает сетевые комнаты или сервер Морского боя. Проверка формы Auth использует тестовый адаптер.

Публичная и автономная сборки содержат все пять карточек. Ограниченная сборка `--rooms-check` содержит XO и Морской бой, с `--chess-check` также шахматы. Закреплённые SHA для облачного запуска в `tests/hosted427` не расширялись. Перед облачной приёмкой требуется отдельная проверка и допуск нового SHA.

<a id="chess-4212"></a>
### Шахматы 4.2.12

Для двух сценариев выше нужны Playwright, Chromium и путь к `dist/index.js` PGlite. Они запускают изолированный локальный сервер на свободном порту. Внешние запросы запрещены. `chess-drag-v4212` открывает игру из карточки, проверяет мышь, CDP touch, клики, клавиатуру, превращения, рокировку, взятие на проходе и партию двух игроков с обрывом первой отправки. `chess-layout-v4212` проверяет 64 клетки, часы, статус, действия, F/Escape, смену размера и скрытие переключателя на iOS. Эмуляция в Chromium не заменяет мобильное устройство.

Проверка готового гостевого демо с уже запущенным `preview/demo-serve.mjs` на loopback:

```powershell
node tests/chess-drag-v4212.mjs $pg $edge http://127.0.0.1:8812
```

Этот вариант не открывает сетевую комнату и не использует базу. Параметр `$pg` сохраняется только для совместимости команды.

### Счёт комнат друзей

`tests/friend-rooms.mjs` проверяет запись результата только завершающим ходом, разворот X/O, ничьи и приватность. `tests/friends-integration.mjs` играет до победы и сверяет счёт в комнате и карточке соперника на ширине 360 px. `tests/quality/friend-record.test.mjs` проверяет поздние ответы и отсутствие ложных нулей.

### Регрессии P1

`tests/friend-blocks.mjs` накатывает шаг 10 поверх существующих отношений и приглашения. 36 синтетических профилей проверяют права, изоляцию, неизменный срок партии и страницу из 30 блокировок. В `tests/friends-concurrency.mjs` два соединения и наблюдатель подтверждают ожидание блокировки перед отправкой, принятием и ходом.

S-01 проверяется в `tests/friends-api.test.mjs` и `tests/friends-integration.mjs`. Обработчики управляют обещаниями без задержек по таймеру. При A → B, выходе, A → B → A, A → выход → A и A → B → C до завершения getSession ни один из 11 вариантов записи не должен уйти в RPC (в том числе настройка уведомлений, блокировка и её снятие). Отдельно проверяются несовпадение UID без события, привязка заголовка и отбрасывание позднего успеха. В браузере действие A прерывается входом другого пользователя. Проверяются отсутствие попытки send и пустые таблицы заявок и уведомлений.

Блокировки в браузере. `friends-integration.mjs` подключает реальный контроллер и RPC в PGlite. Проверяет отмену во входящей заявке, профиль из поиска, блокировку на 320 px, скрытие истории и её возврат после снятия. Вход синтетический. Специально задерживаются getSession и доставка списка при смене аккаунта. `friends-regressions.mjs` проверяет английский интерфейс, старый сервер без RPC, неверные подтверждения и отказ PROFILE_REQUIRED. `ultra-preview.mjs` проверяет тот же путь с локальной демонстрационной моделью.

Для D-04 нужны установленный PostgreSQL с initdb и pg_ctl и пакет `pg@8.16.3` во внешнем каталоге инструментов. Использовать обычного пользователя. Передать два абсолютных пути, без URL, паролей и переменных подключений. Например, в CI Linux

```bash
node tests/friends-concurrency.mjs "$(pg_config --bindir)" "$RUNNER_TEMP/qa/node_modules/pg"
node tests/pixel-concurrency.mjs "$(pg_config --bindir)" "$RUNNER_TEMP/qa/node_modules/pg"
```

В PowerShell выполнить `node tests/friends-concurrency.mjs $pgBin $pgDriver`, где $pgBin — каталог bin и $pgDriver — каталог node_modules/pg. Тест создаёт только свой временный кластер на 127.0.0.1 со случайным паролем и портом. После проверки он останавливает свой сервер и удаляет его временный каталог. Не принимает адрес существующей базы.

В изолированной базе до пятой миграции Friends создаются 19 ожидающих заявок. Проверяется сохранность данных после миграции. Два соединения работают под ролью authenticated в READ COMMITTED, третье наблюдает ожидание через pg_blocking_pids. Ожидаются ровно 20 различных получателей, 20 уведомлений и единственный RATE_LIMITED. Обязательны также встречная заявка, конкуренция отказа с отправкой, два хода одной ревизии и сохранение 50 последних уведомлений. PGlite не заменяет этот тест. Запуск из CI не требует проекта Supabase.

Для отката локального клиента остановите демонстрационный сервер, выберите предыдущую чистую контрольную точку в отдельном каталоге и соберите заново. Не сбрасывайте чужие ветки. Вместе с изменениями интерфейса переносите только совместимые версии API и схемы. Внешних изменений для отката в этом спринте нет.

## MEGA UPDATE · что проверяется

- Автономное демо содержит десять страниц. Тесты запрещают внешние обращения. Сценарий Луны включает сохранённую вкладку, истечение, отказ, повторное открытие и реванш. В совместном тесте три контекста браузера работают с реальными локальными HTTP-запросами и общей временной PGlite.
- Стратегия бота сверяется с независимым перебором 5 478 достижимых досок. Браузер проверяет очередность хода, отмену таймера, защиту результатов и смену профиля.
- Кнопка использует IndexedDB для пакетов и BroadcastChannel для уведомления соседних вкладок. Перед переходом со старого тестового клиента закройте прежние вкладки. Тест проверяет перенос очереди, одновременные вкладки, ответ после записи, пропадание сети, рейтинг и границы сервера. Старый localStorage не используется для совместной записи очереди.
- [Pixel Battle](PIXEL_API_CONTRACT.md) проверяется на PGlite и независимых PostgreSQL-соединениях. Для мобильного теста нужен Chromium с эмуляцией безопасных зон CDP. Проверяются касания, поворот, вырезы и изменение доступной высоты. Это не проверка клавиатуры ОС, физического iPhone или Android.
- Шахматные платформы заменены перехватом запросов. Проверяются формат данных, кнопка явного запроса, кэш, отсутствие пользовательских заголовков, 403/404/429, отсроченная сессия и выход. Для интеграции использованы [Chess.com PubAPI](https://www.chess.com/news/view/published-data-api), [Lichess API](https://lichess.org/api) и [рекомендации Lichess](https://lichess.org/page/api-tips). Имена не подтверждают владельца. Вызов другу оформляется на самой платформе. Для последующего доступа от имени игрока нужен отдельный адаптер официального OAuth с PKCE S256, state, явным согласием и отзывом. Токены площадок не должны попадать в очередь кнопки, настройки шахмат, URL или журналы.

## 4.2.2.4 · повторный вход и контроль интервала

Локально запустить из корня `node tests/pixel-turns-postgres.mjs "<postgres-bin>" "<node_modules/pg>"`. Нужны существующие тестовые зависимости PostgreSQL. Облачные настройки не используются. Занимает чуть больше 60 секунд. Два игрока в отдельных соединениях, исходная клетка от двух участников фикстуры. Предыдущий тест блокировки сейчас дополнен блокировкой между запросами одной сессии. Проверяются сохранность поля и точное число конвертов. Функция `verifyTurns` принимает только проверенные адаптеры чтения и хода. Она не выдаёт сессий.

Вариант обработчика исключительно для отдельной приёмки владельца собирается из сверенного экспорта Preview v6. Штатная команда без последнего флага по-прежнему собирает v12. Вариант разрешает владельцу чтение list и history для панели и две команды изменения cooldown и undo, отвергает локальный игровой Origin 8799, неоднозначный режим и отсутствие разрешённого Origin. Подписанный UID определяет сервер.

```sh
node preview/pixel-staging-edge.mjs "$base" "$out" --owner-controls
deno check --cached-only --lock=deno.lock --frozen "$out/index.ts"
deno test --cached-only --lock=deno.lock --frozen --deny-net \
  --allow-env=SUPABASE_URL,SUPABASE_ANON_KEY,SUPABASE_SERVICE_ROLE_KEY,ABLY_PIXEL_KEY,ABLY_PIXEL_PREFIX,ABLY_PIXEL_DRAIN_SECRET \
  --allow-read="$base,$out" tests/pixel-staging-handler.test.ts -- "$baseURL" "$outURL" --owner-controls
```

base — путь к index.ts v6, out — новый каталог. baseURL и outURL — абсолютные file: URL соответствующих index.ts. В тесте используются временные RSA-ключи, подмена ответов JWKS и RPC, сеть запрещена. Исходники экспортированного Preview и локальный ввод ключа не переносить в Git. Для проверки реальных действий нужны вход владельца тестового Firebase и отдельный контролируемый запуск. Использовать только новые синтетические ходы, сохранить исходный интервал. Не повторять одноразовую настройку профилей.

### Изолированная проверка через панель и две игровые страницы

`node tests/pixel-owner-flow.mjs "$pg" "$edge"` запускает три контекста Playwright и одноразовый PGlite на loopback. Используются локальные страницы, SQL, очередь и поток SSE. Роли синтетические, обработчик Playwright направляет команды владельца во внутренний `pixelControl`. Новый HTTP-маршрут на сервере не создаётся. Проверяются разные клетки, смена интервала в обе стороны, перекраска, выбор одного хода в истории, его отмена, цвет на обоих полях, счёт, восстановление 60 секунд и перезагрузка узкой вкладки.

Для дополнительной сверки десяти операций панели с собранным выше обработчиком выполните в PowerShell с установленными путями. Переменная `$pg` указывает на PGlite dist/index.js, `$edge` на исполняемый файл браузера. Используйте только локальный вывод этого сценария. В stdout с `--trace` идут исключительно параметры и результаты синтетических операций. Не подставляйте данные облачных сессий.

```powershell
$trace = node tests/pixel-owner-flow.mjs $pg $edge --trace
if ($LASTEXITCODE -ne 0) { throw 'pixel-owner-flow' }
$trace | deno test --cached-only --lock=deno.lock --frozen --deny-net `
  --allow-env=SUPABASE_URL,SUPABASE_ANON_KEY,SUPABASE_SERVICE_ROLE_KEY,ABLY_PIXEL_KEY,ABLY_PIXEL_PREFIX,ABLY_PIXEL_DRAIN_SECRET `
  "--allow-read=$base,$out" tests/pixel-staging-handler.test.ts -- `
  ([uri]$base).AbsoluteUri ([uri]"$out/index.ts").AbsoluteUri --owner-controls --ui-replay
if ($LASTEXITCODE -ne 0) { throw 'pixel-staging-handler' }
```

Повтор в Deno проверяет соответствие операций и аргументов вызовам RPC и точность передачи ответов. Результаты берутся из локального SQL-прогона. Связь браузера с облачной функцией здесь не проверяется.
