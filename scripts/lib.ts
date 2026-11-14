// Shared helpers for the command-line scripts: flag parsing, --help, and the admin REST client.
import process from 'node:process';

export interface Args {
  _: string[];
  flags: Record<string, string | true>;
}

/** `--name value`, `--name=value` and bare `--flag`; everything else is positional. `bools` never take a value. */
export function parseArgs(argv: string[] = process.argv.slice(2), bools: string[] = []): Args {
  const out: Args = { _: [], flags: {} };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (!a.startsWith('--')) {
      out._.push(a);
      continue;
    }
    const eq = a.indexOf('=');
    const name = eq > 0 ? a.slice(2, eq) : a.slice(2);
    if (eq > 0) out.flags[name] = a.slice(eq + 1);
    else if (bools.includes(name) || name === 'help' || i + 1 >= argv.length || argv[i + 1].startsWith('--')) out.flags[name] = true;
    else out.flags[name] = argv[++i];
  }
  return out;
}

export function helpIfAsked(args: Args, text: string): void {
  if (args.flags.help) {
    console.log(text.trim());
    process.exit(0);
  }
}

export function fail(message: string): never {
  console.error(message);
  process.exit(1);
}

export const num = (v: string | true | undefined, fallback: number): number => {
  const n = typeof v === 'string' ? Number(v) : NaN;
  return Number.isFinite(n) ? n : fallback;
};

export const serverUrl = (): string => (process.env.SERVER_URL ?? `http://localhost:${process.env.PORT ?? 3000}`).replace(/\/+$/, '');

/** Calls the server REST API. Throws with the server's error code on a non-2xx answer. */
export async function api(method: string, route: string, body?: unknown, token?: string, base = serverUrl()): Promise<any> {
  let res: Response;
  try {
    res = await fetch(base + route, {
      method,
      headers: { ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}), ...(token ? { Authorization: `Bearer ${token}` } : {}) },
      body: body !== undefined ? JSON.stringify(body) : undefined,
    });
  } catch {
    throw new Error(`cannot reach the server at ${base} (is it running? set SERVER_URL)`);
  }
  const text = await res.text();
  const type = res.headers.get('content-type') ?? '';
  const data = type.includes('json') && text ? JSON.parse(text) : text;
  if (!res.ok) throw new Error(`${method} ${route} -> ${res.status} ${typeof data === 'string' ? data : (data.error ?? '')}`);
  return data;
}

export const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));

export function percentile(values: number[], p: number): number {
  if (!values.length) return 0;
  const s = [...values].sort((a, b) => a - b);
  return s[Math.min(s.length - 1, Math.floor((p / 100) * s.length))];
}

/** Fixed-width text table. */
export function table(rows: (string | number)[][]): string {
  const widths = rows[0].map((_, i) => Math.max(...rows.map((r) => String(r[i] ?? '').length)));
  return rows.map((r) => r.map((c, i) => String(c ?? '').padEnd(widths[i])).join('  ').trimEnd()).join('\n');
}
