/**
 * Local check used by the `auto` permission mode for CLIs without their own risk classifier (Codex, Antigravity).
 * Anything that matches is sent to the user for approval; everything else is allowed. It is a heuristic over the
 * command text, so it errs on the side of asking: false positives cost one click, false negatives cost data.
 */
export interface RiskVerdict {
  risky: boolean;
  /** Short reason in Portuguese, shown in the approval card. */
  reason?: string;
}

const RULES: { re: RegExp; reason: string }[] = [
  // Recursive / forced deletion
  { re: /\brm\s+(-[a-z]*r[a-z]*f|-[a-z]*f[a-z]*r|--recursive|-r\b)/i, reason: 'apaga pastas recursivamente' },
  { re: /\b(remove-item|ri|rmdir|rd|del|erase)\b[^|;&\n]*\s-(recurse|r)\b/i, reason: 'apaga pastas recursivamente' },
  { re: /\b(rmdir|rd)\s+\/s\b/i, reason: 'apaga pastas recursivamente' },
  { re: /\b(del|erase)\b[^|;&\n]*\s\/[sq]\b/i, reason: 'apaga arquivos em massa' },
  { re: /\bclear-recyclebin\b/i, reason: 'esvazia a lixeira' },
  // Disks, boot, system state
  { re: /\bformat(\.com)?\s+[a-z]:/i, reason: 'formata um disco' },
  { re: /\b(format-volume|clear-disk|initialize-disk|diskpart|mkfs(\.\w+)?|bcdedit|cipher\s+\/w)\b/i, reason: 'mexe em disco ou boot' },
  { re: /\bdd\s+[^|;&\n]*\bof=/i, reason: 'grava direto em dispositivo' },
  { re: /\b(vssadmin|wbadmin)\b[^|;&\n]*\bdelete\b/i, reason: 'apaga cópias de segurança' },
  { re: /\b(shutdown|restart-computer|stop-computer|logoff)\b/i, reason: 'desliga ou reinicia o computador' },
  // Registry, accounts, policies, permissions
  { re: /\breg(\.exe)?\s+(delete|add|import)\b/i, reason: 'altera o registro do Windows' },
  { re: /\b(remove-item|set-itemproperty|new-itemproperty|remove-itemproperty)\b[^|;&\n]*\b(hklm|hkcu|registry::)/i, reason: 'altera o registro do Windows' },
  { re: /\b(set-executionpolicy|net\s+user|net\s+localgroup|new-localuser|remove-localuser|add-localgroupmember)\b/i, reason: 'altera contas ou políticas do sistema' },
  { re: /\b(takeown|icacls)\b/i, reason: 'altera permissões de arquivos' },
  { re: /\b(set-mppreference|disable-\w+|netsh\s+advfirewall)\b/i, reason: 'altera proteções do sistema' },
  { re: /\b(sc(\.exe)?\s+(delete|config|stop)|stop-service|remove-service|set-service)\b/i, reason: 'mexe em serviços do Windows' },
  { re: /\b(stop-process|taskkill)\b[^|;&\n]*(-force|\/f)\b/i, reason: 'encerra processos à força' },
  // Software installs/uninstalls
  { re: /\b(winget|choco|scoop)\s+(uninstall|remove)\b|\buninstall-(package|module)\b|\bmsiexec\b[^|;&\n]*\/x\b/i, reason: 'desinstala programas' },
  // Downloading and executing code
  { re: /\b(iwr|irm|invoke-webrequest|invoke-restmethod|curl|wget)\b[^\n]*\|\s*(iex|invoke-expression|sh|bash|pwsh|powershell)\b/i, reason: 'baixa e executa código da internet' },
  // Git history and remotes
  { re: /\bgit\s+push\b[^|;&\n]*(\s--force\b|\s-f\b|\s--force-with-lease\b|\s--delete\b|\s:\S)/i, reason: 'reescreve ou apaga no repositório remoto' },
  { re: /\bgit\s+(reset\s+--hard|clean\s+-[a-z]*f[a-z]*|checkout\s+--\s+\.|restore\s+(--staged\s+)?\.|branch\s+-D|stash\s+(drop|clear)|filter-branch|filter-repo)\b/i, reason: 'descarta alterações do git' },
  // Publishing / remote destruction
  { re: /\b(npm|pnpm|yarn)\s+publish\b|\bgh\s+(repo\s+delete|release\s+delete)\b/i, reason: 'publica ou apaga algo remoto' },
  { re: /\b(az|aws|gcloud|kubectl|helm|terraform|pulumi)\b[^|;&\n]*\b(delete|destroy|remove|purge|uninstall)\b/i, reason: 'apaga recursos na nuvem' },
  { re: /\bdocker\b[^|;&\n]*\b(system\s+prune|volume\s+(rm|prune)|rm\s+-f)\b/i, reason: 'apaga dados do Docker' },
  { re: /\b(drop\s+(table|database|schema)|truncate\s+table)\b/i, reason: 'apaga dados de banco' },
];

/** Checks a command line (or a tool title/input dump) against the destructive patterns. */
export function assessCommandRisk(text: string): RiskVerdict {
  const t = text.slice(0, 16 * 1024);
  for (const r of RULES) if (r.re.test(t)) return { risky: true, reason: r.reason };
  return { risky: false };
}
