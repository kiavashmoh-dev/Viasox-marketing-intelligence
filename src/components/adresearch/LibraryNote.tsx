/**
 * The strategist's own note on a Reference Library entry. Saved when she
 * leaves the field; a quiet "Saved" confirms it.
 */

import { useEffect, useId, useRef, useState } from 'react';
import { setLibraryNote } from '../../research/researchStore';
import { errorMessage } from './adResearchFormat';

interface Props {
  refKey: string;
  initial: string;
  /** Called after a successful save (the module re-reads the library). */
  onSaved: () => void;
}

export default function LibraryNote({ refKey, initial, onSaved }: Props) {
  const id = useId();
  const [value, setValue] = useState(initial);
  const [saved, setSaved] = useState(initial);
  const [state, setState] = useState<'idle' | 'saving' | 'saved' | 'error'>('idle');
  const [error, setError] = useState<string | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(
    () => () => {
      if (timer.current) clearTimeout(timer.current);
    },
    [],
  );

  const save = async () => {
    if (value === saved) return;
    const text = value;
    setState('saving');
    setError(null);
    try {
      const next = await setLibraryNote(refKey, text);
      if (!next) throw new Error('This reference is no longer in the library.');
      setSaved(text);
      setState('saved');
      if (timer.current) clearTimeout(timer.current);
      timer.current = setTimeout(() => setState('idle'), 2400);
      onSaved();
    } catch (err) {
      setState('error');
      setError(`The note was not saved. ${errorMessage(err)}`);
    }
  };

  return (
    <div className="rounded-xl border border-cream-border bg-cream/50 px-3 pb-2 pt-2.5">
      <div className="flex items-baseline justify-between gap-3">
        <label htmlFor={id} className="text-xs font-medium text-slate-600">
          Your note
        </label>
        <span aria-live="polite" className="text-[11px] text-slate-400">
          {state === 'saving' ? 'Saving' : state === 'saved' ? 'Saved' : ''}
        </span>
      </div>
      <textarea
        id={id}
        value={value}
        onChange={(e) => setValue(e.target.value)}
        onBlur={() => void save()}
        rows={2}
        placeholder="Why you kept it, or what to make from it"
        className="mt-1 block w-full resize-y rounded-lg border border-transparent bg-white px-3 py-2 text-[13px] leading-relaxed text-slate-800 placeholder:text-slate-400 focus:border-cream-border focus:outline-none focus:ring-2 focus:ring-navy/20"
      />
      {error && (
        <p role="alert" className="mt-1.5 text-xs text-red-700">
          {error}
        </p>
      )}
    </div>
  );
}
