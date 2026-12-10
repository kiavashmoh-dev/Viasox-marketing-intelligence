/**
 * Shell — sign-in, Claude key entry, the frame and the left panel.
 *
 * Knows nothing about either engine. It reaches the new modules only through
 * src/next/registry and the outdated modules only through a dynamic import
 * of src/legacy/LegacyApp, which is fetched the first time an outdated module
 * is opened and then kept mounted (hidden while a new module shows) so an
 * uploaded dataset is not lost.
 *
 * Shared with both areas, and only this: the Claude key the user typed
 * (sessionStorage `claude_api_key`). The access code (the typed team
 * password, memory only) goes to the new modules only.
 */
import { lazy, Suspense, useState } from 'react';
import type { ComponentType, LazyExoticComponent } from 'react';
import PasswordGate from './PasswordGate';
import ApiKeyInput from './ApiKeyInput';
import ShellSidebar from './ShellSidebar';
import ChunkErrorBoundary from './ChunkErrorBoundary';
import type { ShellLocation } from './ShellSidebar';
import type { LegacyItemId } from './legacyModuleList';
import { DEFAULT_NEXT_MODULE, NEXT_MODULES } from '../next/registry';
import type { NextModuleId, NextModuleProps } from '../next/registry';

const LegacyApp = lazy(() => import('../legacy/LegacyApp'));

const NEXT_COMPONENTS: { id: NextModuleId; Component: LazyExoticComponent<ComponentType<NextModuleProps>> }[] =
  NEXT_MODULES.map((m) => ({ id: m.id, Component: lazy(m.load) }));

/** DEV only: start signed in (used by the shell harness, never by main.tsx). */
export interface ShellDevSession {
  apiKey: string;
  accessCode: string;
}

interface Props {
  /** Honoured only when import.meta.env.DEV is true. */
  devSession?: ShellDevSession;
}

type Stage = 'auth' | 'apikey' | 'app';

function Loading() {
  return <div className="p-8 text-sm text-slate-500">Loading</div>;
}

export default function Shell({ devSession }: Props) {
  const dev = import.meta.env.DEV ? devSession : undefined;
  const [stage, setStage] = useState<Stage>(dev ? 'app' : 'auth');
  const [apiKey, setApiKey] = useState(() => dev?.apiKey ?? sessionStorage.getItem('claude_api_key') ?? '');
  // The team password, kept in memory only (never storage): the new modules
  // send it to the TrendTrack proxy as their access code.
  const [accessCode, setAccessCode] = useState(dev?.accessCode ?? '');
  const [location, setLocation] = useState<ShellLocation>({ area: 'next', id: DEFAULT_NEXT_MODULE });
  // The last outdated destination, kept while a new module shows.
  const [legacyTarget, setLegacyTarget] = useState<LegacyItemId>('home');
  const [legacyLoaded, setLegacyLoaded] = useState(false);
  const [resetToken, setResetToken] = useState(0);
  // Bumped on every outdated destination opened (panel or internal link), so
  // a click always leaves the upload screen, even on the highlighted item.
  const [navToken, setNavToken] = useState(0);

  // New modules unmount when hidden: they keep their own state in their
  // stores (the research session) and re-read the library when shown.
  const openNext = (id: NextModuleId) => setLocation({ area: 'next', id });

  const showLegacy = (id: LegacyItemId) => {
    setLegacyLoaded(true);
    setLegacyTarget(id);
    setLocation({ area: 'legacy', id });
  };

  const openLegacy = (id: LegacyItemId) => {
    setNavToken((t) => t + 1);
    showLegacy(id);
  };

  const uploadNewData = () => {
    setResetToken((t) => t + 1);
    showLegacy(legacyTarget);
  };

  if (stage === 'auth') {
    return (
      <PasswordGate
        onSuccess={(password) => {
          setAccessCode(password);
          setStage('apikey');
        }}
      />
    );
  }

  if (stage === 'apikey') {
    return (
      <ApiKeyInput
        onSubmit={(key) => {
          setApiKey(key);
          setLocation({ area: 'next', id: DEFAULT_NEXT_MODULE });
          setStage('app');
        }}
      />
    );
  }

  const nextId = location.area === 'next' ? location.id : null;
  const legacyVisible = location.area === 'legacy';

  return (
    <div className="flex min-h-screen bg-cream">
      <ShellSidebar
        modules={NEXT_MODULES}
        location={location}
        onOpenNext={openNext}
        onOpenLegacy={openLegacy}
        onUploadNewData={uploadNewData}
      />
      <main className="flex-1 min-w-0 animate-fade-in">
        {NEXT_COMPONENTS.map(({ id, Component }) =>
          id === nextId ? (
            <ChunkErrorBoundary key={id}>
              <Suspense fallback={<Loading />}>
                <Component apiKey={apiKey} accessCode={accessCode} onOpen={openNext} />
              </Suspense>
            </ChunkErrorBoundary>
          ) : null,
        )}
        {legacyLoaded && (
          // One boundary for the whole outdated area, never re-keyed: re-keying
          // would remount LegacyApp and lose the uploaded dataset.
          <ChunkErrorBoundary hidden={!legacyVisible}>
            <Suspense fallback={legacyVisible ? <Loading /> : null}>
              <LegacyApp
                apiKey={apiKey}
                active={legacyTarget}
                onNavigate={openLegacy}
                resetToken={resetToken}
                navToken={navToken}
                visible={legacyVisible}
              />
            </Suspense>
          </ChunkErrorBoundary>
        )}
      </main>
    </div>
  );
}
