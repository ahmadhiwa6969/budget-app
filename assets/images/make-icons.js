// Draws the app's icons: NODE_PATH=$(npm root -g) node assets/images/make-icons.js assets/images (needs Playwright).
const { chromium } = require('playwright');
const out = process.argv[2];
const G = '#1F7A4D', P = '#F6F5F1';
// 108-unit canvas (Android's adaptive icon; the middle 66 are always seen).
// An envelope with money going in: body, open top, a note standing out of it.
const art = ({ note, body, line, noteMark }) => `
  <rect x="38" y="31" width="32" height="34" rx="3.5" fill="${note}"/>
  <circle cx="54" cy="43.5" r="5.2" fill="${noteMark}"/>
  <path d="M30 48.5 a3 3 0 0 1 4.8 -2.4 L54 60.5 L73.2 46.1 a3 3 0 0 1 4.8 2.4 V72 a5 5 0 0 1 -5 5 H35 a5 5 0 0 1 -5 -5 Z"
    fill="${body}" stroke="${line}" stroke-width="3" stroke-linejoin="round" paint-order="stroke"/>`;
const svg = (inner, vb='0 0 108 108') => `<svg xmlns="http://www.w3.org/2000/svg" viewBox="${vb}" width="100%" height="100%">${inner}</svg>`;
const colour = art({ note:'#BFE3CF', noteMark:G, body:P, line:G });
// One colour: the gap between note and envelope, and the coin, are cut out.
const mono = c => `<defs><mask id="m"><rect width="108" height="108" fill="#000"/>${art({note:'#fff',noteMark:'#000',body:'#fff',line:'#000'})}</mask></defs><rect width="108" height="108" fill="${c}" mask="url(#m)"/>`;
const jobs = [
  ['icon.png',1024,svg(`<rect width="108" height="108" fill="${G}"/>`+colour,'14 14 80 80')],
  ['android-icon-foreground.png',512,svg(colour)],
  ['android-icon-background.png',512,svg(`<rect width="108" height="108" fill="${G}"/>`)],
  ['android-icon-monochrome.png',432,svg(mono('#fff'))],
  ['notification-icon.png',96,svg(mono('#fff'),'25 25 58 58')],
  ['splash-icon.png',512,svg(mono(G),'27 27 54 54')],
  ['favicon.png',48,svg(`<rect x="22" y="22" width="64" height="64" rx="14" fill="${G}"/>`+colour,'22 22 64 64')],
];
(async()=>{const b=await chromium.launch();
 for(const [n,s,h] of jobs){const p=await b.newPage({viewport:{width:s,height:s}});await p.setContent(`<style>*{margin:0}body{width:${s}px;height:${s}px}svg{display:block}</style>${h}`);await p.screenshot({path:`${out}/${n}`,omitBackground:true});}
 await b.close();})();
