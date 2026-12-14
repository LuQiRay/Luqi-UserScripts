import { validFeishuHook } from './feishu.js';
import { encryptSnapshot,decryptSnapshot,parseEnvelope,serializeEnvelope } from './crypto.js';

const SETTINGS_FIELDS=['feishu.enabled','feishu.success','feishu.failure','feishu.webhook','feishu.secret','openSameTab','bookmarkView'];
function settingsValue(key,value){if(key==='bookmarkView'){if(!['list','compact','grid'].includes(value))throw Error('书签视图格式异常');return value;}if(key==='feishu.webhook'){if(value!==''&&!validFeishuHook(value))throw Error('云端飞书地址无效');return value;}if(key==='feishu.secret'){if(typeof value!=='string'||value.length>4096)throw Error('云端签名密钥格式异常');return value;}if(typeof value!=='boolean')throw Error('云端设置格式异常');return value;}
function validateSettings(doc){if(doc?.schema!==1||!doc.fields||typeof doc.fields!=='object'||Array.isArray(doc.fields))throw Error('云端设置格式异常');const fields={};for(const k of SETTINGS_FIELDS){if(!Object.hasOwn(doc.fields,k))continue;const r=doc.fields[k];if(!r||!Number.isSafeInteger(r.clock)||r.clock<0||typeof r.actor!=='string'||r.actor.length>128)throw Error('云端设置版本异常');fields[k]={value:settingsValue(k,r.value),clock:r.clock,actor:r.actor};}return {schema:1,fields};}
function mergeSettings(a,b){const out={schema:1,fields:{}};for(const k of SETTINGS_FIELDS){const x=a.fields[k],y=b.fields[k];if(x&&y)out.fields[k]=x.clock>y.clock||(x.clock===y.clock&&(x.actor>y.actor||(x.actor===y.actor&&JSON.stringify(x.value)>=JSON.stringify(y.value))))?x:y;else if(x||y)out.fields[k]=x||y;}return out;}
const sameSettings=(a,b)=>JSON.stringify(validateSettings(a))===JSON.stringify(validateSettings(b));
function settingsStorageKey(config){return 'settingsState:'+JSON.stringify([config.uid,config.clientId,config.dir.replace(/\/+$/,'')]);}
async function collectSettings(read){const bot=await read('feishu',null),open=await read('openSameTab',null);const out={};if(bot&&typeof bot==='object')for(const k of ['enabled','success','failure','webhook','secret'])if(Object.hasOwn(bot,k))out['feishu.'+k]=bot[k];if(typeof open==='boolean')out.openSameTab=open;const mode=await read('bookmarkView',null);if(['list','compact','grid'].includes(mode))out.bookmarkView=mode;return out;}
async function syncSettings({client,pass,actor,read,write,patch=null}){
 if(await read('settingsSyncEnabled',true)===false)return {changed:false,disabled:true};
 const key=settingsStorageKey(client.config);let saved=await read(key,null);
 const empty={schema:1,fields:{}};let local=saved?.envelope?validateSettings(await decryptSnapshot(parseEnvelope(saved.envelope),pass)):empty;
 const meta=await client.stat();
 let remote=empty;
 if(meta){if(saved?.sha===meta.sha&&saved?.remoteEnvelope)remote=validateSettings(await decryptSnapshot(parseEnvelope(saved.remoteEnvelope),pass));else{const file=await client.readFile(meta);remote=validateSettings(await decryptSnapshot(parseEnvelope(file.text),pass));}}
 else if(saved?.sha)throw Error('云端设置文件消失，停止覆盖以保护本机设置');
 let merged=mergeSettings(local,remote);
 let clock=Math.max(Date.now(),...Object.values(merged.fields).map(x=>x.clock+1));
 const initial=(!saved&&!meta)?await collectSettings(read):{};
 for(const [k,v] of Object.entries({...initial,...(patch||{})})){if(!SETTINGS_FIELDS.includes(k))continue;const value=settingsValue(k,v);if(merged.fields[k]?.value!==value)merged.fields[k]={value,clock:clock++,actor};}
 merged=validateSettings(merged);
 const envelope=serializeEnvelope(await encryptSnapshot(merged,pass));
 // Store encrypted pending changes before uploading. Never store cloud credentials or the vault password here.
 await write(key,{envelope,sha:saved?.sha??null,remoteEnvelope:saved?.remoteEnvelope??null});
 let sha=meta?.sha??null,remoteEnvelope=null;
 const changed=!sameSettings(merged,remote);
 if(changed){const result=await client.writeFile(envelope,{sha});sha=result.sha;remoteEnvelope=envelope;}
 else if(meta){remoteEnvelope=serializeEnvelope(await encryptSnapshot(remote,pass));}
 await write(key,{envelope,sha,remoteEnvelope});
 const f=merged.fields,bot={...(await read('feishu',null)||{})};let hasBot=false;
 for(const k of ['enabled','success','failure','webhook','secret'])if(f['feishu.'+k]){bot[k]=f['feishu.'+k].value;hasBot=true;}
 if(hasBot)await write('feishu',bot);
 if(f.openSameTab)await write('openSameTab',f.openSameTab.value);if(f.bookmarkView)await write('bookmarkView',f.bookmarkView.value);
 return {changed,downloaded:!sameSettings(local,merged),sha};
}

export {syncSettings,mergeSettings,validateSettings};
