import type { ReactNode } from 'react';
import type { Decision } from '../../../shared/types.js';
import { ApprovalCard } from './items/ApprovalCard.js';
import { AssistantMessage } from './items/AssistantMessage.js';
import { ErrorItem } from './items/ErrorItem.js';
import { GuardFlagItem, GuardItem } from './items/GuardItem.js';
import { Receipt } from './items/Receipt.js';
import { LeadStatus } from './items/LeadStatus.js';
import { ToolCall } from './items/ToolCall.js';
import { TurnEnd } from './items/TurnEnd.js';
import { UserMessage } from './items/UserMessage.js';
import type { PaneName } from './toolLabels.js';
import type { Item } from './transcriptModel.js';

export interface ItemContext {
  pending: Set<string>;
  paneName: PaneName;
  decide(approvalId: string, decision: Decision): void;
  onPane(paneId: string): void;
  /** Optional renderer for `[[painel:N]]` references in assistant text (coordinator bar). */
  paneRef?: (n: number) => ReactNode;
  /** Protected-path rules of this worker: which are released and how to release one (agent panes only). */
  /** Opens a command of a receipt in the pane that ran it, at its transcript row. */
  openCommand?(paneId: string, seq: number | undefined): void;
  guard?: { released: string[]; release(rule: string): void; revertFile(path: string): Promise<void> };
  /** Check criteria of the team charter marked now, and how to mark one (team leads only, 0.10). */
  criteria?: { checked: ReadonlySet<string>; check(text: string, checked: boolean): void };
}

/** One transcript item, the same in agent panes and in the coordinator bar. */
export function ItemView({ it, ctx }: { it: Item; ctx: ItemContext }) {
  switch (it.kind) {
    case 'user':
      return <UserMessage text={it.text} thumbs={it.thumbs} from={it.from} onPane={ctx.onPane} />;
    case 'assistant':
      return <AssistantMessage text={it.text} streaming={it.streaming} {...(ctx.paneRef && { paneRef: ctx.paneRef })} />;
    case 'tool':
      return <ToolCall name={it.name} input={it.input} done={it.done} ok={it.ok} output={it.output} paneName={ctx.paneName} />;
    case 'approval':
      return (
        <ApprovalCard
          title={it.title}
          detail={it.detail}
          {...(it.actions && { actions: it.actions })}
          decision={it.decision}
          pending={ctx.pending.has(it.approvalId)}
          onDecide={(d) => ctx.decide(it.approvalId, d)}
        />
      );
    case 'error':
      return <ErrorItem text={it.text} />;
    case 'guard':
      return <GuardItem rule={it.rule} path={it.path} released={it.released || (ctx.guard?.released.includes(it.rule) ?? false)} {...(ctx.guard && { onRelease: () => ctx.guard?.release(it.rule) })} />;
    case 'guardFlag':
      return <GuardFlagItem rule={it.rule} paths={it.paths} {...(ctx.guard && { onRevert: ctx.guard.revertFile })} />;
    case 'receipt':
      return <Receipt commands={it.commands} failed={it.failed} more={it.more} suspicious={it.suspicious} criteria={it.criteria} {...(ctx.criteria && { checks: ctx.criteria })} {...(ctx.openCommand && { onOpen: ctx.openCommand })} />;
    case 'leadStatus':
      return <LeadStatus text={it.text} events={it.events} more={it.more} onPane={ctx.onPane} />;
    case 'turnEnd':
      return <TurnEnd reason={it.reason} durationMs={it.durationMs} ts={it.ts} />;
  }
}
