/**
 * Dev-only harness: renders the engine gate alone around a stand-in page,
 * to see each state. Open /Viasox-marketing-intelligence/dev-engine.html on
 * the Vite dev server. With nothing running on 127.0.0.1:8791 it shows "the
 * engine is not running"; start the engine (or its fake) to see the others.
 * ?engine=<address>&token=<code> use that engine and code for this page load
 * without storing them.
 *
 * Not part of the production build: vite.config.ts has no extra inputs, so
 * Vite builds index.html only.
 */

import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import '../../index.css';
import EngineGate from '../engine/EngineGate';
import { useEngineConnection } from '../engine/engineConnection';
import { CARD, COLUMN, PAGE, SUBTITLE, TITLE } from '../ui/styles';

// A dev page's stand-in, not a module: fast refresh does not matter here.
// eslint-disable-next-line react-refresh/only-export-components
function StandIn() {
  const conn = useEngineConnection();
  return (
    <div className={PAGE}>
      <div className={COLUMN}>
        <h1 className={TITLE}>Engine harness</h1>
        <p className={SUBTITLE}>The engine answered. A module&rsquo;s page shows here.</p>
        <pre className={`${CARD} mt-6 overflow-x-auto p-4 text-xs text-slate-600`}>{JSON.stringify(conn.health, null, 2)}</pre>
      </div>
    </div>
  );
}

const root = createRoot(document.getElementById('root')!);

if (!import.meta.env.DEV) {
  root.render(<p style={{ padding: 24, fontFamily: 'sans-serif' }}>This page only works on the local dev server.</p>);
} else {
  root.render(
    <StrictMode>
      <EngineGate title="Script Writing" subtitle="Write the week's briefs with the engine.">
        <StandIn />
      </EngineGate>
    </StrictMode>,
  );
}
