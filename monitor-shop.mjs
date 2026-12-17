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
    const response=await fetch(origin+'/api/site/probe',{method:'POST',redirect:'error',signal:AbortSignal.timeout(15000),
      headers:{Authorization:'Bearer '+HK_MONITOR_SECRET,'Content-Type':'application/json'},
      body:JSON.stringify({home,market,assistant,storage:Boolean(storage)})});
    if(!response.ok) throw Error('probe');
    const result=await response.json();
    const problems=Object.keys(result.checks).filter(k=>!result.checks[k]);
    if(result.crashes) problems.push('React');
    if(result.errors) problems.push('API 5xx');
    if(result.suspicious) problems.push('Đăng nhập bất thường');
    return problems;
  }finally{await browser.close();}
}
const problems=await check().catch(()=>['Không kiểm tra được website hoặc API giám sát']);
const state=problems.length?'failure':'success';
if(state!==process.env.LAST_HEALTH || process.env.GITHUB_EVENT_NAME==='workflow_dispatch'){
  const text=problems.length?'🔴 HK Shop cần kiểm tra • '+problems.join(', '):
    process.env.LAST_HEALTH==='failure'?'🟢 HK Shop đã hoạt động trở lại':'🟢 HK Shop hoạt động bình thường';
  const sent=await fetch('https://api.telegram.org/bot'+HK_TELEGRAM_TOKEN+'/sendMessage',{
    method:'POST',redirect:'error',signal:AbortSignal.timeout(10000),headers:{'Content-Type':'application/json'},
    body:JSON.stringify({chat_id:HK_TELEGRAM_CHAT_ID,text:text+'\nGiám sát GitHub • '+new Date().toLocaleString('vi-VN',{timeZone:'Asia/Ho_Chi_Minh'})}),
  }).then(r=>r.ok).catch(()=>false);
  if(!sent) throw Error('Telegram delivery failed');
  console.log('Notification accepted');
}
appendFileSync(process.env.GITHUB_ENV,'HEALTH='+state+'\n');
