/**
 * Dev-only harness: renders the Daily Ad Research Agent alone, with the fake
 * local key and access code, so the screen can be tried without the gate.
 * Open /Viasox-marketing-intelligence/dev-adresearch.html on the Vite dev
 * server; add ?fake=1 to point the module at the local fakes (wrangler dev
 * on 8787, scripts/dev/fake-anthropic.mjs on 8789). ?nokey=1 renders it with
 * no Claude key (to see the not-connected start page and the samples).
 * ?m=library renders the Reference Library instead; each opens the other.
 * ?m=library&seed=1 first writes three fictional sample entries into the
 * library (two tagged with a format, one not), unless they are there
 * already; Remove on a row deletes one.
 *
 * Not part of the production build: vite.config.ts has no extra inputs, so
 * Vite builds index.html only.
 */

import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import '../../index.css';
import DailyAdResearch from '../research/DailyAdResearch';
import ReferenceLibrary from '../research/ReferenceLibrary';
import { getLibraryEntry, putLibraryEntry } from '../research/researchStore';
import { buildSampleLibraryEntries } from '../research/sampleData';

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
  const params = new URLSearchParams(window.location.search);
  // Keeps ?fake=1 (and anything else) when switching modules.
  const linkTo = (m: string | null) => {
    const next = new URLSearchParams(params);
    if (m) next.set('m', m);
    else next.delete('m');
    window.location.search = next.toString();
  };
  const seeded =
    params.get('m') === 'library' && params.get('seed') === '1'
      ? Promise.all(
          buildSampleLibraryEntries(Date.now()).map(async (e) => {
            if (!(await getLibraryEntry(e.key))) await putLibraryEntry(e);
          }),
        ).catch((err: unknown) => console.error('Seeding the sample library entries failed', err))
      : Promise.resolve();
  void seeded.then(() => root.render(
    <StrictMode>
      {params.get('m') === 'library' ? (
        <ReferenceLibrary onBack={() => window.location.reload()} onOpenResearch={() => linkTo(null)} />
      ) : (
        <DailyAdResearch
          apiKey={params.get('nokey') === '1' ? '' : FAKE_API_KEY}
          accessCode={FAKE_ACCESS_CODE}
          onBack={() => window.location.reload()}
          onOpenLibrary={() => linkTo('library')}
        />
      )}
    </StrictMode>,
  ));
}
