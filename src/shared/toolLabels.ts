/** Short Portuguese labels for tool calls, shared by the chat and the Markdown export. */

/** How each CLI names our MCP tools: Claude `mcp__quadro__x`, Antigravity `mcp_quadro_x`, Codex `quadro.x`. */
const QUADRO_PREFIXES = ['mcp__quadro__', 'mcp_quadro_', 'quadro.'];

/** The bare quadro tool name, or undefined for any other tool. */
export function quadroTool(name: string): string | undefined {
  const p = QUADRO_PREFIXES.find((x) => name.startsWith(x));
  return p === undefined ? undefined : name.slice(p.length);
}

const s = (v: unknown): string => (typeof v === 'string' || typeof v === 'number' ? String(v) : '');

/** Resolves a pane reference (id or number) to a name the user recognises, e.g. its title. */
export type PaneName = (ref: string) => string | undefined;

/** Short Portuguese label for a tool call; the quadro tools get a sentence instead of their raw name. */
export function toolLabel(name: string, input: unknown, paneName?: PaneName): string {
  const a = input && typeof input === 'object' ? (input as Record<string, unknown>) : {};
  const tool = quadroTool(name);
  if (tool === undefined) return name;
  /** The pane's title when known ("Documentador"), else "painel 2"; never a raw internal id. */
  const pane = (key: string, noun = 'painel'): string => {
    const ref = s(a[key]);
    const known = ref ? paneName?.(ref) : undefined;
    if (known) return known;
    return /^\d+$/.test(ref) ? `${noun} ${ref}` : noun;
  };
  switch (tool) {
    case 'list_panes':
      return 'Consultou os painéis';
    case 'list_workers':
      return 'Consultou o time';
    case 'read_pane':
      return `Leu ${pane('paneId')}`;
    case 'spawn_worker':
      return `Abriu o agente "${s(a['title']) || s(a['agent'])}"`;
    case 'send_to_worker':
      return `Enviou para ${pane('workerId')}`;
    case 'wait_for_worker':
      return `Aguardou ${pane('workerId')}`;
    case 'wait_for_any':
      return 'Aguardou o time';
    case 'read_worker_output':
      return `Leu a resposta de ${pane('workerId')}`;
    case 'interrupt_worker':
      return `Interrompeu ${pane('workerId')}`;
    case 'close_worker':
      return `Fechou ${pane('workerId')}`;
    case 'spawn_terminal':
      return 'Abriu um terminal';
    case 'send_terminal_input':
      return `Digitou em ${pane('terminalId', 'terminal')}`;
    case 'read_terminal_output':
    case 'wait_for_terminal_pattern':
      return `Leu ${pane('terminalId', 'terminal')}`;
    case 'close_terminal':
      return `Fechou ${pane('terminalId', 'terminal')}`;
    case 'create_note':
      return `Criou a nota "${s(a['title'])}"`;
    case 'get_team_charter':
      return 'Leu a ficha do time';
    case 'check_done':
      return 'Conferiu os critérios de pronto';
    case 'remember_fact':
      return 'Guardou um fato na memória do projeto';
    case 'record_decision':
      return 'Registrou uma decisão';
    case 'read_project_memory':
      return 'Leu a memória do projeto';
    case 'notify_user':
      return 'Enviou um aviso';
    default:
      return tool.replace(/_/g, ' ');
  }
}
