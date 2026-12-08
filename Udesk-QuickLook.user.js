// ==UserScript==
// @name         Udesk 会员画像 · Member QuickLook
// @namespace    local.member.quicklook
// @version      0.1.0
// @description  来电号码变化时，通过本机会员速查服务展示只读会员信息
// @match        https://joeone.s4.udesk.cn/entry/*
// @grant        GM_xmlhttpRequest
// @grant        GM_getValue
// @grant        GM_setValue
// @connect      127.0.0.1
// @run-at       document-idle
// @noframes
// ==/UserScript==
(() => {
'use strict';
const sel='.udesk-cti-phone-bar input.number-input';
const host=document.createElement('div'); host.id='mq-udesk-profile';
const shadow=host.attachShadow({mode:'open'});
shadow.innerHTML=`<style>:host{position:fixed;right:18px;bottom:22px;z-index:9999;font:13px/1.5 system-ui,sans-serif;color:#24364b}*{box-sizing:border-box}section{width:min(330px,90vw);background:white;border:1px solid #dce5ef;border-radius:14px;box-shadow:0 8px 30px #18354b25;overflow:hidden}header,footer,.line{display:flex;align-items:center;justify-content:space-between;gap:8px;padding:10px 14px}header{background:#f0f6fd;color:#175e9c;font-weight:700}button,a{font:inherit;color:#1765a6;background:white;border:1px solid #dce5ef;border-radius:7px;padding:4px 9px;cursor:pointer;text-decoration:none}main{padding:8px 14px}.line{padding:6px 0;border-bottom:1px solid #edf1f5}.line span:first-child{color:#65758a}.line b{text-align:right;overflow-wrap:anywhere}.status{font-size:12px;color:#65758a;margin:8px 0}input{width:100%;padding:7px;border:1px solid #dce5ef;border-radius:7px;font:inherit}footer{border-top:1px solid #edf1f5;flex-wrap:wrap}[hidden]{display:none!important}</style><section><header>CRM 会员画像 <button id="toggle" type="button">−</button></header><div id="body"><main><input id="phone" placeholder="来电号码 / 手动输入" maxlength="11" inputmode="numeric"><div class="status" id="status" role="status">等待号码</div><div id="result"></div></main><footer><button id="query">查询</button><button id="settings">端口设置</button><a href="https://crm.joeone.net/portal/" target="_blank" rel="noopener noreferrer">CRM ↗</a></footer></div></section>`;
document.body.append(host);
const $=id=>shadow.getElementById(id), valid=s=>/^1[3-9]\d{9}$/.test(s), clean=s=>String(s||'').trim();
let port=Number(GM_getValue('port',8765)), last='', generation=0, timer, seenRoute=location.href, pending='', busy=false;
function request(path,body){return new Promise((resolve,reject)=>{GM_xmlhttpRequest({method:body?'POST':'GET',url:`http://127.0.0.1:${port}${path}`,headers:body?{'Content-Type':'application/json'}:{},data:body?JSON.stringify(body):undefined,timeout:25000,onload:r=>{try{if(r.status!==200)throw Error('HTTP '+r.status);resolve(JSON.parse(r.responseText));}catch(e){reject(e);}},onerror:()=>reject(Error('无法连接本机速查服务，请启动原软件并检查端口')),ontimeout:()=>reject(Error('查询超时'))});});}
function field(d,...names){for(const name of names){const f=(d.fields||[]).find(x=>x.label===name);if(f&&f.value!=null&&String(f.value).trim())return String(f.value);}return '—';}
function line(label,value){const row=document.createElement('div');row.className='line';const a=document.createElement('span'),b=document.createElement('b');a.textContent=label;b.textContent=value;row.append(a,b);$('result').append(row);}
function status(s){$('status').textContent=s;}
async function query(phone){const seq=++generation;busy=true;$('result').replaceChildren();if(!valid(phone)){busy=false;status('请输入完整手机号');return;}status('查询中…');try{const d=await request('/api/query',{keyword:phone,query_type:'auto'});if(seq!==generation)return;if(!d.ok){status(d.not_found?'未找到会员':String(d.error||'查询失败'));return;}if(d.mode!=='live'){status('当前不是实时 CRM 模式，未展示演示数据');return;}line('入会时间',field(d,'入会时间'));line('入会渠道',field(d,'入会渠道'));line('入会门店',field(d,'入会门店'));line('归属渠道',field(d,'归属渠道'));line('线下等级（基本资料）',field(d,'会员等级(线下)'));line('线上等级（基本资料）',field(d,'会员等级(线上)'));status('基本资料已读取，正在查询双等级体系…');if(d.member_id){try{const g=await request('/api/grades',{member_id:d.member_id});if(seq!==generation)return;for(const h of g.hierarchies||[])line(h.name,h.current?.grade||(h.error?'读取失败':'暂无等级记录'));status(g.ok?'查询完成（只读）':'基本资料已读取，等级接口失败');}catch(e){if(seq===generation)status('基本资料已读取，等级接口失败');}}else status('基本资料已读取，缺少会员标识');}catch(e){if(seq===generation)status(e.message);}finally{if(seq===generation)busy=false;}}
function scan(){if(location.href!==seenRoute){seenRoute=location.href;last='';generation++;$('result').replaceChildren();status('等待当前号码');}const node=document.querySelector(sel);const p=clean(node?.value);if(p===last)return;last=p;clearTimeout(timer);generation++;busy=false;$('result').replaceChildren();$('phone').value=p;status(valid(p)?'等待号码稳定…':'等待完整号码');if(valid(p))timer=setTimeout(()=>{if(clean(document.querySelector(sel)?.value)===p)query(p);},650);}
$('phone').addEventListener('input',()=>{clearTimeout(timer);generation++;busy=false;$('result').replaceChildren();status('手动输入，点击查询');});
$('query').onclick=()=>{clearTimeout(timer);query(clean($('phone').value));};
$('phone').addEventListener('keydown',e=>{if(e.key==='Enter')$('query').click();});
$('toggle').onclick=()=>{$('body').hidden=!$('body').hidden;$('toggle').textContent=$('body').hidden?'+':'−';};
$('settings').onclick=()=>{const p=prompt('本机速查服务端口（原软件地址栏中的数字）',String(port));if(p===null)return;const n=Number(p);if(!Number.isInteger(n)||n<1||n>65535){status('端口无效');return;}port=n;GM_setValue('port',n);$('query').click();};
setInterval(scan,400);scan();
})();
