#!/usr/bin/env python3
# Сводка живого A/B по сохранённым артефактам. Не ходит в сеть и не меняет
# результаты: читает summary.json, fact-audit.json, final-validation.json,
# html-metrics.json и пишет TYPED_HEADINGS_AB_RESULTS.json.
import json
import os
import statistics
import sys
from datetime import datetime, timezone

OUT = sys.argv[1] if len(sys.argv) > 1 else 'experiments/results/typed-headings-ab-2026-12-08'
DEST = os.path.join('experiments', 'TYPED_HEADINGS_AB_RESULTS.json')
CASES = json.load(open('experiments/quality-generation-cases.json', encoding='utf-8'))
TITLES = {c['id']: c['title'] for c in CASES}

summary = json.load(open(os.path.join(OUT, 'summary.json'), encoding='utf-8'))
audit = json.load(open(os.path.join(OUT, 'fact-audit.json'), encoding='utf-8'))
validation = json.load(open(os.path.join(OUT, 'final-validation.json'), encoding='utf-8'))
html = {f"{m['arm']}/{m['case']}": m for m in json.load(open(os.path.join(OUT, 'html-metrics.json'), encoding='utf-8')) if m.get('ok')}
audit_runs = {f"{r['arm']}/{r['case']}": r for r in audit['runs']}
valid_runs = {f"{r['arm']}/{r['case']}": r for r in validation}
summary_runs = {f"{r['arm']}/{r['case']}": r for r in summary['runs']}

rows = []
for arm in ('current', 'typed'):
    for case in TITLES:
        key = f'{arm}/{case}'
        s = summary_runs.get(key, {})
        a = audit_runs.get(key, {})
        v = valid_runs.get(key, {})
        h = html.get(key, {})
        rows.append({
            'arm': arm,
            'case': case,
            'title': TITLES[case],
            'order': s.get('order'),
            'outcome': s.get('outcome'),
            'chosen': s.get('chosen'),
            'strictValid': s.get('firstStrictValid'),
            'strictErrors': s.get('firstStrictErrors'),
            'strictError': a.get('strictError'),
            'repairSent': s.get('repairSent'),
            'firstFinish': s.get('firstFinish'),
            'firstTokensIn': s.get('firstTokensIn'),
            'firstTokensOut': s.get('firstTokensOut'),
            'firstLatencyMs': s.get('firstLatencyMs'),
            'repairTokensIn': s.get('repairTokensIn'),
            'repairTokensOut': s.get('repairTokensOut'),
            'repairLatencyMs': s.get('repairLatencyMs'),
            'rawFacts': a.get('rawFacts'),
            'docFacts': a.get('finalDocFacts'),
            'htmlFacts': a.get('finalHtmlFacts'),
            'missingHtml': (a.get('finalHtmlFacts') or {}).get('missing') or [],
            'missingRaw': (a.get('rawFacts') or {}).get('missing') or [],
            'risky': a.get('finalHtmlRisky'),
            # Выдуманные сведения считаем по документу, а не по HTML: в HTML
            # попадает шаблонная подпись «2ГИС», которой нет в описании.
            'novel': {'numbers': len((a.get('finalNovel') or {}).get('numbers') or []), 'links': len((a.get('finalNovel') or {}).get('links') or [])},
            'htmlNovel': a.get('finalHtmlNovel'),
            'ungroundedServices': a.get('ungroundedServices') or [],
            'schemaOk': v.get('schemaOk'),
            'finalErrors': len(v.get('errors') or []),
            'roundTrip': (v.get('roundTrip') or {}).get('ok'),
            'sections': v.get('sections') or [],
            'serviceCount': h.get('serviceCount'),
            'cardCount': h.get('cardCount'),
            'amenityCount': h.get('amenityCount'),
            'hoursLines': h.get('hoursLines'),
            'emptySections': h.get('emptySections') or [],
            'duplicateTitles': h.get('duplicateTitles') or [],
            'placeholder': h.get('placeholder'),
            'textChars': h.get('textChars'),
            'htmlChars': h.get('htmlChars'),
            'signals': h.get('signals') or {},
        })

def arm_summary(arm):
    xs = [r for r in rows if r['arm'] == arm]
    first_in = [r['firstTokensIn'] or 0 for r in xs]
    first_out = [r['firstTokensOut'] or 0 for r in xs]
    rep_in = [r['repairTokensIn'] or 0 for r in xs if r['repairSent']]
    rep_out = [r['repairTokensOut'] or 0 for r in xs if r['repairSent']]
    first_lat = [r['firstLatencyMs'] or 0 for r in xs]
    rep_lat = [r['repairLatencyMs'] or 0 for r in xs if r['repairSent']]
    return {
        'runs': len(xs),
        'outcomes': {o: sum(1 for r in xs if r['outcome'] == o) for o in sorted({r['outcome'] for r in xs})},
        'strictValidFirst': sum(1 for r in xs if r['strictValid']),
        'repairsSent': sum(1 for r in xs if r['repairSent']),
        'cleanAfterProcessing': sum(1 for r in xs if r['outcome'] in ('valid-first', 'valid-after-repair')),
        'recoveredAfterProcessing': sum(1 for r in xs if r['outcome'] in ('recovered-first', 'recovered-after-repair')),
        'schemaValidFinal': sum(1 for r in xs if r['schemaOk']),
        'roundTripFinal': sum(1 for r in xs if r['roundTrip']),
        'schemaErrorsFinal': sum(r['finalErrors'] for r in xs),
        'rawFacts': f"{sum(r['rawFacts']['present'] for r in xs)}/{sum(r['rawFacts']['total'] for r in xs)}",
        'docFacts': f"{sum(r['docFacts']['present'] for r in xs)}/{sum(r['docFacts']['total'] for r in xs)}",
        'htmlFacts': f"{sum(r['htmlFacts']['present'] for r in xs)}/{sum(r['htmlFacts']['total'] for r in xs)}",
        'casesWithNovelNumbers': sum(1 for r in xs if r['novel']['numbers']),
        'casesWithNovelLinks': sum(1 for r in xs if r['novel']['links']),
        'casesWithUngroundedServices': sum(1 for r in xs if r['ungroundedServices']),
        'casesWithEmptySections': sum(1 for r in xs if r['emptySections']),
        'casesWithDuplicateTitles': sum(1 for r in xs if r['duplicateTitles']),
        'casesWithPlaceholder': sum(1 for r in xs if r['placeholder']),
        'riskyCategories': sorted({x for r in xs for x in (r['risky'] or [])}),
        'tokens': {
            'firstIn': sum(first_in), 'firstOut': sum(first_out),
            'repairIn': sum(rep_in), 'repairOut': sum(rep_out),
            'total': sum(first_in) + sum(first_out) + sum(rep_in) + sum(rep_out),
        },
        'latencyMs': {
            'firstTotal': sum(first_lat), 'repairTotal': sum(rep_lat),
            'firstMean': round(statistics.mean(first_lat)), 'repairMean': round(statistics.mean(rep_lat)) if rep_lat else None,
        },
    }

result = {
    'experiment': 'typed-headings-ab',
    'generatedAt': datetime.now(timezone.utc).isoformat(),
    'protocol': 'experiments/TYPED_HEADINGS_AB_PROTOCOL.md',
    'run': {
        'startedAt': summary['generatedAt'],
        'model': 'GigaChat-3-Ultra',
        'temperature': 0.2,
        'maxTokens': 4000,
        'budgetPosts': summary['budget'],
        'completionPosts': summary['httpCompletions'],
        'reservedPosts': summary['httpPostsReserved'],
        'oauthRequests': summary['oauthRequests'],
        'repairsSent': summary['repairsSent'],
        'repairLimit': summary['repairLimit'],
        'stopped': summary['stopped'],
    },
    'byArm': {arm: arm_summary(arm) for arm in ('current', 'typed')},
    'runs': rows,
}
json.dump(result, open(DEST, 'w', encoding='utf-8'), ensure_ascii=False, indent=2)
open(DEST, 'a', encoding='utf-8').write('\n')

print('| Плечо | Кейс | Итог | Строгий первый | Ремонт | Сырые | Документ | HTML | Потеряно в HTML |')
print('|---|---|---|---:|---:|---:|---:|---:|---|')
for r in rows:
    lost = ', '.join(r['missingHtml']) or '—'
    print(f"| {r['arm']} | {r['case']} | {r['outcome']} | {r['strictValid']} | {r['repairSent']} | "
          f"{r['rawFacts']['present']}/{r['rawFacts']['total']} | {r['docFacts']['present']}/{r['docFacts']['total']} | "
          f"{r['htmlFacts']['present']}/{r['htmlFacts']['total']} | {lost} |")
print()
print('| Показатель | current | typed |')
print('|---|---:|---:|')
for key in ('rawFacts', 'docFacts', 'htmlFacts', 'strictValidFirst', 'repairsSent', 'cleanAfterProcessing', 'recoveredAfterProcessing', 'schemaValidFinal', 'roundTripFinal'):
    print(f"| {key} | {result['byArm']['current'][key]} | {result['byArm']['typed'][key]} |")
print()
for arm in ('current', 'typed'):
    t = result['byArm'][arm]['tokens']
    l = result['byArm'][arm]['latencyMs']
    print(f"{arm}: tokens in {t['firstIn']}+{t['repairIn']}={t['firstIn']+t['repairIn']}, out {t['firstOut']}+{t['repairOut']}={t['firstOut']+t['repairOut']}, total {t['total']}; "
          f"latency {l['firstTotal']/1000:.1f}+{l['repairTotal']/1000:.1f}={(l['firstTotal']+l['repairTotal'])/1000:.1f} s")
print(f"\nЗаписано: {DEST}")
