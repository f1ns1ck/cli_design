# AI Design Canvas for Codex — техническое задание v2

**Статус на 14 декабря 2026 года.** В версии 0.6.0 реализованы P5.5 и P6. Для 0.6.2 собран Windows ZIP и проверено обновление с 0.6.0. [Отчёт A01–A13](docs/host-compatibility.md) включает проверки через Codex `app-server` и Chromium. Автоматическое открытие нативной вкладки справа, работа с чатом в окне Desktop и полный перезапуск клиента требуют проверки. Gate B подтверждён во встроенном браузере раннего прототипа. Этот план заменяет прежний план портирования Open CoDesign.

## 0. Цель и обязательные ограничения

Создать бесплатный локальный плагин для Codex Desktop, который превращает обычный чат Codex в дизайн-рабочую среду наподобие Claude Design: слева родной чат, справа бесконечный холст с живыми редактируемыми макетами сайтов и приложений.

- Единственный ИИ-агент — уже авторизованный Codex. Используются его штатные возможности и доступные лимиты.
- Нет отдельной авторизации, API-ключей, платных функций плагина, LLM backend, прокси к модели, Electron-оболочки или собственного чата.
- Нативное открытие и сохранение правой панели — целевое требование. Не выдавать отдельное окно или inline-виджет за выполненное требование.
- Бесконечный холст — ядро продукта, а не второстепенный режим preview. Каждая страница, мобильная версия и вариант дизайна — отдельный artboard на общем холсте.
- Код генерирует и изменяет Codex. Плагин управляет холстом, проектами, изолированным рендером, выбором элементов, комментариями, вопросами и историей.
- Windows — первая целевая ОС. Все данные локальные; интернет нужен самому Codex и для первоначальной установки зависимостей, но плагин не должен обращаться к внешним LLM или телеметрии.
- Новый самостоятельный репозиторий `ai-design-canvas`, не форк Open CoDesign. MIT для собственного кода при совместимости всех заимствований.

## 1. Пользовательский сценарий

1. Установить плагин из локального marketplace Codex. Открыть workspace и обычный чат.
2. Написать: «Сделай макет сайта для платформы управления ИИ».
3. Skill запускает `canvas_open` / `canvas_create_project`, хост открывает панель (если подтверждена поддержка). Справа пустой dot-grid и форма уточнений: назначение, стиль, тема, число вариантов, нужные страницы и устройства.
4. Выбрать Tech / Dark / 1 вариант, страницы Home, Pricing и Dashboard, при необходимости mobile. Не спрашивать уже указанные параметры. Не блокировать работу на необязательных вопросах; предложить defaults.
5. Подтвердить brief. При поддержке MCP Apps `ui/message` отправить явное сообщение пользователя в текущий чат; иначе показать инструкцию написать «Продолжай» в родном чате. Не ожидать ответа в зависшем MCP-вызове.
6. Codex читает brief, формирует `DESIGN.md`, создаёт общий набор токенов, компоненты и страницы, регистрирует artboards. Они появляются по мере успешной сборки; не нужно ждать готовности всего сайта.
7. Перемещаться по сетке, масштабировать, перетаскивать и менять размеры artboards, сравнивать страницы. В preview можно кликать по рабочим кнопкам. В inspect можно выбрать элемент, отметить его и написать в родном чате «Сделай эту кнопку крупнее». Codex читает selection и редактирует соответствующий исходник.
8. Перезагрузить Codex, открыть сохранённый холст, продолжить работу. Экспортировать исходный проект или конкретный экран.

Пример расположения (координаты в world-space, CSS px):

```text
                  Tech / Dark / Variant 1
    ┌─────────────────┐   ┌─────────────────┐
    │ Home 1440×900   │   │ Pricing1440×900 │
    │ (0, 0)          │   │ (1560, 0)       │
    └─────────────────┘   └─────────────────┘
    ┌─────────────────┐   ┌───────┐  ┌──────────────┐
    │ Dashboard       │   │ Home  │  │ Design tokens│
    │ (0, 1020)       │   │ Mobile│  │ (optional)   │
    └─────────────────┘   └───────┘  └──────────────┘
```

Один вариант = одна визуальная концепция, а не одна страница. Вариант может содержать много связанных страниц и breakpoints.

## 2. Что переиспользовать, а что написать самим

### Основной кандидат — Open Canvas

https://github.com/hanyuancheung/open-canvas

По README репозиторий MIT, содержит бесконечную рабочую область, React-секции с координатами и размером, масштабирование, мини-карту, инспектор, hot reload и агентные skills. Это гораздо ближе к задаче, чем портирование отдельного AI-дизайн приложения.

Сначала клонировать upstream отдельно для исследования. Зафиксировать SHA, проверить LICENSE, зависимости, актуальность README, сборку и фактический API. Документация предупреждает, что npm-пакеты могут быть не опубликованы; не полагаться на `npx` до проверки. При необходимости использовать исходники как pinned vendor/workspace packages.

Переиспользовать, если совместимо:
- камеру world-space, zoom/pan, dot-grid, sections, minimap, fit-to-view;
- выбор/перетаскивание и механизм комментариев, где доступны;
- идеи agent skills и экспорта.

**Не использовать без изменений** исполнение произвольного React-кода в одном DOM с привилегированным UI. Наши artboards должны быть изолированы. Если отделение визуального движка требует слишком много изменений, реализовать лёгкую DOM-камеру самостоятельно: CSS transform для world layer, Pointer Events и собственная модель artboards. Не тратить время на перенос всей whiteboard/презентационной инфраструктуры.

### Open CoDesign — необязательный источник материалов

https://github.com/OpenCoworkAI/open-codesign

Изучить исключительно полезные дизайн-скиллы, правила визуальной композиции, доступности, типографики, дизайн-систем и при необходимости шаблоны. Не включать runtime, UI, pi-agent, providers, Electron, авторизацию или SDK моделей как обязательные зависимости. Если материалы не подходят, написать собственные skills. Сохранять авторство и лицензии каждого заимствованного файла, проверить лицензии ассетов отдельно.

### Не строить Figma с нуля

Холст хранит пространственные рамки, а содержимое рамок — реальные HTML/CSS/React-приложения. В MVP ручное редактирование касается координат, размеров, названия и выбора. Изменения внутренней структуры выполняет Codex в исходниках. Полноценный векторный редактор, дизайн-DSL и произвольная ручная правка DOM не нужны.

## 3. Этап 0 — обязательный технический spike Codex Desktop

Ключевой риск: публичный MCP Apps протокол поддерживает UI, но наличие конкретной правой панели, автоматического открытия и её жизненный цикл зависят от хоста. Документация UI OpenAI ориентирована в том числе на ChatGPT; не предполагать полную идентичность Codex. Этот этап выполнить до заимствования canvas и написания основного редактора.

1. Зафиксировать версии Codex Desktop, CLI (если установлен), Node, ОС. Прочитать актуальные официальные docs по plugins, локальным stdio MCP и MCP Apps.
2. Создать минимальный локальный TypeScript MCP server с `canvas_open` и `canvas_ping`. Зарегистрировать ресурс `ui://design-canvas/app.html`, MIME `text/html;profile=mcp-app`, метаданные `_meta.ui.resourceUri` через официальный SDK/ext-apps.
3. UI PoC: dot-grid, две статические рамки, кнопка «Ping», форма Tech/Dark/1, демонстрационный безопасный iframe. Проверить `tools/call` из UI, передачу результата, сохранение brief.
4. Проверить текущий документированный способ открытия именно правой панели и её persistence при следующем сообщении. Проверить возможность `ui/message` и `ui/update-model-context`, если хост объявляет соответствующие capabilities. Не придумывать API, не опираться на недокументированные внутренние методы.
5. Проверить CSP и вложенный изолированный рендер, ограничение размеров, доступность локальных ресурсов и периодическое получение состояния. Проверить, может ли Codex писать файлы, пока панель открыта.
6. Установить через локальный marketplace по актуальному manifest, затем перезапустить клиент, повторить сценарий.
7. Записать `docs/host-compatibility.md`: версии, результаты операций, скриншоты, ограничения и выбранный transport.

**Gate A:** подтверждено открытие панели справа и работа двустороннего канала. Продолжать с MCP Apps.

**Gate B:** если MCP Apps UI только inline, проверить официальный встроенный browser/preview Codex, если доступен. Возможна панель с локальным web UI, обслуживаемым HTTP на `127.0.0.1` с защищённой сессией (не LLM proxy), MCP остаётся агентным интерфейсом. Убедиться, что панель действительно внутри Codex, а не внешний браузер.

**Gate C:** если оба способа не обеспечивают правую панель, зафиксировать блокер и предложить варианты пользователю. Не переписывать закрытый клиент, не патчить Electron и не подменять требование отдельным приложением. Можно продолжать независимую разработку core только после согласования изменения UX.

## 4. Архитектура

```text
Codex Desktop
  ├─ Родной чат + Codex agent + bundled Design Skill
  │     ├─ штатное чтение/запись исходников workspace
  │     └─ MCP tools (stdio)
  │             ↓
  │      Local MCP Server
  │       ├─ project/state service
  │       ├─ artboard registry / selection / brief
  │       ├─ watcher / renderer / diagnostics
  │       └─ local storage / snapshots
  │             ↑↓ host bridge / supported transport
  └─ Правая панель: Canvas UI
        ├─ toolbar + viewport + dot-grid + camera
        ├─ artboards (world-space)
        │    └─ sandboxed HTML/React preview per artboard
        ├─ inspector + brief + comments
        └─ minimap / fit / export
```

UI не вызывает модели. MCP-сервер тоже не вызывает модели. UI общается через host bridge; файловые операции, сборка и доступ к локальному проекту — на сервере. Codex остаётся единственным владельцем агентного цикла.

### Стек (предложение, проверить совместимость на этапе 0)

TypeScript strict, React, Vite, pnpm workspaces, Node.js поддерживаемой LTS, Zod, Zustand для локального UI при необходимости, `@modelcontextprotocol/sdk`, `@modelcontextprotocol/ext-apps`, esbuild для простых локальных React-бандлов, Vitest и Playwright. Не добавлять тяжёлую графическую библиотеку до проверки Open Canvas. Использовать DOM, а не растровый `<canvas>` для живых страниц. Lockfile обязателен. Без CDN и скрытых сетевых запросов из plugin UI.

## 5. Структура репозитория (целевая)

```text
ai-design-canvas/
  AGENTS.md
  IMPLEMENTATION_PLAN.md
  README.md
  LICENSE
  THIRD_PARTY_NOTICES.md
  package.json
  pnpm-workspace.yaml
  .agents/plugins/marketplace.json  # если подходит текущему формату
  plugin/
    plugin.json                    # или совместимый manifest Codex
    mcp.json                       # либо .mcp.json для compatibility layout
    skills/design-canvas/SKILL.md
    skills/design-canvas/references/
    dist/                          # собранный server и UI для установки
  packages/
    contracts/                     # Zod schemas, model, errors
    canvas-core/                   # camera, geometry, placement, selection
    canvas-ui/                     # React, inspector, brief, artboards
    mcp-server/                    # tools, resources, workspace service
    preview-runtime/               # bundling, isolation, bridge
  vendor/                          # только реально переиспользованный код
  fixtures/nexus/                  # Tech / Dark / 1, несколько страниц
  tests/e2e/
  scripts/
  docs/host-compatibility.md
  docs/architecture.md
  docs/decisions/
```

Не смешивать portable `plugin.json`/`mcp.json` с compatibility `.codex-plugin/plugin.json`/`.mcp.json` без проверки схем. Локальный marketplace и запуск MCP должны работать в установленной копии плагина, а не только в исходном репозитории. Проверить пути Windows, пробелы, кириллицу, отсутствие зависимостей от текущей shell. MCP stdout — только протокол, логи stderr.

### Формат workspace пользователя

```text
.design-canvas/projects/nexus/
  project.json          # версия схемы, brief, artboards, revision
  DESIGN.md             # дизайн-система, правила
  src/
    tokens.css
    components/
    pages/Home.tsx
    pages/Pricing.tsx
    pages/Dashboard.tsx
  assets/
  snapshots/            # ограниченная история
```

Кэш сборок и служебное состояние вынести отдельно, исключить из Git по умолчанию. При наличии действующего frontend-проекта поддержать импорт/привязку исходников позже, не переписывать пользовательский проект. Первое MVP — изолированный sandbox дизайна. Источник истины для рамок — project.json, для содержимого — исходники. Не хранить токены авторизации или чат.

## 6. Модель данных

```ts
type Brief = {
  prompt: string;
  style: 'tech' | 'minimal' | 'editorial' | 'custom';
  theme: 'dark' | 'light' | 'custom';
  variants: number; // MVP = 1, не путать со страницами
  screens: string[];
  devices: ('desktop' | 'tablet' | 'mobile')[];
  audience?: string;
  language?: string;
  notes?: string;
};
type Artboard = {
  id: string;
  name: string;
  pageId: string;
  variantId: string;
  device: 'desktop' | 'tablet' | 'mobile' | 'custom';
  x: number; y: number; width: number; height: number;
  entry: string; // relative path or validated entry key
  zIndex: number;
  status: 'pending' | 'building' | 'ready' | 'error';
  previewRevision?: number;
};
type CanvasProject = {
  schemaVersion: 1;
  id: string; name: string; revision: number;
  brief: Brief;
  artboards: Artboard[];
};
type Camera = { x: number; y: number; zoom: number };
type Selection = {
  projectId: string;
  artboardId: string;
  previewRevision: number;
  elementId?: string;
  tag?: string; text?: string; selector?: string;
  sourceHint?: string; // hint only, verify against source
  bounds?: { x: number; y: number; width: number; height: number };
};
```

Валидация всех данных на границах. IDs стабильны. Камера/выбор — UI/session state, геометрия рамок — persistent state. Координаты могут быть отрицательными. Размеры и zoom ограничены разумными пределами. Ревизии монотонны; изменения metadata используют expectedRevision. Статус сборки не должен откатывать пользовательские координаты.

## 7. Canvas: обязательный функционал MVP

- Бесконечная визуальная dot-grid на всём viewport, масштаб/смещение сетки совпадает с камерой. CSS background, без гигантского физического DOM.
- Pan: Space + drag, средняя кнопка, touch/trackpad при наличии. Wheel/trackpad gestures с предсказуемым управлением. Zoom вокруг курсора, кнопки +/- и Fit All. Не перехватывать прокрутку внутри работающего сайта в режиме Preview.
- World transform: `screen = world * zoom + offset`; inverse для drag/resize. Zoom вокруг точки курсора: `world = (cursor - offset) / oldZoom`, `newOffset = cursor - world * newZoom`.
- Artboards: заголовок вне iframe, прямоугольная рамка, выделение, drag за header, resize handles, duplicate, delete с подтверждением; свободная раскладка. Не пересоздавать iframe при каждом pan/zoom.
- Пресеты viewport: desktop 1440×900, tablet 768×1024, mobile 390×844; custom размеры. Responsive preview определяется внутренней шириной artboard, а не масштабом камеры.
- Auto-layout: новые рамки размещаются рядом с существующими с зазором 120 world px, не перекрывают вручную размещённые. Учитывать варианты, группы страниц и breakpoint. Команда Arrange не выполняется без явной просьбы.
- Режимы Select/Inspect и Preview. В Select перемещения работают по frame chrome, а click внутри рендера передаёт контекст выделенного DOM-элемента. В Preview работают нативные контролы и навигация макета.
- Мини-карта и Fit selection желательны на MVP, если есть готовая реализация. При сложностях с мини-картой перенести её после базового рабочего холста.
- Persist artboards and camera. При закрытии/повторном открытии восстановить расположение и последний проект. Для больших проектов lazy mount/preview thumbnails позже; MVP проверить хотя бы 6 живых рамок.
- Навигация: toolbar с названием проекта, кнопками добавления artboard, выбором режима, масштабом, fit, export и состоянием сборки. Панель должна работать при узкой ширине, не дублировать чат.

## 8. MCP-контракт (предлагаемые имена)

Инструменты разделены на агентные и UI-only, если хост поддерживает соответствующую visibility. Для всех mutations валидировать projectId, относительные пути, ревизию, права workspace. Ответы — небольшой structuredContent и человеческий summary. Ошибки типизированы (NOT_FOUND, CONFLICT, BUILD_FAILED, INVALID_INPUT, HOST_UNSUPPORTED). Ресурс UI привязывается к открывающему инструменту; не создавать новую панель на каждом обновлении.

| Tool | Вход | Результат |
|---|---|---|
| `canvas_open` | projectId? | список/активный проект + UI |
| `canvas_create_project` | name, prompt, brief? | projectId, revision |
| `canvas_get_state` | projectId, sinceRevision? | metadata, changes, diagnostics |
| `canvas_set_brief` | projectId, brief, expectedRevision | revision, accepted brief |
| `canvas_add_artboard` | projectId, name, pageId, entry, viewport, x?, y?, variantId | artboard, revision |
| `canvas_update_artboard` | projectId, artboardId, patch, expectedRevision | updated frame |
| `canvas_remove_artboard` | projectId, artboardId, expectedRevision | metadata only; no source deletion by default |
| `canvas_arrange` | projectId, layout, expectedRevision | new positions |
| `canvas_refresh` | projectId, artboardIds? | build results, preview revisions |
| `canvas_get_preview` | projectId, artboardId, revision? | safe renderer payload/asset references |
| `canvas_set_selection` | Selection | current selection |
| `canvas_get_selection` | projectId | selection / null / stale status |
| `canvas_snapshot` | projectId, label | snapshotId |
| `canvas_restore` | projectId, snapshotId, expectedRevision | restore summary |
| `canvas_export` | projectId, format: source-zip / html, artboardIds? | local output path |

Later: `canvas_get_screenshot` (MCP image content), `canvas_add_comment`, `canvas_get_comments`, `canvas_clone_variant`, `canvas_link_artboards`, design token editor. No fake screenshot or simulated build success. Agent uses native Codex file tools rather than duplicating arbitrary file edit or shell tools inside MCP.

### Example workflow (pseudocode, not executable MCP syntax)

```text
canvas_open()
canvas_create_project(name="Nexus AI", prompt="Website design")
canvas_set_brief(style="tech", theme="dark", variants=1, screens=[Home,Pricing,Dashboard])
# Codex writes DESIGN.md, shared tokens, components and pages
canvas_add_artboard(name="Home", entry="src/pages/Home.tsx", viewport=desktop)
canvas_add_artboard(name="Pricing", entry="src/pages/Pricing.tsx", viewport=desktop)
canvas_add_artboard(name="Dashboard", entry="src/pages/Dashboard.tsx", viewport=desktop)
canvas_add_artboard(name="Home / Mobile", entry="src/pages/Home.tsx", viewport=mobile)
canvas_refresh()
# User selects a button in the Home artboard
canvas_get_selection()
# Codex edits the relevant source, watcher rebuilds affected screens
canvas_snapshot(label="Updated CTA")
```

## 9. Рендеринг, обновления, безопасность

- На этапе 0 plain HTML/CSS/JS fixture. Затем React/TSX и общий набор CSS tokens. Использовать проверенный локальный bundler с разрешённым набором dependencies, без выполнения произвольных пользовательских Vite-конфигов, plugins или package scripts по умолчанию.
- Каждый artboard рендерится изолированно в sandboxed iframe или в другом официально поддержанном хостом изолированном surface. Без `allow-same-origin` в одном origin с UI; без Node/IPC, доступа к host bridge, credentials, parent DOM, системным файлам, произвольной сети и навигации. Не ослаблять CSP. Если iframe policy хоста мешает, зафиксировать ограничение в Gate 0.
- Рендер CSS/JS на стадии runtime, а не произвольное выполнение кода Node. Assets локальные, allowlist MIME, ограничение размеров, пути нормализовать. Не разрешать traversal, symlink escape, абсолютные/UNC пути вне workspace. Не считать sandbox заменой проверок доступа.
- Для inspect — минимальный доверенный bootstrap в preview, узкий postMessage протокол, проверка `event.source` конкретного iframe, схемы сообщений, nonce/session при необходимости; opaque origin сам по себе не доказывает доверие. Содержимое artboard считается недоверенным, сообщения не могут инициировать запись, shell или агентный запрос автоматически.
- Выбранный элемент: stable `data-design-id`, tag/text, bounds и безопасный selector; sourceHint через явную instrumentation, не гарантировать точное соответствие DOM и TSX. Выбор помечать stale при изменении previewRevision, агент перепроверяет исходник.
- Сервер: file watcher с debounce, incremental dependency-aware build, последняя валидная версия сохраняется при ошибке. UI получает revision diff polling с backoff, при скрытой панели пауза. Push events только после проверки хоста. Не обновлять camera при HMR.
- При варианте локального HTTP использовать loopback only, случайную ограниченную session capability, проверку Origin/Host, не передавать секреты модели. Это локальный сервер UI, а не прокси к ИИ. По умолчанию stdio + host bridge без HTTP.
- Atomic writes + serialization для project.json, защита от stale revision, журнал изменений metadata, snapshots с ограничением количества/размера. Restore не перезаписывает несвязанные файлы и требует подтверждения разрушительных изменений. Не удалять исходник при удалении последней рамки автоматически.
- Не отправлять никакие данные в сторонние сервисы из плагина. Не читать ~/.codex/auth.json, cookies, переменные API-ключей. Не добавлять платные зависимости, лицензии с коммерческими ограничениями или телеметрию.

## 10. Design Skill (поведение родного Codex)

`skills/design-canvas/SKILL.md`: срабатывает на запросы макетов, UI/UX, прототипов, страниц сайта, dashboard и редактирования холста. Не перехватывает обычные запросы программирования без дизайн-намерения.

1. Открыть canvas рано; найти активный проект либо создать новый. Не создавать дубликаты без причины.
2. Извлечь параметры из запроса, уточнить только важные недостающие. Если указано Tech, Dark, 1 — не спрашивать их снова. Форма — предпочтительный UI, обычный чат — поддерживаемый fallback для ввода, не для самой правой панели.
3. Создать `DESIGN.md`: визуальный характер, палитра и контраст, типографика, spacing, сетка, компоненты, responsive behavior, accessibility. При нескольких страницах использовать общие токены/компоненты.
4. Создавать реальные React/HTML/CSS интерфейсы, не статические картинки. Отображать artboards по мере готовности, а не только в конце.
5. Не делать шаблонный AI-look: бессистемные градиенты, лишние карточки, одинаковые блоки, случайные иконки. Выбирать композицию и типографику исходя из brief. Для Tech Dark использовать темные нейтральные поверхности, осмысленные акценты, читаемые контрасты; не сводить весь стиль к неоново-зелёному.
6. Проверить реальные desktop/mobile размеры и ошибки сборки. Если доступен screenshot tool, посмотреть результат и исправить дефекты. Не выдавать проверку кода за визуальную проверку.
7. При «измени это» прочитать текущий selection, подтвердить актуальность, найти исходник и редактировать его. Сохранить расположение других рамок и общую дизайн-систему.
8. Завершить с рабочим холстом, кратко описать изменённые файлы и реальные результаты тестов. Не добавлять собственную модель/агента.

## 11. Roadmap — конкретные вертикальные срезы

Отметки опираются на [архитектурные решения](docs/architecture.md), [проверку сборки и обновлений](docs/p2.md), [приёмку Windows](docs/p4.md) и [результаты 0.6.2](docs/host-compatibility.md). Прошли 114 тестов Vitest. `pnpm test:codex` проверяет MCP и UI в отдельном профиле, `pnpm test:release 0.6.0` проверяет установку и обновление ZIP с сохранением правок.

### P0. Host integration (blocking)
- [x] Новый repo, git, minimal manifest и MCP server.
- [x] Открывающаяся панель с mock grid/frames, кнопкой MCP и brief через Gate B.
- [x] Проверить `thread` и `fullscreen` в метаданных, доставку контекста, сообщения, отказ и сохранение камеры при закрытии на тестовом хосте MCP Apps.
- [ ] Зафиксировать поддержку right panel, persistence, host messaging и sandbox.
- [x] Документировать Gate A/B/C. Не переходить к большому рефакторингу до результата.

### P1. Canvas core + статический renderer
- [x] Изучить Open Canvas, собрать upstream, проверить license/commit.
- [x] Выбрать vendor reuse либо лёгкую собственную камеру, документировать причины.
- [x] Pan, zoom-to-cursor, grid, fit, 3 artboards, drag, resize, auto-place.
- [x] Сохранение проекта/геометрии, восстановление после перезапуска.
- [x] Изолированные HTML fixtures, проверка pointer modes.
- [x] Тесты coordinate math, negative coords, layout non-overlap, persistence.

### P2. Agent-native generation
- [x] Design Skill, brief form, workspace storage, MCP CRUD.
- [x] React bundling, watcher, preview revisions, diagnostics.
- [x] В пустом проекте проверить регистрацию четырёх рамок с общими исходниками и чтение брифа через `app-server`.
- [ ] Codex из обычного чата создаёт Home/Pricing/Dashboard, один дизайн-вариант; все страницы появляются на общем холсте.
- [x] Добавить responsive artboard той же страницы, общий CSS/tokens.
- [x] Тест: редактирование одного исходника отражается в привязанных artboards, камера не сбрасывается.

### P3. Inspect + iteration
- [x] Selection/Preview toggle, stable ids, highlight overlay, get_selection.
- [x] Исправить передачу запроса Ask Codex через Gate B, проверить комментарии, привязку проекта и отклонение правки после смены выделения.
- [x] В диалоге через `app-server` передать выделение из Chromium и проверить, что Codex изменил нужную из двух одноимённых кнопок на обеих ширинах Home.
- [ ] Native chat follow-up «Сделай эту кнопку крупнее» меняет нужный источник.
- [x] Snapshot/restore, duplicate artboard, export source ZIP.
- [x] Автономный HTML для поддерживаемых TSX-страниц и статических переходов между ними.
- [x] Мини-карта и вписывание группы рамок и аннотаций (0.5.5). Проверка на копии Nexus через `node scripts/test-editor.mjs "<Chromium>" plugin/dist/preview.cjs navigation`.
- [x] Тесты безопасности bridge, traversal, sandbox, stale selection, build failures.

### P4. Packaging / Windows release
- [x] Bundle server/UI, локальный marketplace, установка из чистой копии.
- [x] Перезапуск сервера и обновление без потери данных, запуск с путями с пробелами и кириллицей.
- [x] Не требует auth/API key/отдельного приложения/ручного запуска MCP.
- [x] README: install, usage, troubleshooting, unsupported host capabilities.
- [ ] Полный acceptance test в реальном Codex Desktop.

### P5. После MVP
Несколько независимых вариантов на одном холсте, дерево страниц/слоёв, annotations, связи экранов, screenshots и визуальная самопроверка агентом, импорт существующего проекта, редактируемые design tokens, экспорт PNG/PDF, производительность десятков рамок. Antigravity и другие агенты — отдельные host adapters, если их официальные механизмы поддерживают UI; core остаётся независимым от Codex.

### P5.5. Визуальное редактирование

- [x] Загрузка и замена фото, повторное использование, подгонка, фокус и текстовое описание.
- [x] Flexbox и Grid для контейнеров и дочерних элементов с предпросмотром и записью в TSX.
- [x] Перемещение JSX между контейнерами в одной области видимости, блокировка циклических переносов и отмена.
- [x] Внутренний буфер слоёв, вставка вложенных элементов с новыми идентификаторами и работающими обработчиками.
- [x] Привязка к краям и центрам для рамок, аннотаций, групп и слоёв с отключением по Alt.

### P6. Проекты и экспорт

- [x] Галерея с поиском, создание, переименование и переключение проектов.
- [x] Независимая копия с исходниками, ресурсами и брифом.
- [x] Интерактивный HTML без сети с переходами между связанными страницами.
- [x] React-компонент из одного выбранного слоя в ZIP с зависимостями и стилями.

Для 0.6.0 предусмотрены три изолированных сценария. В `node scripts/test-editor.mjs "<Chromium>" plugin/dist/preview.cjs projects` замените последний аргумент на `layers` для проверки переноса и копирования или `layout` для компоновки и изображений. Все три создают новый пример Nexus во временной папке. `projects` дополнительно открывает экспортированный HTML с отключённой сетью и проверяет работу кнопки.

## 12. Acceptance tests (обязательные для объявления MVP готовым)

| ID | Проверка | Условие успеха |
|---|---|---|
| A01 | Чистая установка | Плагин доступен в Codex; никаких дополнительных аккаунтов/платежей/ключей |
| A02 | Запрос «Создай сайт Tech Dark, 1 вариант» | Открывается панель внутри Codex справа; параметры не переспрашиваются |
| A03 | Неполный brief | Форма/подтверждение сохраняет параметры; Codex продолжает работу без зависшего tool call |
| A04 | Multi-page | Home/Pricing/Dashboard и мобильный экран одновременно на общем холсте |
| A05 | Canvas | Pan/zoom-to-cursor/drag/resize/fit работают, включая отрицательные координаты |
| A06 | Live preview | Изменение TSX/CSS отображается без перезапуска панели, не сбрасывает геометрию |
| A07 | Real viewport | Мобильный artboard использует 390px ширины даже при canvas zoom 35% |
| A08 | Element edit | Выбор CTA, обычный чат Codex, изменение правильного элемента в исходнике |
| A09 | Recovery | Ошибочная сборка показывает диагностику и сохраняет последний успешный preview |
| A10 | Persistence | Закрытие/перезапуск клиента не теряет layout, brief и исходники |
| A11 | Isolation | Preview не имеет доступа к bridge/parent DOM/секретам/запрещённым путям |
| A12 | Export | ZIP содержит рабочие исходники, без credentials/cache; restore не трогает чужие файлы |
| A13 | Windows | Установка и работа в реальном клиенте с пробелами и кириллицей в путях |

Автоматические unit/integration/e2e тесты + ручной отчёт по host-specific операциям. Не объявлять весь MVP готовым на основании браузерного dev preview.

## 13. Команды для старта разработки

PowerShell, в выбранной родительской папке:

```powershell
mkdir ai-design-canvas
cd ai-design-canvas
git init
```

Положить этот файл в корень как `IMPLEMENTATION_PLAN.md`. Открыть папку в Codex Desktop. Не клонировать Open CoDesign как главный репозиторий. Upstream Open Canvas и Open CoDesign исследовать в отдельной временной папке, фиксируя SHA и лицензии.

## 14. Промпт для первого запуска Codex

> Прочитай IMPLEMENTATION_PLAN.md. Создай новый самостоятельный проект AI Design Canvas — бесплатный локальный плагин для Codex Desktop. Главный интерфейс: родной чат Codex слева, справа бесконечный dot-grid canvas с несколькими живыми HTML/React artboards, как в Claude Design. Не форкай Open CoDesign целиком. Изучи https://github.com/hanyuancheung/open-canvas как кандидат на переиспользование canvas core; из https://github.com/OpenCoworkAI/open-codesign возьми только подходящие дизайн-скиллы при совместимой лицензии. Не добавляй собственный LLM backend, API-ключи, авторизацию, прокси к модели, платные функции или отдельное приложение. Начни с P0: актуальная документация, минимальный локальный MCP server и UI с двумя демонстрационными artboards, проверка открытия именно правой панели, обмена данными и безопасного preview. Реализуй реальные файлы и тесты. Сохрани результаты в docs/host-compatibility.md. Если нативная панель недоступна, проверь официальный встроенный preview/browser согласно плану; не придумывай API, явно сообщи блокер. Не делай полноценный canvas до проверки интеграции. После Gate A/B продолжи P1. Фиксируй принятые архитектурные решения, команды и результаты тестирования.

## 15. Проверенные отправные источники и ограничения

Проверено по публичной документации 13 декабря 2026 г., без локального запуска upstream или Codex Desktop:

- Open Canvas: https://github.com/hanyuancheung/open-canvas — README, MIT, React sections, infinite canvas, inspector и agent skills. Проверить совместимость исходников и фактическую доступность npm пакетов.
- Open CoDesign: https://github.com/OpenCoworkAI/open-codesign — MIT, дизайн-методики; необязательный источник материалов.
- OpenAI plugin packaging: https://developers.openai.com/plugins/build/plugins — manifest, local marketplace, compatibility layout.
- OpenAI local plugin guidance: https://developers.openai.com/plugins/deploy/desktop-only
- OpenAI UI: https://developers.openai.com/plugins/build/chatgpt-ui — MCP Apps resource, host bridge; конкретное поведение Codex Desktop подлежит проверке.
- MCP Apps SDK overview: https://apps.extensions.modelcontextprotocol.io/api/documents/overview.html
- MCP Apps capabilities: https://apps.extensions.modelcontextprotocol.io/api/interfaces/app.McpUiHostCapabilities.html

Главный непроверенный факт — возможность открытия постоянной правой панели именно в установленной пользователем версии Codex Desktop. Все названия внутренних модулей, модель данных, инструменты и структура репозитория в этом ТЗ — проектные решения, не готовые API upstream. Не обещать работу на Windows без запуска тестов на реальном клиенте.
