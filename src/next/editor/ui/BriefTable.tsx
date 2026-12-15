/**
 * THE TABLE: every row of the brief as the engine returned it, in four
 * columns (LINE / SECTION · VISUAL · SCRIPT LINE · ON-SCREEN TEXT), scene
 * and section rows as full-width bands. Every cell is typed into in place;
 * the SCRIPT LINE cell is the same row field the written script shows.
 *
 * A row's actions (Rewrite line · Rewrite visual · Add a row below · Delete
 * row) show on hover and on keyboard focus, always in the same place, the
 * row's lower right corner; while the row is waiting or the engine is
 * writing, that place says so. Boxes and review suggestions open under the
 * row; a row the engine is adding shows where it will appear.
 */

import { Fragment, memo, useMemo } from 'react';
import type { Brief, BriefRow, RowField } from '../../engine/engineTypes';
import type { RowState } from '../briefStore';
import { afterKey, clearRowError, deleteRow, draftKey, editCell, getDraft, insertRow, regen, setDraft } from '../briefStore';
import { isBandRow, labelKey, labelNote } from '../editorFormat';
import type { PlacedSuggestion, ReviewPlacement } from '../reviewView';
import { setKey } from '../reviewView';
import type { SuggestionWork } from '../reviewStore';
import { releaseLinkedRow, setLinkedRow, useIsLinked } from '../rowLink';
import InlineText from './InlineText';
import RowStatus from './RowStatus';
import SuggestionCard from './SuggestionCard';
import { ConfirmBox, InstructionBox } from './ActionBox';
import { actionDomId, rowDomId, useFlash } from './editorDom';
import { FOCUS } from '../../ui/styles';

export type BoxKind = 'line' | 'visual' | 'add' | 'delete';
export interface OpenBox {
  rowId: string;
  kind: BoxKind;
}

const ACTION_BTN = `whitespace-nowrap rounded-md px-2 py-1 text-[11px] text-slate-600 hover:bg-cream hover:text-navy ${FOCUS}`;
const CELL_TEXT = 'text-[13px] leading-snug text-slate-800';


/** After a box under a row closes: focus goes back to the row's first action,
 *  or (while the row shows its working state instead) to the row's first button. */
function focusActions(rowId: string): void {
  requestAnimationFrame(() => {
    const action = document.getElementById(actionDomId(rowId));
    if (action) {
      action.focus();
      return;
    }
    focusRowNow(rowId);
  });
}

function focusRowNow(rowId: string): void {
  document.getElementById(rowDomId(rowId))?.querySelector<HTMLElement>('button:not([disabled])')?.focus();
}

/** After a change is sent from a box: focus goes to the row itself (its actions give way to its working state). */
function focusRow(rowId: string): void {
  requestAnimationFrame(() => focusRowNow(rowId));
}

// ─── One row ────────────────────────────────────────────────────────────────

interface RowProps {
  briefId: string;
  row: BriefRow;
  state: RowState | undefined;
  flashToken: number;
  inScript: boolean;
  removing: boolean;
  onShowInScript: (rowId: string) => void;
  onOpenCell: (rowId: string) => void;
  onBox: (box: OpenBox | null) => void;
}

const TableRow = memo(function TableRow({ briefId, row, state, flashToken, inScript, removing, onShowInScript, onOpenCell, onBox }: RowProps) {
  const linked = useIsLinked(row.id);
  const flashRef = useFlash<HTMLTableRowElement>(`row:${row.id}`, flashToken);
  const band = isBandRow(row);
  const key = labelKey(row.label);
  const note = labelNote(row.label);
  const working = state && state.phase !== 'error' && state.work !== 'edit';
  const deleting = state?.work === 'delete' && state.phase !== 'error';
  // While the engine rewrites this row (or a suggestion is applied to it), its cells wait: typing
  // into the old text now would send it back over the engine's answer.
  const locked = Boolean(working && state?.work !== 'insert');

  const cell = (field: Exclude<RowField, 'label'>, name: string, placeholder: string) => (
    <InlineText
      value={row[field]}
      draftKey={draftKey(briefId, row.id, field)}
      label={`${name}, ${key}`}
      placeholder={placeholder}
      disabled={locked}
      onSave={(text) => editCell(briefId, row.id, field, text)}
      onOpen={() => onOpenCell(row.id)}
      textClass={CELL_TEXT}
      className={working && (state?.work === (field === 'shot' ? 'visual' : field) || state?.work === 'row' || state?.work === 'suggestion') ? 'opacity-50' : ''}
    />
  );

  const status = state && (state.phase !== 'error' || (state.work !== 'edit' && state.work !== 'suggestion')) && (
    <RowStatus
      state={state}
      onRetry={
        state.phase === 'error' && (state.work === 'line' || state.work === 'visual')
          ? () => {
              clearRowError(briefId, row.id);
              onBox({ rowId: row.id, kind: state.work === 'line' ? 'line' : 'visual' });
            }
          : state.phase === 'error' && state.work === 'delete'
            ? () => {
                clearRowError(briefId, row.id);
                onBox({ rowId: row.id, kind: 'delete' });
              }
            : undefined
      }
      onDismiss={state.phase === 'error' ? () => clearRowError(briefId, row.id) : undefined}
    />
  );

  const actions = (
    <div
      className={`absolute bottom-0 right-1.5 z-10 flex translate-y-1/2 items-center gap-0.5 rounded-lg border border-cream-border bg-white px-1 py-0.5 shadow-[0_4px_14px_-6px_rgba(30,58,95,0.25)] ${
        status ? '' : 'opacity-0 group-hover:opacity-100 group-focus-within:opacity-100'
      }`}
    >
      {status ? (
        <span className="px-1.5 py-0.5">{status}</span>
      ) : (
        <>
          <button
            id={actionDomId(row.id)}
            type="button"
            className={ACTION_BTN}
            onClick={() => onBox({ rowId: row.id, kind: 'line' })}
          >
            Rewrite line
          </button>
          <button type="button" className={ACTION_BTN} onClick={() => onBox({ rowId: row.id, kind: 'visual' })}>
            Rewrite visual
          </button>
          <button type="button" className={ACTION_BTN} onClick={() => onBox({ rowId: row.id, kind: 'add' })}>
            Add a row below
          </button>
          <button type="button" className={`${ACTION_BTN} hover:!text-[#9a3f26]`} onClick={() => onBox({ rowId: row.id, kind: 'delete' })}>
            Delete row
          </button>
        </>
      )}
    </div>
  );

  const labelButton = (
    <button
      type="button"
      onClick={() => inScript && onShowInScript(row.id)}
      title={inScript ? 'Show this line in the script' : 'This row has no spoken line'}
      className={`block w-full rounded-md px-1.5 py-1 text-left ${inScript ? 'hover:bg-navy/[0.035]' : 'cursor-default'} ${FOCUS}`}
    >
      <span className="block text-[12px] font-semibold tabular-nums tracking-wide text-navy">{key}</span>
      {note && <span className="mt-0.5 block text-[11px] leading-snug text-slate-500">{note}</span>}
    </button>
  );

  const rowClass = `group border-b border-cream-border/80 align-top transition-colors ${linked ? 'bg-warm-amber/[0.09]' : ''} ${
    removing ? 'bg-[#fbf1ee]/70' : ''
  } ${deleting ? 'opacity-50' : ''}`;

  const hover = {
    onMouseEnter: () => setLinkedRow(row.id),
    onMouseLeave: () => releaseLinkedRow(row.id),
    onFocus: () => setLinkedRow(row.id),
    onBlur: () => releaseLinkedRow(row.id),
  };

  if (band) {
    return (
      <tr id={rowDomId(row.id)} ref={flashRef} className={`${rowClass} bg-cream-deep/60`} {...hover}>
        <td colSpan={4} className="relative px-2 py-2">
          <div className="grid grid-cols-[minmax(7rem,auto)_1fr] items-start gap-x-3">
            <div>
              <button type="button" onClick={() => inScript && onShowInScript(row.id)} className={`block rounded-md px-1.5 py-1 text-left ${FOCUS}`}>
                <span className="block text-[12px] font-semibold uppercase tracking-[0.1em] text-navy">{row.label}</span>
              </button>
            </div>
            <div className="min-w-0">
              {cell('shot', 'Visual', 'No setting written')}
              {(row.line.trim() || row.overlay.trim()) && (
                <div className="mt-1 grid grid-cols-2 gap-3">
                  {cell('line', 'Script line', 'No line')}
                  {cell('overlay', 'On-screen text', 'None')}
                </div>
              )}
            </div>
          </div>
          {actions}
        </td>
      </tr>
    );
  }

  return (
    <tr id={rowDomId(row.id)} ref={flashRef} className={rowClass} {...hover}>
      <td className="px-1 py-1.5">{labelButton}</td>
      <td className="px-1 py-1.5">{cell('shot', 'Visual', 'No visual')}</td>
      <td className={`px-1 py-1.5 ${removing ? '[&_span]:line-through [&_span]:decoration-warm-terracotta/60' : ''}`}>
        {cell('line', 'Script line', 'Silent')}
      </td>
      <td className="relative px-1 py-1.5">
        {cell('overlay', 'On-screen text', 'None')}
        {actions}
      </td>
    </tr>
  );
});

// ─── The box under a row ────────────────────────────────────────────────────

function RowBox({ briefId, row, box, error, onBox }: { briefId: string; row: BriefRow; box: OpenBox; error: string | null; onBox: (b: OpenBox | null) => void }) {
  const key = labelKey(row.label);
  const close = () => {
    onBox(null);
    focusActions(row.id);
  };
  if (box.kind === 'delete') {
    const text = row.line.trim() || row.shot.trim();
    return (
      <ConfirmBox
        question={`Delete ${key}?`}
        detail={text ? `“${text.length > 220 ? `${text.slice(0, 220)}…` : text}”` : undefined}
        confirmLabel="Delete row"
        onClose={close}
        onConfirm={() => {
          onBox(null);
          void deleteRow(briefId, row.id);
          focusRow(row.id);
        }}
      />
    );
  }
  if (box.kind === 'add') {
    const dk = draftKey(briefId, row.id, 'box', 'add');
    return (
      <InstructionBox
        question="What should this row say?"
        draftKey={dk}
        sendLabel="Write it"
        placeholder="For example: she answers that she has tried bigger shoes."
        error={error}
        onClose={close}
        onSend={(instruction) => {
          onBox(null);
          void regen(briefId, { target: 'insert', afterRowId: row.id, instruction }).then((r) => {
            if (r.ok) setDraft(dk, null);
          });
          focusRow(row.id);
        }}
        extra={{
          label: 'Add an empty row',
          onClick: () => {
            onBox(null);
            void insertRow(briefId, row.id);
            focusRow(row.id);
          },
        }}
      />
    );
  }
  const field = box.kind === 'line' ? 'line' : 'shot';
  const dk = draftKey(briefId, row.id, 'box', box.kind);
  return (
    <InstructionBox
      question="What should change?"
      current={row[field].trim() || <span className="text-slate-400">{box.kind === 'line' ? 'Silent: no line yet' : 'No visual yet'}</span>}
      currentLabel={box.kind === 'line' ? `The line now (${key})` : `The visual now (${key})`}
      draftKey={dk}
      sendLabel="Rewrite"
      placeholder={box.kind === 'line' ? 'For example: shorter, and in her own words.' : 'For example: a close-up of her ankle instead of the wide.'}
      error={error}
      onClose={close}
      onSend={(instruction) => {
        onBox(null);
        void regen(briefId, { target: box.kind === 'line' ? 'line' : 'visual', rowId: row.id, instruction }).then((r) => {
          if (r.ok) setDraft(dk, null);
        });
        focusRow(row.id);
      }}
    />
  );
}

// ─── The table ──────────────────────────────────────────────────────────────

interface Props {
  briefId: string;
  brief: Brief;
  rows: Readonly<Record<string, RowState>>;
  flash: { ids: readonly string[]; token: number };
  box: OpenBox | null;
  onBox: (box: OpenBox | null) => void;
  onShowInScript: (rowId: string) => void;
  onOpenCell: (rowId: string) => void;
  /** Review mode. */
  review?: {
    id: string;
    placement: ReviewPlacement;
    work: Readonly<Record<string, SuggestionWork>>;
    expanded: ReadonlySet<string>;
    onToggle: (sid: string) => void;
    onShowRow: (rowId: string) => void;
  };
  /** The header's sticky offset class (it sits under the page's top bar when the page scrolls). */
  headClass: string;
}

function Cards({ list, review, row }: { list: PlacedSuggestion[]; review: NonNullable<Props['review']>; row: BriefRow }) {
  return (
    <tr className="border-b border-cream-border/60">
      <td colSpan={4} className="bg-cream/40 py-2 pl-[7.5rem] pr-3">
        <div className="space-y-2">
          {list.map(({ s, mode }) => (
            <SuggestionCard
              key={s.id}
              reviewId={review.id}
              s={s}
              mode={mode}
              row={row}
              work={review.work[s.id] ?? null}
              expanded={review.expanded.has(s.id)}
              onToggle={review.onToggle}
              onShowRow={review.onShowRow}
              set={review.placement.sets.get(setKey(s))}
            />
          ))}
        </div>
      </td>
    </tr>
  );
}

export default function BriefTable({ briefId, brief, rows, flash, box, onBox, onShowInScript, onOpenCell, review, headClass }: Props) {
  const inScript = useMemo(() => new Set(brief.script.map((l) => l.rowId)), [brief]);
  const flashSet = useMemo(() => new Set(flash.ids), [flash]);

  if (brief.rows.length === 0) {
    return <p className="py-6 text-sm text-slate-500">This brief has no rows.</p>;
  }

  return (
    <table className="w-full table-fixed border-collapse">
      <caption className="sr-only">The brief&rsquo;s table: every line, visual and on-screen text</caption>
      <colgroup>
        <col className="w-[7.5rem]" />
        <col className="w-[34%]" />
        <col className="w-[31%]" />
        <col />
      </colgroup>
      <thead className={`${headClass} z-[15] bg-cream`}>
        <tr className="border-b border-cream-border text-left text-[10.5px] font-semibold uppercase tracking-[0.1em] text-slate-500">
          <th scope="col" className="px-2.5 py-2">
            Line / section
          </th>
          <th scope="col" className="px-2.5 py-2">
            Visual
          </th>
          <th scope="col" className="px-2.5 py-2">
            Script line
          </th>
          <th scope="col" className="px-2.5 py-2">
            On-screen text
          </th>
        </tr>
      </thead>
      <tbody>
        {brief.rows.map((row) => {
          const state = rows[row.id];
          const insert = rows[afterKey(row.id)];
          const under = review?.placement.under.get(row.id);
          const after = review?.placement.after.get(row.id);
          const boxHere = box && box.rowId === row.id ? box : null;
          const boxError =
            boxHere && state?.phase === 'error'
              ? state.message
              : boxHere?.kind === 'add' && insert?.phase === 'error'
                ? insert.message
                : null;
          return (
            <Fragment key={row.id}>
              <TableRow
                briefId={briefId}
                row={row}
                state={state}
                flashToken={flashSet.has(row.id) ? flash.token : 0}
                inScript={inScript.has(row.id)}
                removing={review?.placement.removing.has(row.id) ?? false}
                onShowInScript={onShowInScript}
                onOpenCell={onOpenCell}
                onBox={onBox}
              />
              {boxHere && (
                <tr>
                  <td colSpan={4} className="px-2 py-2">
                    <RowBox briefId={briefId} row={row} box={boxHere} error={boxError} onBox={onBox} />
                  </td>
                </tr>
              )}
              {under && review && <Cards list={under} review={review} row={row} />}
              {after && review && <Cards list={after} review={review} row={row} />}
              {insert && (
                <tr className="border-b border-dashed border-cream-border">
                  <td colSpan={4} className="py-2 pl-[7.5rem] pr-3">
                    <RowStatus
                      state={insert}
                      onRetry={
                        insert.phase === 'error' && getDraft(draftKey(briefId, row.id, 'box', 'add')) !== undefined
                          ? () => {
                              clearRowError(briefId, afterKey(row.id));
                              onBox({ rowId: row.id, kind: 'add' });
                            }
                          : undefined
                      }
                      onDismiss={insert.phase === 'error' ? () => clearRowError(briefId, afterKey(row.id)) : undefined}
                    />
                  </td>
                </tr>
              )}
            </Fragment>
          );
        })}
      </tbody>
    </table>
  );
}
