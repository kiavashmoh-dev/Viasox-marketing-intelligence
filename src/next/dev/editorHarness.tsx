/**
 * Dev-only harness: renders the brief editor alone. Open
 * /Viasox-marketing-intelligence/dev-editor.html on the Vite dev server.
 *
 *   ?sample=1                     the built-in sample brief (write mode)
 *   ?sample=1&mode=review         the sample brief with the sample review
 *   ?brief=<id>&mode=write        a brief from the engine
 *   ?brief=<id>&mode=review&review=<id>
 *   &engine=<address>&token=<code>   use that engine and code for this page
 *                                    load without storing them
 *
 * With ?sample=1 a stand-in answers every call (no engine needed), and a
 * small dev control in the corner makes it fail as if the engine had
 * stopped, to see the failure states. Without it, the page sits inside the
 * engine gate, as the modules will.
 *
 * Not part of the production build: vite.config.ts has no extra inputs, so
 * Vite builds index.html only.
 */

import { StrictMode, useState } from 'react';
import { createRoot } from 'react-dom/client';
import '../../index.css';
import EngineGate from '../engine/EngineGate';
import BriefEditor from '../editor/BriefEditor';
import { setEditorStandIn } from '../editor/editorClient';
import { SAMPLE_BRIEF_ID, SAMPLE_REVIEW_ID, createSampleClient, sampleControls } from '../editor/sampleBrief';
import { COLUMN, PAGE, SUBTITLE, TITLE } from '../ui/styles';

const params = new URLSearchParams(window.location.search);
const sample = params.get('sample') === '1';
const mode = params.get('mode') === 'review' ? 'review' : 'write';
const briefId = sample ? SAMPLE_BRIEF_ID : (params.get('brief') ?? '');
const reviewId = sample ? SAMPLE_REVIEW_ID : (params.get('review') ?? undefined);

// A dev page's own controls, not a module: fast refresh does not matter here.
// eslint-disable-next-line react-refresh/only-export-components
function DevControls() {
  const [offline, setOffline] = useState(sampleControls.offline);
  return (
    <label className="fixed bottom-3 right-3 z-50 inline-flex items-center gap-2 rounded-lg border border-cream-border bg-white/90 px-3 py-1.5 text-[11px] text-slate-500 shadow-sm">
      <input
        type="checkbox"
        checked={offline}
        onChange={(e) => {
          sampleControls.offline = e.target.checked;
          setOffline(e.target.checked);
        }}
      />
      Dev: the stand-in engine fails every call
    </label>
  );
}

// eslint-disable-next-line react-refresh/only-export-components
function Harness() {
  const back = () => window.alert('Back: the module would show its list here.');
  const toReview = () => window.alert('Send to review: the Review module would open with this brief.');
  if (!briefId) {
    return (
      <div className={PAGE}>
        <div className={COLUMN}>
          <h1 className={TITLE}>Brief editor harness</h1>
          <p className={SUBTITLE}>
            Add ?sample=1 for the built-in sample, or ?brief=&lt;id&gt;&amp;mode=write with an engine running.
          </p>
        </div>
      </div>
    );
  }
  const editor = (
    <BriefEditor
      key={`${briefId}-${mode}`}
      briefId={briefId}
      mode={mode}
      reviewId={mode === 'review' ? reviewId : undefined}
      onBack={back}
      onSendToReview={toReview}
    />
  );
  if (sample) {
    return (
      <>
        {editor}
        <DevControls />
      </>
    );
  }
  return (
    <EngineGate title={mode === 'review' ? 'Review' : 'Script Writing'} subtitle="The brief editor.">
      {editor}
    </EngineGate>
  );
}

const root = createRoot(document.getElementById('root')!);

if (!import.meta.env.DEV) {
  root.render(<p style={{ padding: 24, fontFamily: 'sans-serif' }}>This page only works on the local dev server.</p>);
} else {
  if (sample) setEditorStandIn(createSampleClient());
  root.render(
    <StrictMode>
      <Harness />
    </StrictMode>,
  );
}
