import { FitAddon } from '@xterm/addon-fit';
import { Terminal } from '@xterm/xterm';
import '@xterm/xterm/css/xterm.css';
import { useEffect, useRef } from 'react';
import type { Pane } from '../../shared/types.js';
import { RpcCallError, daemon } from '../daemon/client.js';
import { useStore } from '../state/store.js';

type TerminalPaneData = Extract<Pane, { kind: 'terminal' }>;

// xterm needs literal colors: these mirror --bg-0, --fg, --accent from theme.css.
const THEME = {
  background: '#0b0b0c',
  foreground: '#f2f2f3',
  cursor: '#3ab7f0',
  selectionBackground: '#1f4e66',
  scrollbarSliderBackground: 'rgba(242, 242, 243, 0.22)',
  scrollbarSliderHoverBackground: 'rgba(242, 242, 243, 0.4)',
  scrollbarSliderActiveBackground: 'rgba(58, 183, 240, 0.7)',
};

export function TerminalPane({ pane }: { pane: TerminalPaneData }) {
  const host = useRef<HTMLDivElement>(null);
  const termRef = useRef<Terminal | undefined>(undefined);
  const fitRef = useRef<FitAddon | undefined>(undefined);
  const exitCode = useStore((s) => s.termExit[pane.id]);
  const connection = useStore((s) => s.connection);
  const paneId = pane.id;

  useEffect(() => {
    const el = host.current;
    if (!el) return;
    const term = new Terminal({ fontFamily: 'Cascadia Mono, Consolas, monospace', fontSize: 13, theme: THEME, scrollback: 2000, cursorBlink: true, allowProposedApi: true });
    const fit = new FitAddon();
    term.loadAddon(fit);
    term.open(el);
    fit.fit();
    termRef.current = term;
    fitRef.current = fit;

    let disposed = false;
    let ready = false; // events that arrive before the attach response are already inside the snapshot
    const offOutput = daemon.on('term.output', (e) => {
      if (e.paneId === paneId && ready) term.write(e.data);
    });

    const attach = async (): Promise<void> => {
      const dims = { cols: term.cols, rows: term.rows };
      let info;
      try {
        info = await daemon.call('term.attach', { paneId });
      } catch (e) {
        if (!(e instanceof RpcCallError) || e.code !== 'NOT_FOUND') return;
        await daemon.call('term.open', { paneId, ...dims });
        info = await daemon.call('term.attach', { paneId });
      }
      if (disposed) return;
      term.resize(info.cols, info.rows);
      term.write(info.snapshot, () => {
        ready = true;
      });
      ready = true;
      if (!info.alive) useStore.setState((s) => ({ termExit: { ...s.termExit, [paneId]: s.termExit[paneId] ?? 0 } }));
      void daemon.call('term.resize', { paneId, cols: term.cols, rows: term.rows }).catch(() => undefined);
      fit.fit();
    };
    void attach().catch((e) => useStore.getState().setError(e instanceof Error ? e.message : String(e)));

    const onData = term.onData((data) => void daemon.call('term.input', { paneId, data }).catch(() => undefined));

    term.attachCustomKeyEventHandler((e) => {
      if (e.type === 'keydown' && e.ctrlKey && e.shiftKey && e.code === 'KeyC') {
        const sel = term.getSelection();
        if (sel) void navigator.clipboard.writeText(sel).catch(() => undefined);
        return false;
      }
      return true; // Ctrl+Shift+V falls through to the native paste event on xterm's textarea
    });

    let resizeTimer: ReturnType<typeof setTimeout> | undefined;
    const ro = new ResizeObserver(() => {
      if (resizeTimer) clearTimeout(resizeTimer);
      resizeTimer = setTimeout(() => {
        try {
          fit.fit();
        } catch {
          return;
        }
        void daemon.call('term.resize', { paneId, cols: term.cols, rows: term.rows }).catch(() => undefined);
      }, 100);
    });
    ro.observe(el);

    const onContext = (e: MouseEvent): void => {
      e.preventDefault();
      e.stopPropagation();
      term.focus();
      document.execCommand('paste');
    };
    el.addEventListener('contextmenu', onContext);

    return () => {
      disposed = true;
      offOutput();
      onData.dispose();
      ro.disconnect();
      if (resizeTimer) clearTimeout(resizeTimer);
      el.removeEventListener('contextmenu', onContext);
      term.dispose();
      termRef.current = undefined;
      fitRef.current = undefined;
    };
  }, [paneId, connection]);

  const restart = (): void => {
    const term = termRef.current;
    if (!term) return;
    useStore.setState((s) => {
      const { [paneId]: _gone, ...rest } = s.termExit;
      return { termExit: rest };
    });
    term.reset();
    void daemon
      .call('term.restart', { paneId, cols: term.cols, rows: term.rows })
      .catch((e) => useStore.getState().setError(e instanceof Error ? e.message : String(e)));
  };

  return (
    <div className="terminal-wrap">
      <div className="terminal-host" data-testid="terminal-body" ref={host} />
      {exitCode !== undefined && (
        <div className="terminal-exited">
          <span>Processo encerrado (código {exitCode})</span>
          <button onClick={restart}>Reiniciar</button>
        </div>
      )}
    </div>
  );
}
