/**
 * LegacyApp — every module built before 2026-12-10, behind the shell's
 * "Outdated modules" disclosure. Frozen: kept working, not developed.
 *
 * This is the old App.tsx minus sign-in, key entry and the frame (the shell
 * in src/shell/ owns those). It owns everything the old App owned after the
 * key screen: the review analysis (useAnalysis), the upload and processing
 * screens, the processing-to-dashboard transition, the concept context
 * handed from Concepts & Angles to the Script Writer, and the same render
 * chain with the same props for every old module.
 *
 * Which destination is showing is controlled by the shell (`active`); every
 * internal navigation the old app did (Home's shortcuts, "write script from
 * angle", the Factory tour's "open the Factory", each module's Back) is
 * reported through `onNavigate` so the shell's panel stays in step.
 *
 * Loaded only by dynamic import from the shell. Imports nothing from
 * src/shell/ or src/next/, and never receives the access code.
 */
import { useState, useEffect, useRef } from 'react';
import type { ModuleId, ConceptContext } from './engine/types';
import CsvUploader from './components/CsvUploader';
import ProcessingView from './components/ProcessingView';
import Home from './components/Home';
import SegmentDiscovery from './components/modules/SegmentDiscovery';
import CustomerReviews from './components/modules/CustomerReviews';
import FactoryTour from './components/modules/FactoryTour';
import PersonaBuilder from './components/modules/PersonaBuilder';
import AnglesGenerator from './components/modules/AnglesGenerator';
import HookGenerator from './components/modules/HookGenerator';
import ScriptWriter from './components/modules/ScriptWriter';
import CommentIntelligence from './components/modules/CommentIntelligence';
import ProductIntelligence from './components/modules/ProductIntelligence';
import AutopilotBriefs from './components/modules/AutopilotBriefs';
import Factory2 from './components/factory2/Factory2';
import InspirationBank from './components/modules/InspirationBank';
import MemoryVault from './components/modules/MemoryVault';
import { useAnalysis } from './hooks/useAnalysis';
import { bootLegacyEngine } from './legacyBoot';

// The old engine's boot (formerly in src/main.tsx): runs once, when this
// module is first loaded.
bootLegacyEngine();

/** A destination of the old app: Home or one of the old modules. */
export type LegacyTarget = ModuleId | 'home';

type LegacyView = 'upload' | 'processing' | 'ready';

interface Props {
  apiKey: string;
  /** The destination showing (the shell's panel highlight). */
  active: LegacyTarget;
  /** Called for every internal navigation the old app did. */
  onNavigate: (target: LegacyTarget) => void;
  /** When this number changes, the upload screen shows ("Upload new data"). */
  resetToken: number;
  /** Changes on every destination opened (panel or internal link). */
  navToken: number;
  /** When false, show nothing but keep state (the open module stays mounted, hidden). */
  visible: boolean;
}

export default function LegacyApp({ apiKey, active, onNavigate, resetToken, navToken, visible }: Props) {
  const { analysis, resourceContext, progress, error: analysisError, processFiles } = useAnalysis();
  // Embedded review data normally loads at once, so the upload screen is
  // skipped (as after the old key screen) unless the shell asked for it.
  const [view, setView] = useState<LegacyView>(() => (resetToken > 0 || !analysis ? 'upload' : 'ready'));
  const [conceptAngleContext, setConceptAngleContext] = useState<ConceptContext | null>(null);

  // Follow the shell's props (adjusting state during render, not in an effect).
  const [seenReset, setSeenReset] = useState(resetToken);
  const [seenNav, setSeenNav] = useState(navToken);
  if (seenReset !== resetToken) {
    setSeenReset(resetToken);
    setView('upload');
  }
  if (seenNav !== navToken) {
    setSeenNav(navToken);
    // The old panel's Home cleared the concept context and left the upload
    // screen; picking a module left the upload screen too.
    if (active === 'home') setConceptAngleContext(null);
    if ((view === 'upload' || (view === 'processing' && analysisError)) && analysis) setView('ready');
  }

  const handleFiles = (csvFiles: File[], resourceFiles: File[]) => {
    setView('processing');
    processFiles(csvFiles, resourceFiles);
  };

  const handleModuleSelect = (moduleId: ModuleId) => {
    onNavigate(moduleId);
  };

  const handleBackToDashboard = () => {
    setConceptAngleContext(null);
    setView('ready');
    onNavigate('home');
  };

  const handleWriteScriptFromAngle = (context: ConceptContext) => {
    setConceptAngleContext(context);
    onNavigate('script');
  };

  // Transition from processing → dashboard when analysis completes
  useEffect(() => {
    if (view === 'processing' && progress?.stage === 'complete' && analysis) {
      const timer = setTimeout(() => setView('ready'), 500);
      return () => clearTimeout(timer);
    }
  }, [view, progress?.stage, analysis]);

  // Derive the effective view: if processing failed with an error, show upload immediately
  // (computed during render so we don't need a setState-in-effect cascade).
  const effectiveView: LegacyView = view === 'processing' && analysisError ? 'upload' : view;

  const renderView = () => {
    switch (effectiveView) {
      case 'upload':
        return (
          <CsvUploader
            onFiles={handleFiles}
            error={analysisError}
            onBack={analysis ? handleBackToDashboard : undefined}
          />
        );

      case 'processing':
        return progress ? (
          <ProcessingView progress={progress} />
        ) : (
          <ProcessingView progress={{ stage: 'organizing', currentProduct: '', percent: 0 }} />
        );

      case 'ready': {
        if (!analysis) return null;
        const activeModule = active === 'home' ? null : active;
        const moduleProps = { analysis, apiKey, resourceContext, onBack: handleBackToDashboard };
        return activeModule === null ? (
          <Home analysis={analysis} onNavigate={handleModuleSelect} />
        ) : activeModule === 'segments' ? (
          <SegmentDiscovery {...moduleProps} />
        ) : activeModule === 'persona' ? (
          <PersonaBuilder {...moduleProps} />
        ) : activeModule === 'angles' ? (
          <AnglesGenerator
            {...moduleProps}
            onWriteScript={handleWriteScriptFromAngle}
          />
        ) : activeModule === 'hooks' ? (
          <HookGenerator {...moduleProps} />
        ) : activeModule === 'script' ? (
          <ScriptWriter
            {...moduleProps}
            conceptAngleContext={conceptAngleContext}
          />
        ) : activeModule === 'comments' ? (
          <CommentIntelligence {...moduleProps} />
        ) : activeModule === 'product-intelligence' ? (
          <ProductIntelligence {...moduleProps} />
        ) : activeModule === 'autopilot' ? (
          <AutopilotBriefs {...moduleProps} />
        ) : activeModule === 'factory2' ? (
          <Factory2 {...moduleProps} />
        ) : activeModule === 'inspiration' ? (
          <InspirationBank apiKey={apiKey} onBack={handleBackToDashboard} />
        ) : activeModule === 'memory-vault' ? (
          <MemoryVault onBack={handleBackToDashboard} />
        ) : activeModule === 'customer-reviews' ? (
          <CustomerReviews {...moduleProps} />
        ) : activeModule === 'factory-tour' ? (
          <FactoryTour onBack={handleBackToDashboard} onOpenFactory={() => handleModuleSelect('autopilot')} />
        ) : null;
      }

      default:
        return null;
    }
  };

  // Hidden rather than unmounted while a new module shows, so the open
  // module keeps what was typed in it. A hidden <video> or <audio> would
  // keep playing, so pause them when the outdated area is hidden.
  const wrapRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!visible) wrapRef.current?.querySelectorAll<HTMLMediaElement>('video,audio').forEach((m) => m.pause());
  }, [visible]);

  return <div ref={wrapRef} className={visible ? 'contents' : 'hidden'}>{renderView()}</div>;
}
