import { useEffect, useRef, useState, type ReactNode } from 'react';
import { Icon } from '../../../components/Icon.js';

/** Fenced code in a reply, with a Copy button in the corner (shown on hover). */
export function CodeBlock({ children }: { children: ReactNode }) {
  const pre = useRef<HTMLPreElement>(null);
  const [copied, setCopied] = useState(false);
  useEffect(() => {
    if (!copied) return;
    const t = setTimeout(() => setCopied(false), 1500);
    return () => clearTimeout(t);
  }, [copied]);
  const copy = (): void => {
    const text = (pre.current?.textContent ?? '').replace(/\n$/, '');
    navigator.clipboard.writeText(text).then(
      () => setCopied(true),
      () => undefined,
    );
  };
  return (
    <div className="code-block">
      <pre ref={pre}>{children}</pre>
      <button className={`code-copy${copied ? ' done' : ''}`} title="Copiar código" onClick={copy}>
        <Icon name={copied ? 'check' : 'copy'} size={12} />
        {copied ? 'Copiado' : 'Copiar'}
      </button>
    </div>
  );
}
