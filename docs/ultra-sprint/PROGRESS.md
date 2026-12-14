# Ход работ · актуальная запись внизу

## Start recoverable 4.2 sprint from verified Friends integration
База c9881fdd575eb153ac87d367e459d8c69af6791e, дизайн 8a30fa223c44124fc851391c5fc86347819d8afc. Исходные каталоги сохранены.

Файлы — docs/ultra-sprint/PLAN.md

Проверены git status, worktree list, ls-remote и исходный HEAD. Новых функциональных проверок пока нет.

Далее — A. Закрыть fallback и проверить отказ при недоступной авторизации.

## Save recovery plan and verified 4.2 sources
Изолированный каталог создан, служебные документы готовы.

Файлы — docs/ultra-sprint/PLAN.md

SHA и ветка сверены, рабочие изменения старых веток не тронуты.

Далее — A. Проверить отказ без авторизации.

## A - Require confirmed Friends auth and test the 4.1 migration chain
Восстановлен 01f92e4. В девяти worktree не обнаружено утраченных локальных файлов. После остановки по квоте агенты продолжили работу. Персональные запросы запрещены до сессии, в тестах явный mock. Дизайн и демо отдельно.

Файлы — js/friends-ui.js tests/quality/friends-ui.test.mjs tests/friends-schema.mjs tests/fixtures/friends-schema.sql docs/ultra-sprint/FRIENDS_PREVIEW.md

16/16 Friends UI, PGlite friends-schema с шестью миграциями 4.1 и Friends, девять операций, grants, RLS и профили. Supabase get_project подтвердил имя и ID. История и каталог — тайм-аут, нет проверки HTTP и двух одновременных транзакций.

Далее — B. Проверить дизайн V4 и сохранить перенос страниц.

## B - Apply selective V4 design to eight public pages and isolated preview
Перенесены оформление и навигация 8a30fa2 на базу Friends. Состояние аккаунта и скрипты 4.1 сохранены. В Preview разрешены только три дополнительных CSS.

Файлы — index.html account.html button.html games.html chats.html friends.html links.html posts.html css/design-tokens-v4.css css/home-v4.css css/navigation-v4.css css/links-v4.css css/public-v4.css DESIGN_HANDOFF.md preview/build.mjs tests/quality/preview.test.mjs TESTING.md

Проверка прежних ID и скриптов на восьми страницах и статических ссылок пройдена. Изоляция Preview 1/1, 21 файл.

Далее — C. Проверить навигацию, клавиатуру и переполнение на шести ширинах. D. Сохранить сборщик и сервер демо.

## C - Clarify Friends actions and session feedback
Общая навигация и визуальный стиль из B дополнены понятными состояниями поиска, приглашений и ошибок друзей. Личных сообщений нет.

Файлы — friends.html js/friends-ui.js

Локальный Playwright с тестовыми данными — восемь страниц × 320, 360, 390, 768, 1280, 1440 px. Нет горизонтального переполнения, включая links.html, и пересечения навигации. Проверены Tab, reduced motion, поиск, отправка и приём заявки. Воспроизводимый тест входит в D.

Далее — D — сохранить изолированный визуальный Preview, тест и инструкцию.

## D - Build and exercise a network-isolated local 4.2 demo
Отдельная визуальная сборка на loopback, CSP без внешней сети, тестовые данные и инструкция Windows. Интеграционный Preview сохранён отдельно.

Файлы — preview/demo-build.mjs preview/demo-serve.mjs preview/demo tests/ultra-preview.mjs docs/ultra-sprint/PREVIEW.md

node scripts/quality/check.mjs — 51 JS, 12 HTML, 184 ссылки. tests/ultra-preview.mjs — 48 сочетаний страницы и ширины, 16 снимков, проверка CSP, навигации и Friends, без ошибок выполнения. Сессии имитированы.

Далее — E — связать приглашение с закрытой партией крестиков-ноликов только в локальном окружении.

## E - Authorize private friend games and verify both players locally
Принятие нового приглашения создаёт закрытую партию на 30 минут. Общая сессия Supabase, проверка участников, хода и версии, повторное открытие после разрыва. Firebase с анонимным кодом комнаты остаётся самостоятельной игрой. Демо обозначает локального бота. Старые согласия не создают партий.

Файлы — FRIENDS_API_CONTRACT.md friends.html js/friends-ui.js js/friend-room.js css/friend-room.css preview/build.mjs preview/demo-build.mjs preview/demo/community-session.js tests/friends-integration.mjs tests/friend-rooms.mjs tests/quality/preview.test.mjs tests/ultra-preview.mjs supabase/migrations/20261214000000_friend_rooms.sql

PGlite friend-rooms — проверены очередь ходов, чужой доступ, бан, повтор, срок, победа, ничья, реванш и разрыв дружбы. Playwright + PGlite — 9 методов Friends и X/O в одной комнате, 2 имитированные сессии, очистка при смене. Исправлена сортировка ключей в тестовом транспорте, сохранены проверки версий. UI и изоляция 17/17. Демо 48 размеров, ход и Esc на 320. Облако не проверено.

Далее — F — события заявок и игр и персональный центр уведомлений.

## F - Deliver server-authored events in a private Friends inbox
Персональные уведомления в разделе друзей. Пять типов событий, серверные триггеры, индикатор, переходы, прочтение по одному и всех. Последние 50 событий, без рассылок, личных сообщений и постоянного опроса.

Файлы — FRIENDS_API_CONTRACT.md friends.html css/friends.css js/friends-ui.js js/friend-notifications.js preview/build.mjs preview/demo-build.mjs preview/demo/community-session.js tests/friends-integration.mjs tests/ultra-preview.mjs tests/quality/preview.test.mjs supabase/migrations/20261214010000_friend_notifications.sql tests/friend-notifications.mjs

PGlite friend-notifications на девяти миграциях проверил 5 типов, повторные приглашения, изоляцию, бан, лимит 50 и права. Playwright + локальный SQL — доставка, переход, read/read_all и выход. Демо 48 сочетаний и диалоги 320 px. UI + Preview 17/17. Синтетические личности, не облако.

Далее — G — CI интеграционных веток, поиск случайных секретов, инструкции и откат.

## G - Gate integration branches on isolated SQL, browser and credential checks
Добавлены CI для интеграционных веток, эвристический поиск секретов, команды локального QA и безопасный порядок трёх будущих миграций. Актуальный локальный сервер 127.0.0.1:8795, каталог %TEMP%/dragos-v42-ultra-799e3d3.

Файлы — .github/workflows/quality.yml scripts/quality/secrets.mjs tests/quality/secrets.test.mjs TESTING.md PROJECT_STATUS.md docs/ultra-sprint/FRIENDS_PREVIEW.md

Локально Node 31/31. Проверено 57 JS, 12 HTML и 187 ссылок. PGlite friends-db PASS, остальные результаты выше. npx.cmd не запустил Deno, прямой запуск установленного Deno 2.9.9 дал check --frozen OK, Edge 3/3 --deny-net. HTTP 200 + CSP для главной, друзей, обоих модулей, CSS и favicon. 18 локальных скриншотов. Результат GitHub Actions проверить отдельно.

Далее — H — описать будущий локальный координатор по официальным интерфейсам и сверить CI.

## H - Document the existing AI Manager integration boundary and resume point
Закреплена связь с существующим DRAGOSVSEGDA-AI-Manager, без разработки второго координатора. A–G сохранены. Ветки сайта и Windows-интеграции Antigravity независимы. Нет изменения приложения в H.

Файлы — docs/AI_DEVELOPMENT_ORCHESTRATION.md

Сверены имя и исходный SHA менеджера 5a3d5b4, компоненты проекта, документация CLI и локальная справка Codex. GitHub Actions для G 6f6b77d прошёл (49248580608). Автономное демо проверено прямыми переходами между 8 страницами, тестовым чатом, постом, ходом и счётчиком без внешних вызовов. Проверка переходов в отдельной сессии Playwright, без изменения тестов.

Далее — Сверить git ls-remote origin refs/heads/codex/ultra-development-v42 и статус CI. Не дублировать восемь исправлений Antigravity. Реальная проверка Supabase требует отдельного разрешения по FRIENDS_PREVIEW.md. Независимый аудит менеджера хранится отдельно, исходники не менять.
