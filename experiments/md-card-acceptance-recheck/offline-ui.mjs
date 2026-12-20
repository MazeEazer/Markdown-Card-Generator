import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, writeFileSync } from 'node:fs'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { setTimeout as sleep } from 'node:timers/promises'
import { browser } from '../md-card-final-acceptance/browser.mjs'

const origin=process.env.MDCARD_ACCEPT_ORIGIN
const here=new URL('./',import.meta.url)
const records=[], exceptions=[]
const downloadsDir=pathToFileURL(mkdtempSync('/tmp/mdcard-recheck-downloads.')+'/')
const dsl=':::header\n# Контрольное восстановление\n:::\n\n:::text[О сайте]\nСодержание сохранилось.\n:::\n'
const source='textarea[aria-label="DSL сайта"]'
const fixture=readFileSync(new URL('../md-card-public-rendering-final/after/restaurant-glass-export-320-table-end.png',here))
const photo=new URL('test-photo.png',here)
writeFileSync(photo,fixture)
mkdirSync(new URL('downloads/',here),{recursive:true})
const store=()=>writeFileSync(new URL('offline-results.json',here),JSON.stringify({records,exceptions},null,2)+'\n')

await browser(async({send,evaluate,wait,click:basicClick,set,listen})=>{
  const click=name=>evaluate(name=>{
    const b=[...document.querySelectorAll('button')].find(x=>x.getClientRects().length&&
      [x.textContent.trim().replace(/^[▾▸＋]\s*/,''),x.title,x.getAttribute('aria-label')].includes(name))
    if(!b||b.disabled)throw Error('Кнопка недоступна: '+name)
    b.click()
  },name)
  let response, cancelled=false, failedSaves=0, loseResponse=false, failUpdate=false, modalAccept=true
  let genRequests=0, downloads=0
  const posted=[]
  listen(m=>{
    if(m.method==='Browser.downloadWillBegin')downloads++
    if(m.method==='Runtime.exceptionThrown')exceptions.push(m.params.exceptionDetails.exception?.description??m.params.exceptionDetails.text)
    if(m.method==='Page.javascriptDialogOpening')void send('Page.handleJavaScriptDialog',{accept:modalAccept}).catch(()=>{})
    if(m.method==='Fetch.requestPaused'){
      const {requestId,request}=m.params
      if(request.url.includes('/local/generate')){
        genRequests++
        if(response?.delay){
          cancelled=true
          setTimeout(()=>void send('Fetch.failRequest',{requestId,errorReason:'Aborted'}).catch(()=>{}),4000)
        }else void send('Fetch.fulfillRequest',{requestId,responseCode:response?.status??500,
          responseHeaders:[{name:'Content-Type',value:'application/json'}],body:Buffer.from(JSON.stringify(response?.body??{})).toString('base64')})
      }else if(request.method==='POST'){
        posted.push(JSON.parse(request.postData??'{}'))
        if(loseResponse){
          loseResponse=false
          void (async()=>{
            const created=await fetch(request.url,{method:'POST',headers:{'Content-Type':'application/json'},body:request.postData})
            assert(created.ok)
            await send('Fetch.failRequest',{requestId,errorReason:'ConnectionReset'})
          })()
        }else if(failedSaves>0){
          failedSaves--
          void send('Fetch.fulfillRequest',{requestId,responseCode:500,
            responseHeaders:[{name:'Content-Type',value:'application/json'}],body:Buffer.from('{"message":"Проверка сбоя записи"}').toString('base64')})
        }else void send('Fetch.continueRequest',{requestId})
      }else if(failUpdate && request.method==='PATCH')void send('Fetch.fulfillRequest',{requestId,responseCode:500,
        responseHeaders:[{name:'Content-Type',value:'application/json'}],body:Buffer.from('{"message":"Проверка сбоя записи"}').toString('base64')})
      else void send('Fetch.continueRequest',{requestId})
    }
  })
  await send('Fetch.enable',{patterns:[{urlPattern:'*/local/generate*'},{urlPattern:'*/rest/v1/sites*'}]})
  await send('Browser.setDownloadBehavior',{behavior:'allow',eventsEnabled:true,downloadPath:fileURLToPath(downloadsDir)})
  const size=(width,height)=>send('Emulation.setDeviceMetricsOverride',{width,height,mobile:false,deviceScaleFactor:1})
  await size(1440,940)
  const shot=async(name)=>{
    const {data}=await send('Page.captureScreenshot',{format:'jpeg',quality:81})
    writeFileSync(new URL(name+'.jpg',here),Buffer.from(data,'base64'))
  }
  const step=async(id,fn)=>{
    try{const detail=await fn();records.push({id,result:'pass',detail})}
    catch(error){records.push({id,result:'fail',error:String(error),state:await evaluate(()=>({url:location.href,text:document.body.innerText.slice(0,1000)})).catch(()=>null)});await shot('failed-'+id).catch(()=>{})}
    store()
    console.log(JSON.stringify(records.at(-1)))
  }
  const navigate=async(query)=>{await send('Page.navigate',{url:origin+'/'+query});await wait(()=>document.readyState==='complete')}
  const open=async(id)=>{assert(id);await navigate('?site='+id);await wait(()=>!!document.querySelector('.md-site h1'))}
  const create=async(name)=>{
    await navigate('?create=template')
    await wait(()=>!!document.querySelector('#site-name'))
    assert(await evaluate(()=>document.querySelector('form button[type=submit]').disabled))
    await set('#site-name',name)
    await click('Создать')
    await wait(()=>location.search.startsWith('?site=')&&!!document.querySelector('.md-site h1'))
    return evaluate(()=>new URLSearchParams(location.search).get('site'))
  }
  const showSource=async()=>evaluate(s=>{document.querySelector(s).closest('details').open=true},source)
  const textSource=()=>evaluate(s=>document.querySelector(s).value,source)
  const saveButton=()=>evaluate(()=>[...document.querySelectorAll('button')].find(x=>x.textContent==='Сохранить')?.disabled)
  const stored=async(id)=>{const a=await fetch(origin+'/rest/v1/sites').then(r=>r.json());return a.find(x=>x.id===id)}
  let first,second,stable
  await step('manual-create-empty',async()=>{first=await create('Приёмка: ручной сайт');assert((await stored(first)).dsl.includes('ручной сайт'))})
  await step('header-photo',async()=>{
    assert(first)
    await click('Основные данные сайта')
    await wait(()=>!!document.querySelector('#site-block-form input[type=file]'))
    await set('#site-block-form input','Приёмка: фото и ручное редактирование')
    const {root}=await send('DOM.getDocument')
    const {nodeId}=await send('DOM.querySelector',{nodeId:root.nodeId,selector:'#site-block-form input[type=file]'})
    await send('DOM.setFileInputFiles',{nodeId,files:[fileURLToPath(photo)]})
    await wait(()=>[...document.querySelectorAll('#site-block-form input')].some(x=>x.value.startsWith('data:image/')))
    await click('Применить')
    await wait(()=>document.querySelector('.md-site h1')?.textContent.includes('фото')&&!!document.querySelector('.md-site img[src^="data:image/"]'))
  })
  await step('section-add',async()=>{
    await click('Добавить раздел')
    const has=await evaluate(()=>!!document.querySelector('#site-block-form textarea'))
    if(!has) await evaluate(()=>{const x=[...document.querySelectorAll('button')].find(b=>b.textContent.trim()==='Текст');if(!x)throw Error('Нет типа Текст');x.click()})
    await wait(()=>!!document.querySelector('#site-block-form textarea'))
    await set('#site-block-form input','Контрольный раздел')
    await set('#site-block-form textarea','Проверка форматирования **жирным**.')
    await click('Применить')
    await wait(()=>[...document.querySelectorAll('.md-site strong')].some(x=>x.textContent==='жирным'))
  })
  const titles=()=>evaluate(()=>[...document.querySelectorAll('h3 button')].map(e=>e.innerText.replace(/^[▸▾]\s*/,'')))
  const sectionAction=(section,action)=>evaluate((section,action)=>{
    const b=[...document.querySelectorAll('h3 button')].find(x=>x.textContent.includes(section))
    const a=b?.closest('h3')?.parentElement.querySelector('[aria-label="'+action+'"]')
    if(!a||a.disabled)throw Error(section+' '+action)
    a.click()
  },section,action)
  await step('section-move-buttons',async()=>{
    const old=(await titles()).indexOf('Контрольный раздел');assert(old>0)
    await sectionAction('Контрольный раздел','Переместить вверх')
    assert.equal((await titles()).indexOf('Контрольный раздел'),old-1)
  })
  await step('section-drag-drop',async()=>{
    const old=await titles()
    assert(old.length>1)
    await evaluate(()=>{
      const handles=[...document.querySelectorAll('[title="Перетащить раздел"]')]
      const transfer=new DataTransfer()
      handles[0].dispatchEvent(new DragEvent('dragstart',{bubbles:true,dataTransfer:transfer}))
      window.acceptanceDrag=transfer
    })
    await sleep(100)
    await evaluate(()=>{
      const target=[...document.querySelectorAll('[title="Перетащить раздел"]')].at(-1)
      target.dispatchEvent(new DragEvent('dragover',{bubbles:true,cancelable:true,dataTransfer:window.acceptanceDrag}))
      target.dispatchEvent(new DragEvent('drop',{bubbles:true,cancelable:true,dataTransfer:window.acceptanceDrag}))
    })
    await wait((name)=>[...document.querySelectorAll('h3 button')].at(-1)?.innerText.includes(name),[old[0]])
  })
  await step('section-delete',async()=>{
    await sectionAction('Контрольный раздел','Удалить раздел')
    await wait(()=>![...document.querySelectorAll('h3 button')].some(x=>x.textContent.includes('Контрольный раздел')))
  })
  await step('themes-accent',async()=>{
    for(const theme of ['glass','minimal','noir','vercel','glass']){
      await set('header select',theme)
      await wait(t=>document.body.innerText.includes('preview · '+t),[theme])
    }
    await set('input[type=color]','#347755')
    await showSource()
    await wait(s=>document.querySelector(s).value.includes('#347755'),[source])
  })
  await step('long-and-invalid-dsl',async()=>{
    await showSource()
    const base=await textSource()
    assert(base.includes(':::header'))
    stable=base.trimEnd()+'\n\n:::text[Длинная заметка]\n'+('Подробности ремонта и сроки согласуем заранее. '.repeat(130))+'\n:::\n'
    await set(source,stable)
    await wait(()=>document.querySelector('.md-site').textContent.includes('Длинная заметка'))
    await set(source,stable.replace(':::header',':::unknown'))
    await wait(()=>!!document.querySelector('[role=alert]')?.textContent)
    assert(await saveButton())
    assert(await evaluate(()=>[...document.querySelectorAll('button')].find(x=>x.textContent.trim()==='Опубликовать')?.disabled))
    assert(await evaluate(()=>document.querySelector('.md-site').textContent.includes('Длинная заметка')))
    assert((await textSource()).includes(':::unknown'))
    await shot('invalid-dsl')
    await set(source,stable)
    await wait(()=>!document.querySelector('[role=alert]'))
  })
  await step('save-reopen-photo',async()=>{
    assert(stable)
    await click('Сохранить')
    await wait(()=>[...document.querySelectorAll('span')].some(x=>x.textContent==='сохранено'))
    assert((await stored(first)).dsl.includes('Длинная заметка'))
    await open(first)
    assert(await evaluate(()=>!!document.querySelector('.md-site img[src^="data:image/"]')))
    assert(await evaluate(()=>document.querySelector('.md-site').textContent.includes('Длинная заметка')))
  })
  await step('switch-and-edit-again',async()=>{
    second=await create('Приёмка: второй сайт')
    const firstName=(await stored(first)).name
    const secondName=(await stored(second)).name
    for(const [id,name] of [[first,firstName],[second,secondName],[first,firstName],[second,secondName],[first,firstName]]){
      await click('← Назад')
      await wait(n=>[...document.querySelectorAll('li h2')].some(x=>x.textContent===n),[name])
      await evaluate(n=>[...document.querySelectorAll('li h2')].find(x=>x.textContent===n).closest('li').querySelector('button:not([aria-label])').click(),name)
      await wait((id,n)=>new URLSearchParams(location.search).get('site')===id&&document.querySelector('.md-site h1')?.textContent===n,[id,name])
    }
    await showSource()
    await set(source,(await textSource()).replace('Длинная заметка','Повторная правка'))
    await click('Сохранить')
    await wait(()=>[...document.querySelectorAll('span')].some(x=>x.textContent==='сохранено'))
    assert((await stored(first)).dsl.includes('Повторная правка'))
    assert(!(await stored(second)).dsl.includes('Повторная правка'))
  })
  await step('html-download',async()=>{
    await open(first)
    await click('Экспорт HTML')
    const dir=downloadsDir
    for(let i=0;i<30&&!readdirSync(dir).some(x=>x.endsWith('.html'));i++)await sleep(150)
    const file=readdirSync(dir).find(x=>x.endsWith('.html'));assert(file)
    const html=readFileSync(new URL(file,dir),'utf8')
    writeFileSync(new URL('downloads/'+file,here),html)
    assert.match(html,/data:image\//)
    assert.match(html,/Повторная правка|Длинная заметка/)
    await open(first)
    await shot('manual-editor')
  })
  await step('dirty-navigation-cancel',async()=>{
    await open(first)
    await showSource()
    const base=await textSource()
    await set(source,base.replace('Повторная правка','Несохранённое изменение'))
    modalAccept=false
    await click('← Назад')
    await wait(()=>location.search.startsWith('?site='))
    assert((await textSource()).includes('Несохранённое изменение'))
    assert(!(await stored(first)).dsl.includes('Несохранённое изменение'))
    await set(source,base)
    modalAccept=true
  })
  await step('edit-save-retry',async()=>{
    await open(first)
    await showSource()
    const changed=(await textSource()).replace('Повторная правка','Сохранение после сбоя')
    await set(source,changed)
    failUpdate=true
    await click('Сохранить')
    await wait(()=>document.body.innerText.includes('Не удалось сохранить'))
    assert.equal(await textSource(),changed)
    assert(!(await stored(first)).dsl.includes('Сохранение после сбоя'))
    failUpdate=false
    await click('Сохранить')
    await wait(()=>[...document.querySelectorAll('span')].some(x=>x.textContent==='сохранено'))
    assert((await stored(first)).dsl.includes('Сохранение после сбоя'))
  })
  await step('mobile-editor',async()=>{
    await size(390,844)
    await open(first)
    assert(await evaluate(()=>document.documentElement.scrollWidth<=innerWidth))
    await click('Основные данные сайта')
    await wait(()=>!!document.querySelector('#site-block-form input'))
    await set('#site-block-form input','Приёмка: мобильная правка')
    await click('Применить')
    await click('Сохранить')
    await wait(()=>[...document.querySelectorAll('span')].some(x=>x.textContent==='сохранено'))
    await shot('mobile-editor')
    await size(1440,940)
  })
  await step('invalid-dsl-export-guard',async()=>{
    await open(first)
    await showSource()
    const base=await textSource()
    await set(source,base.replace(':::header',':::unknown'))
    await wait(()=>!!document.querySelector('[role=alert]')?.textContent)
    const prior=downloads
    assert(await evaluate(()=>['Экспорт HTML','Экспорт Markdown','Опубликовать'].every(label=>
      [...document.querySelectorAll('button')].find(b=>b.textContent.trim()===label)?.disabled)))
    assert(await evaluate(()=>document.body.innerText.includes('Исправьте ошибки DSL перед экспортом.')))
    assert(await evaluate(()=>document.querySelector('.md-site h1')?.textContent.includes('мобильная правка')))
    assert.equal(downloads,prior)
    await set(source,base)
    await wait(()=>!document.querySelector('[role=alert]'))
    assert(await evaluate(()=>['Экспорт HTML','Экспорт Markdown'].every(label=>
      [...document.querySelectorAll('button')].find(b=>b.textContent.trim()===label)?.disabled===false)))
  })
  await step('markdown-export-ui',async()=>{
    await open(first)
    await click('Экспорт Markdown')
    const dir=downloadsDir
    for(let i=0;i<30&&!readdirSync(dir).some(x=>x.endsWith('.md'));i++)await sleep(150)
    const file=readdirSync(dir).find(x=>x.endsWith('.md'))
    assert.match(file??'',/приёмка-мобильная-правка/)
    const markdown=readFileSync(new URL(file,dir),'utf8')
    writeFileSync(new URL('downloads/'+file,here),markdown)
    assert.match(markdown,/Приёмка: мобильная правка/)
    assert.doesNotMatch(markdown,/:::header/)
    assert.match(markdown,/Сохранение после сбоя/)
  })
  await step('unapplied-form-blocks-exports-and-publish',async()=>{
    await open(first)
    await click('Основные данные сайта')
    await set('#site-block-form input','Не применено')
    assert(await evaluate(()=>['Экспорт HTML','Экспорт Markdown','Опубликовать'].every(label=>
      [...document.querySelectorAll('button')].find(b=>b.textContent.trim()===label)?.disabled)))
    await click('Отмена')
    assert(!(await stored(first)).dsl.includes('Не применено'))
  })
  const ask=async(opts={})=>{
    response=opts
    await navigate('?create=ai')
    await wait(()=>!!document.querySelector('#generate-description'))
    const text='Офлайн-проверка: небольшая мастерская делает рамки для фотографий.'
    await set('#generate-description',text)
    await click('Создать сайт')
    return text
  }
  await step('generation-minimum-and-limit',async()=>{
    await navigate('?create=ai')
    await wait(()=>!!document.querySelector('#generate-description'))
    await set('#generate-description','кратко')
    assert(await evaluate(()=>[...document.querySelectorAll('button')].find(x=>x.textContent==='Создать сайт').disabled))
    assert.equal(await evaluate(()=>document.querySelector('#generate-description').maxLength),3000)
  })
  for(const [id,opts] of [
    ['api-unavailable',{status:503,body:{error:'Модель временно недоступна.'}}],
    ['invalid-response',{status:200,body:{runId:'offline',outcome:'success',dsl:':::bad',message:null,attempts:1}}],
    ['generation-error',{status:200,body:{runId:'offline',outcome:'error',dsl:null,message:'Генерация не удалась.',attempts:2}}],
  ]) await step(id,async()=>{
    const text=await ask(opts)
    await wait(()=>!!document.querySelector('[role=alert]')?.textContent)
    assert.equal(await evaluate(()=>document.querySelector('#generate-description').value),text)
    assert(await evaluate(()=>location.search==='?create=ai'))
    assert(await evaluate(()=>[...document.querySelectorAll('button')].some(x=>x.textContent==='Создать сайт'&&!x.disabled)))
    return {message:await evaluate(()=>document.querySelector('[role=alert]').textContent)}
  })
  await step('cancel-generation',async()=>{
    await ask({delay:true})
    await wait(()=>[...document.querySelectorAll('button')].some(x=>x.textContent==='Остановить'))
    await click('Остановить')
    await wait(()=>[...document.querySelectorAll('button')].some(x=>x.textContent==='Создать сайт'&&!x.disabled))
    assert(cancelled)
    assert(await evaluate(()=>location.search==='?create=ai'))
  })
  await step('recovery-opens-editor',async()=>{
    await ask({status:200,body:{runId:'offline',outcome:'recovered',dsl,message:'Восстановлено',attempts:2}})
    await wait(()=>!!document.querySelector('aside[aria-label="Восстановление сайта"]')&&!!document.querySelector('.md-site h1'))
    const id=await evaluate(()=>new URLSearchParams(location.search).get('site'))
    assert.equal((await stored(id)).dsl,dsl)
    await shot('recovered-editor')
  })
  const generated={status:200,body:{runId:'offline',outcome:'recovered',dsl,message:'Восстановлено',attempts:2}}
  for(const failures of [1,3]) await step('generation-save-retry-'+failures,async()=>{
    failedSaves=failures
    const previously=genRequests
    const index=posted.length
    const text=await ask(generated)
    for(let i=0;i<failures;i++){
      await wait(()=>document.querySelector('[role=alert]')?.textContent.includes('не сохранился'))
      assert.equal(await evaluate(()=>document.querySelector('#generate-description').value),text)
      assert(await evaluate(()=>document.querySelector('#generate-description').disabled))
      await click('Повторить сохранение')
    }
    await wait(()=>!!document.querySelector('aside[aria-label="Восстановление сайта"]')&&!!document.querySelector('.md-site h1'))
    const id=await evaluate(()=>new URLSearchParams(location.search).get('site'))
    assert.equal((await stored(id)).dsl,dsl)
    assert.equal(genRequests,previously+1)
    assert.equal(posted.slice(index).length,failures+1)
    assert(posted.slice(index).every(site=>site.id===id&&site.dsl===dsl))
    const sites=await fetch(origin+'/rest/v1/sites').then(r=>r.json())
    assert.equal(sites.filter(x=>x.id===id).length,1)
  })
  await step('cancel-after-save-failure',async()=>{
    failedSaves=1
    const index=posted.length
    const before=genRequests
    await ask(generated)
    await wait(()=>document.querySelector('[role=alert]')?.textContent.includes('не сохранился'))
    await click('Отмена')
    await wait(()=>!document.querySelector('#generate-description'))
    assert.equal(genRequests,before+1)
    assert.equal(posted.length,index+1)
    assert.equal(await stored(posted[index].id),undefined)
  })
  await step('lost-save-response-no-duplicate',async()=>{
    loseResponse=true
    const before=genRequests
    const index=posted.length
    await ask(generated)
    await wait(()=>document.querySelector('[role=alert]')?.textContent.includes('не сохранился'))
    const id=posted[index].id
    assert.equal((await stored(id)).dsl,dsl)
    await click('Повторить сохранение')
    await wait(expected=>new URLSearchParams(location.search).get('site')===expected,[id])
    assert.equal(genRequests,before+1)
    assert.equal(posted.length,index+2)
    assert.equal(posted[index+1].id,id)
    const sites=await fetch(origin+'/rest/v1/sites').then(r=>r.json())
    assert.equal(sites.filter(x=>x.id===id).length,1)
  })
})
