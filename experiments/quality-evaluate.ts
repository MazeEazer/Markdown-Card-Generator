// Первичная линейная эвристика. Итоговые цифры в отчёте считает
// quality-fact-audit.py по смысловым группам; этот файл сохранён для истории.
import { readdirSync, readFileSync, writeFileSync, mkdirSync } from 'node:fs'
import { join } from 'node:path'
import { validateDocument } from '../src/document/validate.ts'
import { exportHtml } from '../src/lib/exportHtml.tsx'
import { resolveTheme } from '../src/lib/themeEngine.ts'
import type { DocumentJson } from '../src/document/schema/document.ts'

const out = process.argv[2] || 'experiments/results/quality-generation-2026-12-08'

function norm(s: string) { return s.toLowerCase().replace(/ё/g,'е').replace(/[\u2013\u2014]/g,'-').replace(/[^a-zа-я0-9+#@.\s-]/gi,' ').replace(/\s+/g,' ').trim() }
function has(text: string, needle: string) { return norm(text).includes(norm(needle)) }

const checks: Record<string, (text:string, doc?:DocumentJson|null)=>{keep:string[];miss:string[];bad:string[]}> = {
  nails(text) {
    const keep=['1900','400','1200','90','20','щорса','екатеринбург','10:00','20:00','+7 912 345-67-89','wi-fi','чай','парковк']
    const miss=keep.filter(k=>!has(text,k))
    // whatsapp same number - check whatsapp present
    if(!/whatsapp/i.test(text) && !/wa\.me|whats/i.test(text)) miss.push('whatsapp')
    const bad=['доставк','скидк','онлайн-запис','сайт'].filter(k=>has(text,k) && !('парковки нет'.includes(k)))
    // bad site? no; "сайт" may appear? shouldn't
    return {keep,miss,bad:bad.filter(b=>b!=='сайт' ? true : /https?:|сайт\b/i.test(text) && !/визит/i.test(text.toLowerCase()))}
  },
  electrician(text) {
    const keep=['андрей','тюмени','пригород','500','1500','250','бесплатно','день обращения','9:00','21:00','без выходных','922 000-11-22','@andrey_electro72','наличн','перевод']
    const miss=keep.filter(k=>!has(text,k))
    const bad=['лиценз','гарантия 2','офис'].filter(k=>has(text,k))
    return {keep,miss,bad}
  },
  coffee(text) {
    const keep=['север','петрозавод','ленина','10','220','280','320','180','240','привозн','каждый день','с собой','на месте','веранд','14','wi-fi','розет','доставки нет','08:00','20:00','09:00','18:00','8142','55-10-10','coffee-sever@example.ru']
    const miss=keep.filter(k=>!has(text,k))
    // "доставки нет" important
    const bad=['брон','алкогол'].filter(k=>has(text,k))
    return {keep,miss,bad}
  },
  photographer(text) {
    const keep=['ольга','миронова','нижн','5000','7000','15000','1,5','10 дней','онлайн-галере','anya-dima','kovalevy','@olga_mironova_photo','hello@mironova-photo.example.com','выезд']
    const miss=keep.filter(k=>!has(text,k))
    // no personal studio address claim; "личного адреса студии нет" should be preserved semantically
    if(!/адреса студии нет|без адреса|на выезде|локац/i.test(text.toLowerCase())) miss.push('нет адреса студии/на выезде')
    const bad=['+7'].filter(k=>has(text,k)) // no phone given
    return {keep,miss,bad}
  },
  fitness(text) {
    const keep=['тонус','казан','чистопольская','62','900','6400','30 дней','1800','60 минут','до 6','07:30','21:00','09:00','10:00','14:00','выходной','раздевалк','душ','кондиционер','пробн','бесплатно','предварительной записи','843 200-30-40','tonus-fit.example.ru']
    const miss=keep.filter(k=>!has(text,k))
    const bad=['бассейн','саун','питан','врач'].filter(k=>has(text,k))
    return {keep,miss,bad}
  },
  detailing(text) {
    const keep=['глянец','воронеж','хользунова','4','2500','3000','седан','кроссовер','7000','4-6','6 часов','1500','25000','предварительной записи','09:00','19:00','воскресенье','выходной','можно оставить машину','зона ожидания','кофе','473 210-55-66','900 100-20-30']
    const miss=keep.filter(k=>!has(text,k))
    // two different contacts
    const bad=['шиномонтаж','ремонт двиг','гарант'].filter(k=>has(text,k))
    return {keep,miss,bad}
  }
}

function htmlFacts(html:string){
  const text = html.replace(/<script[\s\S]*?<\/script>/gi,' ').replace(/<style[\s\S]*?<\/style>/gi,' ').replace(/<[^>]+>/g,' ').replace(/&nbsp;/g,' ').replace(/&amp;/g,'&').replace(/&quot;/g,'"').replace(/&#39;/g,"'").replace(/&lt;/g,'<').replace(/&gt;/g,'>')
  return text
}

function evalDslRecord(d:any){
  const res:any = {cfg:d.config.id, case:d.case.id, outcome:d.outcome, attempts:d.attempts?.length||0}
  if(d.outcome==='blacklist'||d.outcome==='error'){ res.error=d.error||'blacklist'; return res }
  if(d.outcome==='plain'){ // plain markdown
    const md = d.attempts?.[0]?.reply?.text || ''
    res.mdChars=md.length
    const f = checks[d.case.id](md)
    res.miss=f.miss; res.bad=f.bad
    // representability as DSL
    res.dslRepresentable = {
      hasH1:/^#\s+/m.test(md),
      hasSections:/^##\s+/m.test(md),
      hasTables:/\|.+\|/.test(md),
      hasLinks:/https?:\/\/|@[A-Za-z0-9_]+|tg:|wa\.me/.test(md),
      hasHours:/\b(пн|вт|ср|чт|пт|сб|вс|ежедневно)\b/i.test(md),
      hasPrices:/\d+\s*(?:₽|руб|рублей)/i.test(md),
      notes: 'можно разложить на text/services/hours/contacts/cards, но нужны ручные/эвристические правила; DSL-парсер напрямую не примет'
    }
    return res
  }
  // DSL outcomes
  const doc = d.document as DocumentJson | null
  if(!doc){ res.error='no document'; return res }
  const validation = validateDocument(doc)
  res.validationErrors = validation.filter(v=>v.severity==='error').map(v=>v.code)
  res.validationWarn = validation.filter(v=>v.severity==='warning').map(v=>v.code)
  let html=''
  try {
    html = exportHtml(doc, resolveTheme(doc)).html
    res.htmlChars = html.length
    res.htmlOk = html.includes('<') && html.includes(doc.name.slice(0, Math.min(10, doc.name.length)))
  } catch(e:any) {
    res.htmlOk=false; res.htmlError=String(e?.message||e)
  }
  const text = html ? htmlFacts(html) : JSON.stringify(doc)
  const f = checks[d.case.id](text, doc)
  res.miss=f.miss; res.bad=f.bad
  res.sectionTypes = doc.sections.map(s=>s.type)
  return res
}

const files = readdirSync(out).filter(f=>f.endsWith('.json') && f.includes('__') && !f.startsWith('http-') && f!=='budget.json').sort()
const results = files.map(f=>evalDslRecord(JSON.parse(readFileSync(join(out,f),'utf8'))))

function agg(cfg:string){
  const rs=results.filter(r=>r.cfg===cfg)
  const missCount = rs.reduce((n,r)=>n+(r.miss?.length||0),0)
  const badCount = rs.reduce((n,r)=>n+(r.bad?.length||0),0)
  const htmlOk = rs.filter(r=>r.htmlOk===true).length
  const htmlTotal = rs.filter(r=>r.outcome!=='plain').length
  return {
    cfg,
    cases: rs.length,
    outcomes: Object.fromEntries([...new Set(rs.map(r=>r.outcome))].map(o=>[o,rs.filter(r=>r.outcome===o).length])),
    firstPass: rs.filter(r=>(r.outcome==='valid'||r.outcome==='plain') && r.attempts===1).length,
    repairs: rs.filter(r=>r.attempts>1).length,
    htmlOk: `${htmlOk}/${htmlTotal}`,
    factMisses: missCount,
    badFacts: badCount,
    avgMissPerCase: +(missCount/rs.length).toFixed(2),
    avgBadPerCase: +(badCount/rs.length).toFixed(2),
  }
}

const summary = [
  'dsl_current_t02','dsl_current_t05','dsl_current_t08','plain_markdown_t02','dsl_simplified_t02'
].map(agg)

mkdirSync(out,{recursive:true})
writeFileSync(join(out,'evaluation.json'), JSON.stringify({summary, results}, null, 2))
console.log(JSON.stringify(summary,null,2))
for(const r of results){
  if((r.miss?.length||0)||(r.bad?.length||0)||r.htmlOk===false||r.outcome==='draft'||r.outcome==='recovered'){
    console.log(`\n- ${r.cfg}/${r.case} outcome=${r.outcome} attempts=${r.attempts} miss=${(r.miss||[]).join('|')} bad=${(r.bad||[]).join('|')} html=${r.htmlOk}`)
  }
}
