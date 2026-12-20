import { readFileSync, writeFileSync, mkdirSync } from 'node:fs'
import { mkdtempSync } from 'node:fs'
import { pathToFileURL } from 'node:url'
import { createServer } from 'vite'
import { browser } from '../md-card-final-acceptance/browser.mjs'
import { setTimeout as sleep } from 'node:timers/promises'

const here=new URL('./',import.meta.url)
const source=readFileSync(new URL('../md-card-final-acceptance/06-print/final.md',here),'utf8')
const tmp=mkdtempSync('/tmp/mdcard-contrast-check.')
mkdirSync(new URL('contrast/',here),{recursive:true})
const vite=await createServer({server:{middlewareMode:true,ws:false}})
const variants=[]
try{
  const {parseDsl}=await vite.ssrLoadModule('/src/document/dsl.ts')
  const {resolveTheme}=await vite.ssrLoadModule('/src/lib/themeEngine.ts')
  const {exportHtml}=await vite.ssrLoadModule('/src/lib/exportHtml.tsx')
  for(const theme of ['glass','minimal','noir','vercel']) for(const accent of ['#0a0a0a','#fffafa']){
    const doc=parseDsl(source).document
    doc.accent=accent
    const resolved=resolveTheme(doc,theme)
    const name=theme+'-'+accent.slice(1)
    const path=tmp+'/'+name+'.html'
    writeFileSync(path,exportHtml(doc,resolved).html)
    variants.push({name,path,accent,effective:resolved.colors.accent,foreground:resolved.colors.accentText})
  }
}finally{await vite.close()}
await browser(async({send,wait,evaluate})=>{
  for(const v of variants){
    await send('Emulation.setDeviceMetricsOverride',{width:390,height:844,mobile:true,deviceScaleFactor:1})
    await send('Page.navigate',{url:pathToFileURL(v.path).href})
    await wait(()=>!!document.querySelector('.md-site figure'))
    await evaluate(()=>document.querySelector('.md-site figure').closest('section')?.scrollIntoView())
    await sleep(220)
    const {data}=await send('Page.captureScreenshot',{format:'jpeg',quality:86})
    writeFileSync(new URL('contrast/'+v.name+'.jpg',here),Buffer.from(data,'base64'))
  }
})
writeFileSync(new URL('contrast/colors.json',here),JSON.stringify(variants.map(({path,...v})=>v),null,2)+'\n')
