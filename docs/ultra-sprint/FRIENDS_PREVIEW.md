# Облачная проверка Friends и предрелизный регламент · только с отдельного разрешения

Регламент учитывает исправления P1 после 4c9792f. Применение к облаку и релиз требуют отдельного разрешения.
Целевой изолированный стенд: Supabase-проект `dragosvsegda-preview`, ref `udsvbdusippbtoppkteq`, регион `eu-west-1`.
Рабочий проект (`iekbkygmbhaogjlewnfk`) и ветки `dev` / `v2` / `main` НЕ затрагиваются и НЕ изменяются без отдельного разрешения владельца.

---

## 1. Read-Only Preflight Checklist (строго только чтение до любых изменений)

Перед получением разрешения на применение миграций выполнить на стенде `udsvbdusippbtoppkteq` **только read-only** проверки:

1. **Изоляция проекта и окружения**
   - В Dashboard/MCP сверить имя и ref проекта (`dragosvsegda-preview` / `udsvbdusippbtoppkteq`), убедиться в отсутствии маршрутизации на `iekbkygmbhaogjlewnfk`, реальных пользовательских данных, рабочих webhooks и платных/боевых рассылок.
   - Сверить конфигурацию `preview/config.js` и сборки `node preview/build.mjs <empty-dir>` — ни один файл Preview не должен ссылаться на `iekbkygmbhaogjlewnfk`, Firebase prod или Cloudinary.
   - Проверить только синтетические тестовые аккаунты (без личных адресов и реальных пользователей).

2. **Сверка истории миграций и базовой схемы 4.1 (read-only SQL)**
   - Проверить журнал применённых миграций:
     ```sql
     select version, name
     from supabase_migrations.schema_migrations
     order by version;
     ```
   - Убедиться, что историческая база `preview/schema.sql` дополнена до 6 базовых миграций версии 4.1 (поскольку `preview/schema.sql` сама по себе не создаёт `private_community.account_admin_state`):
     1) `20261204000000_stage3_admin_roles_support.sql`
     2) `20261204010000_atomic_admin.sql`
     3) `20261206000000_expand_profile_avatars.sql`
     4) `20261206010000_owner_profile_comments.sql`
     5) `20261207000000_game_statistics.sql`
     6) `20261207010000_username_availability.sql`
   - Проверить наличие обязательных объектов перед накатом Friends:
     ```sql
     select
       to_regclass('auth.users') as auth_users,
       to_regclass('public.community_profiles') as profiles,
       to_regclass('private_community.account_admin_state') as admin_state,
       to_regproc('auth.uid()') as auth_uid;

     select column_name
     from information_schema.columns
     where (table_schema = 'auth' and table_name = 'users' and column_name in ('id','email_confirmed_at','banned_until'))
        or (table_schema = 'private_community' and table_name = 'account_admin_state' and column_name = 'blocked_at')
        or (table_schema = 'public' and table_name = 'community_profiles' and column_name in ('user_id','username','display_name','avatar'))
     order by table_schema, table_name, column_name;

     select count(*)::bigint as profile_count_before from public.community_profiles;
     ```
   - Проверить отсутствие неожиданных частичных объектов Friends (`friends_mvp`, `friend_room`, `play_friend_move`, `friend_notifications`, таблиц `friend_links`, `friend_games`, `friend_rooms`, `friend_notifications`, `friend_request_cooldowns`):
     ```sql
     select proname, pg_get_function_identity_arguments(oid) as args
     from pg_proc
     where pronamespace in ('public'::regnamespace, 'private_community'::regnamespace)
       and proname in ('friends_mvp','friend_card','friend_room','play_friend_move','friend_room_action','friend_room_transition','friend_notifications','friend_notify');
     ```
   - **Стоп-условие:** при любом расхождении схемы, таймауте системного каталога или частичном совпадении объектов остановиться и согласовать ручное обследование до наката.

3. **Контрольная проверка хэшей файлов миграций**
   - Сверить хэши десяти миграций 4.2 с проверенным SHA ветки `antigravity/ultra-v42-audit-fixes`. Пропустить уже применённые шаги. Не включать `tests/fixtures/` и `preview/schema.sql`.

---

## 2. Пошаговый регламент авторизованного наката (10 миграций 4.2)

Применять **только после явного разрешения владельца на `udsvbdusippbtoppkteq`** (а для Production в будущем — по отдельному разрешению), строго **по одному файлу** с проверкой `schema_migrations`, RLS, привилегий и целостности профилей после каждого шага:

### Шаг 1 — `supabase/migrations/20261213000000_friends_mvp.sql`
- Создаёт `private_community.friend_links`, `private_community.friend_games`, закрытый helper `private_community.friend_card(uuid)` и публичную `public.friends_mvp(text,text,uuid,text,text)`.
- Проверка после шага 1:
  - Запись в `supabase_migrations.schema_migrations`; `profile_count` не изменился.
  - RLS включён на обеих таблицах, прямые привилегии `anon`/`authenticated`/`public` отозваны; `search_path=""` и `EXECUTE` только для `authenticated` на `friends_mvp`.
  - Обновление кэша PostgREST: выполнить `POST /rest/v1/rpc/friends_mvp` через обычную тестовую сессию (именованные аргументы `operation`, `handle`, `target`, `decision`, `game_id`).

### Шаг 2 — `supabase/migrations/20261214000000_friend_rooms.sql`
- Создаёт `private_community.friend_rooms`, триггер `friend_room_transition`, внутреннюю `friend_room_action` и публичные `public.friend_room(uuid)` и `public.play_friend_move(uuid,integer,integer)`.
- Прежним принятым приглашениям комнаты автоматически не создаются (создание происходит при новом `answer('accept')`).
- Проверка после шага 2:
  - RLS включён, прямые права отозваны (включая `service_role` на таблицу), `EXECUTE` только для `authenticated`.
  - Проверить оба RPC через реальный PostgREST от двух участников и отклонённый запрос третьего наблюдателя (`NOT_FOUND`).

### Шаг 3 — `supabase/migrations/20261214010000_friend_notifications.sql`
- Создаёт `private_community.friend_notifications`, триггерную функцию `private_community.friend_notify()`, триггеры `friend_link_notice` / `friend_game_notice` и RPC `public.friend_notifications(text,uuid)`.
- Прежние заявки/приглашения задним числом не рассылаются.
- Проверка после шага 3:
  - RLS включён, прямые права отозваны, `EXECUTE` только для `authenticated`.
  - Проверить через PostgREST `list`, `read`, `read_all` и невозможность пометить чужое уведомление (`NOT_FOUND`).

### Шаг 4 — `supabase/migrations/20261214020000_friends_abuse_and_room_lifecycle.sql` *(добавлена по итогам аудита D-04, D-06)*
- Создаёт `private_community.friend_request_cooldowns` (RLS включён, прямые права отозваны) и обновляет `public.friends_mvp` (`create or replace function` с сохранением сигнатуры `(text,text,uuid,text,text)` и грантов):
  - Односторонний cooldown `sender -> recipient` после отклонения заявки (15 мин -> 1 ч -> 24 ч за 24 часа; сбрасывается при принятии дружбы).
  - Лимит 20 одновременных ожидающих исходящих заявок (`RATE_LIMITED`) и `LIMIT 200` в `friends`/`requests`/`invites`.
  - Проверка срока/наличия комнаты `private_community.friend_rooms` в `friends_mvp('invites')` (переход в `status='expired'` после истечения 30 минут).
- Проверка после шага 4:
  ```sql
  select tablename, rowsecurity
  from pg_tables
  where schemaname = 'private_community'
    and tablename in ('friend_links','friend_games','friend_rooms','friend_notifications','friend_request_cooldowns')
  order by tablename;

  select proname, prosecdef, proconfig,
         has_function_privilege('anon', oid, 'execute') as anon_exec,
         has_function_privilege('authenticated', oid, 'execute') as auth_exec
  from pg_proc
  where pronamespace = 'public'::regnamespace
    and proname in ('friends_mvp','friend_room','play_friend_move','friend_notifications')
  order by proname;
  ```
### Шаг 5 — `supabase/migrations/20261215000000_friends_sender_quota.sql`

- Сверить историю по имени и содержимому, предыдущую версию RPC и режим READ COMMITTED под используемой ролью. При другом режиме изоляции остановиться и проверить видимость снимка после ожидания блокировки.
- Обновляется только `public.friends_mvp` с прежней сигнатурой и правами. В ветке send берётся транзакционная блокировка по отправителю из auth.uid() до подсчёта и вставки. Заявки со старых версий не удаляются. При исходном превышении 20 запросы остаются в очереди, новые отклоняются до снижения количества ниже лимита.
- Проверить, что в серверном определении присутствует блокировка до подсчёта, прямого доступа к закрытым таблицам нет, а анонимный вызов RPC запрещён. Отсутствие пятой миграции нельзя компенсировать ограничением в интерфейсе.

### Шаг 6 — `supabase/migrations/20261215010000_friend_match_records.sql`

Проверить RLS таблицы friend_match_records, отсутствие прямого доступа, запрет вызова friend_match_record(uuid) для anon и отказ для постороннего. Завершить новую тестовую партию и убедиться, что повтор чтения не меняет счёт. При удалении дружбы закрывается доступ к паре, собственный итог остаётся. Старые исходы не восстанавливаются.

### Шаг 7 — `supabase/migrations/20261215020000_admin_match_summaries.sql`

- Оба административных RPC доступны только служебной роли через существующий `site-posts`. Проверить недоступность для anon и authenticated, счёт матча один раз в общей статистике и отсутствие ID соперников в ответах.

### Шаг 8 — `supabase/migrations/20261215030000_friend_notification_settings.sql`

- `friend_notification_settings` доступна только пользователю с действующим профилем. Выключение одной категории затрагивает будущие уведомления получателя. Старые записи, сами заявки и приглашения не удаляются.

### Шаг 9 — `supabase/migrations/20261215040000_chat_replies_and_mentions.sql`

- Шаг чатов требует обе таблицы сообщений 4.1, действующие политики и роли, профиль владельца и последующее согласованное обновление `site-posts`. Сначала SQL, затем Edge, затем клиент. Предыдущий клиент и функция могут использовать прежнюю сигнатуру записи. Для отката вернуть клиент и Edge, сохранив связи и таблицу адресатов. Проверить гостя, пользователя и закрытое чтение без записи. Изолированная сборка аккаунтов не включает страницу чатов.

### Шаг 10 — `supabase/migrations/20261215050000_friend_blocks.sql`

- Личная блокировка Friends, независимая от административных ограничений. Сначала проверить совместимость сигнатур `friends_mvp` и `friend_notifications` с шагами 5 и 8. Ранее выданные ссылки на партию тоже теряют доступ. Не удалять старые связи и не убирать серверный фильтр при откате интерфейса. Снятие владельцем своей блокировки возобновляет видимость с прежними сроками, если встречной блокировки нет.

- **Важно:** клиентскую сборку Preview с поддержкой `RATE_LIMITED` выкладывать только после успешного завершения всех 10 миграций.

---

## 3. Обязательные реальные стендовые проверки (не покрыты локальным PGlite / моками)

После применения 10 миграций на изолированный стенд `udsvbdusippbtoppkteq` и сборки `node preview/build.mjs <empty-dir>` (две тестовые учётные записи + третий наблюдатель) вручную/автоматически через реальный Supabase проверить:

1. **Реальный HTTP PostgREST и GoTrue (JWT)**
   - Вызовы `POST /rest/v1/rpc/friends_mvp`, `friend_room`, `play_friend_move`, `friend_notifications`, `friend_notification_settings`, `friend_match_record`, `friend_blocks` с именованными параметрами и реальным заголовком `Authorization: Bearer <access_token>`.
   - Реальное истечение/подмена JWT на стороне PostgREST (`PGRST301` / `PGRST303` / `42501`) — убедиться, что `js/friends-ui.js` закрывает комнату/диалоги и блокирует поиск, `js/friend-room.js` выводит сообщение о проверке входа, а `js/friend-notifications.js` скрывает кнопку `#friendAlerts`.
   - Запрос без настроенного `localStorage` на `preview/friends.html` — отсутствие ошибок консоли и переход по ссылке на `./`.

   - На двух синтетических профилях проверить подтверждение блокировки, пустые списки и отказ доступа к старой комнате для обоих. У третьего профиля нет доступа к чужому списку блокировок. После взаимной блокировки снятие только одной стороны не возвращает доступ. Снятие обеих сохраняет исходные сроки.

2. **Конкурентные транзакции PostgreSQL (не проверяются однопоточным PGlite)**
   - У одного синтетического отправителя с 19 ожидающими заявками параллельно запросить двух разных адресатов. Ожидаются одна новая заявка, одно новое уведомление и один `RATE_LIMITED`. Если стенд не позволяет создать полностью синтетическую исходную выборку, не использовать реальные аккаунты.
   - При смене сессии во время getSession проверить отсутствие отправки заявки от другого пользователя и сохранения устаревшей информации в интерфейсе.
   - Одновременный вызов `friends_mvp('send')` от `A -> B` и `B -> A` в двух параллельных сессиях: ожидается ровно 1 строка в `friend_links` и ошибка `PAIR_EXISTS` у второго потока.
   - Одновременный вызов `play_friend_move` с одной и той же `p_revision`: первый ход фиксируется, второй получает `STALE_REVISION` и синхронизирует поле без дубля.
   - Параллельные триггеры `friend_notify()` на одного получателя: проверка `pg_advisory_xact_lock` и сохранности ровно 50 последних уведомлений без deadlock.
   - Конкурентные `friends_mvp('respond', ..., 'decline')` + `send`: проверка атомарности `friend_request_cooldowns`.

3. **Email-сценарии и Google OAuth Этапа 2 (из `PROJECT_STATUS.md`)**
   - Полная новая регистрация на актуальной сборке Preview с реальной доставкой письма, отказом до подтверждения, возвратом на стенд `/account.html`, проверкой просроченной и повторно использованной ссылки.
   - Настройка отдельного тестового OAuth-клиента Google (`https://udsvbdusippbtoppkteq.supabase.co/auth/v1/callback`, режим тестирования), вход, callback PKCE, загрузка профиля по ID, повторный вход (сейчас провайдер Google на стенде выключен).

После завершения теста на стенде удалить только созданные синтетические дружеские связи/заявки через клиентский API, не удаляя таблицы и журналы.

---

## 4. План безопасного отката (Rollback Considerations)

- **Без разрушительных операций:** при любой регрессии в БД **запрещено** автоматически выполнять `DROP TABLE`, `TRUNCATE`, `DELETE` исторических данных или ручную правку `schema_migrations`.
- **Немедленная локализация инцидента в БД (по отдельному разрешению):**
  ```sql
  revoke execute on function public.friends_mvp(text,text,uuid,text,text) from authenticated, anon, public;
  revoke execute on function public.friend_room(uuid) from authenticated, anon, public;
  revoke execute on function public.play_friend_move(uuid,integer,integer) from authenticated, anon, public;
  revoke execute on function public.friend_notifications(text,uuid) from authenticated, anon, public;
  ```
  Таблицы (`friend_links`, `friend_games`, `friend_rooms`, `friend_notifications`, `friend_request_cooldowns`) и триггеры сохраняются для анализа и аудита; отключение триггеров `friend_link_notice`, `friend_game_notice`, `friend_room_transition` выполняется только отдельным решением.
- **Откат клиента / Preview:** переключиться на предыдущий проверенный коммит в отдельном каталоге, пересобрать Preview и не публиковать клиент 4.2 без совместимой схемы БД.
