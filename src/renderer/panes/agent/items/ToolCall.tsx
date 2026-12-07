import { useState } from 'react';
import { Capped } from './Capped.js';
import { Icon } from '../../../components/Icon.js';
import { quadroTool, toolLabel, type PaneName } from '../toolLabels.js';

function show(v: unknown): string {
  if (typeof v === 'string') return v;
  try {
    return JSON.stringify(v, null, 2) ?? '';
  } catch {
    return String(v);
  }
}

/** One-line hint of what the tool is doing (command, file or path). */
function summary(input: unknown): string {
  if (input && typeof input === 'object') {
    const o = input as Record<string, unknown>;
    for (const key of ['command', 'file_path', 'path', 'pattern', 'url']) {
      const v = o[key];
      if (typeof v === 'string') return v.split('\n')[0]?.slice(0, 120) ?? '';
    }
  }
  return '';
}

interface Props {
  name: string;
  input: unknown;
  done: boolean;
  ok: boolean;
  output: string;
  paneName?: PaneName | undefined;
}

export function ToolCall({ name, input, done, ok, output, paneName }: Props) {
  const [open, setOpen] = useState(false);
  return (
    <div className={`ag-item ag-tool${done && !ok ? ' failed' : ''}`}>
      <button className="ag-tool-head" onClick={() => setOpen((v) => !v)}>
        <Icon name="wrench" size={12} className={`ag-tool-icon${done ? '' : ' running'}`} />
        <strong>{toolLabel(name, input, paneName)}</strong>
        <span className="ag-tool-sum">{quadroTool(name) !== undefined ? '' : summary(input)}</span>
        {done && !ok && <span className="ag-badge-fail">falhou</span>}
      </button>
      {open && (
        <div className="ag-tool-body">
          <small>entrada</small>
          <Capped text={show(input)} />
          {done && (
            <>
              <small>saída</small>
              <Capped text={output} />
            </>
          )}
        </div>
      )}
    </div>
  );
}

type ToolItem = Omit<Props, 'paneName'> & { key: number };

/** Several consecutive tool calls shown as one line; click to see each one. */
export function ToolGroup({ tools, paneName }: { tools: ToolItem[]; paneName?: PaneName }) {
  const [open, setOpen] = useState(false);
  const running = tools.some((t) => !t.done);
  const failed = tools.filter((t) => t.done && !t.ok).length;
  const last = tools[tools.length - 1];
  return (
    <div className={`ag-item ag-tool ag-tool-group${failed > 0 ? ' failed' : ''}`}>
      <button className="ag-tool-head" onClick={() => setOpen((v) => !v)}>
        <Icon name="wrench" size={12} className={`ag-tool-icon${running ? ' running' : ''}`} />
        <strong>{tools.length} ações</strong>
        <span className="ag-tool-sum">{last ? toolLabel(last.name, last.input, paneName) : ''}</span>
        {failed > 0 && <span className="ag-badge-fail">{failed === 1 ? '1 falhou' : `${failed} falharam`}</span>}
        <Icon name={open ? 'chevronDown' : 'chevronRight'} size={12} className="ag-tool-chev" />
      </button>
      {open && (
        <div className="ag-tool-body">
          {tools.map((t) => (
            <ToolCall key={t.key} name={t.name} input={t.input} done={t.done} ok={t.ok} output={t.output} paneName={paneName} />
          ))}
        </div>
      )}
    </div>
  );
}
