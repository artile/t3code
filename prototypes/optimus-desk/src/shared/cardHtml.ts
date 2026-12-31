const MARKER = "data-desk-card-style";

/**
 * Unifies the sandboxed OUI page into Optimus Desk's single outer card (no double border or blue
 * keyboard ring), keeps consistent padding whether or not `#oui-shell` is present, compacts the
 * mobile composer row, and bridges horizontal touch swipes using screenX/screenY.
 */
const CARD_HEAD =
  `<style ${MARKER}>` +
  "html{padding:0!important;scrollbar-width:none;-ms-overflow-style:none}" +
  "body{margin:0!important;padding:14px 14px 4px!important;box-sizing:border-box!important;scrollbar-width:none;-ms-overflow-style:none}" +
  "html::-webkit-scrollbar,body::-webkit-scrollbar{display:none}" +
  "@media (min-width:768px){body{padding:16px 18px 6px!important}}" +
  "#oui-shell,body.oui-kbd-armed #oui-shell,body.oui-kbd-active #oui-shell{" +
  "border:0!important;border-radius:0!important;background:transparent!important;box-shadow:none!important;padding:0!important" +
  "}" +
  ".openui-callout{background:transparent!important;border-radius:0!important;border-left-width:2.5px!important;padding:2px 0 2px 12px!important}" +
  "body p,body li,body code{overflow-wrap:anywhere}" +
  "@media (max-width:520px),(pointer:coarse){" +
  ".oui-navarmed,.oui-navsel{outline:none!important}" +
  ".oui-kbd-k,#oui-kbd-hint{display:none!important}" +
  "}" +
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
  "var t=e.touches[0];sx=t.screenX;sy=t.screenY;active=true;locked=false;lastDx=0;" +
  "},{passive:true});" +
  "document.addEventListener('touchmove',function(e){" +
  "if(!active||e.touches.length!==1)return;" +
  "var t=e.touches[0],dx=t.screenX-sx,dy=t.screenY-sy;" +
  "if(!locked){" +
  "if(Math.abs(dy)>14&&Math.abs(dy)>Math.abs(dx)){active=false;return;}" +
  "if(Math.abs(dx)<16||Math.abs(dx)<Math.abs(dy)*1.35)return;" +
  "locked=true;" +
  "}" +
  "e.preventDefault();" +
  "lastDx=dx;" +
  "if(!raf){raf=requestAnimationFrame(function(){raf=0;if(locked)emit('oui/nav-swipe-move',{dx:lastDx});});}" +
  "},{passive:false});" +
  "function finish(dx,dy){" +
  "var wasLocked=locked;active=false;locked=false;if(raf){cancelAnimationFrame(raf);raf=0;}" +
  "if(wasLocked&&Math.abs(dx)>=92&&Math.abs(dx)>Math.abs(dy)*1.4){" +
  "emit('oui/nav-swipe',{direction:dx>0?'right':'left'});" +
  "}else if(wasLocked){" +
  "emit('oui/nav-swipe-end',{});" +
  "}" +
  "}" +
  "document.addEventListener('touchend',function(e){" +
  "if(!active)return;" +
  "var t=e.changedTouches[0];" +
  "if(!t){finish(0,0);return;}" +
  "finish(t.screenX-sx,t.screenY-sy);" +
  "},{passive:true});" +
  "document.addEventListener('touchcancel',function(){if(active)finish(0,0);},{passive:true});" +
  "document.addEventListener('click',function(e){" +
  "if(!e.isTrusted)return;" +
  "var a=e.target&&e.target.closest?e.target.closest('a[href]'):null;" +
  "if(!a)return;" +
  "var h=a.getAttribute('href')||'';" +
  "if(/^(?:t3-thread|t3code(?:-dev|-preview)?):\\/\\//i.test(h)){e.preventDefault();emit('oui/nav-thread',{url:h});}" +
  "},true);" +
  "})();" +
  "</script>";

export function withDeskCardStyle(html: string): string {
  if (html.includes(MARKER)) return html;
  if (html.includes("</body>")) return html.replace("</body>", `${CARD_HEAD}</body>`);
  if (html.includes("</head>")) return html.replace("</head>", `${CARD_HEAD}</head>`);
  return `${html}${CARD_HEAD}`;
}
