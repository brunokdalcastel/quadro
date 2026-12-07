// Update state shared by the main-process updater and the settings UI.

export type UpdateStatus = 'idle' | 'checking' | 'up-to-date' | 'available' | 'downloading' | 'ready' | 'scheduled' | 'installing' | 'error';

export interface UpdateState {
  current: string;
  status: UpdateStatus;
  /** Latest stable version seen (without `v`), when newer than `current`. */
  latest?: string;
  notes?: string;
  /** The downloaded installer has no digest to check: it can only be opened by hand. */
  unverified?: boolean;
  lastCheckedAt?: number;
  error?: string;
  auto: boolean;
}

export type InstallResult = { result: 'installing' } | { result: 'needs-confirm'; busy: number } | { result: 'not-ready' };

/** Status line shown in Settings → Atualizações. */
export function describeUpdateStatus(s: UpdateState): string {
  switch (s.status) {
    case 'idle':
      return 'Ainda não verificado.';
    case 'checking':
      return 'Verificando…';
    case 'up-to-date':
      return 'Você está na versão mais recente.';
    case 'available':
      return `Versão ${s.latest ?? ''} disponível.`;
    case 'downloading':
      return `Baixando a versão ${s.latest ?? ''}…`;
    case 'ready':
      return s.unverified
        ? `Versão ${s.latest ?? ''} baixada, mas a release não informa o SHA-256: instale manualmente pela pasta.`
        : `Versão ${s.latest ?? ''} pronta para instalar.`;
    case 'scheduled':
      return `Versão ${s.latest ?? ''} será instalada quando nenhum agente estiver trabalhando.`;
    case 'installing':
      return 'Instalando… o Quadro vai reiniciar.';
    case 'error':
      return s.error ?? 'Erro ao verificar atualizações.';
  }
}

/** True when the "update ready" banner should be shown (not dismissed for this version). */
export function showUpdateBanner(s: UpdateState | null, dismissed: string | null): boolean {
  return !!s && s.status === 'ready' && !s.unverified && !!s.latest && s.latest !== dismissed;
}
