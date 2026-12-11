(function(){
"use strict";
/* =========================================================
   NADZORNI SVET — aplikacija za predsednico NS (več družb)
   Podatki: IndexedDB na napravi + usklajevanje z OneDrive (Microsoft Graph)
   Claude: Anthropic API z uporabničinim ključem
   ========================================================= */

/* ---------- pomožne ---------- */
const $=(s,r=document)=>r.querySelector(s);
const esc=s=>String(s??"").replace(/[&<>"']/g,c=>({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"}[c]));
const uid=()=>Date.now().toString(36)+Math.random().toString(36).slice(2,7);
const clone=o=>JSON.parse(JSON.stringify(o??null));
const NUM=(()=>{try{return new Intl.NumberFormat("sl-SI",{maximumFractionDigits:0,useGrouping:"always"})}catch(e){return new Intl.NumberFormat("sl-SI",{maximumFractionDigits:0})}})();
const EUR=v=>v==null||!isFinite(v)?"–":NUM.format(Math.round(v))+" €";
const PCT=v=>v==null||!isFinite(v)?"–":(Math.round(v*10)/10).toLocaleString("sl-SI")+" %";
const today=()=>{const d=new Date();return new Date(d.getTime()-d.getTimezoneOffset()*6e4).toISOString().slice(0,10)};
const addDays=(iso,n)=>{const d=new Date(iso+"T12:00");d.setDate(d.getDate()+n);return d.toISOString().slice(0,10)};
const fmtDate=d=>d?new Date(d+"T12:00").toLocaleDateString("sl-SI",{day:"numeric",month:"numeric",year:"numeric"}):"–";
const fmtDateLong=d=>d?new Date(d+"T12:00").toLocaleDateString("sl-SI",{weekday:"long",day:"numeric",month:"long",year:"numeric"}):"";
const fmtTime=ms=>new Date(ms).toLocaleTimeString("sl-SI",{hour:"2-digit",minute:"2-digit"});
const fmtDur=ms=>{const s=Math.floor(ms/1000),h=Math.floor(s/3600),m=Math.floor(s%3600/60),x=s%60;return (h?h+":"+String(m).padStart(2,"0"):String(m))+":"+String(x).padStart(2,"0")};
const fmtSize=b=>b>1e6?(b/1e6).toLocaleString("sl-SI",{maximumFractionDigits:1})+" MB":Math.round(b/1e3)+" kB";
const MES=["jan","feb","mar","apr","maj","jun","jul","avg","sep","okt","nov","dec"];
const MESF=["januar","februar","marec","april","maj","junij","julij","avgust","september","oktober","november","december"];
const isIOS=/iP(hone|ad|od)/.test(navigator.userAgent)||(navigator.platform==="MacIntel"&&navigator.maxTouchPoints>1);
const isStandalone=()=>matchMedia("(display-mode: standalone)").matches||navigator.standalone===true;
function parseNum(s){
  if(s==null)return null; s=String(s).replace(/[\s €]/g,""); if(s==="")return null;
  if(s.includes(","))s=s.replace(/\./g,"").replace(",",".");
  else if(/^-?\d{1,3}(\.\d{3})+$/.test(s))s=s.replace(/\./g,"");
  const n=parseFloat(s); return isFinite(n)?n:null;
}
const fmtIn=v=>v==null?"":NUM.format(v);
function toast(msg,ms=3800){const t=$("#toast");t.textContent=msg;t.hidden=false;clearTimeout(toast._t);toast._t=setTimeout(()=>t.hidden=true,ms)}
const LS={get(k,d){try{const v=localStorage.getItem("ns."+k);return v==null?d:JSON.parse(v)}catch(e){return d}},set(k,v){try{localStorage.setItem("ns."+k,JSON.stringify(v))}catch(e){}}};

/* ---------- IndexedDB ---------- */
const IDB={db:null,
  open(){return this.db?Promise.resolve(this.db):new Promise((res,rej)=>{const r=indexedDB.open("nadzorni-svet",1);
    r.onupgradeneeded=()=>{const d=r.result;["kv","chunks","blobs"].forEach(n=>{if(!d.objectStoreNames.contains(n))d.createObjectStore(n)})};
    r.onsuccess=()=>{this.db=r.result;res(this.db)};r.onerror=()=>rej(r.error)})},
  async tx(store,mode,fn){const d=await this.open();return new Promise((res,rej)=>{const t=d.transaction(store,mode);const s=t.objectStore(store);let out;const r=fn(s);if(r)r.onsuccess=()=>out=r.result;t.oncomplete=()=>res(out);t.onerror=()=>rej(t.error);t.onabort=()=>rej(t.error)})},
  get(st,k){return this.tx(st,"readonly",s=>s.get(k))},
  set(st,k,v){return this.tx(st,"readwrite",s=>s.put(v,k))},
  del(st,k){return this.tx(st,"readwrite",s=>s.delete(k))},
  keys(st){return this.tx(st,"readonly",s=>s.getAllKeys())},
  async delPrefix(st,p){const ks=(await this.keys(st)).filter(k=>String(k).startsWith(p));if(ks.length)await this.tx(st,"readwrite",s=>{ks.forEach(k=>s.delete(k))})}
};

/* ---------- podatkovni model ----------
   D.col[zbirka][id] = {...polja, _u: čas spremembe, _d: 1 če izbrisano}
*/
const COLS=["druzbe","seje","sklepi","predloge","finance","direktor","prepisi","nastavitve","posnetki","porocila","izjave","nacrti","koledar"];
const PER_DRUZBA=["seje","sklepi","predloge","posnetki"];
let D={v:1,col:{}}; COLS.forEach(c=>D.col[c]={});
const S={druzbe:[],druzbaId:null,seje:[],sklepi:[],predloge:[],finance:{},direktor:{},druzba:null,prepisi:{},posnetki:[],izjave:{},nacrti:{}};
function derive(){
  const live=c=>Object.entries(D.col[c]||{}).filter(([,r])=>r&&!r._d);
  S.druzbe=live("druzbe").map(([id,r])=>({id,...r})).sort((a,b)=>(a.naziv||"").localeCompare(b.naziv||"","sl"));
  let A=LS.get("druzba",null); if(!S.druzbe.some(d=>d.id===A))A=S.druzbe.length?S.druzbe[0].id:null;
  S.druzbaId=A; S.druzba=S.druzbe.find(d=>d.id===A)||null;
  const mine=([,r])=>r.druzbaId===A;
  S.seje=live("seje").filter(mine).map(([id,r])=>({id,...r}));
  S.sklepi=live("sklepi").filter(mine).map(([id,r])=>({id,...r}));
  S.predloge=live("predloge").filter(mine).map(([id,r])=>({id,...r}));
  S.posnetki=live("posnetki").filter(mine).map(([id,r])=>({id,...r}));
  S.finance=Object.fromEntries(live("finance").filter(mine).map(([,r])=>[String(r.leto),r]));
  S.direktor=Object.fromEntries(live("direktor").filter(mine).map(([,r])=>[String(r.leto),r]));
  S.prepisi=Object.fromEntries(live("prepisi"));
  S.izjave=Object.fromEntries(live("izjave").filter(mine).map(([k,r])=>[r.kljuc,{id:k,...r}]));
  S.nacrti=Object.fromEntries(live("nacrti").filter(mine).map(([,r])=>[String(r.leto),r]));
}
function setDruzba(id){LS.set("druzba",id);ui.sejaId=null;ui.draft=null;ui.sklepEdit=null;ui.manual=null;ui.izlusceni=null;ui.dirPorocilo="";derive();render()}
function migrateV1(){ // stari podatki brez družbe
  const old=(D.col.nastavitve||{}).druzba; const orphan=PER_DRUZBA.some(c=>Object.values(D.col[c]||{}).some(r=>r&&!r._d&&!r.druzbaId))||["finance","direktor"].some(c=>Object.values(D.col[c]||{}).some(r=>r&&!r._d&&!r.druzbaId));
  if(!orphan&&!(old&&!old._d))return;
  const id=uid(),now=Date.now();
  D.col.druzbe[id]={...strip(old&&!old._d?old:{}),naziv:(old&&old.naziv)||"Moja družba",_u:now};
  PER_DRUZBA.forEach(c=>Object.entries(D.col[c]||{}).forEach(([k,r])=>{if(r&&!r._d&&!r.druzbaId)D.col[c][k]={...r,druzbaId:id,_u:now}}));
  ["finance","direktor"].forEach(c=>Object.entries(D.col[c]||{}).forEach(([k,r])=>{if(r&&!r._d&&!r.druzbaId){D.col[c][id+"_"+(r.leto||k)]={...r,leto:+(r.leto||k),druzbaId:id,_u:now};D.col[c][k]={_d:1,_u:now}}}));
  if(old&&!old._d)D.col.nastavitve.druzba={_d:1,_u:now};
  LS.set("druzba",id);
}
const strip=o=>{const c=clone(o)||{};delete c.id;delete c._u;delete c._d;return c};
let persistT=null,WIPING=false;
function persistSoon(){clearTimeout(persistT);persistT=setTimeout(persistNow,250)}
function persistNow(){clearTimeout(persistT);if(WIPING)return Promise.resolve();return IDB.set("kv","data",D).catch(e=>toast("Shranjevanje na napravo ni uspelo: "+e))}
function write(path,data){
  const [col,id]=path.split("/");
  D.col[col]=D.col[col]||{};
  const prev=D.col[col][id];
  const u=Math.max(Date.now(),(prev&&prev._u||0)+1);
  if(data&&PER_DRUZBA.includes(col)&&!data.druzbaId)data={...data,druzbaId:S.druzbaId};
  D.col[col][id]=data?{...strip(data),_u:u}:{_d:1,_u:u};
  derive();persistSoon();Sync.soon();rr();
  return Promise.resolve();
}
function merge(a,b){ // vrne {out, fromB, fromA}
  const out={v:1,col:{}};let fromB=false,fromA=false;
  const cols=new Set([...COLS,...Object.keys(a.col||{}),...Object.keys((b&&b.col)||{})]);
  cols.forEach(c=>{const A=(a.col||{})[c]||{},B=((b&&b.col)||{})[c]||{};const o={};
    new Set([...Object.keys(A),...Object.keys(B)]).forEach(id=>{const x=A[id],y=B[id];
      if(x&&(!y||(x._u||0)>=(y._u||0))){o[id]=x;if(!y||(x._u||0)>(y._u||0))fromA=true}
      else{o[id]=y;fromB=true}});
    out.col[c]=o});
  return {out,fromB,fromA};
}

/* ---------- OneDrive (Microsoft Graph) ---------- */
const FILE="ns-podatki.json";
const SCOPES=["Files.ReadWrite.AppFolder"];
const Sync={msal:null,account:null,state:"off",msg:"",last:LS.get("lastSync",null),etag:LS.get("etag",null),running:false,again:false,t:null,
  clientId(){return (LS.get("clientId","")||(window.NS_CONFIG||{}).CLIENT_ID||"").trim()},
  async init(){
    const cid=this.clientId();
    if(!cid||!window.msal){this.set("off");return}
    try{
      const base=location.origin+location.pathname.replace(/[^/]*$/,"");
      this.msal=new msal.PublicClientApplication({auth:{clientId:cid,authority:(LS.get("tenant","")?"https://login.microsoftonline.com/"+LS.get("tenant","").trim():((window.NS_CONFIG||{}).AUTHORITY||"https://login.microsoftonline.com/common")),redirectUri:base,postLogoutRedirectUri:base,navigateToLoginRequestUrl:false},cache:{cacheLocation:"localStorage"}});
      await this.msal.initialize();
      const r=await this.msal.handleRedirectPromise();
      this.account=(r&&r.account)||this.msal.getAllAccounts()[0]||null;
      if(this.account){this.msal.setActiveAccount(this.account);this.set("ok");this.run()}else this.set("off");
    }catch(e){this.set("err","Prijava ni uspela: "+(e.errorMessage||e.message||e));}
  },
  set(st,msg){this.state=st;this.msg=msg||"";paintConn()},
  async login(){
    if(!this.clientId()){toast("Najprej vpišite Client ID v Nastavitvah.");return}
    if(!this.msal){await this.init();if(!this.msal)return}
    await persistNow();skipLockOnce();
    this.msal.loginRedirect({scopes:SCOPES,prompt:"select_account"});
  },
  async logout(){if(!this.msal||!this.account)return;await persistNow();this.msal.logoutRedirect({account:this.account})},
  async token(){
    try{const r=await this.msal.acquireTokenSilent({scopes:SCOPES,account:this.account});return r.accessToken}
    catch(e){if(e instanceof msal.InteractionRequiredAuthError||/interaction_required|login_required|consent_required|no_tokens_found/i.test(e.errorCode||"")){this.set("expired");throw {code:"expired"}}throw e}
  },
  async graph(path,opts={}){
    const t=await this.token();
    return fetch(path.startsWith("http")?path:"https://graph.microsoft.com/v1.0"+path,{...opts,headers:{Authorization:"Bearer "+t,...(opts.headers||{})}});
  },
  soon(){if(!this.account)return;clearTimeout(this.t);this.t=setTimeout(()=>this.run(),2500)},
  async run(){
    if(!this.account||!this.msal)return;
    if(this.running){this.again=true;return}
    if(!navigator.onLine){this.set("offline");return}
    this.running=true;this.set("busy");
    try{
      for(let attempt=0;attempt<4;attempt++){
        let remote=null,etag=null;
        const m=await this.graph(`/me/drive/special/approot:/${FILE}`);
        if(m.status===200){const j=await m.json();etag=j.eTag;
          if(etag!==this.etag||!this.remoteCache){const c=await fetch(j["@microsoft.graph.downloadUrl"]);if(!c.ok)throw new Error("prenos "+c.status);remote=await c.json()}else remote=this.remoteCache;}
        else if(m.status!==404)throw new Error("OneDrive "+m.status);
        const {out,fromB,fromA}=merge(D,remote||{col:{}});
        if(fromB){D=out;derive();persistNow();rr()}
        if(fromA||!remote){
          const body=JSON.stringify(out);
          const h={"Content-Type":"application/json"};if(etag)h["If-Match"]=etag;
          const p=await this.graph(`/me/drive/special/approot:/${FILE}:/content`,{method:"PUT",headers:h,body});
          if(p.status===412){this.remoteCache=null;continue}
          if(!p.ok)throw new Error("OneDrive shranjevanje "+p.status);
          const j=await p.json();etag=j.eTag;remote=out;
        }
        this.etag=etag;this.remoteCache=remote;LS.set("etag",etag);
        this.last=Date.now();LS.set("lastSync",this.last);this.set("ok");break;
      }
    }catch(e){
      if(e&&e.code==="expired"){}else if(!navigator.onLine)this.set("offline");else this.set("err",String(e&&e.message||e));
    }
    this.running=false;
    if(this.state==="ok"){Backup.maybe();Cal.soon()}
    if(this.again){this.again=false;this.soon()}
  },
  async uploadLarge(path,blob,onProgress){ // path pod approot, npr. "Posnetki/x.m4a"
    const s=await this.graph(`/me/drive/special/approot:/${path.split("/").map(encodeURIComponent).join("/")}:/createUploadSession`,{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({item:{"@microsoft.graph.conflictBehavior":"rename"}})});
    if(!s.ok)throw new Error("OneDrive "+s.status);
    const {uploadUrl}=await s.json();const CH=320*1024*16;let pos=0,last=null;
    while(pos<blob.size){const end=Math.min(pos+CH,blob.size);
      const r=await fetch(uploadUrl,{method:"PUT",headers:{"Content-Range":`bytes ${pos}-${end-1}/${blob.size}`},body:blob.slice(pos,end)});
      if(!r.ok&&r.status!==202)throw new Error("Nalaganje "+r.status);
      last=r;pos=end;onProgress&&onProgress(pos/blob.size)}
    return await last.json();
  },
  async download(itemId){
    const m=await this.graph(`/me/drive/items/${itemId}`);if(!m.ok)throw new Error("OneDrive "+m.status);
    const j=await m.json();const c=await fetch(j["@microsoft.graph.downloadUrl"]);return await c.blob();
  }
};
function paintConn(){
  const dot=$("#syncDot"),t=$("#conn");if(!dot)return;
  const st=Sync.state;dot.className="dot "+({ok:"ok",busy:"busy",err:"err",expired:"err",offline:"busy"}[st]||"");
  t.textContent=st==="ok"?("OneDrive"+(Sync.last?" · usklajeno "+fmtTime(Sync.last):"")):st==="busy"?"Usklajujem z OneDrive …":st==="offline"?"Brez povezave · shranjeno na napravi":st==="expired"?"Prijava v OneDrive je potekla":st==="err"?"Usklajevanje ni uspelo":"Samo na tej napravi";
  t.title=Sync.msg||"";
  if(ui.tab==="nastavitve"&&!isField(document.activeElement))render();
}

/* ---------- Claude (Anthropic API) ---------- */
const MODELS={"claude-sonnet-5-5":"Claude Sonnet 5.5 (priporočeno)","claude-opus-5-5":"Claude Opus 5.5 (najboljša kakovost, dražji)","claude-haiku-5-5":"Claude Haiku 5.5 (najhitrejši, najcenejši)"};
async function claude(prompt,{onText,signal,maxTokens=16000,model}={}){
  const key=LS.get("apiKey","");if(!key)throw {code:"no_key"};
  let r;
  try{r=await fetch("https://api.anthropic.com/v1/messages",{method:"POST",signal,headers:{"content-type":"application/json","x-api-key":key,"anthropic-version":"2023-06-01","anthropic-dangerous-direct-browser-access":"true"},
    body:JSON.stringify({model:model||LS.get("model","claude-sonnet-5-5"),max_tokens:maxTokens,stream:true,messages:[{role:"user",content:prompt}]})})}
  catch(e){if(e.name==="AbortError")throw e;throw {code:"network"}}
  if(!r.ok){let j=null;try{j=await r.json()}catch(e){}throw {code:"http",status:r.status,message:j&&j.error&&j.error.message}}
  const rd=r.body.getReader(),dec=new TextDecoder();let buf="",text="",truncated=false;
  try{
  for(;;){const {value,done}=await rd.read();if(done)break;buf+=dec.decode(value,{stream:true});
    let i;while((i=buf.indexOf("\n\n"))>=0){const ev=buf.slice(0,i);buf=buf.slice(i+2);
      const line=ev.split("\n").find(l=>l.startsWith("data:"));if(!line)continue;let j;try{j=JSON.parse(line.slice(5))}catch(e){continue}
      if(j.type==="content_block_delta"&&j.delta&&j.delta.type==="text_delta"){text+=j.delta.text;onText&&onText({text})}
      else if(j.type==="message_delta"&&j.delta&&j.delta.stop_reason==="max_tokens")truncated=true;
      else if(j.type==="error")throw {code:"http",status:0,message:j.error&&j.error.message,text}}}
  }catch(e){if(e&&e.name==="AbortError"){e.text=text}throw e}
  return {text,truncated};
}
async function claudeJson(prompt){
  const {text}=await claude(prompt+"\n\nVrni SAMO veljaven JSON, brez kakršnega koli drugega besedila.",{maxTokens:8000});
  const m=text.match(/[\[{][\s\S]*[\]}]/);if(!m)throw {code:"invalid_json"};
  return JSON.parse(m[0]);
}
function errMsg(e){
  if(!e)return "Neznana napaka.";
  if(e.code==="no_key")return "Za pomoč Claude vpišite API ključ v Nastavitvah.";
  if(e.code==="network")return "Ni povezave z internetom.";
  if(e.code==="invalid_json")return "Odgovora ni bilo mogoče prebrati – poskusite znova.";
  if(e.code==="http"){
    if(e.status===401)return "API ključ ni veljaven – preverite ga v Nastavitvah.";
    if(e.status===400&&/credit|balance/i.test(e.message||""))return "Na računu Anthropic ni dovolj dobroimetja (console.anthropic.com → Billing).";
    if(e.status===429)return "Preveč zahtev – poskusite čez minuto.";
    if(e.status===529||e.status===503)return "Claude je trenutno preobremenjen – poskusite čez nekaj minut.";
    return "Napaka Claude ("+e.status+"): "+(e.message||"");
  }
  return "Napaka: "+(e.message||e.code||e);
}

/* ---------- prenos datotek ---------- */
async function saveFile(name,blob){
  if(CAPTURE){CAPTURE.push({name,blob});return}
  const file=new File([blob],name,{type:blob.type||"application/octet-stream"});
  if(isIOS&&navigator.canShare&&navigator.canShare({files:[file]})){
    try{await navigator.share({files:[file]});return}catch(e){if(e&&e.name==="AbortError")return}
  }
  const a=document.createElement("a");a.href=URL.createObjectURL(blob);a.download=name;document.body.appendChild(a);a.click();
  setTimeout(()=>{URL.revokeObjectURL(a.href);a.remove()},4000);
}

/* ---------- stanje vmesnika ---------- */
const ui={tab:"pregled",sejaId:null,draft:null,prepis:null,prepisSaved:null,leto:new Date().getFullYear(),filter:"odprti",
  sklepEdit:null,confirm:null,pending:false,izlusceni:null,izbranePredloge:null,busy:{},dirPorocilo:"",predlogaOdprta:null,novaPredloga:false,upload:{},audioUrl:{}};
const SEJA_ST={priprava:["V pripravi",""],sklicana:["Vabilo poslano","acc"],izvedena:["Izvedena","warn"],potrjena:["Zapisnik potrjen","good"]};
const SKLEP_ST={odprt:["Odprt",""],izvajanje:["V izvajanju","acc"],realiziran:["Realiziran","good"],brezpredmeten:["Brezpredmeten",""]};
const DEF_TOCKE=["Pregled in potrditev zapisnika prejšnje seje","Poročanje o realizaciji sklepov prejšnje seje","Poročilo o poslovanju družbe","Razno"];

function druzba(){
  const d=S.druzba||{};
  return {pravila:d.pravila||"",naziv:d.naziv||"",naslov:d.naslov||"",direktor:d.direktor||"",direktorMail:d.direktorMail||"",kraj:d.kraj||"",
    clani:Array.isArray(d.clani)&&d.clani.length?d.clani:[{ime:"",funkcija:"predsednica"},{ime:"",funkcija:"namestnik predsednice"},{ime:"",funkcija:"član"}]};
}
const predsednica=()=>{const c=druzba().clani.find(c=>/predsedni/i.test(c.funkcija)&&!/namest/i.test(c.funkcija));return c&&c.ime?c.ime:"[ime predsednice]"};

/* ---------- risanje ---------- */
const main=$("#main");
function isField(el){return el&&/^(INPUT|TEXTAREA|SELECT)$/.test(el.tagName)&&main.contains(el)}
function rr(){ if(isField(document.activeElement)||Rec.active){ui.pending=true;if(Rec.active)Rec.paint();return;} render(); }
main.addEventListener("focusout",()=>{ if(ui.pending)setTimeout(()=>{if(!isField(document.activeElement)&&!Rec.active)render()},0) });

function render(){
  ui.pending=false;
  $("#firma").textContent=druzba().naziv||"Nadzorni svet";paintSwitch();
  document.querySelectorAll("#tabs button").forEach(b=>b.setAttribute("aria-current",b.dataset.tab===ui.tab?"page":"false"));
  if(ui.tab==="seje"&&ui.sejaId&&ui.draft){ // posodobi osnutek, če se je seja spremenila na drugi napravi
    const sv=savedSeja();if(!sv){ui.sejaId=null;ui.draft=null}else if(!isDirty()&&ui._draftU!==sv._u){ui.draft=clone(sv);ui._draftU=sv._u}
  }
  if(!S.druzbe.length&&ui.tab!=="nastavitve"){main.innerHTML=vOnboarding();return}
  const v={pregled:vPregled,seje:ui.sejaId?vSeja:vSeje,sklepi:vSklepi,poslovanje:vPoslovanje,direktor:vDirektor,predloge:vPredloge,porocilo:vPorocilo,nastavitve:vNastavitve,iskanje:vIskanje,clani:vClani}[ui.tab]||vPregled;
  main.innerHTML=installNote()+v();
  if(ui.tab==="seje"&&ui.sejaId)updateDirty();
  if(ui.tab==="iskanje"&&!Lock.locked)setTimeout(()=>{const i=$("#isk");if(i&&document.activeElement!==i&&!isIOS){i.focus();i.setSelectionRange(i.value.length,i.value.length)}},0);
}
function go(tab){ if(Rec.active&&tab!=="seje"){toast("Med snemanjem ostanite na strani seje.");return} ui.tab=tab;ui.manual=null; if(tab!=="seje"){ui.sejaId=null;ui.draft=null} try{history.replaceState(null,"","#"+tab)}catch(e){} render(); window.scrollTo(0,0); }

function vOnboarding(){
  return `<section class="panel" style="max-width:640px"><h2>Dobrodošli</h2>
    <p class="lede">Najprej dodajte družbo, v kateri ste članica nadzornega sveta. Kasneje lahko dodate še druge; vsaka ima ločene seje, sklepe, poslovanje in oceno direktorja.</p>
    <label class="fld">Naziv družbe<input type="text" id="nd-naziv" placeholder="npr. Družba d.o.o."></label>
    <div class="row"><button class="btn primary" data-act="druzba-dodaj">Dodaj družbo</button></div>
    ${Sync.clientId()&&!Sync.account?`<p class="small muted">Podatke že imate v OneDrivu? <button class="btn ghost small" data-act="od-prijava">Prijavite se v OneDrive</button> in naložili se bodo.</p>`:""}
    <p class="small muted">Podatke iz aplikacije v Claudu uvozite v <button class="btn ghost small" data-tab="nastavitve">Nastavitvah</button> → Varnostna kopija.</p></section>`;
}
function paintSwitch(){
  const w=$("#druzbaSwitch");if(!w)return;
  if(S.druzbe.length<2){w.hidden=true;return}
  w.hidden=false;const sel=$("#druzbaSel");
  sel.innerHTML=S.druzbe.map(d=>`<option value="${d.id}" ${d.id===S.druzbaId?"selected":""}>${esc(d.naziv||"Brez naziva")}</option>`).join("");
}
function chip(map,key){const [t,c]=map[key]||[key||"–",""];return `<span class="chip ${c}">${esc(t)}</span>`}
function emptyBox(title,text,btn){return `<div class="empty"><strong style="color:var(--ink)">${esc(title)}</strong><span>${text}</span>${btn||""}</div>`}
const trunc=(s,n)=>{s=String(s||"");return s.length>n?s.slice(0,n-1)+"…":s};
let installEvt=null;
function installNote(){
  if(ui.tab!=="pregled")return "";
  if(Sync.state==="expired")return `<div class="banner warn"><span>Prijava v OneDrive je potekla. Spremembe se shranjujejo na napravo, usklajevanje je ustavljeno.</span><button class="btn primary" data-act="od-prijava">Prijavi se znova</button></div>`;
  if(isIOS&&!isStandalone()&&!LS.get("hideIosTip",false))return `<div class="banner"><span>Namestitev na iPhone: v Safariju tapnite <strong>Deli</strong> (kvadrat s puščico) in nato <strong>Dodaj na začetni zaslon</strong>.</span><button class="btn ghost" data-act="skrij-ios">Skrij</button></div>`;
  return "";
}

/* ---------- izračuni ---------- */
/* ---------- poslovanje: model ----------
   S.finance[leto] = {leto, druzbaId, plan:{rows,vir,uvozeno,sejaId}, obdobja:{"6":{do:6,rows,vir,uvozeno,sejaId}}}
   row = {naziv, sek:"o"|"p", tip:"p"|"s"|"x", plan, real, lani, planLani}
*/
const OBD_IME=d=>d===12?"januar–december":"januar–"+MESF[d-1];
const findRow=(rows,sek,re)=>{const c=(rows||[]).filter(r=>r.sek===sek&&r.tip==="s"&&re.test(r.naziv));return c[c.length-1]||null};
function rowTotals(rows,col){
  const p=findRow(rows,"p",/prihod/i), o=findRow(rows,"o",/odhod/i);
  const sumP=(rows||[]).filter(r=>r.sek==="p"&&r.tip==="p").reduce((s,r)=>s+(+r[col]||0),0);
  const sumO=(rows||[]).filter(r=>r.sek==="o"&&r.tip==="p").reduce((s,r)=>s+(+r[col]||0),0);
  const P=p&&p[col]!=null?+p[col]:(sumP||null), O=o&&o[col]!=null?+o[col]:(sumO||null);
  return {p:P,o:O,z:P!=null&&O!=null?P-O:null};
}
function finDoc(y){return S.finance[String(y)]||null}
function finPeriods(y){const F=finDoc(y);return F&&F.obdobja?Object.values(F.obdobja).sort((a,b)=>a.do-b.do):[]}
function finSum(y,doMes){
  const F=finDoc(y)||{};const per=finPeriods(y);const P=doMes?per.find(x=>x.do===doMes):per[per.length-1];
  const planSrc=F.plan&&F.plan.rows?rowTotals(F.plan.rows,"plan"):(P?rowTotals(P.rows,"plan"):{p:null,o:null,z:null});
  const o={last:P?P.do:0,period:P||null,pPy:planSrc.p,oPy:planSrc.o,zPy:planSrc.z,hasPlan:planSrc.p!=null||planSrc.o!=null};
  if(P){const r=rowTotals(P.rows,"real"),l=rowTotals(P.rows,"lani");const k=P.do/12;
    o.pR=r.p;o.oR=r.o;o.zR=r.z;o.pL=l.p;o.oL=l.o;o.zL=l.z;
    o.pP=o.pPy!=null?o.pPy*k:null;o.oP=o.oPy!=null?o.oPy*k:null;o.zP=o.pP!=null&&o.oP!=null?o.pP-o.oP:null;}
  return o;
}
function planFor(y,naziv){const F=finDoc(y);if(!F||!F.plan)return null;const n=normN(naziv);const r=(F.plan.rows||[]).find(x=>normN(x.naziv)===n);return r?r.plan:null}
const normN=s=>String(s||"").toLowerCase().replace(/[^a-zčšž0-9]+/g," ").replace(/\b(strošek|stroški|stroškov|celotni)\b/g," ").replace(/\s+/g," ").trim();
const sum=(a,k)=>a.reduce((s,r)=>s+(r[k]||0),0);
const isOpen=s=>s.status==="odprt"||s.status==="izvajanje"||!s.status;
function sklepStats(){const t=today();const open=S.sklepi.filter(isOpen);
  return {odprti:open.length,zapadli:open.filter(s=>s.rok&&s.rok<t).length,realizirani:S.sklepi.filter(s=>s.status==="realiziran").length,skupaj:S.sklepi.length}}
const isOverdue=s=>isOpen(s)&&s.rok&&s.rok<today();
function dirData(y){return S.direktor[String(y)]||{kazalniki:[],komentar:""}}
function kpiCalc(k,y){
  const f=finSum(y); let real=k.realizacija??null, cilj=k.cilj??null, auto=false;
  if(k.vir==="prihodki"){auto=true;real=f.last?f.pR:null; if(cilj==null)cilj=f.last?f.pP:null}
  if(k.vir==="rezultat"){auto=true;real=f.last?f.zR:null; if(cilj==null)cilj=f.last?f.zP:null}
  if(k.vir==="sklepi"){auto=true;
    const lim=String(y)===String(new Date().getFullYear())?today():y+"-12-31";
    const rel=S.sklepi.filter(s=>s.rok&&s.rok.slice(0,4)===String(y)&&s.rok<=lim&&s.status!=="brezpredmeten");
    real=rel.length?rel.filter(s=>s.status==="realiziran").length/rel.length*100:null; if(cilj==null)cilj=100}
  let dos=null;
  if(real!=null&&cilj!=null&&cilj>0){dos=k.manjse?(real>0?cilj/real*100:null):real/cilj*100}
  return {real,cilj,dos,auto};
}
function dirScore(y){const ks=dirData(y).kazalniki||[];let w=0,s=0;
  ks.forEach(k=>{const c=kpiCalc(k,y);const u=+k.utez||0;if(c.dos!=null&&u>0){w+=u;s+=u*Math.min(c.dos,120)}});return w?s/w:null}
const tone=p=>p==null?"":p>=100?"good":p>=90?"warn":"bad";

/* ---------- grafi ---------- */
function niceMax(v){if(v<=0)return 1;const p=Math.pow(10,Math.floor(Math.log10(v)));const n=v/p;return (n<=1?1:n<=2?2:n<=2.5?2.5:n<=5?5:10)*p}
function shortEur(v){const a=Math.abs(v);if(a>=1e6)return (v/1e6).toLocaleString("sl-SI",{maximumFractionDigits:1})+" mio";if(a>=1e3)return Math.round(v/1e3)+" tis.";return String(Math.round(v))}
/* ---------- PREGLED ---------- */
function vPregled(){
  const t=today();
  const prih=S.seje.filter(s=>s.datum>=t&&s.status!=="potrjena").sort((a,b)=>a.datum.localeCompare(b.datum))[0];
  const zadnja=S.seje.filter(s=>s.datum<t).sort((a,b)=>b.datum.localeCompare(a.datum))[0];
  const st=sklepStats(); const y=new Date().getFullYear(); const f=finSum(y); const sc=dirScore(y);
  const nujni=S.sklepi.filter(isOpen).sort((a,b)=>(a.rok||"9999").localeCompare(b.rok||"9999")).slice(0,5);
  const sejaCard=prih?`<div class="row" style="align-items:flex-end;gap:16px"><div class="sejano">${esc(prih.stevilka)}.<small>seja</small></div>
      <div><div style="font-weight:600">${esc(fmtDateLong(prih.datum))}${prih.ura?", ob "+esc(prih.ura):""}</div><div class="muted small">${esc(prih.kraj||"kraj ni določen")} · ${(prih.tocke||[]).length} točk dnevnega reda</div></div></div>
      <div class="row">${chip(SEJA_ST,prih.status)}<button class="btn" data-act="odpri-sejo" data-id="${prih.id}">Odpri sejo</button></div>`
    :emptyBox("Ni sklicane seje",zadnja?`Zadnja seja je bila ${esc(fmtDate(zadnja.datum))}.`:"Ustvarite prvo sejo in pripravite vabilo z dnevnim redom.",`<button class="btn primary" data-act="nova-seja">Nova seja</button>`);
  const cak=S.seje.filter(x=>x.status==="potrjena"&&(S.posnetki.some(p=>p.sejaId===x.id)||S.prepisi[x.id]));
  const banner=cak.length?`<div class="banner warn"><span>${cak.length===1?"Za potrjeno "+esc(cak[0].stevilka)+". sejo še obstaja":"Za "+cak.length+" potrjene seje še obstajata"} posnetek ali prepis, ki bi ga bilo treba po potrditvi zapisnika izbrisati.</span><button class="btn" data-act="odpri-sejo" data-id="${cak[0].id}">Odpri ${esc(cak[0].stevilka)}. sejo</button></div>`:"";
  const izjN=izjOpozorila();
  const izjBanner=izjN?`<div class="banner warn"><span>Izjave članov NS: pri ${izjN===1?"enem članu":izjN+" članih"} je izjava potekla, kmalu poteče ali manjka.</span><button class="btn" data-tab="clani">Odpri evidenco</button></div>`:"";
  return vVseDruzbe()+banner+izjBanner+`
  <div class="grid2">
    <section class="panel"><div class="panel-head"><h2>Naslednja seja</h2></div>${sejaCard}
      ${zadnja&&zadnja.status!=="potrjena"?`<p class="small muted">Zapisnik ${esc(zadnja.stevilka)}. seje (${esc(fmtDate(zadnja.datum))}) še ni potrjen. <button class="btn ghost small" data-act="odpri-sejo" data-id="${zadnja.id}">Odpri</button></p>`:""}
    </section>
    <section class="panel"><div class="panel-head"><h2>Sklepi nadzornega sveta</h2><button class="btn ghost" data-tab="sklepi">Vsi sklepi</button></div>
      <div class="stats"><div class="stat"><span class="v">${st.odprti}</span><span class="l">v izvajanju ali odprtih</span></div>
        <div class="stat ${st.zapadli?"bad":""}"><span class="v">${st.zapadli}</span><span class="l">s preteklim rokom</span></div>
        <div class="stat good"><span class="v">${st.realizirani}</span><span class="l">realiziranih</span></div></div>
      ${nujni.length?`<div class="list">${nujni.map(s=>`<div class="item"><div class="main"><div class="small muted num">${esc(s.oznaka||"")}</div><div>${esc(trunc(s.besedilo,140))}</div></div><span class="chip ${isOverdue(s)?"bad":""}">${s.rok?"rok "+esc(fmtDate(s.rok)):"brez roka"}</span></div>`).join("")}</div>`:`<p class="muted small">Ni odprtih sklepov.</p>`}
    </section>
  </div>
  <section class="panel"><div class="panel-head"><h2>Poslovanje ${f.last?esc(OBD_IME(f.last))+" ":""}${y}</h2><button class="btn ghost" data-tab="poslovanje">Podrobno</button></div>
    ${f.last?`<div class="stats">
      <div class="stat"><span class="v">${EUR(f.pR)}</span><span class="l">prihodki · ${PCT(f.pPy?f.pR/f.pPy*100:null)} letnega plana</span></div>
      <div class="stat"><span class="v">${EUR(f.oR)}</span><span class="l">odhodki · ${PCT(f.oPy?f.oR/f.oPy*100:null)} letnega plana</span></div>
      <div class="stat ${f.zR<0?"bad":"good"}"><span class="v">${EUR(f.zR)}</span><span class="l">poslovni izid</span></div>
      <div class="stat ${f.pL&&f.pR/f.pL<1?"warn":""}"><span class="v">${f.pL?PCT(f.pR/f.pL*100):"–"}</span><span class="l">indeks prihodkov / lani</span></div>
      <div class="stat ${tone(sc)}"><span class="v">${PCT(sc)}</span><span class="l">ocena uspešnosti direktorja</span></div></div>${chartGroups(f.period)}`
    :f.hasPlan?`<p class="small muted">Letni plan je uvožen (prihodki ${EUR(f.pPy)}, odhodki ${EUR(f.oPy)}). Analiza za obdobje še ni uvožena.</p>`
    :emptyBox("Ni podatkov o poslovanju",`Uvozite Excel z letnim planom in analizami poslovanja za obdobja. Iz njih se izračunajo doseganje plana, indeksi in kazalniki direktorja.`,`<button class="btn primary" data-tab="poslovanje">Uvozi podatke</button>`)}
  </section>`;
}

/* ---------- SEJE ---------- */
function vSeje(){
  const list=[...S.seje].sort((a,b)=>(b.datum||"").localeCompare(a.datum||""));
  return `<section class="panel"><div class="panel-head"><h2>Seje</h2><div class="row"><button class="btn" data-act="koledar">Koledar (.ics)</button><button class="btn primary" data-act="nova-seja">Nova seja</button></div></div>
  <p class="lede">Za vsako sejo: dnevni red in vabilo, snemanje, prepis in osnutek zapisnika v slogu vaših preteklih zapisnikov.</p>
  ${list.length?`<div>${list.map(s=>{const n=S.sklepi.filter(k=>k.sejaId===s.id).length;const np=S.posnetki.filter(p=>p.sejaId===s.id).length;return `<button class="sejarow" data-act="odpri-sejo" data-id="${s.id}">
    <span class="sejano">${esc(s.stevilka)}.<small>${s.vrsta==="korespondencna"?"dopisna":"seja"}</small></span>
    <span style="min-width:0"><span style="display:block;font-weight:600">${esc(fmtDateLong(s.datum))}${s.ura?", "+esc(s.ura):""}</span>
    <span class="small muted">${(s.tocke||[]).length} točk · ${s.zapisnik?"zapisnik pripravljen":"brez zapisnika"}${np?" · "+np+" posnetek":""}${n?" · "+n+" sklepov v evidenci":""}</span></span>
    ${chip(SEJA_ST,s.status)}</button>`}).join("")}</div>`
  :emptyBox("Še ni nobene seje","Nova seja dobi privzeti dnevni red (sklepčnost, potrditev zapisnika, realizacija sklepov, poslovanje, razno), ki ga lahko poljubno spremenite.",`<button class="btn primary" data-act="nova-seja">Ustvari prvo sejo</button>`)}
  </section>`;
}
function novaSeja(){
  const nums=S.seje.map(s=>parseInt(s.stevilka,10)).filter(n=>isFinite(n));
  const id=uid(), d=druzba();
  const s={stevilka:String(nums.length?Math.max(...nums)+1:1),datum:addDays(today(),14),ura:"15:00",kraj:d.kraj||"",vrsta:"redna",status:"priprava",
    tocke:DEF_TOCKE.map(n=>({naslov:n,gradivo:"",predlog:""})),prisotni:d.clani.map(c=>c.ime).filter(Boolean),drugi:d.direktor?d.direktor+", direktor":"",vabilo:"",zapisnik:"",ustvarjeno:new Date().toISOString()};
  write("seje/"+id,s);openSeja(id);
}
function openSeja(id){
  const s=S.seje.find(x=>x.id===id); if(!s)return;
  ui.manual=null;ui.tab="seje";ui.sejaId=id;ui.draft=clone(s);ui._draftU=s._u;ui.izlusceni=null;ui.izbranePredloge=null;
  const t=(S.prepisi[id]||{}).besedilo||"";ui.prepis=t;ui.prepisSaved=t;
  try{history.replaceState(null,"","#seje")}catch(e){}
  render();window.scrollTo(0,0);
}
function savedSeja(){return S.seje.find(x=>x.id===ui.sejaId)}
function isDirty(){const s=savedSeja();return !s||JSON.stringify(strip(s))!==JSON.stringify(strip(ui.draft))}
function updateDirty(){const b=$("#savebar");if(b)b.dataset.dirty=isDirty()?"1":"0";const p=$("#prepisState");if(p)p.textContent=ui.prepis!==ui.prepisSaved?"Neshranjen prepis":(ui.prepis?"Prepis shranjen · "+NUM.format(ui.prepis.length)+" znakov":"")}

function vPosnetki(sejaId){
  const list=S.posnetki.filter(p=>p.sejaId===sejaId).sort((a,b)=>(a.ustvarjeno||"").localeCompare(b.ustvarjeno||""));
  if(!list.length)return "";
  return `<div class="list">${list.map(p=>{const up=ui.upload[p.id];const local=Rec.local.has(p.id);
    return `<div class="item" style="flex-wrap:wrap"><div class="main"><strong>${esc(p.ime)}</strong>
      <div class="small muted">${esc(fmtDur(p.trajanje||0))} · ${esc(fmtSize(p.velikost||0))} · ${p.onedriveId?"v OneDrivu":(local?"samo na tej napravi":"na drugi napravi")}${p.obnovljen?" · obnovljen":""}</div>
      ${local&&ui.audioUrl[p.id]?`<audio controls preload="none" src="${ui.audioUrl[p.id]}"></audio>`:""}
      ${up!=null?`<div class="meter" style="margin-top:6px;max-width:260px"><b style="width:${Math.round(up*100)}%"></b></div><span class="small muted">Nalagam v OneDrive ${Math.round(up*100)} %</span>`:""}</div>
      <div class="row">
        ${local&&!ui.audioUrl[p.id]?`<button class="btn ghost" data-act="pos-predvajaj" data-id="${p.id}">Predvajaj</button>`:""}
        ${local||p.onedriveId?`<button class="btn" data-act="pos-shrani" data-id="${p.id}">Shrani datoteko</button>`:""}
        ${local&&!p.onedriveId&&Sync.account&&up==null?`<button class="btn primary" data-act="pos-nalozi" data-id="${p.id}">Naloži v OneDrive</button>`:""}
        ${p.onedriveUrl?`<a class="btn ghost" href="${esc(p.onedriveUrl)}" target="_blank" rel="noopener">Odpri v OneDrivu</a>`:""}
        ${local&&p.onedriveId?`<button class="btn ghost ${ui.confirm==="pl-"+p.id?"danger armed":""}" data-act="pos-brisi-lokalno" data-id="${p.id}">${ui.confirm==="pl-"+p.id?"Potrdite":"Sprosti prostor na napravi"}</button>`:""}
        <button class="btn ghost danger ${ui.confirm==="pd-"+p.id?"armed":""}" data-act="pos-brisi" data-id="${p.id}">${ui.confirm==="pd-"+p.id?"Potrdite izbris":"Izbriši"}</button>
      </div></div>`}).join("")}</div>`;
}

function vSeja(){
  const s=ui.draft; if(!s)return vSeje(); const d=druzba(); const busy=ui.busy;
  const predloge=[...S.predloge].sort((a,b)=>(b.datum||"").localeCompare(a.datum||""));
  if(ui.izbranePredloge==null)ui.izbranePredloge=predloge.slice(0,3).map(p=>p.id);
  const clani=d.clani.map(c=>c.ime).filter(Boolean);
  const hasKey=!!LS.get("apiKey","");
  return `
  <div class="row" style="justify-content:space-between"><button class="btn ghost" data-act="nazaj">← Vse seje</button>
    <button class="btn danger ${ui.confirm==="seja"?"armed":""}" data-act="brisi-sejo">${ui.confirm==="seja"?"Kliknite še enkrat za izbris seje":"Izbriši sejo"}</button></div>
  <section class="panel">
    <div class="step"><span class="n">1</span><div><h2>${esc(s.stevilka)}. ${s.vrsta==="korespondencna"?"korespondenčna":"redna"} seja</h2><p class="small muted">Podatki o seji in dnevni red</p></div></div>
    <div class="fields">
      <label class="fld">Številka seje<input type="text" id="f-stevilka" data-f="stevilka" value="${esc(s.stevilka)}"></label>
      <label class="fld">Datum<input type="date" id="f-datum" data-f="datum" value="${esc(s.datum)}"></label>
      <label class="fld">Ura<input type="time" id="f-ura" data-f="ura" value="${esc(s.ura)}"></label>
      <label class="fld">Vrsta<select id="f-vrsta" data-f="vrsta"><option value="redna" ${s.vrsta!=="korespondencna"?"selected":""}>Redna</option><option value="korespondencna" ${s.vrsta==="korespondencna"?"selected":""}>Korespondenčna</option></select></label>
      <label class="fld">Status<select id="f-status" data-f="status">${Object.entries(SEJA_ST).map(([k,[t]])=>`<option value="${k}" ${s.status===k?"selected":""}>${t}</option>`).join("")}</select></label>
    </div>
    <label class="fld">Kraj<input type="text" id="f-kraj" data-f="kraj" value="${esc(s.kraj)}" placeholder="npr. sejna soba na sedežu družbe"></label>
    <div class="fld"><span>Prisotni člani NS</span>
      ${clani.length?`<div class="checks">${clani.map((c,i)=>`<label><input type="checkbox" id="pris-${i}" data-prisoten="${esc(c)}" ${(s.prisotni||[]).includes(c)?"checked":""}>${esc(c)}</label>`).join("")}</div>`:`<span class="small">Imena članov vpišite v <button class="btn ghost small" data-tab="nastavitve">Nastavitvah</button>.</span>`}</div>
    <label class="fld">Drugi prisotni (direktor, vabljeni, zapisnikar)<input type="text" id="f-drugi" data-f="drugi" value="${esc(s.drugi)}"></label>
    <div><h3 style="margin-bottom:4px">Dnevni red</h3>
      ${(s.tocke||[]).map((t,i)=>`<div class="tocka"><span class="n">${i+1}.</span><div class="body">
        <input type="text" id="t-naslov-${i}" data-t="naslov" data-i="${i}" value="${esc(t.naslov)}" placeholder="Naslov točke" aria-label="Naslov ${i+1}. točke">
        <input type="text" id="t-gradivo-${i}" data-t="gradivo" data-i="${i}" value="${esc(t.gradivo)}" placeholder="Gradivo (npr. Poročilo o poslovanju jan–sep 2026)" aria-label="Gradivo ${i+1}. točke">
        ${vPriloge(t,i)}
        <textarea id="t-predlog-${i}" data-t="predlog" data-i="${i}" rows="2" placeholder="Predlog sklepa" aria-label="Predlog sklepa ${i+1}. točke">${esc(t.predlog)}</textarea></div>
        <div class="tools"><button class="btn ghost" data-act="tocka-gor" data-id="${i}" ${i===0?"disabled":""} aria-label="Premakni gor">↑</button><button class="btn ghost" data-act="tocka-dol" data-id="${i}" ${i===s.tocke.length-1?"disabled":""} aria-label="Premakni dol">↓</button><button class="btn ghost" data-act="tocka-brisi" data-id="${i}" aria-label="Odstrani točko">✕</button></div></div>`).join("")}
      <button class="btn" data-act="tocka-dodaj" style="margin-top:10px">Dodaj točko</button></div>
  </section>

  <section class="panel">
    <div class="step"><span class="n">2</span><div><h2>Vabilo z gradivom</h2><p class="small muted">Vabilo se sestavi iz podatkov zgoraj. Besedilo lahko uredite in ga prenesete kot Word.</p></div></div>
    <div class="row"><button class="btn" data-act="vabilo-sestavi">${s.vabilo?"Sestavi znova iz dnevnega reda":"Sestavi vabilo"}</button><button class="btn primary" data-act="paket">Paket gradiva (Word)</button>
      ${s.vabilo?`<button class="btn" data-act="vabilo-word">Prenesi Word</button><button class="btn ghost" data-act="kopiraj" data-id="f-vabilo">Kopiraj besedilo</button>`:""}</div>
    ${s.vabilo?`<textarea class="doc" id="f-vabilo" data-f="vabilo" style="min-height:360px">${esc(s.vabilo)}</textarea>`:""}
    <p class="small muted">Paket gradiva združi v en Wordov dokument vabilo, osnutek zapisnika prejšnje seje, pregled realizacije sklepov, povzetek zadnje analize poslovanja in vprašanja za direktorja. Gradivo (poročila, izkazi) pripnete pri posamezni točki dnevnega reda; shrani se v OneDrive in ga lahko priložite e-pošti.</p>
    ${vEposta()}
  </section>

  <section class="panel">
    <div class="step"><span class="n">3</span><div><h2>Snemanje seje</h2><p class="small muted">Telefon ali računalnik položite na sredino mize.</p></div></div>
    ${vIzbrisBanner(s)}
    <div id="recBox">${Rec.html()}</div>
    ${vPosnetki(s.id)}
    <details class="small"><summary style="cursor:pointer;font-weight:600">Brez Sonioxa: kako dobim prepis posnetka v Wordu</summary>
      <ol style="margin:8px 0 0;padding-left:20px;display:flex;flex-direction:column;gap:4px;max-width:75ch">
        <li>Posnetek naložite v OneDrive (gumb zgoraj). Na računalniku je v mapi <strong>OneDrive → Aplikacije → Nadzorni svet → Posnetki</strong>.</li>
        <li>Na office.com odprite nov Wordov dokument, kliknite <strong>Narekuj → Prepis → Naloži zvok</strong> in izberite posnetek.</li>
        <li>Ko je prepis gotov, izberite <strong>Dodaj v dokument → S pogovorniki in časovnimi žigi</strong>, dokument shranite kot .docx in ga naložite spodaj.</li>
      </ol></details>
  </section>

  <section class="panel">
    <div class="step"><span class="n">4</span><div><h2>Prepis seje</h2><p class="small muted">Prepis je vir za zapisnik.</p></div></div>
    <div class="row"><label class="btn" for="prepisFile">Naloži prepis (.docx, .txt)</label><input type="file" id="prepisFile" accept=".docx,.txt,.vtt,.srt,.md" hidden>
      <button class="btn primary" data-act="prepis-shrani" ${ui.prepis!==ui.prepisSaved?"":"disabled"}>Shrani prepis</button><span class="small muted" id="prepisState"></span></div>
    <textarea id="prepis" rows="10" placeholder="Prilepite prepis seje …">${esc(ui.prepis||"")}</textarea>
  </section>

  <section class="panel">
    <div class="step"><span class="n">5</span><div><h2>Zapisnik</h2><p class="small muted">Claude pripravi osnutek iz prepisa in dnevnega reda, v strukturi in slogu izbranih preteklih zapisnikov. Nejasna mesta označi z [PREVERI].</p></div></div>
    <details class="small"><summary style="cursor:pointer;font-weight:600">Moja pravila za zapisnik${d.pravila?` (${d.pravila.split(/\n+/).filter(Boolean).length})`:""}</summary>
      <div style="display:flex;flex-direction:column;gap:8px;margin-top:8px"><textarea id="seja-pravila" rows="4" placeholder="Vsako pravilo v svojo vrstico, npr. »Sklepe označi kot Sklep št. 12/3.«">${esc(d.pravila)}</textarea>
      <div class="row"><button class="btn" data-act="pravila-shrani">Shrani pravila</button><span class="muted">Veljajo za vse zapisnike te družbe.</span></div></div></details>
    ${ui.manual&&ui.manual.kind==="zapisnik"?manualBox():""}
    <div class="fld"><span>Predloge (pretekli zapisniki)</span>
      ${predloge.length?`<div class="checks">${predloge.map(p=>`<label><input type="checkbox" id="pr-${p.id}" data-predloga="${p.id}" ${ui.izbranePredloge.includes(p.id)?"checked":""}>${esc(p.naziv)}</label>`).join("")}</div>`
      :`<span class="small">Ni naloženih preteklih zapisnikov. Brez njih bo osnutek v splošni obliki. <button class="btn ghost small" data-tab="predloge">Naloži pretekle zapisnike</button></span>`}</div>
    <p class="small muted">Osnutek upošteva: vabilo${(s.vabilo||"").trim()?"":" (sestavljeno iz dnevnega reda)"} · ${vseP(s).length?`pripeto gradivo (${vseP(s).length} ${vseP(s).length===1?"datoteka":vseP(s).length<5?"datoteke":"datotek"})`:"brez pripetega gradiva"} · ${(ui.izbranePredloge||[]).length} ${(ui.izbranePredloge||[]).length===1?"pretekli zapisnik":"preteklih zapisnikov"} · ${(ui.prepis||"").trim()?`prepis (${NUM.format((ui.prepis||"").trim().length)} znakov)`:"<strong>prepis manjka</strong>"}${(ui.prepis||"").trim().length>160000?" – <strong>prepis je predolg, upoštevanih bo prvih 160.000 znakov</strong>":""}</p>
    <div class="row">
      ${isLocked(s)?`<span class="chip good">Zapisnik potrjen · zaklenjen</span><button class="btn ghost ${ui.confirm==="odk"?"danger armed":""}" data-act="zapisnik-odkleni">${ui.confirm==="odk"?"Potrdite odklep":"Odkleni za popravek"}</button>`
      :`<button class="btn primary ${busy.zapisnik?"busy":""}" data-act="zapisnik-pripravi" ${busy.zapisnik?"disabled":""}>${busy.zapisnik?"Pišem osnutek ":s.zapisnik?"Pripravi nov osnutek":"Pripravi osnutek zapisnika"}</button>`}
      ${busy.zapisnik?`<button class="btn" data-act="zapisnik-ustavi">Ustavi</button>`:""}
      ${s.zapisnik&&!busy.zapisnik?`<button class="btn" data-act="zapisnik-word">Prenesi Word</button><button class="btn ghost" data-act="kopiraj" data-id="f-zapisnik">Kopiraj</button><button class="btn ghost" data-act="zapisnik-predloga">Shrani kot predlogo</button>`:""}</div>
    ${s.zapisnik||busy.zapisnik?`<textarea class="doc" id="f-zapisnik" data-f="zapisnik" ${busy.zapisnik||isLocked(s)?"readonly":""}>${esc(s.zapisnik)}</textarea>`:""}
    ${s.zapisnik&&!busy.zapisnik?`<div class="panel" style="background:var(--sunk);border:0">
      <div class="panel-head"><h3>Sklepi v evidenco</h3><button class="btn ${busy.izlusci?"busy":""}" data-act="sklepi-izlusci" ${busy.izlusci?"disabled":""}>${busy.izlusci?"Iščem sklepe ":"Izlušči sklepe iz zapisnika"}</button></div>
      ${ui.manual&&ui.manual.kind==="sklepi"?manualBox():""}
      ${ui.izlusceni?(ui.izlusceni.length?`<div class="list">${ui.izlusceni.map((k,i)=>`<label class="item" style="cursor:pointer"><input type="checkbox" id="izl-${i}" data-izl="${i}" ${k.sel?"checked":""} style="margin-top:4px">
          <span class="main"><span class="small muted num">${esc(k.oznaka)}</span><span style="display:block">${esc(k.besedilo)}</span><span class="small muted">${k.zadolzen?"Zadolžen: "+esc(k.zadolzen)+" · ":""}${k.rok?"Rok: "+esc(fmtDate(k.rok)):"Brez roka"}</span></span></label>`).join("")}</div>
          <div class="row"><button class="btn primary" data-act="sklepi-dodaj">Dodaj izbrane v evidenco</button><button class="btn ghost" data-act="izl-preklici">Prekliči</button></div>`
        :`<p class="small muted">V zapisniku ni najdenih sprejetih sklepov.</p>`)
      :`<p class="small muted">Sprejeti sklepi se prenesejo v zavihek Sklepi, kjer spremljate rok in realizacijo.</p>`}</div>`:""}
  </section>
  <div class="savebar" id="savebar" data-dirty="0"><span class="small"><span class="dirtymsg" style="color:var(--warn);font-weight:600">Neshranjene spremembe seje</span><span class="cleanmsg muted">Vse spremembe so shranjene</span></span>
    <div class="row"><button class="btn ghost" data-act="seja-zavrzi">Zavrzi</button><button class="btn primary" data-act="seja-shrani">Shrani sejo</button></div></div>`;
}

function sestaviVabilo(){
  const s=ui.draft,d=druzba(); const clani=d.clani.filter(c=>c.ime);
  const L=[];
  L.push(d.naziv); if(d.naslov)L.push(d.naslov); L.push("NADZORNI SVET","");
  L.push(`Ljubljana, ${fmtDate(today())}`,"");
  L.push("Članom nadzornega sveta:"); clani.forEach(c=>L.push(`– ${c.ime}, ${c.funkcija}`));
  if(d.direktor)L.push("",`V vednost: ${d.direktor}, direktor`); L.push("");
  const vrsta=s.vrsta==="korespondencna"?"KORESPONDENČNO":"REDNO";
  L.push(`VABILO NA ${s.stevilka}. ${vrsta} SEJO NADZORNEGA SVETA`,"");
  if(s.vrsta==="korespondencna")L.push(`Sklicujem ${s.stevilka}. korespondenčno sejo nadzornega sveta družbe ${d.naziv}. Glasovanje poteka do ${fmtDateLong(s.datum)}${s.ura?", do "+s.ura+" ure":""}.`);
  else L.push(`Sklicujem ${s.stevilka}. sejo nadzornega sveta družbe ${d.naziv}, ki bo v ${fmtDateLong(s.datum)}${s.ura?", ob "+s.ura+" uri":""}${s.kraj?", "+s.kraj:""}.`);
  L.push("","Predlagam naslednji","","DNEVNI RED:","");
  (s.tocke||[]).forEach((t,i)=>{L.push(`${i+1}. ${t.naslov}`);if(t.gradivo)L.push(`   Gradivo: ${t.gradivo}`);if((t.priloge||[]).length)L.push(`   Priloge: ${t.priloge.map(p=>p.ime).join(", ")}`);if(t.predlog)L.push(`   Predlog sklepa: ${t.predlog}`);L.push("")});
  L.push("Gradivo k posameznim točkam dnevnega reda je priloženo temu vabilu.");
  if(s.vrsta!=="korespondencna")L.push("Seja se bo zvočno snemala za potrebe priprave zapisnika. Prosim, da morebitno odsotnost pravočasno sporočite.");
  L.push("","Lep pozdrav,","",predsednica(),"predsednica nadzornega sveta","","Priloge: gradivo po točkah dnevnega reda");
  return L.join("\n");
}

/* ---------- SPROTNI PREPIS (Soniox) ----------
   Med snemanjem se zvok sproti pošilja v Soniox (16 kHz PCM), prepis z oznakami govorcev se izpisuje v korak 4.
   Ključ je shranjen samo na tej napravi (Nastavitve → Soniox). */
const sxUrl=()=>LS.get("sonioxRegion","us")==="eu"?"wss://stt-rt.eu.soniox.com/transcribe-websocket":"wss://stt-rt.soniox.com/transcribe-websocket";
const Live={on:false,ws:null,ac:null,src:null,proc:null,sejaId:null,base:"",fin:"",nonfin:"",lastSpk:null,legacy:false,opened:false,stopping:false,
  fatal:false,dead:false,err:"",retries:0,kaT:0,saveT:0,reT:0,done:null,
  key(){return LS.get("sonioxKey","")},
  enabled(){return !!this.key()&&LS.get("sonioxOn",true)!==false},
  text(){const f=this.fin.trim();return (this.base&&f?this.base+"\n\n":this.base)+f},
  config(){const c={model:LS.get("sonioxModel","stt-rt-v6"),audio_format:"pcm_s16le",sample_rate:16000,num_channels:1,language_hints:["sl"],enable_speaker_diarization:true};
    if(this.legacy)c.api_key=this.key();return c},
  open(){return this.legacy?new WebSocket(sxUrl()):new WebSocket(sxUrl(),["soniox-api-key",this.key()])},
  start(stream,sejaId){
    Object.assign(this,{on:true,sejaId,fin:"",nonfin:"",lastSpk:null,err:"",retries:0,stopping:false,fatal:false,dead:false,legacy:LS.get("sonioxLegacy",false)});
    const prev=(ui.sejaId===sejaId?(ui.prepis||""):((S.prepisi[sejaId]||{}).besedilo||"")).trim();
    this.base=prev?prev+"\n\n[nadaljevanje snemanja ob "+fmtTime(Date.now())+"]":"";
    const AC=window.AudioContext||window.webkitAudioContext;
    this.ac=new AC();this.src=this.ac.createMediaStreamSource(stream);this.proc=this.ac.createScriptProcessor(4096,1,1);
    const ratio=this.ac.sampleRate/16000;
    this.proc.onaudioprocess=e=>{
      if(!this.ws||this.ws.readyState!==1||!this.opened||Rec.paused)return;
      const inp=e.inputBuffer.getChannelData(0),n=Math.floor(inp.length/ratio),out=new Int16Array(n);
      for(let i=0;i<n;i++){const a=Math.floor(i*ratio),b=Math.max(a+1,Math.min(inp.length,Math.floor((i+1)*ratio)));let s=0;for(let j=a;j<b;j++)s+=inp[j];
        const v=Math.max(-1,Math.min(1,s/(b-a)));out[i]=v<0?v*0x8000:v*0x7fff}
      try{this.ws.send(out.buffer)}catch(err){}
    };
    const mute=this.ac.createGain();mute.gain.value=0;this.src.connect(this.proc);this.proc.connect(mute);mute.connect(this.ac.destination);
    if(this.ac.state==="suspended")this.ac.resume().catch(()=>{});
    this.connect();
    this.kaT=setInterval(()=>{if(this.ws&&this.ws.readyState===1&&this.opened&&Rec.paused)try{this.ws.send(JSON.stringify({type:"keepalive"}))}catch(e){}},8000);
    this.saveT=setInterval(()=>this.save(),20000);
  },
  connect(){
    this.opened=false;this.fatal=false;let ws;
    try{ws=this.open()}catch(e){if(!this.legacy){this.legacy=true;return this.connect()}return this.fail("Povezava s Sonioxom ni mogoča.")}
    this.ws=ws;
    ws.onopen=()=>{try{ws.send(JSON.stringify(this.config()))}catch(e){}this.opened=true;this.err="";this.paint()};
    ws.onmessage=ev=>{let r;try{r=JSON.parse(ev.data)}catch(e){return}
      if(r.error_code||r.error_message){this.err=String(r.error_message||r.error_code);this.fatal=/^40[0-3]$/.test(String(r.error_code))||/key|auth|unauthori|forbidden|balance|credit|quota/i.test(this.err);return}
      if(Array.isArray(r.tokens)){let nf="";for(const t of r.tokens){if(!t||typeof t.text!=="string"||/^<(end|fin)>$/.test(t.text))continue;if(t.is_final)this.add(t);else nf+=t.text}this.nonfin=nf;this.paint()}
      if(r.finished&&this.done)this.done();
    };
    ws.onclose=()=>{
      const wasOpen=this.opened;this.opened=false;if(this.ws!==ws)return;this.ws=null;
      if(this.stopping){this.done&&this.done();return}
      if(!this.on)return;
      if(!wasOpen&&!this.legacy&&!this.err){this.legacy=true;return this.connect()} // brskalnik/strežnik ni sprejel ključa v protokolu – pošljemo ga v prvem sporočilu
      if(this.fatal)return this.fail("Soniox je zavrnil prepis ("+this.err+"). Preverite ključ in dobroimetje v Nastavitvah. Snemanje teče naprej.");
      if(this.retries++<30){this.err="Povezava s Sonioxom je prekinjena – ponovno povezujem …";this.fin=this.fin.replace(/\s+$/,"")+"\n\n[prekinitev prepisa ob "+fmtTime(Date.now())+"]";this.lastSpk=null;this.paint();
        this.reT=setTimeout(()=>{if(this.on&&!this.stopping)this.connect()},Math.min(15000,1500*this.retries));}
      else this.fail("Povezave s Sonioxom ni mogoče vzpostaviti. Snemanje teče naprej; prepis lahko naredite kasneje iz posnetka.");
    };
    ws.onerror=()=>{};
  },
  add(t){
    let tx=t.text;const sp=t.speaker!=null&&t.speaker!==""?String(t.speaker):null;
    if(sp!==null&&sp!==this.lastSpk){this.fin=this.fin.replace(/\s+$/,"")+(this.fin?"\n\n":"")+"Govorec "+sp+": ";this.lastSpk=sp;tx=tx.replace(/^\s+/,"")}
    this.fin+=tx;
  },
  state(){
    if(this.dead)return `<span style="color:var(--bad)">${esc(this.err)}</span>`;
    if(this.err)return `<span style="color:var(--warn)">${esc(this.err)}</span>`;
    if(!this.opened)return "Povezujem s Sonioxom …";
    return Rec.paused?"Sprotni prepis: premor":"Sprotni prepis teče (Soniox)";
  },
  paint(){
    const s=$("#liveState");if(s)s.innerHTML=this.state();
    const b=$("#liveTxt");if(b){const f=this.fin.trim();const tail=f.length>1600?"…"+f.slice(-1600):f;
      b.innerHTML=(tail?esc(tail):`<span class="muted">Besedilo se bo izpisovalo, ko bo kdo spregovoril …</span>`)+(this.nonfin?`<span class="muted">${esc(this.nonfin)}</span>`:"");b.scrollTop=b.scrollHeight}
    if(ui.sejaId===this.sejaId){ui.prepis=this.text();const ta=$("#prepis");if(ta){ta.readOnly=true;if(document.activeElement!==ta)ta.value=ui.prepis}updateDirty()}
  },
  save(){
    if(!this.sejaId)return;const t=this.text();if(!t.trim())return;
    if(((S.prepisi[this.sejaId]||{}).besedilo||"")===t)return;
    write("prepisi/"+this.sejaId,{besedilo:t,posodobljeno:new Date().toISOString(),vir:"soniox"});
    if(ui.sejaId===this.sejaId){ui.prepis=t;ui.prepisSaved=t;updateDirty()}
  },
  fail(msg){this.err=msg;this.dead=true;toast(msg,9000);this.paint()},
  async stop(){
    if(!this.on)return;this.stopping=true;
    clearInterval(this.kaT);clearInterval(this.saveT);clearTimeout(this.reT);
    try{this.proc&&this.proc.disconnect();this.src&&this.src.disconnect()}catch(e){}
    const ws=this.ws;
    if(ws&&ws.readyState===1&&this.opened){await new Promise(res=>{this.done=res;try{ws.send("")}catch(e){res()}setTimeout(res,8000)})}
    try{ws&&ws.close()}catch(e){}
    try{this.ac&&this.ac.close()}catch(e){}
    if(this.legacy)LS.set("sonioxLegacy",true);
    this.nonfin="";this.save();
    const n=this.fin.trim().length;
    this.on=false;this.ws=null;this.done=null;this.ac=null;this.src=null;this.proc=null;
    if(n)toast("Prepis je shranjen v korak 4 ("+NUM.format(n)+" znakov).",5000);
  },
  test(){ // kratek preizkus ključa: odpre sejo, pošlje pol sekunde tišine in jo zaključi
    return new Promise((res,rej)=>{
      const key=this.key();if(!key)return rej(new Error("Vpišite ključ."));
      let settled=false,legacy=LS.get("sonioxLegacy",false);
      const go=()=>{let opened=false,err="";const ws=legacy?new WebSocket(sxUrl()):new WebSocket(sxUrl(),["soniox-api-key",key]);
        const fin=(ok,m)=>{if(settled)return;settled=true;try{ws.close()}catch(e){}ok?res():rej(new Error(m))};
        ws.onopen=()=>{opened=true;const c={model:LS.get("sonioxModel","stt-rt-v6"),audio_format:"pcm_s16le",sample_rate:16000,num_channels:1,language_hints:["sl"]};if(legacy)c.api_key=key;
          ws.send(JSON.stringify(c));ws.send(new Int16Array(8000).buffer);ws.send("")};
        ws.onmessage=ev=>{let r={};try{r=JSON.parse(ev.data)}catch(e){}if(r.error_code||r.error_message){err=String(r.error_message||r.error_code);fin(false,err)}else if(r.finished)fin(true)};
        ws.onclose=()=>{if(settled)return;if(!opened&&!legacy){legacy=true;LS.set("sonioxLegacy",true);go();return}fin(false,err||"Povezava ni uspela.")};
        setTimeout(()=>fin(false,"Soniox se ni odzval."),15000)};
      go();
    });
  }
};

/* ---------- SNEMANJE ---------- */
const Rec={active:false,paused:false,mr:null,stream:null,id:null,sejaId:null,n:0,mime:"",t0:0,acc:0,raf:0,an:null,ac:null,wake:null,local:new Set(),level:0,
  supported(){return !!(navigator.mediaDevices&&navigator.mediaDevices.getUserMedia&&window.MediaRecorder)},
  elapsed(){return this.acc+(this.active&&!this.paused?Date.now()-this.t0:0)},
  html(){
    if(!this.supported())return `<div class="note warn">Ta brskalnik ne podpira snemanja. Uporabite Safari na iPhonu ali Edge/Chrome na računalniku.</div>`;
    if(this.active&&this.sejaId!==ui.sejaId)return `<div class="note warn">Snemanje teče pri drugi seji.</div>`;
    if(!this.active)return `<div class="rec"><div class="row"><button class="btn rec-btn" data-act="rec-start">● Začni snemanje</button></div>
      ${Live.enabled()?`<p class="small"><span class="chip good">Sprotni prepis vklopljen</span> Med snemanjem Soniox sproti piše prepis z oznakami govorcev v korak 4; ko ustavite, je prepis že shranjen.</p>`
        :`<p class="small muted">Sprotni prepis ni vklopljen. Če v <button class="btn ghost small" data-tab="nastavitve">Nastavitvah</button> vpišete ključ Soniox, se bo prepis pisal sam med snemanjem.</p>`}
      <p class="small muted">Med snemanjem ne zaklepajte telefona in ne preklapljajte v druge aplikacije, ker se snemanje ustavi. Zaslon ostane prižgan sam. Posnetek se sproti shranjuje na napravo, zato se ob prekinitvi ohrani vse do tistega trenutka.</p></div>`;
    return `<div class="rec ${this.paused?"":"live"}"><div class="row" style="gap:14px">${this.paused?`<span class="chip warn">Premor</span>`:`<span class="recdot" aria-hidden="true"></span>`}<span class="time" id="recTime">${fmtDur(this.elapsed())}</span></div>
      <div class="level" aria-hidden="true"><b id="recLevel"></b></div>
      <div class="row">${this.paused?`<button class="btn" data-act="rec-resume">Nadaljuj</button>`:`<button class="btn" data-act="rec-pause">Premor</button>`}<button class="btn primary" data-act="rec-stop">Ustavi in shrani</button></div>
      ${Live.on?`<div class="livebox"><div class="small" id="liveState">${Live.state()}</div><div class="livetxt" id="liveTxt" aria-live="polite"></div></div>`:""}</div>`;
  },
  paint(){const b=$("#recBox");if(b&&ui.tab==="seje"){b.innerHTML=this.html();if(Live.on)Live.paint()}},
  async start(){
    if(this.active)return;
    try{this.stream=await navigator.mediaDevices.getUserMedia({audio:{echoCancellation:true,noiseSuppression:true,autoGainControl:true}})}
    catch(e){toast(e&&e.name==="NotAllowedError"?"Dostop do mikrofona je zavrnjen. Dovolite ga v nastavitvah brskalnika (na iPhonu: Nastavitve → Safari → Mikrofon).":"Mikrofona ni mogoče vklopiti: "+(e.message||e),7000);return}
    const cands=["audio/mp4","audio/webm;codecs=opus","audio/webm"];this.mime=cands.find(m=>MediaRecorder.isTypeSupported&&MediaRecorder.isTypeSupported(m))||"";
    try{this.mr=new MediaRecorder(this.stream,this.mime?{mimeType:this.mime,audioBitsPerSecond:64000}:{})}catch(e){this.mr=new MediaRecorder(this.stream)}
    this.mime=this.mr.mimeType||this.mime||"audio/mp4";
    this.id=uid();this.sejaId=ui.sejaId;this.n=0;this.acc=0;this.t0=Date.now();this.active=true;this.paused=false;
    await IDB.set("kv","recActive",{id:this.id,sejaId:this.sejaId,mime:this.mime,started:Date.now()});
    this.pend=[];this.mr.ondataavailable=ev=>{if(!ev.data||!ev.data.size)return;const k=this.id+":"+String(this.n++).padStart(6,"0");this.pend.push(ev.data.arrayBuffer().then(buf=>IDB.set("chunks",k,buf)).catch(()=>{}))};
    this.mr.onstop=()=>this.finish();
    this.stream.getAudioTracks().forEach(t=>t.onended=()=>{if(this.active){toast("Snemanje se je ustavilo (mikrofon ni več na voljo). Posnetek do tega trenutka je shranjen.",7000);this.stop()}});
    this.mr.start(5000);
    if(Live.enabled()){try{Live.start(this.stream,this.sejaId)}catch(e){toast("Sprotni prepis se ni zagnal: "+(e.message||e),7000)}}
    try{this.ac=new (window.AudioContext||window.webkitAudioContext)();const src=this.ac.createMediaStreamSource(this.stream);this.an=this.ac.createAnalyser();this.an.fftSize=512;src.connect(this.an);this.meter()}catch(e){}
    this.lock();this.paint();
  },
  meter(){const a=new Uint8Array(this.an.fftSize);const tick=()=>{if(!this.active)return;this.an.getByteTimeDomainData(a);let m=0;for(const v of a)m=Math.max(m,Math.abs(v-128));
    const l=$("#recLevel");if(l)l.style.width=Math.min(100,m/128*220)+"%";const t=$("#recTime");if(t)t.textContent=fmtDur(this.elapsed());this.raf=requestAnimationFrame(tick)};tick()},
  async lock(){try{if(navigator.wakeLock)this.wake=await navigator.wakeLock.request("screen")}catch(e){}},
  pause(){if(!this.mr||this.paused)return;this.mr.pause();this.acc+=Date.now()-this.t0;this.paused=true;this.paint()},
  resume(){if(!this.mr||!this.paused)return;this.mr.resume();this.t0=Date.now();this.paused=false;this.paint()},
  stop(){if(!this.active||!this.mr)return;if(!this.paused)this.acc+=Date.now()-this.t0;this.paused=true;try{this.mr.stop()}catch(e){this.finish()}},
  async finish(){
    const id=this.id,sejaId=this.sejaId,mime=this.mime,dur=this.acc;
    if(Live.on)await Live.stop().catch(()=>{});
    this.active=false;cancelAnimationFrame(this.raf);try{this.stream.getTracks().forEach(t=>t.stop())}catch(e){}try{this.ac&&this.ac.close()}catch(e){}try{this.wake&&this.wake.release()}catch(e){}
    this.mr=null;this.stream=null;
    await new Promise(r=>setTimeout(r,300)); await Promise.all(this.pend||[]); // počakaj zadnji kos
    await assembleRecording({id,sejaId,mime,dur});
    ui.pending=false;render();
  }
};
const extFor=m=>/mp4|m4a|aac/.test(m)?"m4a":/webm/.test(m)?"webm":/ogg/.test(m)?"ogg":"m4a";
async function assembleRecording({id,sejaId,mime,dur,obnovljen}){
  const keys=(await IDB.keys("chunks")).filter(k=>String(k).startsWith(id+":")).sort();
  if(!keys.length){await IDB.del("kv","recActive");toast("Posnetek je prazen.");return}
  const parts=[];for(const k of keys)parts.push(await IDB.get("chunks",k));
  const blob=new Blob(parts,{type:mime.split(";")[0]});
  await IDB.set("blobs",id,blob);
  await IDB.delPrefix("chunks",id+":");await IDB.del("kv","recActive");
  Rec.local.add(id);
  const s=S.seje.find(x=>x.id===sejaId);
  const ime=`Seja ${s?s.stevilka:"NS"} – ${s?fmtDate(s.datum):fmtDate(today())} – ${new Date().toLocaleTimeString("sl-SI",{hour:"2-digit",minute:"2-digit"})}.${extFor(mime)}`.replace(/[\/:]/g,".").replace(" . ","-");
  if(!dur){dur=await new Promise(res=>{try{const a=new Audio();a.preload="metadata";a.onloadedmetadata=()=>res(isFinite(a.duration)?a.duration*1000:0);a.onerror=()=>res(0);a.src=URL.createObjectURL(blob)}catch(e){res(0)}})}
  write("posnetki/"+id,{sejaId,ime,mime,trajanje:dur,velikost:blob.size,ustvarjeno:new Date().toISOString(),obnovljen:!!obnovljen});
  toast(obnovljen?"Nedokončan posnetek je obnovljen in shranjen.":"Posnetek je shranjen na napravo ("+fmtSize(blob.size)+").",5000);
  if(Sync.account&&navigator.onLine)uploadRec(id);
}
async function uploadRec(id){
  const p=S.posnetki.find(x=>x.id===id);const blob=await IDB.get("blobs",id);if(!p||!blob)return;
  ui.upload[id]=0;rr();
  try{const safe=p.ime.replace(/[\\/:*?"<>|#%]+/g,"-");
    const dn=(druzba().naziv||"Druzba").replace(/[\\/:*?"<>|#%]+/g,"-").trim();const item=await Sync.uploadLarge("Posnetki/"+dn+"/"+safe,blob,f=>{ui.upload[id]=f;if(ui.tab==="seje"&&!Rec.active&&!isField(document.activeElement))render()});
    delete ui.upload[id];write("posnetki/"+id,{...strip(p),onedriveId:item.id,onedriveUrl:item.webUrl});toast("Posnetek je v OneDrivu.");
  }catch(e){delete ui.upload[id];rr();toast(e&&e.code==="expired"?"Prijava v OneDrive je potekla – prijavite se znova.":"Nalaganje ni uspelo: "+(e.message||e),6000)}
}
async function recoverRecording(){
  try{const a=await IDB.get("kv","recActive");if(a)await assembleRecording({...a,dur:0,obnovljen:true})}catch(e){}
  try{const ks=await IDB.keys("blobs");ks.forEach(k=>Rec.local.add(k))}catch(e){}
}

/* ---------- Claude: zapisnik in sklepi ---------- */
let zapisnikCtl=null;
async function pripraviZapisnik(){
  const s=ui.draft,d=druzba(); const prepis=(ui.prepis||"").trim();
  if(!prepis){toast("Najprej naložite ali prilepite prepis seje (korak 4).");return}
  const pred=S.predloge.filter(p=>ui.izbranePredloge.includes(p.id));
  const predTxt=pred.map((p,i)=>`<predloga st="${i+1}" naziv="${p.naziv}">\n${String(p.besedilo||"").slice(0,24000)}\n</predloga>`).join("\n\n");
  const vabilo=(s.vabilo||"").trim()||sestaviVabilo();
  let grad={besedilo:"",stevilo:0,napake:[]};const nPril=vseP(s).length;
  if(nPril){
    if(!Sync.account)toast("Pripetega gradiva ni mogoče prebrati brez prijave v OneDrive – osnutek bo brez njega.",7000);
    else{ui.busy.zapisnik=true;render();toast(`Berem pripeto gradivo (${nPril} ${nPril===1?"datoteka":nPril<5?"datoteke":"datotek"}) …`,8000);
      try{grad=await gradivoZaZapisnik(s)}finally{ui.busy.zapisnik=false}
      if(grad.napake.length)toast("Nekaterih datotek ni bilo mogoče prebrati: "+grad.napake.join(", "),8000)}
  }
  const prompt=`Si izkušen tajnik nadzornega sveta slovenske družbe. Pripravi OSNUTEK ZAPISNIKA ${s.stevilka}. ${s.vrsta==="korespondencna"?"korespondenčne":"redne"} seje nadzornega sveta družbe ${d.naziv||"[PREVERI: naziv družbe]"}.

Pravila:
- ${pred.length?"Natančno posnemaj strukturo, oblikovanje glave, ustaljene formulacije, način oštevilčenja sklepov in zaključek iz priloženih preteklih zapisnikov (predlog). Iz predlog ne prepisuj vsebine, ki ne velja za to sejo.":"Uporabi običajno strukturo zapisnika seje nadzornega sveta d.o.o.: glava, prisotni, ugotovitev sklepčnosti, potrditev dnevnega reda, obravnava po točkah s povzetkom razprave in sklepi, zaključek, podpisa (zapisnikar, predsednica)."}
- V prepisu so govorci lahko označeni kot »Govorec 1«, »Govorec 2« … Kdo je kdo, ugotovi iz vsebine (nagovori, predstavitve, vloga v razpravi); kjer ni jasno, zapiši [PREVERI: govorec].
- Potek razprave, predloge razpravljavcev, sprejete sklepe in izide glasovanja povzemi izključno iz prepisa. Razpravo povzemi jedrnato in stvarno, v tretji osebi, brez dobesednih navedb, razen kjer je pomembno.
- Vabilo uporabi za dnevni red, vrstni red točk, seznam gradiva po točkah in predloge sklepov. Če se sprejeti sklep razlikuje od predloga v vabilu, zapiši sklep tako, kot je bil sprejet na seji.
- Gradivo k točkam uporabi za točne podatke, ki jih zapisnik potrebuje (zneski, odstotki, datumi, variante, nazivi dokumentov). Gradiva ne povzemaj obširno; pod točko ga navedi in povzemi le bistveno, kar je bilo obravnavano.
- Sklepe zapiši natančno, kot so bili sprejeti, vsakega z izidom glasovanja (npr. "Sklep je bil sprejet soglasno." ali s številom glasov ZA/PROTI), oštevilči jih tako kot v predlogah.
- Nič si ne izmišljuj. Kjer prepis ni jasen (ime, številka, izid glasovanja, rok), zapiši [PREVERI: kaj je treba preveriti].
${d.pravila?"- Upoštevaj tudi ta pravila predsednice NS (imajo prednost pred predlogami):\n"+d.pravila.split(/\n+/).filter(Boolean).map(x=>"  • "+x.trim()).join("\n")+"\n":""}- Piši v knjižni slovenščini. Vrni samo besedilo zapisnika kot navadno besedilo, brez markdown oznak (brez #, ** ali tabel).
- Zapisnik se začne neposredno z glavo družbe (naziv, Nadzorni svet, naslov), nato »ZAPISNIK« in naslov seje. Ne dodajaj nobenega naslova ali opombe, kot je »OSNUTEK«, ne pred zapisnik ne za njim.
- ${pred.length?"Naslove točk piši v enaki obliki kot v predlogah (npr. »Ad 1 Pregled in potrditev zapisnika 8. redne seje NS«), z veliko začetnico, ne z VELIKIMI ČRKAMI.":"Naslove točk piši v obliki »Ad 1 Naslov točke«, z veliko začetnico."}
- ${pred.length?"Ugotovitev sklepčnosti in potrditev dnevnega reda zapiši tako, kot je v predlogah. Če v predlogah nista samostojna točka (»Ad«), ju zapiši v uvodu in ju ne oštevilči kot točko, tudi če sta v dnevnem redu spodaj navedeni kot 1. točka; točke »Ad« tedaj oštevilči od 1 naprej v vrstnem redu ostalih točk.":"Ugotovitev sklepčnosti in potrditev dnevnega reda zapiši v uvodu."}
- Postavitev vrstic: vrstice istega sklopa piši ena pod drugo BREZ praznih vrstic vmes – glava, točke dnevnega reda (oštevilčene »1.«, »2.« …), seznam gradiva (»Gradivo pod točko n:« in pod njim vsak dokument v svoji vrstici, ki se začne z »– «), »PREDLOG SKLEPA n:« in takoj pod njim besedilo sklepa, ter izid glasovanja (Navzoči …, Za …, Proti …). Prazno vrstico uporabi samo med odstavki in med sklopi.

Podatki o seji:
- Datum: ${fmtDateLong(s.datum)}${s.ura?", začetek ob "+s.ura:""}
- Kraj: ${s.kraj||"[PREVERI: kraj]"}
- Člani NS: ${d.clani.filter(c=>c.ime).map(c=>c.ime+" ("+c.funkcija+")").join("; ")||"[PREVERI]"}
- Prisotni člani: ${(s.prisotni||[]).join(", ")||"[PREVERI]"}
- Drugi prisotni: ${s.drugi||"/"}
- Direktor družbe: ${d.direktor||"[PREVERI]"}
- Predsednica NS: ${predsednica()}

Dnevni red s predlogi sklepov:
${(s.tocke||[]).map((t,i)=>`${i+1}. ${t.naslov}${t.gradivo?"\n   Gradivo: "+t.gradivo:""}${t.predlog?"\n   Predlog sklepa: "+t.predlog:""}`).join("\n")}

VABILO NA SEJO:
<vabilo>
${vabilo}
</vabilo>

${grad.stevilo?"GRADIVO K TOČKAM DNEVNEGA REDA (besedilo pripetih datotek):\n"+grad.besedilo+"\n\n":""}${pred.length?"PRETEKLI ZAPISNIKI (predloge za obliko in slog):\n"+predTxt+"\n\n":""}PREPIS POSNETKA SEJE:
<prepis>
${prepis.slice(0,160000)}
</prepis>

Zdaj napiši celoten osnutek zapisnika.`;
  if(!LS.get("apiKey","")){ui.manual={kind:"zapisnik",prompt,result:""};render();setTimeout(()=>{const m=$("#manualBox");m&&m.scrollIntoView({block:"center"})},0);return}
  zapisnikCtl=new AbortController(); ui.busy.zapisnik=true; const prev=s.zapisnik; s.zapisnik=""; render();
  try{
    const r=await claude(prompt,{signal:zapisnikCtl.signal,onText:({text})=>{s.zapisnik=text;const ta=$("#f-zapisnik");if(ta){ta.value=text}}});
    s.zapisnik=r.text||s.zapisnik; if(r.truncated)toast("Osnutek je bil zaradi dolžine prekinjen – preverite konec zapisnika.",6000);
    ui.busy.zapisnik=false; render(); toast("Osnutek je pripravljen. Preglejte ga in shranite sejo.");
  }catch(e){
    ui.busy.zapisnik=false; if(e&&e.text)s.zapisnik=e.text; else if(!s.zapisnik)s.zapisnik=prev;
    toast(e&&e.name==="AbortError"?"Pisanje ustavljeno.":errMsg(e),6000); render();
  }
  zapisnikCtl=null;
}
async function izlusciSklepe(){
  const s=ui.draft;
  const prompt=`Iz spodnjega zapisnika seje nadzornega sveta izlušči VSE SPREJETE SKLEPE (ne predlogov, ki niso bili sprejeti).
Vrni JSON polje objektov oblike {"oznaka": string, "besedilo": string, "zadolzen": string, "rok": string}.
- "oznaka": oznaka sklepa, kot je v zapisniku (npr. "Sklep 3/12"); če je ni, sestavi "${s.stevilka}/<zaporedna številka>".
- "besedilo": besedilo sklepa dobesedno.
- "zadolzen": kdo je zadolžen za izvedbo (npr. direktor), sicer "".
- "rok": rok izvedbe v obliki YYYY-MM-DD, če je v sklepu jasno določen (seja je bila ${s.datum}), sicer "".

<zapisnik>
${s.zapisnik.slice(0,120000)}
</zapisnik>`;
  if(!LS.get("apiKey","")){ui.manual={kind:"sklepi",prompt:prompt+"\n\nVrni SAMO veljaven JSON, brez kakršnega koli drugega besedila.",result:""};render();return}
  ui.busy.izlusci=true; render();
  try{
    const arr=await claudeJson(prompt);
    ui.izlusceni=(Array.isArray(arr)?arr:[]).filter(k=>k&&k.besedilo).map(k=>({oznaka:String(k.oznaka||""),besedilo:String(k.besedilo),zadolzen:String(k.zadolzen||""),rok:/^\d{4}-\d{2}-\d{2}$/.test(k.rok||"")?k.rok:"",sel:!S.sklepi.some(x=>x.sejaId===s.id&&x.besedilo===k.besedilo)}));
  }catch(e){toast(errMsg(e),6000)}
  ui.busy.izlusci=false; render();
}

function manualBox(){
  const m=ui.manual;const what={zapisnik:"osnutek zapisnika",sklepi:"seznam sklepov",dir:"poročilo",fin:"podatki iz dokumenta",vpr:"vprašanja za direktorja",por:"osnutek poročila skupščini"}[m.kind];
  return `<div class="panel" id="manualBox" style="background:var(--accent-soft);border:0">
    <h3>Pripravi s Claudom v vaši aplikaciji Claude</h3>
    <ol class="small" style="margin:0;padding-left:20px;display:flex;flex-direction:column;gap:3px">
      <li>Kliknite <strong>Kopiraj navodilo</strong>.</li>
      <li>Odprite aplikacijo Claude, začnite nov pogovor in navodilo prilepite.${m.kind==="fin"?` V isti pogovor priložite dokument <strong>${esc(m.file||"")}</strong>.`:""}</li>
      <li>Ko Claude konča, kopirajte njegov odgovor in ga prilepite spodaj.</li></ol>
    <div class="row"><button class="btn primary" data-act="manual-kopiraj">Kopiraj navodilo</button><a class="btn" href="https://claude.ai/new" target="_blank" rel="noopener">Odpri Claude</a><span class="small muted">${NUM.format(m.prompt.length)} znakov</span></div>
    <textarea id="manualPrompt" readonly hidden>${esc(m.prompt)}</textarea>
    <label class="fld">Odgovor Claude (${what})<textarea id="manualRes" rows="6" placeholder="Prilepite odgovor …">${esc(m.result)}</textarea></label>
    <div class="row"><button class="btn primary" data-act="manual-uporabi">Uporabi odgovor</button><button class="btn ghost" data-act="manual-preklici">Prekliči</button>
      <span class="small muted">Samodejno pisanje brez kopiranja: vpišite API ključ v Nastavitvah.</span></div></div>`;
}
function manualApply(){
  const m=ui.manual;const t=(($("#manualRes")||{}).value||"").trim();if(!t){toast("Najprej prilepite odgovor Claude.");return}
  if(m.kind==="zapisnik"){ui.draft.zapisnik=t.replace(/^#+\s*/gm,"").replace(/\*\*/g,"");ui.manual=null;render();toast("Osnutek je vstavljen. Preglejte ga in shranite sejo.");return}
  if(m.kind==="dir"){ui.dirPorocilo=t.replace(/\*\*/g,"");ui.manual=null;render();return}
  if(m.kind==="vpr"){saveVprasanja(m.y,m.dm,t.replace(/\*\*/g,""));ui.manual=null;render();return}
  if(m.kind==="por"){porSet(m.y,{besedilo:t.replace(/\*\*/g,"").replace(/^#+\s*/gm,"")});ui.manual=null;render();return}
  if(m.kind==="fin"){const mm=t.match(/\{[\s\S]*\}/);let j;try{j=JSON.parse(mm?mm[0]:t)}catch(e){toast("Odgovora ni bilo mogoče prebrati. Kopirajte celoten odgovor Claude.");return}const op=m.open;ui.manual=null;op(j);return}
  if(m.kind==="sklepi"){const mm=t.match(/[\[{][\s\S]*[\]}]/);let arr;try{arr=JSON.parse(mm?mm[0]:t)}catch(e){toast("Odgovora ni bilo mogoče prebrati. Kopirajte celoten odgovor Claude.");return}
    const s=ui.draft;ui.izlusceni=(Array.isArray(arr)?arr:[]).filter(k=>k&&k.besedilo).map(k=>({oznaka:String(k.oznaka||""),besedilo:String(k.besedilo),zadolzen:String(k.zadolzen||""),rok:/^\d{4}-\d{2}-\d{2}$/.test(k.rok||"")?k.rok:"",sel:!S.sklepi.some(x=>x.sejaId===s.id&&x.besedilo===k.besedilo)}));
    ui.manual=null;render()}
}

/* ---------- Word (.docx) ---------- */
const xmlEsc=s=>String(s??"").replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F]/g,"").replace(/&/g,"&amp;").replace(/</g,"&lt;").replace(/>/g,"&gt;");
function wRun(t,o={}){return `<w:r><w:rPr><w:rFonts w:ascii="Calibri" w:hAnsi="Calibri" w:cs="Calibri"/>${o.b?"<w:b/>":""}<w:sz w:val="${o.sz||22}"/></w:rPr><w:t xml:space="preserve">${xmlEsc(t)}</w:t></w:r>`}
function wPara(t,o={}){return `<w:p><w:pPr><w:spacing w:after="${o.after??80}" w:line="276" w:lineRule="auto"/>${o.ind?`<w:ind w:left="${o.ind}"/>`:""}${o.jc?`<w:jc w:val="${o.jc}"/>`:""}</w:pPr>${t?wRun(t,o):""}</w:p>`}
function wTable(rows){
  const n=rows[0].length,cw=Math.floor(9000/n);
  const b=`<w:tblBorders>${["top","left","bottom","right","insideH","insideV"].map(x=>`<w:${x} w:val="single" w:sz="4" w:space="0" w:color="999999"/>`).join("")}</w:tblBorders>`;
  return `<w:tbl><w:tblPr><w:tblW w:w="5000" w:type="pct"/>${b}<w:tblCellMar><w:left w:w="80" w:type="dxa"/><w:right w:w="80" w:type="dxa"/></w:tblCellMar></w:tblPr><w:tblGrid>${Array(n).fill(`<w:gridCol w:w="${cw}"/>`).join("")}</w:tblGrid>
  ${rows.map((r,ri)=>`<w:tr>${r.map(c=>`<w:tc><w:tcPr><w:tcW w:w="${cw}" w:type="dxa"/></w:tcPr>${wPara(String(c??""),{b:ri===0,sz:19,after:0})}</w:tc>`).join("")}</w:tr>`).join("")}</w:tbl>${wPara("")}`;
}
function textToW(text){
  return String(text||"").split(/\r?\n/).map(l=>{const t=l.replace(/\s+$/,"");const lead=t.match(/^\s*/)[0].length;const body=t.trim();
    const head=body.length>2&&body.length<110&&/[A-ZČŠŽ]/.test(body)&&body===body.toUpperCase()&&!/^\d+[\.,]?\d*\s*$/.test(body);
    const sklep=/^sklep\b/i.test(body)&&body.length<40;
    return wPara(body,{b:head||sklep,sz:head?24:22,ind:lead?Math.min(lead,8)*90:0,after:body?80:0})}).join("");
}
async function saveDocx(filename,bodyXml){
  const zip=new JSZip();
  zip.file("[Content_Types].xml",`<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>`);
  zip.file("_rels/.rels",`<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/></Relationships>`);
  zip.file("word/document.xml",`<?xml version="1.0" encoding="UTF-8" standalone="yes"?><w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>${bodyXml}<w:sectPr><w:pgSz w:w="11906" w:h="16838"/><w:pgMar w:top="1418" w:right="1418" w:bottom="1418" w:left="1418" w:header="709" w:footer="709" w:gutter="0"/></w:sectPr></w:body></w:document>`);
  const blob=await zip.generateAsync({type:"blob",mimeType:"application/vnd.openxmlformats-officedocument.wordprocessingml.document"});
  await saveFile(filename,blob);
}
/* ---------- Word po predlogi (oblika preteklih zapisnikov) ---------- */
const tplParas=x=>{const b=x.slice(x.indexOf("<w:body>")+8,x.lastIndexOf("</w:body>"));return b.match(/<w:p[ >][\s\S]*?<\/w:p>|<w:p\/>|<w:tbl>[\s\S]*?<\/w:tbl>/g)||[]};
const pText=p=>(p.match(/<w:t[^>]*>[^<]*<\/w:t>/g)||[]).map(t=>t.replace(/<[^>]+>/g,"")).join("").replace(/&amp;/g,"&");
const pAttr=(p,re)=>{const m=p.match(re);return m?m[1]:null};
function analyseTpl(x){
  const ps=tplParas(x).filter(p=>!p.startsWith("<w:tbl"));const info={numDR:null,numG:null,numSub:null,subStyle:null,head:null,labInd:'w:left="1416" w:hanging="1416"',drawing:null};
  const num=p=>pAttr(p,/<w:numId w:val="(\d+)"/);
  let inDR=false;
  ps.forEach((p,i)=>{const t=pText(p).trim();
    if(!info.drawing&&/<w:drawing>|<w:pict>/.test(p)){const r=p.match(/<w:r>(?:(?!<\/w:r>)[\s\S])*?(?:<w:drawing>|<w:pict>)[\s\S]*?<\/w:r>/);if(r)info.drawing=r[0]}
    if(/dnevn\w* red/i.test(t)&&!num(p)){inDR=true;return}
    if(inDR&&num(p)&&!info.numDR){info.numDR=num(p);inDR=false}
    if(/^Gradivo pod to/i.test(t)&&num(p)&&!info.numG)info.numG=num(p);
    if(info.numG&&!info.numSub&&num(p)&&num(p)!==info.numG&&num(p)!==info.numDR&&i>0&&/^Gradivo pod to/i.test(pText(ps[i-1]).trim())){info.numSub=num(p)}
    if(!info.subStyle&&info.numSub&&num(p)===info.numSub)info.subStyle=pAttr(p,/<w:pStyle w:val="([^"]+)"/);
    if(!info.head&&/^Ad\s*\d/i.test(t))info.head=pAttr(p,/<w:pStyle w:val="([^"]+)"/);
    if(/^Prisotni/i.test(t)){const m=p.match(/<w:ind ([^/]*)\/>/);if(m)info.labInd=m[1]}
  });
  info.sect=(x.match(/<w:sectPr[\s\S]*<\/w:sectPr>(?=\s*<\/w:body>)/)||[""])[0];
  info.root=x.slice(0,x.indexOf("<w:body>"));
  return info;
}
function zRuns(t,o={}){ // besedilo -> runs, [PREVERI] rumeno označeno
  const rp=x=>`<w:rPr>${o.b?"<w:b/><w:bCs/>":""}${o.i?"<w:i/><w:iCs/>":""}${o.u?'<w:u w:val="single"/>':""}${x?'<w:highlight w:val="yellow"/>':""}</w:rPr>`;
  return String(t).split(/(\[PREVERI[^\]]*\])/).filter(Boolean).map(s=>`<w:r>${rp(/^\[PREVERI/.test(s))}<w:t xml:space="preserve">${xmlEsc(s)}</w:t></w:r>`).join("");
}
function zPara(inner,o={}){return `<w:p><w:pPr>${o.style?`<w:pStyle w:val="${o.style}"/>`:""}${o.num?`<w:numPr><w:ilvl w:val="0"/><w:numId w:val="${o.num}"/></w:numPr>`:""}${o.ind?`<w:ind ${o.ind}/>`:""}${o.jc?`<w:jc w:val="${o.jc}"/>`:""}</w:pPr>${inner}</w:p>`}
const ZAP_KRAT=["NS","VPL","MOL","BIC","ŠA","VF","ZGD","DDV","AJPES","EU","d.o.o.","d.d."];
function zapNaslov(t){ // naslov točke v VELIKIH ČRKAH → kot v dosedanjih zapisnikih (velika začetnica, kratice ostanejo)
  if(!t||/\p{Ll}/u.test(t)||t.length<4)return t;
  return t.split(/(\s+)/).map((w,i)=>{const c=w.replace(/[,.;:()]+$/,"");if(ZAP_KRAT.some(k=>k.toUpperCase()===c.toUpperCase()))return w.replace(c,ZAP_KRAT.find(k=>k.toUpperCase()===c.toUpperCase()));
    const l=w.toLowerCase();return i===0?l.charAt(0).toUpperCase()+l.slice(1):l}).join("");
}
function zapisnikBody(text,T){
  let L=String(text||"").replace(/\r/g,"").split("\n").map(l=>l.replace(/\s+$/,"").replace(/^\*\*|\*\*$/g,"").replace(/^#+\s*/,""));
  // vrstice »OSNUTEK« pred glavo zapisnika izpustimo
  while(L.length&&(!L[0].trim()||/^(ZAPISNIK\s*[–—-]\s*)?OSNUTEK\b|^OSNUTEK ZAPISNIKA/i.test(L[0].trim())))L.shift();
  const out=[];const nb=i=>{for(let j=i+1;j<L.length;j++)if(L[j].trim())return L[j].trim();return ""};
  const pb=i=>{for(let j=i-1;j>=0;j--)if(L[j].trim())return L[j].trim();return ""};
  const SEKCIJA=/^(Ad\s*\d|AD\s*\d|K točki\s*\d|(Predlog\s+)?dnevn\w* red|Gradivo\s*:?$|(PREDLOG\s+)?SKLEP|Seja je bila zaklju|Zapisal|Priloga|Predsednica NS je dala|Po pojasnilu)/i;
  const GLAS=/^(Navzoč|Prisotn\w* so bil|Za (so|je) glasoval|Proti|Vzdržal|Glasoval)/i;
  const POSTAVKA=t=>/^\d+\s*[.)]\s+\S/.test(t)||/^[-–•]\s+\S/.test(t)||(t.length<200&&/[,.;]$/.test(t)&&!/^(Predsednic|Predsednik|Direktor|Člani|Nadzorni svet|Na podlagi|Po pojasnilu|Ker |Sejo je)/i.test(t));
  let mode="head",hn=0,blockSklep=false,sklepBes=false;
  for(let i=0;i<L.length;i++){
    const t=L[i].trim();
    if(!t){
      const n=nb(i),p=pb(i);
      if(mode==="head"||mode==="center")continue; // glava je strnjena
      if(/^(Predlog\s+)?dnevn\w* red\w*\s*:?$|^Gradivo\s*:?$|^Gradivo pod to/i.test(p))continue;
      if(mode==="dr"&&POSTAVKA(n))continue;
      if(mode==="gr"&&(/^[-–•]?\s*Gradivo pod to/i.test(n)||(POSTAVKA(n)&&!SEKCIJA.test(n))))continue;
      if(blockSklep&&!sklepBes)continue; // med »PREDLOG SKLEPA« in besedilom sklepa
      if(GLAS.test(p)&&GLAS.test(n))continue; // izid glasovanja strnjeno
      if(/^(Prisotni|Odsotni|Vabljeni|Drugi prisotni|Ostali prisotni)\b/i.test(p)&&/^(Prisotni|Odsotni|Vabljeni|Drugi prisotni|Ostali prisotni)\b/i.test(n))continue;
      out.push("<w:p/>");blockSklep=false;if(mode==="dr"||mode==="gr")mode="body";continue}
    if(mode==="head"){
      if(/^ZAPISNIK\b/i.test(t)){mode="center";let k=0;for(let j=out.length-1;j>=0&&out[j]==="<w:p/>";j--)k++;for(;k<5;k++)out.push("<w:p/>");out.push(zPara(zRuns(t,{b:true}),{jc:"center"}),"<w:p/>");continue}
      hn++;out.push(zPara(zRuns(t,{b:true})+(hn===2&&T.drawing?T.drawing:""),{}));continue}
    let m;
    if(mode==="center"&&!/^(Prisotni|Odsotni|Vabljeni)\b/i.test(t)){
      if((m=t.match(/^(ki je bila\s+)(.*)$/i)))out.push("<w:p/>",zPara(zRuns(m[1])+zRuns(m[2],{b:true}),{jc:"center"}));
      else out.push(zPara(zRuns(t),{jc:"center"}));continue}
    if(mode==="center"){mode="body";out.push("<w:p/>","<w:p/>")}
    if((m=t.match(/^(Prisotni|Odsotni|Vabljeni|Zapisnikar\w*|Ostali prisotni|Drugi prisotni)\s*:\s*(.*)$/i))){out.push(zPara(zRuns(m[1]+":",{b:true})+"<w:r><w:tab/></w:r>"+zRuns(m[2]),{ind:T.labInd}));continue}
    if(/^(Predlog\s+)?dnevn\w* red\w*\s*:?$/i.test(t)){mode="dr";out.push(zPara(zRuns(t,{b:true,u:true})));continue}
    if(/^Gradivo\s*:?$/i.test(t)){mode="gr";out.push(zPara(zRuns(t,{b:true})));continue}
    if(mode==="dr"&&/^Gradivo\s*:?$/i.test(t)){mode="gr";out.push(zPara(zRuns(t,{b:true})));continue}
    if(mode==="dr"&&!POSTAVKA(t))mode="body";
    if(mode==="dr"){const x=t.replace(/^\d+\s*[\.\)]\s*/,"").replace(/^[-–•]\s*/,"");out.push(T.numDR?zPara(zRuns(x),{num:T.numDR}):zPara(zRuns(t)));continue}
    if(mode==="gr"&&!/^[-–•]?\s*Gradivo pod to/i.test(t)&&(SEKCIJA.test(t)||!POSTAVKA(t)&&t.length>200||/^(Predsednic|Predsednik|Direktor|Člani|Nadzorni svet|Na podlagi|Po pojasnilu)/i.test(t)))mode="body";
    if(mode==="gr"){if(/^[-–•]?\s*Gradivo pod to/i.test(t)){const x=t.replace(/^[-–•]\s*/,"");out.push(T.numG?zPara(zRuns(x),{num:T.numG}):zPara(zRuns(x)));}
      else{const x=t.replace(/^[-–•]\s*/,"");out.push(T.numSub?zPara(zRuns(x),{num:T.numSub,style:T.subStyle}):zPara(zRuns("– "+x),{ind:'w:left="1416"'}));}continue}
    if((m=t.match(/^(AD|Ad|K točki)\s*(\d+)\s*[\.:\-–]?\s*(.*)$/))){out.push(zPara(zRuns(`Ad ${m[2]}`,{u:true})+"<w:r><w:rPr><w:u w:val=\"single\"/></w:rPr><w:tab/></w:r>"+zRuns(zapNaslov(m[3]),{u:true}),{style:T.head||undefined,jc:"both"}));continue}
    if((m=t.match(/^((?:PREDLOG\s+)?SKLEP(?:A)?\s*(?:ŠT\.?\s*)?[\d\.\/]*\s*:?)\s*(.*)$/i))&&/^(predlog\s+)?sklep/i.test(t)&&t.length<200&&/^[A-ZČŠŽ\s\.\d\/:]+$/.test(m[1])){
      out.push(zPara(zRuns(m[1].trim(),{b:true,i:true,u:true}),{jc:"both"}));blockSklep=true;sklepBes=false;if(m[2]){out.push(zPara(zRuns(m[2],{b:true,i:true}),{jc:"both"}));sklepBes=true}continue}
    if(blockSklep&&GLAS.test(t)){blockSklep=false;out.push(zPara(zRuns(t),{jc:"both"}));continue}
    if(blockSklep){out.push(zPara(zRuns(t,{b:true,i:true}),{jc:"both"}));sklepBes=true;continue}
    out.push(zPara(zRuns(t),{jc:"both"}));
  }
  return out.join("");
}
async function saveZapisnikDocx(filename,text){
  const dr=S.druzba||{};
  if(!dr.wordPredloga||!window.JSZip){await saveDocx(filename,textToW(text));if(!dr.wordPredloga)toast("Za videz kot vaši dosedanji zapisniki naložite Wordovo predlogo v Nastavitvah družbe.",6000);return}
  const zip=await JSZip.loadAsync(dr.wordPredloga,{base64:true});
  const x=await zip.file("word/document.xml").async("string");const T=analyseTpl(x);
  zip.file("word/document.xml",T.root+"<w:body>"+zapisnikBody(text,T)+T.sect+"</w:body></w:document>");
  const blob=await zip.generateAsync({type:"blob",mimeType:"application/vnd.openxmlformats-officedocument.wordprocessingml.document"});
  await saveFile(filename,blob);
}

const fname=s=>s.replace(/[\\/:*?"<>|]+/g,"").replace(/\s+/g,"_");

/* ---------- SKLEPI ---------- */
function vSklepi(){
  const f=ui.filter; const seje=Object.fromEntries(S.seje.map(s=>[s.id,s]));
  let list=[...S.sklepi];
  if(f==="odprti")list=list.filter(isOpen);
  if(f==="zapadli")list=list.filter(isOverdue);
  if(f==="realizirani")list=list.filter(s=>s.status==="realiziran");
  list.sort((a,b)=>(a.rok||"9999").localeCompare(b.rok||"9999"));
  const st=sklepStats(); const e=ui.sklepEdit;
  const form=e?`<div class="panel" style="background:var(--sunk);border:0"><h3>${e.id?"Uredi sklep":"Nov sklep"}</h3>
    <div class="fields"><label class="fld">Oznaka<input type="text" id="sk-oznaka" data-sk="oznaka" value="${esc(e.oznaka)}" placeholder="npr. 12/3"></label>
      <label class="fld">Seja<select id="sk-seja" data-sk="sejaId"><option value="">–</option>${[...S.seje].sort((a,b)=>b.datum.localeCompare(a.datum)).map(s=>`<option value="${s.id}" ${e.sejaId===s.id?"selected":""}>${esc(s.stevilka)}. seja, ${esc(fmtDate(s.datum))}</option>`).join("")}</select></label>
      <label class="fld">Zadolžen<input type="text" id="sk-zad" data-sk="zadolzen" value="${esc(e.zadolzen)}"></label>
      <label class="fld">Rok<input type="date" id="sk-rok" data-sk="rok" value="${esc(e.rok)}"></label>
      <label class="fld">Status<select id="sk-status" data-sk="status">${Object.entries(SKLEP_ST).map(([k,[x]])=>`<option value="${k}" ${e.status===k?"selected":""}>${x}</option>`).join("")}</select></label></div>
    <label class="fld">Besedilo sklepa<textarea id="sk-bes" data-sk="besedilo" rows="3">${esc(e.besedilo)}</textarea></label>
    <label class="fld">Poročilo o realizaciji<textarea id="sk-por" data-sk="porocilo" rows="2" placeholder="Kaj je bilo narejeno, kdaj in kdo je poročal">${esc(e.porocilo)}</textarea></label>
    <div class="row"><button class="btn primary" data-act="sklep-shrani">Shrani sklep</button><button class="btn ghost" data-act="sklep-preklici">Prekliči</button>
      ${e.id?`<button class="btn danger ${ui.confirm==="sk-"+e.id?"armed":""}" data-act="sklep-brisi" data-id="${e.id}" style="margin-left:auto">${ui.confirm==="sk-"+e.id?"Potrdite izbris":"Izbriši"}</button>`:""}</div></div>`:"";
  return `<section class="panel"><div class="panel-head"><h2>Evidenca sklepov</h2><div class="row"><button class="btn" data-act="koledar">Roki v koledar (.ics)</button><button class="btn" data-act="sklepi-word" ${S.sklepi.length?"":"disabled"}>Pregled realizacije (Word)</button><button class="btn primary" data-act="sklep-nov">Nov sklep</button></div></div>
   <p class="lede">Sklepi se dodajo iz zapisnika seje ali ročno. Pregled realizacije lahko priložite gradivu za točko »Pregled realizacije sklepov«.</p>
   <div class="row">${[["odprti","Odprti",st.odprti],["zapadli","Rok pretekel",st.zapadli],["realizirani","Realizirani",st.realizirani],["vsi","Vsi",st.skupaj]].map(([k,l,n])=>`<button class="btn ${f===k?"primary":""}" data-act="filter" data-id="${k}">${l} <span class="num">${n}</span></button>`).join("")}</div>
   ${form}
   ${list.length?`<div class="tablewrap"><table><thead><tr><th>Oznaka</th><th>Sklep</th><th>Zadolžen</th><th>Rok</th><th>Status</th><th></th></tr></thead><tbody>
     ${list.map(s=>`<tr class="${isOverdue(s)?"overdue":""}"><td class="num" style="white-space:nowrap">${esc(s.oznaka||"")}${seje[s.sejaId]?`<div class="small muted">${esc(seje[s.sejaId].stevilka)}. seja</div>`:""}</td>
       <td style="min-width:260px">${esc(s.besedilo)}${s.porocilo?`<div class="small muted" style="margin-top:4px">Realizacija: ${esc(s.porocilo)}</div>`:""}</td><td>${esc(s.zadolzen||"")}</td>
       <td class="num" style="white-space:nowrap;${isOverdue(s)?"color:var(--bad);font-weight:500":""}">${s.rok?esc(fmtDate(s.rok)):"–"}</td>
       <td><select id="st-${s.id}" data-status-id="${s.id}" aria-label="Status sklepa" style="min-width:132px">${Object.entries(SKLEP_ST).map(([k,[x]])=>`<option value="${k}" ${(s.status||"odprt")===k?"selected":""}>${x}</option>`).join("")}</select></td>
       <td><button class="btn ghost" data-act="sklep-uredi" data-id="${s.id}">Uredi</button></td></tr>`).join("")}</tbody></table></div>`
   :emptyBox(S.sklepi.length?"V tem pogledu ni sklepov":"Evidenca je prazna",S.sklepi.length?"Izberite drug filter.":"Odprite sejo z zapisnikom in kliknite »Izlušči sklepe iz zapisnika« ali dodajte sklep ročno.","")}
  </section>`;
}
function sklepiWord(){
  const seje=Object.fromEntries(S.seje.map(s=>[s.id,s]));const d=druzba();
  const list=[...S.sklepi].sort((a,b)=>(a.rok||"9999").localeCompare(b.rok||"9999"));
  const rows=[["Oznaka","Sklep","Zadolžen","Rok","Status","Realizacija"],...list.map(s=>[(s.oznaka||"")+(seje[s.sejaId]?` (${seje[s.sejaId].stevilka}. seja)`:""),s.besedilo,s.zadolzen||"",s.rok?fmtDate(s.rok):"",(SKLEP_ST[s.status]||SKLEP_ST.odprt)[0]+(isOverdue(s)?" – rok pretekel":""),s.porocilo||""])];
  const st=sklepStats();
  const body=wPara(d.naziv,{b:true})+wPara("Nadzorni svet")+wPara("")+wPara("PREGLED REALIZACIJE SKLEPOV NADZORNEGA SVETA",{b:true,sz:26})+wPara("Stanje na dan "+fmtDate(today()))+wPara("")
    +wPara(`Skupaj sklepov: ${st.skupaj}; realiziranih: ${st.realizirani}; odprtih ali v izvajanju: ${st.odprti}; od tega s preteklim rokom: ${st.zapadli}.`)+wPara("")+wTable(rows);
  saveDocx(fname("Pregled_realizacije_sklepov_NS_"+today())+".docx",body);
}

/* ---------- POSLOVANJE ---------- */
function letaSel(){const y0=new Date().getFullYear();const ys=new Set([y0-1,y0,y0+1,...Object.keys(S.finance).map(Number),...Object.keys(S.direktor).map(Number)]);
  return `<label class="fld" style="flex-direction:row;align-items:center;gap:8px">Leto<select id="leto" style="width:auto">${[...ys].filter(Boolean).sort().map(y=>`<option ${y===ui.leto?"selected":""}>${y}</option>`).join("")}</select></label>`}
const fdPath=(c,y)=>`${c}/${S.druzbaId}_${y}`;
function sejaLabel(id){const s=S.seje.find(x=>x.id===id);return s?`${s.stevilka}. seja (${fmtDate(s.datum)})`:""}
function pctCell(v,exp,lowerBetter){ // v = % letnega plana, exp = pričakovani delež
  if(v==null||!isFinite(v))return `<td class="r num muted">–</td>`;
  let c="";if(exp!=null){const d=v-exp;c=lowerBetter?(d>10?"bad":d>3?"warn":""):(d<-10?"bad":d<-3?"warn":"good")}
  return `<td class="r num" style="${c?`color:var(--${c});font-weight:600`:""}">${PCT(v)}</td>`;
}
function idxCell(a,b,lowerBetter){if(a==null||!b)return `<td class="r num muted">–</td>`;const v=a/b*100;const c=lowerBetter?(v>110?"warn":""):(v<95?"warn":v>=100?"good":"");return `<td class="r num" style="${c?`color:var(--${c})`:""}">${PCT(v)}</td>`}
function summaryRows(rows){return (rows||[]).filter(r=>r.tip==="s"||r.sek==="p"||/amortizacij/i.test(r.naziv))}
function vPoslovanje(){
  const y=ui.leto,F=finDoc(y),per=finPeriods(y),f=finSum(y,ui.obd||undefined);
  const P=f.period;const exp=P?P.do/12*100:null;const all=ui.finVse;
  const imp=ui.imp?vImport():"";
  const head=`<section class="panel"><div class="panel-head"><h2>Poslovanje ${y}</h2><div class="row">${letaSel()}
      <label class="btn primary" for="finFile">Uvozi iz Excela</label><input type="file" id="finFile" accept=".xlsx,.xls,.xlsm" hidden>
      <label class="btn" for="finDocFile">Uvozi iz PDF/Word</label><input type="file" id="finDocFile" accept=".pdf,.docx" hidden>
      <button class="btn ghost" data-act="fin-rocno">Vnesi ročno</button></div></div>
    <p class="lede">Letni plan po postavkah in analize poslovanja za obdobja (npr. januar–junij), kot jih dobite na sejah. Excel se uvozi neposredno, PDF ali Word pa prebere Claude. Pred uvozom vidite predogled.</p>
    ${ui.manual&&ui.manual.kind==="fin"?manualBox():""}${imp}${ui.finRocno?vRocno():""}
    <div class="row small">${F&&F.plan?`<span class="chip good">Letni plan ${y} uvožen</span>${F.plan.vir?`<span class="muted">${esc(F.plan.vir)}${F.plan.sejaId?" · "+esc(sejaLabel(F.plan.sejaId)):""}</span>`:""}
        <button class="btn ghost small ${ui.confirm==="fp"?"danger armed":""}" data-act="fin-plan-brisi">${ui.confirm==="fp"?"Potrdite izbris plana":"Izbriši plan"}</button>`:`<span class="chip">Letni plan ${y} ni uvožen</span>`}</div>
    ${per.length?`<div class="row">${per.map(p=>`<button class="btn ${P&&P.do===p.do?"primary":""}" data-act="fin-obd" data-id="${p.do}">${OBD_IME(p.do)}</button>`).join("")}</div>`:""}
  </section>`;
  if(!F||(!F.plan&&!per.length))return head+`<section class="panel">${emptyBox("Za leto "+y+" še ni podatkov","Uvozite Excel z letnim planom ali z analizo poslovanja za obdobje (npr. »ANALIZA POSLOVANJA ZA JANUAR – JUNIJ«). Iz ene datoteke lahko uvozite več listov.","")}</section>`;
  let body="";
  if(P){
    const rows=all?P.rows:summaryRows(P.rows);
    body+=`<section class="panel"><div class="panel-head"><h2>${esc(OBD_IME(P.do))} ${y}</h2><div class="row">
        <button class="btn" data-act="fin-word">Poročilo (Word)</button>
        <button class="btn ghost danger ${ui.confirm==="fo-"+P.do?"armed":""}" data-act="fin-obd-brisi" data-id="${P.do}">${ui.confirm==="fo-"+P.do?"Potrdite izbris":"Izbriši obdobje"}</button></div></div>
      <p class="small muted">${esc(P.vir||"")}${P.sejaId?" · obravnavano na "+esc(sejaLabel(P.sejaId)):""} · Pričakovani delež letnega plana za ${P.do} ${P.do===1?"mesec":P.do<5?"mesece":"mesecev"}: ${PCT(exp)}</p>
      <div class="stats">
        <div class="stat"><span class="v">${EUR(f.pR)}</span><span class="l">prihodki · ${PCT(f.pPy?f.pR/f.pPy*100:null)} letnega plana</span></div>
        <div class="stat"><span class="v">${EUR(f.oR)}</span><span class="l">odhodki · ${PCT(f.oPy?f.oR/f.oPy*100:null)} letnega plana</span></div>
        <div class="stat ${f.zR!=null&&f.zR<0?"bad":"good"}"><span class="v">${EUR(f.zR)}</span><span class="l">poslovni izid${f.zP!=null?" · plan za obdobje "+EUR(f.zP):""}</span></div>
        <div class="stat ${f.pL&&f.pR/f.pL<1?"warn":""}"><span class="v">${f.pL?PCT(f.pR/f.pL*100):"–"}</span><span class="l">indeks prihodkov glede na lani</span></div>
      </div>
      ${chartGroups(P)}
      ${odstopanja(P)}
      ${vVprasanja(y,P)}
      <div class="row" style="justify-content:space-between"><h3>Po postavkah</h3><button class="btn ghost" data-act="fin-vse">${all?"Pokaži samo skupine":"Pokaži vse postavke"}</button></div>
      <div class="tablewrap"><table><thead><tr><th>Postavka</th><th class="r">Letni plan</th><th class="r">Realizacija</th><th class="r">% plana</th><th class="r">Isto obdobje lani</th><th class="r">Indeks</th></tr></thead><tbody>
      ${rows.map(r=>{const lb=r.sek==="o";const v=r.plan?r.real/r.plan*100:null;const b=r.tip!=="p";
        return `<tr${b?` style="font-weight:600;background:var(--sunk)"`:""}><td>${esc(r.naziv)}</td><td class="r num">${EUR(r.plan)}</td><td class="r num">${EUR(r.real)}</td>${r.real!=null?pctCell(v,exp,lb):`<td class="r num muted">–</td>`}<td class="r num">${EUR(r.lani)}</td>${idxCell(r.real,r.lani,lb)}</tr>`}).join("")}
      </tbody></table></div>
      <p class="small muted">Barve: pri odhodkih rdeče pomeni porabo nad pričakovanim deležem letnega plana, pri prihodkih zaostanek za njim.</p>
    </section>`;
    if(per.length>1)body+=`<section class="panel"><h3>Po obdobjih ${y}</h3><div class="tablewrap"><table><thead><tr><th>Obdobje</th><th class="r">Prihodki</th><th class="r">Odhodki</th><th class="r">Poslovni izid</th><th class="r">% plana prihodkov</th><th class="r">Indeks prihodkov / lani</th></tr></thead><tbody>
      ${per.map(p=>{const s=finSum(y,p.do);return `<tr><td>${OBD_IME(p.do)}</td><td class="r num">${EUR(s.pR)}</td><td class="r num">${EUR(s.oR)}</td><td class="r num" style="${s.zR<0?"color:var(--bad)":""}">${EUR(s.zR)}</td>${pctCell(s.pPy?s.pR/s.pPy*100:null,p.do/12*100,false)}${idxCell(s.pR,s.pL,false)}</tr>`}).join("")}</tbody></table></div></section>`;
  }
  if(F&&F.plan){
    const rows=ui.planVse?F.plan.rows:summaryRows(F.plan.rows);const t=rowTotals(F.plan.rows,"plan"),tl=rowTotals(F.plan.rows,"lani");
    body+=`<section class="panel"><div class="panel-head"><h2>Letni plan ${y}</h2><button class="btn ghost" data-act="plan-vse">${ui.planVse?"Pokaži samo skupine":"Pokaži vse postavke"}</button></div>
      <div class="stats"><div class="stat"><span class="v">${EUR(t.p)}</span><span class="l">načrtovani prihodki</span></div><div class="stat"><span class="v">${EUR(t.o)}</span><span class="l">načrtovani odhodki</span></div>
        <div class="stat ${t.z<0?"bad":"good"}"><span class="v">${EUR(t.z)}</span><span class="l">načrtovani izid</span></div><div class="stat"><span class="v">${tl.p?PCT(t.p/tl.p*100):"–"}</span><span class="l">plan prihodkov / realizacija lani</span></div></div>
      ${F.plan.prejsnji?`<p class="small muted">Ta plan nadomešča prejšnjega (${esc(F.plan.prejsnji.vir||"")}). Stolpec »Prejšnji plan« pokaže razliko.</p>`:""}
      <div class="tablewrap"><table><thead><tr><th>Postavka</th><th class="r">Plan ${y}</th>${F.plan.prejsnji?`<th class="r">Prejšnji plan</th><th class="r">Razlika</th>`:""}<th class="r">Plan ${y-1}</th><th class="r">Realizacija ${y-1}</th><th class="r">Plan / real. lani</th></tr></thead><tbody>
      ${rows.map(r=>{const pm=F.plan.prejsnji?(F.plan.prejsnji.rows||[]).find(o=>normN(o.naziv)===normN(r.naziv)):null;const d=pm&&r.plan!=null&&pm.plan!=null?r.plan-pm.plan:null;
        return `<tr${r.tip!=="p"?` style="font-weight:600;background:var(--sunk)"`:""}><td>${esc(r.naziv)}</td><td class="r num">${EUR(r.plan)}</td>${F.plan.prejsnji?`<td class="r num">${EUR(pm?pm.plan:null)}</td><td class="r num" style="${d?`color:var(--${(r.sek==="o")===(d>0)?"bad":"good"})`:""}">${d==null?"–":(d>0?"+":"")+EUR(d)}</td>`:""}<td class="r num">${EUR(r.planLani)}</td><td class="r num">${EUR(r.lani)}</td>${idxCell(r.plan,r.lani,r.sek==="o")}</tr>`}).join("")}
      </tbody></table></div></section>`;
  }
  return head+body;
}
function chartGroups(P){
  const g=(P.rows||[]).filter(r=>r.plan>0&&r.real!=null&&(r.tip==="s"||/amortizacij/i.test(r.naziv)));if(!g.length)return "";
  const exp=P.do/12*100,W=680,lh=30,pl=200,pr=60,H=g.length*lh+30,max=Math.max(120,...g.map(r=>r.real/r.plan*100))*1.02,X=v=>pl+(W-pl-pr)*v/max;
  let s=`<line class="grid" x1="${X(exp)}" x2="${X(exp)}" y1="4" y2="${H-20}" stroke-dasharray="4 3" style="stroke:var(--muted)"/><text x="${X(exp)}" y="${H-6}" text-anchor="middle">pričakovano ${Math.round(exp)} %</text>`;
  g.forEach((r,i)=>{const v=r.real/r.plan*100,y=8+i*lh,lb=r.sek==="o",d=v-exp,c=lb?(d>10?"var(--bad)":d>3?"var(--warn)":"var(--accent)"):(d<-10?"var(--bad)":d<-3?"var(--warn)":"var(--good)");
    s+=`<text x="${pl-8}" y="${y+14}" text-anchor="end">${esc(trunc(r.naziv,30))}</text><rect x="${pl}" y="${y+3}" width="${Math.max(1,X(v)-pl)}" height="16" rx="2" style="fill:${c}"><title>${esc(r.naziv)}: ${PCT(v)} letnega plana</title></rect><text x="${X(v)+6}" y="${y+15}">${Math.round(v)} %</text>`});
  return `<h3>Doseganje letnega plana</h3><div style="overflow-x:auto"><svg class="chart" viewBox="0 0 ${W} ${H}" role="img" aria-label="Doseganje letnega plana po skupinah" style="min-width:520px">${s}</svg></div>`;
}
function odstopanja(P){
  const exp=P.do/12;const l=(P.rows||[]).filter(r=>r.tip==="p"&&r.sek==="o"&&r.plan>0&&r.real!=null).map(r=>({r,pre:r.real-r.plan*exp})).filter(x=>x.pre>0&&x.r.real/x.r.plan>exp*1.15).sort((a,b)=>b.pre-a.pre).slice(0,6);
  if(!l.length)return "";
  return `<div class="note warn"><strong>Večja odstopanja pri odhodkih</strong> (poraba nad pričakovanim deležem letnega plana):<ul style="margin:6px 0 0;padding-left:20px">${l.map(x=>`<li>${esc(x.r.naziv)}: ${EUR(x.r.real)} = ${PCT(x.r.real/x.r.plan*100)} letnega plana (${EUR(x.pre)} nad pričakovanim)</li>`).join("")}</ul></div>`;
}
function vRocno(){
  const r=ui.finRocno;
  return `<div class="panel" style="background:var(--sunk);border:0"><h3>Ročni vnos obdobja</h3>
    <div class="fields"><label class="fld">Leto<input type="text" inputmode="numeric" id="fr-leto" value="${esc(r.leto)}"></label>
      <label class="fld">Obdobje<select id="fr-do">${[3,6,9,12,1,2,4,5,7,8,10,11].map(m=>`<option value="${m}" ${+r.do===m?"selected":""}>${OBD_IME(m)}</option>`).join("")}</select></label></div>
    <div class="fields"><label class="fld">Prihodki – realizacija<input type="text" inputmode="decimal" id="fr-pr"></label><label class="fld">Prihodki – isto obdobje lani<input type="text" inputmode="decimal" id="fr-pl"></label><label class="fld">Prihodki – letni plan<input type="text" inputmode="decimal" id="fr-pp"></label></div>
    <div class="fields"><label class="fld">Odhodki – realizacija<input type="text" inputmode="decimal" id="fr-or"></label><label class="fld">Odhodki – isto obdobje lani<input type="text" inputmode="decimal" id="fr-ol"></label><label class="fld">Odhodki – letni plan<input type="text" inputmode="decimal" id="fr-op"></label></div>
    <div class="row"><button class="btn primary" data-act="fr-shrani">Shrani obdobje</button><button class="btn ghost" data-act="fr-preklici">Prekliči</button></div></div>`;
}

/* ---------- uvoz poslovanja ---------- */
const MESRE=[["januar",1],["februar",2],["marec",3],["april",4],["maj",5],["junij",6],["julij",7],["avgust",8],["september",9],["oktober",10],["november",11],["december",12]];
function parseSheet(name,aoa){
  const txt=aoa.slice(0,6).map(r=>(r||[]).filter(v=>typeof v==="string").join(" ")).join(" ");
  let doM=null;const m=txt.match(/januar\w*\s*[-–]\s*([a-zčšž]+)/i);if(m){const f=MESRE.find(([n])=>m[1].toLowerCase().startsWith(n.slice(0,4)));if(f)doM=f[1]}
  const sn=String(name).match(/^\s*1\s*[-–]\s*(\d{1,2})\s*$/);if(!doM&&sn)doM=+sn[1];
  let hi=aoa.findIndex(r=>(r||[]).some((v,i)=>i>0&&typeof v==="string"&&/plan/i.test(v)));if(hi<0)hi=0;
  const hdr=[];const w=Math.max(...aoa.slice(hi,hi+2).map(r=>(r||[]).length),0);
  for(let c=0;c<w;c++)hdr.push([aoa[hi]&&aoa[hi][c],aoa[hi+1]&&aoa[hi+1][c]].filter((v,j)=>v!=null&&v!==""&&(j===0||typeof v==="string")).map(String).join(" ").trim());
  const years=[...txt.matchAll(/20\d\d/g),...hdr.join(" ").matchAll(/20\d\d/g)].map(x=>+x[0]);
  const isPlan=!doM&&/plan/i.test(txt+" "+hdr.join(" "))&&!/analiz/i.test(txt);
  const kind=isPlan?"plan":"obdobje";
  const ys=hdr.map(h=>{const x=String(h).match(/20\d\d/);return x?+x[0]:null});
  let leto=kind==="plan"?Math.max(0,...hdr.map((h,i)=>/plan/i.test(h)?ys[i]||0:0)):(years.length?Math.max(...years.filter(v=>txt.includes(String(v))).concat([0])):0);
  if(!leto)leto=years.length?Math.max(...years):new Date().getFullYear();
  const sh={name,kind,leto,do:doM||12,hdr,ys,aoa,hi,sel:true};sh.cols=guessCols(sh);return sh;
}
function guessCols(sh){
  const {hdr,ys,kind,leto}=sh;const col=(re,yr,not)=>hdr.findIndex((h,i)=>i>0&&re.test(h)&&(!not||!not.test(h))&&(yr==null||ys[i]===yr));
  const c={};
  if(kind==="plan"){c.plan=col(/plan/i,leto);if(c.plan<0)c.plan=col(/plan/i);c.planLani=col(/plan/i,leto-1);c.lani=col(/real/i,leto-1);if(c.lani<0)c.lani=col(/real/i)}
  else{c.plan=col(/plan/i,null,/\//);c.real=col(/.*/,leto,/plan|\/|real/i);c.lani=col(/.*/,leto-1,/plan|\/|real/i)}
  Object.keys(c).forEach(k=>{if(c[k]<0)c[k]=null});return c;
}
function sheetRows(sh){
  const rows=[];let sek="o";
  for(let i=sh.hi+1;i<sh.aoa.length;i++){const r=sh.aoa[i]||[];const lab=typeof r[0]==="string"?r[0].replace(/\s+/g," ").trim():"";
    if(!lab)continue;if(/^(pripravil|ljubljana,)/i.test(lab))break;
    if(/^prihodki$/i.test(lab)){sek="p";continue}
    if(/^stroški$/i.test(lab))continue;
    const num=c=>{if(c==null)return null;const v=r[c];return typeof v==="number"&&isFinite(v)?Math.round(v*100)/100:null};
    const o={naziv:lab,sek,tip:/^skupaj|^ostali stroški|^skupaj celotni/i.test(lab)?"s":/dobiček|izguba/i.test(lab)?"x":"p"};
    ["plan","real","lani","planLani"].forEach(k=>{if(k in sh.cols)o[k]=num(sh.cols[k])});
    if(["plan","real","lani","planLani"].every(k=>o[k]==null))continue;
    if(o.tip==="x")continue;
    rows.push(o)}
  return rows;
}
async function readExcel(file){
  if(!window.XLSX)throw new Error("Branje Excela ni na voljo.");
  const wb=XLSX.read(await file.arrayBuffer(),{type:"array"});
  const sheets=wb.SheetNames.map(n=>parseSheet(n,XLSX.utils.sheet_to_json(wb.Sheets[n],{header:1,raw:true,defval:null}))).filter(sh=>(sh.cols.plan!=null||sh.cols.real!=null)&&sheetRows(sh).length>3);
  if(!sheets.length)throw new Error("V datoteki ni prepoznanih listov s plani ali analizami.");
  // list z več stolpci plana (npr. PLAN 2026 in PLAN 2027) razdeli na en plan za vsako leto
  const out=[];sheets.forEach(sh=>{
    const py=sh.kind==="plan"?[...new Set(sh.hdr.map((h,i)=>i>0&&/plan/i.test(h)&&!/\//.test(h)?sh.ys[i]:null).filter(Boolean))].sort():[];
    if(py.length>1)py.forEach(y=>{const c={...sh,name:sh.name.trim()+" · plan "+y,leto:y};c.cols=guessCols(c);out.push(c)});else out.push(sh)});
  // če je za isto leto in obdobje več variant (npr. 7 %, 8,5 %, 10 %), naj uporabnica izbere sama
  const key=s=>s.kind+"|"+s.leto+"|"+(s.kind==="plan"?"":s.do);const cnt={};out.forEach(s=>cnt[key(s)]=(cnt[key(s)]||0)+1);
  out.forEach(s=>s.sel=cnt[key(s)]===1);
  ui.imp={vir:file.name,sheets:out,sejaId:"",cur:Math.max(0,out.findIndex(s=>s.sel))};render();
  if(Object.values(cnt).some(n=>n>1))toast("V datoteki je več različic za isto leto. Označite tiste, ki jih želite uvoziti.",7000);
}
const colLetter=i=>String.fromCharCode(65+i);
function vImport(){
  const im=ui.imp;const sh=im.sheets[im.cur];const rows=sh.rows||sheetRows(sh);const t=rowTotals(rows,sh.kind==="plan"?"plan":"real");
  const colSel=(k,lab)=>`<label class="fld">${lab}<select data-impcol="${k}"><option value="">–</option>${sh.hdr.map((h,i)=>i?`<option value="${i}" ${sh.cols[k]===i?"selected":""}>${colLetter(i)}: ${esc(h||"(brez naslova)")}</option>`:"").join("")}</select></label>`;
  return `<div class="panel" style="background:var(--accent-soft);border:0" id="impBox"><div class="panel-head"><h3>Uvoz iz datoteke ${esc(im.vir)}</h3><button class="btn ghost" data-act="imp-preklici">Prekliči</button></div>
    ${im.sheets.length>1?`<div class="fld"><span>Listi v datoteki (označite, katere uvozim)</span><div class="checks">${im.sheets.map((s,i)=>`<label><input type="checkbox" data-impsel="${i}" ${s.sel?"checked":""}> <button class="btn ${i===im.cur?"primary":"ghost"} small" data-act="imp-list" data-id="${i}">${esc(s.name)}</button></label>`).join("")}</div></div>`:""}
    <div class="fields"><label class="fld">Vrsta<select data-impf="kind"><option value="plan" ${sh.kind==="plan"?"selected":""}>Letni plan</option><option value="obdobje" ${sh.kind==="obdobje"?"selected":""}>Analiza za obdobje</option></select></label>
      <label class="fld">Leto<input type="text" inputmode="numeric" data-impf="leto" value="${esc(sh.leto)}"></label>
      ${sh.kind==="obdobje"?`<label class="fld">Obdobje<select data-impf="do">${[1,2,3,4,5,6,7,8,9,10,11,12].map(m=>`<option value="${m}" ${sh.do===m?"selected":""}>${OBD_IME(m)}</option>`).join("")}</select></label>`:""}</div>
    <div class="fields">${sh.kind==="plan"?colSel("plan","Stolpec: plan tega leta")+colSel("planLani","Stolpec: plan lani")+colSel("lani","Stolpec: realizacija lani"):colSel("plan","Stolpec: letni plan")+colSel("real","Stolpec: realizacija obdobja")+colSel("lani","Stolpec: isto obdobje lani")}</div>
    <label class="fld">Obravnavano na seji (neobvezno)<select id="imp-seja"><option value="">–</option>${[...S.seje].sort((a,b)=>b.datum.localeCompare(a.datum)).map(s=>`<option value="${s.id}" ${im.sejaId===s.id?"selected":""}>${esc(s.stevilka)}. seja, ${esc(fmtDate(s.datum))}</option>`).join("")}</select></label>
    ${(()=>{const ch=importChecks(sh,rows);return ch.notes.map((n,i)=>`<div class="note warn">${esc(n)}${i===0&&ch.remap?`<label style="display:flex;gap:6px;margin-top:6px"><input type="checkbox" id="imp-remap" ${im.remap!==false?"checked":""}> Primerjaj z veljavnim planom</label>`:""}</div>`).join("")})()}
    <p class="small"><strong>Predogled lista »${esc(sh.name)}«:</strong> ${rows.length} postavk · prihodki ${EUR(t.p)} · odhodki ${EUR(t.o)} · izid ${EUR(t.z)}</p>
    <div class="tablewrap" style="max-height:260px;overflow:auto"><table><thead><tr><th>Postavka</th>${sh.kind==="plan"?"<th class='r'>Plan</th><th class='r'>Plan lani</th><th class='r'>Real. lani</th>":"<th class='r'>Letni plan</th><th class='r'>Realizacija</th><th class='r'>Lani</th>"}</tr></thead><tbody>
    ${rows.map(r=>`<tr${r.tip!=="p"?` style="font-weight:600"`:""}><td>${r.sek==="p"?"<span class='chip good' style='margin-right:6px'>prihodek</span>":""}${esc(r.naziv)}</td>${(sh.kind==="plan"?["plan","planLani","lani"]:["plan","real","lani"]).map(k=>`<td class="r num">${EUR(r[k])}</td>`).join("")}</tr>`).join("")}</tbody></table></div>
    <div class="row"><button class="btn primary" data-act="imp-uvozi">Uvozi označene liste (${im.sheets.filter(s=>s.sel).length})</button><span class="small muted">Obstoječi plan ali obdobje za isto leto se zamenja.</span></div></div>`;
}
function doImport(){
  const im=ui.imp;let n=0;const by={};
  im.sheets.filter(s=>s.sel).forEach(sh=>{const rows=sh.rows||sheetRows(sh);const y=+sh.leto;if(!y)return;
    const key=String(y);const doc=by[key]||(by[key]=strip(S.finance[key]||{}));doc.leto=y;doc.druzbaId=S.druzbaId;
    const meta={rows,vir:im.vir+" · list "+sh.name,uvozeno:new Date().toISOString(),sejaId:im.sejaId||""};
    if(sh.kind!=="plan"&&im.remap!==false){const pd=doc.plan||(S.finance[key]||{}).plan;const ch=importChecks(sh,rows);if(ch.remap&&pd){meta.rows=remapToPlan(rows,pd).rows;meta.vir+=" (primerjano z veljavnim planom; direktorjev plan ohranjen)"}}
    if(sh.kind==="plan"){const old=doc.plan;
      if(old&&old.rows){const om={};old.rows.forEach(r=>om[normN(r.naziv)]=r);meta.rows=rows.map(r=>{const o=om[normN(r.naziv)];return o?{...r,lani:r.lani!=null?r.lani:(o.lani??null),planLani:r.planLani!=null?r.planLani:(o.planLani??null)}:r});
        if(old.vir!==meta.vir)meta.prejsnji={vir:old.vir,uvozeno:old.uvozeno,rows:old.rows}}
      doc.plan=meta}else{doc.obdobja=doc.obdobja||{};doc.obdobja[sh.do]={do:+sh.do,...meta}}n++});
  Object.entries(by).forEach(([y,doc])=>write(fdPath("finance",y),doc));
  const ys=Object.keys(by).map(Number);if(ys.length)ui.leto=Math.max(...ys);ui.obd=null;ui.imp=null;render();toast(`Uvoženih ${n} listov.`);
}
async function finFromDoc(file){
  const prompt=`Iz priloženega dokumenta (poslovni načrt ali analiza poslovanja družbe) izlušči podatke po postavkah.
Vrni JSON objekt: {"vrsta":"plan"|"obdobje","leto":število,"do_meseca":število 1-12 (za letni plan 12),"postavke":[{"naziv":string,"sekcija":"odhodki"|"prihodki","tip":"postavka"|"skupaj","plan":število|null,"real":število|null,"lani":število|null,"plan_lani":število|null}]}
- "plan" = letni plan tekočega leta; "real" = realizacija obdobja (pri letnem planu null); "lani" = realizacija lani (za isto obdobje); "plan_lani" = plan lanskega leta (samo pri letnem planu).
- Vmesne in končne vsote (npr. »skupaj material«, »skupaj odhodki«, »skupaj prihodki«) označi s tip "skupaj". Dobička/izgube ne vključi.
- Zneske vrni kot števila v evrih brez ločil tisočic. Ne izmišljuj podatkov; manjkajoče naj bodo null.`;
  const toRows=j=>(j.postavke||[]).map(p=>({naziv:String(p.naziv||""),sek:p.sekcija==="prihodki"?"p":"o",tip:p.tip==="skupaj"?"s":"p",plan:numOrNull(p.plan),real:numOrNull(p.real),lani:numOrNull(p.lani),planLani:numOrNull(p.plan_lani)})).filter(r=>r.naziv);
  const open=j=>{const kind=j.vrsta==="plan"?"plan":"obdobje";const rows=toRows(j);
    ui.imp={vir:file.name,sejaId:"",cur:0,sheets:[{name:"dokument",kind,leto:+j.leto||ui.leto,do:+j.do_meseca||12,hdr:[],cols:{},rows,sel:true}]};render()};
  if(!LS.get("apiKey","")){ui.manual={kind:"fin",prompt:prompt+"\n\nDokument sem priložila temu sporočilu.\n\nVrni SAMO veljaven JSON.",result:"",open,file:file.name};render();return}
  toast("Claude bere dokument …",15000);
  try{let content;
    if(/\.pdf$/i.test(file.name)){const b64=await new Promise((res,rej)=>{const fr=new FileReader();fr.onload=()=>res(String(fr.result).split(",")[1]);fr.onerror=rej;fr.readAsDataURL(file)});
      content=[{type:"document",source:{type:"base64",media_type:"application/pdf",data:b64}},{type:"text",text:prompt+"\n\nVrni SAMO veljaven JSON."}]}
    else{const t=await readFileText(file);content=prompt+"\n\n<dokument>\n"+t.slice(0,150000)+"\n</dokument>\n\nVrni SAMO veljaven JSON."}
    const {text}=await claude(content,{maxTokens:12000});const mm=text.match(/\{[\s\S]*\}/);open(JSON.parse(mm?mm[0]:text));toast("Preverite predogled in kliknite Uvozi.")}
  catch(e){toast(errMsg(e),6000)}
}
const numOrNull=v=>{if(v==null||v==="")return null;const n=typeof v==="number"?v:parseNum(v);return n!=null&&isFinite(n)?n:null};
function finWord(){
  const y=ui.leto,f=finSum(y,ui.obd||undefined),P=f.period,d=druzba();if(!P){toast("Ni obdobja za poročilo.");return}
  const exp=P.do/12*100;
  const rows=[["Postavka","Letni plan","Realizacija","% plana","Lani","Indeks"],...P.rows.map(r=>[r.naziv,EUR(r.plan),EUR(r.real),r.plan&&r.real!=null?PCT(r.real/r.plan*100):"",EUR(r.lani),r.lani&&r.real!=null?PCT(r.real/r.lani*100):""].map(x=>x==="–"?"":x))];
  const body=wPara(d.naziv,{b:true})+wPara("")+wPara(`POSLOVANJE ${OBD_IME(P.do).toUpperCase()} ${y}`,{b:true,sz:26})+wPara(`Vir: ${P.vir||""}`)+wPara("")+
    wPara(`Prihodki: ${EUR(f.pR)} (${f.pPy?PCT(f.pR/f.pPy*100):"–"} letnega plana; pričakovano ${PCT(exp)}; indeks glede na lani ${f.pL?PCT(f.pR/f.pL*100):"–"}).`)+
    wPara(`Odhodki: ${EUR(f.oR)} (${f.oPy?PCT(f.oR/f.oPy*100):"–"} letnega plana; indeks glede na lani ${f.oL?PCT(f.oR/f.oL*100):"–"}).`)+
    wPara(`Poslovni izid: ${EUR(f.zR)} (plan za obdobje ${EUR(f.zP)}; isto obdobje lani ${EUR(f.zL)}).`)+wPara("")+wTable(rows);
  saveDocx(fname(`Poslovanje_${y}_${OBD_IME(P.do)}`)+".docx",body);
}

/* ---------- DIREKTOR ---------- */
const VIRI={rocno:"Ročni vnos",prihodki:"Iz poslovanja: prihodki",rezultat:"Iz poslovanja: poslovni izid",sklepi:"Realizacija sklepov NS"};
function dirSet(y,fn){const key=String(y);const doc=strip(S.direktor[key]||{kazalniki:[],komentar:""});doc.leto=+y;doc.druzbaId=S.druzbaId;doc.kazalniki=doc.kazalniki||[];fn(doc);write(fdPath("direktor",y),doc)}
function vDirektor(){
  const y=ui.leto,dd=dirData(y),ks=dd.kazalniki||[],sc=dirScore(y),f=finSum(y),d=druzba();
  const wsum=ks.reduce((s,k)=>s+(+k.utez||0),0);
  return `<section class="panel"><div class="panel-head"><h2>Poslovna uspešnost direktorja ${y}</h2><div class="row">${letaSel()}</div></div>
    <p class="lede">Kazalniki s pripisano utežjo. Prihodki, poslovni izid in realizacija sklepov se izračunajo samodejno iz zavihkov Poslovanje in Sklepi${f.last?` (zadnje uvoženo obdobje: ${OBD_IME(f.last)})`:""}; cilj je privzeto sorazmerni del letnega plana za isto obdobje. Doseganje posameznega kazalnika šteje največ do 120 %.</p>
    ${ks.length?`<div class="row" style="gap:24px;align-items:center"><div><div class="score num" style="color:var(--${tone(sc)||"ink"})">${PCT(sc)}</div><div class="small muted">skupna ponderirana ocena doseganja${d.direktor?" · "+esc(d.direktor):""}</div></div>
      ${wsum!==100?`<span class="chip warn">Vsota uteži je ${NUM.format(wsum)} %, ne 100 %</span>`:""}</div>
    <div class="tablewrap"><table><thead><tr><th>Kazalnik</th><th>Vir</th><th class="r">Utež %</th><th class="r">Cilj</th><th class="r">Realizacija</th><th>Doseganje</th><th></th></tr></thead><tbody>
    ${ks.map((k,i)=>{const c=kpiCalc(k,y);const unit=k.vir==="sklepi"?"%":(k.vir==="rocno"?(k.enota||""):"€");
      const show=v=>v==null?"":(unit==="€"?NUM.format(Math.round(v)):(Math.round(v*10)/10).toLocaleString("sl-SI"));
      return `<tr><td style="min-width:200px"><input type="text" id="k-naziv-${i}" data-ki="${i}" data-kf="naziv" value="${esc(k.naziv)}" aria-label="Naziv kazalnika">
        <label class="small muted" style="display:flex;gap:6px;align-items:center;margin-top:4px"><input type="checkbox" id="k-man-${i}" data-ki="${i}" data-kf="manjse" ${k.manjse?"checked":""}>manjše je bolje</label></td>
        <td><select id="k-vir-${i}" data-ki="${i}" data-kf="vir" style="min-width:170px">${Object.entries(VIRI).map(([v,l])=>`<option value="${v}" ${k.vir===v?"selected":""}>${l}</option>`).join("")}</select>
          ${k.vir==="rocno"?`<input type="text" id="k-enota-${i}" data-ki="${i}" data-kf="enota" value="${esc(k.enota||"")}" placeholder="enota (%, €, št.)" style="margin-top:4px" aria-label="Enota">`:""}</td>
        <td><input type="text" inputmode="decimal" id="k-utez-${i}" data-ki="${i}" data-kf="utez" value="${esc(k.utez??"")}" style="text-align:right;width:70px" aria-label="Utež"></td>
        <td><input type="text" inputmode="decimal" id="k-cilj-${i}" data-ki="${i}" data-kf="cilj" value="${esc(k.cilj!=null?show(k.cilj):"")}" placeholder="${c.auto&&c.cilj!=null?esc(show(c.cilj))+" (plan)":""}" style="text-align:right;min-width:110px" aria-label="Cilj"></td>
        <td class="r num">${c.auto?`${c.real==null?"–":esc(show(c.real))} ${unit}<div class="small muted">samodejno</div>`:`<input type="text" inputmode="decimal" id="k-real-${i}" data-ki="${i}" data-kf="realizacija" value="${esc(k.realizacija!=null?show(k.realizacija):"")}" style="text-align:right;min-width:100px" aria-label="Realizacija">`}</td>
        <td style="min-width:130px"><div class="num small" style="margin-bottom:4px">${PCT(c.dos)}</div><div class="meter ${tone(c.dos)}"><b style="width:${Math.min(c.dos||0,120)/1.2}%"></b></div></td>
        <td><button class="btn ghost" data-act="kpi-brisi" data-id="${i}" aria-label="Odstrani kazalnik">✕</button></td></tr>`}).join("")}</tbody></table></div>
    <div class="row"><button class="btn" data-act="kpi-dodaj">Dodaj kazalnik</button></div>`
    :emptyBox("Kazalniki še niso določeni","Začnite s predlaganim naborom (prihodki, poslovni izid, realizacija sklepov NS in en ročni kazalnik) in uteži prilagodite merilom iz pogodbe direktorja.",`<div class="row"><button class="btn primary" data-act="kpi-privzeti">Uporabi predlagane kazalnike</button><button class="btn" data-act="kpi-dodaj">Dodaj prazen kazalnik</button></div>`)}
  </section>
  ${ks.length?`<section class="panel"><h3>Mnenje nadzornega sveta</h3>
    <label class="fld">Komentar in ugotovitve NS (vključi se v poročilo)<textarea id="dir-kom" rows="4" placeholder="npr. vzroki odstopanj, izredni dogodki, ocena vodenja">${esc(dd.komentar||"")}</textarea></label>
    <div class="row"><button class="btn primary ${ui.busy.dir?"busy":""}" data-act="dir-porocilo" ${ui.busy.dir?"disabled":""}>${ui.busy.dir?"Pišem poročilo ":"Pripravi poročilo o uspešnosti"}</button>
      ${ui.dirPorocilo&&!ui.busy.dir?`<button class="btn" data-act="dir-word">Prenesi Word</button><button class="btn ghost" data-act="kopiraj" data-id="dir-por">Kopiraj</button>`:""}</div>
    ${ui.manual&&ui.manual.kind==="dir"?manualBox():""}
    ${ui.dirPorocilo||ui.busy.dir?`<textarea class="doc" id="dir-por" style="min-height:320px">${esc(ui.dirPorocilo)}</textarea>`:""}
    <p class="small muted">Poročilo je osnova za točko dnevnega reda o oceni direktorja in za izračun variabilnega dela plačila po pogodbi.</p></section>`:""}`;
}
async function dirPorocilo(){
  const y=ui.leto,dd=dirData(y),f=finSum(y),d=druzba();
  const kpi=(dd.kazalniki||[]).map(k=>{const c=kpiCalc(k,y);return {kazalnik:k.naziv,vir:VIRI[k.vir],utez:k.utez,cilj:c.cilj,realizacija:c.real,doseganje_odstotkov:c.dos!=null?Math.round(c.dos*10)/10:null,manjse_je_bolje:!!k.manjse}});
  const sc=dirScore(y);
  const prompt=`Pripravi poročilo nadzornega sveta o poslovni uspešnosti direktorja družbe ${d.naziv}${d.direktor?" ("+d.direktor+")":""} za leto ${y}${f.last?", obdobje "+OBD_IME(f.last):""}.
Uporabi samo spodnje podatke, nič ne izmišljuj. Formalna knjižna slovenščina, 250–450 besed, navadno besedilo brez markdown. Struktura:
1) uvod (namen, obdobje, podlaga), 2) doseganje po kazalnikih z zneski in odstotki, 3) skupna ponderirana ocena, 4) ugotovitve NS (iz komentarja), 5) predlog sklepa NS v oglatih oklepajih [PREDLOG SKLEPA: …].
Zneske piši v slovenskem zapisu (npr. 1.250.000 €).

Podatki:
${JSON.stringify({obdobje:f.last?OBD_IME(f.last):null,prihodki:{sorazmerni_plan_obdobja:f.pP,realizacija:f.pR,isto_obdobje_lani:f.pL,letni_plan:f.pPy},odhodki:{sorazmerni_plan_obdobja:f.oP,realizacija:f.oR,isto_obdobje_lani:f.oL,letni_plan:f.oPy},poslovni_izid:{sorazmerni_plan_obdobja:f.zP,realizacija:f.zR,isto_obdobje_lani:f.zL,letni_plan:f.zPy},kazalniki:kpi,skupna_ocena_odstotkov:sc!=null?Math.round(sc*10)/10:null,komentar_NS:dd.komentar||""},null,1)}`;
  if(!LS.get("apiKey","")){ui.manual={kind:"dir",prompt,result:""};render();return}
  ui.busy.dir=true;ui.dirPorocilo="";render();
  try{const r=await claude(prompt,{maxTokens:4000,onText:({text})=>{ui.dirPorocilo=text;const t=$("#dir-por");if(t)t.value=text}});ui.dirPorocilo=r.text||ui.dirPorocilo}
  catch(e){toast(errMsg(e),6000)}
  ui.busy.dir=false;render();
}

/* ---------- PREDLOGE ---------- */
function vPredloge(){
  const list=[...S.predloge].sort((a,b)=>(b.datum||"").localeCompare(a.datum||""));
  return `<section class="panel"><div class="panel-head"><h2>Pretekli zapisniki</h2><div class="row"><label class="btn primary" for="predlogaFile">Naloži zapisnike (.docx, .txt)</label><input type="file" id="predlogaFile" accept=".docx,.txt,.md" multiple hidden><button class="btn" data-act="predloga-prilepi">Prilepi besedilo</button></div></div>
    <p class="lede">Ti zapisniki so vzorec za obliko, slog in oštevilčenje sklepov v novih osnutkih. Dovolj so dva do trije dobri, nedavni zapisniki. Datoteke .doc in PDF najprej shranite kot .docx.</p>
    ${ui.novaPredloga?`<div class="panel" style="background:var(--sunk);border:0"><label class="fld">Naziv<input type="text" id="np-naziv" placeholder="npr. Zapisnik 11. seje, 18. 6. 2026"></label><label class="fld">Besedilo zapisnika<textarea id="np-bes" rows="10"></textarea></label>
      <div class="row"><button class="btn primary" data-act="predloga-shrani">Shrani</button><button class="btn ghost" data-act="predloga-preklici">Prekliči</button></div></div>`:""}
    ${list.length?`<div class="list">${list.map(p=>`<div class="item" style="flex-direction:column;align-items:stretch;gap:8px"><div class="row" style="justify-content:space-between"><div class="main"><strong>${esc(p.naziv)}</strong><div class="small muted">${NUM.format((p.besedilo||"").length)} znakov · dodano ${esc(fmtDate((p.datum||"").slice(0,10)))}</div></div>
      <div class="row"><button class="btn ghost" data-act="predloga-pokazi" data-id="${p.id}">${ui.predlogaOdprta===p.id?"Skrij":"Pokaži"}</button><button class="btn danger ${ui.confirm==="p-"+p.id?"armed":""}" data-act="predloga-brisi" data-id="${p.id}">${ui.confirm==="p-"+p.id?"Potrdite izbris":"Izbriši"}</button></div></div>
      ${ui.predlogaOdprta===p.id?`<div class="pre">${esc(p.besedilo)}</div>`:""}</div>`).join("")}</div>`
    :emptyBox("Ni naloženih zapisnikov","Naložite nekaj preteklih zapisnikov sej NS. Osnutki novih zapisnikov bodo sledili njihovi strukturi in ustaljenim formulacijam.","")}
  </section>`;
}
async function readFileText(f){
  const n=f.name.toLowerCase();
  if(n.endsWith(".docx")){const r=await mammoth.extractRawText({arrayBuffer:await f.arrayBuffer()});return r.value}
  if(n.endsWith(".doc")||n.endsWith(".pdf"))throw new Error(f.name+": shranite kot .docx ali .txt");
  return await f.text();
}
const MAXC=110000;

/* ---------- NASTAVITVE ---------- */
function vNastavitve(){
  const d=druzba();const key=LS.get("apiKey","");const model=LS.get("model","claude-sonnet-5-5");
  const acc=Sync.account;
  const druzbeHtml=`<section class="panel"><h2>Družbe</h2><p class="lede">Za vsako družbo, v kateri ste v nadzornem svetu, so podatki ločeni. Med družbami preklapljate v glavi aplikacije.</p>
    ${S.druzbe.length?`<div class="list">${S.druzbe.map(x=>`<div class="item"><div class="main"><strong>${esc(x.naziv||"Brez naziva")}</strong>${x.id===S.druzbaId?` <span class="chip acc">izbrana</span>`:""}</div>
      <div class="row">${x.id!==S.druzbaId?`<button class="btn" data-act="druzba-preklopi" data-id="${x.id}">Preklopi</button>`:""}<button class="btn ghost danger ${ui.confirm==="dr-"+x.id?"armed":""}" data-act="druzba-brisi" data-id="${x.id}">${ui.confirm==="dr-"+x.id?"Izbriše vse podatke družbe – potrdite":"Izbriši"}</button></div></div>`).join("")}</div>`:""}
    <div class="row"><input type="text" id="nd-naziv" placeholder="Naziv nove družbe" style="max-width:340px"><button class="btn" data-act="druzba-dodaj">Dodaj družbo</button></div></section>`;
  if(!S.druzba)return druzbeHtml+vNastavitveSplosno();
  return druzbeHtml+`<section class="panel"><h2>${esc(d.naziv||"Družba")}: podatki in nadzorni svet</h2><p class="lede">Ti podatki se uporabijo v vabilih, zapisnikih in poročilih te družbe.</p>
    <div class="fields"><label class="fld">Naziv družbe<input type="text" id="n-naziv" value="${esc(d.naziv)}"></label><label class="fld">Naslov sedeža<input type="text" id="n-naslov" value="${esc(d.naslov)}"></label></div>
    <div class="fields"><label class="fld">Direktor<input type="text" id="n-direktor" value="${esc(d.direktor)}"></label><label class="fld">E-pošta direktorja<input type="email" id="n-dirmail" value="${esc(d.direktorMail)}" placeholder="za vabila v vednost"></label><label class="fld">Običajni kraj sej<input type="text" id="n-kraj" value="${esc(d.kraj)}" placeholder="npr. sejna soba na sedežu družbe"></label></div>
    <h3>Člani nadzornega sveta</h3>
    ${d.clani.map((c,i)=>`<div class="fields"><label class="fld">Ime in priimek<input type="text" id="n-cl-ime-${i}" value="${esc(c.ime)}"></label><label class="fld">Funkcija<input type="text" id="n-cl-fun-${i}" value="${esc(c.funkcija)}"></label><label class="fld">E-pošta<input type="email" id="n-cl-mail-${i}" value="${esc(c.mail||"")}" placeholder="za vabila"></label></div>`).join("")}
    <div class="row"><button class="btn ghost" data-act="clan-dodaj">+ Dodaj člana</button></div>
    <div class="fld"><span>Wordova predloga za zapisnik</span><div class="row">${(S.druzba||{}).wordPredloga?`<span class="chip good">${esc(S.druzba.wordPredlogaIme||"naložena")}</span><button class="btn ghost small ${ui.confirm==="pw"?"danger armed":""}" data-act="predloga-word-brisi">${ui.confirm==="pw"?"Potrdite":"Odstrani"}</button>`:`<span class="small muted">ni naložena</span>`}
      <label class="btn" for="wordTplFile">${(S.druzba||{}).wordPredloga?"Zamenjaj":"Naloži"} (.docx)</label><input type="file" id="wordTplFile" accept=".docx" hidden></div>
      <span class="small muted">Naložite enega od svojih dosedanjih zapisnikov. Aplikacija iz njega prevzame glavo z logotipom, pisavo, naslove točk, oštevilčenje, nogo in robove; vsebina se ne uporabi.</span></div>
    <label class="fld">Moja pravila za zapisnik (vsako pravilo v svojo vrstico)<textarea id="n-pravila" rows="4" placeholder="npr. Sklepe označi kot »Sklep št. 12/3«.&#10;Razpravo pri vsaki točki povzemi v največ treh stavkih.&#10;Na koncu navedi uro zaključka seje.">${esc(d.pravila)}</textarea></label>
    <div class="row"><button class="btn primary" data-act="nastavitve-shrani">Shrani podatke družbe</button></div>
  </section>`+vNastavitveSplosno();
}
function vNastavitveSplosno(){
  const key=LS.get("apiKey","");const model=LS.get("model","claude-sonnet-5-5");const acc=Sync.account;
  return `<section class="panel"><div class="panel-head"><h2>OneDrive</h2>${acc?`<span class="chip good">Povezano</span>`:`<span class="chip">Ni povezano</span>`}</div>
    <p class="lede">Podatki so vedno shranjeni na tej napravi. Ko se prijavite v OneDrive, se samodejno usklajujejo med računalnikom in telefonom (datoteka ${FILE} v mapi Aplikacije → Nadzorni svet).</p>
    ${acc?`<p><strong>${esc(acc.username||acc.name||"")}</strong>${Sync.last?` <span class="muted small">· zadnja uskladitev ${esc(new Date(Sync.last).toLocaleString("sl-SI"))}</span>`:""}</p>
      ${Sync.state==="err"?`<p class="small" style="color:var(--bad)">${esc(Sync.msg)}</p>`:""}
      <div class="row"><button class="btn primary" data-act="od-sync">Uskladi zdaj</button>${Sync.state==="expired"?`<button class="btn primary" data-act="od-prijava">Prijavi se znova</button>`:""}<button class="btn ghost" data-act="od-odjava">Odjava</button></div>`
    :`<div class="row"><button class="btn primary" data-act="od-prijava" ${Sync.clientId()?"":"disabled"}>Prijava z Microsoftovim računom</button></div>
      ${Sync.clientId()?"":`<p class="small muted">Za prijavo potrebujete Client ID iz registracije aplikacije pri Microsoftu.</p>`}`}
    <details class="small" ${Sync.clientId()?"":"open"}><summary style="cursor:pointer">Napredno: Client ID</summary>
      <div class="row" style="margin-top:8px"><input type="text" id="n-client" value="${esc(LS.get("clientId","")||"")}" placeholder="${esc((window.NS_CONFIG||{}).CLIENT_ID||"xxxxxxxx-xxxx-xxxx-xxxx-xxxxxxxxxxxx")}" style="max-width:380px"><button class="btn" data-act="client-shrani">Shrani</button></div>
      <label class="fld" style="margin-top:8px;max-width:380px">Imenik (domena službenega Microsoft 365, npr. podjetje.si)<input type="text" id="n-tenant" value="${esc(LS.get("tenant","")||"")}" placeholder="pusti prazno za osebni račun"></label></details>
  </section>
  ${vZaklep()}
  ${vKoledar()}

  <section class="panel"><h2>Claude</h2>
    <p class="lede">Brez ključa aplikacija pripravi navodilo, ki ga prilepite v svojo aplikacijo Claude, odgovor pa prilepite nazaj. Z API ključem Claude piše neposredno v aplikaciji (plačilo po porabi). Ključ ustvarite na console.anthropic.com (API keys). Shrani se samo na tej napravi, zato ga vpišite na računalniku in na telefonu.</p>
    <div class="fields"><label class="fld">API ključ<input type="password" id="n-key" value="${esc(key)}" placeholder="sk-ant-..." autocomplete="off"></label>
      <label class="fld">Model<select id="n-model">${Object.entries(MODELS).map(([k,l])=>`<option value="${k}" ${model===k?"selected":""}>${l}</option>`).join("")}</select></label></div>
    <div class="row"><button class="btn primary" data-act="key-shrani">Shrani</button><button class="btn ${ui.busy.key?"busy":""}" data-act="key-test" ${key&&!ui.busy.key?"":"disabled"}>Preizkusi ključ</button></div>
  </section>

  <section class="panel"><div class="panel-head"><h2>Soniox – sprotni prepis seje</h2>${LS.get("sonioxKey","")?(LS.get("sonioxOn",true)!==false?`<span class="chip good">Vklopljeno</span>`:`<span class="chip">Izklopljeno</span>`):`<span class="chip">Ni ključa</span>`}</div>
    <p class="lede">Z ključem Soniox se med snemanjem seje prepis piše sam, z ločenimi govorci, in se shrani v korak 4. Prepisa posnetka v Wordu ni več treba delati. Ključ ustvarite na console.soniox.com (API keys); shrani se samo na tej napravi, zato ga vpišite na računalniku in na telefonu. Zvok seje se med snemanjem pošilja Sonioxu v prepis.</p>
    <div class="fields"><label class="fld">Soniox API ključ<input type="password" id="n-sxkey" value="${esc(LS.get("sonioxKey",""))}" autocomplete="off" placeholder="prilepite ključ"></label>
      <label class="fld">Model<input type="text" id="n-sxmodel" value="${esc(LS.get("sonioxModel","stt-rt-v6"))}"></label>
      <label class="fld">Obdelava zvoka<select id="n-sxreg"><option value="us" ${LS.get("sonioxRegion","us")!=="eu"?"selected":""}>ZDA (privzeto)</option><option value="eu" ${LS.get("sonioxRegion","us")==="eu"?"selected":""}>EU – potreben ključ iz projekta v EU</option></select></label></div>
    <p class="small muted">Za obdelavo v EU morate pri Sonioxu imeti projekt v regiji EU (zahtevate ga pri sales@soniox.com) in vpisati ključ iz tega projekta. Ključ iz ameriškega projekta v EU ne deluje in obratno.</p>
    <div class="checks"><label><input type="checkbox" id="n-sxon" ${LS.get("sonioxOn",true)!==false?"checked":""}>Med snemanjem sproti prepisuj</label></div>
    <div class="row"><button class="btn primary" data-act="sx-shrani">Shrani</button><button class="btn ${ui.busy.sx?"busy":""}" data-act="sx-test" ${LS.get("sonioxKey","")&&!ui.busy.sx?"":"disabled"}>Preizkusi ključ</button></div>
  </section>

  <section class="panel"><h2>Varnostna kopija</h2>
    <p class="lede">Izvoz podatkov vseh družb v datoteko (brez zvočnih posnetkov). Z uvozom lahko prenesete tudi podatke iz različice aplikacije v Claudu; obstoječi podatki se ohranijo.</p>
    <div class="row"><button class="btn" data-act="izvozi">Izvozi podatke</button><label class="btn" for="uvozFile">Uvozi podatke</label><input type="file" id="uvozFile" accept=".json,application/json" hidden></div>
    ${vBackupOd()}
  </section>

  <section class="panel"><h3>Namestitev</h3>
    <ul class="small" style="margin:0;padding-left:20px;display:flex;flex-direction:column;gap:4px;max-width:75ch">
      <li><strong>Windows:</strong> v Edgeu ali Chromu kliknite ikono za namestitev v naslovni vrstici ali gumb »Namesti aplikacijo« zgoraj.</li>
      <li><strong>iPhone:</strong> v Safariju tapnite Deli → Dodaj na začetni zaslon. Odpirajte jo vedno z ikone na začetnem zaslonu.</li>
    </ul>
    <p class="small muted">Različica 4.4 · ${isStandalone()?"nameščena aplikacija":"v brskalniku"}</p>
  </section>`;
}

/* ---------- uvoz / izvoz ---------- */
function exportData(){
  const col={};COLS.forEach(c=>{col[c]=Object.fromEntries(Object.entries(D.col[c]||{}).filter(([,r])=>r&&!r._d))});
  saveFile(`Nadzorni_svet_podatki_${today()}.json`,new Blob([JSON.stringify({format:"nadzorni-svet",verzija:2,izvozeno:new Date().toISOString(),col},null,1)],{type:"application/json"}));
}
function importData(j){
  if(!j||(j.format!=="ns-vpl"&&j.format!=="nadzorni-svet"))throw new Error("To ni izvoz aplikacije Nadzorni svet.");
  const now=Date.now();let n=0;const inc={v:1,col:{}};COLS.forEach(c=>inc.col[c]={});
  if(j.verzija>=2&&j.col){COLS.forEach(c=>Object.entries(j.col[c]||{}).forEach(([k,r])=>{const ex=D.col[c][k];if(ex&&!ex._d&&(ex._u||0)>=(r._u||0))return;inc.col[c][k]={...r,_u:Math.max(r._u||0,now)};n++}))}
  else{ // izvoz iz različice v Claudu: ena družba
    const naziv=(j.druzba&&j.druzba.naziv)||"Uvožena družba";
    let did=(S.druzbe.find(d=>(d.naziv||"").trim().toLowerCase()===naziv.trim().toLowerCase())||{}).id;
    if(!did){did=uid();inc.col.druzbe[did]={...strip(j.druzba||{}),naziv,_u:now};n++}
    const put=(c,id,rec)=>{if(!id||!rec)return;const ex=D.col[c][id];if(ex&&!ex._d)return;inc.col[c][id]={...strip(rec),...(c==="prepisi"?{}:{druzbaId:did}),_u:now};n++};
    PER_DRUZBA.forEach(c=>(j[c]||[]).forEach(r=>put(c,r.id,r)));
    ["finance","direktor"].forEach(c=>Object.entries(j[c]||{}).forEach(([y,v])=>put(c,did+"_"+y,{...v,leto:+y})));
    Object.entries(j.prepisi||{}).forEach(([k,v])=>put("prepisi",k,v));
    LS.set("druzba",did);
  }
  D=merge(D,inc).out;derive();persistNow();Sync.soon();render();
  return n;
}

/* =========================================================
   DODATKI: pametni uvoz, paket gradiva, vprašanja, izbris posnetkov,
   zaklep zapisnika, poročilo skupščini, koledar
   ========================================================= */
const STOP=new Set(["za","in","na","s","z","do","od","ter","dejavnost","tekoči","tekoci","odpis","st","prom","storitve","pl","inv"]);
const toks=s=>normN(s).split(" ").filter(w=>w&&!STOP.has(w));
function simN(a,b){const A=new Set(toks(a)),B=new Set(toks(b));if(!A.size||!B.size)return 0;let n=0;A.forEach(x=>{if(B.has(x))n++});return n/Math.min(A.size,B.size)}
/* Postavke analize poveže s postavkami veljavnega plana; vrne {rows, n, nUjem} */
function remapToPlan(rows,planDoc){
  const cur=(planDoc&&planDoc.rows)||[];if(!cur.length)return {rows,n:0};
  const prej=(planDoc.prejsnji&&planDoc.prejsnji.rows)||[];
  const byName=(r,list)=>list.find(x=>x.sek===r.sek&&normN(x.naziv)===normN(r.naziv));
  const byFuzzy=(r,list)=>{let best=null,bs=0;list.forEach(x=>{if(x.sek!==r.sek||x.tip!==r.tip)return;const s=simN(r.naziv,x.naziv);if(s>bs){bs=s;best=x}});return bs>=0.5?best:null};
  const seqMatch=(list)=>{let j=0;const m=new Map();rows.forEach(r=>{if(r.plan==null)return;for(let t=j;t<list.length;t++){const x=list[t];if(x.sek===r.sek&&x.plan!=null&&Math.abs(x.plan-r.plan)<0.5){m.set(r,x);j=t+1;return}}});return m};
  const mPrej=prej.length?seqMatch(prej):new Map(),mCur=seqMatch(cur);let n=0;
  const out=rows.map(r=>{let t=byName(r,cur)||mCur.get(r);
    if(!t&&mPrej.get(r)){const p=mPrej.get(r);t=byName(p,cur)||byFuzzy(p,cur)}
    if(!t)t=byFuzzy(r,cur);
    const o={...r,planAnaliza:r.planAnaliza!=null?r.planAnaliza:r.plan};if(t){o.plan=t.plan;n++}else o.plan=null;return o});
  return {rows:out,n};
}
/* opozorila pri uvozu obdobja */
function importChecks(sh,rows){
  const notes=[];if(sh.kind!=="obdobje")return {notes};
  const y=+sh.leto,F=finDoc(y);const tA=rowTotals(rows,"plan");
  let remap=false;
  if(F&&F.plan){const tP=rowTotals(F.plan.rows,"plan");
    if(tA.p!=null&&tP.p!=null&&(Math.abs(tA.p-tP.p)>0.5||Math.abs((tA.o||0)-(tP.o||0))>0.5)){remap=true;
      notes.push(`Plan v analizi (prihodki ${EUR(tA.p)}, odhodki ${EUR(tA.o)}) se razlikuje od veljavnega plana ${y} (prihodki ${EUR(tP.p)}, odhodki ${EUR(tP.o)}). Pri uvozu se realizacija primerja z veljavnim planom, direktorjev plan pa se ohrani pri vsaki postavki.`)}}
  const prev=finPeriods(y-1).find(p=>p.do===+sh.do);
  if(prev){const a=rowTotals(rows,"lani"),b=rowTotals(prev.rows,"real");
    if(a.p!=null&&b.p!=null&&(Math.abs(a.p-b.p)>0.5||Math.abs((a.o||0)-(b.o||0))>0.5))
      notes.push(`Podatki za ${OBD_IME(+sh.do)} ${y-1} v tej analizi (prihodki ${EUR(a.p)}, odhodki ${EUR(a.o)}, izid ${EUR(a.z)}) se razlikujejo od lani uvožene realizacije (prihodki ${EUR(b.p)}, odhodki ${EUR(b.o)}, izid ${EUR(b.z)}). Lanski podatki so bili verjetno naknadno popravljeni – smiselno je vprašati direktorja.`)}
  return {notes,remap};
}

/* ---------- skupni gradnik Worda (po predlogi, če obstaja) ---------- */
const wBreak='<w:p><w:r><w:br w:type="page"/></w:r></w:p>';
function wHead(t,T){return zPara(zRuns(t,{b:true,u:!T||!T.head}),{style:T&&T.head||undefined})}
function wTbl(rows,opt={}){
  const n=rows[0].length;const b=`<w:tblBorders>${["top","left","bottom","right","insideH","insideV"].map(x=>`<w:${x} w:val="single" w:sz="4" w:space="0" w:color="999999"/>`).join("")}</w:tblBorders>`;
  return `<w:tbl><w:tblPr><w:tblW w:w="5000" w:type="pct"/>${b}<w:tblCellMar><w:left w:w="70" w:type="dxa"/><w:right w:w="70" w:type="dxa"/></w:tblCellMar></w:tblPr><w:tblGrid>${Array(n).fill('<w:gridCol/>').join("")}</w:tblGrid>
  ${rows.map((r,ri)=>`<w:tr>${r.map((c,ci)=>`<w:tc><w:tcPr>${ri===0?'<w:shd w:val="clear" w:color="auto" w:fill="E7ECE9"/>':""}</w:tcPr><w:p><w:pPr><w:spacing w:after="0"/>${ci>0&&opt.num?'<w:jc w:val="right"/>':""}</w:pPr>${zRuns(String(c??""),{b:ri===0||(opt.bold&&opt.bold(ri))}).replace(/<w:rPr>/g,'<w:rPr><w:sz w:val="18"/>')}</w:p></w:tc>`).join("")}</w:tr>`).join("")}</w:tbl><w:p/>`;
}
function textParas(text){return String(text||"").replace(/\r/g,"").split("\n").map(l=>{const t=l.trim();if(!t)return "<w:p/>";
  const head=t.length<110&&/[A-ZČŠŽ]/.test(t)&&t===t.toUpperCase()&&!/^\d/.test(t);return zPara(zRuns(t,{b:head}),{jc:head?undefined:"both"})}).join("")}
async function tplInfo(){const dr=S.druzba||{};if(!dr.wordPredloga||!window.JSZip)return null;
  const zip=await JSZip.loadAsync(dr.wordPredloga,{base64:true});const x=await zip.file("word/document.xml").async("string");return {zip,T:analyseTpl(x)}}
async function saveBodyDocx(filename,build){
  const t=await tplInfo();
  if(t){const body=build(t.T);t.zip.file("word/document.xml",t.T.root+"<w:body>"+body+t.T.sect+"</w:body></w:document>");
    await saveFile(filename,await t.zip.generateAsync({type:"blob",mimeType:"application/vnd.openxmlformats-officedocument.wordprocessingml.document"}));return}
  const T={head:null,drawing:null,labInd:'w:left="1416" w:hanging="1416"'};
  await saveDocx(filename,build(T));
}
function letterhead(T){const d=druzba();const L=[d.naziv,"Nadzorni svet",...(d.naslov?d.naslov.split(/,\s*/):[])].filter(Boolean);
  return L.map((l,i)=>zPara(zRuns(l,{b:true})+(i===1&&T.drawing?T.drawing:""))).join("")+"<w:p/><w:p/>"}

/* ---------- 2: vprašanja za direktorja ---------- */
function vprasanjaPrompt(y,P){
  const f=finSum(y,P.do),d=druzba(),exp=P.do/12;
  const odst=(P.rows||[]).filter(r=>r.tip==="p"&&r.plan>0&&r.real!=null).map(r=>({postavka:r.naziv,sekcija:r.sek==="p"?"prihodki":"odhodki",letni_plan:r.plan,realizacija:r.real,delez_plana_odst:Math.round(r.real/r.plan*1000)/10,isto_obdobje_lani:r.lani}))
    .filter(x=>Math.abs(x.delez_plana_odst-exp*100)>15).sort((a,b)=>Math.abs(b.realizacija-b.letni_plan*exp)-Math.abs(a.realizacija-a.letni_plan*exp)).slice(0,15);
  const prev=finPeriods(y-1).find(p=>p.do===P.do);const a=rowTotals(P.rows,"lani"),b=prev?rowTotals(prev.rows,"real"):null;
  const F=finDoc(y);
  return `Si izkušen član nadzornega sveta slovenske družbe ${d.naziv}. Na podlagi spodnjih podatkov o poslovanju za obdobje ${OBD_IME(P.do)} ${y} pripravi seznam konkretnih vprašanj, ki naj jih nadzorni svet zastavi direktorju${d.direktor?" ("+d.direktor+")":""} na seji.
Pravila:
- 8 do 15 vprašanj, oštevilčenih, vsako v eni ali dveh povedih, vljudno in stvarno, v knjižni slovenščini.
- Najprej vprašanja o največjih odstopanjih od plana (z zneski in odstotki), nato o spremembah glede na lani, nato o morebitnih neskladjih v podatkih.
- Pri vsakem vprašanju v oklepaju navedi podatek, na katerega se nanaša.
- Ne izmišljuj podatkov; ne dodajaj uvodov ali zaključkov. Vrni samo seznam, brez markdown.

Podatki:
${JSON.stringify({obdobje:OBD_IME(P.do)+" "+y,pricakovani_delez_letnega_plana_odst:Math.round(exp*1000)/10,prihodki:{realizacija:f.pR,letni_plan:f.pPy,isto_obdobje_lani:f.pL},odhodki:{realizacija:f.oR,letni_plan:f.oPy,isto_obdobje_lani:f.oL},poslovni_izid:{realizacija:f.zR,sorazmerni_plan:f.zP,isto_obdobje_lani:f.zL},
  vecja_odstopanja_po_postavkah:odst,
  neskladje_lanskih_podatkov:b&&a.p!=null&&(Math.abs(a.p-b.p)>0.5||Math.abs((a.o||0)-(b.o||0))>0.5)?{v_tej_analizi:a,v_lanski_analizi:b}:null,
  plan_spremenjen:F&&F.plan&&F.plan.prejsnji?{veljavni:rowTotals(F.plan.rows,"plan"),prejsnji:rowTotals(F.plan.prejsnji.rows,"plan"),vir:F.plan.vir}:null},null,1)}`;
}
function saveVprasanja(y,dm,text){const k=String(y);const doc=strip(S.finance[k]);if(!doc.obdobja||!doc.obdobja[dm])return;doc.obdobja[dm].vprasanja=text;doc.obdobja[dm].vprasanjaDatum=new Date().toISOString();write(fdPath("finance",y),doc)}
async function pripraviVprasanja(){
  const y=ui.leto,P=finSum(y,ui.obd||undefined).period;if(!P)return;const prompt=vprasanjaPrompt(y,P);
  if(!LS.get("apiKey","")){ui.manual={kind:"vpr",prompt,result:"",y,dm:P.do};render();return}
  ui.busy.vpr=true;render();
  try{const r=await claude(prompt,{maxTokens:3000});saveVprasanja(y,P.do,r.text.trim());toast("Vprašanja so pripravljena.")}catch(e){toast(errMsg(e),6000)}
  ui.busy.vpr=false;render();
}
function vVprasanja(y,P){
  const has=P.vprasanja;
  return `<div class="panel" style="background:var(--sunk);border:0"><div class="panel-head"><h3>Vprašanja za direktorja</h3>
    <button class="btn ${ui.busy.vpr?"busy":""}" data-act="vpr-pripravi" ${ui.busy.vpr?"disabled":""}>${ui.busy.vpr?"Pripravljam ":has?"Pripravi znova":"Pripravi vprašanja"}</button></div>
    ${ui.manual&&ui.manual.kind==="vpr"?manualBox():""}
    ${has?`<textarea id="vpr-text" rows="10">${esc(P.vprasanja)}</textarea><p class="small muted">Vprašanja lahko urejate; shranijo se sama in so vključena v paket gradiva za sejo.</p>`
    :`<p class="small muted">Claude iz te analize pripravi vprašanja o največjih odstopanjih, spremembah glede na lani in neskladjih v podatkih.</p>`}</div>`;
}

/* ---------- 1: paket gradiva za sejo ---------- */
function latestPeriod(beforeDate){let best=null;Object.values(S.finance).forEach(F=>Object.values(F.obdobja||{}).forEach(p=>{
  const k=F.leto*100+p.do;if(beforeDate&&p.uvozeno&&p.uvozeno.slice(0,10)>beforeDate)return;if(!best||k>best.k)best={k,y:F.leto,p}}));return best}
async function paketGradiva(){
  const s=ui.draft;const d=druzba();
  const prev=[...S.seje].filter(x=>x.datum<s.datum&&x.id!==s.id).sort((a,b)=>b.datum.localeCompare(a.datum))[0];
  const sk=S.sklepi.filter(k=>k.status!=="brezpredmeten"&&(isOpen(k)||(prev&&k.sejaId===prev.id))).sort((a,b)=>(a.rok||"9999").localeCompare(b.rok||"9999"));
  const seje=Object.fromEntries(S.seje.map(x=>[x.id,x]));
  const lp=latestPeriod();
  await saveBodyDocx(fname(`Gradivo_${s.stevilka}_seja_NS_${s.datum}`)+".docx",T=>{
    let b="";const vab=(s.vabilo||sestaviVabilo()).replace(/\r/g,"");const cut=vab.indexOf("\n\n");
    b+=letterhead(T)+textParas(cut>0&&cut<300?vab.slice(cut+2):vab);
    // kazalo
    b+=wBreak+letterhead(T)+zPara(zRuns(`GRADIVO ZA ${s.stevilka}. SEJO NADZORNEGA SVETA`,{b:true}),{jc:"center"})+zPara(zRuns(fmtDateLong(s.datum)),{jc:"center"})+"<w:p/>";
    const parts=[];if(prev&&prev.zapisnik)parts.push(`Osnutek zapisnika ${prev.stevilka}. seje NS`);parts.push("Pregled realizacije sklepov NS");if(lp)parts.push(`Povzetek poslovanja ${OBD_IME(lp.p.do)} ${lp.y}`);if(lp&&lp.p.vprasanja)parts.push("Vprašanja za direktorja");
    parts.forEach((p,i)=>b+=zPara(zRuns(`${i+1}. ${p}`)));
    if(prev&&prev.zapisnik){b+=wBreak+zapisnikBody(prev.zapisnik,T)}
    b+=wBreak+wHead("PREGLED REALIZACIJE SKLEPOV NADZORNEGA SVETA",T)+zPara(zRuns("Stanje na dan "+fmtDate(today())))+"<w:p/>";
    const st=sklepStats();b+=zPara(zRuns(`Odprtih ali v izvajanju: ${st.odprti}, od tega s preteklim rokom: ${st.zapadli}. Realiziranih skupaj: ${st.realizirani}.`),{jc:"both"});
    b+=wTbl([["Oznaka","Sklep","Zadolžen","Rok","Status","Realizacija"],...sk.map(k=>[(k.oznaka||"")+(seje[k.sejaId]?` (${seje[k.sejaId].stevilka}. seja)`:""),k.besedilo,k.zadolzen||"",k.rok?fmtDate(k.rok):"",(SKLEP_ST[k.status]||SKLEP_ST.odprt)[0]+(isOverdue(k)?" – rok pretekel":""),k.porocilo||""])]);
    if(lp){const P=lp.p,y=lp.y,f=finSum(y,P.do),exp=P.do/12*100;
      b+=wBreak+wHead(`POVZETEK POSLOVANJA ${OBD_IME(P.do).toUpperCase()} ${y}`,T)+zPara(zRuns("Vir: "+(P.vir||"")))+"<w:p/>";
      b+=zPara(zRuns(`Prihodki znašajo ${EUR(f.pR)}, kar je ${f.pPy?PCT(f.pR/f.pPy*100):"–"} letnega plana (pričakovano ${PCT(exp)}); indeks glede na isto obdobje lani je ${f.pL?PCT(f.pR/f.pL*100):"–"}. Odhodki znašajo ${EUR(f.oR)} oziroma ${f.oPy?PCT(f.oR/f.oPy*100):"–"} letnega plana. Poslovni izid znaša ${EUR(f.zR)} (sorazmerni plan ${EUR(f.zP)}, isto obdobje lani ${EUR(f.zL)}).`),{jc:"both"})+"<w:p/>";
      const g=(P.rows||[]).filter(r=>r.tip==="s"||/amortizacij/i.test(r.naziv)||r.sek==="p");
      b+=wTbl([["Postavka","Letni plan","Realizacija","% plana","Lani","Indeks"],...g.map(r=>[r.naziv,EUR(r.plan),EUR(r.real),r.plan&&r.real!=null?PCT(r.real/r.plan*100):"",EUR(r.lani),r.lani&&r.real!=null?PCT(r.real/r.lani*100):""])],{num:true,bold:ri=>g[ri-1]&&g[ri-1].tip==="s"});
      const o=(P.rows||[]).filter(r=>r.tip==="p"&&r.sek==="o"&&r.plan>0&&r.real!=null&&r.real/r.plan>P.do/12*1.15).sort((a,c)=>(c.real-c.plan*P.do/12)-(a.real-a.plan*P.do/12)).slice(0,8);
      if(o.length){b+=zPara(zRuns("Večja odstopanja pri odhodkih:",{b:true}));o.forEach(r=>b+=zPara(zRuns(`– ${r.naziv}: ${EUR(r.real)} = ${PCT(r.real/r.plan*100)} letnega plana`),{ind:'w:left="360"'}))}
      if(P.vprasanja){b+=wBreak+wHead("VPRAŠANJA ZA DIREKTORJA",T)+zPara(zRuns(`Na podlagi analize poslovanja ${OBD_IME(P.do)} ${y}`))+"<w:p/>"+textParas(P.vprasanja)}
    }
    return b;});
}

/* ---------- 3 + 4: izbris posnetka po potrditvi, zaklep zapisnika ---------- */
const isLocked=s=>s&&s.status==="potrjena"&&!!s.zapisnik&&!(ui.unlock||{})[s.id];
function posnetekOstaja(s){const sv=S.seje.find(x=>x.id===s.id);return sv&&sv.status==="potrjena"&&(S.posnetki.some(p=>p.sejaId===s.id)||!!S.prepisi[s.id])}
function vIzbrisBanner(s){if(!posnetekOstaja(s))return s.posnetekIzbrisan?`<p class="small muted">Posnetek in prepis sta bila izbrisana ${esc(fmtDate(s.posnetekIzbrisan.slice(0,10)))}.</p>`:"";
  const n=S.posnetki.filter(p=>p.sejaId===s.id).length;
  return `<div class="banner warn"><span><strong>Zapisnik je potrjen.</strong> V zapisniku je navedeno, da se posnetek po potrditvi trajno zbriše. Za to sejo še obstaja${n?` ${n} posnetek`:""}${n&&S.prepisi[s.id]?" in":""}${S.prepisi[s.id]?" prepis":""}.</span>
    <button class="btn danger ${ui.confirm==="izbr-"+s.id?"armed":""}" data-act="izbrisi-posnetek" data-id="${s.id}">${ui.confirm==="izbr-"+s.id?"Potrdite trajni izbris":"Izbriši posnetek in prepis"}</button></div>`}
async function izbrisiPosnetek(sid){
  const ps=S.posnetki.filter(p=>p.sejaId===sid);let od=0,odNapaka=0;
  for(const p of ps){await IDB.del("blobs",p.id).catch(()=>{});Rec.local.delete(p.id);
    if(p.onedriveId&&Sync.account){try{const r=await Sync.graph(`/me/drive/items/${p.onedriveId}`,{method:"DELETE"});if(r.ok||r.status===404)od++;else odNapaka++}catch(e){odNapaka++}}
    write("posnetki/"+p.id,null)}
  if(S.prepisi[sid])write("prepisi/"+sid,null);
  const sv=S.seje.find(x=>x.id===sid);if(sv)write("seje/"+sid,{...strip(sv),posnetekIzbrisan:new Date().toISOString()});
  if(ui.sejaId===sid){ui.prepis="";ui.prepisSaved="";const n=S.seje.find(x=>x.id===sid);if(n&&!isDirty()){ui.draft=clone(n);ui._draftU=n._u}else if(ui.draft)ui.draft.posnetekIzbrisan=new Date().toISOString()}
  toast(odNapaka?"Posnetek je izbrisan iz aplikacije, iz OneDriva pa ga ni bilo mogoče izbrisati – izbrišite ga ročno (Aplikacije → Nadzorni svet → Posnetki).":"Posnetek in prepis sta trajno izbrisana.",7000);render();
}

/* ---------- 5: poročilo NS skupščini ---------- */
const porKey=y=>`${S.druzbaId}_${y}`;
function porDoc(y){const r=(D.col.porocila||{})[porKey(y)];return r&&!r._d?r:{}}
function porSet(y,patch){write("porocila/"+porKey(y),{...strip(porDoc(y)),...patch,leto:+y,druzbaId:S.druzbaId})}
function porData(y){
  const seje=S.seje.filter(s=>(s.datum||"").startsWith(String(y))).sort((a,b)=>a.datum.localeCompare(b.datum));
  const ids=new Set(seje.map(s=>s.id));const sk=S.sklepi.filter(k=>ids.has(k.sejaId));
  const f=finSum(y,12);const sc=dirScore(y);
  return {seje,sk,f,sc};
}
function vPorocilo(){
  const y=ui.porLeto||(new Date().getFullYear()-1);const P=porDoc(y);const {seje,sk,f,sc}=porData(y);const d=druzba();
  const rok=P.prejeto?addDays(P.prejeto,30):null;const years=[...new Set([new Date().getFullYear()-2,new Date().getFullYear()-1,new Date().getFullYear(),...S.seje.map(s=>+String(s.datum).slice(0,4))])].filter(Boolean).sort();
  return `<section class="panel"><div class="panel-head"><h2>Poročilo NS skupščini za leto ${y}</h2><label class="fld" style="flex-direction:row;align-items:center;gap:8px">Poslovno leto<select id="por-leto" style="width:auto">${years.map(x=>`<option ${x===y?"selected":""}>${x}</option>`).join("")}</select></label></div>
    <p class="lede">Pisno poročilo o preveritvi letnega poročila (smiselno po 282. členu ZGD-1): kako in v kakšnem obsegu je NS med letom preverjal vodenje družbe, stališče do revizijskega poročila in ali NS letno poročilo potrjuje. NS ga mora izročiti v enem mesecu od prejema letnega poročila.</p>
    <div class="stats"><div class="stat"><span class="v">${seje.length}</span><span class="l">sej v letu ${y}</span></div><div class="stat"><span class="v">${sk.length}</span><span class="l">sprejetih sklepov</span></div>
      <div class="stat"><span class="v">${sk.filter(k=>k.status==="realiziran").length}</span><span class="l">realiziranih</span></div><div class="stat"><span class="v">${f.last===12?EUR(f.zR):"–"}</span><span class="l">poslovni izid ${y}${f.last===12?"":" (analiza za celo leto ni uvožena)"}</span></div></div>
    <div class="fields"><label class="fld">Letno poročilo prejeto dne<input type="date" id="por-prejeto" data-por="prejeto" value="${esc(P.prejeto||"")}"></label>
      <label class="fld">Rok za poročilo NS<input type="text" value="${rok?esc(fmtDate(rok)):"–"}" readonly></label>
      <label class="fld">Letno poročilo<select data-por="potrditev" id="por-potrditev"><option value="">–</option><option value="da" ${P.potrditev==="da"?"selected":""}>NS ga potrjuje</option><option value="ne" ${P.potrditev==="ne"?"selected":""}>NS ga ne potrjuje</option></select></label></div>
    ${rok&&today()>rok&&!P.besedilo?`<div class="note warn">Rok enega meseca od prejema letnega poročila je potekel ${esc(fmtDate(rok))}.</div>`:""}
    <label class="fld">Revizija in stališče NS do revizijskega poročila<textarea id="por-revizija" data-por="revizija" rows="3" placeholder="npr. Letno poročilo ni predmet obvezne revizije. / Revizor X je izdal mnenje brez pridržka; NS nanj nima pripomb.">${esc(P.revizija||"")}</textarea></label>
    <label class="fld">Predlog uporabe bilančnega dobička oziroma pokrivanja izgube<textarea id="por-dobicek" data-por="dobicek" rows="2">${esc(P.dobicek||"")}</textarea></label>
    <label class="fld">Pripombe NS k letnemu poročilu in druge ugotovitve<textarea id="por-pripombe" data-por="pripombe" rows="3" placeholder="npr. ni pripomb; ali ugotovitve o odstopanjih, notranjih kontrolah …">${esc(P.pripombe||"")}</textarea></label>
    <div class="row"><button class="btn primary ${ui.busy.por?"busy":""}" data-act="por-pripravi" ${ui.busy.por?"disabled":""}>${ui.busy.por?"Pišem osnutek ":P.besedilo?"Pripravi nov osnutek":"Pripravi osnutek poročila"}</button>
      ${P.besedilo?`<button class="btn" data-act="por-word">Prenesi Word</button>`:""}</div>
    ${ui.manual&&ui.manual.kind==="por"?manualBox():""}
    ${P.besedilo||ui.busy.por?`<textarea class="doc" id="por-besedilo" data-por="besedilo">${esc(P.besedilo||"")}</textarea>`:""}
    <p class="small muted">Osnutek temelji na sejah, sklepih in podatkih o poslovanju v aplikaciji. Kot pravni dokument ga pred izročitvijo skrbno preglejte; nejasna mesta so označena z [PREVERI].</p>
  </section>`;
}
async function pripraviPorocilo(){
  const y=ui.porLeto||(new Date().getFullYear()-1);const P=porDoc(y);const {seje,sk,f,sc}=porData(y);const d=druzba();
  const dd=dirData(y);
  const prompt=`Si pravnica, specializirana za gospodarsko pravo. Pripravi OSNUTEK POROČILA NADZORNEGA SVETA družbe ${d.naziv||"[PREVERI: naziv]"} skupščini (edinemu družbeniku oziroma družbenikom) o preveritvi letnega poročila za poslovno leto ${y}, smiselno skladno z 282. členom ZGD-1 (za d.o.o. v povezavi z 515. členom ZGD-1).
Poročilo mora vsebovati: (1) sestavo nadzornega sveta; (2) kako in v kakšnem obsegu je NS med poslovnim letom preverjal vodenje družbe (seje, obravnavane vsebine, sprejeti sklepi in njihova realizacija, spremljanje poslovanja glede na plan); (3) preveritev letnega poročila in predloga uporabe bilančnega dobička; (4) stališče do revizijskega poročila, če je priloženo; (5) izjavo, ali ima NS po končni preveritvi k letnemu poročilu pripombe in ali ga potrjuje; (6) predlog sklepov skupščini (npr. o uporabi bilančnega dobička in podelitvi razrešnice direktorju in NS), kjer je smiselno.
Uporabi samo spodnje podatke. Česar ni v podatkih, ne izmišljuj, ampak označi z [PREVERI: …]. Formalna knjižna slovenščina, navadno besedilo brez markdown, naslove razdelkov z VELIKIMI ČRKAMI v svoji vrstici. Na koncu kraj, datum in podpis predsednice NS (${predsednica()}).

Podatki:
${JSON.stringify({druzba:d.naziv,naslov:d.naslov,direktor:d.direktor,clani_NS:d.clani.filter(c=>c.ime),poslovno_leto:y,
  seje:seje.map(s=>({stevilka:s.stevilka,datum:s.datum,vrsta:s.vrsta,status_zapisnika:SEJA_ST[s.status]?SEJA_ST[s.status][0]:s.status,tocke:(s.tocke||[]).map(t=>t.naslov)})),
  sklepi:sk.map(k=>({oznaka:k.oznaka,besedilo:k.besedilo.slice(0,300),status:(SKLEP_ST[k.status]||SKLEP_ST.odprt)[0],realizacija:k.porocilo||""})),
  poslovanje:f.last?{obdobje:OBD_IME(f.last),prihodki:f.pR,odhodki:f.oR,poslovni_izid:f.zR,letni_plan_prihodkov:f.pPy,letni_plan_odhodkov:f.oPy,lani:{prihodki:f.pL,odhodki:f.oL,izid:f.zL}}:"[ni podatkov]",
  ocena_direktorja:sc!=null?{skupna_ocena_odst:Math.round(sc*10)/10,komentar_NS:dd.komentar||""}:null,
  letno_porocilo_prejeto:P.prejeto||null,revizija:P.revizija||null,predlog_uporabe_dobicka:P.dobicek||null,pripombe_NS:P.pripombe||null,potrditev:P.potrditev==="da"?"NS letno poročilo potrjuje":P.potrditev==="ne"?"NS letnega poročila ne potrjuje":null},null,1)}`;
  if(!LS.get("apiKey","")){ui.manual={kind:"por",prompt,result:"",y};render();return}
  ui.busy.por=true;render();
  try{const r=await claude(prompt,{maxTokens:8000,onText:({text})=>{const t=$("#por-besedilo");if(t)t.value=text}});porSet(y,{besedilo:r.text.trim()});toast("Osnutek poročila je pripravljen.")}
  catch(e){toast(errMsg(e),6000)}
  ui.busy.por=false;render();
}

/* ---------- 6: koledar (.ics) ---------- */
function icsEsc(s){return String(s||"").replace(/\\/g,"\\\\").replace(/;/g,"\;").replace(/,/g,"\\,").replace(/\r?\n/g,"\\n")}
function icsFold(l){const out=[];let s=l;while(s.length>72){out.push(s.slice(0,72));s=" "+s.slice(72)}out.push(s);return out.join("\r\n")}
function koledar(){
  const d=druzba();const now=new Date().toISOString().replace(/[-:]/g,"").replace(/\.\d+/,"");const t=today();const ev=[];
  S.seje.filter(s=>s.datum>=t).forEach(s=>{const st=(s.datum+"T"+(s.ura||"13:00")).replace(/[-:]/g,"")+"00";const [h,m]=(s.ura||"13:00").split(":").map(Number);const en=s.datum.replace(/-/g,"")+"T"+String(Math.min(h+2,23)).padStart(2,"0")+String(m).padStart(2,"0")+"00";
    ev.push(["BEGIN:VEVENT",`UID:seja-${s.id}@nadzorni-svet`,`DTSTAMP:${now}`,`DTSTART;TZID=Europe/Ljubljana:${st}`,`DTEND;TZID=Europe/Ljubljana:${en}`,`SUMMARY:${icsEsc(`${s.stevilka}. seja NS – ${d.naziv}`)}`,`LOCATION:${icsEsc(s.kraj)}`,`DESCRIPTION:${icsEsc((s.tocke||[]).map((x,i)=>`${i+1}. ${x.naslov}`).join("\n"))}`,"BEGIN:VALARM","ACTION:DISPLAY","DESCRIPTION:Seja NS","TRIGGER:-P1D","END:VALARM","END:VEVENT"])});
  S.sklepi.filter(k=>isOpen(k)&&k.rok).forEach(k=>{const dt=k.rok.replace(/-/g,"");const nx=addDays(k.rok,1).replace(/-/g,"");
    ev.push(["BEGIN:VEVENT",`UID:sklep-${k.id}@nadzorni-svet`,`DTSTAMP:${now}`,`DTSTART;VALUE=DATE:${dt}`,`DTEND;VALUE=DATE:${nx}`,`SUMMARY:${icsEsc(`Rok sklepa ${k.oznaka||""} – ${trunc(k.besedilo,60)}`)}`,`DESCRIPTION:${icsEsc(`${d.naziv}\n${k.besedilo}\nZadolžen: ${k.zadolzen||"-"}`)}`,"BEGIN:VALARM","ACTION:DISPLAY","DESCRIPTION:Rok sklepa NS","TRIGGER:-P1D","END:VALARM","END:VEVENT"])});
  if(!ev.length){toast("Ni prihodnjih sej ali odprtih sklepov z rokom.");return}
  const tz=["BEGIN:VTIMEZONE","TZID:Europe/Ljubljana","BEGIN:DAYLIGHT","TZOFFSETFROM:+0100","TZOFFSETTO:+0200","TZNAME:CEST","DTSTART:19700329T020000","RRULE:FREQ=YEARLY;BYMONTH=3;BYDAY=-1SU","END:DAYLIGHT","BEGIN:STANDARD","TZOFFSETFROM:+0200","TZOFFSETTO:+0100","TZNAME:CET","DTSTART:19701025T030000","RRULE:FREQ=YEARLY;BYMONTH=10;BYDAY=-1SU","END:STANDARD","END:VTIMEZONE"];
  const txt=["BEGIN:VCALENDAR","VERSION:2.0","PRODID:-//Nadzorni svet//SL","CALSCALE:GREGORIAN",...tz,...ev.flat(),"END:VCALENDAR"].map(icsFold).join("\r\n");
  saveFile(fname(`Koledar_NS_${d.naziv||"druzba"}`)+".ics",new Blob([txt],{type:"text/calendar"}));
  toast(`V koledar: ${ev.length} dogodkov. Na iPhonu izberite »Dodaj vse«; na računalniku odprite datoteko v Outlooku.`,7000);
}

/* =========================================================
   RAZLIČICA 3: zaklep aplikacije, samodejne varnostne kopije,
   koledar Outlook, iskanje, člani in letni načrt
   ========================================================= */
const DEV=(()=>{let d=LS.get("deviceId","");if(!d){d=uid();LS.set("deviceId",d)}return d})();
const nz=s=>String(s||"").toLowerCase().normalize("NFD").replace(/[̀-ͯ]/g,"");
const addYear=iso=>{const d=new Date(iso+"T12:00");d.setFullYear(d.getFullYear()+1);return d.toISOString().slice(0,10)};
const liveCol=c=>Object.entries(D.col[c]||{}).filter(([,r])=>r&&!r._d);
const druzbeNazivi=()=>Object.fromEntries(liveCol("druzbe").map(([k,r])=>[k,r.naziv||"Brez naziva"]));

/* ---------- 1: zaklep aplikacije ---------- */
const b64u={enc:buf=>{const u=new Uint8Array(buf);let s="";for(let i=0;i<u.length;i++)s+=String.fromCharCode(u[i]);return btoa(s).replace(/\+/g,"-").replace(/\//g,"_").replace(/=+$/,"")},
  dec:s=>{s=String(s).replace(/-/g,"+").replace(/_/g,"/");while(s.length%4)s+="=";const b=atob(s);const u=new Uint8Array(b.length);for(let i=0;i<b.length;i++)u[i]=b.charCodeAt(i);return u.buffer}};
const LOCK_MINS=[[0,"takoj, ko aplikacijo zaprete ali preklopite"],[1,"po 1 minuti"],[5,"po 5 minutah"],[15,"po 15 minutah"],[30,"po 30 minutah"]];
const bioIme=()=>isIOS?"Face ID / Touch ID":(/Windows/.test(navigator.userAgent)?"Windows Hello":"prstni odtis ali obraz");
const Lock={locked:false,hiddenAt:0,lastAct:Date.now(),
  cfg(){return LS.get("lock",null)},
  on(){const c=this.cfg();return !!(c&&c.hash&&c.salt)},
  mins(){const c=this.cfg();return c&&c.mins!=null?+c.mins:5},
  setMins(m){const c=this.cfg();if(c)LS.set("lock",{...c,mins:+m})},
  async hash(pin,salt){
    const k=await crypto.subtle.importKey("raw",new TextEncoder().encode(pin),"PBKDF2",false,["deriveBits"]);
    const bits=await crypto.subtle.deriveBits({name:"PBKDF2",salt:b64u.dec(salt),iterations:150000,hash:"SHA-256"},k,256);
    return b64u.enc(bits);
  },
  async setPin(pin,mins){const salt=b64u.enc(crypto.getRandomValues(new Uint8Array(16)));const c=this.cfg()||{};
    LS.set("lock",{...c,salt,hash:await this.hash(pin,salt),mins:mins!=null?+mins:(c.mins!=null?c.mins:5)})},
  async check(pin){const c=this.cfg();if(!c||!c.hash)return true;return (await this.hash(String(pin||""),c.salt))===c.hash},
  async bioAvail(){try{return !!(window.PublicKeyCredential&&window.isSecureContext&&await PublicKeyCredential.isUserVerifyingPlatformAuthenticatorAvailable())}catch(e){return false}},
  async bioRegister(){
    const cred=await navigator.credentials.create({publicKey:{challenge:crypto.getRandomValues(new Uint8Array(32)),
      rp:{name:"Nadzorni svet",id:location.hostname},
      user:{id:crypto.getRandomValues(new Uint8Array(16)),name:"nadzorni-svet",displayName:"Nadzorni svet"},
      pubKeyCredParams:[{type:"public-key",alg:-7},{type:"public-key",alg:-257}],
      authenticatorSelection:{authenticatorAttachment:"platform",userVerification:"required",residentKey:"discouraged"},
      timeout:60000,attestation:"none"}});
    if(!cred)throw new Error("preklicano");
    const c=this.cfg()||{};LS.set("lock",{...c,cred:b64u.enc(cred.rawId)});
  },
  async bioCheck(){
    const c=this.cfg();if(!c||!c.cred)return false;
    const a=await navigator.credentials.get({publicKey:{challenge:crypto.getRandomValues(new Uint8Array(32)),rpId:location.hostname,
      allowCredentials:[{type:"public-key",id:b64u.dec(c.cred)}],userVerification:"required",timeout:60000}});
    if(!a||!a.response||!a.response.authenticatorData)return false;
    return (new Uint8Array(a.response.authenticatorData)[32]&4)===4; // zastavica UV: uporabnik je bil preverjen
  },
  bioOff(){const c=this.cfg();if(c){delete c.cred;LS.set("lock",c)}},
  lock(){if(!this.on()||this.locked)return;this.locked=true;this.paint()},
  unlock(){this.locked=false;this.lastAct=Date.now();LS.set("lockFails",0);LS.set("lockUntil",0);this.paint();render()},
  async wipe(){
    WIPING=true;
    const keep={clientId:LS.get("clientId",""),tenant:LS.get("tenant","")};
    try{await IDB.delPrefix("kv","");await IDB.delPrefix("chunks","");await IDB.delPrefix("blobs","")}catch(e){}
    try{localStorage.clear();sessionStorage.clear()}catch(e){}
    if(keep.clientId)LS.set("clientId",keep.clientId);if(keep.tenant)LS.set("tenant",keep.tenant);
    location.replace(location.pathname);
  },
  paint(){
    const hdr=document.querySelector("header.top");let o=$("#lockScreen");
    if(!this.locked){if(o)o.remove();if(hdr)hdr.inert=false;main.inert=false;return}
    if(hdr)hdr.inert=true;main.inert=true;
    if(o)return;
    const c=this.cfg()||{};
    o=document.createElement("div");o.id="lockScreen";o.setAttribute("role","dialog");o.setAttribute("aria-modal","true");o.setAttribute("aria-label","Aplikacija je zaklenjena");
    o.innerHTML=`<div class="lockbox"><div class="eyebrow">Nadzorni svet</div><h2>Aplikacija je zaklenjena</h2>
      <form id="lockForm" autocomplete="off"><input type="password" id="lockPin" inputmode="numeric" pattern="[0-9]*" maxlength="12" placeholder="Koda" aria-label="Koda za odklep" autocomplete="off">
        <button class="btn primary" type="submit">Odkleni</button></form>
      ${c.cred?`<button class="btn" type="button" id="lockBio">Odkleni (${esc(bioIme())})</button>`:""}
      <p class="small" id="lockMsg" role="status"></p>
      <details class="small muted"><summary>Pozabljena koda</summary>
        <p>Podatke lahko izbrišete s te naprave. Po ponovni prijavi v OneDrive se znova prenesejo. Posnetki, ki še niso naloženi v OneDrive, se pri tem izgubijo.</p>
        <button class="btn danger" type="button" id="lockReset">Izbriši podatke na tej napravi</button></details></div>`;
    document.body.appendChild(o);
    const msg=t=>{const m=$("#lockMsg");if(m)m.textContent=t};
    $("#lockForm").addEventListener("submit",async e=>{e.preventDefault();
      const until=LS.get("lockUntil",0);if(Date.now()<until){msg(`Preveč napačnih poskusov. Poskusite znova čez ${Math.ceil((until-Date.now())/1000)} s.`);return}
      const inp=$("#lockPin");const ok=await this.check(inp.value);
      if(ok){this.unlock();return}
      const f=LS.get("lockFails",0)+1;LS.set("lockFails",f);inp.value="";
      if(f>=5){const s=Math.min(300,30*Math.pow(2,f-5));LS.set("lockUntil",Date.now()+s*1000);msg(`Napačna koda. Počakajte ${s} s.`)}else msg("Napačna koda.");
    });
    const bio=$("#lockBio");if(bio)bio.addEventListener("click",async()=>{try{if(await this.bioCheck())this.unlock();else msg("Odklep ni uspel. Vpišite kodo.")}catch(e){msg("Odklep ni uspel. Vpišite kodo.")}});
    const rs=$("#lockReset");rs.addEventListener("click",()=>{if(rs.dataset.armed){this.wipe();return}rs.dataset.armed="1";rs.classList.add("armed");rs.textContent="Potrdite: izbriši podatke na tej napravi";setTimeout(()=>{if(rs.isConnected){delete rs.dataset.armed;rs.classList.remove("armed");rs.textContent="Izbriši podatke na tej napravi"}},5000)});
    if(!isIOS)setTimeout(()=>{const p=$("#lockPin");if(p)p.focus()},60);
  }
};
["pointerdown","keydown","touchstart"].forEach(t=>document.addEventListener(t,()=>{Lock.lastAct=Date.now()},{passive:true,capture:true}));
document.addEventListener("visibilitychange",()=>{
  if(!Lock.on()||Rec.active)return;
  if(document.visibilityState==="hidden"){Lock.hiddenAt=Date.now();if(Lock.mins()===0)Lock.lock()}
  else if(Lock.hiddenAt&&Date.now()-Lock.hiddenAt>=Lock.mins()*60000)Lock.lock();
});
setInterval(()=>{if(Lock.on()&&!Lock.locked&&!Rec.active&&document.visibilityState==="visible"){const m=Lock.mins()||5;if(Date.now()-Lock.lastAct>m*60000)Lock.lock()}},20000);
const skipLockOnce=()=>{try{sessionStorage.setItem("ns.unlocked",String(Date.now()))}catch(e){}};
function vZaklep(){
  const on=Lock.on(),c=Lock.cfg()||{};
  const pinFld=(id,l)=>`<label class="fld">${l}<input type="password" id="${id}" inputmode="numeric" pattern="[0-9]*" maxlength="12" autocomplete="new-password"></label>`;
  return `<section class="panel"><div class="panel-head"><h2>Zaklep aplikacije</h2>${on?`<span class="chip good">Vklopljeno</span>`:`<span class="chip">Izklopljeno</span>`}</div>
    <p class="lede">Ob odprtju in po nedejavnosti aplikacija zahteva kodo${ui.bioAvail?` ali ${esc(bioIme())}`:""}. Zaklep velja samo za to napravo, zato ga vklopite na vsaki napravi posebej. Zaščiti pred vpogledom, če kdo vzame vaš odklenjen telefon ali računalnik; zaklep naprave samo pa ostaja pomemben.</p>
    ${on?`<div class="fields"><label class="fld">Zakleni<select id="lk-mins">${LOCK_MINS.map(([m,l])=>`<option value="${m}" ${Lock.mins()===m?"selected":""}>${l}</option>`).join("")}</select></label></div>
      ${ui.bioAvail?(c.cred?`<div class="row"><span class="chip good">${esc(bioIme())}: vklopljeno</span><button class="btn ghost" data-act="lock-bio-off">Izklopi</button></div>`
        :`<div class="row"><button class="btn" data-act="lock-bio-on">Vklopi odklepanje (${esc(bioIme())})</button></div>`):""}
      <div class="row"><button class="btn" data-act="lock-zdaj">Zakleni zdaj</button></div>
      <details class="small"><summary style="cursor:pointer">Spremeni ali izklopi kodo</summary>
        <div class="fields" style="margin-top:8px">${pinFld("lk-cur","Trenutna koda")}${pinFld("lk-new","Nova koda (4–12 številk)")}${pinFld("lk-new2","Ponovite novo kodo")}</div>
        <div class="row" style="margin-top:8px"><button class="btn" data-act="lock-spremeni">Spremeni kodo</button><button class="btn ghost danger" data-act="lock-izklopi">Izklopi zaklep</button></div></details>`
    :`<div class="fields">${pinFld("lk-new","Koda (4–12 številk)")}${pinFld("lk-new2","Ponovite kodo")}
        <label class="fld">Zakleni<select id="lk-mins-new">${LOCK_MINS.map(([m,l])=>`<option value="${m}" ${m===5?"selected":""}>${l}</option>`).join("")}</select></label></div>
      <div class="row"><button class="btn primary" data-act="lock-vklopi">Vklopi zaklep</button></div>`}
  </section>`;
}
async function lockAct(a){
  const v=id=>(($("#"+id)||{}).value||"").trim();
  const newPin=()=>{const p=v("lk-new"),p2=v("lk-new2");if(!/^\d{4,12}$/.test(p)){toast("Koda mora imeti od 4 do 12 številk.");return null}if(p!==p2){toast("Kodi se ne ujemata.");return null}return p};
  switch(a){
    case "lock-vklopi":{const p=newPin();if(!p)return;await Lock.setPin(p,v("lk-mins-new")||5);toast("Zaklep je vklopljen.");
      if(ui.bioAvail)toast(`Zaklep je vklopljen. Spodaj lahko vklopite še odklepanje (${bioIme()}).`,6000);render();return}
    case "lock-spremeni":{if(!await Lock.check(v("lk-cur"))){toast("Trenutna koda ni pravilna.");return}const p=newPin();if(!p)return;await Lock.setPin(p);toast("Koda je spremenjena.");render();return}
    case "lock-izklopi":{if(!await Lock.check(v("lk-cur"))){toast("Za izklop vpišite trenutno kodo.");return}LS.set("lock",null);toast("Zaklep je izklopljen.");render();return}
    case "lock-bio-on":try{await Lock.bioRegister();toast(`Odklepanje (${bioIme()}) je vklopljeno.`)}catch(e){toast("Vklop ni uspel"+(e&&e.name==="NotAllowedError"?" (preklicano).":": "+(e.message||e)),6000)}render();return;
    case "lock-bio-off":Lock.bioOff();toast("Odklepanje z biometrijo je izklopljeno.");render();return;
    case "lock-zdaj":Lock.lock();return;
  }
}

/* ---------- 2: samodejne varnostne kopije v OneDrivu ---------- */
const BK_DIR="Varnostne kopije",BK_KEEP=12,BK_DAYS=7;
const Backup={busy:false,
  path(){return `/me/drive/special/approot:/${encodeURIComponent(BK_DIR)}`},
  async list(){
    const r=await Sync.graph(this.path()+":/children?$select=id,name,size,lastModifiedDateTime&$top=200");
    if(r.status===404)return [];if(!r.ok)throw new Error("OneDrive "+r.status);
    const j=await r.json();return (j.value||[]).filter(x=>/^ns-kopija-.*\.json$/.test(x.name)).sort((a,b)=>b.name.localeCompare(a.name));
  },
  async ensureDir(){
    const r=await Sync.graph("/me/drive/special/approot/children",{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({name:BK_DIR,folder:{},"@microsoft.graph.conflictBehavior":"fail"})});
    if(!r.ok&&r.status!==409)throw new Error("OneDrive "+r.status);
  },
  payload(){const col={};COLS.forEach(c=>{if(c==="koledar")return;col[c]=Object.fromEntries(liveCol(c))});
    return JSON.stringify({format:"nadzorni-svet",verzija:2,izvozeno:new Date().toISOString(),samodejna:true,col})},
  name(){const d=new Date(),p=n=>String(n).padStart(2,"0");return `ns-kopija-${d.getFullYear()}-${p(d.getMonth()+1)}-${p(d.getDate())}_${p(d.getHours())}${p(d.getMinutes())}.json`},
  hasData(){return liveCol("druzbe").length>0},
  async make(){
    if(this.busy)return;if(!this.hasData())throw new Error("ni podatkov za kopijo");
    this.busy=true;
    try{
      await this.ensureDir();
      await Sync.uploadLarge(BK_DIR+"/"+this.name(),new Blob([this.payload()],{type:"application/json"}));
      LS.set("bkLast",Date.now());
      const l=await this.list();
      for(const x of l.slice(BK_KEEP)){try{await Sync.graph("/me/drive/items/"+x.id,{method:"DELETE"})}catch(e){}}
      ui.bk=l.slice(0,BK_KEEP);
    }finally{this.busy=false}
  },
  async maybe(){
    if(!Sync.account||this.busy||!this.hasData())return;
    if(Date.now()-LS.get("bkCheck",0)<6*3600e3)return;
    LS.set("bkCheck",Date.now());
    try{const l=await this.list();const newest=l[0]?Date.parse(l[0].lastModifiedDateTime):0;
      if(!newest||Date.now()-newest>BK_DAYS*864e5)await this.make();else ui.bk=l;}
    catch(e){LS.set("bkCheck",Date.now()-5*3600e3)} // ponovni poskus čez približno uro
  },
  async load(){if(!Sync.account){ui.bk=[];return}if(ui.bkLoading)return;ui.bkLoading=true;ui.bkErr="";
    try{ui.bk=await this.list()}catch(e){ui.bk=[];ui.bkErr=String(e.message||e)}ui.bkLoading=false;rr()},
  async restore(id){const b=await Sync.download(id);return importData(JSON.parse(await b.text()))}
};
function bkLabel(x){const m=x.name.match(/ns-kopija-(\d{4})-(\d{2})-(\d{2})_(\d{2})(\d{2})/);return m?`${+m[3]}. ${+m[2]}. ${m[1]} ob ${m[4]}:${m[5]}`:x.name}
function vBackupOd(){
  if(!Sync.account)return `<p class="small muted">Ko se prijavite v OneDrive, se enkrat na teden samodejno shrani varnostna kopija.</p>`;
  if(ui.bk==null&&!ui.bkLoading)setTimeout(()=>Backup.load(),0);
  const l=ui.bk||[];
  return `<h3>Samodejne kopije v OneDrivu</h3>
    <p class="small muted">Enkrat na teden se v OneDrive (Aplikacije → Nadzorni svet → Varnostne kopije) shrani kopija vseh podatkov, brez posnetkov. Hrani se zadnjih ${BK_KEEP} kopij. Obnova iz kopije vrne izbrisane ali manjkajoče zapise; novejših sprememb ne prepiše.</p>
    ${ui.bkErr?`<p class="small" style="color:var(--bad)">Seznama ni bilo mogoče naložiti: ${esc(ui.bkErr)}</p>`:""}
    ${ui.bk==null?`<p class="small muted">Nalagam seznam kopij …</p>`:l.length?`<div class="list">${l.map(x=>`<div class="item"><div class="main"><strong>${esc(bkLabel(x))}</strong><div class="small muted">${esc(fmtSize(x.size||0))}</div></div>
      <div class="row"><button class="btn ghost" data-act="bk-prenesi" data-id="${x.id}">Prenesi</button><button class="btn ${ui.confirm==="bk-"+x.id?"danger armed":""}" data-act="bk-obnovi" data-id="${x.id}">${ui.confirm==="bk-"+x.id?"Potrdite obnovo":"Obnovi"}</button></div></div>`).join("")}</div>`
      :`<p class="small muted">Kopij še ni. Prva bo narejena samodejno ali s spodnjim gumbom.</p>`}
    <div class="row"><button class="btn ${ui.busy.bk?"busy":""}" data-act="bk-zdaj" ${ui.busy.bk?"disabled":""}>Naredi kopijo zdaj</button></div>`;
}

/* ---------- 3: koledar Outlook ---------- */
const CAL_SCOPES=["Calendars.ReadWrite"];
const Cal={running:false,again:false,t:null,err:"",
  owner(){const r=(D.col.nastavitve||{}).koledar;return r&&!r._d&&r.naprava?r:null},
  on(){const o=this.owner();return !!(Sync.account&&Sync.msal&&LS.get("calOn",false)&&o&&o.naprava===DEV)},
  async token(){const r=await Sync.msal.acquireTokenSilent({scopes:CAL_SCOPES,account:Sync.account});return r.accessToken},
  async api(path,opts={}){const t=await this.token();return fetch("https://graph.microsoft.com/v1.0"+path,{...opts,headers:{Authorization:"Bearer "+t,"Content-Type":"application/json",...(opts.headers||{})}})},
  devName(){return isIOS?"iPhone":(/Windows/.test(navigator.userAgent)?"računalnik z Windows":"druga naprava")},
  async connect(){
    if(!Sync.account||!Sync.msal){toast("Najprej se prijavite v OneDrive.");return}
    try{await this.token()}
    catch(e){LS.set("calPending",true);await persistNow();skipLockOnce();Sync.msal.acquireTokenRedirect({scopes:CAL_SCOPES,account:Sync.account});return}
    this.activate();
  },
  activate(){LS.set("calOn",true);write("nastavitve/koledar",{naprava:DEV,ime:this.devName(),od:new Date().toISOString()});
    toast("Koledar Outlook je povezan. Seje in roki sklepov se bodo vpisovali vanj.",6000);this.soon(800)},
  disconnect(){LS.set("calOn",false);const o=this.owner();if(o&&o.naprava===DEV)write("nastavitve/koledar",null);render()},
  soon(ms=4000){if(!this.on())return;clearTimeout(this.t);this.t=setTimeout(()=>this.run(),ms)},
  desired(){
    const t=today(),out={},dn=druzbeNazivi(),p2=n=>String(n).padStart(2,"0");
    liveCol("seje").forEach(([id,s])=>{if(!s.datum||!dn[s.druzbaId]||s.datum<t)return;
      const ura=/^\d{1,2}:\d{2}$/.test(s.ura||"")?s.ura:"13:00";const [h,m]=ura.split(":").map(Number);const eh=Math.min(h+2,23);
      const dop=s.vrsta==="korespondencna";
      out["seja-"+id]={subject:`${s.stevilka}. ${dop?"dopisna seja":"seja"} NS – ${dn[s.druzbaId]}`,
        body:{contentType:"text",content:`Dnevni red:\n${(s.tocke||[]).map((x,i)=>`${i+1}. ${x.naslov||""}`).join("\n")}\n\nVpisala aplikacija Nadzorni svet.`},
        start:{dateTime:`${s.datum}T${p2(h)}:${p2(m)}:00`,timeZone:"Europe/Ljubljana"},
        end:{dateTime:`${s.datum}T${p2(eh)}:${p2(eh===h?Math.min(m+59,59):m)}:00`,timeZone:"Europe/Ljubljana"},
        location:{displayName:s.kraj||""},isAllDay:false,showAs:"busy",isReminderOn:true,reminderMinutesBeforeStart:1440}});
    liveCol("sklepi").forEach(([id,k])=>{if(!k.rok||!isOpen(k)||!dn[k.druzbaId]||k.rok<t)return;
      out["sklep-"+id]={subject:`Rok sklepa${k.oznaka?" "+k.oznaka:""} – ${trunc(k.besedilo,70)} (${dn[k.druzbaId]})`,
        body:{contentType:"text",content:`${dn[k.druzbaId]}\n\n${k.besedilo||""}\n\nZadolžen: ${k.zadolzen||"–"}\n\nVpisala aplikacija Nadzorni svet.`},
        start:{dateTime:`${k.rok}T00:00:00`,timeZone:"Europe/Ljubljana"},end:{dateTime:`${addDays(k.rok,1)}T00:00:00`,timeZone:"Europe/Ljubljana"},
        isAllDay:true,showAs:"free",isReminderOn:true,reminderMinutesBeforeStart:900}});
    return out;
  },
  hash(o){const s=JSON.stringify(o);let h=0;for(let i=0;i<s.length;i++)h=(h*31+s.charCodeAt(i))|0;return String(h)},
  async run(){
    if(!this.on())return;if(this.running){this.again=true;return}if(!navigator.onLine)return;
    this.running=true;let n=0;const t=today();
    try{
      const want=this.desired();const map=Object.fromEntries(liveCol("koledar"));
      for(const [key,ev] of Object.entries(want)){
        const h=this.hash(ev),m=map[key];if(m&&m.h===h)continue;
        if(m&&m.eventId){
          const r=await this.api("/me/events/"+encodeURIComponent(m.eventId),{method:"PATCH",body:JSON.stringify(ev)});
          if(r.ok){write("koledar/"+key,{eventId:m.eventId,h});n++;continue}
          if(r.status!==404)throw new Error("Outlook "+r.status);
        }
        const r=await this.api("/me/events",{method:"POST",body:JSON.stringify(ev)});
        if(r.status===401||r.status===403)throw {code:"consent"};
        if(!r.ok)throw new Error("Outlook "+r.status);
        const j=await r.json();write("koledar/"+key,{eventId:j.id,h});n++;
      }
      const dn=druzbeNazivi();
      for(const [key,m] of Object.entries(map)){
        if(want[key])continue;
        const i=key.indexOf("-"),typ=key.slice(0,i),id=key.slice(i+1);
        const src=(D.col[typ==="seja"?"seje":"sklepi"]||{})[id];
        const gone=!src||src._d||!dn[src.druzbaId]||(typ==="sklep"&&(!isOpen(src)||!src.rok))||(typ==="seja"&&!src.datum);
        const moved=src&&!src._d&&((typ==="seja"&&src.datum&&src.datum<t)||(typ==="sklep"&&src.rok&&src.rok<t))&&(src._u||0)>(m._u||0);
        if(!gone&&!moved)continue; // pretekli dogodki ostanejo v koledarju
        if(m.eventId){const r=await this.api("/me/events/"+encodeURIComponent(m.eventId),{method:"DELETE"});if(!r.ok&&r.status!==404)throw new Error("Outlook "+r.status)}
        write("koledar/"+key,null);n++;
      }
      this.err="";LS.set("calLast",Date.now());
    }catch(e){
      this.err=(e&&e.code==="consent")||(window.msal&&e instanceof msal.InteractionRequiredAuthError)?"Dovoljenje za koledar je poteklo – kliknite »Poveži koledar znova«.":String((e&&(e.message||e.errorMessage))||e);
    }
    this.running=false;if(ui.tab==="nastavitve")rr();
    if(this.again){this.again=false;this.soon()}
  },
  async clearAll(){
    const map=liveCol("koledar");let n=0;
    for(const [key,m] of map){if(m.eventId){const r=await this.api("/me/events/"+encodeURIComponent(m.eventId),{method:"DELETE"});if(!r.ok&&r.status!==404)throw new Error("Outlook "+r.status)}write("koledar/"+key,null);n++}
    return n;
  }
};
function vKoledar(){
  const o=Cal.owner(),on=Cal.on(),last=LS.get("calLast",null);
  const n=liveCol("koledar").length;
  return `<section class="panel"><div class="panel-head"><h2>Koledar Outlook</h2>${on?`<span class="chip good">Povezano</span>`:o?`<span class="chip acc">Povezano na drugi napravi</span>`:`<span class="chip">Ni povezano</span>`}</div>
    <p class="lede">Prihodnje seje in roki odprtih sklepov vseh družb se samodejno vpisujejo v vaš koledar Outlook in posodabljajo ob vsaki spremembi. Opomnik za sejo dobite dan prej, za rok sklepa dan prej ob 9.00. Ko je sklep realiziran ali izbrisan, se dogodek odstrani.</p>
    ${!Sync.account?`<p class="small muted">Najprej se prijavite v OneDrive (zgoraj).</p>`
    :on?`<p class="small">${n} dogodkov v koledarju${last?` · zadnja uskladitev ${esc(new Date(last).toLocaleString("sl-SI"))}`:""}</p>
      ${Cal.err?`<p class="small" style="color:var(--bad)">${esc(Cal.err)}</p>`:""}
      <div class="row"><button class="btn" data-act="cal-run">Uskladi koledar zdaj</button>${Cal.err?`<button class="btn primary" data-act="cal-on">Poveži koledar znova</button>`:""}
        <button class="btn ghost" data-act="cal-off">Prekini povezavo</button>
        <button class="btn ghost ${ui.confirm==="cal-clear"?"danger armed":"danger"}" data-act="cal-clear">${ui.confirm==="cal-clear"?"Potrdite: odstrani vse vpisane dogodke":"Odstrani vpisane dogodke"}</button></div>`
    :o?`<p class="small">Dogodke vpisuje naprava »${esc(o.ime||"druga naprava")}« (povezano ${esc(fmtDate((o.od||"").slice(0,10)))}). Dogodki se v Outlooku vidijo na vseh napravah, zato povezava tu ni potrebna.</p>
      <div class="row"><button class="btn" data-act="cal-on">Prevzemi vpisovanje na tej napravi</button></div>`
    :`<div class="row"><button class="btn primary" data-act="cal-on">Poveži koledar Outlook</button></div>
      <p class="small muted">Microsoft vas ob prvi povezavi vpraša za dovoljenje za dostop do koledarja. Povežite ga na eni napravi, na primer na računalniku; dogodki se nato vidijo povsod, kjer uporabljate Outlook.</p>`}
  </section>`;
}

/* ---------- 4: iskanje ---------- */
const TIP_ISK={seja:"Seja",prepis:"Prepis",sklep:"Sklep",zapisnik:"Pretekli zapisnik",porocilo:"Poročilo",direktor:"Direktor",nacrt:"Letni načrt",izjava:"Izjava",druzba:"Družba"};
const qTerms=q=>nz(q).trim().split(/\s+/).filter(w=>w.length>=2).map(w=>w.length>=7?w.slice(0,-2):w.length>=5?w.slice(0,-1):w); // koren besede: »čistilna« najde tudi »čistilni«, »čistilne«
function iskanje(q){
  const Q=qTerms(q);if(!Q.length)return [];
  const dn=druzbeNazivi(),res=[];
  const strs=o=>Object.entries(o||{}).filter(([k,v])=>typeof v==="string"&&!/^(id|druzbaId|sejaId|_)/.test(k)&&v.length<400000).map(([,v])=>v).join("\n");
  const add=(typ,did,title,meta,datum,text,open)=>{if(did&&!dn[did])return;const N=nz(text);if(!Q.every(w=>N.includes(w)))return;
    const i=N.indexOf(Q[0]);res.push({typ,did,title,meta,datum:datum||"",text,i,open})};
  liveCol("seje").forEach(([id,s])=>add("seja",s.druzbaId,`${s.stevilka}. seja`,fmtDateLong(s.datum),s.datum,
    [`${s.stevilka}. seja`,s.kraj,...(s.tocke||[]).flatMap(x=>[x.naslov,x.gradivo,x.predlog,...(x.priloge||[]).map(p=>p.ime)]),s.vabilo,s.zapisnik].filter(Boolean).join("\n"),{seja:id}));
  liveCol("prepisi").forEach(([id,p])=>{const s=(D.col.seje||{})[id];if(!s||s._d)return;add("prepis",s.druzbaId,`Prepis ${s.stevilka}. seje`,fmtDate(s.datum),s.datum,p.besedilo||"",{seja:id})});
  liveCol("sklepi").forEach(([id,k])=>add("sklep",k.druzbaId,`Sklep${k.oznaka?" "+k.oznaka:""}`,`${(SKLEP_ST[k.status]||["Odprt"])[0]}${k.rok?" · rok "+fmtDate(k.rok):""}`,k.rok||(k.ustvarjeno||"").slice(0,10),
    [k.oznaka,k.besedilo,k.zadolzen,k.porocilo].filter(Boolean).join("\n"),{sklep:id}));
  liveCol("predloge").forEach(([id,p])=>add("zapisnik",p.druzbaId,p.naziv||"Pretekli zapisnik","",(p.datum||"").slice(0,10),[p.naziv,p.besedilo].join("\n"),{predloga:id}));
  liveCol("porocila").forEach(([,p])=>add("porocilo",p.druzbaId,`Poročilo skupščini za ${p.leto}`,"",String(p.leto||""),strs(p),{porocilo:p.leto}));
  liveCol("direktor").forEach(([,p])=>add("direktor",p.druzbaId,`Uspešnost direktorja ${p.leto}`,"",String(p.leto||""),strs(p),{direktor:p.leto}));
  liveCol("nacrti").forEach(([,p])=>add("nacrt",p.druzbaId,`Letni načrt dela ${p.leto}`,"",String(p.leto||""),(p.vrstice||[]).map(v=>v.teme||"").join("\n"),{clani:p.leto}));
  liveCol("izjave").forEach(([,p])=>add("izjava",p.druzbaId,`Izjave: ${p.ime||""}`,"","",[p.ime,p.opomba].filter(Boolean).join("\n"),{clani:true}));
  liveCol("druzbe").forEach(([id,d])=>add("druzba",id,d.naziv||"Družba","","",[d.naziv,d.naslov,d.direktor,...(d.clani||[]).map(c=>c.ime)].filter(Boolean).join("\n"),{nastavitve:id}));
  return res.sort((a,b)=>String(b.datum).localeCompare(String(a.datum))).slice(0,100);
}
function iskSnippet(text,i,Q){
  const a=Math.max(0,i-80),b=Math.min(text.length,i+160);let s=text.slice(a,b).replace(/\s+/g," ");
  const sN=nz(s);const marks=[];Q.forEach(w=>{let p=0;while((p=sN.indexOf(w,p))>=0){marks.push([p,p+w.length]);p+=w.length}});
  marks.sort((x,y)=>x[0]-y[0]);let out="",pos=0;
  marks.forEach(([x,y])=>{if(x<pos)return;out+=esc(s.slice(pos,x))+"<mark>"+esc(s.slice(x,y))+"</mark>";pos=y});
  out+=esc(s.slice(pos));return (a>0?"… ":"")+out+(b<text.length?" …":"");
}
function iskRez(){
  const q=ui.q||"";const Q=qTerms(q);
  if(!Q.length)return `<p class="small muted">Vpišite vsaj dve črki. Išče po sejah (dnevni red, gradivo, vabilo, zapisnik), prepisih, sklepih, preteklih zapisnikih, poročilih in letnih načrtih vseh družb. Šumniki niso pomembni: »sklep cistilna« najde tudi »čistilna«.</p>`;
  const r=iskanje(q);ui.iskRes=r;const dn=druzbeNazivi();const vec=Object.keys(dn).length>1;
  if(!r.length)return `<p class="small muted">Ni zadetkov za »${esc(q)}«.</p>`;
  return `<p class="small muted">${r.length>=100?"Prvih 100":r.length} zadetkov</p><div class="list">${r.map((x,i)=>`<button class="sresult" data-act="isk-odpri" data-id="${i}">
    <span class="row" style="gap:8px"><span class="chip acc">${esc(TIP_ISK[x.typ]||x.typ)}</span><strong>${esc(x.title)}</strong>${x.meta?`<span class="small muted">${esc(x.meta)}</span>`:""}${vec&&x.did?`<span class="small muted">· ${esc(dn[x.did])}</span>`:""}</span>
    <span class="small snip">${iskSnippet(x.text,Math.max(0,x.i),Q)}</span></button>`).join("")}</div>`;
}
function vIskanje(){
  return `<section class="panel"><h2>Iskanje</h2>
    <input type="search" id="isk" value="${esc(ui.q||"")}" placeholder="Išči po sejah, sklepih, zapisnikih in prepisih" autocomplete="off" enterkeyhint="search" aria-label="Iskalni niz">
    <div id="iskRez">${iskRez()}</div></section>`;
}
function iskOdpri(i){
  const r=(ui.iskRes||[])[+i];if(!r)return;const o=r.open;
  if(r.did&&r.did!==S.druzbaId&&!o.nastavitve){LS.set("druzba",r.did);derive()}
  if(o.seja){openSeja(o.seja);return}
  if(o.sklep){ui.filter="vsi";go("sklepi");ui.sklepEdit=clone(S.sklepi.find(x=>x.id===o.sklep));render();window.scrollTo({top:0});return}
  if(o.predloga){ui.predlogaOdprta=o.predloga;go("predloge");return}
  if(o.porocilo){ui.porLeto=+o.porocilo;go("porocilo");return}
  if(o.direktor){ui.leto=+o.direktor;go("direktor");return}
  if(o.clani){if(o.clani!==true)ui.nacrtLeto=+o.clani;go("clani");return}
  if(o.nastavitve){LS.set("druzba",o.nastavitve);derive();go("nastavitve")}
}

/* ---------- 6: člani – izjave in letni načrt dela ---------- */
const IZJ=[["neodvisnost","Izjava o neodvisnosti"],["nasprotje","Izjava o nasprotju interesov"]];
const izjKey=ime=>nz(ime).replace(/[^a-z0-9]+/g,"-").replace(/^-|-$/g,"")||"clan";
function izjStatus(datum){
  if(!datum)return ["ni podana",""];
  const exp=addYear(datum),t=today();
  if(exp<t)return ["potekla "+fmtDate(exp),"bad"];
  if(exp<=addDays(t,30))return ["poteče "+fmtDate(exp),"warn"];
  return ["velja do "+fmtDate(exp),"good"];
}
function izjSet(kljuc,ime,patch){
  const cur=S.izjave[kljuc]||{};
  write("izjave/"+S.druzbaId+"_"+kljuc,{...strip(cur),druzbaId:S.druzbaId,kljuc,ime,...patch});
}
function izjOpozorila(){
  if(!Object.keys(S.izjave||{}).length)return 0;
  return druzba().clani.filter(c=>c.ime).filter(c=>{const r=S.izjave[izjKey(c.ime)]||{};return IZJ.some(([k])=>{const st=izjStatus(r[k])[1];return st==="bad"||st==="warn"||!r[k]})}).length;
}
const NACRT_VRSTE={redna:"redna seja",korespondencna:"dopisna seja"};
const NACRT_PREDLOG=[
  {mesec:3,vrsta:"redna",teme:"Obravnava letnega poročila za preteklo leto\nPoročilo o poslovanju v preteklem letu\nOcena uspešnosti direktorja za preteklo leto"},
  {mesec:5,vrsta:"redna",teme:"Revidirano letno poročilo in poročilo revizorja\nPoročilo nadzornega sveta skupščini\nPredlog uporabe bilančnega dobička\nPoslovanje januar–marec"},
  {mesec:9,vrsta:"redna",teme:"Poslovanje januar–junij\nRealizacija poslovnega načrta in sklepov"},
  {mesec:12,vrsta:"redna",teme:"Poslovanje januar–september\nPoslovni načrt za naslednje leto\nLetni načrt dela nadzornega sveta za naslednje leto"}
];
function nacrtDoc(y){return S.nacrti[String(y)]||{leto:+y,vrstice:[]}}
function nacrtSet(y,fn){const cur=clone(nacrtDoc(y));cur.vrstice=cur.vrstice||[];fn(cur);write("nacrti/"+S.druzbaId+"_"+y,{...strip(cur),leto:+y,druzbaId:S.druzbaId})}
function nacrtSeja(y,i){
  const v=nacrtDoc(y).vrstice[i];if(!v)return;
  const nums=S.seje.map(s=>parseInt(s.stevilka,10)).filter(n=>isFinite(n));const id=uid(),d=druzba();
  let datum=`${y}-${String(v.mesec||1).padStart(2,"0")}-15`;if(datum<today())datum=addDays(today(),14);
  const teme=String(v.teme||"").split(/\r?\n/).map(x=>x.trim()).filter(Boolean);
  const tocke=DEF_TOCKE.slice(0,-1).filter(n=>!(teme.length&&/poročilo o poslovanju/i.test(n)&&teme.some(t=>/poslovanj/i.test(t)))).concat(teme,[DEF_TOCKE[DEF_TOCKE.length-1]]).map(n=>({naslov:n,gradivo:"",predlog:""}));
  write("seje/"+id,{stevilka:String(nums.length?Math.max(...nums)+1:1),datum,ura:"15:00",kraj:d.kraj||"",vrsta:v.vrsta||"redna",status:"priprava",tocke,
    prisotni:d.clani.map(c=>c.ime).filter(Boolean),drugi:d.direktor?d.direktor+", direktor":"",vabilo:"",zapisnik:"",ustvarjeno:new Date().toISOString()});
  nacrtSet(y,n=>{n.vrstice[i].sejaId=id});
  openSeja(id);toast("Seja je ustvarjena iz letnega načrta. Preverite datum in dnevni red.",6000);
}
function nacrtWord(y){
  const n=nacrtDoc(y),d=druzba();
  const rows=[...n.vrstice].sort((a,b)=>(a.mesec||0)-(b.mesec||0));
  if(!rows.length){toast("Načrt je prazen.");return}
  const txt=[`LETNI NAČRT DELA NADZORNEGA SVETA`,`${d.naziv}`,`za leto ${y}`,"",
    ...rows.flatMap(v=>[`${MESF[(v.mesec||1)-1].toUpperCase()} – ${(NACRT_VRSTE[v.vrsta]||"seja").toUpperCase()}`,...String(v.teme||"").split(/\r?\n/).map(x=>x.trim()).filter(Boolean).map(x=>"   – "+x),""]),
    "",`Pripravila: ${predsednica()}, predsednica nadzornega sveta`].join("\n");
  saveDocx(fname(`Letni_nacrt_dela_NS_${d.naziv}_${y}`)+".docx",textToW(txt));
}
function vClani(){
  const d=druzba(),cl=d.clani.filter(c=>c.ime),y=ui.nacrtLeto||new Date().getFullYear(),n=nacrtDoc(y);
  const izj=cl.length?`<div><table class="izjtbl"><thead><tr><th>Član</th>${IZJ.map(([,l])=>`<th>${l}<br><span style="text-transform:none;font-weight:400">datum podpisa</span></th>`).join("")}<th>Opomba</th></tr></thead><tbody>
    ${cl.map(c=>{const k=izjKey(c.ime),r=S.izjave[k]||{};return `<tr><td><strong>${esc(c.ime)}</strong><div class="small muted">${esc(c.funkcija||"")}</div></td>
      ${IZJ.map(([f])=>{const [t,cls]=izjStatus(r[f]);return `<td data-l="${esc(IZJ.find(x=>x[0]===f)[1])}"><input type="date" value="${esc(r[f]||"")}" data-izj="${f}" data-k="${esc(k)}" data-ime="${esc(c.ime)}" style="max-width:170px"><div style="margin-top:4px"><span class="chip ${cls}">${esc(t)}</span></div></td>`}).join("")}
      <td data-l="Opomba"><input type="text" value="${esc(r.opomba||"")}" data-izj="opomba" data-k="${esc(k)}" data-ime="${esc(c.ime)}" placeholder="npr. prejeto po e-pošti"></td></tr>`}).join("")}</tbody></table></div>`
    :emptyBox("Člani niso vpisani","Imena članov nadzornega sveta vpišite v Nastavitvah pri podatkih družbe.",`<button class="btn" data-tab="nastavitve">Odpri nastavitve</button>`);
  const leta=[y-1,y,y+1].filter((v,i,a)=>a.indexOf(v)===i);[new Date().getFullYear()-1,new Date().getFullYear(),new Date().getFullYear()+1].forEach(v=>{if(!leta.includes(v))leta.push(v)});leta.sort();
  const rows=n.vrstice.map((v,i)=>({v,i})).sort((a,b)=>(a.v.mesec||0)-(b.v.mesec||0));
  const nacrt=`<section class="panel"><div class="panel-head"><h2>Letni načrt dela nadzornega sveta</h2><div class="row"><label class="small muted" for="nacrt-leto">Leto</label><select id="nacrt-leto" style="width:auto">${leta.map(l=>`<option ${l===y?"selected":""}>${l}</option>`).join("")}</select>
      ${n.vrstice.length?`<button class="btn" data-act="nacrt-word">Prenesi v Word</button>`:""}</div></div>
    <p class="lede">Okvirni razpored sej in tem za leto. Iz vsake vrstice lahko ustvarite sejo z dnevnim redom, ki že vsebuje načrtovane teme.</p>
    ${rows.length?`<div class="list">${rows.map(({v,i})=>{const s=v.sejaId&&S.seje.find(x=>x.id===v.sejaId);return `<div class="item" style="flex-wrap:wrap">
      <div class="fields" style="flex:1;min-width:260px;grid-template-columns:repeat(auto-fit,minmax(140px,1fr))">
        <label class="fld">Mesec<select data-nc="mesec" data-i="${i}">${MESF.map((m,j)=>`<option value="${j+1}" ${(v.mesec||1)===j+1?"selected":""}>${m}</option>`).join("")}</select></label>
        <label class="fld">Vrsta<select data-nc="vrsta" data-i="${i}">${Object.entries(NACRT_VRSTE).map(([k,l])=>`<option value="${k}" ${(v.vrsta||"redna")===k?"selected":""}>${l}</option>`).join("")}</select></label>
        <label class="fld" style="grid-column:1/-1">Teme (vsaka v svojo vrstico)<textarea rows="3" data-nc="teme" data-i="${i}">${esc(v.teme||"")}</textarea></label></div>
      <div class="row" style="align-self:flex-start">${s?`<button class="btn" data-act="odpri-sejo" data-id="${s.id}">Odpri ${esc(s.stevilka)}. sejo</button>`:`<button class="btn" data-act="nacrt-seja" data-id="${i}">Ustvari sejo</button>`}
        <button class="btn ghost danger ${ui.confirm==="nc-"+i?"armed":""}" data-act="nacrt-brisi" data-id="${i}">${ui.confirm==="nc-"+i?"Potrdite":"Odstrani"}</button></div></div>`}).join("")}</div>`
      :emptyBox("Načrt za "+y+" je prazen","Dodajte načrtovane seje ali začnite s tipičnim razporedom (letno poročilo, poročilo skupščini, polletje, poslovni načrt), ki ga nato prilagodite.",`<button class="btn primary" data-act="nacrt-predlog">Začni s tipičnim razporedom</button>`)}
    <div class="row"><button class="btn" data-act="nacrt-dodaj">Dodaj sejo v načrt</button></div></section>`;
  return `<section class="panel"><h2>Izjave članov nadzornega sveta</h2>
    <p class="lede">Evidenca podpisanih izjav o neodvisnosti in o nasprotju interesov. Izjava se šteje za veljavno 12 mesecev od podpisa; 30 dni pred iztekom je označena rumeno, po izteku rdeče.</p>${izj}</section>`+nacrt;
}
async function v3Act(a,id){
  switch(a){
    case "bk-zdaj":ui.busy.bk=true;render();try{await Backup.make();toast("Varnostna kopija je shranjena v OneDrive.")}catch(e){toast("Kopija ni uspela: "+(e.message||e),6000)}ui.busy.bk=false;render();return true;
    case "bk-obnovi":if(arm("bk-"+id)){toast("Obnavljam iz kopije …");try{const n=await Backup.restore(id);toast(n?`Obnovljenih ali dopolnjenih zapisov: ${n}.`:"Vsi zapisi iz kopije že obstajajo, obnova ni bila potrebna.",6000)}catch(e){toast("Obnova ni uspela: "+(e.message||e),6000)}}return true;
    case "bk-prenesi":{const x=(ui.bk||[]).find(b=>b.id===id);try{const b=await Sync.download(id);saveFile(x?x.name:"ns-kopija.json",b)}catch(e){toast("Prenos ni uspel: "+(e.message||e))}return true}
    case "cal-on":await Cal.connect();render();return true;
    case "cal-off":Cal.disconnect();toast("Povezava s koledarjem je prekinjena. Že vpisani dogodki ostanejo v Outlooku.",6000);return true;
    case "cal-run":await Cal.run();toast(Cal.err?"Koledar: "+Cal.err:"Koledar je usklajen.");render();return true;
    case "cal-clear":if(arm("cal-clear")){try{const n=await Cal.clearAll();toast(`Odstranjenih dogodkov: ${n}.`)}catch(e){toast("Ni uspelo: "+(e.message||e))}render()}return true;
    case "isk-odpri":iskOdpri(id);return true;
    case "nacrt-dodaj":{const y=ui.nacrtLeto||new Date().getFullYear();nacrtSet(y,n=>n.vrstice.push({mesec:Math.min(12,new Date().getMonth()+2),vrsta:"redna",teme:""}));return true}
    case "nacrt-predlog":{const y=ui.nacrtLeto||new Date().getFullYear();nacrtSet(y,n=>{n.vrstice=clone(NACRT_PREDLOG)});return true}
    case "nacrt-brisi":if(arm("nc-"+id)){const y=ui.nacrtLeto||new Date().getFullYear();nacrtSet(y,n=>n.vrstice.splice(+id,1))}return true;
    case "nacrt-seja":nacrtSeja(ui.nacrtLeto||new Date().getFullYear(),+id);return true;
    case "nacrt-word":nacrtWord(ui.nacrtLeto||new Date().getFullYear());return true;
  }
  if(a&&a.startsWith("lock-")){await lockAct(a);return true}
  return false;
}
document.addEventListener("keydown",e=>{
  if(Lock.locked)return;
  if((e.key==="k"&&(e.ctrlKey||e.metaKey))||(e.key==="/"&&!/^(INPUT|TEXTAREA|SELECT)$/.test((document.activeElement||{}).tagName||""))){e.preventDefault();go("iskanje")}
});

/* =========================================================
   RAZLIČICA 4: gradivo za seje v OneDrivu, vabila po e-pošti
   (osnutek v Outlooku), pregled vseh družb
   ========================================================= */
// ime mape ali datoteke, ki ga OneDrive sprejme: brez prepovedanih znakov, brez pike ali presledka na začetku in koncu (npr. »d.o.o.«), brez rezerviranih imen
const seg=s=>{let t=String(s||"").replace(/[\\/:*?"<>|#%\u0000-\u001f]+/g," ").replace(/\s+/g," ").trim().slice(0,120).replace(/^[.\s~$]+|[.\s]+$/g,"");
  if(/^(con|prn|aux|nul|com\d|lpt\d|desktop\.ini|_vti_.*)$/i.test(t))t="_"+t;return t||"brez imena"};
async function gTok(scopes){const r=await Sync.msal.acquireTokenSilent({scopes,account:Sync.account});return r.accessToken}
async function gConsent(scopes,label){LS.set("consentPending",label);await persistNow();skipLockOnce();Sync.msal.acquireTokenRedirect({scopes,account:Sync.account})}

/* ---------- 1: gradivo za seje (priloge v OneDrivu) ---------- */
async function odEnsureFolder(rel){ // npr. "Gradivo/Družba/9. seja 2026-12-10"
  const parts=rel.split("/");let parent="";
  for(const p of parts){
    const url=parent?`/me/drive/special/approot:/${parent.split("/").map(encodeURIComponent).join("/")}:/children`:"/me/drive/special/approot/children";
    const r=await Sync.graph(url,{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({name:p,folder:{},"@microsoft.graph.conflictBehavior":"fail"})});
    if(!r.ok&&r.status!==409)throw new Error("OneDrive "+r.status);
    parent=parent?parent+"/"+p:p;
  }
}
function gradivoMapa(s){return `Gradivo/${seg(druzba().naziv)}/${seg(`${s.stevilka}. seja ${s.datum||""}`)}`}
async function priloziGradivo(i,files){
  const s=ui.draft;if(!s||!s.tocke[i])return;
  if(!Sync.account){toast("Za pripenjanje gradiva se prijavite v OneDrive (Nastavitve → OneDrive).",6000);return}
  if(!navigator.onLine){toast("Za pripenjanje gradiva potrebujete internetno povezavo.");return}
  const mapa=gradivoMapa(s);ui.upl=ui.upl||{};
  try{
    await odEnsureFolder(mapa);
    for(const f of files){
      ui.upl[i]={ime:f.name,p:0};rr();
      const item=await Sync.uploadLarge(mapa+"/"+seg(f.name),f,p=>{ui.upl[i]={ime:f.name,p};const m=$("#upl-"+i);if(m)m.textContent=`Nalagam ${f.name} … ${Math.round(p*100)} %`});
      const t=ui.draft&&ui.draft.tocke[i];if(!t)break;
      t.priloge=(t.priloge||[]).concat([{id:item.id,ime:item.name,velikost:item.size||f.size,url:item.webUrl||""}]);
    }
    delete ui.upl[i];
    if(ui.draft&&ui.sejaId){write("seje/"+ui.sejaId,strip(ui.draft));const sv=savedSeja();ui._draftU=sv&&sv._u}
    toast(files.length===1?"Gradivo je pripeto in shranjeno v OneDrive.":`Pripetih datotek: ${files.length}. Shranjene so v OneDrive.`);
  }catch(e){delete ui.upl[i];toast("Nalaganje gradiva ni uspelo: "+(e.message||e.code||e),7000)}
  render();
}
async function odstraniGradivo(i,j){
  const t=ui.draft&&ui.draft.tocke[i];const p=t&&(t.priloge||[])[j];if(!p)return;
  if(Sync.account&&p.id){try{const r=await Sync.graph("/me/drive/items/"+p.id,{method:"DELETE"});if(!r.ok&&r.status!==404)throw new Error("OneDrive "+r.status)}
    catch(e){toast("Datoteke ni bilo mogoče izbrisati iz OneDriva: "+(e.message||e),6000);return}}
  t.priloge.splice(j,1);
  write("seje/"+ui.sejaId,strip(ui.draft));const sv=savedSeja();ui._draftU=sv&&sv._u;
  toast("Gradivo je odstranjeno.");render();
}
function vPriloge(t,i){
  const pl=t.priloge||[];const up=(ui.upl||{})[i];
  return `<div class="priloge">${pl.map((p,j)=>`<span class="prl"><svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true"><path d="M14 3H6a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V9z"/><path d="M14 3v6h6"/></svg>
      ${p.url?`<a href="${esc(p.url)}" target="_blank" rel="noopener" title="Odpri v OneDrivu">${esc(p.ime)}</a>`:esc(p.ime)}<span class="muted">${esc(fmtSize(p.velikost||0))}</span>
      <button class="btn ghost small ${ui.confirm==="pr-"+i+"-"+j?"danger armed":""}" data-act="pril-brisi" data-id="${i}:${j}" aria-label="Odstrani ${esc(p.ime)}">${ui.confirm==="pr-"+i+"-"+j?"Potrdite":"×"}</button></span>`).join("")}
    ${up?`<span class="small muted" id="upl-${i}">Nalagam ${esc(up.ime)} … ${Math.round(up.p*100)} %</span>`
      :`<label class="btn ghost small" for="pf-${i}">+ Pripni gradivo</label><input type="file" id="pf-${i}" data-pril="${i}" multiple hidden>`}</div>`;
}
const vseP=s=>(s.tocke||[]).flatMap(t=>t.priloge||[]);

/* ---------- branje pripetega gradiva (Word, PDF, Excel, besedilo) ---------- */
const GRAD_TXT={}; // predpomnilnik: id datoteke v OneDrivu → besedilo
let PDFJS=null;
function loadPdfJs(){
  if(PDFJS)return PDFJS;
  PDFJS=new Promise((ok,err)=>{const sc=document.createElement("script");sc.src="pdf.min.js";
    sc.onload=()=>{try{window.pdfjsLib.GlobalWorkerOptions.workerSrc="pdf.worker.min.js";ok(window.pdfjsLib)}catch(e){err(e)}};
    sc.onerror=()=>{PDFJS=null;err(new Error("bralnika PDF ni bilo mogoče naložiti"))};document.head.appendChild(sc)});
  return PDFJS;
}
async function besediloDatoteke(p){
  if(GRAD_TXT[p.id]!=null)return GRAD_TXT[p.id];
  const ext=(String(p.ime||"").split(".").pop()||"").toLowerCase();
  const blob=await Sync.download(p.id);const ab=await blob.arrayBuffer();let t="";
  if(ext==="docx"){t=(await mammoth.extractRawText({arrayBuffer:ab})).value}
  else if(ext==="pdf"){
    const lib=await loadPdfJs();const doc=await lib.getDocument({data:new Uint8Array(ab)}).promise;const out=[];
    for(let i=1;i<=doc.numPages&&i<=150;i++){const pg=await doc.getPage(i);const c=await pg.getTextContent();
      out.push(c.items.map(x=>x.str+(x.hasEOL?"\n":" ")).join("").replace(/[ \t]+\n/g,"\n"))}
    t=out.join("\n\n").trim();if(!t)t="[PDF nima besedila – verjetno je skeniran; vsebine ni bilo mogoče prebrati]";
  }
  else if(["xlsx","xlsm","xls"].includes(ext)){const wb=XLSX.read(ab,{type:"array"});t=wb.SheetNames.map(n=>`List ${n}:\n`+XLSX.utils.sheet_to_csv(wb.Sheets[n],{FS:"\t",blankrows:false})).join("\n\n")}
  else if(["txt","csv","md"].includes(ext)){t=new TextDecoder().decode(ab)}
  else t=`[vrste datoteke .${ext} ni mogoče prebrati – upoštevaj le ime datoteke]`;
  t=t.replace(/\n{3,}/g,"\n\n").trim();
  GRAD_TXT[p.id]=t;return t;
}
async function gradivoZaZapisnik(s){
  const MAX_ENO=30000,MAX_VSE=120000;let skupaj=0;const kosi=[],napake=[];
  for(const [i,t] of (s.tocke||[]).entries()){
    for(const p of (t.priloge||[])){
      let txt;try{txt=await besediloDatoteke(p)}catch(e){napake.push(p.ime);txt=`[datoteke ni bilo mogoče prebrati: ${e.message||e}]`}
      if(txt.length>MAX_ENO)txt=txt.slice(0,MAX_ENO)+"\n[… besedilo skrajšano]";
      if(skupaj+txt.length>MAX_VSE)txt=txt.slice(0,Math.max(0,MAX_VSE-skupaj))+"\n[… preostalo gradivo izpuščeno zaradi dolžine]";
      skupaj+=txt.length;
      kosi.push(`<gradivo tocka="${i+1}" naslov_tocke="${esc(t.naslov||"")}" datoteka="${esc(p.ime)}">\n${txt}\n</gradivo>`);
    }
  }
  return {besedilo:kosi.join("\n\n"),stevilo:kosi.length,napake};
}

/* ---------- 2: vabilo po e-pošti (osnutek v Outlooku) ---------- */
const MAIL_SCOPES=["Mail.ReadWrite"];
let CAPTURE=null; // med pripravo e-pošte saveFile shrani datoteke sem namesto prenosa
const isMail=m=>/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(String(m||"").trim());
function mailState(){
  const s=ui.draft;if(!ui.mail||ui.mail.sejaId!==s.id){
    const d=druzba();ui.mail={sejaId:s.id,to:d.clani.filter(c=>c.ime&&isMail(c.mail)).map(c=>c.mail.trim()),cc:false,vabilo:true,paket:false,priloge:true,link:null,busy:false}}
  return ui.mail;
}
function mailBesedilo(s){
  const d=druzba(),dop=s.vrsta==="korespondencna";
  const L=["Spoštovani člani nadzornega sveta,",""];
  if(dop)L.push(`v prilogi vam pošiljam gradivo za ${s.stevilka}. korespondenčno sejo nadzornega sveta družbe ${d.naziv}. Glasovanje poteka do ${fmtDateLong(s.datum)}${s.ura?", do "+s.ura+" ure":""}.`);
  else L.push(`v prilogi vam pošiljam vabilo na ${s.stevilka}. sejo nadzornega sveta družbe ${d.naziv}, ki bo v ${fmtDateLong(s.datum)}${s.ura?", ob "+s.ura+" uri":""}${s.kraj?", "+s.kraj:""}, z gradivom.`);
  L.push("","Dnevni red:");(s.tocke||[]).forEach((t,i)=>L.push(`${i+1}. ${t.naslov}`));
  L.push("",dop?"Prosim, da svoj glas sporočite do navedenega roka.":"Prosim, da morebitno odsotnost pravočasno sporočite.","","Lep pozdrav,",predsednica(),"predsednica nadzornega sveta");
  return L.join("\n");
}
async function capture(fn){CAPTURE=[];try{await fn();return CAPTURE}finally{CAPTURE=null}}
async function mailPriloge(m,s){
  const att=[];
  if(m.vabilo){const vab=s.vabilo||sestaviVabilo();att.push(...await capture(()=>saveDocx(fname(`Vabilo_${s.stevilka}_seja_NS_${s.datum}`)+".docx",textToW(vab))))}
  if(m.paket)att.push(...await capture(()=>paketGradiva()));
  if(m.priloge&&vseP(s).length){
    if(!Sync.account)throw new Error("za pripeto gradivo iz OneDriva se prijavite v OneDrive ali odkljukajte »Pripeto gradivo«");
    for(const p of vseP(s)){toast("Prenašam "+p.ime+" iz OneDriva …",4000);att.push({name:p.ime,blob:await Sync.download(p.id)})}
  }
  const total=att.reduce((a,x)=>a+x.blob.size,0);
  if(total>24e6)throw new Error(`priloge skupaj merijo ${fmtSize(total)}, kar je preveč za e-pošto (največ okoli 24 MB). Večje gradivo delite prek OneDriva.`);
  return att;
}
function mailZadeva(s,d){return `${s.vrsta==="korespondencna"?"Korespondenčna seja":"Vabilo na sejo"} NS – ${s.stevilka}. seja, ${d.naziv} (${fmtDate(s.datum)})`}
/* Sporočilo kot datoteka .eml: Outlook na računalniku jo odpre kot novo, neposlano sporočilo (X-Unsent: 1).
   Ne potrebuje nobenega dovoljenja Microsoft. */
const b64utf=t=>{const u=new TextEncoder().encode(t);let b="";for(let i=0;i<u.length;i+=0x8000)b+=String.fromCharCode.apply(null,u.subarray(i,i+0x8000));return btoa(b)};
const encW=t=>/^[\x20-\x7e]*$/.test(t)?t:`=?UTF-8?B?${b64utf(t)}?=`;
const wrap76=b=>b.replace(/.{1,76}/g,"$&\r\n");
async function blobB64(blob){const u=new Uint8Array(await blob.arrayBuffer());let b="";for(let i=0;i<u.length;i+=0x8000)b+=String.fromCharCode.apply(null,u.subarray(i,i+0x8000));return btoa(b)}
const MIME_EXT={pdf:"application/pdf",docx:"application/vnd.openxmlformats-officedocument.wordprocessingml.document",doc:"application/msword",xlsx:"application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",xls:"application/vnd.ms-excel",pptx:"application/vnd.openxmlformats-officedocument.presentationml.presentation",jpg:"image/jpeg",jpeg:"image/jpeg",png:"image/png",txt:"text/plain",zip:"application/zip"};
async function pripraviEml(){
  const s=ui.draft,d=druzba(),m=mailState();
  const to=m.to.filter(isMail);if(!to.length){toast("Izberite vsaj enega prejemnika z e-naslovom.");return}
  m.busyEml=true;render();
  try{
    const att=await mailPriloge(m,s);
    const ime=e=>{const c=d.clani.find(x=>(x.mail||"").trim().toLowerCase()===e.toLowerCase());return c?c.ime:""};
    const addr=e=>{const n=ime(e);return n?`"${encW(n)}" <${e}>`:`<${e}>`};
    const B="----=_NS_"+uid();
    const L=["X-Unsent: 1","MIME-Version: 1.0",`To: ${to.map(addr).join(", ")}`];
    if(m.cc&&isMail(d.direktorMail))L.push(`Cc: ${d.direktor?`"${encW(d.direktor)}" `:""}<${d.direktorMail.trim()}>`);
    L.push(`Subject: ${encW(mailZadeva(s,d))}`,`Content-Type: multipart/mixed; boundary="${B}"`,"","This is a multi-part message in MIME format.","",
      `--${B}`,"Content-Type: text/html; charset=utf-8","Content-Transfer-Encoding: base64","",
      wrap76(b64utf(`<html><body><div style="font-family:Calibri,Arial,sans-serif;font-size:11pt">${esc(mailBesedilo(s)).replace(/\n/g,"<br>")}</div></body></html>`)));
    for(const a of att){
      const ext=(a.name.split(".").pop()||"").toLowerCase();const n=encW(a.name);
      L.push(`--${B}`,`Content-Type: ${MIME_EXT[ext]||"application/octet-stream"}; name="${n}"`,"Content-Transfer-Encoding: base64",`Content-Disposition: attachment; filename="${n}"`,"",wrap76(await blobB64(a.blob)));
    }
    L.push(`--${B}--`,"");
    await saveFile(fname(`Vabilo_${s.stevilka}_seja_NS_${s.datum}`)+".eml",new Blob([L.join("\r\n")],{type:"message/rfc822"}));
    toast("Sporočilo je pripravljeno. Odprite preneseno datoteko .eml – Outlook ga odpre kot novo sporočilo z vsemi prilogami.",9000);
  }catch(e){toast("Sporočila ni bilo mogoče pripraviti: "+(e.message||e),8000)}
  m.busyEml=false;render();
}
async function pripraviEposto(){
  const s=ui.draft,d=druzba(),m=mailState();
  if(!Sync.account){toast("Za pripravo e-pošte se prijavite v OneDrive (Nastavitve → OneDrive).",6000);return}
  const to=m.to.filter(isMail);if(!to.length){toast("Izberite vsaj enega prejemnika z e-naslovom.");return}
  let tok;try{tok=await gTok(MAIL_SCOPES)}catch(e){await gConsent(MAIL_SCOPES,"mail");return}
  m.busy=true;m.link=null;render();
  try{
    const att=await mailPriloge(m,s);
    const api=(path,opts={})=>fetch("https://graph.microsoft.com/v1.0"+path,{...opts,headers:{Authorization:"Bearer "+tok,"Content-Type":"application/json",...(opts.headers||{})}});
    const ime=e=>{const c=d.clani.find(x=>(x.mail||"").trim().toLowerCase()===e.toLowerCase());return c?c.ime:""};
    const msg={subject:mailZadeva(s,d),
      body:{contentType:"HTML",content:`<div style="font-family:Calibri,Arial,sans-serif;font-size:11pt">${esc(mailBesedilo(s)).replace(/\n/g,"<br>")}</div>`},
      toRecipients:to.map(e=>({emailAddress:{address:e,name:ime(e)}})),
      ccRecipients:m.cc&&isMail(d.direktorMail)?[{emailAddress:{address:d.direktorMail.trim(),name:d.direktor||""}}]:[]};
    const r=await api("/me/messages",{method:"POST",body:JSON.stringify(msg)});
    if(r.status===401||r.status===403){m.busy=false;await gConsent(MAIL_SCOPES,"mail");return}
    if(!r.ok)throw new Error("Outlook "+r.status);
    const j=await r.json();
    for(const a of att){
      const ab=await a.blob.arrayBuffer();
      if(a.blob.size<3e6){
        let bin="";const u=new Uint8Array(ab);for(let k=0;k<u.length;k+=0x8000)bin+=String.fromCharCode.apply(null,u.subarray(k,k+0x8000));
        const q=await api(`/me/messages/${encodeURIComponent(j.id)}/attachments`,{method:"POST",body:JSON.stringify({"@odata.type":"#microsoft.graph.fileAttachment",name:a.name,contentBytes:btoa(bin)})});
        if(!q.ok)throw new Error("priloga "+a.name+": "+q.status);
      }else{
        const q=await api(`/me/messages/${encodeURIComponent(j.id)}/attachments/createUploadSession`,{method:"POST",body:JSON.stringify({AttachmentItem:{attachmentType:"file",name:a.name,size:a.blob.size}})});
        if(!q.ok)throw new Error("priloga "+a.name+": "+q.status);
        const {uploadUrl}=await q.json();const CH=3*1024*1024;
        for(let pos=0;pos<a.blob.size;pos+=CH){const end=Math.min(pos+CH,a.blob.size);
          const u=await fetch(uploadUrl,{method:"PUT",headers:{"Content-Type":"application/octet-stream","Content-Range":`bytes ${pos}-${end-1}/${a.blob.size}`},body:a.blob.slice(pos,end)});
          if(!u.ok)throw new Error("priloga "+a.name+": "+u.status)}
      }
    }
    m.link=j.webLink||"https://outlook.office.com/mail/drafts";
    toast("Osnutek e-pošte je v mapi Osnutki v Outlooku. Preglejte ga in pošljite.",7000);
  }catch(e){toast("E-pošte ni bilo mogoče pripraviti: "+(e.message||e.errorMessage||e),8000)}
  m.busy=false;render();
}
function vEposta(){
  const s=ui.draft,d=druzba(),m=mailState(),cl=d.clani.filter(c=>c.ime),pl=vseP(s);
  const brez=cl.filter(c=>!isMail(c.mail));
  return `<details class="mailbox" ${m.link||m.busy?"open":""}><summary><strong>Pošlji vabilo po e-pošti</strong> <span class="small muted">– pripravi sporočilo v Outlooku</span></summary>
    <div style="display:flex;flex-direction:column;gap:12px;margin-top:10px">
    <div class="fld"><span>Prejemniki</span><div class="checks">${cl.map((c,i)=>isMail(c.mail)?`<label><input type="checkbox" data-mailto="${esc(c.mail.trim())}" ${m.to.includes(c.mail.trim())?"checked":""}>${esc(c.ime)} <span class="muted small">${esc(c.mail)}</span></label>`:"").join("")}
      ${isMail(d.direktorMail)?`<label><input type="checkbox" data-mailcc="1" ${m.cc?"checked":""}>V vednost: ${esc(d.direktor||"direktor")} <span class="muted small">${esc(d.direktorMail)}</span></label>`:""}</div>
      ${brez.length?`<span class="small muted">Brez e-naslova: ${brez.map(c=>esc(c.ime)).join(", ")}. E-naslove vpišete v <button class="btn ghost small" data-tab="nastavitve">Nastavitvah</button>.</span>`:""}</div>
    <div class="fld"><span>Priloge</span><div class="checks">
      <label><input type="checkbox" data-mailopt="vabilo" ${m.vabilo?"checked":""}>Vabilo (Word)</label>
      <label><input type="checkbox" data-mailopt="paket" ${m.paket?"checked":""}>Paket gradiva (Word: vabilo, zapisnik prejšnje seje, sklepi, poslovanje)</label>
      ${pl.length?`<label><input type="checkbox" data-mailopt="priloge" ${m.priloge?"checked":""}>Pripeto gradivo (${pl.length} ${pl.length===1?"datoteka":pl.length<5?"datoteke":"datotek"}, ${esc(fmtSize(pl.reduce((a,p)=>a+(p.velikost||0),0)))})</label>`:""}</div></div>
    <details class="small"><summary style="cursor:pointer">Besedilo e-pošte</summary><div class="pre" style="margin-top:6px">${esc(mailBesedilo(s))}</div><p class="small muted">Besedilo lahko pred pošiljanjem uredite v Outlooku.</p></details>
    <div class="row"><button class="btn primary ${m.busyEml?"busy":""}" data-act="mail-eml" ${m.busyEml?"disabled":""}>${m.busyEml?"Pripravljam sporočilo ":"Odpri kot novo sporočilo v Outlooku"}</button>
      <button class="btn ghost ${m.busy?"busy":""}" data-act="mail-pripravi" ${m.busy||!Sync.account?"disabled":""}>${m.busy?"Shranjujem osnutek ":"Shrani v mapo Osnutki"}</button>
      ${m.link?`<a class="btn" href="${esc(m.link)}" target="_blank" rel="noopener">Odpri osnutek v Outlooku</a>`:""}</div>
    ${isDirty()?`<p class="small" style="color:var(--warn)">Seja ima neshranjene spremembe. E-pošta se pripravi iz trenutnega besedila na zaslonu.</p>`:""}
    <p class="small muted"><strong>Odpri kot novo sporočilo:</strong> prenese se datoteka .eml; ko jo odprete, jo Outlook na računalniku odpre kot novo sporočilo s prejemniki, besedilom in prilogami. Preglejte ga in kliknite Pošlji. Ne potrebuje nobenega dovoljenja.${isIOS?" Na iPhonu ta način ne deluje dobro – uporabite ga na računalniku.":""}<br>
      <strong>Shrani v mapo Osnutki:</strong> osnutek se shrani neposredno v Outlook. Potrebuje enkratno odobritev skrbnika vašega Microsoft 365.<br>Aplikacija sama ne pošlje ničesar.</p>
    </div></details>`;
}

/* ---------- 3: pregled vseh družb ---------- */
function izjOpozorilaZa(did){
  const dr=(D.col.druzbe||{})[did];if(!dr)return 0;
  const izj=Object.fromEntries(liveCol("izjave").filter(([,r])=>r.druzbaId===did).map(([,r])=>[r.kljuc,r]));
  if(!Object.keys(izj).length)return 0;
  return (dr.clani||[]).filter(c=>c.ime).filter(c=>{const r=izj[izjKey(c.ime)]||{};return IZJ.some(([k])=>{const st=izjStatus(r[k])[1];return st==="bad"||st==="warn"||!r[k]})}).length;
}
function vVseDruzbe(){
  const dr=liveCol("druzbe");if(dr.length<2)return "";
  const t=today(),t30=addDays(t,30),dn=druzbeNazivi();
  const seje=liveCol("seje"),sk=liveCol("sklepi").filter(([,k])=>isOpen(k)&&dn[k.druzbaId]);
  const rows=dr.sort((a,b)=>(a[1].naziv||"").localeCompare(b[1].naziv||"","sl")).map(([id,d])=>{
    const nx=seje.filter(([,s])=>s.druzbaId===id&&s.datum>=t&&s.status!=="potrjena").sort((a,b)=>a[1].datum.localeCompare(b[1].datum))[0];
    const nep=seje.filter(([,s])=>s.druzbaId===id&&s.datum<t&&s.status!=="potrjena").length;
    const o=sk.filter(([,k])=>k.druzbaId===id),z=o.filter(([,k])=>k.rok&&k.rok<t).length,iz=izjOpozorilaZa(id);
    return `<tr class="${id===S.druzbaId?"cur":""}"><td><button class="linkbtn" data-act="vse-odpri" data-id="${id}">${esc(d.naziv||"Brez naziva")}</button></td>
      <td>${nx?`${esc(fmtDate(nx[1].datum))}${nx[1].ura?", "+esc(nx[1].ura):""} <span class="small muted">· ${esc(nx[1].stevilka)}. seja</span>`:`<span class="muted">ni sklicane</span>`}${nep?`<div class="small" style="color:var(--warn)">${nep} ${nep===1?"zapisnik ni potrjen":"zapisnikov ni potrjenih"}</div>`:""}</td>
      <td class="r num">${o.length}</td><td class="r num" ${z?'style="color:var(--bad);font-weight:600"':""}>${z}</td>
      <td>${iz?`<span class="chip warn">${iz} ${iz===1?"član":"članov"}</span>`:`<span class="muted small">v redu</span>`}</td></tr>`}).join("");
  const roki=sk.filter(([,k])=>k.rok&&k.rok<=t30).sort((a,b)=>a[1].rok.localeCompare(b[1].rok)).slice(0,12);
  const pr=seje.filter(([,s])=>dn[s.druzbaId]&&s.datum>=t&&s.datum<=addDays(t,45)).sort((a,b)=>a[1].datum.localeCompare(b[1].datum));
  return `<section class="panel"><div class="panel-head"><h2>Vse družbe</h2><span class="small muted">${dr.length} družb</span></div>
    <div style="overflow-x:auto"><table class="vse"><thead><tr><th>Družba</th><th>Naslednja seja</th><th class="r">Odprti sklepi</th><th class="r">Rok pretekel</th><th>Izjave</th></tr></thead><tbody>${rows}</tbody></table></div>
    ${pr.length||roki.length?`<div class="grid2">
      <div><h3>Seje v naslednjih 45 dneh</h3>${pr.length?`<div class="list">${pr.map(([id,s])=>`<button class="item linkitem" data-act="vse-seja" data-id="${id}"><span class="main"><strong>${esc(fmtDate(s.datum))}${s.ura?", "+esc(s.ura):""}</strong> · ${esc(s.stevilka)}. seja<div class="small muted">${esc(dn[s.druzbaId])}</div></span>${chip(SEJA_ST,s.status)}</button>`).join("")}</div>`:`<p class="small muted">Ni sklicanih sej.</p>`}</div>
      <div><h3>Roki sklepov v naslednjih 30 dneh in zapadli</h3>${roki.length?`<div class="list">${roki.map(([id,k])=>`<button class="item linkitem" data-act="vse-sklep" data-id="${id}"><span class="main">${esc(trunc(k.besedilo,110))}<div class="small muted">${esc(k.oznaka||"")} · ${esc(dn[k.druzbaId])}${k.zadolzen?" · "+esc(k.zadolzen):""}</div></span><span class="chip ${k.rok<t?"bad":"warn"}">${k.rok<t?"zapadel ":"rok "}${esc(fmtDate(k.rok))}</span></button>`).join("")}</div>`:`<p class="small muted">Ni bližnjih rokov.</p>`}</div></div>`:""}
  </section>`;
}
async function v4Act(a,id,b){
  switch(a){
    case "pril-brisi":{const [i,j]=String(id).split(":").map(Number);if(arm("pr-"+i+"-"+j))await odstraniGradivo(i,j);return true}
    case "mail-pripravi":await pripraviEposto();return true;
    case "mail-eml":await pripraviEml();return true;
    case "vse-odpri":setDruzba(id);go("pregled");return true;
    case "vse-seja":{const s=(D.col.seje||{})[id];if(!s)return true;if(s.druzbaId!==S.druzbaId){LS.set("druzba",s.druzbaId);derive()}openSeja(id);return true}
    case "vse-sklep":{const k=(D.col.sklepi||{})[id];if(!k)return true;if(k.druzbaId!==S.druzbaId){LS.set("druzba",k.druzbaId);derive()}ui.filter="vsi";go("sklepi");ui.sklepEdit=clone(S.sklepi.find(x=>x.id===id));render();window.scrollTo({top:0});return true}
  }
  return false;
}

/* ---------- dogodki ---------- */
document.addEventListener("click",ev=>{
  const b=ev.target.closest("[data-act],[data-tab]");if(!b||b.disabled)return;
  if(b.tagName==="LABEL"||b.tagName==="A")return;
  if(b.dataset.tab){go(b.dataset.tab);return}
  act(b.dataset.act,b.dataset.id,b);
});
function arm(key){if(ui.confirm===key){ui.confirm=null;return true}ui.confirm=key;clearTimeout(arm._t);arm._t=setTimeout(()=>{ui.confirm=null;rr()},4000);render();return false}
async function act(a,id){
  const s=ui.draft;
  if(await v3Act(a,id))return;
  if(await v4Act(a,id))return;
  if(a==="clan-dodaj"){await act("nastavitve-shrani");const r=strip(S.druzba||{});r.clani=(druzba().clani||[]).concat([{ime:"",funkcija:"član",mail:""}]);write("druzbe/"+S.druzbaId,r);render();return}
  switch(a){
    case "nova-seja":novaSeja();break;
    case "odpri-sejo":openSeja(id);break;
    case "nazaj":if(Rec.active){toast("Najprej ustavite snemanje.");break}
      if((isDirty()||ui.prepis!==ui.prepisSaved)&&ui.confirm!=="leave"){ui.confirm="leave";toast("Imate neshranjene spremembe. Kliknite »Vse seje« še enkrat za izhod brez shranjevanja.");setTimeout(()=>ui.confirm=null,4000);break}
      ui.confirm=null;ui.sejaId=null;ui.draft=null;render();break;
    case "brisi-sejo":if(Rec.active){toast("Najprej ustavite snemanje.");break}
      if(arm("seja")){const sid=ui.sejaId;ui.sejaId=null;ui.draft=null;write("seje/"+sid,null);if(S.prepisi[sid])write("prepisi/"+sid,null);toast("Seja je izbrisana.");render()}break;
    case "tocka-dodaj":s.tocke.push({naslov:"",gradivo:"",predlog:""});render();break;
    case "tocka-brisi":s.tocke.splice(+id,1);render();break;
    case "tocka-gor":{const i=+id;[s.tocke[i-1],s.tocke[i]]=[s.tocke[i],s.tocke[i-1]];render();break}
    case "tocka-dol":{const i=+id;[s.tocke[i+1],s.tocke[i]]=[s.tocke[i],s.tocke[i+1]];render();break}
    case "vabilo-sestavi":s.vabilo=sestaviVabilo();render();break;
    case "vabilo-word":saveDocx(fname(`Vabilo_${s.stevilka}_seja_NS_${s.datum}`)+".docx",textToW(s.vabilo));break;
    case "zapisnik-word":saveZapisnikDocx(fname(`Zapisnik_${s.stevilka}_seja_NS_${s.datum}`)+".docx",s.zapisnik).catch(e=>toast("Izvoz ni uspel: "+(e.message||e),6000));break;
    case "kopiraj":{const t=document.getElementById(id);if(!t)break;try{await navigator.clipboard.writeText(t.value);toast("Besedilo je kopirano.")}catch(e){t.focus();t.select();toast("Besedilo je označeno – kopirajte ga.")}break}
    case "vpr-pripravi":await pripraviVprasanja();break;
    case "paket":try{await paketGradiva()}catch(e){toast("Paketa ni bilo mogoče pripraviti: "+(e.message||e),6000)}break;
    case "izbrisi-posnetek":if(arm("izbr-"+id))await izbrisiPosnetek(id);break;
    case "zapisnik-odkleni":if(arm("odk")){ui.unlock=ui.unlock||{};ui.unlock[ui.sejaId]=true;toast("Zapisnik je odklenjen za popravek. Spremembe shranite s Shrani sejo.",5000);render()}break;
    case "por-pripravi":await pripraviPorocilo();break;
    case "por-word":{const y=ui.porLeto||(new Date().getFullYear()-1);const t=(($("#por-besedilo")||{}).value)||porDoc(y).besedilo||"";
      saveBodyDocx(fname(`Porocilo_NS_skupscini_${y}`)+".docx",T=>letterhead(T)+textParas(t)).catch(e=>toast("Izvoz ni uspel: "+(e.message||e)));break}
    case "koledar":koledar();break;
    case "pravila-shrani":{const v=($("#seja-pravila").value||"").trim();write("druzbe/"+S.druzbaId,{...strip(S.druzba),pravila:v});toast("Pravila so shranjena.");render();break}
    case "zapisnik-predloga":{const t=(s.zapisnik||"").trim();if(!t)break;const naziv=`Zapisnik ${s.stevilka}. seje, ${fmtDate(s.datum)}`;
      const ex=S.predloge.find(p=>p.sejaId===ui.sejaId);write("predloge/"+(ex?ex.id:uid()),{naziv,besedilo:t.slice(0,MAXC),datum:new Date().toISOString(),sejaId:ui.sejaId});
      toast(ex?"Predloga za to sejo je posodobljena.":"Zapisnik je shranjen med pretekle zapisnike in bo vzorec za naslednje.",5000);break}
    case "prepis-shrani":{const t=ui.prepis||"";write("prepisi/"+ui.sejaId,{besedilo:t,posodobljeno:new Date().toISOString()});ui.prepisSaved=t;toast("Prepis je shranjen.");render();break}
    case "zapisnik-pripravi":await pripraviZapisnik();break;
    case "zapisnik-ustavi":if(zapisnikCtl)zapisnikCtl.abort();break;
    case "sklepi-izlusci":await izlusciSklepe();break;
    case "izl-preklici":ui.izlusceni=null;render();break;
    case "manual-kopiraj":{const t=ui.manual.prompt;try{await navigator.clipboard.writeText(t);toast("Navodilo je kopirano. Prilepite ga v Claude.")}catch(e){const ta=$("#manualPrompt");ta.hidden=false;ta.focus();ta.select();toast("Navodilo je označeno – kopirajte ga.")}break}
    case "manual-uporabi":manualApply();break;
    case "manual-preklici":ui.manual=null;render();break;
    case "sklepi-dodaj":{const sel=(ui.izlusceni||[]).filter(k=>k.sel);sel.forEach(k=>write("sklepi/"+uid(),{oznaka:k.oznaka,besedilo:k.besedilo,zadolzen:k.zadolzen,rok:k.rok,status:"odprt",porocilo:"",sejaId:ui.sejaId,ustvarjeno:new Date().toISOString()}));
      ui.izlusceni=null;toast(sel.length?`V evidenco dodanih ${sel.length} sklepov.`:"Ni izbranih sklepov.");render();break}
    case "seja-shrani":{write("seje/"+ui.sejaId,strip(s));const sv=savedSeja();ui._draftU=sv&&sv._u;updateDirty();
      if(ui.prepis!==ui.prepisSaved){write("prepisi/"+ui.sejaId,{besedilo:ui.prepis||"",posodobljeno:new Date().toISOString()});ui.prepisSaved=ui.prepis;toast("Seja in prepis sta shranjena.")}else toast("Seja je shranjena.");break}
    case "seja-zavrzi":{const sv=savedSeja();if(sv){ui.draft=clone(sv);ui._draftU=sv._u;render();toast("Spremembe so zavržene.")}break}
    case "rec-start":Rec.start();break;
    case "rec-pause":Rec.pause();break;
    case "rec-resume":Rec.resume();break;
    case "rec-stop":Rec.stop();break;
    case "pos-predvajaj":{const b=await IDB.get("blobs",id);if(b){ui.audioUrl[id]=URL.createObjectURL(b);render()}break}
    case "pos-shrani":{const p=S.posnetki.find(x=>x.id===id);let b=await IDB.get("blobs",id);
      if(!b&&p&&p.onedriveId){try{toast("Prenašam posnetek iz OneDriva …",8000);b=await Sync.download(p.onedriveId)}catch(e){toast("Prenos ni uspel: "+(e.message||e.code||e));break}}
      if(b)saveFile(p?p.ime:"posnetek.m4a",b);break}
    case "pos-nalozi":uploadRec(id);break;
    case "pos-brisi-lokalno":if(arm("pl-"+id)){await IDB.del("blobs",id);Rec.local.delete(id);if(ui.audioUrl[id]){URL.revokeObjectURL(ui.audioUrl[id]);delete ui.audioUrl[id]}toast("Posnetek je odstranjen s te naprave, v OneDrivu ostane.");render()}break;
    case "pos-brisi":if(arm("pd-"+id)){await IDB.del("blobs",id).catch(()=>{});Rec.local.delete(id);write("posnetki/"+id,null);toast("Posnetek je izbrisan iz aplikacije. Kopija v OneDrivu (če obstaja) ostane v mapi Posnetki.",6000);render()}break;
    case "filter":ui.filter=id;ui.sklepEdit=null;render();break;
    case "sklep-nov":ui.sklepEdit={oznaka:"",besedilo:"",zadolzen:"",rok:"",status:"odprt",porocilo:"",sejaId:""};render();setTimeout(()=>{const e=$("#sk-oznaka");if(e)e.focus()},0);break;
    case "sklep-uredi":ui.sklepEdit=clone(S.sklepi.find(x=>x.id===id));render();window.scrollTo({top:0});break;
    case "sklep-preklici":ui.sklepEdit=null;render();break;
    case "sklep-shrani":{const e=ui.sklepEdit;if(!e.besedilo.trim()){toast("Vpišite besedilo sklepa.");break}const sid=e.id||uid();const data=strip(e);if(!data.ustvarjeno)data.ustvarjeno=new Date().toISOString();
      write("sklepi/"+sid,data);ui.sklepEdit=null;toast("Sklep je shranjen.");render();break}
    case "sklep-brisi":if(arm("sk-"+id)){write("sklepi/"+id,null);ui.sklepEdit=null;render()}break;
    case "sklepi-word":sklepiWord();break;
    case "fin-obd":ui.obd=+id;render();break;
    case "fin-vse":ui.finVse=!ui.finVse;render();break;
    case "plan-vse":ui.planVse=!ui.planVse;render();break;
    case "fin-plan-brisi":if(arm("fp")){const k=String(ui.leto);const doc=strip(S.finance[k]);delete doc.plan;write(fdPath("finance",ui.leto),doc);render()}break;
    case "fin-obd-brisi":if(arm("fo-"+id)){const k=String(ui.leto);const doc=strip(S.finance[k]);delete doc.obdobja[id];write(fdPath("finance",ui.leto),doc);ui.obd=null;render()}break;
    case "fin-rocno":ui.finRocno={leto:ui.leto,do:6};render();break;
    case "fr-preklici":ui.finRocno=null;render();break;
    case "fr-shrani":{const y=+$("#fr-leto").value,dm=+$("#fr-do").value,g=id=>parseNum($(id).value);if(!y){toast("Vpišite leto.");break}
      const rows=[{naziv:"Skupaj odhodki",sek:"o",tip:"s",plan:g("#fr-op"),real:g("#fr-or"),lani:g("#fr-ol")},{naziv:"Skupaj prihodki",sek:"p",tip:"s",plan:g("#fr-pp"),real:g("#fr-pr"),lani:g("#fr-pl")}];
      const doc=strip(S.finance[String(y)]||{});doc.leto=y;doc.druzbaId=S.druzbaId;doc.obdobja=doc.obdobja||{};doc.obdobja[dm]={do:dm,rows,vir:"ročni vnos",uvozeno:new Date().toISOString(),sejaId:""};
      write(fdPath("finance",y),doc);ui.finRocno=null;ui.leto=y;ui.obd=dm;render();toast("Obdobje je shranjeno.");break}
    case "imp-preklici":ui.imp=null;render();break;
    case "imp-list":ui.imp.cur=+id;render();break;
    case "imp-uvozi":if(!ui.imp.sheets.some(x=>x.sel)){toast("Označite vsaj en list.");break}doImport();break;
    case "fin-word":finWord();break;
    case "kpi-privzeti":dirSet(ui.leto,d=>{d.kazalniki=[
      {id:uid(),naziv:"Prihodki od prodaje",vir:"prihodki",utez:30},
      {id:uid(),naziv:"Poslovni izid",vir:"rezultat",utez:30},
      {id:uid(),naziv:"Realizacija sklepov nadzornega sveta",vir:"sklepi",utez:20},
      {id:uid(),naziv:"Izvedba letnih razvojnih ciljev (ocena NS)",vir:"rocno",utez:20,enota:"%",cilj:100}]});render();break;
    case "kpi-dodaj":dirSet(ui.leto,d=>{d.kazalniki.push({id:uid(),naziv:"",vir:"rocno",utez:10})});render();break;
    case "kpi-brisi":dirSet(ui.leto,d=>{d.kazalniki.splice(+id,1)});render();break;
    case "dir-porocilo":await dirPorocilo();break;
    case "dir-word":{const t=($("#dir-por")||{}).value||ui.dirPorocilo;const d=druzba();saveDocx(fname(`Porocilo_uspesnost_direktorja_${ui.leto}`)+".docx",wPara(d.naziv,{b:true})+wPara("Nadzorni svet")+wPara("")+wPara(`POROČILO O POSLOVNI USPEŠNOSTI DIREKTORJA ZA LETO ${ui.leto}`,{b:true,sz:26})+wPara("")+textToW(t)+wPara("")+
      wTable([["Kazalnik","Utež %","Cilj","Realizacija","Doseganje"],...(dirData(ui.leto).kazalniki||[]).map(k=>{const c=kpiCalc(k,ui.leto);const u=k.vir==="sklepi"?" %":(k.vir==="rocno"?(k.enota?" "+k.enota:""):" €");const f=v=>v==null?"":NUM.format(Math.round(v))+u;return [k.naziv,String(k.utez??""),f(c.cilj),f(c.real),PCT(c.dos)]}),["Skupna ocena","","","",PCT(dirScore(ui.leto))]]));break}
    case "predloga-prilepi":ui.novaPredloga=true;render();break;
    case "predloga-preklici":ui.novaPredloga=false;render();break;
    case "predloga-shrani":{const n=$("#np-naziv").value.trim()||"Zapisnik",t=$("#np-bes").value.trim();if(!t){toast("Prilepite besedilo zapisnika.");break}
      write("predloge/"+uid(),{naziv:n,besedilo:t.slice(0,MAXC),datum:new Date().toISOString()});ui.novaPredloga=false;toast("Zapisnik je dodan med predloge.");render();break}
    case "predloga-pokazi":ui.predlogaOdprta=ui.predlogaOdprta===id?null:id;render();break;
    case "predloga-brisi":if(arm("p-"+id)){write("predloge/"+id,null);render()}break;
    case "nastavitve-shrani":{const cur=druzba();const d={pravila:(($("#n-pravila")||{}).value||"").trim(),naziv:$("#n-naziv").value.trim()||cur.naziv,naslov:$("#n-naslov").value.trim(),direktor:$("#n-direktor").value.trim(),direktorMail:(($("#n-dirmail")||{}).value||"").trim(),kraj:$("#n-kraj").value.trim(),
      clani:cur.clani.map((c,i)=>({ime:$("#n-cl-ime-"+i).value.trim(),funkcija:$("#n-cl-fun-"+i).value.trim(),mail:(($("#n-cl-mail-"+i)||{}).value||"").trim()}))};
      write("druzbe/"+S.druzbaId,{...strip(S.druzba||{}),...d});toast("Podatki družbe so shranjeni.");render();break}
    case "predloga-word-brisi":if(arm("pw")){const r=strip(S.druzba);delete r.wordPredloga;delete r.wordPredlogaIme;write("druzbe/"+S.druzbaId,r);render()}break;
    case "druzba-dodaj":{const n=(($("#nd-naziv")||{}).value||"").trim();if(!n){toast("Vpišite naziv družbe.");break}const nid=uid();write("druzbe/"+nid,{naziv:n,clani:[{ime:"",funkcija:"predsednica"},{ime:"",funkcija:"namestnik predsednice"},{ime:"",funkcija:"član"}]});setDruzba(nid);ui.tab="nastavitve";render();toast("Družba "+n+" je dodana. Dopolnite podatke in člane NS.");break}
    case "druzba-preklopi":setDruzba(id);break;
    case "druzba-brisi":if(arm("dr-"+id)){const now=Date.now();
      PER_DRUZBA.concat(["finance","direktor","porocila","izjave","nacrti"]).forEach(c=>Object.entries(D.col[c]||{}).forEach(([k,r])=>{if(r&&!r._d&&r.druzbaId===id){D.col[c][k]={_d:1,_u:now};if(c==="seje"&&D.col.prepisi[k])D.col.prepisi[k]={_d:1,_u:now}}}));
      write("druzbe/"+id,null);LS.set("druzba",null);derive();render();toast("Družba in vsi njeni podatki so izbrisani.")}break;
    case "od-prijava":Sync.login();break;
    case "od-odjava":Sync.logout();break;
    case "od-sync":Sync.run();break;
    case "client-shrani":{LS.set("clientId",$("#n-client").value.trim());LS.set("tenant",(($("#n-tenant")||{}).value||"").trim());toast("Client ID je shranjen.");Sync.msal=null;await Sync.init();render();break}
    case "key-shrani":LS.set("apiKey",$("#n-key").value.trim());LS.set("model",$("#n-model").value);toast("Nastavitve za Claude so shranjene.");render();break;
    case "key-test":{ui.busy.key=true;render();try{await claude("Odgovori samo z besedo: deluje",{maxTokens:10,model:"claude-haiku-5-5"});toast("Ključ deluje.")}catch(e){toast(errMsg(e),6000)}ui.busy.key=false;render();break}
    case "sx-shrani":LS.set("sonioxKey",$("#n-sxkey").value.trim());LS.set("sonioxModel",$("#n-sxmodel").value.trim()||"stt-rt-v6");LS.set("sonioxOn",$("#n-sxon").checked);LS.set("sonioxRegion",(($("#n-sxreg")||{}).value)||"us");LS.set("sonioxLegacy",false);toast("Nastavitve za Soniox so shranjene.");render();break;
    case "sx-test":{ui.busy.sx=true;render();try{await Live.test();toast("Ključ Soniox deluje.")}catch(e){toast("Ključ ne deluje: "+(e.message||e),7000)}ui.busy.sx=false;render();break}
    case "izvozi":exportData();break;
    case "skrij-ios":LS.set("hideIosTip",true);render();break;
  }
}
document.addEventListener("input",ev=>{
  const el=ev.target;
  if(ui.draft&&el.dataset.f){ui.draft[el.dataset.f]=el.value;updateDirty();return}
  if(ui.draft&&el.dataset.t){ui.draft.tocke[+el.dataset.i][el.dataset.t]=el.value;updateDirty();return}
  if(el.id==="prepis"){ui.prepis=el.value;updateDirty();const b=$('[data-act="prepis-shrani"]');if(b)b.disabled=ui.prepis===ui.prepisSaved;return}
  if(ui.sklepEdit&&el.dataset.sk){ui.sklepEdit[el.dataset.sk]=el.value;return}
  if(el.id==="dir-kom"){const v=el.value;clearTimeout(ui._komT);ui._komT=setTimeout(()=>dirSet(ui.leto,d=>{d.komentar=v}),600);return}
  if(el.id==="dir-por"){ui.dirPorocilo=el.value;return}
  if(el.id==="vpr-text"){const v=el.value,y=ui.leto,P=finSum(y,ui.obd||undefined).period;clearTimeout(ui._vprT);if(P)ui._vprT=setTimeout(()=>saveVprasanja(y,P.do,v),700);return}
  if(el.dataset.por){const k=el.dataset.por,v=el.value,y=ui.porLeto||(new Date().getFullYear()-1);clearTimeout(ui._porT);ui._porT=setTimeout(()=>porSet(y,{[k]:v}),600);return}
  if(el.id==="manualRes"&&ui.manual){ui.manual.result=el.value;return}
  if(el.id==="isk"){ui.q=el.value;clearTimeout(ui._iskT);ui._iskT=setTimeout(()=>{const r=$("#iskRez");if(r)r.innerHTML=iskRez()},120);return}
  if(el.dataset.nc==="teme"){const i=+el.dataset.i,v=el.value,y=ui.nacrtLeto||new Date().getFullYear();clearTimeout(ui._ncT);ui._ncT=setTimeout(()=>nacrtSet(y,n=>{if(n.vrstice[i])n.vrstice[i].teme=v}),600);return}
  if(el.dataset.izj==="opomba"){const k=el.dataset.k,ime=el.dataset.ime,v=el.value;clearTimeout(ui._izjT);ui._izjT=setTimeout(()=>izjSet(k,ime,{opomba:v}),600);return}
});
document.addEventListener("change",async ev=>{
  const el=ev.target;
  if(el.dataset.pril!=null&&el.files&&el.files.length){const f=[...el.files];el.value="";priloziGradivo(+el.dataset.pril,f);return}
  if(el.dataset.mailto){const m=mailState(),e=el.dataset.mailto;m.to=el.checked?[...new Set([...m.to,e])]:m.to.filter(x=>x!==e);return}
  if(el.dataset.mailcc){mailState().cc=el.checked;return}
  if(el.dataset.mailopt){mailState()[el.dataset.mailopt]=el.checked;return}
  if(el.dataset.izj&&el.dataset.izj!=="opomba"){izjSet(el.dataset.k,el.dataset.ime,{[el.dataset.izj]:el.value});return}
  if(el.dataset.nc==="mesec"||el.dataset.nc==="vrsta"){const i=+el.dataset.i,f=el.dataset.nc,v=f==="mesec"?+el.value:el.value;nacrtSet(ui.nacrtLeto||new Date().getFullYear(),n=>{if(n.vrstice[i])n.vrstice[i][f]=v});return}
  if(el.id==="nacrt-leto"){ui.nacrtLeto=+el.value;ui.confirm=null;render();return}
  if(el.id==="lk-mins"){Lock.setMins(el.value);toast("Nastavitev zaklepa je shranjena.");return}
  if(el.id==="druzbaSel"){if(Rec.active){toast("Najprej ustavite snemanje.");paintSwitch();return}setDruzba(el.value);return}
  if(ui.draft&&el.dataset.prisoten!=null){const p=new Set(ui.draft.prisotni||[]);el.checked?p.add(el.dataset.prisoten):p.delete(el.dataset.prisoten);ui.draft.prisotni=[...p];updateDirty();return}
  if(el.dataset.predloga){const set=new Set(ui.izbranePredloge);el.checked?set.add(el.dataset.predloga):set.delete(el.dataset.predloga);ui.izbranePredloge=[...set];return}
  if(el.dataset.izl!=null){ui.izlusceni[+el.dataset.izl].sel=el.checked;return}
  if(el.dataset.statusId){const sk=S.sklepi.find(x=>x.id===el.dataset.statusId);if(sk){write("sklepi/"+sk.id,{...strip(sk),status:el.value});toast("Status sklepa je posodobljen.")}return}
  if(el.id==="leto"){ui.leto=+el.value;ui.obd=null;ui.dirPorocilo="";render();return}
  if(el.id==="por-leto"){ui.porLeto=+el.value;ui.manual=null;render();return}
  if(el.id==="imp-remap"){ui.imp.remap=el.checked;return}
  if(el.id==="finFile"&&el.files&&el.files[0]){try{await readExcel(el.files[0])}catch(e){toast("Uvoz ni uspel: "+(e.message||e),6000)}el.value="";return}
  if(el.id==="finDocFile"&&el.files&&el.files[0]){const f=el.files[0];el.value="";await finFromDoc(f);return}
  if(el.dataset.impsel!=null){ui.imp.sheets[+el.dataset.impsel].sel=el.checked;render();return}
  if(el.dataset.impcol){const sh=ui.imp.sheets[ui.imp.cur];sh.cols[el.dataset.impcol]=el.value===""?null:+el.value;delete sh.rows;render();return}
  if(el.dataset.impf){const sh=ui.imp.sheets[ui.imp.cur];const k=el.dataset.impf;sh[k]=k==="kind"?el.value:+el.value;
    if((k==="kind"||k==="leto")&&sh.aoa){sh.cols=guessCols(sh);delete sh.rows}
    render();return}
  if(el.id==="imp-seja"){ui.imp.sejaId=el.value;return}
  if(el.dataset.ki!=null){const i=+el.dataset.ki,f=el.dataset.kf;let v=el.type==="checkbox"?el.checked:el.value;
    if(f==="utez"||f==="cilj"||f==="realizacija")v=parseNum(v);
    dirSet(ui.leto,d=>{const k=d.kazalniki[i];if(!k)return;if(f==="cilj"&&v==null)delete k.cilj;else k[f]=v; if(f==="vir"){delete k.cilj;delete k.realizacija}});
    if(f==="vir"||f==="manjse")render();return}
  if(el.id==="prepisFile"&&el.files&&el.files[0]){try{const t=await readFileText(el.files[0]);ui.prepis=t.trim();render();toast("Prepis je naložen ("+NUM.format(t.length)+" znakov). Shranite ga.")}catch(e){toast("Branje ni uspelo: "+(e.message||e))}el.value="";return}
  if(el.id==="predlogaFile"&&el.files){let n=0;for(const f of el.files){try{const t=(await readFileText(f)).trim();if(t.length>MAXC)toast(f.name+": skrajšano na prvih "+NUM.format(MAXC)+" znakov.");
      write("predloge/"+uid(),{naziv:f.name.replace(/\.[^.]+$/,""),besedilo:t.slice(0,MAXC),datum:new Date().toISOString()});n++}catch(e){toast("Branje ni uspelo: "+(e.message||e))}}
    el.value="";if(n)toast(`Dodanih ${n} zapisnikov.`);render();return}
  if(el.id==="wordTplFile"&&el.files&&el.files[0]){const f=el.files[0];el.value="";if(!/\.docx$/i.test(f.name)){toast("Izberite datoteko .docx.");return}
    const b64=await new Promise((res,rej)=>{const fr=new FileReader();fr.onload=()=>res(String(fr.result).split(",")[1]);fr.onerror=rej;fr.readAsDataURL(f)});
    try{const z=await JSZip.loadAsync(b64,{base64:true});if(!z.file("word/document.xml"))throw 0}catch(e){toast("Datoteke ni mogoče prebrati kot Wordov dokument.");return}
    write("druzbe/"+S.druzbaId,{...strip(S.druzba||{}),wordPredloga:b64,wordPredlogaIme:f.name});toast("Wordova predloga je shranjena.");return}
  if(el.id==="uvozFile"&&el.files&&el.files[0]){try{const n=importData(JSON.parse(await el.files[0].text()));toast(`Uvoženih ${n} zapisov.`)}catch(e){toast("Uvoz ni uspel: "+(e.message||e),6000)}el.value="";return}
});
window.addEventListener("beforeunload",e=>{persistNow();if(Rec.active){e.preventDefault();e.returnValue=""}});
document.addEventListener("visibilitychange",()=>{
  if(document.visibilityState==="hidden"){persistNow();if(Rec.active&&Rec.mr)try{Rec.mr.requestData()}catch(e){}}
  else{Sync.run();if(Rec.active){Rec.lock();if(Rec.stream&&Rec.stream.getAudioTracks().some(t=>t.readyState==="ended")){toast("Snemanje se je ustavilo, ker je bila aplikacija v ozadju. Posnetek do tega trenutka je shranjen.",8000);Rec.stop()}}}
});
window.addEventListener("online",()=>Sync.run());
window.addEventListener("offline",()=>{if(Sync.account)Sync.set("offline")});
window.addEventListener("beforeinstallprompt",e=>{e.preventDefault();installEvt=e;const b=$("#installBtn");b.hidden=false;b.onclick=async()=>{b.hidden=true;installEvt.prompt();installEvt=null}});
setInterval(()=>{if(document.visibilityState==="visible")Sync.run()},5*60*1000);

/* ---------- zagon ---------- */
const h=(location.hash||"").slice(1);if(["pregled","seje","sklepi","poslovanje","direktor","predloge","porocilo","nastavitve","iskanje","clani"].includes(h))ui.tab=h;
(async function init(){
  let skip=false;try{skip=Date.now()-(+sessionStorage.getItem("ns.unlocked")||0)<180000;sessionStorage.removeItem("ns.unlocked")}catch(e){}
  if(Lock.on()&&!skip){Lock.locked=true;Lock.paint()}
  Lock.bioAvail().then(v=>{ui.bioAvail=v;if(ui.tab==="nastavitve")rr()});
  try{const saved=await IDB.get("kv","data");if(saved&&saved.col){D=saved;COLS.forEach(c=>D.col[c]=D.col[c]||{})}}catch(e){toast("Shramba na napravi ni na voljo – podatki se ne bodo ohranili.",8000)}
  migrateV1();derive();render();paintConn();
  await recoverRecording();render();
  try{if(navigator.storage&&navigator.storage.persist)navigator.storage.persist()}catch(e){}
  await Sync.init();
  {const cp=LS.get("consentPending","");if(cp){LS.set("consentPending","");if(cp==="mail"&&Sync.account)toast("Dovoljenje za pripravo e-pošte je podano. Odprite sejo in kliknite »Pripravi osnutek v Outlooku« še enkrat.",9000)}}
  if(LS.get("calPending",false)){LS.set("calPending",false);if(Sync.account){try{await Cal.token();Cal.activate()}catch(e){toast("Povezava s koledarjem ni uspela – dovoljenje ni bilo podano.",7000)}}}
  if(location.hash.includes("code=")||location.hash.includes("error="))try{history.replaceState(null,"",location.pathname+"#"+ui.tab)}catch(e){}
  render();
  if("serviceWorker" in navigator&&location.protocol!=="file:"){
    navigator.serviceWorker.register("sw.js").then(reg=>{
      reg.addEventListener("updatefound",()=>{const w=reg.installing;w&&w.addEventListener("statechange",()=>{if(w.state==="installed"&&navigator.serviceWorker.controller){toast("Na voljo je nova različica – zaprite in znova odprite aplikacijo.",8000);w.postMessage("skipWaiting")}})});
    }).catch(()=>{});
  }
})();
})();
