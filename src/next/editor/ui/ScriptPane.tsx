/**
 * THE WRITTEN SCRIPT, set to be read: every line comes from brief.script as
 * the engine returned it, and each names its row. A drama shows the speaker
 * and a faint scene heading where a scene begins; other formats show Hook 1,
 * then the body, the offer and the call to action as the engine gives them.
 *
 * Clicking a line types into its row's SCRIPT LINE cell (the same row the
 * table shows, so the table changes with it). In a drama the box holds only
 * the words; saving keeps the row's speaker (scriptLine.ts). The small row name beside a
 * line shows the row in the table. Hovering or focusing a line lights up its
 * row.
 */

import { memo, useMemo } from 'react';
import type { Brief } from '../../engine/engineTypes';
import type { ActionResult, RowState } from '../briefStore';
import { draftKey, editCell } from '../briefStore';
import type { ScriptItem } from '../editorFormat';
import { isDrama, labelKey, scriptLayout } from '../editorFormat';
import { joinScriptLine, scriptBoxText } from '../scriptLine';
import { releaseLinkedRow, setLinkedRow, useIsLinked } from '../rowLink';
import InlineText from './InlineText';
import RowStatus from './RowStatus';
import { lineDomId, useFlash } from './editorDom';
import { RANK_TONE } from './editorTones';
import { FOCUS } from '../../ui/styles';

interface LineProps {
  briefId: string;
  item: ScriptItem;
  drama: boolean;
  state: RowState | undefined;
  flashToken: number;
  marker: { rank: 1 | 2 | 3; open: number } | undefined;
  removing: boolean;
  onShowInTable: (rowId: string) => void;
  onOpenLine: (rowId: string) => void;
  onShowSuggestion: (rowId: string) => void;
}

const ScriptLineView = memo(function ScriptLineView({
  briefId,
  item,
  drama,
  state,
  flashToken,
  marker,
  removing,
  onShowInTable,
  onOpenLine,
  onShowSuggestion,
}: LineProps) {
  const { row } = item;
  const linked = useIsLinked(row.id);
  const flashRef = useFlash<HTMLDivElement>(`line:${row.id}`, flashToken);
  const busy = state && state.phase !== 'error' && state.work !== 'edit' && state.work !== 'insert';
  const key = labelKey(row.label);
  // A drama's box holds only the words (the speaker has its own column): saving puts the speaker back.
  const saveLine = (text: string): Promise<ActionResult> => {
    const line = drama ? joinScriptLine(row.line, text) : text;
    if (line === row.line) return Promise.resolve({ ok: true });
    return editCell(briefId, row.id, 'line', line);
  };

  return (
    <>
      {item.heading && (
        <h3
          className={
            drama
              ? 'mb-1.5 mt-6 text-[11px] font-medium uppercase tracking-[0.12em] text-slate-400 first:mt-0'
              : 'mb-1 mt-5 text-[11px] font-medium uppercase tracking-[0.12em] text-warm-terracotta/80 first:mt-0'
          }
        >
          {item.heading}
        </h3>
      )}
      <div
        id={lineDomId(row.id)}
        ref={flashRef}
        onMouseEnter={() => setLinkedRow(row.id)}
        onMouseLeave={() => releaseLinkedRow(row.id)}
        onFocus={() => setLinkedRow(row.id)}
        onBlur={() => releaseLinkedRow(row.id)}
        className={`group grid scroll-mt-24 items-start gap-x-2 rounded-md transition-colors ${
          drama ? 'grid-cols-[4rem_5.5rem_1fr_0.75rem]' : 'grid-cols-[4rem_1fr_0.75rem]'
        } ${linked ? 'bg-warm-amber/[0.09]' : ''}`}
      >
        <button
          type="button"
          onClick={() => onShowInTable(row.id)}
          title="Show this row in the table"
          className={`mt-[5px] truncate rounded px-1 text-left text-[11px] tabular-nums text-slate-400 hover:text-navy ${FOCUS}`}
        >
          {key}
        </button>
        {drama && (
          <span className="mt-[5px] truncate text-[11px] font-medium uppercase tracking-wider text-slate-500" aria-hidden={!item.speaker}>
            {item.speaker ?? ''}
          </span>
        )}
        <div className={`min-w-0 ${busy ? 'opacity-50' : ''}`}>
          <InlineText
            value={drama ? scriptBoxText(row.line) : row.line}
            draftKey={draftKey(briefId, row.id, 'line', 'script')}
            label={drama && item.speaker ? `Script line, ${key}, ${item.speaker}` : `Script line, ${key}`}
            onSave={(text) => saveLine(text)}
            onOpen={() => onOpenLine(row.id)}
            disabled={Boolean(busy)}
            textClass="font-display text-[16px] leading-[1.55] text-slate-800"
          >
            <span className={`whitespace-pre-wrap font-display text-[16px] leading-[1.55] text-slate-800 ${removing ? 'line-through decoration-warm-terracotta/60' : ''}`}>
              {drama ? item.spoken : item.text}
            </span>
          </InlineText>
          {state && state.work !== 'edit' && (
            <div className="px-1.5 pb-1">
              <RowStatus state={state} compact />
            </div>
          )}
        </div>
        {marker ? (
          <button
            type="button"
            onClick={() => onShowSuggestion(row.id)}
            title={`${marker.open} open suggestion${marker.open === 1 ? '' : 's'}: show`}
            aria-label={`${marker.open} open suggestion${marker.open === 1 ? '' : 's'} on ${key}: show`}
            className={`mt-[9px] h-2 w-2 rounded-full ${RANK_TONE[marker.rank].dot} ${FOCUS}`}
          />
        ) : (
          <span />
        )}
      </div>
    </>
  );
});

interface Props {
  briefId: string;
  brief: Brief;
  rows: Readonly<Record<string, RowState>>;
  flash: { ids: readonly string[]; token: number };
  markers?: Map<string, { rank: 1 | 2 | 3; open: number }>;
  removing?: Set<string>;
  onShowInTable: (rowId: string) => void;
  onOpenLine: (rowId: string) => void;
  onShowSuggestion: (rowId: string) => void;
}

export default function ScriptPane({ briefId, brief, rows, flash, markers, removing, onShowInTable, onOpenLine, onShowSuggestion }: Props) {
  const items = useMemo(() => scriptLayout(brief), [brief]);
  const drama = isDrama(brief);
  const flashSet = useMemo(() => new Set(flash.ids), [flash]);
  if (items.length === 0) {
    return <p className="py-6 text-sm text-slate-500">This brief has no spoken lines yet. Type one into the table&rsquo;s SCRIPT LINE column.</p>;
  }
  return (
    <div className="space-y-0.5">
      {items.map((item) => (
        <ScriptLineView
          key={item.rowId}
          briefId={briefId}
          item={item}
          drama={drama}
          state={rows[item.rowId]}
          flashToken={flashSet.has(item.rowId) ? flash.token : 0}
          marker={markers?.get(item.rowId)}
          removing={removing?.has(item.rowId) ?? false}
          onShowInTable={onShowInTable}
          onOpenLine={onOpenLine}
          onShowSuggestion={onShowSuggestion}
        />
      ))}
    </div>
  );
}
