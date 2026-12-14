# Доказательства · без облачных изменений

- Start recoverable 4.2 sprint from verified Friends integration — Проверены git status, worktree list, ls-remote и исходный HEAD. Новых функциональных проверок пока нет.

- Save recovery plan and verified 4.2 sources — SHA и ветка сверены, рабочие изменения старых веток не тронуты.

- A - Require confirmed Friends auth and test the 4.1 migration chain — 16/16 Friends UI, PGlite friends-schema с шестью миграциями 4.1 и Friends, девять операций, grants, RLS и профили. Supabase get_project подтвердил имя и ID. История и каталог — тайм-аут, нет проверки HTTP и двух одновременных транзакций.

- B - Apply selective V4 design to eight public pages and isolated preview — Проверка прежних ID и скриптов на восьми страницах и статических ссылок пройдена. Изоляция Preview 1/1, 21 файл.

- C - Clarify Friends actions and session feedback — Локальный Playwright с тестовыми данными — восемь страниц × 320, 360, 390, 768, 1280, 1440 px. Нет горизонтального переполнения, включая links.html, и пересечения навигации. Проверены Tab, reduced motion, поиск, отправка и приём заявки. Воспроизводимый тест входит в D.

- D - Build and exercise a network-isolated local 4.2 demo — node scripts/quality/check.mjs — 51 JS, 12 HTML, 184 ссылки. tests/ultra-preview.mjs — 48 сочетаний страницы и ширины, 16 снимков, проверка CSP, навигации и Friends, без ошибок выполнения. Сессии имитированы.
