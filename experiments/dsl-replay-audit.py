#!/usr/bin/env python3
# Аудит повторов сохранённых ответов: старый итог A/B и новый пайплайн на тех же
# сырых ответах. Группы фактов берутся из quality-fact-audit.py без изменений.
import json
import os
import re
import sys

OUT = sys.argv[1] if len(sys.argv) > 1 else 'experiments/results/typed-headings-ab-2026-12-08'
SOURCE = 'experiments/quality-fact-audit.py'

source = open(SOURCE, encoding='utf-8').read()
prefix = source.split('\nrows=[]', 1)[0]
fact = {}
exec(compile(prefix, SOURCE, 'exec'), fact)

norm = fact['norm']
numset = fact['numset']
urls_handles = fact['urls_handles']
all_text = fact['all_text']
GROUPS = fact['GROUPS']
match_groups = fact['match_groups']
RISKY = fact['RISKY']

CASES = {c['id']: c for c in json.load(open('experiments/quality-generation-cases.json', encoding='utf-8'))}


def strip_html(html):
    text = re.sub(r'<script[\s\S]*?</script>', ' ', html, flags=re.I)
    text = re.sub(r'<style[\s\S]*?</style>', ' ', text, flags=re.I)
    text = re.sub(r'<[^>]+>', ' ', text)
    text = text.replace('&nbsp;', ' ').replace('&amp;', '&').replace('&quot;', '"').replace('&#39;', "'")
    return text.replace('&lt;', '<').replace('&gt;', '>')


def novel(text, description):
    return {
        'numbers': sorted(numset(text) - numset(description), key=lambda x: (len(x), x)),
        'links': sorted(urls_handles(text) - urls_handles(description)),
    }


def risky(text):
    plain = norm(text)
    return [name for name, rx in RISKY if re.search(rx, plain)]


def facts(case, text):
    present = fact['facts_present'](case, text)
    total = len(GROUPS[case])
    return {'present': len(present), 'total': total,
            'missing': [group for group in [x[0] for x in GROUPS[case]] if group not in present]}


def html_of(path):
    return strip_html(open(path, encoding='utf-8').read()) if os.path.exists(path) else ''


rows = []
for name in sorted(os.listdir(OUT)):
    if not re.match(r'current__.+\.json$', name):
        continue
    run = json.load(open(os.path.join(OUT, name), encoding='utf-8'))
    case = run['case']['id']
    replay = json.load(open(os.path.join(OUT, 'replay', f'replay__{case}.json'), encoding='utf-8'))
    description = CASES[case]['description']
    raw = run['first']['reply']['text']
    old_doc = all_text(run.get('document') or {})
    new_doc = all_text(replay.get('document') or {})
    old_html = html_of(os.path.join(OUT, 'sites', f'current-{case}.html'))
    new_html = html_of(os.path.join(OUT, 'replay', 'sites', f'replay-{case}.html'))
    old_errors = [d for d in run.get('finalDiagnostics') or [] if d.get('severity') == 'error']
    new_errors = [d for d in replay.get('finalDiagnostics') or [] if d.get('severity') == 'error']
    rows.append({
        'case': case,
        'title': CASES[case]['title'],
        'oldOutcome': run.get('outcome'),
        'newOutcome': replay.get('outcome'),
        'calls': len(replay.get('calls') or []),
        'rawFacts': facts(case, raw),
        'oldDocFacts': facts(case, old_doc),
        'newDocFacts': facts(case, new_doc),
        'oldHtmlFacts': facts(case, old_html) if old_html else None,
        'newHtmlFacts': facts(case, new_html) if new_html else None,
        'oldNovel': novel(old_doc, description),
        'newNovel': novel(new_doc, description),
        'oldHtmlNovel': novel(old_html, description) if old_html else None,
        'newHtmlNovel': novel(new_html, description) if new_html else None,
        'oldRisky': risky(old_doc),
        'newRisky': risky(new_doc),
        'oldHtmlRisky': risky(old_html) if old_html else None,
        'newHtmlRisky': risky(new_html) if new_html else None,
        'oldErrors': [d.get('code') for d in old_errors],
        'newErrors': [d.get('code') for d in new_errors],
        'oldFixedCodes': run.get('fixedCodes') or [],
        'newFixedCodes': replay.get('fixedCodes') or [],
        'newSections': [s.get('type') for s in replay.get('document', {}).get('sections') or []],
        'newAmenities': [item.get('key') for s in replay.get('document', {}).get('sections') or []
                         if s.get('type') == 'amenities' for item in s.get('items') or []],
    })


def summary(key):
    def total(field):
        values = [r[field] for r in rows if r[field]]
        return f'{sum(v["present"] for v in values)}/{sum(v["total"] for v in values)}', len(values)

    out = {'cases': len(rows)}
    for field in ('rawFacts', 'oldDocFacts', 'newDocFacts', 'oldHtmlFacts', 'newHtmlFacts'):
        value, count = total(field)
        out[field] = value if count == len(rows) else f'{value} ({count} html)'
    out['oldValid'] = sum(1 for r in rows if not r['oldErrors'])
    out['newValid'] = sum(1 for r in rows if not r['newErrors'])
    out['oldOutcomes'] = {o: sum(1 for r in rows if r['oldOutcome'] == o) for o in sorted({r['oldOutcome'] for r in rows})}
    out['newOutcomes'] = {o: sum(1 for r in rows if r['newOutcome'] == o) for o in sorted({r['newOutcome'] for r in rows})}
    out['casesWithOldNovelNumbers'] = sum(1 for r in rows if r['oldNovel']['numbers'])
    out['casesWithNewNovelNumbers'] = sum(1 for r in rows if r['newNovel']['numbers'])
    out['casesWithOldNovelLinks'] = sum(1 for r in rows if r['oldNovel']['links'])
    out['casesWithNewNovelLinks'] = sum(1 for r in rows if r['newNovel']['links'])
    out['oldRiskyCategories'] = sorted({x for r in rows for x in r['oldRisky']})
    out['newRiskyCategories'] = sorted({x for r in rows for x in r['newRisky']})
    return out


result = {
    'source': SOURCE,
    'criteriaNote': 'Те же группы фактов, нормализация, novel numbers/links и риск-категории, что в A/B.',
    'runs': rows,
    'summary': summary('all'),
}
json.dump(result, open(os.path.join(OUT, 'replay', 'replay-audit.json'), 'w', encoding='utf-8'),
          ensure_ascii=False, indent=2)

print(f"{'case':13} {'old':22} {'new':10} {'raw':7} {'oldDoc':7} {'newDoc':7} {'oldHtml':7} {'newHtml':7} errors old->new")
for r in rows:
    def fmt(value):
        return f'{value["present"]}/{value["total"]}' if value else '-'
    print(f"{r['case']:13} {str(r['oldOutcome']):22} {str(r['newOutcome']):10} "
          f"{fmt(r['rawFacts']):7} {fmt(r['oldDocFacts']):7} {fmt(r['newDocFacts']):7} "
          f"{fmt(r['oldHtmlFacts']):7} {fmt(r['newHtmlFacts']):7} "
          f"{len(r['oldErrors'])} -> {len(r['newErrors'])}")
print(json.dumps(result['summary'], ensure_ascii=False))
