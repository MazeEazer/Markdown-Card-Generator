#!/usr/bin/env python3
# Аудит финального живого прогона: те же группы фактов, нормализация,
# novel numbers/links и риск-категории, что в предыдущих экспериментах.
import json
import os
import re

OUT = os.environ.get('OUT', 'experiments/results/final-live-2026-12-08')
SOURCE = 'experiments/quality-fact-audit.py'
CASES = {c['id']: c for c in json.load(open('experiments/final-live-cases.json', encoding='utf-8'))}

source = open(SOURCE, encoding='utf-8').read()
prefix = source.split('\nrows=[]', 1)[0]
fact = {}
exec(compile(prefix, SOURCE, 'exec'), fact)

norm = fact['norm']
numset = fact['numset']
urls_handles = fact['urls_handles']
all_text = fact['all_text']
RISKY = fact['RISKY']


def strip_html(html):
    text = re.sub(r'<script[\s\S]*?</script>', ' ', html, flags=re.I)
    text = re.sub(r'<style[\s\S]*?</style>', ' ', text, flags=re.I)
    text = re.sub(r'<[^>]+>', ' ', text)
    text = text.replace('&nbsp;', ' ').replace('&amp;', '&').replace('&quot;', '"').replace('&#39;', "'")
    return text.replace('&lt;', '<').replace('&gt;', '>')


def facts(case, text):
    t = norm(text)
    present = [gid for gid, alts in CASES[case]['facts'] if all(re.search(a, t) for a in alts)]
    total = len(CASES[case]['facts'])
    return {'present': len(present), 'total': total,
            'missing': [gid for gid, _ in CASES[case]['facts'] if gid not in present]}


def novel(text, description):
    return {
        'numbers': sorted(numset(text) - numset(description), key=lambda x: (len(x), x)),
        'links': sorted(urls_handles(text) - urls_handles(description)),
    }


def html_novel(text, description):
    # «2ГИС» — подпись кнопки карты, а не число из описания.
    return novel(re.sub(r'2гис', '', text, flags=re.I), description)


def risky(text, description):
    plain = norm(text)
    described = norm(description)
    hits = []
    for name, rx in RISKY:
        # «акции» не должны срабатывать на «вакцинацию».
        if name == 'акци':
            rx = r'(?<![а-яё])акци'
        if re.search(rx, plain):
            hits.append(name)
    return {'hits': hits, 'ungrounded': [name for name in hits if not re.search(dict(RISKY)[name], described)]}


def read(path):
    return open(path, encoding='utf-8').read() if os.path.exists(path) else ''


rows = []
for case, meta in CASES.items():
    run = json.load(open(os.path.join(OUT, 'cases', f'{case}.json'), encoding='utf-8'))
    document = run.get('document') or {}
    doc_text = all_text(document)
    html = read(os.path.join(OUT, 'sites', f'{case}.html'))
    html_text = strip_html(html) if html else ''
    errors = [d for d in run.get('diagnostics') or [] if d.get('severity') == 'error']
    warnings = [d for d in run.get('diagnostics') or [] if d.get('severity') == 'warning']
    calls = run.get('calls') or []
    sections = document.get('sections') or []
    first = calls[0] if calls else None
    raw_text = ''
    if first:
        raw_path = os.path.join(OUT, first['rawFile'])
        if not os.path.exists(raw_path):
            # При повторном аудите каталог replay не содержит копию http/.
            raw_path = os.path.join('experiments/results/final-live-2026-12-08', first['rawFile'])
        raw = json.loads(read(raw_path))
        raw_text = (json.loads(raw['raw'])['choices'][0]['message']['content']
                    if raw.get('raw') else '')
    rows.append({
        'case': case,
        'title': meta['title'],
        'outcome': run.get('outcome'),
        'failureReason': run.get('failureReason'),
        'calls': len(calls),
        'firstPass': len(calls) == 1 and run.get('outcome') == 'valid',
        'phases': [os.path.basename(c['rawFile']).split('-', 2)[-1].replace('.json', '') for c in calls],
        'wallMs': run.get('wallMs'),
        'tokensIn': sum(c.get('tokensIn') or 0 for c in calls),
        'tokensOut': sum(c.get('tokensOut') or 0 for c in calls),
        'tokensPrecached': sum(c.get('tokensPrecached') or 0 for c in calls),
        'rawFacts': facts(case, raw_text) if raw_text else None,
        'docFacts': facts(case, doc_text),
        'htmlFacts': facts(case, html_text) if html_text else None,
        'novelDoc': novel(doc_text, meta['description']),
        'novelHtml': html_novel(html_text, meta['description']) if html_text else None,
        'riskyDoc': risky(doc_text, meta['description']),
        'riskyHtml': risky(html_text, meta['description']) if html_text else None,
        'errors': [d.get('code') for d in errors],
        'warnings': [d.get('code') for d in warnings],
        'fixedCodes': [a.get('fixedCodes') for a in run.get('attempts') or []],
        'roundTripOk': run.get('roundTripOk'),
        'sections': [s.get('type') for s in sections],
        'amenities': [item.get('key') for s in sections if s.get('type') == 'amenities'
                      for item in s.get('items') or []],
        'cards': [item.get('title') for s in sections if s.get('type') == 'cards'
                  for item in s.get('items') or []],
        'reviews': [item for s in sections if s.get('type') == 'reviews'
                    for item in s.get('items') or []],
        'hasAddress': bool(document.get('address')),
        'htmlHasStreet': bool(re.search(r'\b(?:ул\.|улица|пр\.|проспект|д\.)\s*\w', html_text)),
    })

summary = {
    'cases': len(rows),
    'valid': sum(1 for r in rows if r['outcome'] == 'valid'),
    'withoutErrors': sum(1 for r in rows if not r['errors']),
    'firstPass': sum(1 for r in rows if r['firstPass']),
    'docFacts': f"{sum(r['docFacts']['present'] for r in rows)}/{sum(r['docFacts']['total'] for r in rows)}",
    'rawFacts': f"{sum(r['rawFacts']['present'] for r in rows if r['rawFacts'])}/"
                 f"{sum(r['rawFacts']['total'] for r in rows if r['rawFacts'])}",
    'htmlFacts': f"{sum(r['htmlFacts']['present'] for r in rows if r['htmlFacts'])}/"
                 f"{sum(r['htmlFacts']['total'] for r in rows if r['htmlFacts'])}",
    'rawFactsByCase': {r['case']: f"{r['rawFacts']['present']}/{r['rawFacts']['total']}"
                       for r in rows if r['rawFacts']},
    'docFactsByCase': {r['case']: f"{r['docFacts']['present']}/{r['docFacts']['total']}" for r in rows},
    'htmlFactsByCase': {r['case']: f"{r['htmlFacts']['present']}/{r['htmlFacts']['total']}"
                        for r in rows if r['htmlFacts']},
    'missingRaw': {r['case']: r['rawFacts']['missing'] for r in rows
                   if r['rawFacts'] and r['rawFacts']['missing']},
    'missing': {r['case']: r['docFacts']['missing'] for r in rows if r['docFacts']['missing']},
    'missingHtml': {r['case']: r['htmlFacts']['missing'] for r in rows
                    if r['htmlFacts'] and r['htmlFacts']['missing']},
    'novelNumbers': {r['case']: r['novelDoc']['numbers'] for r in rows if r['novelDoc']['numbers']},
    'novelLinks': {r['case']: r['novelDoc']['links'] for r in rows if r['novelDoc']['links']},
    'novelNumbersHtml': {r['case']: r['novelHtml']['numbers'] for r in rows
                         if r['novelHtml'] and r['novelHtml']['numbers']},
    'novelLinksHtml': {r['case']: r['novelHtml']['links'] for r in rows
                       if r['novelHtml'] and r['novelHtml']['links']},
    'riskyDoc': {r['case']: r['riskyDoc'] for r in rows if r['riskyDoc']['hits']},
    'riskyHtml': {r['case']: r['riskyHtml'] for r in rows if r['riskyHtml'] and r['riskyHtml']['hits']},
    'calls': sum(r['calls'] for r in rows),
    'tokensIn': sum(r['tokensIn'] for r in rows),
    'tokensOut': sum(r['tokensOut'] for r in rows),
    'tokensPrecached': sum(r['tokensPrecached'] for r in rows),
    'wallMsCases': sum(r['wallMs'] for r in rows),
    'warnings': {r['case']: r['warnings'] for r in rows if r['warnings']},
    'roundTrip': all(r['roundTripOk'] for r in rows),
    'landscapeNoAddress': not next(r for r in rows if r['case'] == 'landscape')['hasAddress'],
    'landscapeNoStreet': not next(r for r in rows if r['case'] == 'landscape')['htmlHasStreet'],
    'landscapeReviewNoRating': all('rating' not in item
                                   for item in next(r for r in rows if r['case'] == 'landscape')['reviews']),
}

meta = json.load(open(os.path.join(OUT, 'summary.json'), encoding='utf-8'))
result = {
    'source': SOURCE,
    'criteriaNote': 'Те же группы фактов, нормализация, novel numbers/links и риск-категории, что в предыдущих экспериментах.',
    'run': {
        'completions': meta['completions'],
        'oauthCalls': meta['oauthCalls'],
        'budget': meta['budget'],
        'budgetExhausted': meta['budgetExhausted'],
        'model': meta['manifest']['model'],
        'temperature': meta['manifest']['temperature'],
        'systemPromptHash': meta['manifest']['systemPromptHash'],
        'productUnchanged': meta['productUnchanged'],
        'wallMs': meta['wallMs'],
    },
    'runs': rows,
    'summary': summary,
}
os.makedirs(OUT, exist_ok=True)
json.dump(result, open(os.path.join(OUT, 'final-audit.json'), 'w', encoding='utf-8'),
          ensure_ascii=False, indent=2)

print(f"{'case':11} {'outcome':8} {'calls':5} {'raw':7} {'facts':7} {'html':7} {'errors':6} {'warnings':8} tokens in/out")
for r in rows:
    def fmt(value):
        return f"{value['present']}/{value['total']}" if value else '-'
    print(f"{r['case']:11} {r['outcome']:8} {r['calls']:5} {fmt(r['rawFacts']):7} {fmt(r['docFacts']):7} "
          f"{fmt(r['htmlFacts']):7} {len(r['errors']):6} {','.join(r['warnings']) or '-':8} "
          f"{r['tokensIn']}/{r['tokensOut']}")
print(json.dumps(summary, ensure_ascii=False, indent=2))
