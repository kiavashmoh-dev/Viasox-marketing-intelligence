"""Read a three-tab brief .docx (the brand's format, as the skills' renderer writes it, or the same after a trip through
Google Docs) back into the three-tab document JSON that doc_builder makes: {title, tabs:[{title, blocks:[...]}]}.

Standard library only (zipfile + xml.etree). A tab starts at a Title paragraph; Heading 1 paragraphs are headings;
numbered paragraphs are bullets; a two-column table is the key/value table; a table whose header has four cells is the
script table; a SECTION / FIELD / DIRECTION table is the strategy table. In the Script tab, the paragraph(s) between the
read-through label and the heading over the script table are the read-through."""
import re
import zipfile
import xml.etree.ElementTree as ET

W = '{http://schemas.openxmlformats.org/wordprocessingml/2006/main}'
RT_LABEL = re.compile(r"^(SCRIPT\s*[—–-]|THE TEXT ON THE AD|READ-?THROUGH|FULL (VOICEOVER|LYRICS|SCRIPT))", re.I)


class DocxError(Exception):
    pass


def _ptext(p):
    out = []
    for el in p.iter():
        if el.tag == W + 't':
            out.append(el.text or '')
        elif el.tag == W + 'tab':
            out.append('\t')
        elif el.tag in (W + 'br', W + 'cr'):
            if el.get(W + 'type') in (None, 'textWrapping'):
                out.append('\n')
    return ''.join(out)


def _style(p):
    s = p.find(W + 'pPr/' + W + 'pStyle')
    return s.get(W + 'val') if s is not None else ''


def _is_bullet(p):
    return p.find(W + 'pPr/' + W + 'numPr') is not None or _style(p).lower().startswith('list')


def _is_section_end(p):
    return p.find(W + 'pPr/' + W + 'sectPr') is not None


def _cell_paras(tc):
    out = []
    for el in tc:
        if el.tag == W + 'p':
            out.append(_ptext(el))
        elif el.tag == W + 'sdt':
            c = el.find(W + 'sdtContent')
            if c is not None:
                out.extend(_cell_paras(c))
    return out


def _vmerge(tc):
    v = tc.find(W + 'tcPr/' + W + 'vMerge')
    if v is None:
        return None
    return v.get(W + 'val') or 'continue'


def _elements(body):
    for el in body:
        if el.tag == W + 'sdt':
            c = el.find(W + 'sdtContent')
            if c is not None:
                for x in _elements(c):
                    yield x
        else:
            yield el


def read_document(path):
    try:
        z = zipfile.ZipFile(path)
        root = ET.fromstring(z.read('word/document.xml'))
    except Exception as e:  # noqa: BLE001
        raise DocxError(f"This file could not be read as a Word document ({e.__class__.__name__}).")
    body = root.find(W + 'body')
    if body is None:
        raise DocxError("This Word document has no body.")

    tabs = []
    cur = None

    def blocks():
        nonlocal cur
        if cur is None:
            cur = {'title': 'Editor Brief', 'blocks': []}
            tabs.append(cur)
        return cur['blocks']

    for el in _elements(body):
        if el.tag == W + 'p':
            st = _style(el).lower()
            t = _ptext(el)
            if st == 'title':
                cur = {'title': t.strip(), 'blocks': [{'kind': 'title', 'text': t.strip()}]}
                tabs.append(cur)
                continue
            if _is_section_end(el) and not t.strip():
                blocks().append({'kind': '_end'})
                continue
            if st.startswith('heading'):
                blocks().append({'kind': 'heading', 'text': t})
            elif _is_bullet(el) and t.strip():
                b = blocks()
                if b and b[-1]['kind'] == 'bullets':
                    b[-1]['items'].append(t)
                else:
                    b.append({'kind': 'bullets', 'items': [t]})
            else:
                blocks().append({'kind': 'paragraph', 'text': t})
        elif el.tag == W + 'tbl':
            trs = el.findall(W + 'tr')
            grid = [[(_cell_paras(tc), _vmerge(tc)) for tc in tr.findall(W + 'tc')] for tr in trs]
            if not grid:
                continue
            blocks().append(_table_block(grid))

    for tab in tabs:
        _tidy_tab(tab)
    if len(tabs) < 2:
        raise DocxError("No tabs were found: the brief needs its Editor Brief, Script and Strategy tabs.")
    doc = {'title': '', 'tabs': tabs}
    for b in tabs[0]['blocks']:
        if b['kind'] == 'kvTable':
            for r in b['rows']:
                if r['label'].strip().lower() == 'brief id' and r['value']:
                    doc['title'] = r['value'][0].strip()
    _find_readthrough(doc)
    return doc


def _join(paras):
    return '\n'.join(paras)


def _table_block(grid):
    head = [_join(c[0]).strip() for c in grid[0]]
    hj = ' · '.join(head).upper()
    if len(head) == 3 and re.match(r'SECTION · FIELD · DIRECTION', hj):
        groups = []
        for row in grid[1:]:
            cells = row + [([''], None)] * (3 - len(row))
            sec, vm = _join(cells[0][0]).strip(), cells[0][1]
            fld = {'field': _join(cells[1][0]), 'direction': _join(cells[2][0])}
            if groups and (vm == 'continue' or (not sec and vm is None)):
                groups[-1]['fields'].append(fld)
            else:
                groups.append({'section': sec, 'fields': [fld]})
        return {'kind': 'strategyTable', 'header': head, 'groups': groups}
    if len(head) == 4:
        rows = []
        for row in grid[1:]:
            cells = [_join(c[0]) for c in row] + [''] * (4 - len(row))
            rows.append({'label': cells[0], 'shot': cells[1], 'line': cells[2], 'overlay': cells[3]})
        return {'kind': 'scriptTable', 'header': head, 'rows': rows}
    if len(head) == 2:
        rows = []
        for row in grid:
            label = _join(row[0][0])
            value = row[1][0] if len(row) > 1 else []
            rows.append({'label': label, 'value': list(value)})
        return {'kind': 'kvTable', 'rows': rows}
    return {'kind': '_table', 'rows': [[_join(c[0]) for c in row] for row in grid]}


def _tidy_tab(tab):
    b = tab['blocks']
    # the renderer closes each tab with one empty paragraph (a section end, or the last paragraph of the document)
    b[:] = [x for x in b if x['kind'] != '_end']
    if b and b[-1]['kind'] == 'paragraph' and not b[-1]['text'].strip():
        b.pop()


def _find_readthrough(doc):
    for tab in doc['tabs']:
        b = tab['blocks']
        si = next((i for i, x in enumerate(b) if x['kind'] == 'scriptTable'), None)
        if si is None:
            continue
        # the heading over the script table
        hi = si - 1
        while hi >= 0 and b[hi]['kind'] == 'paragraph' and not b[hi]['text'].strip():
            hi -= 1
        if hi < 0 or b[hi]['kind'] != 'heading':
            return
        li = next((i for i in range(hi - 1, -1, -1) if b[i]['kind'] == 'paragraph' and RT_LABEL.match(b[i]['text'].strip())), None)
        if li is not None and li < hi - 1:
            parts = [x['text'] for x in b[li + 1:hi] if x['kind'] == 'paragraph']
            new = [{'kind': 'readThroughLabel', 'text': b[li]['text']},
                   {'kind': 'readThrough', 'text': '\n'.join(p for p in parts if p.strip())}]
            b[li:hi] = new
        elif hi >= 2 and b[hi - 1]['kind'] == 'paragraph' and b[hi - 2]['kind'] == 'paragraph':
            b[hi - 2] = {'kind': 'readThroughLabel', 'text': b[hi - 2]['text']}
            b[hi - 1] = {'kind': 'readThrough', 'text': b[hi - 1]['text']}
        return
