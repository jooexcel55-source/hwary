// ===== طبقة العمل بدون نت — رزق البنات =====
// البيانات بتتحفظ على الجهاز (IndexedDB)، وأي تعديل بيدخل "طابور" وبيترفع أول ما النت يرجع.

export const DATA = {
  rb_customers:'code', rb_suppliers:'code', rb_items:'code', rb_warehouses:'code',
  rb_sales_invoices:'invoiceNo', rb_purchase_invoices:'invoiceNo', rb_transfer_vouchers:'voucherNo',
  rb_cash_receipts:'no', rb_cash_payments:'no',
  rb_installment_collections:'no', rb_installment_payments:'no',
  rb_treasury_info:null, rb_basic_info:null
};
// لو رقم اتغيّر وقت المزامنة، دي الأماكن اللي بتشاور عليه
const REFS = {
  rb_customers:{rb_sales_invoices:['customerCode'],rb_installment_collections:['customerCode']},
  rb_suppliers:{rb_purchase_invoices:['supplierCode'],rb_installment_payments:['supplierCode']},
  rb_warehouses:{rb_transfer_vouchers:['fromWarehouse','toWarehouse']}
};
const clone = v => v===undefined||v===null ? null : JSON.parse(JSON.stringify(v));
const same = (a,b) => JSON.stringify(a)===JSON.stringify(b);
const toObj = v => { if(!v) return {}; const o={}; Object.keys(v).forEach(k=>{if(v[k]!=null)o[k]=v[k];}); return o; };
const uid = () => Date.now().toString(36)+Math.random().toString(36).slice(2,9);
const snapOf = v => ({ val:()=>clone(v), exists:()=>v!=null });

function openDB(){
  return new Promise((res,rej)=>{
    const r=indexedDB.open('rb_offline',1);
    r.onupgradeneeded=()=>{r.result.createObjectStore('cache');r.result.createObjectStore('outbox',{keyPath:'seq',autoIncrement:true});};
    r.onsuccess=()=>res(r.result); r.onerror=()=>rej(r.error);
  });
}

export function createStore(fb, db, hooks={}){
  let idb, ops=[], connected=false, flushing=false, lastError='';
  const base={}, listeners=[], received=new Set();

  function tx(store,mode,fn){
    return new Promise((res,rej)=>{
      const t=idb.transaction(store,mode), out=fn(t.objectStore(store));
      t.oncomplete=()=>res(out&&out.result); t.onerror=t.onabort=()=>rej(t.error);
    });
  }
  const loadOps = async()=>{ops=await tx('outbox','readonly',s=>s.getAll());};
  const saveBase = p => tx('cache','readwrite',s=>s.put(base[p]??null,p));
  const channel = 'BroadcastChannel' in self ? new BroadcastChannel('rb_sync') : null;
  const tell = ()=>channel&&channel.postMessage(1);

  /* ---------- العرض = بيانات السيرفر + العمليات المستنية ---------- */
  function view(coll){
    if(!DATA[coll]) return clone(base[coll]);
    const out=toObj(clone(base[coll]));
    for(const op of ops){
      if(op.coll!==coll) continue;
      if(op.type==='create') out[op.key]=clone(op.value);
      else if(op.type==='patch'){ if(out[op.key]) Object.assign(out[op.key],clone(op.value)); }
      else if(op.type==='remove') delete out[op.key];
      else if(op.type==='inc'){ const r=out[op.key]; if(r&&!(r._ops&&r._ops[op.id])) r.qty=(parseFloat(r.qty)||0)+op.delta; }
    }
    return Object.keys(out).length?out:null;
  }
  function emit(){
    for(const l of listeners){
      const v=view(l.path), s=JSON.stringify(v);
      if(s===l.last) continue;
      l.last=s;
      try{l.cb(snapOf(v));}catch(e){console.error(e);}
    }
  }
  function status(){
    hooks.onStatus&&hooks.onStatus({online:connected,pending:ops.length,syncing:flushing&&connected&&ops.length>0,error:lastError,
      ready:Object.keys(DATA).every(p=>received.has(p)||base[p]!==undefined)});
  }

  const ready=(async()=>{
    idb=await openDB();
    for(const p of Object.keys(DATA)){const v=await tx('cache','readonly',s=>s.get(p));if(v!==undefined)base[p]=v;}
    await loadOps();
    Object.keys(DATA).forEach(p=>fb.onValue(fb.ref(db,p),async snap=>{
      base[p]=snap.val(); received.add(p);
      await saveBase(p); emit(); status();
    },e=>console.error('listen',p,e)));
    fb.onValue(fb.ref(db,'.info/connected'),s=>{connected=!!s.val();status();if(connected)flush();});
    if(channel) channel.onmessage=async()=>{await loadOps();emit();status();};
    addEventListener('online',()=>flush());
    setInterval(()=>flush(),15000);
    status();
  })();

  /* ---------- الكتابة المحلية ---------- */
  async function queue(op){
    await ready;
    op.id=uid(); op.ts=Date.now();
    await tx('outbox','readwrite',s=>s.add(op));
    await loadOps(); emit(); status(); tell(); flush();
  }

  /* ---------- الرفع للسيرفر ---------- */
  const finish = async(op,coll,key,val)=>{
    const o=toObj(base[coll]); if(val==null) delete o[key]; else o[key]=val;
    base[coll]=o; await saveBase(coll);
    await tx('outbox','readwrite',s=>s.delete(op.seq));
  };

  async function renumber(op){
    const {coll,key:oldKey}=op, idField=DATA[coll];
    const server=toObj((await fb.get(fb.ref(db,coll))).val());
    const nums=[...Object.keys(server),...Object.keys(view(coll)||{})].map(Number).filter(n=>!isNaN(n));
    const newNum=Math.max(0,...nums)+1, newKey=String(newNum);
    const isOld=v=>String(v)===oldKey;
    for(const o of ops){
      let changed=false;
      if(o.coll===coll&&o.key===oldKey){o.key=newKey;if(o.type==='create')o.value[idField]=newNum;changed=true;}
      for(const f of (REFS[coll]?.[o.coll]||[])) if(o.value&&f in o.value&&isOld(o.value[f])){o.value[f]=String(newNum);changed=true;}
      if(coll==='rb_items'&&o.value?.items) o.value.items.forEach(it=>{if(isOld(it.itemCode)){it.itemCode=newKey;changed=true;}});
      if(changed) await tx('outbox','readwrite',s=>s.put(o));
    }
    hooks.onNotice&&hooks.onNotice({type:'renumber',coll,oldKey,newKey});
  }

  async function send(op){
    const path=fb.ref(db,op.coll+'/'+op.key), opt={applyLocally:false};
    if(op.type==='create'){
      const r=await fb.runTransaction(path,cur=>cur===null?op.value:undefined,opt);
      const cur=r.snapshot.val();
      if(r.committed||(cur&&cur._cid===op.value._cid)) return finish(op,op.coll,op.key,cur);
      return renumber(op);                       // الرقم اتاخد من جهاز تاني
    }
    if(op.type==='remove'){ await fb.remove(path); return finish(op,op.coll,op.key,null); }
    const r=await fb.runTransaction(path,cur=>{
      if(cur===null) return null;                // السجل اتمسح من جهاز تاني
      if(op.type==='patch') return {...cur,...op.value};
      if(cur._ops&&cur._ops[op.id]) return cur;  // العملية دي اتنفذت قبل كده
      const done={...(cur._ops||{}),[op.id]:op.ts};
      Object.keys(done).sort((a,b)=>done[b]-done[a]).slice(200).forEach(k=>delete done[k]);
      return {...cur,qty:(parseFloat(cur.qty)||0)+op.delta,_ops:done};
    },opt);
    const val=r.snapshot.val();
    if(val===null) hooks.onNotice&&hooks.onNotice({type:'missing',coll:op.coll,oldKey:op.key});
    return finish(op,op.coll,op.key,val);
  }

  async function run(){
    await loadOps();
    while(ops.length&&connected){
      status();
      await send(ops[0]);
      await loadOps(); lastError=''; emit(); tell();
    }
  }
  async function flush(){
    await ready;
    if(flushing||!connected||!ops.length) return;
    flushing=true;
    try{
      if(navigator.locks) await navigator.locks.request('rb-sync',run); else await run();
    }catch(e){ console.error('sync',e); lastError=String(e&&e.message||e); }  // العملية بتفضل في الطابور
    finally{ flushing=false; emit(); status(); }
  }

  /* ---------- نفس أسماء دوال Firebase ---------- */
  const split = r => r.path.split('/');
  return {
    ready, flush,
    pending:()=>ops.length,
    isOnline:()=>connected,
    ref:(_,path)=>({path}),
    onValue(r,cb,err){
      const [coll]=split(r);
      if(!(coll in DATA)) return fb.onValue(fb.ref(db,r.path),cb,err);
      const l={path:coll,cb,last:undefined}; listeners.push(l);
      ready.then(()=>emit());
    },
    async get(r){
      const [coll]=split(r);
      if(!(coll in DATA)) return fb.get(fb.ref(db,r.path));
      await ready; return snapOf(view(coll));
    },
    async set(r,value){
      const [coll,key,field]=split(r);
      if(!(coll in DATA)) return fb.set(fb.ref(db,r.path),value);
      await ready;
      const cur=(view(coll)||{})[key];
      if(field) return queue({type:'patch',coll,key,value:{[field]:value}});
      if(!cur) return queue({type:'create',coll,key,value:{...clone(value),_cid:uid()}});
      // تعديل: نرفع الحقول اللي اتغيرت بس عشان مانمسحش شغل الأجهزة التانية
      const diff={};
      Object.keys(value).forEach(k=>{if(k!=='_ops'&&k!=='_cid'&&!same(value[k],cur[k]))diff[k]=clone(value[k]);});
      if(Object.keys(diff).length) return queue({type:'patch',coll,key,value:diff});
    },
    async remove(r){
      const [coll,key]=split(r);
      if(!(coll in DATA)||!key) return fb.remove(fb.ref(db,r.path));
      return queue({type:'remove',coll,key});
    },
    incQty:(code,delta)=>delta?queue({type:'inc',coll:'rb_items',key:String(code),delta}):Promise.resolve()
  };
}
