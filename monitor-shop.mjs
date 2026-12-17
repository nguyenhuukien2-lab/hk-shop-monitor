// Run outside the monitored deployment. Never put these credentials in Vite.
import { createRequire } from 'node:module';
import { appendFileSync } from 'node:fs';
const require=createRequire(import.meta.url);
const {chromium}=require('playwright-core');
const {HK_MONITOR_URL,HK_MONITOR_SECRET,SUPABASE_URL,HK_TELEGRAM_TOKEN,HK_TELEGRAM_CHAT_ID}=process.env;
if(!HK_MONITOR_URL) throw Error('Chưa cấu hình HK_MONITOR_URL');
const origin=new URL(HK_MONITOR_URL).origin;
if(!origin.startsWith('https://') || !SUPABASE_URL?.startsWith('https://') || !(HK_MONITOR_SECRET?.length>=32)) throw Error('Kiểm tra cấu hình giám sát');
if(!HK_TELEGRAM_TOKEN || !HK_TELEGRAM_CHAT_ID) throw Error('Telegram configuration missing');
async function check(){
  const browser=await chromium.launch({channel:process.env.BROWSER_CHANNEL});
  async function render(path,selector){
    try{
      const page=await browser.newPage();
      await page.route('**/api/site/events',route=>route.fulfill({status:204}));
      const result=await page.goto(origin+path,{waitUntil:'domcontentloaded',timeout:15000});
      if(!result?.ok()) return false;
      await page.locator(selector).first().or(page.getByText('HK Shop Vợt đang bảo trì',{exact:true})).first().waitFor({timeout:12000});
      return !(await page.getByText('Trang đang gặp sự cố',{exact:true}).count());
    }catch{return false;}
  }
  try{
    const [home,market,assistant,storage]=await Promise.all([
      render('/','a[href="/san"]:visible'),render('/san','a[href^="/product/"]:visible'),
      fetch(SUPABASE_URL+'/functions/v1/hk-assistant',{method:'OPTIONS',signal:AbortSignal.timeout(10000)})
        .then(r=>r.ok&&!!r.headers.get('access-control-allow-origin')).catch(()=>false),
      fetch(origin+'/api/products',{signal:AbortSignal.timeout(12000)}).then(async res=>{
        const data=await res.json();
        const rows=Array.isArray(data)?data:data.products??data.items??[];
        const image=rows.flatMap(r=>r.images??[]).find(url=>typeof url==='string'&&url.startsWith(SUPABASE_URL+'/storage/v1/object/public/'));
        if(!image) return false;
        const r=await fetch(image,{method:'HEAD',redirect:'error',signal:AbortSignal.timeout(8000)});
        return r.ok && r.headers.get('content-type')?.startsWith('image/');
      }).catch(()=>false),
    ]);
    const clientChecks={home,market,assistant,storage:Boolean(storage)};
    const response=await fetch(origin+'/api/site/probe',{method:'POST',redirect:'error',signal:AbortSignal.timeout(15000),
      headers:{Authorization:'Bearer '+HK_MONITOR_SECRET,'Content-Type':'application/json'},
      body:JSON.stringify(clientChecks)}).catch(()=>null);
    if(!response?.ok) return ['probe',...Object.keys(clientChecks).filter(k=>!clientChecks[k])];
    const result=await response.json();
    const problems=Object.keys(result.checks).filter(k=>!result.checks[k]);
    if(result.crashes) problems.push('react');
    if(result.errors) problems.push('api');
    if(result.suspicious) problems.push('login');
    return problems;
  }finally{await browser.close();}
}

const issues=await check().catch(()=>['browser','probe']);
const response=await fetch(SUPABASE_URL+'/functions/v1/hk-watch',{
  method:'POST',redirect:'error',signal:AbortSignal.timeout(25000),
  headers:{Authorization:'Bearer '+process.env.HK_WATCH_KEY,'Content-Type':'application/json'},
  body:JSON.stringify({issues}),
}).then(r=>r.ok?r.json():null).catch(()=>null);
if(!response?.ok){
  const sent=await fetch('https://api.telegram.org/bot'+HK_TELEGRAM_TOKEN+'/sendMessage',{
    method:'POST',redirect:'error',signal:AbortSignal.timeout(10000),headers:{'Content-Type':'application/json'},
    body:JSON.stringify({chat_id:HK_TELEGRAM_CHAT_ID,text:'🔴 HK Shop • Mất kết nối bộ cảnh báo Supabase. Kiểm tra GitHub Actions. '+issues.join(', ')}),
  }).then(r=>r.ok).catch(()=>false);
  throw Error(sent?'Watch unavailable, fallback delivered':'Watch and fallback unavailable');
}
appendFileSync(process.env.GITHUB_ENV,'HEALTH='+(issues.length?'failure':'success')+'\n');
