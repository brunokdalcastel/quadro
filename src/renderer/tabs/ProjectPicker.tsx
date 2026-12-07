import { useEffect, useState } from 'react';
import type { Project } from '../../shared/types.js';
import { daemon } from '../daemon/client.js';
import { useStore } from '../state/store.js';

export function ProjectPicker() {
  const setPicker = useStore((s) => s.setPicker);
  const openProject = useStore((s) => s.openProject);
  const [recent, setRecent] = useState<Project[]>([]);

  useEffect(() => {
    void daemon.call('projects.recent', { limit: 15 }).then(setRecent).catch(() => undefined);
  }, []);

  const browse = async (): Promise<void> => {
    const path = await daemon.pickFolder();
    if (path) await openProject(path);
  };

  return (
    <div className="modal-backdrop" onPointerDown={() => setPicker(false)}>
      <div className="modal" onPointerDown={(e) => e.stopPropagation()}>
        <h2>Abrir projeto</h2>
        <button className="primary" onClick={() => void browse()}>
          Abrir pasta…
        </button>
        {recent.length > 0 && <h3>Recentes</h3>}
        <ul className="recent">
          {recent.map((p) => (
            <li key={p.id}>
              <button onClick={() => void openProject(p.path)}>
                <strong>{p.name}</strong>
                <small>{p.path}</small>
              </button>
            </li>
          ))}
        </ul>
        <button onClick={() => setPicker(false)}>Cancelar</button>
      </div>
    </div>
  );
}
