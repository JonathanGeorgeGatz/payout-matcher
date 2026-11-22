#!/usr/bin/env python3
"""EP37 independent checker — reimplements the Payout Matcher spec from scratch.
Usage: checker.py payouts.csv bank.csv [windowDays] [toleranceCents] [feeThresholdBp]
Prints canonical JSON (integer cents) to stdout for diffing against the JS engine."""
import sys, json, re

HOLIDAYS = {
    "2025-09-01","2025-10-13","2025-11-11","2025-11-27","2025-12-25",
    "2026-01-01","2026-01-19","2026-02-16","2026-05-25","2026-06-19",
    "2026-07-03","2026-09-07","2026-10-12","2026-11-11","2026-11-26","2026-12-25"}
DIM=[31,28,31,30,31,30,31,31,30,31,30,31]
def leap(y): return (y%4==0 and y%100!=0) or y%400==0
def dim(y,m): return 29 if m==2 and leap(y) else DIM[m-1]
def parse_date(s):
    if not isinstance(s,str): return None
    t=s.strip()
    m=re.fullmatch(r"(\d{4})-(\d{1,2})-(\d{1,2})",t)
    if m: y,mo,d=int(m.group(1)),int(m.group(2)),int(m.group(3))
    else:
        m=re.fullmatch(r"(\d{1,2})/(\d{1,2})/(\d{4})",t)
        if not m: return None
        mo,d,y=int(m.group(1)),int(m.group(2)),int(m.group(3))
    if y<2000 or y>2100 or mo<1 or mo>12 or d<1 or d>dim(y,mo): return None
    return y*10000+mo*100+d
def dstr(k): return "%04d-%02d-%02d"%(k//10000,(k//100)%100,k%100)
def nday(k):
    y,m,d=k//10000,(k//100)%100,k%100
    d+=1
    if d>dim(y,m): d=1; m+=1
    if m>12: m=1; y+=1
    return y*10000+m*100+d
def dow(k):
    y,m,d=k//10000,(k//100)%100,k%100
    t=[0,3,2,5,0,3,5,1,4,6,2,4]
    if m<3: y-=1
    return (y+y//4-y//100+y//400+t[m-1]+d)%7
def is_biz(k): return dow(k) not in (0,6) and dstr(k) not in HOLIDAYS
def add_biz(k,n):
    for _ in range(n):
        k=nday(k)
        while not is_biz(k): k=nday(k)
    return k
def parse_money(s):
    if not isinstance(s,str): return None
    t=s.strip()
    if t=="": return None
    neg=False
    if t.startswith("(") and t.endswith(")"): neg=True; t=t[1:-1].strip()
    if t.startswith("-"): neg=not neg; t=t[1:]
    if t.startswith("$"): t=t[1:]
    t=t.replace(",","").strip()
    m=re.fullmatch(r"(\d+)(?:\.(\d{1,2}))?",t)
    if not m: return None
    cents=int(m.group(1))*100+(int((m.group(2)+"0")[:2]) if m.group(2) else 0)
    return -cents if neg else cents
def parse_csv(text):
    rows=[]; row=[]; field=""; inq=False; i=0
    while i<len(text):
        c=text[i]
        if inq:
            if c=='"':
                if i+1<len(text) and text[i+1]=='"': field+='"'; i+=1
                else: inq=False
            else: field+=c
        elif c=='"': inq=True
        elif c==",": row.append(field); field=""
        elif c=="\n":
            row.append(field[:-1] if field.endswith("\r") else field); rows.append(row); row=[]; field=""
        else: field+=c
        i+=1
    if field!="" or row:
        row.append(field[:-1] if field.endswith("\r") else field); rows.append(row)
    return [r for r in rows if not (len(r)==1 and r[0].strip()=="")]
def hidx(header,names):
    low=[h.strip().lower() for h in header]; out={}
    for n in names:
        if n not in low: return None
        out[n]=low.index(n)
    return out
def median(a):
    if not a: return None
    s=sorted(a); n=len(s)
    return s[n//2] if n%2 else (s[n//2-1]+s[n//2])/2

def audit(ptext,btext,window=4,tol=50,fthr=50,descriptor="CARDPROC"):
    hyg=[]; flags=[]
    prow=parse_csv(ptext)
    if not prow: return {"error":"payouts file is empty"}
    pi=hidx(prow[0],["payout_id","payout_date","gross","fees","refunds","chargebacks","net"])
    if pi is None: return {"error":"payouts file is missing required columns (payout_id, payout_date, gross, fees, refunds, chargebacks, net)"}
    seen=set(); payouts=[]
    for r in range(1,len(prow)):
        row=prow[r]
        def cell(n): return row[pi[n]] if pi[n]<len(row) else ""
        pid=cell("payout_id").strip()
        dk=parse_date(cell("payout_date"))
        g=parse_money(cell("gross")); f=parse_money(cell("fees")); rf=parse_money(cell("refunds"))
        cb=parse_money(cell("chargebacks")); nt=parse_money(cell("net"))
        if dk is None:
            hyg.append({"file":"payouts","line":r+1,"id":pid,"kind":"INVALID_DATE","detail":cell("payout_date").strip()}); continue
        if None in (g,f,rf,cb,nt):
            hyg.append({"file":"payouts","line":r+1,"id":pid,"kind":"INVALID_AMOUNT","detail":"a money field would not parse"}); continue
        if pid in seen:
            hyg.append({"file":"payouts","line":r+1,"id":pid,"kind":"DUPLICATE_PAYOUT_ID","detail":pid}); continue
        seen.add(pid)
        p={"id":pid,"date":dk,"gross":g,"fees":f,"refunds":rf,"chargebacks":cb,"net":nt,
           "status":"UNMATCHED","matchDate":None,"diff":0,"wend":add_biz(dk,window)}
        if g-f-rf-cb!=nt:
            flags.append({"kind":"MATH_MISMATCH","id":pid,"date":dstr(dk),"amount":nt,
                "detail":"gross minus fees, refunds and chargebacks is off by %.2f"%((g-f-rf-cb-nt)/100)})
        payouts.append(p)
    payouts.sort(key=lambda p:(p["date"],p["id"]))
    brow=parse_csv(btext)
    if not brow: return {"error":"bank file is empty"}
    bi=hidx(brow[0],["date","description","amount"])
    if bi is None: return {"error":"bank file is missing required columns (date, description, amount)"}
    du=descriptor.upper(); deposits=[]; noise=0; dupk={}; last=None
    for r in range(1,len(brow)):
        row=brow[r]
        def cell(n): return row[bi[n]] if bi[n]<len(row) else ""
        dk=parse_date(cell("date")); desc=cell("description").strip(); amt=parse_money(cell("amount"))
        if dk is None or amt is None:
            hyg.append({"file":"bank","line":r+1,"id":"","kind":"INVALID_DATE" if dk is None else "INVALID_AMOUNT","detail":desc[:40]}); continue
        if last is None or dk>last: last=dk
        if du not in desc.upper(): noise+=1; continue
        key=dstr(dk)+"|"+desc+"|"+str(amt)
        n=dupk.get(key,0)+1; dupk[key]=n
        if n>1:
            flags.append({"kind":"DUPLICATE_BANK_LINE","id":"","date":dstr(dk),"amount":amt,
                "detail":'"%s" for %.2f appears %d times on the same day'%(desc,amt/100,n)}); continue
        deposits.append({"date":dk,"desc":desc,"amount":amt,"used":False,"line":r+1})
    deposits.sort(key=lambda d:(d["date"],d["amount"],d["line"]))
    def same_sign(a,b): return (a<0)==(b<0)
    def inwin(p,d): return p["date"]<=d["date"]<=p["wend"]
    # pass A
    for p in payouts:
        if p["status"]!="UNMATCHED": continue
        best=None
        for d in deposits:
            if d["used"] or not same_sign(d["amount"],p["net"]) or d["amount"]!=p["net"] or not inwin(p,d): continue
            if best is None or d["date"]<best["date"]: best=d
        if best: best["used"]=True; p["status"]="MATCHED"; p["matchDate"]=best["date"]
    # pass B
    for p in payouts:
        if p["status"]!="UNMATCHED": continue
        best=None; bd=0
        for d in deposits:
            if d["used"] or not same_sign(d["amount"],p["net"]) or not inwin(p,d): continue
            diff=abs(d["amount"]-p["net"])
            if diff==0 or diff>tol: continue
            if best is None or diff<bd or (diff==bd and d["date"]<best["date"]): best=d; bd=diff
        if best:
            best["used"]=True; p["status"]="MATCHED_NEAR"; p["matchDate"]=best["date"]; p["diff"]=best["amount"]-p["net"]
    # pass B2
    for p in payouts:
        if p["status"]!="UNMATCHED" or p["net"]==0: continue
        cands=[d for d in deposits if not d["used"] and same_sign(d["amount"],p["net"]) and inwin(p,d)
               and abs(d["amount"]-p["net"])<=abs(p["net"])//5]
        if len(cands)==1:
            d=cands[0]; d["used"]=True
            p["status"]="SHORT_DEPOSIT"; p["matchDate"]=d["date"]; p["diff"]=d["amount"]-p["net"]
            flags.append({"kind":"SHORT_DEPOSIT","id":p["id"],"date":dstr(p["date"]),"amount":p["net"],
                "detail":"the deposit on %s is %.2f %s the payout"%(dstr(d["date"]),abs(p["diff"])/100,"short of" if p["diff"]<0 else "over")})
    # pass C
    for i,p in enumerate(payouts):
        if p["status"]!="UNMATCHED": continue
        done=False
        for j in range(i+1,len(payouts)):
            q=payouts[j]
            if done: break
            if q["status"]!="UNMATCHED" or not same_sign(p["net"],q["net"]): continue
            lo=max(p["date"],q["date"]); hi=min(p["wend"],q["wend"])
            if lo>hi: continue
            for d in deposits:
                if d["used"] or d["amount"]!=p["net"]+q["net"] or d["date"]<lo or d["date"]>hi: continue
                d["used"]=True
                p["status"]=q["status"]="COMBINED"; p["matchDate"]=q["matchDate"]=d["date"]
                flags.append({"kind":"COMBINED_DEPOSIT","id":p["id"]+"+"+q["id"],"date":dstr(d["date"]),"amount":d["amount"],
                    "detail":"one deposit of %.2f covers payouts %s and %s"%(d["amount"]/100,p["id"],q["id"])})
                done=True; break
    for p in payouts:
        if p["status"]!="UNMATCHED": continue
        if last is not None and p["wend"]>last:
            p["status"]="IN_TRANSIT"
            flags.append({"kind":"IN_TRANSIT","id":p["id"],"date":dstr(p["date"]),"amount":p["net"],
                "detail":"the match window runs past the end of the bank file — too early to call"})
        else:
            p["status"]="MISSING"
            flags.append({"kind":"MISSING_DEPOSIT","id":p["id"],"date":dstr(p["date"]),"amount":p["net"],
                "detail":"no deposit for %.2f within %d business days"%(p["net"]/100,window)})
    for d in deposits:
        if not d["used"]:
            flags.append({"kind":"ORPHAN_DEPOSIT","id":"","date":dstr(d["date"]),"amount":d["amount"],
                "detail":"a processor deposit of %.2f matches no payout in the report"%(d["amount"]/100)})
    rates=[(p,p["fees"]*10000/p["gross"]) for p in payouts if p["gross"]>0]
    med=median([bp for _,bp in rates]); outliers=0
    if med is not None:
        for p,bp in rates:
            if bp>med+fthr:
                outliers+=1
                flags.append({"kind":"FEE_OUTLIER","id":p["id"],"date":dstr(p["date"]),"amount":p["fees"],
                    "detail":"effective rate %.2f%% vs the period median %.2f%%"%(bp/100,med/100)})
    bym={}
    for p in payouts:
        mk=p["date"]//100
        m=bym.setdefault(mk,{"gross":0,"fees":0,"net":0,"count":0})
        m["gross"]+=p["gross"]; m["fees"]+=p["fees"]; m["net"]+=p["net"]; m["count"]+=1
    monthly=[{"month":"%04d-%02d"%(mk//100,mk%100),"gross":m["gross"],"fees":m["fees"],"net":m["net"],
              "count":m["count"],"rateBp":(round_half_up(m["fees"]*10000/m["gross"]) if m["gross"]>0 else None)}
             for mk,m in sorted(bym.items())]
    S={"payoutsAudited":len(payouts),"depositsSeen":len(deposits),"noiseRows":noise,
       "matched":0,"matchedNear":0,"combined":0,"short":0,"missing":0,"inTransit":0,
       "missingSum":0,"shortDiffSum":0,"orphanCount":0,"orphanSum":0,
       "grossSum":0,"feesSum":0,"refundsSum":0,"chargebacksSum":0,"netSum":0,
       "medianRateBp":None if med is None else round_half_up(med),"feeOutliers":outliers,
       "duplicateBankLines":sum(1 for f in flags if f["kind"]=="DUPLICATE_BANK_LINE"),
       "mathMismatches":sum(1 for f in flags if f["kind"]=="MATH_MISMATCH"),
       "hygieneRows":len(hyg)}
    for p in payouts:
        S["grossSum"]+=p["gross"]; S["feesSum"]+=p["fees"]; S["refundsSum"]+=p["refunds"]
        S["chargebacksSum"]+=p["chargebacks"]; S["netSum"]+=p["net"]
        st=p["status"]
        if st=="MATCHED": S["matched"]+=1
        elif st=="MATCHED_NEAR": S["matchedNear"]+=1; S["shortDiffSum"]+=abs(p["diff"])
        elif st=="COMBINED": S["combined"]+=1
        elif st=="SHORT_DEPOSIT": S["short"]+=1; S["shortDiffSum"]+=abs(p["diff"])
        elif st=="MISSING": S["missing"]+=1; S["missingSum"]+=abs(p["net"])
        elif st=="IN_TRANSIT": S["inTransit"]+=1
    for d in deposits:
        if not d["used"]: S["orphanCount"]+=1; S["orphanSum"]+=abs(d["amount"])
    S["overallRateBp"]=round_half_up(S["feesSum"]*10000/S["grossSum"]) if S["grossSum"]>0 else None
    absnet=sum(abs(p["net"]) for p in payouts)
    S["unaccounted"]=S["missingSum"]+S["shortDiffSum"]
    S["unaccountedBp"]=round_half_up(S["unaccounted"]*10000/absnet) if absnet>0 else 0
    banner=None
    if S["unaccountedBp"]>100:
        banner="DO NOT SIGN OFF ON THESE BOOKS — more than 1% of the period's payout money is unaccounted for."
    flags.sort(key=lambda f:(f["kind"],f["date"],f["id"]))
    return {"hygiene":hyg,"flags":flags,
            "payouts":[{"id":p["id"],"date":dstr(p["date"]),"gross":p["gross"],"fees":p["fees"],
                        "refunds":p["refunds"],"chargebacks":p["chargebacks"],"net":p["net"],"status":p["status"],
                        "matchDate":None if p["matchDate"] is None else dstr(p["matchDate"]),"diff":p["diff"]} for p in payouts],
            "summary":S,"monthly":monthly,"banner":banner}

def round_half_up(x):
    import math
    return math.floor(x+0.5)

if __name__=="__main__":
    p=open(sys.argv[1],encoding="utf-8").read(); b=open(sys.argv[2],encoding="utf-8").read()
    w=int(sys.argv[3]) if len(sys.argv)>3 else 4
    t=int(sys.argv[4]) if len(sys.argv)>4 and sys.argv[4]!="" else 50
    f=int(sys.argv[5]) if len(sys.argv)>5 else 50
    print(json.dumps(audit(p,b,w,t,f),indent=1))
