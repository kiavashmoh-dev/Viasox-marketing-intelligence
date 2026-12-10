/**
 * ChunkErrorBoundary — catches a module that fails to load (a lazy chunk
 * from an older deploy, a dropped connection) so the panel stays usable
 * instead of the whole page going blank.
 */
import { Component } from 'react';
import type { ReactNode } from 'react';

interface Props {
  children: ReactNode;
  /** When true, a failure shows nothing (the area is hidden behind another module). */
  hidden?: boolean;
}

interface State {
  failed: boolean;
}

export default class ChunkErrorBoundary extends Component<Props, State> {
  state: State = { failed: false };

  static getDerivedStateFromError(): State {
    return { failed: true };
  }

  render() {
    if (!this.state.failed) return this.props.children;
    if (this.props.hidden) return null;
    return (
      <div className="p-8 text-sm text-slate-600">
        <p>This part of the app could not load. Reload the page to get the latest version.</p>
        <button
          type="button"
          onClick={() => window.location.reload()}
          className="mt-4 rounded-lg border border-slate-300 px-4 py-2 text-sm text-slate-700 hover:bg-slate-50"
        >
          Reload the page
        </button>
      </div>
    );
  }
}
