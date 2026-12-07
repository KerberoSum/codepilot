import test from "node:test";
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import vm from "node:vm";

const html=readFileSync(new URL("../frontend/index.html",import.meta.url),"utf8");
const inline=html.slice(html.indexOf("<script>")+8,html.lastIndexOf("</script>"));
const idle=readFileSync(new URL("../frontend/remote-idle.js",import.meta.url),"utf8");

function browser(){
  let time=1000,next=0;
  const timers=new Map(),elements=new Map(),storage=new Map(),listeners=new Map();
  function element(id){
    if(!elements.has(id)){
      const classes=new Set(["remotePage","remoteIdleReturnNotice"].includes(id)?["hidden"]:[]);
      elements.set(id,{id,value:"",checked:true,style:{},
        classList:{add:c=>classes.add(c),remove:c=>classes.delete(c),contains:c=>classes.has(c),
          toggle(c,on){if(on??!classes.has(c))classes.add(c);else classes.delete(c);}},
        focus(){},closest(selector){return selector.includes("#remotePage")?this:null;}
      });
    }
    return elements.get(id);
  }
  const document={hidden:false,fullscreenElement:null,
    getElementById:element,
    addEventListener(type,handler){listeners.set(type,handler);},
    body:{classList:{add(){},remove(){}}},
    exitFullscreen(){this.fullscreenElement=null;return Promise.resolve();}
  };
  const context=vm.createContext({
    console,document,URL,Promise,
    Date:class extends Date{static now(){return time;}},
    setTimeout(fn,delay=0){const id=++next;timers.set(id,{fn,at:time+delay});return id;},
    clearTimeout:id=>timers.delete(id),
    localStorage:{getItem:key=>storage.get(key)??null,setItem:(key,v)=>storage.set(key,v)},
    sessionStorage:{getItem:()=>null},
    navigator:{},addEventListener(){},innerWidth:1400
  });
  context.window=context;
  vm.runInContext(idle,context);
  vm.runInContext(inline,context); // Also parses the complete production script.
  const run=source=>vm.runInContext(source,context);
  run(`
    checkVmAgent=async()=>true;loadVmCapabilities=async()=>{};
    loadVmMissions=async()=>[];refreshVmTaskStatus=async()=>({});
    vmVisibleChats=()=>[];renderVmAgentConversation=()=>{};
    scheduleVmMissionPoll=()=>{};scheduleVmStatusPoll=()=>{};
    startRemoteTransport=()=>{};refreshRemoteScreen=async()=>{};
    setupRemoteIdleReturn();
  `);
  function advance(ms,fire=true){
    const until=time+ms;
    if(fire){
      for(;;){
        const entry=[...timers].filter(([,t])=>t.at<=until).sort((a,b)=>a[1].at-b[1].at)[0];
        if(!entry)break;
        const [id,t]=entry;time=Math.max(time,t.at);timers.delete(id);t.fn();
      }
    }
    time=until;
  }
  function activity(type="keydown",isTrusted=true,inside=true){
    listeners.get(type)({type,isTrusted,target:{closest:()=>inside?element("remotePage"):null}});
  }
  return {run,advance,activity,document,element,storage,timers};
}

test("returns at 60 seconds, stops transport, preserves job/chat/draft",()=>{
  const b=browser();
  b.run('currentVmChat={id:"existing"};vmRemoteBusy=true;remoteSocket={readyState:1,close(){this.closed=true}};switchAppPage("remote")');
  b.element("remoteTextInput").value="繁體中文 draft";
  b.advance(59999);assert.equal(b.run("vmActivePage"),"remote");
  b.advance(1);assert.equal(b.run("vmActivePage"),"agent");
  assert.equal(b.run("remoteSocket"),null);
  assert.equal(b.run("vmRemoteBusy"),true);
  assert.equal(b.run("currentVmChat.id"),"existing");
  assert.equal(b.element("remoteTextInput").value,"繁體中文 draft");
  assert.equal(b.element("remoteIdleReturnNotice").classList.contains("hidden"),false);
});

for(const event of ["pointermove","pointerdown","keydown","input","wheel"]){
  test(event+" resets inactivity, including view-only",()=>{
    const b=browser();b.run('switchAppPage("remote");remoteViewOnly=true');
    b.advance(59000);b.activity(event);b.advance(59000);
    assert.equal(b.run("vmActivePage"),"remote");
    b.advance(1000);assert.equal(b.run("vmActivePage"),"agent");
  });
}

test("background frames, synthetic events and activity outside remote view do not reset idle",()=>{
  const b=browser();b.run('switchAppPage("remote")');b.advance(50000);
  b.activity("input",false);b.activity("pointermove",true,false);
  b.run("scheduleRemoteScreen(700)");b.advance(10000);
  assert.equal(b.run("vmActivePage"),"agent");
});

test("toggle persists; disabling cancels timer and enabling starts a fresh minute",()=>{
  const b=browser();b.run('switchAppPage("remote")');
  b.element("remoteIdleReturnEnabled").checked=false;b.run("remoteIdleReturnChanged()");
  b.advance(120000);assert.equal(b.run("vmActivePage"),"remote");
  assert.equal(b.storage.get("codepilot-remote-idle-return-v1"),"false");
  b.run("setupRemoteIdleReturn()");assert.equal(b.element("remoteIdleReturnEnabled").checked,false);
  b.element("remoteIdleReturnEnabled").checked=true;b.run("remoteIdleReturnChanged()");
  b.advance(60000);assert.equal(b.run("vmActivePage"),"agent");
});

test("checks overdue hidden tabs before reconnecting and exits fullscreen",()=>{
  const b=browser();b.run('switchAppPage("remote")');
  b.document.hidden=true;b.run("handleRemoteVisibilityChange()");
  b.advance(61000,false); // Simulate browser suspension of background timers.
  b.document.hidden=false;b.document.fullscreenElement=b.element("remotePage");
  b.run("handleRemoteVisibilityChange()");
  assert.equal(b.run("vmActivePage"),"agent");
  assert.equal(b.document.fullscreenElement,null);
});

test("held drag and IME composition are not interrupted",()=>{
  const b=browser();b.run('switchAppPage("remote");remotePointerActive=true');
  b.advance(61000);assert.equal(b.run("vmActivePage"),"remote");
  b.run("remotePointerActive=false");b.activity("compositionstart");
  b.advance(61000);assert.equal(b.run("vmActivePage"),"remote");
  b.activity("compositionend");b.advance(59999);
  assert.equal(b.run("vmActivePage"),"remote");
  b.advance(1);assert.equal(b.run("vmActivePage"),"agent");
});

test("queued input completes before return; failed input clears the guard",async()=>{
  const b=browser();b.run('switchAppPage("remote");sendRemoteInputNow=()=>new Promise(resolve=>globalThis.finishInput=resolve)');
  const request=b.run('sendRemoteInput({type:"text",text:"繁體中文"})');
  await Promise.resolve();
  b.advance(61000);assert.equal(b.run("vmActivePage"),"remote");
  b.run("finishInput({ok:true})");await request;
  b.advance(1000);assert.equal(b.run("vmActivePage"),"agent");
  b.run('switchAppPage("remote");sendRemoteInputNow=async()=>{throw new Error("test failure")}');
  await assert.rejects(b.run('sendRemoteInput({type:"key",key:"Enter"})'));
  assert.equal(b.run("remoteIdlePendingInputs"),0);
});

test("leaving cancels idle return and re-entering gets a fresh minute",()=>{
  const b=browser();b.run('switchAppPage("remote")');b.advance(59000);
  b.run('switchAppPage("agent")');b.advance(61000);
  b.run('switchAppPage("remote")');b.advance(59000);
  assert.equal(b.run("vmActivePage"),"remote");
  b.advance(1000);assert.equal(b.run("vmActivePage"),"agent");
});
