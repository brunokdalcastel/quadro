import type { AgentId } from './types.js';
import type { RoleSpec, TeamCharter, Topology } from './teamCharter.js';

/** The 8 pillars of an agent team (0.10, G2): status per pillar and the topology suggestion. Pure, no I/O. */

export type PillarId = 1 | 2 | 3 | 4 | 5 | 6 | 7 | 8;
export type PillarState = 'ok' | 'atenção' | 'falta';
/** Wizard step that edits the pillar (1 goal and done, 2 don't and deliverable, 3 topology and roles, 4 memory and limits, 5 review). */
export type WizardStep = 1 | 2 | 3 | 4 | 5;

export interface PillarItem {
  id: PillarId;
  name: string;
  state: PillarState;
  /** Why, in Portuguese, shown in the chip popover. */
  reason: string;
  step: WizardStep;
}

export const PILLAR_NAMES: Record<PillarId, string> = {
  1: 'Objetivo e brief',
  2: 'Papéis e topologia',
  3: 'Contratos e handoff',
  4: 'Contexto e memória',
  5: 'Isolamento e permissões',
  6: 'Verificação',
  7: 'Operação',
  8: 'Humano no comando',
};

export interface PillarContext {
  /** Rules in force for the team (0.8). */
  rules: { retryCap: number; protectedGroups: number; testCommands: string[] };
  /** The team as it is now. */
  team: { implementers: number; isolatedImplementers: number; reviewers: number };
}

const item = (id: PillarId, state: PillarState, reason: string, step: WizardStep): PillarItem => ({ id, name: PILLAR_NAMES[id], state, reason, step });

/** Status of each pillar. Without a charter, only what the 0.8 defaults and the team itself cover counts. */
export function pillarStatus(charter: TeamCharter | undefined, ctx: PillarContext): PillarItem[] {
  const c = charter;
  const roles = c?.roles ?? [];
  const reviewerRoles = roles.filter((r) => r.workerRole === 'reviewer').length;
  const hasCommand = (c?.done ?? []).some((d) => d.kind === 'command');

  // P1
  const p1 = !c || c.goal === ''
    ? item(1, 'falta', 'Sem meta na ficha do time.', 1)
    : c.deliverable === ''
      ? item(1, 'atenção', 'Tem meta, mas falta o formato da entrega.', 2)
      : item(1, 'ok', 'Meta e formato da entrega definidos.', 1);

  // P2
  const p2 = !c
    ? item(2, 'falta', 'Topologia não escolhida (sem ficha).', 3)
    : c.topology !== 'single' && roles.length === 0
      ? item(2, 'atenção', `Topologia "${TOPOLOGY_LABELS[c.topology]}" sem papéis definidos.`, 3)
      : item(2, 'ok', roles.length > 0 ? `${TOPOLOGY_LABELS[c.topology]} com ${roles.length} ${roles.length === 1 ? 'papel' : 'papéis'}.` : 'Um agente só, sem divisão.', 3);

  // P3
  const missingOutput = roles.filter((r) => r.output === '');
  const p3 = roles.length === 0
    ? item(3, 'atenção', 'Só o handoff padrão; nenhum papel com contrato de entrada e saída.', 3)
    : missingOutput.length > 0
      ? item(3, 'atenção', `Papel sem saída definida: ${missingOutput.map((r) => r.title).join(', ')}.`, 3)
      : item(3, 'ok', 'Todo papel tem contrato de saída, e todo worker entrega handoff.', 3);

  // P4
  const p4 = !c
    ? item(4, 'atenção', 'Workers enxutos, mas sem memória do projeto definida.', 4)
    : c.memory === 'none'
      ? item(4, 'atenção', 'Workers não recebem fatos nem decisões do projeto.', 4)
      : item(4, 'ok', c.memory === 'facts' ? 'Workers recebem os fatos do projeto.' : 'Workers recebem fatos e decisões do projeto.', 4);

  // P5
  const isolate = c?.limits.isolate ?? 'never';
  const exposed = ctx.team.implementers > 1 && ctx.team.isolatedImplementers < ctx.team.implementers;
  const prot = `${ctx.rules.protectedGroups} ${ctx.rules.protectedGroups === 1 ? 'grupo protegido' : 'grupos protegidos'}`;
  const p5 = exposed && isolate === 'never'
    ? item(5, 'atenção', `${ctx.team.implementers} implementadores na mesma pasta, sem isolamento.`, 4)
    : !c && ctx.team.implementers <= 1
      ? item(5, 'ok', `Um implementador só; ${prot} e segredos fora do prompt.`, 4)
      : !c
        ? item(5, 'atenção', 'Sem ficha: o 2º implementador não é isolado automaticamente.', 4)
        : isolate === 'never'
          ? item(5, 'atenção', `Isolamento desligado na ficha; ${prot}.`, 4)
          : item(5, 'ok', `Isolamento ${isolate === 'always' ? 'sempre' : 'automático'}; ${prot} e segredos fora do prompt.`, 4);

  // P6
  const reviewers = ctx.team.reviewers + reviewerRoles;
  const p6 = hasCommand || reviewers > 0
    ? item(6, 'ok', [hasCommand ? 'critério de comando no recibo' : '', reviewers > 0 ? 'revisor no time' : '', `teto de ${ctx.rules.retryCap} correções`].filter(Boolean).join(', ').replace(/^./, (s) => s.toUpperCase()) + '.', 1)
    : (c?.done.length ?? 0) > 0 || ctx.rules.testCommands.length > 0
      ? item(6, 'atenção', (c?.done.length ?? 0) > 0 ? 'Só critérios marcados à mão; nenhum comando confere o pronto.' : 'Há comandos de teste nas regras, mas nenhum virou critério de pronto.', 1)
      : item(6, 'falta', `Nenhum critério de pronto nem revisor (só o teto de ${ctx.rules.retryCap} correções).`, 1);

  // P7
  const p7 = c?.limits.tokenBudget !== undefined
    ? item(7, 'ok', `Orçamento de ${c.limits.tokenBudget.toLocaleString('pt-BR')} tokens por tarefa, até ${c.limits.maxParallel} em paralelo.`, 4)
    : item(7, 'atenção', `Sem orçamento de tokens por tarefa; até ${c?.limits.maxParallel ?? 3} workers em paralelo.`, 4);

  // P8
  const p8 = c
    ? item(8, 'ok', `Aprovações, nada de merge e revisão a cada ${c.review.everyTasks} tarefas ou ${c.review.everyDays} dias.`, 5)
    : item(8, 'atenção', 'Aprovações e nada de merge, mas sem revisão periódica do time.', 5);

  return [p1, p2, p3, p4, p5, p6, p7, p8];
}

export function pillarCount(items: PillarItem[]): number {
  return items.filter((i) => i.state === 'ok').length;
}

/** Wizard step of the first pillar that is not ok; 1 when all are. */
export function firstGapStep(items: PillarItem[]): WizardStep {
  const gap = items.find((i) => i.state === 'falta') ?? items.find((i) => i.state !== 'ok');
  return gap?.step ?? 1;
}

export const TOPOLOGY_LABELS: Record<Topology, string> = {
  single: 'Um agente',
  sequence: 'Em sequência',
  parallel: 'Em paralelo',
  review: 'Implementa e revisa',
};

export interface TopologyAnswers {
  /** Does the task change code? */
  changesCode: boolean;
  /** Are there independent parts that can run at the same time? */
  independentParts: boolean;
  /** Is a second opinion wanted? */
  secondOpinion: boolean;
}

export interface TopologySuggestion {
  topology: Topology;
  roles: RoleSpec[];
  reason: string;
}

/** The CLI for a second opinion: another one than the lead's. */
export function otherAgent(lead: AgentId): AgentId {
  return lead === 'codex' ? 'claude' : 'codex';
}

const implementer = (id: string, title: string): RoleSpec => ({
  id,
  title,
  workerRole: 'implementer',
  input: 'Tarefa autocontida com os arquivos e o critério de pronto.',
  output: 'Arquivos alterados, comandos rodados com o código de saída e o que ficou pendente.',
});
const reviewer = (agent: AgentId): RoleSpec => ({
  id: 'revisor',
  title: 'Revisor',
  workerRole: 'reviewer',
  agent,
  input: 'O diff do implementador e o critério de pronto.',
  output: 'Problemas encontrados por gravidade, com arquivo e linha, ou "aprovado".',
});

/** Rule-based suggestion ("the LLM proposes, the rule decides"). In doubt: one agent. */
export function suggestTopology(a: TopologyAnswers, lead: AgentId = 'claude'): TopologySuggestion {
  if (!a.changesCode) {
    return {
      topology: 'single',
      roles: [{ id: 'investigador', title: 'Investigador', workerRole: 'investigator', input: 'A pergunta e onde procurar.', output: 'Resposta com as fontes (arquivo e linha) e o que não foi possível confirmar.' }],
      reason: 'Não muda código: um investigador só de leitura basta.',
    };
  }
  if (a.independentParts) {
    const roles = [implementer('impl-a', 'Implementador A'), implementer('impl-b', 'Implementador B')];
    if (a.secondOpinion) roles.push(reviewer(otherAgent(lead)));
    return {
      topology: 'parallel',
      roles,
      reason: a.secondOpinion
        ? 'Partes independentes: dois implementadores isolados em paralelo e um revisor de outra CLI no fim.'
        : 'Partes independentes: dois implementadores, cada um isolado na sua cópia.',
    };
  }
  if (a.secondOpinion) {
    return { topology: 'review', roles: [implementer('implementador', 'Implementador'), reviewer(otherAgent(lead))], reason: 'Segunda opinião: um implementa, um revisor de outra CLI confere.' };
  }
  return { topology: 'single', roles: [implementer('implementador', 'Implementador')], reason: 'Comece com 1, divida só se precisar.' };
}
