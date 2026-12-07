import { useMemo, type ReactNode } from 'react';
import Markdown, { type Components } from 'react-markdown';
import remarkGfm from 'remark-gfm';
import { linkPaneRefs, paneRefFromHref } from '../../../coordinator/paneRefs.js';
import { CodeBlock } from './CodeBlock.js';

/** `paneRef` (coordinator bar) turns `[[painel:N]]` into whatever it renders, e.g. a pane chip. */
export function AssistantMessage({ text, streaming, paneRef }: { text: string; streaming: boolean; paneRef?: (n: number) => ReactNode }) {
  const components = useMemo<Components>(
    () => ({
      pre: ({ children }) => <CodeBlock>{children}</CodeBlock>,
      ...(paneRef && {
        a: ({ href, children }) => {
          const n = paneRefFromHref(href);
          return n !== undefined ? paneRef(n) : <a href={href}>{children}</a>;
        },
      }),
    }),
    [paneRef],
  );
  return (
    <div className={`ag-item ag-assistant markdown${streaming ? ' streaming' : ''}`}>
      <Markdown remarkPlugins={[remarkGfm]} skipHtml components={components}>
        {paneRef ? linkPaneRefs(text) : text}
      </Markdown>
    </div>
  );
}
