import { resolveRules, RulesFileSchema, QUADRO_GROUP, type EffectiveRules, type RuleSource, type RulesFile } from '../../shared/rules.js';

/** The editable form of the project rules: plain strings the inputs hold, converted from/to `RulesFile`. */

export interface FormGroup {
  name: string;
  /** One path per line. */
  paths: string;
  source: RuleSource;
  /** Created in this form: its name is still editable. */
  isNew?: boolean;
}

export interface RulesForm {
  retryCap: string;
  workerSilentMin: string;
  approvalWaitMin: string;
  groups: FormGroup[];
  /** One command per line. */
  testCommands: string;
}

const lines = (s: string): string[] =>
  s
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => l !== '');

/** The form for rules in force (the stored file, or the draft resolved over the defaults). */
export function formFromRules(r: EffectiveRules): RulesForm {
  return {
    retryCap: String(r.retryCap),
    workerSilentMin: String(r.alarms.workerSilentMin),
    approvalWaitMin: String(r.alarms.approvalWaitMin),
    groups: r.protected.filter((g) => g.name !== QUADRO_GROUP).map((g) => ({ name: g.name, paths: g.paths.join('\n'), source: g.source })),
    testCommands: r.testCommands.join('\n'),
  };
}

/** The form for a draft file. */
export const formFromFile = (file: RulesFile): RulesForm => formFromRules(resolveRules(file));

export type FormResult = { ok: true; file: RulesFile } | { ok: false; error: string };

/** Validates the form with the same schema the daemon uses. */
export function fileFromForm(f: RulesForm): FormResult {
  const int = (s: string): number => (/^\d+$/.test(s.trim()) ? Number(s.trim()) : Number.NaN);
  const names = new Set<string>();
  for (const g of f.groups) {
    const n = g.name.trim().toLowerCase();
    if (n === QUADRO_GROUP) return { ok: false, error: `O grupo "${QUADRO_GROUP}" é fixo e não pode ser editado` };
    if (names.has(n)) return { ok: false, error: `Há dois grupos chamados "${g.name.trim()}"` };
    names.add(n);
    if (lines(g.paths).length === 0) return { ok: false, error: `O grupo "${g.name.trim()}" precisa de ao menos um caminho` };
  }
  const commands = lines(f.testCommands);
  const candidate = {
    version: 1,
    retryCap: int(f.retryCap),
    protected: f.groups.map((g) => ({ name: g.name.trim(), paths: lines(g.paths) })),
    ...(commands.length > 0 && { testCommands: commands }),
    alarms: { workerSilentMin: int(f.workerSilentMin), approvalWaitMin: int(f.approvalWaitMin) },
  };
  const r = RulesFileSchema.safeParse(candidate);
  if (r.success) return { ok: true, file: r.data };
  const i = r.error.issues[0];
  const field = i?.path[0];
  const label: Record<string, string> = { retryCap: 'O teto de correções deve ser um inteiro de 1 a 20', alarms: 'Os alarmes devem ser inteiros de 1 a 240 minutos', protected: 'Grupo de caminhos inválido (nome: letras, números, - e _)' };
  return { ok: false, error: (typeof field === 'string' ? label[field] : undefined) ?? i?.message ?? 'Regras inválidas' };
}
