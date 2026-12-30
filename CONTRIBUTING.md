# Как развивать Paxwave на своём компьютере

```bash
git clone https://github.com/ruslan-omarov/paxwave.git
cd paxwave
npm ci
npm start
```
Нужен Node.js 22.13+. Свой сервер и аккаунты не нужны.

## Разработка вместе с AI
Откройте папку в Claude Code, Codex или Cursor: правила для них в [AGENTS.md](AGENTS.md).
Сгенерированный код проверяйте так же, как свой.

## Свой навык без программирования
Положите файл `что-угодно.json` в папку `skills` внутри данных приложения
(macOS: `~/Library/Application Support/Paxwave/skills/`):
```json
{ "title": "Найти тендерные сроки", "scope": "page", "prompt": "Выпиши все даты и сроки." }
```
`scope`: `page`, `tabs`, `memory` или `none`.

## Перед pull request
`npm test` и `npm run test:e2e` должны проходить. Новая функция приходит с тестом.
Не добавляйте телеметрию и код под AGPL/GPL.
