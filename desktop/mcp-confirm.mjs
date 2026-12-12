// The box that stands between a form in the page and a command that runs on
// this machine. Everything here is plain text for a native dialog: the page
// cannot draw over it, change it, or click it.

const TEXT = {
  pt: {
    message: (name) => `Adicionar o conector "${name}"?`,
    warning:
      'Este comando roda neste computador, com o seu usuário, toda vez que um bot usar o conector. Adicione só se você sabe o que ele faz.',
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

// Control characters, invisible ones, and the ones that change the direction of text.
const HIDDEN = /[\u0000-\u001f\u007f-\u00a0\u00ad\u061c\u115f\u1160\u180e\u2000-\u200f\u2028-\u202f\u205f-\u206f\u3000\u3164\ufeff\ufff9-\ufffb]/gu;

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
    detail: [t.warning, command, args, env].join('\n\n'),
    buttons: [t.cancel, t.add],
    defaultId: 0,
    cancelId: 0,
    confirmId: 1,
  };
}
