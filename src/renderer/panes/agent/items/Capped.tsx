import { useState } from 'react';

const CAP = 4096;

/** `<pre>` that shows at most 4 KB until the user asks for more. */
export function Capped({ text }: { text: string }) {
  const [all, setAll] = useState(false);
  const long = text.length > CAP;
  return (
    <>
      <pre className="ag-pre">{all || !long ? text : text.slice(0, CAP)}</pre>
      {long && !all && (
        <button className="ag-link" onClick={() => setAll(true)}>
          ver mais ({text.length - CAP} caracteres)
        </button>
      )}
    </>
  );
}
