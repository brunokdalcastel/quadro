import { useEffect, useRef, useState } from 'react';
import Markdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
import type { Pane } from '../../shared/types.js';
import { daemon } from '../daemon/client.js';

type NoteData = Extract<Pane, { kind: 'note' }>;

export function NotePane({ pane }: { pane: NoteData }) {
  const [body, setBody] = useState('');
  const [loaded, setLoaded] = useState(false);
  const [editing, setEditing] = useState(true);
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const latest = useRef('');

  useEffect(() => {
    let cancelled = false;
    void daemon.call('notes.get', { paneId: pane.id }).then((n) => {
      if (cancelled) return;
      setBody(n.body);
      latest.current = n.body;
      setLoaded(true);
      setEditing(n.body === '');
    });
    return () => {
      cancelled = true;
    };
  }, [pane.id]);

  // Flush a pending save when the pane unmounts.
  useEffect(
    () => () => {
      if (timer.current) {
        clearTimeout(timer.current);
        void daemon.call('notes.save', { paneId: pane.id, body: latest.current }).catch(() => undefined);
      }
    },
    [pane.id],
  );

  const onChange = (value: string): void => {
    setBody(value);
    latest.current = value;
    if (timer.current) clearTimeout(timer.current);
    timer.current = setTimeout(() => {
      timer.current = undefined;
      void daemon.call('notes.save', { paneId: pane.id, body: value }).catch(() => undefined);
    }, 500);
  };

  if (!loaded) return <div className="pane-placeholder">…</div>;
  return (
    <div className="note">
      <button className="note-toggle" onClick={() => setEditing((v) => !v)}>
        {editing ? 'Ver' : 'Editar'}
      </button>
      {editing ? (
        <textarea className="note-edit" value={body} placeholder="Escreva em Markdown…" onChange={(e) => onChange(e.target.value)} spellCheck={false} />
      ) : (
        <div className="note-view markdown">
          <Markdown remarkPlugins={[remarkGfm]} skipHtml>
            {body}
          </Markdown>
        </div>
      )}
    </div>
  );
}
