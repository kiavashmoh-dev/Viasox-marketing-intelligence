/**
 * Dev-only harness: renders the Review module with no sign-in. Open
 * /Viasox-marketing-intelligence/dev-review.html on the Vite dev server.
 *
 *   ?engine=<address>&token=<code>   use that engine and code for this page
 *                                    load without storing them
 *   &m=review | &m=writing           the module to open first (default review)
 *
 * Both modules are here and open each other as they do in the app: "Send to
 * review" in Script Writing's editor hands the brief over and opens Review
 * with it chosen; "Open Script Writing" goes back. The Reference Library
 * only says what would happen.
 *
 * With nothing running at the address the engine gate shows its steps;
 * start the engine (its fake mode is enough) to see the module.
 *
 * Not part of the production build: vite.config.ts has no extra inputs, so
 * Vite builds index.html only.
 */

import { StrictMode, useState } from 'react';
import { createRoot } from 'react-dom/client';
import '../../index.css';
import Review from '../review/Review';
import ScriptWriting from '../writing/ScriptWriting';

type Which = 'review' | 'writing';

const params = new URLSearchParams(window.location.search);
const first: Which = params.get('m') === 'writing' ? 'writing' : 'review';

// eslint-disable-next-line react-refresh/only-export-components
function Harness() {
  const [which, setWhich] = useState<Which>(first);
  return (
    <>
      <div className="fixed bottom-3 right-3 z-50 flex gap-1 rounded-lg border border-cream-border bg-white/90 p-1 text-xs shadow-sm">
        {(['writing', 'review'] as const).map((w) => (
          <button
            key={w}
            type="button"
            onClick={() => setWhich(w)}
            className={`rounded px-2 py-1 ${which === w ? 'bg-navy text-cream' : 'text-slate-600 hover:text-navy'}`}
          >
            {w === 'writing' ? 'Script Writing' : 'Review'}
          </button>
        ))}
      </div>
      {which === 'review' ? (
        <Review onOpenWriting={() => setWhich('writing')} />
      ) : (
        <ScriptWriting
          onOpenLibrary={() => window.alert('The Reference Library would open here.')}
          onOpenReview={() => setWhich('review')}
        />
      )}
    </>
  );
}

const root = createRoot(document.getElementById('root')!);

if (!import.meta.env.DEV) {
  root.render(<p style={{ padding: 24, fontFamily: 'sans-serif' }}>This page only works on the local dev server.</p>);
} else {
  root.render(
    <StrictMode>
      <Harness />
    </StrictMode>,
  );
}
