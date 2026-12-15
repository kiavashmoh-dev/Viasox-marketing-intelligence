"""Check a REVIEW.json against the brief's content JSON.

Usage: python3 check_matches.py REVIEW.json content.json

For each suggestion: "exact" when its row label is in the content JSON and
"current" is exactly that row's field (or, for an add-row, the afterRow label
is there); "label" when only the label is found; "none" when the label is not
a row of the content JSON (for example a spec cell or an export note).
Standard library only.
"""
import json
import sys


def classify(sug, rows):
    label = sug.get('afterRow') if sug['kind'] == 'add-row' else sug.get('row')
    row = rows.get(label)
    if row is None:
        return 'none'
    if sug['kind'] == 'add-row':
        return 'exact'
    field = sug.get('field')
    if field and row.get(field, '') == sug.get('current', ''):
        return 'exact'
    return 'label'


def main(review_path, content_path):
    review = json.load(open(review_path, encoding='utf-8'))
    content = json.load(open(content_path, encoding='utf-8'))
    rows = {r['label']: r for r in content['rows']}
    tally = {'exact': 0, 'label': 0, 'none': 0}
    for sug in review['suggestions']:
        result = classify(sug, rows)
        tally[result] += 1
        if result != 'exact':
            print('%-5s %-4s %-14s %s' % (result, sug['id'], sug['kind'], sug.get('row') or sug.get('afterRow')))
    print('%s: %d suggestions · exact %d · label only %d · not found %d' % (
        review['brief'], len(review['suggestions']), tally['exact'], tally['label'], tally['none']))


if __name__ == '__main__':
    main(sys.argv[1], sys.argv[2])
