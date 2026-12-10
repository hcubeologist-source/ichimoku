import {readFileSync} from 'node:fs';
const L=readFileSync(process.env.USERPROFILE+'/Downloads/transactions-template.csv','utf8').split('\n').slice(1).filter(x=>x.trim());
const rows=L.map((l,i)=>{const m=[...l.matchAll(/"([^"]*)"|([^,]+)/g)].map(x=>x[1]??x[2]);return {i,d:new Date(m[0].replace(/-(\d\d)$/,'-20$1')).toISOString().slice(0,10),side:m[3],v:parseFloat(m[6].replace(/[^0-9.]/g,''))}});
const buys=rows.filter(r=>r.side=='Buy').reduce((s,r)=>s+r.v,0), sells=rows.filter(r=>r.side=='Sell').reduce((s,r)=>s+r.v,0);
console.log({buys,sells,net:buys-sells});
const peak=(ord)=>{let n=0,p=0;for(const r of ord){n+=r.side=='Buy'?r.v:-r.v;p=Math.max(p,n)}return p};
console.log('row order',peak(rows),'buys first',peak([...rows].sort((a,b)=>a.d<b.d?-1:a.d>b.d?1:(a.side=='Buy'?-1:1)-(b.side=='Buy'?-1:1))),'sells first',peak([...rows].sort((a,b)=>a.d<b.d?-1:a.d>b.d?1:(a.side=='Sell'?-1:1)-(b.side=='Sell'?-1:1))));
// daily net
const by={};for(const r of rows)by[r.d]=(by[r.d]||0)+(r.side=='Buy'?r.v:-r.v);let n=0,p=0;for(const d of Object.keys(by).sort()){n+=by[d];p=Math.max(p,n)}console.log('daily net peak',p,by);
const mon={Sep:'09',Oct:'10',Dec:'12'};
const fl=L.map(l=>{const m=[...l.matchAll(/"([^"]*)"|([^,]+)/g)].map(x=>x[1]??x[2]);const [dd,mm,yy]=m[0].split('-');return {date:`20${yy}-${mon[mm]}-${dd}`,a:(m[3]=='Buy'?-1:1)*parseFloat(m[6].replace(/[^0-9.]/g,''))}});
fl.push({date:'2026-12-10',a:45768});
const t0=Date.parse(fl[0].date);const npv=r=>fl.reduce((s,f)=>s+f.a/(1+r)**((Date.parse(f.date)-t0)/(365*864e5)),0);
let prev=npv(-0.99);for(let r=-0.99;r<200;r+=0.01){const v=npv(r);if(v*prev<0)console.log('root near',r);prev=v}
console.log(npv(1.927),npv(138.3179));
