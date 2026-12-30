// The itch.io upload: the title card asks for nothing. After a battle there is one plain line with
// a link to the comments, and once it was closed or followed it stays away.
//
//   build-portal.js uses askAfterBattle() for its itch variant, and only for that one.
//   node tools/itch-ask.js <unpacked upload> <out.zip>    the same change on an upload that exists.
//
// The second form is there because the upload that is live since September has a part (Chaos Lab,
// js/chaos-*.js) that this repository does not: a fresh build from here would take it away.
const PAGE = 'https://irontidedev.itch.io/iron-tide#comments';

const ASK = `// ---------- itch.io: one line after a battle, until it is closed or followed ----------
const ITCH_ASK_KEY='ironTideItchAsked';
let _itchAsked=false;                       // for a browser that keeps nothing
function itchAsk(){
  const old=document.getElementById('itchAsk'); if(old) old.remove();
  try{ if(localStorage.getItem(ITCH_ASK_KEY)==='1') _itchAsked=true; }catch(e){}
  const over=document.getElementById('over'); if(_itchAsked||!over) return;
  const done=()=>{ _itchAsked=true; try{ localStorage.setItem(ITCH_ASK_KEY,'1'); }catch(e){} box.remove(); };
  const box=document.createElement('div'); box.id='itchAsk';
  const say=document.createElement('span'); say.textContent=T('What was good, and what was not?','哪里好玩，哪里不好玩？');
  const go=document.createElement('a'); go.href='${PAGE}'; go.target='_blank'; go.rel='noopener';
  go.textContent=T('Tell us in the comments','在评论里告诉我们'); go.onclick=()=>setTimeout(done,0);
  const shut=document.createElement('button'); shut.type='button'; shut.textContent='\\u00d7';
  shut.setAttribute('aria-label',T('Close','关闭')); shut.onclick=done;
  box.append(say,go,shut); over.appendChild(box);
}
`;

// The second half keeps the buttons on the screen when the text of a win is long: the September
// upload did not have that yet, and one more line would push them further down.
const CSS = `
  #splash .skip{animation-delay:1s;}   /* it waited for the stars */
  #itchAsk{flex:none;display:flex;align-items:center;justify-content:center;flex-wrap:wrap;gap:4px 10px;margin-top:8px;padding:0 8px;font-size:14px;color:#9fb6cc;}
  #itchAsk a{color:#9fdcff;padding:8px 0;}
  #over #itchAsk button{margin:0;padding:0;width:36px;height:36px;border:0;background:none;color:#9fb6cc;font-size:20px;letter-spacing:0;}
  #over{justify-content:safe center;overflow-y:auto;} #over h2,#over button{flex:none;} #overText{overflow-y:auto;min-height:110px;}
  @media (max-height:420px){ #over h2{font-size:26px;margin-bottom:4px;} #over p{margin-bottom:8px;} #over button{padding:8px 24px;margin:3px 6px;} #itchAsk{margin-top:2px;} }
`;

function swap(src, what, find, put) {
  const hits = src.match(new RegExp(find.source, find.flags + 'g')) || [];
  if (hits.length !== 1) throw new Error(`${what}: expected once, found ${hits.length} times`);
  return src.replace(find, () => put);
}

function askAfterBattle(html) {
  html = swap(html, 'title card markup', /  <div class="rule"><\/div>\n  <div class="stars"[\s\S]*?<button class="cta"[^\n]*\n/, '');
  html = swap(html, 'title card link', /\/\/ -+ title card -+\n[\s\S]*?(?=function dismissSplash\(\))/, ASK);
  html = swap(html, 'title card stars', /  \/\/ five stars, popped in one at a time\n[\s\S]*?stars\.appendChild\(st\); \}\n/, '');
  html = swap(html, 'title card words', /  const tgt=reviewTarget\(\);\n[\s\S]*?window\.open\(tgt\.url[^\n]*\n/, '');
  html = swap(html, 'results screen', /  document\.getElementById\('over'\)\.style\.display='flex';/, "  document.getElementById('over').style.display='flex'; itchAsk();");
  html = swap(html, 'style', /\n<\/style>\n<\/head>/, CSS + '</style>\n</head>');
  if (/5-star|5 stars|reviewTarget|splash(Ask|Cta|Stars)/i.test(html)) throw new Error('something of the old ask is left');
  return html;
}
module.exports = { askAfterBattle };

if (require.main === module) {
  const fs = require('fs'), os = require('os'), path = require('path'), { execFileSync } = require('child_process');
  const [from, out] = process.argv.slice(2).map(p => path.resolve(p));
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'itch-'));
  fs.cpSync(from, dir, { recursive: true });
  const file = path.join(dir, 'index.html');
  let html = askAfterBattle(fs.readFileSync(file, 'utf8'));
  html = html.replace(/\s*<script [^>]*static\.itch\.io\/htmlgame\.js[^>]*><\/script>\s*$/, '\n');   // itch.io adds this itself
  // comments about our other addresses and about who wrote what: nothing for a public package
  html = swap(html, 'comment on the addresses', /<!-- The same file is also served from [\s\S]*?-->/, '<!-- absolute: which copy is the real address -->');
  html = swap(html, 'comment on the guns', /downrange rule \w+'s own P-51 fix/, 'downrange rule the P-51 fix');
  html = swap(html, 'comment on the loader', /\(some hosts, e\.g\. \S+, run/, '(some hosts run');
  fs.writeFileSync(file, html);
  fs.rmSync(out, { force: true });
  execFileSync('zip', ['-qrX', out, '.', '-x', '.*', '*/.*'], { cwd: dir });
  fs.rmSync(dir, { recursive: true });
  console.log(`${out}  ${(fs.statSync(out).size / 1048576).toFixed(2)} MB`);
}
