import { create } from 'zustand';
import type { InstallResult, UpdateState } from '../../shared/updates.js';
import { daemon } from '../daemon/client.js';

const DISMISS_KEY = 'quadro.update.dismissed';

function readDismissed(): string | null {
  try {
    return localStorage.getItem(DISMISS_KEY);
  } catch {
    return null;
  }
}

interface UpdateStore {
  state: UpdateState | null;
  /** Version whose "ready" banner the user hid with "Depois". */
  dismissed: string | null;
  /** Version whose banner was closed with ✕ (this session only). */
  closed: string | null;
  /** Busy agents count while the "agents will be interrupted" dialog is open. */
  confirmBusy: number | null;
  init(): () => void;
  check(): Promise<void>;
  /** "Instalar e reiniciar": installs, or opens the confirmation when agents are working. */
  install(confirm?: boolean): Promise<void>;
  schedule(): Promise<void>;
  cancelSchedule(): Promise<void>;
  setAuto(auto: boolean): Promise<void>;
  openFolder(): void;
  dismiss(): void;
  closeBanner(): void;
  closeConfirm(): void;
}

export const useUpdates = create<UpdateStore>((set, get) => {
  const apply = (p: Promise<UpdateState>): Promise<void> =>
    p.then(
      (state) => set({ state }),
      () => undefined,
    );
  return {
    state: null,
    dismissed: readDismissed(),
    closed: null,
    confirmBusy: null,
    init() {
      const off = daemon.onUi((m) => {
        if (m.op === 'updates.state') set({ state: m['state'] as UpdateState });
      });
      // The port arrives with the first bridge state message; ask once it is there.
      const offState = daemon.onState(() => {
        if (get().state === null) void apply(daemon.main<UpdateState>('updates.get'));
      });
      return () => {
        off();
        offState();
      };
    },
    check: () => apply(daemon.main<UpdateState>('updates.check')),
    async install(confirm = false) {
      set({ confirmBusy: null });
      try {
        const r = await daemon.main<InstallResult>('updates.install', { confirm });
        if (r.result === 'needs-confirm') set({ confirmBusy: r.busy });
      } catch {
        /* the state event carries the error */
      }
    },
    async schedule() {
      set({ confirmBusy: null });
      await apply(daemon.main<UpdateState>('updates.schedule'));
    },
    cancelSchedule: () => apply(daemon.main<UpdateState>('updates.cancelSchedule')),
    setAuto: (auto) => apply(daemon.main<UpdateState>('updates.setAuto', { auto })),
    openFolder() {
      void daemon.main('updates.openFolder').catch(() => undefined);
    },
    dismiss() {
      const v = get().state?.latest ?? null;
      try {
        if (v) localStorage.setItem(DISMISS_KEY, v);
      } catch {
        /* hidden for this session only */
      }
      set({ dismissed: v });
    },
    closeBanner: () => set({ closed: get().state?.latest ?? null }),
    closeConfirm: () => set({ confirmBusy: null }),
  };
});
