// EP37 — The Payout Matcher engine. Pure, deterministic, integer cents throughout.
// Shared verbatim between the node harness and the giveaway page (ES module).

export const HOLIDAYS = new Set([
  "2025-09-01","2025-10-13","2025-11-11","2025-11-27","2025-12-25",
  "2026-01-01","2026-01-19","2026-02-16","2026-05-25","2026-06-19",
  "2026-07-03","2026-09-07","2026-10-12","2026-11-11","2026-11-26","2026-12-25"
]);

export const DEFAULTS = { windowDays: 4, toleranceCents: 50, feeThresholdBp: 50, descriptor: "CARDPROC" };

const DIM = [31,28,31,30,31,30,31,31,30,31,30,31];
function isLeap(y){ return (y%4===0 && y%100!==0) || y%400===0; }
function daysInMonth(y,m){ return m===2 && isLeap(y) ? 29 : DIM[m-1]; }

export function parseDate(s){
  if (typeof s !== "string") return null;
  const t = s.trim();
  let y,m,d;
  let mm = /^(\d{4})-(\d{1,2})-(\d{1,2})$/.exec(t);
  if (mm){ y=+mm[1]; m=+mm[2]; d=+mm[3]; }
  else {
    mm = /^(\d{1,2})\/(\d{1,2})\/(\d{4})$/.exec(t);
    if (!mm) return null;
    m=+mm[1]; d=+mm[2]; y=+mm[3];
  }
  if (y<2000||y>2100||m<1||m>12||d<1||d>daysInMonth(y,m)) return null;
  return y*10000+m*100+d; // comparable int
}
export function dateStr(k){
  const y=Math.floor(k/10000), m=Math.floor(k/100)%100, d=k%100;
  return `${y}-${String(m).padStart(2,"0")}-${String(d).padStart(2,"0")}`;
}
export function nextDay(k){
  let y=Math.floor(k/10000), m=Math.floor(k/100)%100, d=k%100;
  d++; if (d>daysInMonth(y,m)){ d=1; m++; if (m>12){ m=1; y++; } }
  return y*10000+m*100+d;
}
export function dow(k){ // 0=Sun..6=Sat (Sakamoto)
  let y=Math.floor(k/10000); const m=Math.floor(k/100)%100, d=k%100;
  const tt=[0,3,2,5,0,3,5,1,4,6,2,4];
  if (m<3) y--;
  return (y + Math.floor(y/4) - Math.floor(y/100) + Math.floor(y/400) + tt[m-1] + d) % 7;
}
export function isBusinessDay(k){
  const w = dow(k);
  return w!==0 && w!==6 && !HOLIDAYS.has(dateStr(k));
}
export function addBusinessDays(k, n){
  let cur=k;
  for (let i=0;i<n;i++){ cur=nextDay(cur); }   // DRAFT 1 BUG: calendar days — weekends and holidays count
  return cur;
}

export function parseMoney(s){
  if (typeof s !== "string") return null;
  let t = s.trim();
  if (t==="") return null;
  let neg = false;
  if (/^\(.*\)$/.test(t)){ neg=true; t=t.slice(1,-1).trim(); }
  if (t.startsWith("-")){ neg=!neg; t=t.slice(1); }
  if (t.startsWith("$")) t=t.slice(1);
  t = t.replace(/,/g,"").trim();
  const m = /^(\d+)(?:\.(\d{1,2}))?$/.exec(t);
  if (!m) return null;
  const cents = parseInt(m[1],10)*100 + (m[2] ? parseInt((m[2]+"0").slice(0,2),10) : 0);
  return neg ? -cents : cents;
}

export function parseCSV(text){
  // RFC-ish: handles double-quoted fields with commas/escaped quotes; \r\n or \n.
  const rows=[]; let row=[], field="", inQ=false;
  for (let i=0;i<text.length;i++){
    const c=text[i];
    if (inQ){
      if (c==='"'){ if (text[i+1]==='"'){ field+='"'; i++; } else inQ=false; }
      else field+=c;
    } else if (c==='"') inQ=true;
    else if (c===','){ row.push(field); field=""; }
    else if (c==='\n'){ row.push(field.replace(/\r$/,"")); rows.push(row); row=[]; field=""; }
    else field+=c;
  }
  if (field!=="" || row.length){ row.push(field.replace(/\r$/,"")); rows.push(row); }
  return rows.filter(r => !(r.length===1 && r[0].trim()===""));
}

function headerIndex(header, names){
  const idx={};
  const low = header.map(h=>h.trim().toLowerCase());
  for (const n of names){
    const i = low.indexOf(n);
    if (i<0) return null;
    idx[n]=i;
  }
  return idx;
}

function median(arr){
  if (!arr.length) return null;
  const s=[...arr].sort((a,b)=>a-b);
  const mid=s.length>>1;
  return s.length%2 ? s[mid] : (s[mid-1]+s[mid])/2;
}

export function audit(payoutsText, bankText, optsIn){
  const opts = Object.assign({}, DEFAULTS, optsIn||{});
  const out = { hygiene: [], flags: [], payouts: [], summary: {}, monthly: [], banner: null };

  // ---- parse payouts ----
  const pRows = parseCSV(payoutsText);
  if (!pRows.length) return { error: "payouts file is empty" };
  const pIdx = headerIndex(pRows[0], ["payout_id","payout_date","gross","fees","refunds","chargebacks","net"]);
  if (!pIdx) return { error: "payouts file is missing required columns (payout_id, payout_date, gross, fees, refunds, chargebacks, net)" };
  const seenIds = new Set();
  const payouts = [];
  for (let r=1;r<pRows.length;r++){
    const row=pRows[r];
    const id = (row[pIdx["payout_id"]]||"").trim();
    const dk = parseDate(row[pIdx["payout_date"]]||"");
    const gross = parseMoney(row[pIdx["gross"]]||"");
    const fees = parseMoney(row[pIdx["fees"]]||"");
    const refunds = parseMoney(row[pIdx["refunds"]]||"");
    const chargebacks = parseMoney(row[pIdx["chargebacks"]]||"");
    const net = parseMoney(row[pIdx["net"]]||"");
    if (dk===null){ out.hygiene.push({file:"payouts", line:r+1, id, kind:"INVALID_DATE", detail:(row[pIdx["payout_date"]]||"").trim()}); continue; }
    if (gross===null||fees===null||refunds===null||chargebacks===null||net===null){
      out.hygiene.push({file:"payouts", line:r+1, id, kind:"INVALID_AMOUNT", detail:"a money field would not parse"}); continue;
    }
    if (seenIds.has(id)){ out.hygiene.push({file:"payouts", line:r+1, id, kind:"DUPLICATE_PAYOUT_ID", detail:id}); continue; }
    seenIds.add(id);
    const p = { id, date: dk, gross, fees, refunds, chargebacks, net, line:r+1,
                status:"UNMATCHED", matchDate:null, diff:0, windowEnd: addBusinessDays(dk, opts.windowDays) };
    if (gross - fees - refunds - chargebacks !== net){
      p.math = gross - fees - refunds - chargebacks - net;
      out.flags.push({kind:"MATH_MISMATCH", id, date:dateStr(dk), amount:net,
        detail:`gross minus fees, refunds and chargebacks is off by ${(p.math/100).toFixed(2)}`});
    }
    payouts.push(p);
  }
  // DRAFT 1 BUG: negative payouts are dropped on the floor — never matched, never reported
  const kept = payouts.filter(p=>p.net>=0);
  payouts.length=0; payouts.push(...kept);
  payouts.sort((a,b)=> a.date-b.date || (a.id<b.id?-1:a.id>b.id?1:0));

  // ---- parse bank ----
  const bRows = parseCSV(bankText);
  if (!bRows.length) return { error: "bank file is empty" };
  const bIdx = headerIndex(bRows[0], ["date","description","amount"]);
  if (!bIdx) return { error: "bank file is missing required columns (date, description, amount)" };
  const descUp = opts.descriptor.toUpperCase();
  const deposits=[]; let noiseCount=0;
  const dupKey = new Map();
  let lastBankDate = null;
  for (let r=1;r<bRows.length;r++){
    const row=bRows[r];
    const dk = parseDate(row[bIdx["date"]]||"");
    const desc = (row[bIdx["description"]]||"").trim();
    const amt = parseMoney(row[bIdx["amount"]]||"");
    if (dk===null || amt===null){
      out.hygiene.push({file:"bank", line:r+1, id:"", kind: dk===null?"INVALID_DATE":"INVALID_AMOUNT", detail:desc.slice(0,40)}); continue;
    }
    if (lastBankDate===null || dk>lastBankDate) lastBankDate=dk;
    if (!desc.toUpperCase().includes(descUp)){ noiseCount++; continue; }
    const key = dateStr(dk)+"|"+desc+"|"+amt;
    const n = (dupKey.get(key)||0)+1; dupKey.set(key,n);
    if (n>1){
      out.flags.push({kind:"DUPLICATE_BANK_LINE", id:"", date:dateStr(dk), amount:amt,
        detail:`"${desc}" for ${(amt/100).toFixed(2)} appears ${n} times on the same day`});
      continue; // extra occurrences are not matchable
    }
    deposits.push({ date: dk, desc, amount: amt, used:false, line:r+1 });
  }
  deposits.sort((a,b)=> a.date-b.date || a.amount-b.amount || a.line-b.line);

  const sameSign=(a,b)=> (a<0)===(b<0);
  const inWindow=(p,d)=> d.date>=p.date && d.date<=p.windowEnd;

  // ---- pass A: exact ----
  for (const p of payouts){
    if (p.status!=="UNMATCHED") continue;
    let best=null;
    for (const d of deposits){
      if (d.used || !sameSign(d.amount,p.net) || d.amount!==p.net || !inWindow(p,d)) continue;
      if (!best || d.date<best.date) best=d;
    }
    if (best){ best.used=true; p.status="MATCHED"; p.matchDate=best.date; }
  }
  // ---- pass B: within tolerance ----
  for (const p of payouts){
    if (p.status!=="UNMATCHED") continue;
    let best=null, bestD=0;
    for (const d of deposits){
      if (d.used || !sameSign(d.amount,p.net) || !inWindow(p,d)) continue;
      const diff=Math.abs(d.amount-p.net);
      if (diff===0 || diff>opts.toleranceCents) continue;
      if (!best || diff<bestD || (diff===bestD && d.date<best.date)){ best=d; bestD=diff; }
    }
    if (best){ best.used=true; p.status="MATCHED_NEAR"; p.matchDate=best.date; p.diff=best.amount-p.net; }
  }
  // ---- pass B2: lone short/over deposit (one candidate within 20% of net) ----
  for (const p of payouts){
    if (p.status!=="UNMATCHED" || p.net===0) continue;
    const cands = deposits.filter(d=> !d.used && sameSign(d.amount,p.net) && inWindow(p,d)
      && Math.abs(d.amount-p.net) <= Math.floor(Math.abs(p.net)/5));
    if (cands.length===1){
      const d=cands[0]; d.used=true;
      p.status="SHORT_DEPOSIT"; p.matchDate=d.date; p.diff=d.amount-p.net;
      out.flags.push({kind:"SHORT_DEPOSIT", id:p.id, date:dateStr(p.date), amount:p.net,
        detail:`the deposit on ${dateStr(d.date)} is ${(Math.abs(p.diff)/100).toFixed(2)} ${p.diff<0?"short of":"over"} the payout`});
    }
  }
  // DRAFT 1: no combined-deposit handling
  // ---- leftovers ----
  for (const p of payouts){
    if (p.status!=="UNMATCHED") continue;
    if (lastBankDate!==null && p.windowEnd>lastBankDate){
      p.status="IN_TRANSIT";
      out.flags.push({kind:"IN_TRANSIT", id:p.id, date:dateStr(p.date), amount:p.net,
        detail:`the match window runs past the end of the bank file — too early to call`});
    } else {
      p.status="MISSING";
      out.flags.push({kind:"MISSING_DEPOSIT", id:p.id, date:dateStr(p.date), amount:p.net,
        detail:`no deposit for ${(p.net/100).toFixed(2)} within ${opts.windowDays} business days`});
    }
  }
  for (const d of deposits){
    if (!d.used){
      out.flags.push({kind:"ORPHAN_DEPOSIT", id:"", date:dateStr(d.date), amount:d.amount,
        detail:`a processor deposit of ${(d.amount/100).toFixed(2)} matches no payout in the report`});
    }
  }

  // ---- fee analytics ----
  const rates=[];
  for (const p of payouts){ if (p.gross>0) rates.push({p, bp: p.fees*10000/p.gross}); }
  const med = median(rates.map(r=>r.bp));
  let outliers=0;
  if (med!==null){
    for (const r of rates){
      if (r.bp > med + opts.feeThresholdBp){
        outliers++;
        out.flags.push({kind:"FEE_OUTLIER", id:r.p.id, date:dateStr(r.p.date), amount:r.p.fees,
          detail:`effective rate ${(r.bp/100).toFixed(2)}% vs the period median ${(med/100).toFixed(2)}%`});
      }
    }
  }
  const byMonth=new Map();
  for (const p of payouts){
    const mk=Math.floor(p.date/100);
    if (!byMonth.has(mk)) byMonth.set(mk,{gross:0,fees:0,net:0,count:0});
    const m=byMonth.get(mk); m.gross+=p.gross; m.fees+=p.fees; m.net+=p.net; m.count++;
  }
  out.monthly=[...byMonth.entries()].sort((a,b)=>a[0]-b[0]).map(([mk,m])=>({
    month:`${Math.floor(mk/100)}-${String(mk%100).padStart(2,"0")}`,
    gross:m.gross, fees:m.fees, net:m.net, count:m.count,
    rateBp: m.gross>0 ? Math.round(m.fees*10000/m.gross) : null
  }));

  // ---- summary + banner ----
  const S={ payoutsAudited: payouts.length, depositsSeen: deposits.length, noiseRows: noiseCount,
    matched:0, matchedNear:0, combined:0, short:0, missing:0, inTransit:0,
    missingSum:0, shortDiffSum:0, orphanCount:0, orphanSum:0,
    grossSum:0, feesSum:0, refundsSum:0, chargebacksSum:0, netSum:0,
    medianRateBp: med===null?null:Math.round(med), feeOutliers:outliers,
    duplicateBankLines: out.flags.filter(f=>f.kind==="DUPLICATE_BANK_LINE").length,
    mathMismatches: out.flags.filter(f=>f.kind==="MATH_MISMATCH").length,
    hygieneRows: out.hygiene.length };
  for (const p of payouts){
    S.grossSum+=p.gross; S.feesSum+=p.fees; S.refundsSum+=p.refunds; S.chargebacksSum+=p.chargebacks; S.netSum+=p.net;
    if (p.status==="MATCHED") S.matched++;
    else if (p.status==="MATCHED_NEAR"){ S.matchedNear++; S.shortDiffSum+=Math.abs(p.diff); }
    else if (p.status==="COMBINED") S.combined++;
    else if (p.status==="SHORT_DEPOSIT"){ S.short++; S.shortDiffSum+=Math.abs(p.diff); }
    else if (p.status==="MISSING"){ S.missing++; S.missingSum+=Math.abs(p.net); }
    else if (p.status==="IN_TRANSIT") S.inTransit++;
  }
  for (const d of deposits){ if (!d.used){ S.orphanCount++; S.orphanSum+=Math.abs(d.amount); } }
  S.overallRateBp = S.grossSum>0 ? Math.round(S.feesSum*10000/S.grossSum) : null;
  const absNet = payouts.reduce((a,p)=>a+Math.abs(p.net),0);
  S.unaccounted = S.missingSum + S.shortDiffSum;
  S.unaccountedBp = absNet>0 ? Math.round(S.unaccounted*10000/absNet) : 0;
  if (S.unaccountedBp > 100){
    out.banner = "DO NOT SIGN OFF ON THESE BOOKS — more than 1% of the period's payout money is unaccounted for.";
  }
  out.summary=S;
  out.payouts = payouts.map(p=>({ id:p.id, date:dateStr(p.date), gross:p.gross, fees:p.fees,
    refunds:p.refunds, chargebacks:p.chargebacks, net:p.net, status:p.status,
    matchDate:p.matchDate===null?null:dateStr(p.matchDate), diff:p.diff }));
  out.flags.sort((a,b)=> a.kind<b.kind?-1:a.kind>b.kind?1: (a.date<b.date?-1:a.date>b.date?1: (a.id<b.id?-1:a.id>b.id?1:0)));
  return out;
}
