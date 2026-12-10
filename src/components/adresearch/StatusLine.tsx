/**
 * The one small line under the request box: the connection, credits left
 * and the model. When TrendTrack cannot be used it says why and what to do,
 * and offers the sample references.
 */

import type { CreditReadout, ProxyStatus } from '../../research/researchTypes';
import type { ConnectionState } from './adResearchFormat';
import { connectionSentence, connectionTone, creditsText } from './adResearchFormat';
import { BTN_QUIET, BTN_SECONDARY } from './adResearchStyles';

interface Props {
  state: ConnectionState;
  status: ProxyStatus | null;
  credits: CreditReadout | null;
  model: string | null;
  lastError: string | null;
  /** No Claude key in this session. */
  noApiKey: boolean;
  onRetry: () => void;
  onSamples: () => void;
}

const DOT = { ok: 'bg-warm-sage', wait: 'bg-slate-300 animate-pulse', bad: 'bg-warm-terracotta' } as const;

export default function StatusLine({ state, status, credits, model, lastError, noApiKey, onRetry, onSamples }: Props) {
  const tone = connectionTone(state);
  if (noApiKey) {
    return (
      <div className="text-sm text-slate-600" role="status">
        <p>No Claude API key is set for this session. Go back to the start screen and enter one.</p>
        <button type="button" onClick={onSamples} className={`${BTN_SECONDARY} mt-3`}>
          Show sample references
        </button>
      </div>
    );
  }
  if (tone === 'bad') {
    return (
      <div className="text-sm text-slate-600" role="status">
        <p className="flex items-start gap-2">
          <span className={`mt-[7px] h-1.5 w-1.5 shrink-0 rounded-full ${DOT.bad}`} aria-hidden="true" />
          <span>{connectionSentence(state, status, lastError)}</span>
        </p>
        <div className="mt-3 flex flex-wrap items-center gap-3 pl-3.5">
          <button type="button" onClick={onSamples} className={BTN_SECONDARY}>
            Show sample references
          </button>
          {state !== 'refused' && (
            <button type="button" onClick={onRetry} className={BTN_QUIET}>
              Check again
            </button>
          )}
        </div>
      </div>
    );
  }
  const credit = creditsText(credits);
  return (
    <p className="flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-slate-500" role="status">
      <span className="inline-flex items-center gap-1.5">
        <span className={`h-1.5 w-1.5 rounded-full ${DOT[tone]}`} aria-hidden="true" />
        {connectionSentence(state, status, lastError)}
      </span>
      {credit && <span className="tabular-nums">{credit}</span>}
      {model && <span>Model {model}</span>}
    </p>
  );
}
