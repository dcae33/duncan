/** The rules of a change page, on the dashboard's tokens. The look is that of the approved trial page. */
export const PAGE_STYLE = `
html{scroll-behavior:smooth;scroll-padding-top:76px}
body{font-size:16px;line-height:1.6}
code{font:.9em ui-monospace,Consolas,monospace;background:var(--soft);padding:1px 5px;border-radius:5px;overflow-wrap:anywhere}
.wrap{max-width:900px;padding:44px 20px 90px}
.tag{color:var(--muted);font-size:14px;margin:0 0 10px}
h1{font-size:clamp(1.6rem,4.6vw,2.15rem);line-height:1.22;margin:0 0 16px;letter-spacing:-.015em;text-wrap:balance}
.lead{font-size:1.06rem;margin:0;max-width:66ch}
nav{position:sticky;top:0;z-index:2;background:var(--bg);display:flex;align-items:center;gap:6px;padding:12px 0;margin:26px 0 10px;border-bottom:1px solid var(--border)}
nav a{min-width:36px;height:36px;border:1px solid var(--border);border-radius:50%;display:grid;place-items:center;font-weight:600;font-size:14px;background:var(--surface);color:var(--text);transition:background .2s,color .2s}
nav a:hover{text-decoration:none;border-color:var(--accent)}
nav a.seen{color:var(--accent);background:var(--soft)}
nav a.on{background:var(--accent);border-color:var(--accent);color:var(--bg)}
nav p{margin:0 0 0 auto;color:var(--muted);font-size:14px}
h3{font-size:1.05rem;margin:34px 0 12px}
.mg{background:var(--surface);border:1px solid var(--border);border-radius:12px;margin-bottom:10px;overflow:hidden}
.mg>summary{padding:12px 18px;font-weight:600;cursor:pointer}
.mg>summary span{font-weight:400;color:var(--muted);margin-left:10px;font-size:14px}
.mf{display:grid;grid-template-columns:minmax(0,1fr) auto 130px 84px;gap:14px;align-items:center;padding:9px 18px;border-top:1px solid var(--border);color:var(--text)}
.mf:hover{background:var(--soft);text-decoration:none}
.mn{min-width:0}
.mn b{font-weight:500;display:block;overflow-wrap:anywhere;line-height:1.35}
.mn small{color:var(--muted);font-size:13px;overflow-wrap:anywhere}
.ms{display:flex;gap:4px}
.ms em{font-style:normal;font-size:12px;font-weight:600;line-height:22px;width:22px;text-align:center;border-radius:50%;background:var(--soft);color:var(--accent)}
.mb{display:flex;height:8px;gap:1px}
.mb u,.mb s{display:block;height:8px;border-radius:2px;background:var(--addt)}
.mb s{background:var(--delt)}
.mc{font:13px ui-monospace,Consolas,monospace;text-align:right;white-space:nowrap}
.mc ins,.mc del{text-decoration:none;color:var(--addt)}
.mc del{color:var(--delt)}
.stop{background:var(--surface);border:1px solid var(--border);border-radius:14px;padding:26px 28px 28px;margin:28px 0}
.stop h2{font-size:1.28rem;line-height:1.3;margin:0 0 18px;display:flex;gap:14px;align-items:center}
.stop h2 span{flex:none;width:34px;height:34px;border-radius:50%;display:grid;place-items:center;font-size:15px;background:var(--soft);color:var(--accent)}
dl{display:grid;grid-template-columns:1fr 1fr;gap:26px;margin:0 0 20px}
dt{font-size:14px;font-weight:600;color:var(--muted);margin-bottom:3px}
dd{margin:0}
figure{margin:16px 0 0}
figcaption{display:flex;justify-content:space-between;gap:12px;margin-bottom:7px;font-size:14px}
figcaption span{color:var(--muted);margin-left:8px}
.code{border:1px solid var(--border);border-radius:10px;background:var(--code);padding:8px 0;font:13px/1.65 ui-monospace,"Cascadia Code",Consolas,monospace;overflow:hidden}
.ln{display:grid;grid-template-columns:46px 20px minmax(0,1fr);padding-right:14px}
.ln.add{background:var(--add)}
.ln.del{background:var(--del)}
.no{color:var(--muted);text-align:right;padding-right:10px;user-select:none;font-size:12px}
.sg{user-select:none;color:var(--muted)}
.add .sg{color:var(--addt);font-weight:700}
.del .sg{color:var(--delt);font-weight:700}
.tx{white-space:pre-wrap;overflow-wrap:anywhere}
.key{color:var(--key)}
.str{color:var(--str)}
.com{color:var(--com);font-style:italic}
.num{color:var(--num)}
.add .w{background:var(--addw);border-radius:3px}
.del .w{background:var(--delw);border-radius:3px}
.note{padding:6px 16px 8px 66px}
.note i{font:14px/1.5 -apple-system,BlinkMacSystemFont,"Segoe UI",Roboto,sans-serif;font-style:normal;display:inline-block;background:var(--surface);border:1px solid var(--accent);border-radius:9px;padding:7px 13px}
.gap{color:var(--muted);font-size:12px;padding:5px 16px}
.gap:not(:first-child){border-top:1px dashed var(--border);margin-top:6px}
.more{font-size:14px;color:var(--muted);margin:8px 0 0}
.more b{font-weight:600}
.full{border:1px solid var(--border);border-radius:12px;background:var(--surface);margin-bottom:8px}
.full summary,.full .sum{padding:11px 18px;display:flex;justify-content:space-between;gap:12px;align-items:center}
.full summary{cursor:pointer}
.full b{font-weight:500;font-size:14px;overflow-wrap:anywhere}
.full p{margin:0 18px 8px;font-size:14px}
.full .code{margin:0 12px 12px}
@keyframes found{0%,40%{border-color:var(--accent);box-shadow:0 0 0 4px var(--soft)}}
.found{animation:found 1.5s ease-out}
:focus-visible{outline:2px solid var(--accent);outline-offset:2px}
@media (max-width:640px){.wrap{padding:28px 16px 70px}dl{grid-template-columns:1fr;gap:12px}.stop{padding:20px 16px}.mf{grid-template-columns:minmax(0,1fr) auto auto;gap:10px;padding:9px 14px}.mb{display:none}.ln{grid-template-columns:34px 16px minmax(0,1fr)}.note{padding-left:16px}nav p{position:absolute;width:1px;height:1px;overflow:hidden;clip:rect(0 0 0 0)}}
@media (prefers-reduced-motion:reduce){html{scroll-behavior:auto}.found{animation-duration:.01s}nav a{transition-duration:.01s}}
`;
