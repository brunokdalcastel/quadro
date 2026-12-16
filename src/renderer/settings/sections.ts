import type { IconName } from '../components/Icon.js';

export type SettingsSectionId = 'updates' | 'rules' | 'memory' | 'connectors';

/** One entry of the settings navigation. New sections are added to `SETTINGS_SECTIONS` only. */
export interface SettingsSection {
  id: SettingsSectionId;
  label: string;
  icon: IconName;
  title: string;
  subtitle: string;
}

export const SETTINGS_SECTIONS: readonly SettingsSection[] = [
  {
    id: 'updates',
    label: 'Atualizações',
    icon: 'download',
    title: 'Atualizações',
    subtitle: 'Novas versões do Quadro, baixadas das releases do repositório pelo GitHub CLI.',
  },
  {
    id: 'rules',
    label: 'Regras do projeto',
    icon: 'wrench',
    title: 'Regras do projeto',
    subtitle: 'Teto de correções, caminhos protegidos e alarmes do projeto ativo.',
  },
  {
    id: 'memory',
    label: 'Memória do projeto',
    icon: 'bookmark',
    title: 'Memória do projeto',
    subtitle: 'Fatos e decisões que os times guardam e que os workers recebem no começo de cada tarefa.',
  },
  {
    id: 'connectors',
    label: 'Conectores',
    icon: 'plug',
    title: 'Conectores',
    subtitle: 'Servidores MCP que os agentes usam pelo Quadro: ligam só quando alguém chama e desligam sozinhos.',
  },
];

/** The section with `id`, falling back to the first one for unknown/absent ids. */
export function resolveSection(id: string | null | undefined, sections: readonly SettingsSection[] = SETTINGS_SECTIONS): SettingsSection {
  const first = sections[0];
  if (!first) throw new Error('no settings sections');
  return sections.find((s) => s.id === id) ?? first;
}

/** True for the Ctrl+, shortcut (without Shift/Alt/Meta). */
export function isSettingsShortcut(e: Pick<KeyboardEvent, 'key' | 'ctrlKey' | 'shiftKey' | 'altKey' | 'metaKey'>): boolean {
  return e.key === ',' && e.ctrlKey && !e.shiftKey && !e.altKey && !e.metaKey;
}
