export function fixture(page: string, nonce: string) {
  const home = page === "home",
    dash = page === "dashboard";
  const lines = Array.from(
    { length: 34 },
    (_, i) =>
      `<path d="M-20 ${290 + i * 6} C300 ${600 - i * 11},520 ${-180 + i * 13},1040 ${170 + i * 9}" stroke="url(#ink)" stroke-width="2" fill="none"/>`,
  ).join("");
  return `<!doctype html><meta charset="utf-8">
  <meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; form-action 'none'; base-uri 'none'; frame-src 'none'; connect-src 'none'">
  <style>
  *{box-sizing:border-box}body{background:#101021;color:#f9faff;margin:0;font:20px system-ui;overflow:auto}
  header,footer{display:flex;align-items:center;justify-content:space-between}
  header{height:88px;padding:0 6%;border-bottom:1px solid #ffffff20}
  strong{font-size:28px;letter-spacing:-1px}i{color:#ab96ff;font-style:normal}
  small,p,footer{color:#bbbdd6}small{font-size:16px}
  main{position:relative;padding:8% 6%;isolation:isolate}
  h1{font-size:clamp(38px,8cqw,76px);letter-spacing:-.06em;line-height:1.04;margin:24px 0;font-weight:550}
  svg{position:absolute;z-index:-1;right:0;bottom:-4%;width:100%;pointer-events:none}
  p{max-width:395px;line-height:1.5;margin:20px 0 34px}
  button{border:none;background:#d1c7ff;color:#181436;border-radius:32px;font:600 19px system-ui;padding:16px 26px;cursor:pointer}
  button:hover{background:#eee9ff}
  article{background:#24223c;border:1px solid #504873;border-radius:22px;padding:24px;margin-top:24px}
  b{font-size:42px;letter-spacing:-2px}footer{margin:28px 0}article button{width:100%}
  @media(max-width:500px){body{font-size:17px}header{height:72px}strong{font-size:24px}main{padding-top:40px}}
  </style>
  <header><strong><i>✳</i> Nexus</strong><small>${home ? "Платформа　　Тарифы　　Войти ↗" : "Меню　☰"}</small></header>
  <main>${
    dash
      ? `<small>03　/　ДЕМО-ДАННЫЕ</small><h1>Обзор моделей</h1><article>Запросы за неделю<footer><b>24 810</b><i>+12%</i></footer><button>Подробнее</button></article>`
      : home
        ? `<svg viewBox="0 0 1000 500"><defs><linearGradient id="ink"><stop stop-color="#131224" stop-opacity="0"/><stop offset=".54" stop-color="#715ae8"/><stop offset="1" stop-color="#aeeeff"/></linearGradient></defs>${lines}</svg>
  <small>01　/　AI WORKSPACE</small><h1>Ваши модели.<br><i>Один центр.</i></h1>
  <p>Управляйте доступом, расходами и качеством ответов всей команды.</p><button>Открыть демо　↗</button>`
        : `
  <small>02　/　ТАРИФЫ</small><h1>Начните<br>с малого.</h1>
  <article>Starter<footer><b>0 ₽</b>в месяц</footer><p>✓　1 рабочее пространство<br>✓　3 участника<br>✓　Базовые отчёты</p><button>Выбрать Starter</button></article>
  <article>Team<footer><b>990 ₽</b>в месяц</footer></article>`
  }</main>
  <script>
  const btn=document.querySelector('button'),label=btn.textContent;
  btn.onclick=()=>btn.textContent=btn.textContent===label?'Готово ✓':label;
  let isolated=false;try{void parent.document}catch{isolated=true}
  if(isolated && typeof process==='undefined' && typeof require==='undefined')
    parent.postMessage({kind:'fixture-ready',nonce:'${nonce}'},'*');
  </script>`;
}
