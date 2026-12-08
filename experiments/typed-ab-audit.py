#!/usr/bin/env python3
# Аудит A/B по тем же группам фактов, что и quality-fact-audit.py.
# Определения групп не копируются: префикс существующего аудита исполняется
# как есть, чтобы критерии остались идентичными.
import json
import os
import re
import sys
from datetime import datetime, timezone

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
    return {'present': len(present), 'total': total, 'missing': [g for g in [x[0] for x in GROUPS[case]] if g not in present]}


def ungrounded_services(document, description):
    if not isinstance(document, dict):
        return []
    source = norm(description)
    out = []
    for section in document.get('sections') or []:
        if section.get('type') != 'services':
            continue
        for item in section.get('items') or []:
            title = (item.get('title') or '').strip()
            words = [w for w in re.findall(r'[а-яa-z0-9]{4,}', norm(title))]
            if title and words and not any(w in source for w in words):
                out.append(title)
    return out


runs = []
for name in sorted(os.listdir(OUT)):
    if not name.endswith('.json') or '__' not in name:
        continue
    run = json.load(open(os.path.join(OUT, name), encoding='utf-8'))
    arm = run.get('config', {}).get('id') or run.get('arm')
    case = run.get('case', {}).get('id')
    if arm not in ('current', 'typed') or case not in CASES:
        continue
    reply = (run.get('first') or {}).get('reply') or {}
    raw = reply.get('text') or ''
    document = run.get('document') or {}
    final_doc = all_text(document)
    html_path = os.path.join(OUT, 'sites', f'{arm}-{case}.html')
    final_html = ''
    if os.path.exists(html_path):
        final_html = strip_html(open(html_path, encoding='utf-8').read())
    strict = (run.get('first') or {}).get('strict') or {}
    strict_errors = [d for d in strict.get('diagnostics') or [] if d.get('severity') == 'error']
    row = {
        'arm': arm,
        'case': case,
        'title': CASES[case]['title'],
        'outcome': run.get('outcome'),
        'repairSent': bool(run.get('repairSent')),
        'strictValid': bool(strict.get('ok')) and not strict_errors,
        'strictError': (strict.get('error') or '') or '; '.join(d.get('message', '') for d in strict_errors[:3]),
        'rawFacts': facts(case, raw),
        'finalDocFacts': facts(case, final_doc),
        'finalHtmlFacts': facts(case, final_html) if final_html else None,
        'rawNovel': novel(raw, CASES[case]['description']),
        'finalNovel': novel(final_doc, CASES[case]['description']),
        'finalHtmlNovel': novel(final_html, CASES[case]['description']) if final_html else None,
        'rawRisky': risky(raw),
        'finalRisky': risky(final_doc),
        'finalHtmlRisky': risky(final_html) if final_html else None,
        'serviceTitles': [item.get('title') for s in document.get('sections') or [] if s.get('type') == 'services' for item in s.get('items') or []],
        'ungroundedServices': ungrounded_services(document, CASES[case]['description']),
        'sectionTypes': [s.get('type') for s in document.get('sections') or []],
        'finalErrors': [d.get('code') for d in run.get('finalDiagnostics') or [] if d.get('severity') == 'error'],
    }
    runs.append(row)


def arm_summary(arm):
    rows = [r for r in runs if r['arm'] == arm]
    total = len(rows)
    raw_present = sum(r['rawFacts']['present'] for r in rows)
    raw_total = sum(r['rawFacts']['total'] for r in rows)
    final_present = sum(r['finalDocFacts']['present'] for r in rows)
    final_total = sum(r['finalDocFacts']['total'] for r in rows)
    html_rows = [r for r in rows if r['finalHtmlFacts']]
    html_present = sum(r['finalHtmlFacts']['present'] for r in html_rows)
    html_total = sum(r['finalHtmlFacts']['total'] for r in html_rows)
    return {
        'runs': total,
        'outcomes': {o: sum(1 for r in rows if r['outcome'] == o) for o in sorted({r['outcome'] for r in rows})},
        'strictValid': sum(1 for r in rows if r['strictValid']),
        'repairsSent': sum(1 for r in rows if r['repairSent']),
        'rawFacts': f'{raw_present}/{raw_total}',
        'finalDocFacts': f'{final_present}/{final_total}',
        'finalHtmlFacts': f'{html_present}/{html_total}' if html_rows else None,
        'casesWithRawNovelNumbers': sum(1 for r in rows if r['rawNovel']['numbers']),
        'casesWithRawNovelLinks': sum(1 for r in rows if r['rawNovel']['links']),
        'casesWithFinalNovelNumbers': sum(1 for r in rows if r['finalNovel']['numbers']),
        'casesWithFinalNovelLinks': sum(1 for r in rows if r['finalNovel']['links']),
        'casesWithUngroundedServices': sum(1 for r in rows if r['ungroundedServices']),
        'rawRiskyCategories': sorted({x for r in rows for x in r['rawRisky']}),
        'finalRiskyCategories': sorted({x for r in rows for x in r['finalRisky']}),
        'finalErrors': sum(1 for r in rows if r['finalErrors']),
    }


result = {
    'generatedAt': datetime.now(timezone.utc).isoformat(),
    'source': SOURCE,
    'criteriaNote': 'Группы фактов, нормализация, novel numbers/links и риск-категории взяты из quality-fact-audit.py без изменений.',
    'runs': runs,
    'byArm': {arm: arm_summary(arm) for arm in ('current', 'typed')},
}
json.dump(result, open(os.path.join(OUT, 'fact-audit.json'), 'w', encoding='utf-8'), ensure_ascii=False, indent=2)

print(f"{'arm':8} {'case':13} {'outcome':22} {'strict':6} {'raw':7} {'doc':7} {'html':7} {'repair':6} novelN novelL ungrounded")
for r in runs:
    print(f"{r['arm']:8} {r['case']:13} {str(r['outcome']):22} {str(r['strictValid']):6} "
          f"{r['rawFacts']['present']}/{r['rawFacts']['total']:<5} {r['finalDocFacts']['present']}/{r['finalDocFacts']['total']:<5} "
          f"{(str(r['finalHtmlFacts']['present']) + '/' + str(r['finalHtmlFacts']['total'])) if r['finalHtmlFacts'] else '-':7} "
          f"{str(r['repairSent']):6} {len(r['finalNovel']['numbers']):6} {len(r['finalNovel']['links']):6} {';'.join(r['ungroundedServices']) or '-'}")

print('\nПо плечам:')
for arm, summary in result['byArm'].items():
    print(arm, json.dumps(summary, ensure_ascii=False))
