// ==UserScript==
// @name         每日签到集合 · 陆柒
// @namespace    Luqi.DailyCheckin
// @version      1.0.1
// @description  WorkBuddy、V2EX、WPS 灵犀后台签到集合，统一飞书/浏览器通知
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
// @connect      lingxi.kdocs.cn
// @connect      account.kdocs.cn
// ==/UserScript==

/* ==UserConfig==
Config:
    RunMode:
        title: 运行模式
        description: 测试模式仅发送浏览器及飞书测试通知，不访问签到接口。测试后请切回正常签到。
        type: select
        default: 正常签到
        values: [正常签到, 仅测试通知]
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
            GM_log(`喵推送失败: ${resp.status} ${resp.responseText}`);
            resolve(false);
          }
        } catch (e) {
          GM_log(`喵推送解析错误: ${e}`);
          resolve(false);
        }
      },
      onerror: (err) => { GM_log(`喵推送错误: ${err}`); resolve(false); },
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
            GM_log(`企业微信推送失败: ${json.errmsg}`);
            resolve(false);
          }
        } catch (e) {
          GM_log(`企业微信响应解析错误: ${e}`);
          resolve(false);
        }
      },
      onerror: (err) => { GM_log(`企业微信错误: ${err}`); resolve(false); },
      ontimeout: () => { GM_log(`企业微信超时`); resolve(false); },
      onabort: () => resolve(false)
    });
  });
}

// 飞书自定义机器人：签名为 HMAC-SHA256(key=timestamp + "\n" + secret, message=空字节)，再 Base64。
async function pushToFeishu(title, content) {
  try {
    const webhook = getConfig("feishu_webhook", "").trim();
    if (!webhook) { log("飞书：未填写 Webhook，跳过", "warn"); return false; }
    // 限制目的地为飞书官方机器人接口，防止凭据误发到其他网站。
    if (!/^https:\/\/open\.feishu\.cn\/open-apis\/bot\/v2\/hook\/[A-Za-z0-9_-]+$/.test(webhook)) {
      log("飞书 Webhook 格式错误，请填写完整的官方机器人地址", "warn");
      return false;
    }
    const payload = {
      msg_type: "text",
      content: { text: `${title}\n${content}`.trim() }
    };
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
    return await new Promise((resolve) => {
      GM_xmlhttpRequest({
        method: "POST",
        url: webhook,
        headers: { "Content-Type": "application/json; charset=utf-8" },
        data: JSON.stringify(payload),
        anonymous: true,
        timeout: 15000,
        onload: function(resp) {
          try {
            const json = JSON.parse(resp.responseText);
            const code = json.code !== undefined ? json.code : json.StatusCode;
            if (resp.status >= 200 && resp.status < 300 && code === 0) {
              log("飞书推送成功: " + title);
              resolve(true);
            } else {
              const hints = {19021: "签名密钥或系统时间错误", 19022: "IP 白名单限制", 19024: "消息不包含机器人要求的关键词", 9499: "请求格式错误", 11232: "请求频率受限"};
              log("飞书推送失败: HTTP " + resp.status + " code=" + (typeof code === "number" ? code : "未知") + (hints[code] ? "，" + hints[code] : "，请检查机器人安全设置"), "warn");
              resolve(false);
            }
          } catch (e) {
            log("飞书响应解析失败: HTTP " + resp.status, "warn");
            resolve(false);
          }
        },
        onerror: () => { log("飞书推送网络错误", "warn"); resolve(false); },
        ontimeout: () => { log("飞书推送超时", "warn"); resolve(false); },
        onabort: () => { log("飞书推送已中止", "warn"); resolve(false); }
      });
    });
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

async function notifyWithPush(title, text, isError = false, test = false) {
  const notice = getConfig("Notice", "总是", ["总是", "仅失败时", "关闭"]);
  const pushCondition = getConfig("PushCondition", "总是", ["总是", "仅失败时", "关闭"]);
  const show = test || notice === "总是" || (notice === "仅失败时" && isError);
  const push = test || pushCondition === "总是" || (pushCondition === "仅失败时" && isError);
  log("通知判定：浏览器=" + notice + "，推送=" + pushCondition + "，失败=" + isError + "，测试=" + test);
  if (show) browserNotice(title, text);
  else log("浏览器通知：按配置跳过");
  if (!push) { log("机器人推送：按配置跳过"); return; }
  const jobs = [];
  if (getConfig("feishu_webhook", "")) jobs.push(["飞书", () => pushToFeishu(title, text)]);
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

async function notify(title, text, isError) {
  // 通知故障不应影响签到结果。
  try { return await notifyWithPush(title, text, !!isError); }
  catch (e) { log("通知流程异常，请检查脚本猫运行环境", "warn"); }
}

function post(path, timeout) {
  return new Promise(function (resolve) {
    GM_xmlhttpRequest({
      method: "POST",
      url: ORIGIN + path,
      headers: {
        "Content-Type": "application/json",
        Accept: "application/json",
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
function workBuddyInfo(st) {
  return (st.streakDays ? `，连续 ${st.streakDays} 天` : "");
}
async function checkWorkBuddy() {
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
  if (st.todayCheckedIn) return result("already", "今日已领取" + workBuddyInfo(st));
  for (const path of CLAIM_PATHS) {
    const r = await post(path);
    log(`WorkBuddy 领取 ${path}: HTTP ${r.status}`);
    if ([401,403].includes(r.status)) return result("login", "领取时登录失效，请重新登录");
    if ([0,404].includes(r.status)) continue;
    const c = readClaim(r);
    if (r.status >= 200 && r.status < 300 && c.code === 0) {
      const credit = c.credit || st.dailyCredit || st.todayCredit;
      return result("success", "领取成功" + (credit ? `，+${credit} 积分` : "（积分数未返回）") + workBuddyInfo(c.streakDays ? c : st) + (c.isStreakDay ? "（连续领取奖励日）" : ""));
    }
    if (isAlreadyText(c.msg)) return result("already", "服务端提示已领取");
    return result("failed", `领取未成功（HTTP ${r.status}，code=${typeof c.code === "number" ? c.code : "未知"}）`);
  }
  return result("failed", "领取接口不可用");
}

// V2EX：独立实现公开每日任务流程，不读取或导出 Cookie。
const V2_ORIGIN = "https://www.v2ex.com";
const V2_DAILY = V2_ORIGIN + "/mission/daily";
function v2Get(url) {
  return new Promise(resolve => {
    GM_xmlhttpRequest({method:"GET", url, anonymous:false, timeout:20000,
      headers:{Accept:"text/html,application/xhtml+xml", Referer:V2_DAILY},
      onload:r=>resolve({status:r.status, html:r.responseText || "", finalUrl:r.finalUrl || url}),
      onerror:()=>resolve({status:0,html:""}), ontimeout:()=>resolve({status:0,html:""}), onabort:()=>resolve({status:0,html:""})});
  });
}
function v2Parse(r) {
  if (/\/signin(?:[/?#]|$)|\/login(?:[/?#]|$)/i.test(r.finalUrl || "") || /你要查看的页面需要先登录|请先登录|需要登录后才能/.test(r.html)) return {state:"login"};
  if (r.status === 401) return {state:"login"};
  if (r.status < 200 || r.status >= 300) return {state:"failed", message:`HTTP ${r.status}，可能是网络或访问限制`};
  // 不尝试绕过站点安全验证。
  if (/请用一个干净安装的浏览器重试|浏览器有一些奇奇怪怪的设置|cf-chl-|Just a moment\.\.\./i.test(r.html)) return {state:"failed", message:"站点要求浏览器验证，请手动打开 V2EX 检查"};
  const text = r.html.replace(/<[^>]*>/g," ").replace(/&nbsp;|&#160;/gi," ").replace(/\s+/g," ");
  const streak = text.match(/已连续登录\s*(\d+)\s*天/);
  const reward = text.match(/已成功领取每日登录奖励\s*(\d+)\s*铜币/);
  const token = r.html.match(/\/mission\/daily\/redeem\?once=(\d+)/);
  const done = /每日登录奖励已(?:领取|发放)|已成功领取每日登录奖励|今天的登录奖励已经领取过了/.test(text);
  return {state: done ? "already" : token ? "ready" : "unknown", token:token && token[1], streak:streak && streak[1], reward:reward && reward[1]};
}
function v2Info(p) { return p.streak ? `，连续 ${p.streak} 天` : ""; }
async function checkV2EX() {
  const first = v2Parse(await v2Get(V2_DAILY));
  if (first.state === "login") return result("login", "请重新登录 www.v2ex.com");
  if (first.state === "already") return result("already", "今日已领取" + v2Info(first));
  if (first.state !== "ready") return result("failed", first.message || "未找到领取入口，可能尚未到奖励刷新时间或页面已变化");
  const redeem = v2Parse(await v2Get(V2_ORIGIN + "/mission/daily/redeem?once=" + first.token));
  if (redeem.state === "login") return result("login", "领取时登录失效，请重新登录");
  if (redeem.state === "already") return result("success", "领取已确认" + (redeem.reward ? `，+${redeem.reward} 铜币` : "（铜币数未返回）") + v2Info(redeem));
  const verify = v2Parse(await v2Get(V2_DAILY));
  if (verify.state === "already") return result("success", "领取已确认（铜币数未返回）" + v2Info(verify));
  if (verify.state === "login") return result("login", "核验时登录失效，请重新登录");
  return result("failed", redeem.message || verify.message || "未能确认领取结果，请打开每日任务页面查看");
}

// WPS 灵犀：基于 tfsn20 提供的 v1.1.0 (MIT) 接口流程改编。
// 仅利用浏览器现有登录态，不读取或传输 Cookie 到通知渠道。
const WPS_ORIGIN = "https://lingxi.kdocs.cn";
function wpsRequest(method, url) {
  return new Promise(resolve => {
    GM_xmlhttpRequest({method, url, anonymous:false, timeout:10000,
      headers:{"Content-Type":"application/json", Referer:WPS_ORIGIN+"/", Origin:WPS_ORIGIN},
      onload:r=>{
        let body=null;
        try {body=JSON.parse(r.responseText);} catch(e) {}
        resolve({status:r.status,body});
      },
      onerror:()=>resolve({status:0,body:null}),
      ontimeout:()=>resolve({status:0,body:null}),
      onabort:()=>resolve({status:0,body:null})});
  });
}
function wpsDate() {
  // WPS 每日任务按北京时间日期缓存，不受电脑所在时区影响。
  return new Date(Date.now()+8*3600000).toISOString().slice(0,10);
}
function wpsOk(r) {return r.status>=200 && r.status<300 && r.body && r.body.result==="ok";}
function wpsLoginError(r) {
  return [401,403].includes(r.status) || !!(r.body && /未登录|登录(?:已)?过期|登录失效|请先登录|not[_ ]?logged[_ ]?in|unauthorized|login[_ ]?required/i.test(String(r.body.msg || r.body.result || "")));
}
function wpsNumber(v) {return typeof v==="number" && Number.isFinite(v) || typeof v==="string" && /^\d+(?:\.\d+)?$/.test(v) ? String(v) : null;}
async function checkWPS() {
  const auth=await wpsRequest("POST","https://account.kdocs.cn/p/auth/check");
  log("WPS 登录校验：HTTP "+auth.status);
  if (wpsLoginError(auth)) return result("login","请重新登录 lingxi.kdocs.cn");
  if (!wpsOk(auth)) {
    if (auth.status>=200 && auth.status<300 && auth.body) return result("failed","登录校验未通过，请检查 WPS 网页登录状态");
    return result("failed",`登录校验请求失败（HTTP ${auth.status}）`);
  }
  const account=auth.body.userid ?? auth.body.data?.userid;
  // 仅在有稳定账号标识时使用本地缓存，防止切换账号后误跳过。
  const cacheKey=account==null || account==="" ? null : "WPS.lastCheckin."+encodeURIComponent(String(account));
  const day=wpsDate();
  if(cacheKey) {try {if(GM_getValue(cacheKey,"")===day) return result("already","今日已签到（本地成功记录）");} catch(e) {log("WPS 缓存读取失败", "warn");}}
  const claim=await wpsRequest("POST",WPS_ORIGIN+"/api/public/v1/tasks/daily_check_in/claim");
  log("WPS 领取：HTTP "+claim.status);
  if(wpsLoginError(claim)) return result("login","领取时登录失效，请重新登录 WPS 网页端");
  const mark=()=>{if(cacheKey) {try {GM_setValue(cacheKey,day);} catch(e) {log("WPS 缓存保存失败", "warn");}}};
  if(!wpsOk(claim)) {
    const msg=String(claim.body?.msg || claim.body?.result || "");
    if(claim.status>=200 && claim.status<500 && /已签到|已领取|已经签到|已经领取|重复签到|重复领取|already[ _-]*(?:claimed|checked[ _-]*in|signed[ _-]*in)/i.test(msg)) {mark();return result("already","服务端提示今日已签到");}
    return result("failed",`领取未成功（HTTP ${claim.status}），请检查网页端签到状态`);
  }
  mark();
  const data=claim.body.data || {};
  const reward=wpsNumber(data.today_reward ?? data.reward_amount);
  const days=wpsNumber(data.consecutive_days);
  let msg="签到成功"+(reward!==null?`，+${reward} 算力点数`:"（奖励数未返回）")+(days!==null?`，连续 ${days} 天`:"");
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
const STATE_LABEL = {success:"✅ 成功",already:"☑️ 已签到",login:"🔑 登录失效",failed:"❌ 失败",disabled:"⏸ 已关闭"};
async function main() {
  log("v1.0.1 开始执行，任务数=" + TASKS.length);
  if (getConfig("RunMode", "正常签到", ["正常签到", "仅测试通知"]) === "仅测试通知") {
    await notifyWithPush("每日签到集合 · WorkBuddy / V2EX / WPS", "通知测试成功触发；没有访问签到接口。", false, true);
    return "notification-test";
  }
  const rows = [];
  for (const task of TASKS) {
    let r;
    if (getConfig(task.id,"开启",["开启","关闭"]) === "关闭") r = result("disabled","未执行");
    else {
      try { log("开始：" + task.name); r = await task.run(); }
      catch (e) { r = result("failed","执行异常，请检查脚本运行环境"); }
    }
    rows.push({name:task.name,...r});
    log(`${task.name}：${STATE_LABEL[r.state]} ${r.message}`);
  }
  const count = s => rows.filter(r => r.state === s).length;
  const failed = count("failed") + count("login");
  const text = `成功 ${count("success")} | 已签到 ${count("already")} | 失败 ${failed} | 关闭 ${count("disabled")}\n\n` + rows.map(r=>`${STATE_LABEL[r.state]} ${r.name}\n${r.message}`).join("\n\n");
  try {
    const record = {at:new Date().toISOString(),rows};
    const history = GM_getValue("collection.history",[]);
    GM_setValue("collection.history",[record,...(Array.isArray(history)?history:[])].slice(0,30));
    GM_setValue("collection.lastResult",record);
  } catch(e) {log("保存历史失败", "warn");}
  await notify("每日签到集合 · WorkBuddy / V2EX / WPS",text,failed>0);
  if (failed) throw new 错误(`签到集合：${failed} 项未成功，请查看日志`);
  return "done";
}
return main();
