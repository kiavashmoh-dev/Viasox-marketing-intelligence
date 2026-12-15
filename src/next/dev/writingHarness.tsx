/**
 * Dev-only harness: renders the Script Writing module alone. Open
 * /Viasox-marketing-intelligence/dev-writing.html on the Vite dev server.
 *
 *   ?engine=<address>&token=<code>   use that engine and code for this page
 *                                    load without storing them
 *   &review=1                        show "Send to review" in the editor
 *                                    (it only says what would happen)
 *
 * With nothing running at the address the engine gate shows its steps;
 * start the engine (its fake mode is enough) to see the module.
 * "Open the Reference Library" only says what would happen here.
 *
 * Not part of the production build: vite.config.ts has no extra inputs, so
 * Vite builds index.html only.
 */

import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import '../../index.css';
import { peekBriefForReview } from '../engine/reviewHandoff';
import ScriptWriting from '../writing/ScriptWriting';

const params = new URLSearchParams(window.location.search);
const withReview = params.get('review') === '1';

const root = createRoot(document.getElementById('root')!);

if (!import.meta.env.DEV) {
  root.render(<p style={{ padding: 24, fontFamily: 'sans-serif' }}>This page only works on the local dev server.</p>);
} else {
  root.render(
    <StrictMode>
      <ScriptWriting
        onOpenLibrary={() => window.alert('The Reference Library would open here.')}
        onOpenReview={
          withReview ? () => window.alert(`Review would open with brief ${peekBriefForReview() ?? '(none)'}.`) : undefined
        }
      />
    </StrictMode>,
  );
}
