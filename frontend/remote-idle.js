// Browser-only inactivity timer. Frame polling and VM jobs do not count as activity.
globalThis.createRemoteIdleReturn=function({onIdle,isBlocked=()=>false,timeoutMs=60000}){
  let active=false,enabled=true,lastActivity=0,timer=null;
  function clear(){clearTimeout(timer);timer=null;}
  function schedule(delay){clear();if(active&&enabled)timer=setTimeout(check,delay);}
  function check(){
    clear();
    if(!active||!enabled)return false;
    const remaining=timeoutMs-(Date.now()-lastActivity);
    if(remaining>0){schedule(remaining);return false;}
    // Do not interrupt a held pointer, IME composition, or queued VM input.
    if(isBlocked()){schedule(1000);return false;}
    active=false;
    onIdle();
    return true;
  }
  return {
    enter(){active=true;lastActivity=Date.now();schedule(timeoutMs);},
    leave(){active=false;clear();},
    touch(){if(!active)return;lastActivity=Date.now();schedule(timeoutMs);},
    setEnabled(value){enabled=!!value;lastActivity=Date.now();schedule(timeoutMs);},
    check
  };
};
