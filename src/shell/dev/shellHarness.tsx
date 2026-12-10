/**
 * Dev-only harness: renders the whole app (the Shell) already signed in,
 * with the fake local key and access code, so the panel, the new modules and
 * every outdated module can be tried without the gate. Open
 * /Viasox-marketing-intelligence/dev-shell.html on the Vite dev server; add
 * ?fake=1 to point the new modules at the local fakes (wrangler dev on 8787,
 * scripts/dev/fake-anthropic.mjs on 8789), as the module harness does.
 *
 * Not part of the production build: vite.config.ts has no extra inputs, so
 * Vite builds index.html only. The Shell honours `devSession` only when
 * import.meta.env.DEV is true, and src/main.tsx never passes it.
 */

import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import '../../index.css';
import Shell from '../Shell';

const FAKE_API_KEY = 'sk-ant-local-test';
const FAKE_ACCESS_CODE = 'local-dev-access';

const root = createRoot(document.getElementById('root')!);

if (!import.meta.env.DEV) {
  root.render(<p style={{ padding: 24, fontFamily: 'sans-serif' }}>This page only works on the local dev server.</p>);
} else {
  if (new URLSearchParams(window.location.search).get('fake') === '1') {
    // Set before the first render: the clients read these on every request.
    localStorage.setItem('viasox_trendtrack_proxy_url', 'http://localhost:8787');
    localStorage.setItem('viasox_claude_base_url', 'http://localhost:8789');
  } else {
    // Without ?fake=1 the overrides must not linger: left in place they would
    // silently point the real app (same origin, DEV build) at the local fakes.
    localStorage.removeItem('viasox_trendtrack_proxy_url');
    localStorage.removeItem('viasox_claude_base_url');
  }
  root.render(
    <StrictMode>
      <Shell devSession={{ apiKey: FAKE_API_KEY, accessCode: FAKE_ACCESS_CODE }} />
    </StrictMode>,
  );
}
