import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { mkdtempSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'

export async function browser(task) {
  const profile = mkdtempSync(join(tmpdir(), 'mdcard-accept-chrome-'))
  const chrome = spawn('/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', [
    '--headless=new','--remote-debugging-port=0','--disable-background-networking','--disable-component-update',
    '--disable-gpu','--no-first-run','--no-default-browser-check','--user-data-dir='+profile,'about:blank',
  ],{stdio:'ignore'})
  let ws
  try {
    let tab
    for(let i=0;i<80&&!tab;i++) {
      try {
        const port=readFileSync(join(profile,'DevToolsActivePort'),'utf8').split('\n')[0]
        tab=(await fetch('http://127.0.0.1:'+port+'/json/list').then(r=>r.json())).find(x=>x.type==='page')
      }catch{await sleep(100)}
    }
    assert(tab)
    ws=new WebSocket(tab.webSocketDebuggerUrl)
    await new Promise((ok,fail)=>{ws.onopen=ok;ws.onerror=fail})
    let id=0
    const pending=new Map(), listeners=[]
    ws.onmessage=({data})=>{
      const msg=JSON.parse(data)
      const cb=pending.get(msg.id)
      if(cb){pending.delete(msg.id);if(msg.error)cb[1](Error(msg.error.message));else cb[0](msg.result)}
      else for(const listener of listeners) listener(msg)
    }
    const send=(method,params={})=>new Promise((resolve,reject)=>{
      pending.set(++id,[resolve,reject]);ws.send(JSON.stringify({id,method,params}))
    })
    await send('Page.enable')
    await send('Network.enable')
    await send('Runtime.enable')
    await send('Animation.enable')
    await send('Animation.setPlaybackRate',{playbackRate:15})
    await send('Network.setBlockedURLs',{urls:['https://api.giga.chat/*','https://ngw.devices.sberbank.ru:*/*','https://fonts.googleapis.com/*','https://fonts.gstatic.com/*']})
    const evaluate=async(fn,...args)=>{
      const {result,exceptionDetails}=await send('Runtime.evaluate',{
        expression:'('+fn+')(...'+JSON.stringify(args)+')',returnByValue:true,awaitPromise:true,
      })
      if(exceptionDetails)throw Error(exceptionDetails.exception?.description??exceptionDetails.text)
      return result.value
    }
    const wait=async(fn,args=[],ms=8500)=>{
      const end=Date.now()+ms
      while(Date.now()<end){if(await evaluate(fn,...args))return;await sleep(140)}
      throw Error('Timed out: '+fn.toString().slice(0,200))
    }
    const click=async (name)=>evaluate(name=>{
      const b=[...document.querySelectorAll('button')].find(x=>x.getClientRects().length&&
        [x.textContent.trim(),x.title,x.getAttribute('aria-label')].includes(name))
      if(!b||b.disabled)throw Error('Кнопка недоступна: '+name)
      b.click()
    },name)
    const set=async(selector,value)=>evaluate((selector,value)=>{
      const e=document.querySelector(selector)
      if(!e)throw Error('Поле отсутствует: '+selector)
      Object.getOwnPropertyDescriptor(Object.getPrototypeOf(e),'value').set.call(e,value)
      e.dispatchEvent(new Event('input',{bubbles:true}))
      e.dispatchEvent(new Event('change',{bubbles:true}))
    },selector,value)
    await task({send,evaluate,wait,click,set,listen:fn=>listeners.push(fn)})
  }finally{ws?.close();chrome.kill()}
}
