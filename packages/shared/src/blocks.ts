import { z } from 'zod';
import { FILE_NAME_RE } from './constants';

// The exact `data` shape per block kind. The client renders from these.
const Cell = z.union([z.string(), z.number()]);

export const BLOCK_DATA = {
  text: z.object({ text: z.string() }),
  table: z.object({ columns: z.array(z.string()), rows: z.array(z.array(Cell)) }),
  graph: z.object({
    directed: z.boolean(),
    nodes: z.array(z.object({ id: z.string(), label: z.string().optional() })),
    edges: z.array(
      z.object({ id: z.string().optional(), from: z.string(), to: z.string(), label: z.string().optional() }),
    ),
  }),
  code: z.object({ language: z.string(), source: z.string() }),
  log: z.object({ lines: z.array(z.string()) }),
  hexdump: z.object({ offset: z.number().int().min(0), bytesPerRow: z.number().int().min(1), hex: z.string() }),
  panel: z.object({
    controls: z.array(
      z.object({
        id: z.string(),
        label: z.string(),
        type: z.enum(['switch', 'dial', 'indicator', 'readout']),
        value: z.union([z.string(), z.number(), z.boolean()]),
        unit: z.string().optional(),
      }),
    ),
  }),
  grid: z.object({ cells: z.array(z.array(z.string())), legend: z.record(z.string()).optional() }),
  keyvalue: z.object({ entries: z.array(z.object({ key: z.string(), value: Cell })) }),
  file_link: z.object({
    name: z.string().regex(FILE_NAME_RE),
    size: z.number().int().min(0),
    sha256: z.string().regex(/^[0-9a-f]{64}$/),
    mime: z.string(),
  }),
} as const;

export const BLOCK_KINDS = Object.keys(BLOCK_DATA) as (keyof typeof BLOCK_DATA)[];
export const TierSchema = z.enum(['essential', 'supplemental']);

const base = { id: z.string().min(1), title: z.string(), tier: TierSchema };
const block = <K extends keyof typeof BLOCK_DATA>(kind: K) =>
  z.object({ ...base, kind: z.literal(kind), data: BLOCK_DATA[kind] });

export const BlockSchema = z.discriminatedUnion('kind', [
  block('text'),
  block('table'),
  block('graph'),
  block('code'),
  block('log'),
  block('hexdump'),
  block('panel'),
  block('grid'),
  block('keyvalue'),
  block('file_link'),
]);
export type Block = z.infer<typeof BlockSchema>;
