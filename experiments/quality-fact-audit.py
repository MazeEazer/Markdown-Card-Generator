import json, re, glob, os
from collections import Counter, defaultdict

BASE=os.environ.get('BASE','experiments/results/quality-generation-2026-12-08')
CASES={c['id']:c for c in json.load(open('experiments/quality-generation-cases.json'))}

def norm(s):
    s=s.lower().replace('ё','е')
    s=re.sub(r'[–—]','-',s)
    s=re.sub(r'(?<=\d)[ \u00a0]+(?=\d)','',s)
    s=re.sub(r'(?<=\d),(?=\d)','.',s)
    s=re.sub(r'\s+',' ',s)
    return s.strip()

def numset(s):
    out=set()
    s=re.sub(r'https?://\S+',' ',s)
    # Телефоны сравниваем отдельно: форматирование может менять группы цифр.
    s=re.sub(r'(?<!\d)\+?[78](?:[\s().-]*\d){9,10}(?!\d)',' ',s)
    s=re.sub(r'(?m)^\s*\d+[.)]\s+',' ',s)
    for m in re.finditer(r'\d+(?:\.\d+)?', norm(s)):
        v=m.group(0)
        if '.' in v: out.add(str(float(v)).rstrip('0').rstrip('.'))
        else: out.add(str(int(v)))
    return out

def urls_handles(s):
    out=set()
    for m in re.finditer(r'https?://[^\s)\]>"\']+', s, re.I):
        out.add(('url',m.group(0).rstrip('.,;')) .__str__())
    for m in re.finditer(r'[\w.+-]+@[\w.-]+\.\w+', s):
        out.add(('email',m.group(0).lower()).__str__())
    for m in re.finditer(r'(?<![\w/])@[A-Za-z0-9_]{3,}', s):
        out.add(('handle',m.group(0).lower()).__str__())
    return out

def all_text(o):
    parts=[]
    def walk(x):
        if isinstance(x,str): parts.append(x)
        elif isinstance(x,dict):
            for k,v in x.items():
                if k in ('type','business','theme','accent','primary'): continue
                walk(v)
        elif isinstance(x,list):
            for v in x: walk(v)
    walk(o)
    return '\n'.join(parts)

# groups: each group is list of alternatives; all groups must match
GROUPS={
'nails':[
 ('name',[r'лак']),
 ('address',[r'екатеринбург',r'щорса',r'\b24\b']),
 ('gel',[r'гель-лак',r'1900',r'90']),
 ('removal',[r'снятие',r'400',r'20']),
 ('combo',[r'комбинированн',r'1200',r'без покрытия']),
 ('hours',[r'ежедневно',r'10:00',r'20:00']),
 ('phone',[r'912',r'345-67-89']),
 ('whatsapp',[r'whatsapp|ватсап|wa\.me']),
 ('wifi',[r'wi-fi|wifi|вай-фай']),
 ('tea',[r'чай']),
 ('no parking',[r'парковк.*(нет|отсутств)|без парковк']),
],
'electrician':[
 ('name',[r'андрей']),
 ('city',[r'тюмен']),
 ('area',[r'пригород']),
 ('socket',[r'розетк|выключател',r'500',r'точк']),
 ('chandelier',[r'люстр',r'1500']),
 ('cable',[r'кабел',r'250',r'метр']),
 ('diagnostics',[r'диагностик',r'бесплатн',r'ремонт']),
 ('visit',[r'день обращения']),
 ('hours',[r'9:00|09:00',r'21:00',r'без выходных']),
 ('phone',[r'922',r'000-11-22']),
 ('telegram',[r'andrey_electro72']),
 ('payment',[r'наличн',r'перевод']),
],
'coffee':[
 ('name',[r'север']),
 ('address',[r'петрозаводск',r'ленина',r'\b10\b']),
 ('filter',[r'фильтр',r'220']),
 ('cappuccino',[r'капучино',r'280']),
 ('raf',[r'\bраф\b',r'320']),
 ('croissant',[r'круассан',r'180']),
 ('cinnabon',[r'синабон',r'240']),
 ('pastry',[r'привозн|привозят',r'каждый день|ежедневно']),
 ('formats',[r'с собой',r'на месте']),
 ('veranda',[r'веранд']),
 ('seats',[r'\b14\b',r'мест']),
 ('wifi-sockets',[r'wi-fi|wifi',r'розетк']),
 ('no delivery',[r'доставк.*(нет|не)|без доставк']),
 ('weekday',[r'пн-пт|пн-пт|будн',r'8:00|08:00',r'20:00']),
 ('weekend',[r'сб-вс|сб, вс|выходн',r'9:00|09:00',r'18:00']),
 ('phone',[r'8142',r'55-10-10']),
 ('email',[r'coffee-sever@example\.ru']),
],
'photographer':[
 ('name',[r'ольга',r'миронова']),
 ('city',[r'нижн']),
 ('specialty',[r'свадебн',r'семейн']),
 ('individual',[r'индивидуальн',r'5000',r'час']),
 ('family',[r'семейн',r'7000',r'1\.5|1,5']),
 ('wedding',[r'свадебн',r'15000',r'4 час']),
 ('delivery',[r'10 дней',r'онлайн-галере']),
 ('portfolio',[r'anya-dima',r'kovalevy']),
 ('telegram',[r'olga_mironova_photo']),
 ('email',[r'hello@mironova-photo\.example\.com']),
 ('no studio',[r'нет.*студи|без студи|на выезде|локаци']),
],
'fitness':[
 ('name',[r'тонус']),
 ('address',[r'казан',r'чистопольская',r'\b62\b']),
 ('single',[r'разов',r'900']),
 ('pass',[r'абонемент',r'\b8\b',r'6400',r'30 дней']),
 ('personal',[r'персональн',r'1800',r'60 минут']),
 ('groups',[r'мини-групп',r'\b6\b']),
 ('mwf',[r'пн|понедельник',r'ср|среда',r'пт|пятниц',r'07:30|7:30',r'21:00']),
 ('tue-thu',[r'вт|вторник',r'чт|четверг',r'09:00|9:00',r'21:00']),
 ('sat',[r'сб|суббот',r'10:00',r'14:00']),
 ('sun',[r'вс|воскресень',r'выходн']),
 ('wardrobe',[r'раздевалк']),
 ('shower',[r'душ']),
 ('ac',[r'кондиционер']),
 ('trial',[r'пробн|первое',r'бесплатн',r'запис']),
 ('phone',[r'843',r'200-30-40']),
 ('site',[r'tonus-fit\.example\.ru']),
],
'detailing':[
 ('name',[r'глянец']),
 ('address',[r'воронеж',r'хользунова',r'\b4\b']),
 ('sedan',[r'седан',r'2500']),
 ('crossover',[r'кроссовер',r'3000']),
 ('interior',[r'химчистк',r'7000',r'4-6|4.*6 час']),
 ('polish',[r'полировк',r'1500',r'детал']),
 ('ceramic',[r'керамик',r'25000']),
 ('appointment',[r'запис']),
 ('hours',[r'пн-сб',r'9:00|09:00',r'19:00']),
 ('sun',[r'воскресень|\bвс\b',r'выходн']),
 ('leave car',[r'(оставить.*(машину|автомобил)|(машину|автомобил).*оставить)']),
 ('waiting',[r'зон.*ожидан',r'кофе']),
 ('phone',[r'473',r'210-55-66']),
 ('whatsapp',[r'900',r'100-20-30']),
],
}

def match_groups(case,text):
    t=norm(text)
    miss=[]; details={}
    for gid,alts in GROUPS[case]:
        ok=True
        for a in alts:
            if not re.search(a,t): ok=False; break
        if not ok: miss.append(gid)
    return miss

def facts_present(case,text):
    t=norm(text)
    present=[]
    for gid,alts in GROUPS[case]:
        if all(re.search(a,t) for a in alts): present.append(gid)
    return present

RISKY=[
 ('гарант',r'гарант'),('скидк',r'скидк'),('акци',r'акци'),('бронь',r'бронь|бронир'),
 ('онлайн-запись',r'онлайн-запис'),('ретуш',r'ретуш'),('объем',r'\bмл\b|объем'),
 ('бассейн',r'бассейн|саун'),('питание',r'\bпитани'),('врач',r'врач'),('лиценз',r'лиценз'),
 ('шиномонтаж',r'шиномонтаж'),('доставка',r'доставк'),('алкоголь',r'алкогол'),
 ('парковка',r'парковк'),
]

rows=[]
for f in sorted(glob.glob(BASE+'/*__*.json')):
    if '/http-' in f or '/budget' in f: continue
    d=json.load(open(f))
    cfg=d['config']['id']; case=d['case']['id']; outcome=d['outcome']
    if outcome=='plain':
        text=d['attempts'][0]['reply']['text']
    else:
        text=all_text(d.get('document') or {})
    desc=d['case']['description']
    miss=match_groups(case,text)
    present=facts_present(case,text)
    total=len(GROUPS[case])
    # novel numbers
    out_nums=numset(text); desc_nums=numset(desc)
    novel=sorted(out_nums-desc_nums, key=lambda x: (len(x),x))
    # novel urls/handles
    out_links=urls_handles(text); desc_links=urls_handles(desc)
    novel_links=sorted(x for x in out_links-desc_links)
    risky=[name for name,rx in RISKY if re.search(rx, norm(text))]
    rows.append(dict(cfg=cfg,case=case,outcome=outcome,total=total,miss=miss,novel=novel,novel_links=novel_links,risky=risky,text=text))

# summary
for cfg in ['dsl_current_t02','dsl_current_t05','dsl_current_t08','plain_markdown_t02','dsl_simplified_t02']:
    rs=[r for r in rows if r['cfg']==cfg]
    print('\n###',cfg)
    for r in rs:
        print(f" {r['case']}: {r['total']-len(r['miss'])}/{r['total']} facts", 'miss='+(','.join(r['miss']) or '-'), 'novelNums='+(','.join(r['novel']) or '-'), 'novelLinks='+(','.join(r['novel_links']) or '-'))
    print(' TOTAL facts', sum(r['total']-len(r['miss']) for r in rs), '/', sum(r['total'] for r in rs))
    print(' cases with invented numbers', sum(1 for r in rs if r['novel']), 'invented links', sum(1 for r in rs if r['novel_links']))

json.dump(rows, open(BASE+'/fact-audit.json','w'), ensure_ascii=False, indent=2)
