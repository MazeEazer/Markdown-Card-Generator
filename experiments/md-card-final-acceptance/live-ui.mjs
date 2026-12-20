import assert from 'node:assert/strict'
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { createHash } from 'node:crypto'
import { browser } from './browser.mjs'

const origin=process.env.MDCARD_ACCEPT_ORIGIN
assert(origin)
const here=new URL('./',import.meta.url)
const cases=JSON.parse(readFileSync(new URL('scenarios.json',here),'utf8'))
assert.equal(cases.length,8)
writeFileSync(new URL('dispatch.json',here),JSON.stringify({started:new Date().toISOString(),inputs:createHash('sha256').update(readFileSync(new URL('scenarios.json',here))).digest('hex')},null,2),{flag:'wx'})
const save=(dir,file,value)=>writeFileSync(new URL(dir+'/'+file,here),JSON.stringify(value,null,2)+'\n')
await browser(async({send,evaluate,wait,click,set,listen})=>{
  const records=[], exceptions=[]
  let received, active, allowed=0
  listen(msg=>{
    if(msg.method==='Runtime.exceptionThrown') exceptions.push(msg.params.exceptionDetails.text)
    if(msg.method!=='Fetch.requestPaused')return
    const {requestId,request,responseStatusCode}=msg.params
    if(!responseStatusCode){
      const input=JSON.parse(request.postData??'{}')
      if(active?.description!==input.description||active.sent||allowed>=8){
        void send('Fetch.failRequest',{requestId,errorReason:'BlockedByClient'});return
      }
      active.sent=true;allowed++
      void send('Fetch.continueRequest',{requestId,interceptResponse:true})
    }else{
      void (async()=>{
        try{
          const body=await send('Fetch.getResponseBody',{requestId})
          received={status:responseStatusCode,body:JSON.parse(body.base64Encoded?Buffer.from(body.body,'base64').toString():body.body)}
        }finally{await send('Fetch.continueResponse',{requestId})}
      })()
    }
  })
  await send('Fetch.enable',{patterns:[{urlPattern:'*/local/generate',requestStage:'Request'}]})
  await send('Emulation.setDeviceMetricsOverride',{width:1440,height:940,deviceScaleFactor:1,mobile:false})
  for(const entry of cases){
    active={...entry,sent:false};received=null
    mkdirSync(new URL(entry.id+'/',here),{recursive:true})
    const row={id:entry.id}
    const when=Date.now()
    try {
      await send('Page.navigate',{url:origin+'/?create=ai'})
      await wait(()=>!!document.querySelector('#generate-description'))
      await set('#generate-description',entry.description)
      await click('Создать сайт')
      await wait(()=>location.search.startsWith('?site=')||!!document.querySelector('[role=alert]')?.textContent,[],155000)
      row.ui=await evaluate(()=>({siteId:new URLSearchParams(location.search).get('site'),title:document.querySelector('.md-site h1')?.textContent??null,
        error:document.querySelector('[role=alert]')?.textContent??null,banner:!!document.querySelector('aside[aria-label="Восстановление сайта"]')}))
      assert(active.sent)
    }catch(error){row.error=String(error)}
    row.wallMs=Date.now()-when
    row.requestSent=active.sent
    if(received){
      save(entry.id,'response.json',received)
      row.outcome=received.body.outcome
      if(received.body.runId){
        const {user_id,...journal}=await fetch(origin+'/rest/v1/generation_runs?run_id=eq.'+received.body.runId).then(r=>r.json())
        assert.equal(journal.prompt_base_version,'814697c12683')
        save(entry.id,'journal.json',journal)
        row.calls=journal.attempts.filter(x=>x.stage==='model').length
        if(received.body.dsl)writeFileSync(new URL(entry.id+'/final.md',here),received.body.dsl)
        if(row.ui?.siteId){
          const sites=await fetch(origin+'/rest/v1/sites').then(r=>r.json())
          const saved=sites.find(x=>x.id===row.ui.siteId)
          assert.equal(saved?.dsl,received.body.dsl)
        }
      }
    }
    const {data}=await send('Page.captureScreenshot',{format:'jpeg',quality:81})
    writeFileSync(new URL(entry.id+'/editor.jpg',here),Buffer.from(data,'base64'))
    records.push(row)
    writeFileSync(new URL('live-results.json',here),JSON.stringify({records,allowed,exceptions},null,2)+'\n')
    console.log(JSON.stringify(row))
  }
})
