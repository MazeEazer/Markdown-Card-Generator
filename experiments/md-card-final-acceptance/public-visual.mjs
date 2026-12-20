import { readFileSync, writeFileSync, existsSync } from 'node:fs'
import { createServer } from 'vite'
import { browser } from './browser.mjs'
import { setTimeout as sleep } from 'node:timers/promises'

const here=new URL('./',import.meta.url)
const cases=JSON.parse(readFileSync(new URL('scenarios.json',here),'utf8'))
const vite=await createServer({server:{middlewareMode:true,ws:false}})
try{
  const {parseDsl}=await vite.ssrLoadModule('/src/document/dsl.ts')
  const {resolveTheme}=await vite.ssrLoadModule('/src/lib/themeEngine.ts')
  const {exportHtml}=await vite.ssrLoadModule('/src/lib/exportHtml.tsx')
  const {documentToMarkdown}=await vite.ssrLoadModule('/src/lib/documentMarkdown.ts')
  for(const item of cases){
    const final=new URL(item.id+'/final.md',here)
    if(!existsSync(final))continue
    const doc=parseDsl(readFileSync(final,'utf8')).document
    writeFileSync(new URL(item.id+'/public.html',here),exportHtml(doc,resolveTheme(doc)).html)
    writeFileSync(new URL(item.id+'/converted-markdown.md',here),documentToMarkdown(doc))
  }
}finally{await vite.close()}
await browser(async({send,wait,evaluate})=>{
  const rows=[]
  for(const item of cases){
    const url=new URL(item.id+'/public.html',here)
    if(!existsSync(url))continue
    for(const [kind,width,height,mobile] of [['desktop',1440,940,false],['mobile',390,844,true]]){
      await send('Emulation.setDeviceMetricsOverride',{width,height,mobile,deviceScaleFactor:1})
      await send('Page.navigate',{url:url.href})
      await wait(u=>location.href===u&&document.readyState==='complete',[url.href])
      await sleep(250)
      const metrics=await evaluate(()=>{
        const site=document.querySelector('.md-site')
        return {width:innerWidth, documentWidth:document.documentElement.scrollWidth,
          heading:site.querySelector('h1')?.innerText,theme:site.className,
          headings:[...site.querySelectorAll('h2')].map(e=>e.innerText),
          actions:[...site.querySelectorAll('.md-contact-bar a')].filter(e=>e.getBoundingClientRect().width>0).map(e=>[e.innerText,e.getAttribute('href')]),
          external:[...new Set([...site.querySelectorAll('a[href]')].map(e=>e.getAttribute('href')))],
          jsonLd:[...document.querySelectorAll('script[type="application/ld+json"]')].map(e=>JSON.parse(e.textContent))}
      })
      const {cssContentSize}=await send('Page.getLayoutMetrics')
      const {data}=await send('Page.captureScreenshot',{format:'jpeg',quality:85,captureBeyondViewport:true,
        clip:{x:0,y:0,width,height:cssContentSize.height,scale:1}})
      writeFileSync(new URL(item.id+'/'+kind+'.jpg',here),Buffer.from(data,'base64'))
      rows.push({id:item.id,kind,...metrics})
      console.log(item.id,kind,cssContentSize.height,metrics.documentWidth)
    }
  }
  writeFileSync(new URL('public-inspection.json',here),JSON.stringify(rows,null,2)+'\n')
})
