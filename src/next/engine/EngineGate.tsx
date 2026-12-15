/**
 * Wraps a module's content. When the engine is ready it shows the content,
 * with one quiet line at the bottom ("Engine connected") that opens the
 * setup steps again. Otherwise it shows, in the module's look, the one thing
 * to do now: start the engine, paste its code, install its writing program
 * or sign in to it. The screen never names the program: it is "the engine". The page finds the engine by itself once it answers.
 */

import { useEffect, useId, useRef, useState } from 'react';
import type { FormEvent, ReactNode } from 'react';
import {
  DEFAULT_ENGINE_URL,
  retry,
  setAddress,
  setToken,
  useEngineConnection,
} from './engineConnection';
import type { EngineConnectionSnapshot } from './engineConnection';
import {
  BTN_PRIMARY,
  BTN_QUIET,
  BTN_SECONDARY,
  CARD,
  CARD_HEADING,
  CODE_BLOCK,
  COLUMN,
  DOT,
  ERROR_BOX,
  FOCUS,
  INPUT,
  PAGE,
  SUBTITLE,
  TITLE,
} from '../ui/styles';

const INSTALL_COMMAND = 'curl -fsSL https://claude.ai/install.sh | bash';
const SIGN_IN_COMMAND = '~/.local/bin/claude';

interface Props {
  /** The module's title, shown while the engine is not ready. */
  title: string;
  /** The line under the title. */
  subtitle?: string;
  children: ReactNode;
}

export default function EngineGate({ title, subtitle, children }: Props) {
  const conn = useEngineConnection();
  const [helpOpen, setHelpOpen] = useState(false);
  const shown = conn.status === 'checking' ? conn.settled : conn.status;

  if (shown === 'ready') {
    return (
      <>
        {children}
        <EngineStatusLine conn={conn} onOpenSetup={() => setHelpOpen(true)} />
        {helpOpen && <SetupDialog conn={conn} onClose={() => setHelpOpen(false)} />}
      </>
    );
  }

  return (
    <div className={`${PAGE} flex flex-col`}>
      <div className={`${COLUMN} w-full`}>
        <header>
          <h1 className={TITLE}>{title}</h1>
          {subtitle && <p className={SUBTITLE}>{subtitle}</p>}
        </header>
        <div className="mt-8 max-w-2xl">
          {shown === null && <LookingCard />}
          {shown === 'offline' && <StartStep conn={conn} />}
          {shown === 'unauthorised' && <CodeStep conn={conn} />}
          {shown === 'engine_missing' && <InstallStep conn={conn} />}
          {shown === 'signed_out' && <SignInStep conn={conn} />}
        </div>
      </div>
      <EngineStatusLine conn={conn} onOpenSetup={() => setHelpOpen(true)} />
      {helpOpen && <SetupDialog conn={conn} onClose={() => setHelpOpen(false)} />}
    </div>
  );
}

// ─── The line at the bottom ─────────────────────────────────────────────────

function statusSentence(conn: EngineConnectionSnapshot): { text: string; tone: keyof typeof DOT } {
  const status = conn.status === 'checking' ? conn.settled : conn.status;
  switch (status) {
    case 'ready':
      return { text: 'Engine connected', tone: 'ok' };
    case 'offline':
      return { text: 'The engine is not running', tone: 'bad' };
    case 'unauthorised':
      return { text: 'The engine needs its code', tone: 'bad' };
    case 'engine_missing':
      return { text: 'The engine needs installing', tone: 'bad' };
    case 'signed_out':
      return { text: 'The engine needs you to sign in', tone: 'bad' };
    default:
      return { text: 'Looking for the engine', tone: 'wait' };
  }
}

function EngineStatusLine({ conn, onOpenSetup }: { conn: EngineConnectionSnapshot; onOpenSetup: () => void }) {
  const { text, tone } = statusSentence(conn);
  return (
    <footer className="mt-auto bg-cream px-6 pb-5 pt-2">
      <p className="mx-auto flex max-w-4xl items-center gap-3 text-xs text-slate-500" role="status">
        <span className="inline-flex items-center gap-1.5">
          <span className={`h-1.5 w-1.5 rounded-full ${conn.checking && tone !== 'ok' ? DOT.wait : DOT[tone]}`} aria-hidden="true" />
          {text}
        </span>
        <button type="button" onClick={onOpenSetup} className={BTN_QUIET}>
          Engine setup
        </button>
      </p>
    </footer>
  );
}

// ─── The steps ──────────────────────────────────────────────────────────────

function LookingCard() {
  return (
    <section className={`${CARD} px-6 py-6`}>
      <p className="flex items-center gap-2 text-sm text-slate-500" role="status">
        <span className={`h-1.5 w-1.5 rounded-full ${DOT.wait}`} aria-hidden="true" />
        Looking for the engine
      </p>
    </section>
  );
}

function StepCard({ heading, children }: { heading: string; children: ReactNode }) {
  return (
    <section className={`${CARD} px-6 py-6 animate-fade-in motion-reduce:animate-none`} aria-label={heading}>
      <h2 className={CARD_HEADING}>{heading}</h2>
      <div className="mt-3 space-y-4 text-sm leading-relaxed text-slate-600">{children}</div>
    </section>
  );
}

function CheckAgain({ conn, label = 'Check again' }: { conn: EngineConnectionSnapshot; label?: string }) {
  return (
    <div className="flex items-center gap-3">
      <button type="button" onClick={retry} disabled={conn.checking} className={BTN_SECONDARY}>
        {conn.checking ? 'Checking' : label}
      </button>
    </div>
  );
}

function StartStep({ conn }: { conn: EngineConnectionSnapshot }) {
  return (
    <StepCard heading="The engine is not running">
      <p>The engine runs on your Mac and does the writing and reviewing. Start it, and leave its window open while you work.</p>
      <ol className="list-decimal space-y-2 pl-5">
        <li>
          Open the <strong className="font-medium text-navy">local-engine</strong> folder in the app&rsquo;s project folder.
        </li>
        <li>
          Double-click <strong className="font-medium text-navy">start.command</strong>. A window opens; leave it open. If your Mac
          says it cannot open it, right-click it and choose Open.
        </li>
      </ol>
      <p className="flex items-center gap-2 text-slate-500">
        <span className={`h-1.5 w-1.5 rounded-full ${DOT.wait}`} aria-hidden="true" />
        This page finds the engine by itself once it is running.
      </p>
      <CheckAgain conn={conn} label="Check now" />
      <AddressField conn={conn} collapsed />
    </StepCard>
  );
}

function CodeStep({ conn }: { conn: EngineConnectionSnapshot }) {
  return (
    <StepCard heading="The engine asks for its code">
      <p>Paste the code the engine showed in its window when it first started.</p>
      <CodeField conn={conn} />
    </StepCard>
  );
}

function InstallStep({ conn }: { conn: EngineConnectionSnapshot }) {
  return (
    <StepCard heading="The engine needs installing">
      <p>The engine writes with a program that is installed once on this Mac. Install it, then sign in.</p>
      <InstallCommands />
      <p>When you have signed in, come back here.</p>
      <CheckAgain conn={conn} />
    </StepCard>
  );
}

function SignInStep({ conn }: { conn: EngineConnectionSnapshot }) {
  return (
    <StepCard heading="The engine needs you to sign in">
      <p>The engine writes with a program on this Mac, and it needs you to sign in once.</p>
      <SignInCommand />
      <p>When you have signed in, come back here.</p>
      <CheckAgain conn={conn} />
    </StepCard>
  );
}

function InstallCommands() {
  return (
    <ol className="list-decimal space-y-3 pl-5">
      <li>
        Open the Terminal app, paste this and press Return:
        <CopyBlock text={INSTALL_COMMAND} />
      </li>
      <li>
        Then sign in: paste this, press Return and follow the steps it shows.
        <CopyBlock text={SIGN_IN_COMMAND} />
      </li>
    </ol>
  );
}

function SignInCommand() {
  return (
    <p>
      Open the Terminal app, paste this, press Return and follow the steps it shows.
      <CopyBlock text={SIGN_IN_COMMAND} />
    </p>
  );
}

// ─── Fields ─────────────────────────────────────────────────────────────────

function CopyBlock({ text }: { text: string }) {
  const [state, setState] = useState<'idle' | 'copied' | 'failed'>('idle');
  useEffect(() => {
    if (state === 'idle') return;
    const t = setTimeout(() => setState('idle'), 2000);
    return () => clearTimeout(t);
  }, [state]);
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(text);
      setState('copied');
    } catch {
      setState('failed');
    }
  };
  return (
    <span className="mt-2 block">
      <span className="flex items-center gap-2">
        <code className={CODE_BLOCK}>{text}</code>
        <button type="button" onClick={() => void copy()} className={BTN_SECONDARY}>
          {state === 'copied' ? 'Copied' : 'Copy'}
        </button>
      </span>
      {state === 'failed' && (
        <span className="mt-1 block text-xs text-slate-500" role="status">
          Copying did not work here. Select the text and press Cmd+C.
        </span>
      )}
    </span>
  );
}

function CodeField({ conn }: { conn: EngineConnectionSnapshot }) {
  const id = useId();
  const [value, setValue] = useState('');
  const [tried, setTried] = useState(false);
  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (!value.trim()) return;
    setTried(true);
    setToken(value);
  };
  const connecting = tried && conn.status === 'checking';
  const refused = tried && !connecting && conn.status === 'unauthorised';
  return (
    <form onSubmit={submit} className="space-y-2">
      <label htmlFor={id} className="block text-xs font-medium text-slate-500">
        The engine&rsquo;s code
      </label>
      <div className="flex gap-2">
        <input
          id={id}
          value={value}
          onChange={(e) => setValue(e.target.value)}
          autoComplete="off"
          spellCheck={false}
          autoCapitalize="off"
          className={`${INPUT} font-mono`}
        />
        <button type="submit" disabled={!value.trim() || connecting} className={`${BTN_PRIMARY} shrink-0`}>
          {connecting ? 'Connecting' : 'Connect'}
        </button>
      </div>
      {refused && (
        <p className={ERROR_BOX} role="alert">
          The engine did not accept that code. Copy it again from the engine&rsquo;s window, with nothing before or after it.
        </p>
      )}
    </form>
  );
}

function AddressField({ conn, collapsed = false }: { conn: EngineConnectionSnapshot; collapsed?: boolean }) {
  const id = useId();
  const [open, setOpen] = useState(!collapsed);
  const [value, setValue] = useState(conn.address);
  const [error, setError] = useState<string | null>(null);
  if (!open) {
    return (
      <button type="button" onClick={() => setOpen(true)} className={BTN_QUIET}>
        The engine runs at another address
      </button>
    );
  }
  const submit = (e: FormEvent) => {
    e.preventDefault();
    setError(setAddress(value));
  };
  return (
    <form onSubmit={submit} className="space-y-2">
      <label htmlFor={id} className="block text-xs font-medium text-slate-500">
        The engine&rsquo;s address
      </label>
      <div className="flex gap-2">
        <input
          id={id}
          value={value}
          onChange={(e) => setValue(e.target.value)}
          placeholder={DEFAULT_ENGINE_URL}
          autoComplete="off"
          spellCheck={false}
          disabled={conn.devOverride}
          className={`${INPUT} font-mono`}
        />
        <button type="submit" disabled={conn.devOverride} className={`${BTN_SECONDARY} shrink-0`}>
          Save
        </button>
      </div>
      {conn.devOverride && <p className="text-xs text-slate-500">Set by this page&rsquo;s address while developing.</p>}
      {error && (
        <p className={ERROR_BOX} role="alert">
          {error}
        </p>
      )}
    </form>
  );
}

// ─── The setup steps, opened again ──────────────────────────────────────────

function SetupDialog({ conn, onClose }: { conn: EngineConnectionSnapshot; onClose: () => void }) {
  const headingId = useId();
  const panelRef = useRef<HTMLDivElement>(null);
  const closeRef = useRef(onClose);
  useEffect(() => {
    closeRef.current = onClose;
  });

  useEffect(() => {
    const before = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    panelRef.current?.focus();
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.stopPropagation();
        closeRef.current();
      }
    };
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('keydown', onKey);
      before?.focus();
    };
  }, []);

  const { text, tone } = statusSentence(conn);
  return (
    <div className="fixed inset-0 z-50 flex items-start justify-center overflow-y-auto bg-navy/20 px-4 py-10" onMouseDown={onClose}>
      <div
        ref={panelRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby={headingId}
        tabIndex={-1}
        onMouseDown={(e) => e.stopPropagation()}
        className={`${CARD} w-full max-w-2xl px-6 py-6 ${FOCUS}`}
      >
        <div className="flex items-start justify-between gap-4">
          <div>
            <h2 id={headingId} className={CARD_HEADING}>
              Engine setup
            </h2>
            <p className="mt-1 flex items-center gap-1.5 text-xs text-slate-500">
              <span className={`h-1.5 w-1.5 rounded-full ${DOT[tone]}`} aria-hidden="true" />
              {text}
              {conn.health?.version ? ` · version ${conn.health.version}` : ''}
            </p>
          </div>
          <button type="button" onClick={onClose} className={BTN_QUIET}>
            Close
          </button>
        </div>

        <div className="mt-5 space-y-6 text-sm leading-relaxed text-slate-600">
          <section>
            <h3 className="font-medium text-navy">Start the engine</h3>
            <p className="mt-1">
              Open the <strong className="font-medium text-navy">local-engine</strong> folder in the app&rsquo;s project folder and
              double-click <strong className="font-medium text-navy">start.command</strong>. Leave its window open while you work.
            </p>
          </section>
          <section>
            <h3 className="font-medium text-navy">Install the engine&rsquo;s program and sign in</h3>
            <p className="mt-1">Needed once on this Mac.</p>
            <div className="mt-2">
              <InstallCommands />
            </div>
          </section>
          <section>
            <h3 className="font-medium text-navy">The engine&rsquo;s code</h3>
            <p className="mt-1">
              {conn.hasToken ? 'A code is saved. Paste a new one only if the engine asks for it.' : 'No code is saved yet.'}
            </p>
            <div className="mt-2">
              <CodeField conn={conn} />
            </div>
          </section>
          <section>
            <h3 className="font-medium text-navy">Address</h3>
            <div className="mt-2">
              <AddressField conn={conn} />
            </div>
          </section>
          <CheckAgain conn={conn} />
        </div>
      </div>
    </div>
  );
}
