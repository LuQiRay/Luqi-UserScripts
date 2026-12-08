// ==UserScript==
// @name         Udesk 会员画像 · 浏览器会话版
// @namespace    local.member.quicklook
// @version      0.3.0
// @description  通过已登录的 CRM 标签页查询来电会员摘要，无本机端口
// @match        https://joeone.s4.udesk.cn/entry/*
// @match        https://crm.joeone.net/portal/*
// @grant        GM_setValue
// @grant        GM_getValue
// @grant        GM_deleteValue
// @grant        GM_addValueChangeListener
// @grant        unsafeWindow
// @run-at       document-start
// @noframes
// ==/UserScript==
(() => {
'use strict';
const CRM='https://crm.joeone.net/portal/', API='https://ual-crm.joeone.net/mbsp-mgmt/v1/memberView/data/', REQ='mq.v2.request', RES='mq.v2.response', HEART='mq.v2.heartbeat';
const valid=p=>/^1[3-9]\d{9}$/.test(p), fresh=(x,ms=30000)=>x&&Date.now()-x.at<ms&&Date.now()>=x.at;
const id=()=>crypto.randomUUID();
if(location.origin==='https://crm.joeone.net'){
  const w=unsafeWindow, nativeFetch=w.fetch.bind(w);
  // Use browser-managed cookies. Only use the application's documented request client
  // if the administrator exposes one; never extract or persist JWTs from browser storage.
  async function api(path,body){
    const opts={method:body?'POST':'GET',credentials:'include',headers:{Accept:'application/json, text/plain, */*',...(body?{'Content-Type':'application/json'}:{})},...(body?{body:JSON.stringify(body)}:{})};
    const ctrl=new AbortController();const t=setTimeout(()=>ctrl.abort(),10000);opts.signal=ctrl.signal;
    try{const r=await nativeFetch(API+path,opts);if(r.status===401||r.status===403)throw Error('CRM HTTP '+r.status+'：浏览器 Cookie 请求未获授权，请在 CRM 原生页面确认登录状态');if(!r.ok)throw Error('CRM HTTP '+r.status);const d=await r.json();if(d.success===false||d.ok===false)throw Error('CRM 返回业务错误');return d;}finally{clearTimeout(t);}
  }
  function rows(d){if(Array.isArray(d))return d;for(const k of ['dataList','list','records','rows','content','data']){if(Array.isArray(d?.[k]))return d[k];}if(d?.data&&typeof d.data==='object')return rows(d.data);throw Error('CRM 返回结构未识别');}
  function pick(objects,keys){for(const key of keys){for(const obj of objects){const v=obj?.[key];if((typeof v==='string'||typeof v==='number')&&String(v).trim())return String(v);}}return '—';}
  async function lookup(phone){
    const hits=rows(await api('list',{pageNo:0,pageSize:20,memberProgramCode:'JOEONE',queryParam:{mobile:{EQ:phone},status:{ENUM_EQ:'ACTIVE'}}}));
    if(!hits.length)return {empty:true};if(hits.length!==1)throw Error('匹配到多条会员记录，请在 CRM 核对');
    const row=hits[0],mid=row.memberId;if(!mid)throw Error('缺少会员标识');
    let detail={},warning='';try{const d=await api('memberInfo/full?memberProgramCode=JOEONE&memberId='+encodeURIComponent(mid));detail=d.data??d;}catch(e){warning=e.message;}
    let base={};try{const b=await api('member/baseInfo?memberProgramCode=JOEONE&memberId='+encodeURIComponent(mid));base=b.data??b;}catch(e){warning=warning||e.message;}
    const objs=[base,detail,detail.memberInfo,detail.member,row];
    const out={offline:pick(objs,['currentGradeNameOffline','gradeNameOffline']),online:pick(objs,['currentGradeNameOnline','onlineGradeName']),join:pick(objs,['enrollTime','registerTime','joinTime','regTime','enrollDate','joinDate']),channel:pick(objs,['enrollChannelName','enrollChannel']),shop:pick(objs,['enrollShopName']),affiliation:pick(objs,['ascriptionChannelName','ascriptionChannel'])};
    await Promise.all([['600003','online'],['600010','offline']].map(async ([gradeHierarchyId,key])=>{if(out[key]!=='—')return;try{const r=await api('memberGrade/query?memberProgramCode=JOEONE&memberId='+encodeURIComponent(mid)+'&gradeHierarchyId='+encodeURIComponent(gradeHierarchyId));const g=r.data??r;if(typeof g.gradeName==='string'&&g.gradeName.trim())out[key]=g.gradeName;}catch(e){warning=warning||e.message;}}));
    return {out,warning};
  }
  const tab=id();let busy=false,last='';function beat(){GM_setValue(HEART,{at:Date.now(),tab});}beat();setInterval(beat,4000);
  async function handle(q){if(!fresh(q)||q.tab!==tab||!valid(q.phone)||q.id===last||busy)return;last=q.id;busy=true;GM_deleteValue(REQ);let result;try{result=await lookup(q.phone);}catch(e){result={error:e.name==='AbortError'?'CRM 查询超时':String(e.message||e)};}finally{busy=false;}if(fresh(q,45000))GM_setValue(RES,{id:q.id,at:Date.now(),...result});setTimeout(()=>{if(GM_getValue(RES)?.id===q.id)GM_deleteValue(RES);},15000);}
  GM_addValueChangeListener(REQ,(_k,_o,q)=>handle(q));handle(GM_getValue(REQ));return;
}
function mount(){if(document.getElementById('mq-udesk-profile'))return;const host=document.createElement('div');host.id='mq-udesk-profile';document.body.append(host);const s=host.attachShadow({mode:'open'});s.innerHTML=`<style>:host{position:fixed;right:18px;bottom:22px;z-index:9999;font:15px/1.55 system-ui,sans-serif;color:#24364b}*{box-sizing:border-box}section{width:min(420px,calc(100vw - 36px));max-height:calc(100vh - 44px);overflow:auto;background:white;border:1px solid #dce5ef;border-radius:14px;box-shadow:0 8px 30px #18354b25}header,footer,.line{display:flex;align-items:center;justify-content:space-between;gap:8px;padding:13px 18px}header{font-size:17px;background:#f0f6fd;color:#175e9c;font-weight:700}button,a{font:inherit;color:#1765a6;background:white;border:1px solid #dce5ef;border-radius:7px;padding:7px 12px;cursor:pointer;text-decoration:none}main{padding:12px 18px}.line{padding:9px 0;border-bottom:1px solid #edf1f5}.line span{color:#65758a}.line b{text-align:right;overflow-wrap:anywhere}.status{font-size:13px;color:#65758a;margin:8px 0}input{width:100%;padding:10px;border:1px solid #dce5ef;border-radius:7px;font:inherit}footer{border-top:1px solid #edf1f5;flex-wrap:wrap}[hidden]{display:none!important}</style><section><header>CRM 会员画像 <button id="toggle">−</button></header><div id="body"><main><input id="phone" placeholder="来电号码 / 手动输入" maxlength="11" inputmode="numeric"><div class="status" id="status" role="status">等待号码</div><div id="result"></div></main><footer><button id="query">查询 / 刷新</button><a id="crm" target="_blank" rel="noopener noreferrer">打开 CRM ↗</a></footer></div></section>`;
const $=x=>s.getElementById(x),status=x=>$('status').textContent=x,sel='.udesk-cti-phone-bar input.number-input';$('crm').href=CRM;
let active='',last='',route=location.href,timeout,timer;
function clear(){active='';clearTimeout(timeout);clearTimeout(timer);$('result').replaceChildren();}
function line(label,value){const r=document.createElement('div'),a=document.createElement('span'),b=document.createElement('b');r.className='line';a.textContent=label;b.textContent=value;r.append(a,b);$('result').append(r);}
function query(p){clear();if(!valid(p)){status('请输入完整手机号');return;}const h=GM_getValue(HEART);if(!fresh(h,15000)){status('请打开并保持已登录的 CRM 标签页，再点击查询');return;}active=id();const q={id:active,at:Date.now(),tab:h.tab,phone:p};GM_setValue(REQ,q);status('通过 CRM 标签页查询中…');timeout=setTimeout(()=>{if(active===q.id){active='';status('查询超时，请检查 CRM 标签页及登录状态');}if(GM_getValue(REQ)?.id===q.id)GM_deleteValue(REQ);},30000);}
GM_addValueChangeListener(RES,(_k,_o,r)=>{if(!r||r.id!==active||!fresh(r,15000))return;clearTimeout(timeout);active='';GM_deleteValue(RES);if(r.error){status(r.error);return;}if(r.empty){status('未找到有效会员');return;}if(!r.out){status('响应格式异常');return;}for(const [k,n] of [['offline','直营 / 加盟等级'],['online','电商等级'],['join','入会时间'],['channel','入会渠道'],['shop','入会门店'],['affiliation','归属渠道']])line(n,r.out[k]||'—');status(r.warning?'部分字段未读取：'+r.warning:'查询完成 · 只读');});
function scan(){const p=String(document.querySelector(sel)?.value||'').trim();if(route===location.href&&p===last)return;route=location.href;last=p;clear();$('phone').value=p;status(valid(p)?'等待号码稳定…':'等待完整号码');if(valid(p))timer=setTimeout(()=>{if(String(document.querySelector(sel)?.value||'').trim()===p)query(p);},700);}
$('phone').oninput=()=>{clear();status('手动输入，点击查询');};$('query').onclick=()=>query($('phone').value.trim());$('phone').onkeydown=e=>{if(e.key==='Enter')$('query').click();};$('toggle').onclick=()=>{$('body').hidden=!$('body').hidden;$('toggle').textContent=$('body').hidden?'+':'−';};setInterval(scan,400);scan();}
if(document.body)mount();else document.addEventListener('DOMContentLoaded',mount,{once:true});
})();
