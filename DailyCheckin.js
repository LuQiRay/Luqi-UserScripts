// ==UserScript==
// @name         每日签到集合 · 陆柒
// @namespace    Luqi.DailyCheckin
// @version      1.2.0
// @description  WorkBuddy、V2EX、WPS 灵犀后台签到集合，WorkBuddy 剩余积分、独立登录诊断与飞书卡片通知
// @author       陆柒（集合整合）；WorkBuddy 原作者 kfcsiko；WPS 灵犀原作者 tfsn20 (MIT)
// @crontab      * 8-23 once * *
// @grant        GM_xmlhttpRequest
// @grant        GM_notification
// @grant        GM_log
// @grant        GM_getValue
// @grant        GM_setValue
// @connect      www.workbuddy.cn
// @connect      qyapi.weixin.qq.com
// @connect      api.chuckfang.com
// @connect      open.feishu.cn
// @connect      www.v2ex.com
// @connect      v2ex.com
// @connect      lingxi.kdocs.cn
// @connect      account.kdocs.cn
// ==/UserScript==

/* ==UserConfig==
Config:
    RunMode:
        title: 运行模式
        description: 登录诊断仅查询状态，不领取奖励；单站模式仅执行指定站点；测试完成后请切回正常签到。
        type: select
        default: 正常签到
        values: [正常签到, 仅检测登录状态, 仅执行 WorkBuddy, 仅执行 V2EX, 仅执行 WPS 灵犀, 仅测试通知]
    WorkBuddy:
        title: WorkBuddy 签到
        type: select
        default: 开启
        values: [开启, 关闭]
    V2EX:
        title: V2EX 签到
        type: select
        default: 开启
        values: [开启, 关闭]
    V2EXHost:
        title: V2EX 登录域名
        description: 选择与当前已登录的网站一致的域名；不同域名的会话可能不同。
        type: select
        default: www.v2ex.com
        values: [www.v2ex.com, v2ex.com]
    WPS:
        title: WPS 灵犀签到
        type: select
        default: 开启
        values: [开启, 关闭]
    Notice:
        title: 浏览器通知
        type: select
        default: 总是
        values: [总是, 仅失败时, 关闭]
    PushCondition:
        title: 推送条件
        type: select
        default: 总是
        values: [总是, 仅失败时, 关闭]
    meow_id:
        title: meow用户ID
        description: 在 https://api.chuckfang.com/ 中使用的用户ID，填写后自动启用喵推送
        type: text
        password: true
        default: ""
    wework_key:
        title: 企业微信机器人Key
        description: 群机器人的 webhook key，填写后自动启用企业微信推送
        type: text
        password: true
        default: ""
    feishu_webhook:
        title: 飞书机器人 Webhook
        description: 填写飞书群自定义机器人完整 Webhook 地址，留空不推送
        type: text
        password: true
        default: ""
    FeishuStyle:
        title: 飞书消息样式
        description: 卡片按平台分区展示；如机器人不接受卡片，可改为纯文本。
        type: select
        default: 卡片
        values: [卡片, 纯文本]
    feishu_secret:
        title: 飞书机器人签名密钥
        description: 若机器人开启签名校验，填写密钥；未开启则留空
        type: text
        password: true
        default: ""
==/UserConfig== */

var ORIGIN = "https://www.workbuddy.cn";


var STATUS_PATHS = [
  "/v2/billing/meter/checkin-activity-status",
  "/billing/meter/checkin-activity-status",
  "/v2/billing/meter/checkin-status",
  "/billing/meter/checkin-status",
];

var CLAIM_PATHS = [
  "/v2/billing/meter/daily-checkin",
  "/billing/meter/daily-checkin",
];

function log(msg, level) {
  var text = "[每日签到集合] " + msg;
  try { GM_log(text, level || "info"); } catch (e) { console.log(text); }
}

function getConfig(key, defaultValue, validValues = null) {
  let val;
  try { val = GM_getValue(`Config.${key}`, defaultValue); }
  catch (e) {
    log("读取配置失败: " + key + "，使用默认值", "warn");
    return defaultValue;
  }
  if (Array.isArray(val)) val = val.length ? val[0] : defaultValue;
  if (val === undefined || val === null) val = defaultValue;
  val = String(val).trim();
  if (validValues && !validValues.includes(val)) {
    log("配置项 " + key + " 无效，使用默认值", "warn");
    val = defaultValue;
  }
  return val;
}

function pushToMeow(title, content) {
  return new Promise((resolve) => {
    const meowId = getConfig("meow_id", "");
    if (!meowId) {
      resolve(false);
      return;
    }
    const apiUrl = `https://api.chuckfang.com/${encodeURIComponent(meowId)}`;
    GM_xmlhttpRequest({
      method: 'POST',
      anonymous: true,
      url: apiUrl,
      headers: { 'Content-Type': 'application/json' },
      data: JSON.stringify({ title, msg: content }),
      timeout: 15000,
      onload: function(resp) {
        try {
          const json = JSON.parse(resp.responseText);
          if (resp.status >= 200 && resp.status < 300 && json.status === 200) {
            GM_log(`喵推送成功: ${title}`);
            resolve(true);
          } else {
            log(`喵推送失败: HTTP ${resp.status}`, "warn");
            resolve(false);
          }
        } catch (e) {
          GM_log(`喵推送解析错误: ${e}`);
          resolve(false);
        }
      },
      onerror: (err) => { log("喵推送网络错误", "warn"); resolve(false); },
      ontimeout: () => { GM_log(`喵推送超时`); resolve(false); },
      onabort: () => resolve(false)
    });
  });
}

function pushToWeWork(title, content) {
  return new Promise((resolve) => {
    const key = getConfig("wework_key", "");
    if (!key) {
      resolve(false);
      return;
    }
    const url = `https://qyapi.weixin.qq.com/cgi-bin/webhook/send?key=${key}`;
    GM_xmlhttpRequest({
      method: 'POST',
      anonymous: true,
      url: url,
      headers: { 'Content-Type': 'application/json' },
      data: JSON.stringify({ msgtype: "text", text: { content: `${title}\n${content}`.trim() } }),
      timeout: 15000,
      onload: function(resp) {
        try {
          const json = JSON.parse(resp.responseText);
          if (json.errcode === 0) {
            GM_log(`企业微信推送成功: ${title}`);
            resolve(true);
          } else {
            log("企业微信推送失败: HTTP " + resp.status, "warn");
            resolve(false);
          }
        } catch (e) {
          GM_log(`企业微信响应解析错误: ${e}`);
          resolve(false);
        }
      },
      onerror: (err) => { log("企业微信网络错误", "warn"); resolve(false); },
      ontimeout: () => { GM_log(`企业微信超时`); resolve(false); },
      onabort: () => resolve(false)
    });
  });
}

// 卡片使用飞书经典卡片结构；动态文本使用 plain_text，避免解释为 Markdown 或 @ 指令。
function beijingTime() {
  return new Date(Date.now()+8*3600000).toISOString().slice(0,19).replace("T"," ") + "（北京时间）";
}
function feishuCard(title, content, meta) {
  const div = text => ({tag:"div",text:{tag:"plain_text",content:String(text)}});
  const rows = meta && Array.isArray(meta.rows) ? meta.rows : [];
  const elements = [div(meta?.summary || content)];
  for (const row of rows) {
    elements.push({tag:"hr"});
    // 分平台标题与字段，状态用文字而非仅颜色区分。
    elements.push({tag:"div",text:{tag:"lark_md",content:`**${STATE_LABEL[row.state] || row.state} · ${row.name}**`}});
    elements.push(div(row.message));
  }
  elements.push({tag:"hr"},div("执行时间：" + (meta?.time || beijingTime()) + "\nLuQI · v1.2.0"));
  return {msg_type:"interactive",card:{config:{wide_screen_mode:true},header:{template:meta?.failed ? "orange" : meta?.test || meta?.diagnostic ? "blue" : "green",title:{tag:"plain_text",content:title}},elements}};
}

// 飞书自定义机器人：签名为 HMAC-SHA256(key=timestamp + "\n" + secret, message=空字节)，再 Base64。
async function pushToFeishu(title, content, meta) {
  try {
    const webhook = getConfig("feishu_webhook", "").trim();
    if (!webhook) { log("飞书：未填写 Webhook，跳过", "warn"); return false; }
    // 限制目的地为飞书官方机器人接口，防止凭据误发到其他网站。
    if (!/^https:\/\/open\.feishu\.cn\/open-apis\/bot\/v2\/hook\/[A-Za-z0-9_-]+$/.test(webhook)) {
      log("飞书 Webhook 格式错误，请填写完整的官方机器人地址", "warn");
      return false;
    }
    const plain = {msg_type:"text",content:{text:`${title}\n${content}`.trim()}};
    const useCard = getConfig("FeishuStyle","卡片",["卡片","纯文本"]) === "卡片";
    const payload = useCard ? feishuCard(title, content, meta) : plain;
    const secret = getConfig("feishu_secret", "").trim();
    if (secret) {
      if (typeof crypto === "undefined" || !crypto.subtle) {
        log("当前脚本环境不支持 Web Crypto，无法生成飞书签名", "warn");
        return false;
      }
      const timestamp = String(Math.floor(Date.now() / 1000));
      const key = await crypto.subtle.importKey(
        "raw", new TextEncoder().encode(`${timestamp}\n${secret}`),
        { name: "HMAC", hash: "SHA-256" }, false, ["sign"]
      );
      const digest = await crypto.subtle.sign("HMAC", key, new Uint8Array(0));
      payload.timestamp = timestamp;
      payload.sign = btoa(String.fromCharCode(...new Uint8Array(digest)));
    }
    const send = message => new Promise(resolve => {
      const signed = {...message};
      if (payload.timestamp) {signed.timestamp=payload.timestamp; signed.sign=payload.sign;}
      try { GM_xmlhttpRequest({
        method:"POST",url:webhook,headers:{"Content-Type":"application/json; charset=utf-8"},
        data:JSON.stringify(signed),anonymous:true,timeout:15000,
        onload:resp=>{
          let code=null;
          try {const j=JSON.parse(resp.responseText);code=j.code ?? j.StatusCode ?? null;} catch (_) {}
          const ok=resp.status>=200&&resp.status<300&&[0,"0"].includes(code);
          log(ok?"飞书推送成功: "+title:`飞书推送失败: HTTP ${resp.status} code=${typeof code==="number" || /^\d+$/.test(String(code))?code:"未知"}`,ok?"info":"warn");
          resolve({ok,code});
        },
        onerror:()=>{log("飞书推送网络错误","warn");resolve({ok:false});},
        ontimeout:()=>{log("飞书推送超时","warn");resolve({ok:false});},
        onabort:()=>resolve({ok:false})
      }); }catch(_){resolve({ok:false});}
    });
    const first=await send(payload);
    // 仅在服务端明确拒绝消息格式时降级；网络超时可能已投递，不重复推送。
    if(useCard&&!first.ok&&[9499,"9499"].includes(first.code)) {
      log("飞书卡片格式被拒绝，尝试纯文本","warn");
      return (await send(plain)).ok;
    }
    return first.ok;
  } catch (e) {
    // 不记录 Webhook 或密钥，且推送异常不影响签到结果。
    log("飞书推送异常，请检查机器人配置与脚本环境", "warn");
    return false;
  }
}

function browserNotice(title, text) {
  try {
    GM_notification({ title: title, text: text, timeout: 10000 });
    log("浏览器通知：已调用 GM_notification（不代表系统已显示）");
    return true;
  } catch (e) {
    log("浏览器通知调用失败，请检查脚本猫通知权限", "error");
    return false;
  }
}

async function notifyWithPush(title, text, isError = false, test = false, meta = null) {
  const notice = getConfig("Notice", "总是", ["总是", "仅失败时", "关闭"]);
  const pushCondition = getConfig("PushCondition", "总是", ["总是", "仅失败时", "关闭"]);
  const show = test || notice === "总是" || (notice === "仅失败时" && isError);
  const push = test || pushCondition === "总是" || (pushCondition === "仅失败时" && isError);
  log("通知判定：浏览器=" + notice + "，推送=" + pushCondition + "，失败=" + isError + "，测试=" + test);
  if (show) browserNotice(title, text);
  else log("浏览器通知：按配置跳过");
  if (!push) { log("机器人推送：按配置跳过"); return; }
  const jobs = [];
  if (getConfig("feishu_webhook", "")) jobs.push(["飞书", () => pushToFeishu(title, text, meta)]);
  else log("飞书：未填写 Webhook，跳过", "warn");
  if (!test) {
    if (getConfig("meow_id", "")) jobs.push(["喵推送", () => pushToMeow(title, text)]);
    if (getConfig("wework_key", "")) jobs.push(["企业微信", () => pushToWeWork(title, text)]);
  }
  const results = await Promise.all(jobs.map(async ([name, run]) => {
    try { return [name, await run() === true]; }
    catch (e) { log(name + " 推送调用异常", "warn"); return [name, false]; }
  }));
  log("推送结果：" + results.map(([name, ok]) => name + "=" + (ok ? "成功" : "未成功")).join("，"));
  return results;
}

async function notify(title, text, isError, meta) {
  // 通知故障不应影响签到结果。
  try { return await notifyWithPush(title, text, !!isError, false, meta); }
  catch (e) { log("通知流程异常，请检查脚本猫运行环境", "warn"); }
}

function post(path, timeout, extraHeaders = {}) {
  return new Promise(function (resolve) {
    GM_xmlhttpRequest({
      method: "POST",
      url: ORIGIN + path,
      headers: {
        "Content-Type": "application/json",
        Accept: "application/json",
        ...extraHeaders,
      },
      data: "{}",
      timeout: timeout || 20000,
      anonymous: false,
      onload: function (res) {
        var body = null;
        try { body = JSON.parse(res.responseText); } catch (e) { body = null; }
        resolve({
          path: path,
          status: res.status,
          body: body,
          raw: (res.responseText || "").slice(0, 240),
        });
      },
      ontimeout: function () { resolve({ path: path, status: 0, error: "timeout" }); },
      onerror: function (err) { resolve({ path: path, status: 0, error: String(err || "network error") }); },
      onabort: function () { resolve({ path: path, status: 0, error: "aborted" }); },
    });
  });
}

function pick(o, keys) {
  for (var i = 0; i < keys.length; i++) {
    if (o && o[keys[i]] !== undefined && o[keys[i]] !== null) return o[keys[i]];
  }
  return undefined;
}

function num(v) { return (typeof v === "number" && isFinite(v)) ? v : 0; }

function readStatus(req) {
  var b = req.body || {};
  var d = (b.data && typeof b.data === "object") ? b.data : {};
  var src = Object.keys(d).length ? d : b;
  return {
    code: b.code,
    msg: b.msg || "",
    active: pick(src, ["active"]),
    todayCheckedIn: [true, 1, "1", "true"].includes(pick(src, ["today_checked_in", "todayCheckedIn"])),
    streakDays: num(pick(src, ["streak_days", "streakDays"])),
    dailyCredit: num(pick(src, ["daily_credit", "dailyCredit"])),
    todayCredit: num(pick(src, ["today_credit", "todayCredit"])),
    nextStreakDay: num(pick(src, ["next_streak_day", "nextStreakDay"])),
    streakBonusDays: num(pick(src, ["streak_bonus_days", "streakBonusDays"])),
    streakBonusCredit: num(pick(src, ["streak_bonus_credit", "streakBonusCredit"])),
    periodTag: pick(src, ["period_tag", "periodTag"]) || "",
  };
}

function readClaim(req) {
  var b = req.body || {};
  var d = (b.data && typeof b.data === "object") ? b.data : {};
  var src = Object.keys(d).length ? d : b;
  return {
    code: b.code,
    msg: b.msg || "",
    credit: num(pick(src, ["credit"])),
    streakDays: num(pick(src, ["streak_days", "streakDays"])),
    isStreakDay: !!(pick(src, ["is_streak_day", "isStreakDay"])),
    nextStreakDay: num(pick(src, ["next_streak_day", "nextStreakDay"])),
  };
}

function isAlreadyText(s) {
  return /已签到|已经签到|已领取|重复|请明天|already/i.test(String(s || ""));
}


// ===== 站点模块：统一返回 { state, message } =====
function result(state, message) { return { state, message }; }
// 账户总剩余积分与活动累计积分是不同口径，仅使用余额接口的 TotalCredits。
const WORKBUDDY_BALANCE_PATH = "/billing/meter/get-user-resource-summary";
function formatBalance(value) {
  if (typeof value !== "number" && typeof value !== "string") return null;
  const str = String(value).trim();
  if (!/^\d+(?:\.\d+)?$/.test(str)) return null;
  // 服务端可能返回长小数字符串；按两位小数四舍五入，避免二进制浮点误差。
  const [whole, fraction = ""] = str.split(".");
  if (whole.length > 40 || fraction.length > 100) return null;
  let cents = BigInt(whole) * 100n + BigInt((fraction + "00").slice(0, 2));
  if (Number(fraction[2] || 0) >= 5) cents += 1n;
  const integer = (cents / 100n).toString().replace(/\B(?=(\d{3})+(?!\d))/g, ",");
  const decimals = (cents % 100n).toString().padStart(2, "0").replace(/0+$/, "");
  return integer + (decimals ? "." + decimals : "");
}
async function workBuddyBalance() {
  try {
    const r = await post(WORKBUDDY_BALANCE_PATH, 12000, {"X-Client-Platform":"web"});
    log(`WorkBuddy 余额查询：HTTP ${r.status}`);
    if (r.status < 200 || r.status >= 300 || !r.body || (r.body.code != null && ![0,"0"].includes(r.body.code))) return null;
    return formatBalance(r.body.data?.TotalCredits);
  } catch (_) { log("WorkBuddy 余额查询异常，签到结果不变", "warn"); return null; }
}
function workBuddyInfo(st) {
  return st.streakDays ? `\n连续签到：${st.streakDays} 天` : "";
}
async function workBuddyResult(state, message) {
  const balance = await workBuddyBalance();
  return result(state, message + "\n剩余积分：" + (balance === null ? "暂未获取" : balance + " 积分"));
}
async function checkWorkBuddy(diagnostic = false) {
  let st = null;
  for (const path of STATUS_PATHS) {
    const r = await post(path);
    log(`WorkBuddy 状态 ${path}: HTTP ${r.status}`);
    if ([401,403].includes(r.status)) return result("login", "请重新登录 www.workbuddy.cn");
    if (r.status >= 200 && r.status < 300 && r.body && r.body.code === 0) {
      const src = r.body.data && typeof r.body.data === "object" ? r.body.data : r.body;
      if (pick(src, ["today_checked_in", "todayCheckedIn"]) === undefined) continue;
      st = readStatus(r); break;
    }
  }
  if (!st) return result("failed", "状态查询失败，请查看日志");
  if (diagnostic) return workBuddyResult("ready", "登录状态有效；" + (st.todayCheckedIn ? "今日已领取" : "今日待领取") + workBuddyInfo(st));
  if (st.todayCheckedIn) return workBuddyResult("already", "今日已领取" + (st.todayCredit ? `\n今日奖励：+${st.todayCredit} 积分` : "") + workBuddyInfo(st));
  for (const path of CLAIM_PATHS) {
    const r = await post(path);
    log(`WorkBuddy 领取 ${path}: HTTP ${r.status}`);
    if ([401,403].includes(r.status)) return result("login", "领取时登录失效，请重新登录");
    if ([0,404].includes(r.status)) continue;
    const c = readClaim(r);
    if (r.status >= 200 && r.status < 300 && c.code === 0) {
      const raw = r.body.data && typeof r.body.data === "object" ? r.body.data : r.body;
      const actual = formatBalance(raw.credit);
      return workBuddyResult("success", "领取成功\n本次奖励：" + (actual === null ? "接口未返回" : `+${actual} 积分`) + workBuddyInfo(c.streakDays ? c : st) + (c.isStreakDay ? "\n连续领取奖励日" : ""));
    }
    if (isAlreadyText(c.msg)) return workBuddyResult("already", "服务端提示已领取" + workBuddyInfo(st));
    return result("failed", `领取未成功（HTTP ${r.status}，code=${typeof c.code === "number" ? c.code : "未知"}）`);
  }
  return result("failed", "领取接口不可用");
}

// 仅复用浏览器已有会话。不读取 Cookie、账号密码或登录 Token。
function safeRequest(label, options) {
  return new Promise(resolve => {
    let settled = false;
    const finish = r => { if (!settled) { settled = true; resolve(r); } };
    const fail = reason => finish({status:0, html:"", body:null, finalUrl:"", error:reason});
    try {
      GM_xmlhttpRequest({ ...options, anonymous:false, timeout:options.timeout || 20000,
        onload:r=>{let body=null; const html=typeof r.responseText==="string"?r.responseText:"";
          try{body=JSON.parse(html);}catch(_){}
          finish({status:Number(r.status)||0,html,body,finalUrl:r.finalUrl||options.url,error:""});},
        onerror:()=>fail("网络错误或站点权限不足"),ontimeout:()=>fail("请求超时"),onabort:()=>fail("请求中止")});
    } catch (_) { fail("脚本猫请求调用失败，请检查站点权限"); }
  }).then(r=>{
    let destination="未知";
    try {destination=new URL(r.finalUrl).hostname;}catch(_){}
    log(`${label}：HTTP ${r.status}，响应=${r.body!==null?"JSON":r.html?"文本/HTML":"空"}，最终域名=${destination}${r.error?"，"+r.error:""}`);
    return r;
  });
}
function isLoginPage(r) {
  let path="";try{path=new URL(r.finalUrl).pathname;}catch(_){}
  return /(?:^|\/)(?:signin|login|passport)(?:[\/]|$)/i.test(path) ||
    /你要查看的页面需要先登录|需要登录后才能|请先登录|<form[^>]+action=["'][^"']*\/signin/i.test(r.html||"");
}
function isChallenge(r) {
  return /请用一个干净安装的浏览器重试|浏览器有一些奇奇怪怪的设置|cf-chl-|Just a moment\.\.\.|Checking your browser/i.test(r.html||"");
}
function v2Origin(){return "https://"+getConfig("V2EXHost","www.v2ex.com",["www.v2ex.com","v2ex.com"]);}
function v2Daily(){return v2Origin()+"/mission/daily";}
function v2Get(url) {
  return safeRequest("V2EX "+(url.includes("/redeem?")?"领取":"每日任务"),{method:"GET",url,
    headers:{Accept:"text/html,application/xhtml+xml",Referer:v2Daily()}});
}
function v2Parse(r) {
  if (isChallenge(r)) return {state:"blocked",message:"站点要求浏览器验证，请在正常网页中完成验证后重试"};
  if (r.status===401 || isLoginPage(r)) return {state:"login"};
  if (r.status===403 || r.status===429) return {state:"blocked",message:`HTTP ${r.status}，访问受限，请手动检查网页`};
  if(r.status<200||r.status>=300) return {state:"failed",message:r.error||`HTTP ${r.status}`};
  const text=r.html.replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi," ").replace(/<[^>]*>/g," ").replace(/&nbsp;|&#160;/gi," ").replace(/\s+/g," ");
  const streak=text.match(/(?:已)?连续(?:登录|签到)\s*(\d+)\s*天/);
  const reward=text.match(/已成功领取每日登录奖励\s*(\d+)\s*铜币/);
  const token=r.html.match(/\/mission\/daily\/redeem\?once=(\d+)/);
  const done=/每日登录奖励已(?:领取|发放)|已成功领取每日登录奖励|今天的登录奖励已经领取过了/.test(text);
  return {state:done?"already":token?"ready":"unknown",token:token&&token[1],streak:streak&&streak[1],reward:reward&&reward[1]};
}
function v2Info(p){return p.streak?`\n连续签到：${p.streak} 天`:"";}
function v2Failure(p){return result(p.state==="login"?"login":p.state==="blocked"?"blocked":"failed",(p.state==="login"?"未取得登录会话，请在当前浏览器登录并确认域名":p.message||"未识别领取入口或已签到标记，请核对网页")+"\n"+v2Daily());}
async function checkV2EX(diagnostic=false){
  const first=v2Parse(await v2Get(v2Daily()));
  if(diagnostic && ["ready","already"].includes(first.state))return result("ready","登录状态有效；"+(first.state==="already"?"今日已领取":"今日待领取")+v2Info(first));
  if(first.state==="already")return result("already","今日已领取"+v2Info(first));
  if(first.state!=="ready")return v2Failure(first);
  const redeem=v2Parse(await v2Get(v2Origin()+"/mission/daily/redeem?once="+first.token));
  if(["login","blocked"].includes(redeem.state))return v2Failure(redeem);
  if(redeem.state==="already")return result("success","领取已确认\n本次奖励："+(redeem.reward?`+${redeem.reward} 铜币`:"接口未返回")+v2Info(redeem));
  const verify=v2Parse(await v2Get(v2Daily()));
  if(verify.state==="already")return result("success","领取已确认（铜币数未返回）"+v2Info(verify));
  return v2Failure(verify);
}

// WPS 灵犀：基于 tfsn20 提供的 v1.1.0 (MIT) 接口流程改编。
// 仅利用浏览器现有登录态，不读取或传输 Cookie 到通知渠道。
const WPS_ORIGIN = "https://lingxi.kdocs.cn";
function wpsRequest(method,url) {
  const label=url.includes("/auth/check")?"登录校验":url.includes("/claim")?"领取":"算力余额";
  return safeRequest("WPS "+label,{method,url,timeout:10000,
    headers:{"Content-Type":"application/json",Referer:WPS_ORIGIN+"/",Origin:WPS_ORIGIN}});
}
function wpsDate() {
  // WPS 每日任务按北京时间日期缓存，不受电脑所在时区影响。
  return new Date(Date.now()+8*3600000).toISOString().slice(0,10);
}
function wpsOk(r) {return r.status>=200 && r.status<300 && r.body && r.body.result==="ok";}
function wpsLoginError(r) {
  return r.status===401 || isLoginPage(r) || !!(r.body && /未登录|登录(?:已)?过期|登录失效|请先登录|not[_ ]?logged[_ ]?in|unauthorized|login[_ ]?required/i.test(String(r.body.msg || r.body.result || "")));
}
function wpsNumber(v) {return typeof v==="number" && Number.isFinite(v) || typeof v==="string" && /^\d+(?:\.\d+)?$/.test(v) ? String(v) : null;}
async function checkWPS(diagnostic=false) {
  const auth=await wpsRequest("POST","https://account.kdocs.cn/p/auth/check");
  // Independent activity-domain probe: the account-domain and activity-domain sessions can differ.
  const balanceProbe=await wpsRequest("GET",WPS_ORIGIN+"/api/public/v1/credits/balance");
  const balanceValid=wpsOk(balanceProbe)&&balanceProbe.body.data && wpsNumber(balanceProbe.body.data.total_balance)!==null;
  const authValid=wpsOk(auth);
  if(diagnostic) {
    if(authValid&&balanceValid)return result("ready","账号及灵犀活动会话均有效；余额查询正常（未签到）");
    if(balanceValid)return result("ready","灵犀余额接口授权有效；账号域校验未通过（未签到）");
    if(wpsLoginError(balanceProbe)||wpsLoginError(auth))return result("login","账号或灵犀活动会话未通过，请在当前浏览器登录\n"+WPS_ORIGIN+"/");
    if([403,429].includes(auth.status)||[403,429].includes(balanceProbe.status)||isChallenge(auth)||isChallenge(balanceProbe))return result("blocked","账号或灵犀接口访问受限，请检查网页\n"+WPS_ORIGIN+"/");
    return result("failed",`账号校验 HTTP ${auth.status}；余额 HTTP ${balanceProbe.status}，${auth.error||balanceProbe.error||"授权状态未确认"}`);
  }
  if(!authValid&&!balanceValid){
    if(wpsLoginError(auth)||wpsLoginError(balanceProbe))return result("login","请在当前浏览器重新登录\n"+WPS_ORIGIN+"/");
    if([403,429].includes(auth.status)||[403,429].includes(balanceProbe.status)||isChallenge(auth)||isChallenge(balanceProbe))return result("blocked","访问受限，请先检查 WPS 网页");
    return result("failed",`登录校验 HTTP ${auth.status}；余额 HTTP ${balanceProbe.status}，${auth.error||balanceProbe.error||"授权状态未确认"}`);
  }
  if(!authValid) log("WPS 账号域校验未通过，但活动域余额接口已确认授权；不使用账号缓存", "warn");
  const account=authValid?(auth.body.userid ?? auth.body.data?.userid):null;
  // 仅在有稳定账号标识时使用本地缓存，防止切换账号后误跳过。
  const cacheKey=account==null || account==="" ? null : "WPS.lastCheckin."+encodeURIComponent(String(account));
  const day=wpsDate();
  if(cacheKey) {try {if(GM_getValue(cacheKey,"")===day) return result("already","今日已签到（本地成功记录）"+(balanceValid?"\n当前算力余额："+wpsNumber(balanceProbe.body.data.total_balance):""));} catch(e) {log("WPS 缓存读取失败", "warn");}}
  const claim=await wpsRequest("POST",WPS_ORIGIN+"/api/public/v1/tasks/daily_check_in/claim");
  log("WPS 领取：HTTP "+claim.status);
  if(wpsLoginError(claim)) return result("login","领取时登录失效，请重新登录 WPS 网页端\n"+WPS_ORIGIN+"/");
  if([403,429].includes(claim.status)||isChallenge(claim))return result("blocked","领取接口访问受限，请检查 WPS 网页");
  const mark=()=>{if(cacheKey) {try {GM_setValue(cacheKey,day);} catch(e) {log("WPS 缓存保存失败", "warn");}}};
  if(!wpsOk(claim)) {
    const msg=String(claim.body?.msg || claim.body?.result || "");
    if(claim.status>=200 && claim.status<500 && /已签到|已领取|已经签到|已经领取|重复签到|重复领取|already[ _-]*(?:claimed|checked[ _-]*in|signed[ _-]*in)/i.test(msg)) {mark();return result("already","服务端提示今日已签到"+(balanceValid?"\n当前算力余额："+wpsNumber(balanceProbe.body.data.total_balance):""));}
    return result("failed",`领取未成功（HTTP ${claim.status}），请检查网页端签到状态`);
  }
  mark();
  const data=claim.body.data || {};
  const reward=wpsNumber(data.today_reward ?? data.reward_amount);
  const days=wpsNumber(data.consecutive_days);
  let msg="签到成功\n本次奖励："+(reward!==null?`+${reward} 算力点数`:"接口未返回")+(days!==null?`\n连续签到：${days} 天`:"");
  // 余额查询失败不应改变已成功的签到结果。
  try {
    const balance=await wpsRequest("GET",WPS_ORIGIN+"/api/public/v1/credits/balance");
    const total=wpsOk(balance)?wpsNumber(balance.body.data?.total_balance):null;
    msg+=total!==null?`\n当前算力余额：${total}`:"\n算力余额暂未获取";
  } catch(e) {msg+="\n算力余额暂未获取";}
  return result("success",msg);
}

// ===== 新增站点只需添加配置、授权域名及注册项 =====
const TASKS = [
  {id:"WorkBuddy", name:"WorkBuddy", run:checkWorkBuddy},
  {id:"V2EX", name:"V2EX", run:checkV2EX},
  {id:"WPS", name:"WPS 灵犀", run:checkWPS},
];
const STATE_LABEL = {success:"✅ 成功",already:"☑️ 已签到",ready:"✅ 登录有效",login:"🔑 登录未通过",blocked:"⚠️ 访问受限",failed:"❌ 失败",disabled:"⏸ 已关闭",skipped:"— 未选择"};
const MODES=["正常签到","仅检测登录状态","仅执行 WorkBuddy","仅执行 V2EX","仅执行 WPS 灵犀","仅测试通知"];
async function main(){
  const mode=getConfig("RunMode","正常签到",MODES), diagnostic=mode==="仅检测登录状态";
  log("v1.2.0 开始执行，模式="+mode);
  if(mode==="仅测试通知"){
    const preview=[{name:"WorkBuddy",state:"success",message:"领取成功（模拟）\n本次奖励：+100 积分\n连续签到：7 天\n剩余积分：1,280.50 积分"},{name:"V2EX",state:"already",message:"今日已领取（模拟）"},{name:"WPS 灵犀",state:"login",message:"登录未通过（模拟）"}];
    const summary="样式预览 · 全部为模拟数据，未访问签到接口";
    await notifyWithPush("每日签到集合 · 通知测试",summary+"\n\n"+preview.map(r=>STATE_LABEL[r.state]+" · "+r.name+"\n"+r.message).join("\n\n"),false,true,{rows:preview,summary,time:beijingTime(),test:true});return "notification-test";
  }
  const selected={"仅执行 WorkBuddy":"WorkBuddy","仅执行 V2EX":"V2EX","仅执行 WPS 灵犀":"WPS"}[mode];
  const rows=[];
  for(const task of TASKS){
    let r;
    if(selected&&selected!==task.id)r=result("skipped","本轮未选择");
    else if(!selected&&getConfig(task.id,"开启",["开启","关闭"])==="关闭")r=result("disabled","未执行");
    else {try{log("开始："+task.name);r=await task.run(diagnostic);}catch(_){r=result("failed","执行异常，请查看脚本猫日志及站点权限");}}
    rows.push({name:task.name,...r});log(`${task.name}：${STATE_LABEL[r.state]} ${r.message}`);
  }
  const count=s=>rows.filter(r=>r.state===s).length;
  const failed=count("failed")+count("login")+count("blocked");
  const summary=(diagnostic?`登录有效 ${count("ready")} · 未通过 ${failed}`:`成功 ${count("success")} · 已签到 ${count("already")} · 失败 ${failed}`)+` · 未执行 ${count("disabled")+count("skipped")}`;
  const time=beijingTime();
  const text=summary+"\n\n"+rows.map(r=>`${STATE_LABEL[r.state]} · ${r.name}\n${r.message}`).join("\n\n")+"\n\n执行时间："+time+"\nLuQI · v1.2.0";
  try{
    const record={at:new Date().toISOString(),mode,rows};
    if(diagnostic){GM_setValue("collection.lastLoginDiagnostic",record);}else{
      const history=GM_getValue("collection.history",[]);GM_setValue("collection.history",[record,...(Array.isArray(history)?history:[])].slice(0,30));GM_setValue("collection.lastResult",record);}
  }catch(_){log("保存历史失败","warn");}
  await notify("每日签到集合 · "+(diagnostic?"登录诊断":mode),text,failed>0,{rows,summary,time,failed,diagnostic});
  if(failed)throw new Error(`签到集合：${failed} 项未通过，请查看日志`);
  return "done";
}
return main();
