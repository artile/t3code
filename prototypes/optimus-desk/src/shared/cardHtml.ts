const MARKER = "data-desk-card-style";

/** Mobile-only compact composer tweaks + horizontal swipe bridge for the sandboxed card iframe. */
const CARD_HEAD =
  `<style ${MARKER}>` +
  "@media (max-width:520px){" +
  "#oui-bar{margin-top:6px;padding-bottom:2px;gap:4px}" +
  "#oui-send-row{gap:6px}" +
  "#oui-free-input{height:30px;padding:0 9px;font-size:13px}" +
  "#oui-send{height:30px;padding:0 9px;border-radius:8px;font-size:12px}" +
  "}" +
  "</style>" +
  "<script>" +
  "(function(){" +
  "if(window.parent===window)return;" +
  "var sx=0,sy=0,active=false,locked=false,lastDx=0,raf=0;" +
  "function blocked(el){" +
  "while(el&&el!==document.body){" +
  "var tag=el.tagName;" +
  "if(tag==='INPUT'||tag==='TEXTAREA'||tag==='SELECT'||tag==='PRE')return true;" +
  "if(el.classList&&el.classList.contains('openui-scrollable-table-wrapper')&&el.scrollWidth>el.clientWidth+2)return true;" +
  "el=el.parentElement;" +
  "}" +
  "return false;" +
  "}" +
  "function emit(method,params){window.parent.postMessage({jsonrpc:'2.0',method:method,params:params||{}},'*');}" +
  "document.addEventListener('touchstart',function(e){" +
  "if(e.touches.length!==1||blocked(e.target)){active=false;return;}" +
  "var t=e.touches[0];sx=t.clientX;sy=t.clientY;active=true;locked=false;lastDx=0;" +
  "},{passive:true});" +
  "document.addEventListener('touchmove',function(e){" +
  "if(!active||e.touches.length!==1)return;" +
  "var t=e.touches[0],dx=t.clientX-sx,dy=t.clientY-sy;" +
  "if(!locked){" +
  "if(Math.abs(dy)>14&&Math.abs(dy)>Math.abs(dx)){active=false;return;}" +
  "if(Math.abs(dx)<16||Math.abs(dx)<Math.abs(dy)*1.35)return;" +
  "locked=true;" +
  "}" +
  "lastDx=dx;" +
  "if(!raf){raf=requestAnimationFrame(function(){raf=0;if(locked)emit('oui/nav-swipe-move',{dx:lastDx});});}" +
  "},{passive:true});" +
  "function finish(dx,dy){" +
  "var wasLocked=locked;active=false;locked=false;if(raf){cancelAnimationFrame(raf);raf=0;}" +
  "if(wasLocked&&Math.abs(dx)>=80&&Math.abs(dx)>Math.abs(dy)*1.4){" +
  "emit('oui/nav-swipe',{direction:dx>0?'right':'left'});" +
  "}else if(wasLocked){" +
  "emit('oui/nav-swipe-end',{});" +
  "}" +
  "}" +
  "document.addEventListener('touchend',function(e){" +
  "if(!active)return;" +
  "var t=e.changedTouches[0];" +
  "if(!t){finish(0,0);return;}" +
  "finish(t.clientX-sx,t.clientY-sy);" +
  "},{passive:true});" +
  "document.addEventListener('touchcancel',function(){if(active)finish(0,0);},{passive:true});" +
  "})();" +
  "</script>";

export function withDeskCardStyle(html: string): string {
  if (html.includes(MARKER)) return html;
  return html.includes("</head>")
    ? html.replace("</head>", `${CARD_HEAD}</head>`)
    : `${CARD_HEAD}${html}`;
}
