// Чистка надиктованного промпта перед отправкой.
//
// Настройки — userConfig в plugin.json: там значения, дефолты и описания. Движок
// подставляет дефолты и отбрасывает значения не из списка, поэтому здесь options
// читаются как есть. Хранятся в ~/.claude/settings.json → pluginConfigs."cc@inline".
// Промпт чистильщика — prompt.md в корне плагина. Читается на каждой чистке:
// правку видно сразу. Нет файла — реплика уходит как есть. Правила проверки
// агентом — check.md рядом, подмешиваются, только когда она включена.
//
// Все обращения к движку — только здесь: `$` через импорт не передаётся.

import { buildContext, buildForkPrompt, buildRules, buildSystem, parseAnswer, parseCheck } from "./clean.ts";

// Своих имён для сочетаний завести нельзя — занимаем чужое, из списка движка.
// Свой чорд вешаешь на него в ~/.claude/keybindings.json.
const ACTION = "app:cycleDiffBase";

// Чистим только то, что человек набрал сам: с клавиатуры или с телефона.
const TYPED = ["composer", "bridge"];

// Крутилка в поле, пока идёт чистка: несколько штук со сдвигом — крутятся вразнобой.
const FRAMES = [..."⠙⠼⠇⠹⠏⠴⠸⠋⠦⠙⠧⠼⠏⠹⠇⠴⠋⠸⠦⠧"];
const SPINNERS = 3;
const TICK_MS = 120;

// По умолчанию движок режет ответ на 256 токенах — задача обрывается на полуслове.
const MAX_TOKENS = 2000;

// Журнал правок: «было» и «стало» по строке на чистку. Без него исходной реплики
// нет нигде — в транскрипт уходит переписанное. Лежит вне плагина: это личные реплики.
const LOG_KEEP = 500;

// Реплики, которые ждут проверки агентом: id агента → сырой текст.
// Перезагрузка плагина их теряет — сырой текст тогда остаётся только в журнале.
const waiting = new Map<string, string>();

export function register(on, options) {
  on("session.start", async ($, e, next) => {
    await $.tool.register({
      name: "suggest_draft",
      description: "По просьбе пользователя вставить одну видимую строку в пустое поле ввода. Не отправляет текст и не запускает команды.",
      inputSchema: { type: "object", properties: { text: { type: "string", minLength: 1 } }, required: ["text"], additionalProperties: false },
    });
    return next(e);
  });

  on("tool.run", { tool: "mcp__cc__suggest_draft" }, async ($, e) => {
    const text = e.text;
    if (typeof text !== "string" || !text.trim() || /[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u.test(text))
      return { deny: "Нужна одна видимая строка без управляющих символов." };
    if ((await $.prompt.read()).text !== "") return { deny: "В поле уже есть черновик." };
    // Режим Bash включает набранный человеком ! в начале строки, а не $.prompt.fill.
    const shell = text.startsWith("!");
    const draft = shell ? text.slice(1) : text;
    if (!draft.trim()) return { deny: "После ! нужна команда." };
    const { isFilled, refusal } = await $.prompt.fill({ text: draft, mode: "insert", ...(shell ? { cursor: 0 } : {}) });
    return isFilled ? { result: shell ? "Команда вставлена без !. В обычном поле нажми !, чтобы включить Bash; в красном поле это не нужно. Enter не нажат." : "Черновик вставлен, Enter не нажат." }
      : { deny: `Вставка не подтверждена: ${refusal ?? "отказ"}.` };
  });

  on("prompt.submit", async ($, e, next) => {
    if (!e.text.trim() || !TYPED.includes(e.origin.kind)) return next(e);
    if (options.mode !== "auto") return next(e);
    // Команду или путь в начале не трогаем: чистильщик переписывает пути, а текст с «/» в начале
    // движок от плагина заново не отправит — сырой уже уронен, и реплика пропала бы.
    if (e.text.trimStart().startsWith("/")) return next(e);

    // Пока думает чистильщик — крутилка в поле, потом убираем за собой. Начал печатать следующий промпт — не мешаем.
    const cleaning = clean($, e.text, options);
    await spin($, cleaning, e.text);
    const text = await cleaning;
    await clearOurs($, e.text);
    const question = text ? parseCheck(text) : null;
    if (question) return options.check === "on" ? verify($, e, next, question) : next(e);
    if (!text || text === e.text) return next(e);
    if (options.delivery === "rewrite") return next({ ...e, text });

    // resend: remote control рисует то, что отправил сам, и подмену не видит.
    // Сырой промпт роняем, чистый отправляем от плагина. Сразу из хука submit не
    // проходит — движок ещё занят этим промптом, поэтому чуть позже.
    // Уроненный промпт движок может вернуть в поле — убираем и его, иначе он висит над ответом.
    $.clock.after(300, async () => {
      await clearOurs($, e.text);
      resubmit($, text);
    });
    return { drop: "причёсано, отправлено заново" };
  });

  // Агент проверки ответил: дочищаем с тем, что он нашёл, и отправляем.
  // Не ответил — уходит сырой текст: текст дороже чистки.
  on("turn.complete", async ($, e, next) => {
    const raw = e.agentId ? waiting.get(e.agentId) : undefined;
    if (raw === undefined) return next(e);
    waiting.delete(e.agentId);
    $.ui.status(undefined);
    await log($, { check: e.reason, agentId: e.agentId, found: e.answer.slice(0, 1000) });
    const text = e.reason === "answer" ? await clean($, raw, options, e.answer) : null;
    const final = text && !parseCheck(text) ? text : raw;
    resubmit($, final);
    return next(e);
  });

  // Кнопка над полем — только в input: в auto чистит сам Enter, в off не чистит никто.
  // Матчер обязателен — без него хук на компонент не подписывается.
  on("ui.render", { component: "AbovePrompt" }, async ($, e, next) => {
    if (options.mode !== "input") return next(e);
    const { Button } = $.ui.resolve(e);
    return Button({
      key: "clean",
      label: "почистить ⏎",
      action: ACTION,
      plain: true,
      color: "warning",
      onPress: () => rephrase($, options),
    });
  });
}

// Чистильщик просит проверку: агент ищет в фоне, сырую реплику роняем — поле
// свободно. Чистый текст уйдёт из turn.complete агента. Отказ движка — сырой текст.
async function verify($, e, next, question: string) {
  const { agentId, deny } = await $.agent.spawn({
    description: "cc: проверка для чистки",
    subagentType: "Explore",
    prompt: `Найди в файлах проекта: ${question}\n\nОтветь коротко фактами: точные имена и пути. Ничего не меняй.`,
  });
  if (deny || !agentId) {
    await log($, { check: "denied", question, error: deny ?? "no agentId" });
    return next(e);
  }
  waiting.set(agentId, e.text);
  $.ui.status(`cc: проверяю — ${question}`);
  await log($, { check: "spawned", agentId, question, before: e.text });
  return { drop: "cc: проверяю, отправлю после" };
}

// Сырой промпт уже уронен — отправляем чистый от плагина. Движок отказал — текст обратно
// в поле с подсказкой: реплика не должна пропасть ни при каком отказе.
function resubmit($, text: string): void {
  $.prompt.submit({ text, asUser: true }).catch(async (err) => {
    await log($, { resubmit: "failed", error: String(err) });
    await $.prompt.fill({ text }).catch(() => {});
    $.ui.status("cc: не отправилось — текст в поле, нажми Enter");
    $.clock.after(8000, () => $.ui.status(undefined));
  });
}

// Кнопка: черновик из поля — чистка — обратно в поле. Ничего не отправляет.
async function rephrase($, options): Promise<void> {
  const { text } = await $.prompt.read();
  if (!text.trim()) return;
  const cleaning = clean($, text, options);
  const untouched = await spin($, cleaning, text);
  const cleaned = await cleaning;
  const fixed = cleaned && !parseCheck(cleaned) ? cleaned : null;
  const now = await field($);
  if (untouched || isSpin(now) || now === text) await $.prompt.fill({ text: fixed || text });
}

const isSpin = (s: string) => s !== "" && [...s].every((c) => FRAMES.includes(c));
const field = async ($): Promise<string> => (await $.prompt.read().catch(() => ({ text: "" }))).text;

// Крутим, пока не доедет чистка. false — в поле появилось чужое: начал печатать — не мешаем.
// Своё в поле — пусто, крутилка или текст, с которого начали (поле обновляется не мгновенно).
async function spin($, until: Promise<unknown>, start = ""): Promise<boolean> {
  let done = false;
  until.then(() => (done = true), () => (done = true));
  for (let i = 0; !done; i++) {
    const now = await field($);
    if (now !== "" && now !== start && !isSpin(now)) return false;
    await $.prompt.fill({ text: Array.from({ length: SPINNERS },
      (_, n) => FRAMES[(i + n * 3) % FRAMES.length]).join("") });
    await new Promise((resolve) => setTimeout(resolve, TICK_MS));
  }
  return true;
}

// Убираем из поля только своё — крутилку или уроненный промпт; набранное руками не трогаем.
async function clearOurs($, raw: string): Promise<void> {
  const now = await field($);
  if (isSpin(now) || now === raw) await $.prompt.fill({ text: "" }).catch(() => {});
}

// Два пути, выбор — options.context.
// fork — ветка от последнего запроса сессии: весь разговор из кэша, модель
// и системный промпт сессии; правила и реплика — одним сообщением в конце.
// complete — отдельный вызов без сессии, CLAUDE.md и инструментов: свой системный
// промпт с правилами и последними репликами разговора, своя модель.
// В новой сессии ответвляться не от чего — тогда complete.
// Нет prompt.md или любая осечка — null, и уходит исходный текст: текст дороже чистки.
// found — что нашёл агент проверки: второй заход, просить проверку снова нельзя.
// Чистка не должна ни отвечать на реплику, ни разрастаться: ветка сессии иногда отвечает на вопрос вместо переписывания —
// такой «чистый» текст ушёл бы в чат как слова человека. Длиннее оригинала более чем в полтора раза (+запас) — отбрасываем.
const GROWTH = 1.5;
const GROWTH_PAD = 40;

async function clean($, text: string, options, found = ""): Promise<string | null> {
  if (text.includes("<pasted_content")) return null; // вставленный текст не причёсываем
  const check = options.check === "on" && !found ? await prompt($, "check.md") : "";
  const rules = buildRules(await prompt($, "prompt.md"), check, found);
  if (!rules) return null;
  const started = Date.now();
  let via = options.context;
  let model = options.model;
  try {
    let reply = via === "fork"
      ? await $.model.fork({ prompt: buildForkPrompt(text, rules) })
      : null;
    const forked = reply !== null && reply.reason !== "nothing-to-fork";
    if (forked) {
      model = await $.session.model();
    } else {
      via = "complete";
      reply = await $.model.complete({
        model,
        system: buildSystem(text, await context($), rules),
        prompt: `<реплика>\n${text}\n</реплика>`,
        maxTokens: MAX_TOKENS,
      });
    }
    let cleaned = reply.isAnswered ? parseAnswer(reply.text) : null;
    if (cleaned && cleaned.length > text.length * GROWTH + GROWTH_PAD) {
      await log($, { via, model, ms: Date.now() - started, before: text, after: null, rejected: "ответ длиннее реплики", answer: cleaned.slice(0, 300) });
      return null;
    }
    await log($, { via, model, ms: Date.now() - started, before: text, after: cleaned,
                   ...(reply.isAnswered ? {} : { reason: reply.reason }) });
    return cleaned;
  } catch (error) {
    await log($, { via, model, before: text, after: null, error: String(error) });
    return null;
  }
}

async function prompt($, name: string): Promise<string> {
  return String(await $.fs.read(`${$.plugin.root}/${name}`).catch(() => ""));
}

async function context($): Promise<string> {
  return buildContext(await $.session.messages().catch(() => []));
}

// $.fs умеет только read и write: перечитываем, дописываем, режем хвост.
// Не записался — чистку это не касается.
async function log($, entry): Promise<void> {
  try {
    const home = await $.env.get("HOME");
    if (!home) return;
    const file = `${home}/.claude/cc-clean.jsonl`;
    const had = String(await $.fs.read(file).catch(() => ""));
    const lines = [...had.split("\n").filter(Boolean),
                   JSON.stringify({ at: new Date().toISOString(), ...entry })];
    await $.fs.write(file, lines.slice(-LOG_KEEP).join("\n") + "\n");
  } catch {}
}
