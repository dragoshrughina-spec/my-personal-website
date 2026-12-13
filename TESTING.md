# Проверки разработки

Из корня репозитория с Node.js 24 LTS выполните

```sh
node scripts/quality/check.mjs
node --test tests/quality/*.test.mjs tests/stage3-*.test.mjs
```

Скрипт запускает Node --check для каждого .js, .mjs, .cjs и проверяет страницы .html и .htm. Ошибка содержит путь и даёт ненулевой код. Пропускаются .git, node_modules, dist, build, coverage, work, tmp, .cache, .stage3-release и .playwright-mcp. Символические ссылки требуют отдельного рассмотрения.

Проверяются doctype, язык, заголовок, body или main (допустим пропуск тега body), viewport и статические href, src, poster, object data и простые srcset. Корневые ссылки разрешаются от корня сайта. Внешние схемы, параметры и фрагменты не требуют обращения к сети. Это упрощённый разбор. Вне покрытия остаются динамический DOM, inline JS, граф импортов, CSS url(), base, сложные srcset с data URI и проверка якорей. Регистр путей сравнивается по списку файлов.

Для preview/setup.html и preview/auth/account.html пути считаются относительно корня результата. Генерируемый preview-config.js проверяется в составе сборки. Тест запускает preview/build.mjs во временном каталоге, сверяет 18 файлов, ищет известные признаки конфигурации, проверяет выбор проекта с фиктивным ключом и отказ перезаписи. После теста каталог удаляется. Проверка по шаблонам не гарантирует поиск произвольного секрета. Тесты не проверяют работающую авторизацию и облачные политики.

Quality запускается на PR в dev, push в dev и через workflow_dispatch при доступности workflow в основной ветке GitHub. Доступ только contents: read. На ubuntu-latest проверки Node и Deno обязательны. Добавляйте сценарии в tests/quality/*.test.mjs через node:test, используйте временные файлы и синтетические данные.

## Edge 4.1

В CI используется Deno 2.9.9 с deno.lock. Первому запуску нужен доступ к npm для получения зависимостей.

```sh
deno check --frozen supabase/functions/site-posts/index.ts
deno test --frozen --deny-net --allow-env=SUPABASE_URL,SUPABASE_ANON_KEY,SUPABASE_SERVICE_ROLE_KEY tests/*edge*.test.ts
```

Обработчик вызывается в памяти. Тесты задают фиктивные значения в процессе Deno, проверяют допустимые origin 4.1, права и привязку профиля. Реальные БД, RLS и провайдеры входа не проверяются.

## Браузерные проверки вне CI

Нужны локальный Playwright и Chromium. Если playwright вне пути Node, задайте PLAYWRIGHT_PATH абсолютным путём к его index.js. Вместо BROWSER укажите путь к исполняемому файлу Chromium или Edge.

```sh
node tests/preview-auth.mjs "BROWSER"
node tests/game-center-mobile.mjs . "BROWSER"
node tests/game-admin-release.mjs . HEAD "BROWSER"
```

Используются временные профили. Вход, регистрация, восстановление, смена пароля, редирект Google и обмен PKCE проверяются на собранном Preview с имитацией SDK и перехватом запросов. Игры проверяются на рабочем дереве, административная статистика на указанном коммите. Данные рейтинга и сессии имитируются. Запросы во внешние сервисы из страниц блокируются. Проверка комнат ограничена интерфейсом.

Preview собирается командой `node preview/build.mjs work/account-preview` в пустой каталог. Для модератора требуется настройка тестового проекта через index.html. По умолчанию вход владельца отключён. Для него допустима только отдельная тестовая конфигурация preview/firebase.json с PREVIEW_FIREBASE_WEB_KEY. Не публикуйте эту сборку вместе с сайтом.

## Friends 04C.4

После сборки в пустой каталог выполните `node tests/friends-integration.mjs work/account-preview PGLITE BROWSER` с абсолютными путями к dist/index.js установленного PGlite и браузеру. Для Playwright используется тот же PLAYWRIGHT_PATH. Тест перехватывает обращения страницы, заменяет SDK синтетическими сессиями и передаёт именованные аргументы RPC в PostgreSQL в памяти. Не проверяет облачные Auth, PostgREST и Firebase. SQL не входит в публичные файлы Preview.
