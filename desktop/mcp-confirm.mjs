// The box that stands between a form in the page and a command that runs on
// this machine. Everything here is plain text for a native dialog: the page
// cannot draw over it, change it, or click it.

const TEXT = {
  pt: {
    message: (name) => `Adicionar o conector "${name}"?`,
    warning:
      'Este comando roda neste computador, com o seu usuário, toda vez que um bot usar o conector. Adicione só se você sabe o que ele faz.',
    description: 'Descrição',
    command: 'Comando',
    node: '(node = o Node que vem com o Trama)',
    args: 'Argumentos',
    env: 'Variáveis',
    none: 'nenhum',
    noneEnv: 'nenhuma',
    cancel: 'Cancelar',
    add: 'Adicionar',
  },
  en: {
    message: (name) => `Add the connector "${name}"?`,
    warning: 'This command runs on this computer, as your user, every time a bot uses the connector. Add it only if you know what it does.',
    description: 'Description',
    command: 'Command',
    node: '(node = the Node that comes with Trama)',
    args: 'Arguments',
    env: 'Variables',
    none: 'none',
    noneEnv: 'none',
    cancel: 'Cancel',
    add: 'Add',
  },
};

// Everything that cannot be seen or that changes how its neighbours are drawn: control and format
// characters, unassigned and private ones, lone surrogates, every space but the plain one, combining
// marks and variation selectors, and the few letters that are drawn as nothing.
const HIDDEN = /[\p{C}\p{M}\p{Zl}\p{Zp}\u00a0\u1680\u2000-\u200a\u202f\u205f\u3000\u115f\u1160\u2800\u3164\uffa0]/gu;

/** A text as the box shows it: between marks, with every character that cannot be seen written as its code. */
export function visible(text) {
  return `«${text.replace(HIDDEN, (char) => `\\u{${char.codePointAt(0).toString(16)}}`)}»`;
}

const isText = (value) => typeof value === 'string';

/**
 * Reads what the page sent once, into plain values of the expected types.
 * Null when the shape is wrong. Nothing is trimmed: the core judges the values,
 * and what is shown is exactly what is sent.
 */
export function normalizeMcpInput(raw) {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) return null;
  const name = raw.name;
  const command = raw.command;
  const description = raw.description ?? '';
  const args = raw.args ?? [];
  const env = raw.env ?? {};
  if (!isText(name) || !isText(command) || !isText(description)) return null;
  if (!Array.isArray(args)) return null;
  const plainArgs = [...args];
  if (!plainArgs.every(isText)) return null;
  if (typeof env !== 'object' || env === null || Array.isArray(env)) return null;
  const plainEnv = {};
  for (const key of Object.keys(env)) {
    const value = env[key];
    if (!isText(value)) return null;
    plainEnv[key] = value;
  }
  return { name, description, command, args: plainArgs, env: plainEnv };
}

/** The native box for one server. `input` is what `normalizeMcpInput` returned. */
export function mcpConfirmBox(input, lang) {
  const t = TEXT[lang] ?? TEXT.en;
  const args = input.args.length === 0 ? `${t.args}: ${t.none}` : [`${t.args} (${input.args.length}):`, ...input.args.map((arg, index) => `${index + 1}. ${visible(arg)}`)].join('\n');
  const names = Object.keys(input.env);
  const env = names.length === 0 ? `${t.env}: ${t.noneEnv}` : [`${t.env} (${names.length}):`, ...names.map((name) => `${visible(name).slice(1, -1)}=${visible(input.env[name])}`)].join('\n');
  const command = [`${t.command}:`, visible(input.command), ...(input.command === 'node' ? [t.node] : [])].join('\n');
  return {
    message: t.message(visible(input.name).slice(1, -1)),
    // The description is listed in the window afterwards, so it is confirmed here too.
    detail: [t.warning, command, args, env, ...(input.description === '' ? [] : [`${t.description}:\n${visible(input.description)}`])].join('\n\n'),
    buttons: [t.cancel, t.add],
    defaultId: 0,
    cancelId: 0,
    confirmId: 1,
  };
}

/** After a "no", how long the page waits before it can open the box again: a loop of boxes must not wear a person down. */
const QUIET_AFTER_NO_MS = 2_000;

/**
 * The whole path from "the page asked" to "the core was told", with the
 * native box in the middle. `ask(box, context)` shows the box and resolves
 * with the index of the button. The page gets back only the outcome.
 */
export function createMcpAdder({ fetch, ask, config, shellToken, now = Date.now, log = console.error }) {
  let open = false;
  let quietUntil = 0;
  return async function addMcpServer(raw, lang, context) {
    const input = normalizeMcpInput(raw);
    if (!input) return { ok: false, error: 'invalid_mcp_server' };
    const core = config();
    const secret = shellToken();
    if (!core || !secret) return { ok: false, error: 'failed' };
    if (open || now() < quietUntil) return { ok: false, error: 'busy' };
    open = true;
    try {
      const headers = { Authorization: `Bearer ${core.token}`, 'Content-Type': 'application/json' };
      // One text for the check, the box and the addition.
      const body = JSON.stringify(input);
      // Refused before anyone is asked: a box for something the core would not take is noise.
      const check = await fetch(`${core.apiBase}/mcp-servers/check`, { method: 'POST', headers, body });
      if (!check.ok) return { ok: false, error: 'failed', ...(await check.json().catch(() => ({}))) };

      const box = mcpConfirmBox(input, lang === 'pt' ? 'pt' : 'en');
      const response = await ask(box, context);
      if (response !== box.confirmId) {
        quietUntil = now() + QUIET_AFTER_NO_MS;
        return { ok: false, error: 'cancelled' };
      }

      const added = await fetch(`${core.apiBase}/mcp-servers`, { method: 'POST', headers: { ...headers, 'X-Trama-Shell': secret }, body });
      const result = await added.json().catch(() => ({}));
      return added.ok ? { ok: true, server: result.server } : { ok: false, error: 'failed', ...result };
    } catch {
      // The error itself is not logged: it could carry a header.
      log('trama: could not add the MCP server');
      return { ok: false, error: 'failed' };
    } finally {
      open = false;
    }
  };
}
