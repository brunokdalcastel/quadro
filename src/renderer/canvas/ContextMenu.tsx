import { useStore } from '../state/store.js';

export function ContextMenu({ projectId }: { projectId: string }) {
  const menu = useStore((s) => s.ui.menu);
  const selection = useStore((s) => s.ui.selection);
  const setMenu = useStore((s) => s.setMenu);
  const createTerminal = useStore((s) => s.createTerminal);
  const createPane = useStore((s) => s.createPane);
  const setAgentDialog = useStore((s) => s.setAgentDialog);
  const setTeamWizard = useStore((s) => s.setTeamWizard);
  const arrange = useStore((s) => s.arrange);
  const createGroup = useStore((s) => s.createGroup);
  if (!menu) return null;
  const at = menu.world;
  const done = (fn: () => void) => () => {
    setMenu(null);
    fn();
  };
  return (
    <div className="ctx" style={{ left: menu.x, top: menu.y }} onPointerDown={(e) => e.stopPropagation()}>
      <button data-testid="ctx-new-terminal" onClick={done(() => void createTerminal(projectId, at))}>Novo terminal</button>
      <button data-testid="ctx-new-guided-team" onClick={done(() => setTeamWizard({ mode: 'new', projectId }))} title="Monta o time em 5 passos com meta, critério de pronto, papéis e limites">Novo time guiado</button>
      <button onClick={done(() => setAgentDialog({ ...at, team: true }))} title="Cria um líder de time que monta e comanda workers de qualquer CLI">Novo time (líder)</button>
      <button data-testid="ctx-new-agent" onClick={done(() => setAgentDialog(at))} title="Um agente solto, para conversar diretamente">Novo agente</button>
      <button onClick={done(() => void createPane({ projectId, kind: 'note', rect: { x: at.x, y: at.y, w: 420, h: 320 }, config: {} }))}>Nova nota</button>
      <button onClick={done(() => void createPane({ projectId, kind: 'label', title: 'Título', rect: { x: at.x, y: at.y, w: 360, h: 60 }, config: {} }))}>Novo título</button>
      <hr />
      <button onClick={done(() => arrange(projectId))}>Arrumar em grade</button>
      <button disabled={selection.length === 0} onClick={done(() => void createGroup(projectId, selection))} title="Shift+clique na barra de título seleciona panes">
        Agrupar selecionados ({selection.length})
      </button>
    </div>
  );
}
