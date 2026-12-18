import { DurableObject } from 'cloudflare:workers';
import { Buffer } from 'node:buffer';
import { createHash, timingSafeEqual } from 'node:crypto';

const secret = () => Buffer.from(crypto.getRandomValues(new Uint8Array(24))).toString('hex');
const digest = value => createHash('sha256').update(value).digest('hex');
const now = () => new Date().toISOString();
const encode = JSON.stringify;
const parse = JSON.parse;
const headers = {
  'Cache-Control':'no-store',
  'X-Content-Type-Options':'nosniff',
  'Referrer-Policy':'same-origin',
  'X-Frame-Options':'DENY',
  'Content-Security-Policy':"default-src 'self'; img-src 'self' data: https:; object-src 'none'; frame-ancestors 'none'; base-uri 'none'"
};

async function hash(password,salt='v2.'+secret()){
  const encoder=new TextEncoder();
  let material=encoder.encode(password);
  const staged=salt.startsWith('v2.');
  const rounds=staged?6:1;
  for(let round=0;round<rounds;round++){
    const key=await crypto.subtle.importKey('raw',material,'PBKDF2',false,['deriveBits']);
    const roundSalt=encoder.encode(staged?salt+':'+round:salt);
    // Cloudflare caps each Web Crypto PBKDF2 invocation at 100,000 iterations.
    const bits=await crypto.subtle.deriveBits({name:'PBKDF2',hash:'SHA-256',salt:roundSalt,iterations:staged?100000:600000},key,256);
    material=new Uint8Array(bits);
  }
  return salt+':'+Buffer.from(material).toString('hex');
}
const uuid=/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const cookie=(token,age)=>'island_session='+token+'; HttpOnly; SameSite=Strict; Secure; Path=/; Max-Age='+age;

async function body(request,limit=12_000_000){
  let size=0;
  const chunks=[];
  for await(const chunk of request.body||[]){
    size+=chunk.byteLength;
    if(size>limit)throw Object.assign(Error('Upload is too large'),{status:413});
    chunks.push(chunk);
  }
  try{return parse(Buffer.concat(chunks).toString());}
  catch{throw Object.assign(Error('Invalid request'),{status:400});}
}
function responseAdapter(){
  const outputHeaders=new Headers(headers);
  let response;
  return {
    setHeader:(name,value)=>outputHeaders.set(name,value),
    writeHead:(status,values)=>{
      for(const [key,value] of Object.entries(values))outputHeaders.set(key,value);
      return status;
    },
    end:(body)=>{response=new Response(body,{headers:outputHeaders});},
    result:()=>response
  };
}

function shopApi(storage,env){
  const sql=storage.sql;
  const all=(query,...args)=>sql.exec(query,...args).toArray();
  const one=(query,...args)=>all(query,...args)[0];
  const run=(query,...args)=>{
    const cursor=sql.exec(query,...args);
    cursor.toArray();
    return /^INSERT/i.test(query)?one('SELECT last_insert_rowid() AS lastInsertRowid'):null;
  };
  const transaction=fn=>storage.transactionSync(fn);
  sql.exec(`CREATE TABLE IF NOT EXISTS users(id INTEGER PRIMARY KEY,email TEXT UNIQUE,password TEXT,role TEXT,profile TEXT);
CREATE TABLE IF NOT EXISTS sessions(token TEXT PRIMARY KEY,user_id INTEGER,expires TEXT);
CREATE TABLE IF NOT EXISTS resets(token TEXT PRIMARY KEY,user_id INTEGER,expires TEXT);
CREATE TABLE IF NOT EXISTS settings(id INTEGER PRIMARY KEY,data TEXT);
CREATE TABLE IF NOT EXISTS products(id INTEGER PRIMARY KEY,sku TEXT UNIQUE,name TEXT,category TEXT,variant TEXT,unit TEXT,description TEXT,photo TEXT,price INTEGER,stock INTEGER DEFAULT 0,threshold INTEGER,active INTEGER,featured INTEGER);
CREATE TABLE IF NOT EXISTS orders(id TEXT PRIMARY KEY,user_id INTEGER,status TEXT,created TEXT,deadline TEXT,total INTEGER,fee INTEGER,details TEXT,reference TEXT UNIQUE,verified TEXT,refund INTEGER DEFAULT 0,restored INTEGER DEFAULT 0);
CREATE TABLE IF NOT EXISTS lines(order_id TEXT,product_id INTEGER,name TEXT,qty INTEGER,price INTEGER,PRIMARY KEY(order_id,product_id));
CREATE TABLE IF NOT EXISTS slips(id INTEGER PRIMARY KEY,order_id TEXT,type TEXT,created TEXT);
CREATE TABLE IF NOT EXISTS events(id INTEGER PRIMARY KEY,order_id TEXT,actor INTEGER,label TEXT,note TEXT,created TEXT);
CREATE TABLE IF NOT EXISTS movements(id INTEGER PRIMARY KEY,product_id INTEGER,actor INTEGER,delta INTEGER,reason TEXT,order_id TEXT,created TEXT);
CREATE TABLE IF NOT EXISTS slip_chunks(slip_id INTEGER,part INTEGER,bytes BLOB,PRIMARY KEY(slip_id,part));
CREATE TABLE IF NOT EXISTS auth_attempts(key TEXT PRIMARY KEY,count INTEGER,expires TEXT);
CREATE TABLE IF NOT EXISTS guest_orders(order_id TEXT PRIMARY KEY, browser_hash TEXT NOT NULL);
CREATE INDEX IF NOT EXISTS guest_orders_browser ON guest_orders(browser_hash);
CREATE TABLE IF NOT EXISTS owner_recovery(credential_hash TEXT PRIMARY KEY,used_at TEXT);
CREATE INDEX IF NOT EXISTS orders_owner ON orders(user_id);
CREATE INDEX IF NOT EXISTS orders_expiry ON orders(status,deadline);
`);
  const defaults={name:'Island Basket',island:'Inguraidhoo',bank:'',holder:'',account:'',support:'',pickup:true,delivery:true,fee:1500,minutes:120,instructions:'',hours:''};
  run('INSERT OR IGNORE INTO settings VALUES(1,?)',encode(defaults));
  const pending=["Awaiting Payment","Payment Needs Correction"];
  const held=[...pending,"Payment Under Review"];
  const stockSql=`SELECT p.*, COALESCE((SELECT SUM(l.qty) FROM lines l JOIN orders o ON o.id=l.order_id WHERE l.product_id=p.id AND o.status IN ('Awaiting Payment','Payment Needs Correction','Payment Under Review')),0) reserved FROM products p`;
  const shop=()=>parse(one('SELECT data FROM settings WHERE id=1').data);
  const event=(id,actor,label,note='')=>run('INSERT INTO events(order_id,actor,label,note,created) VALUES(?,?,?,?,?)',id,actor,label,note,now());
  function movement(id,actor,delta,reason,order=null){
    run('UPDATE products SET stock=stock+? WHERE id=?',delta,id);
    run('INSERT INTO movements(product_id,actor,delta,reason,order_id,created) VALUES(?,?,?,?,?,?)',id,actor,delta,reason,order,now());
  }
  function expire(){
    for(const {id} of all('SELECT id FROM orders WHERE status IN (?,?) AND deadline<=?',...pending,now())){
      run("UPDATE orders SET status='Expired' WHERE id=?",id);
      event(id,null,'Expired','Payment deadline passed');
    }
  }
  function check(ok,message,status=400){if(!ok)throw Object.assign(new Error(message),{status});}
  const clean=(value,max=250)=>String(value??'').trim().slice(0,max);
  function integer(value,min,max,message){check(Number.isSafeInteger(value)&&value>=min&&value<=max,message);return value;}
  function temuLink(value){
  const link=String(value??'').trim();
  if(!link)return '';
  if(link.length>2000)return null;
  try{const u=new URL(link);return u.protocol==='https:'&&(u.hostname==='temu.com'||u.hostname.endsWith('.temu.com'))&&!u.username&&!u.password&&!u.port?u.href:null;}catch{return null;}
}
  const deadline=minutes=>new Date(Date.now()+minutes*60000).toISOString();
  function orderData(order,admin){
    return {...order,details:parse(order.details),lines:all('SELECT * FROM lines WHERE order_id=?',order.id),
      slips:all('SELECT id,type,created FROM slips WHERE order_id=? ORDER BY id DESC',order.id),
      events:all('SELECT label,note,created FROM events WHERE order_id=? ORDER BY id',order.id),
      ...(admin?{email:one('SELECT email FROM users WHERE id=?',order.user_id)?.email||parse(order.details).email||''}:{})};
  }
  function csv(rows){
    if(!rows.length)return '';
    const keys=Object.keys(rows[0]);
    const quote=value=>'"'+String(value??'').replace(/^[=+@\-\t\r]/,"'$&").replaceAll('"','""')+'"';
    return [keys.join(','),...rows.map(row=>keys.map(key=>quote(row[key])).join(','))].join('\r\n');
  }
  function api(route,method,data,user,token,guest,res){
    const owner=user?.role==='owner';
    const guestHash=guest?digest(guest):'';
    const ownsOrder=(id,userId)=>userId!=null?user?.id===userId:
      Boolean(guestHash&&one('SELECT 1 FROM guest_orders WHERE order_id=? AND browser_hash=?',id,guestHash));
    const match=route.match(/^\/api\/orders\/([A-Z0-9-]+)(?:\/(slip|action))?$/);
    if(route==='/api/shop'&&method==='GET'){
      const {bank,holder,account,temuDrafts,temuEnabled,temuDeals,...publicSettings}=shop();
      publicSettings.temuDeals=temuEnabled&&Array.isArray(temuDeals)?temuDeals:[];
      return {settings:publicSettings,products:all(stockSql+' WHERE p.active=1 ORDER BY p.featured DESC,p.id DESC').map(({stock,reserved,threshold,...p})=>({...p,inStock:stock>reserved})),
        user:user?{email:user.email,role:user.role,...parse(user.profile)}:null};
    }
    if(route==='/api/login'){
      check(method==='POST','Method unavailable',405);
      const email=clean(data.email,254).toLowerCase();
      check(/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email),'Enter a valid email');
      const account=one('SELECT id,password FROM users WHERE email=?',email);
      check(account&&data.verifiedHash===account.password,'Email or password is incorrect',401);
      const session=secret();
      run('INSERT INTO sessions VALUES(?,?,?)',digest(session),account.id,deadline(60*24*7));
      res.setHeader('Set-Cookie',cookie(session,604800));
      return {ok:true};
    }
    if(route==='/api/reset'&&method==='POST'){
      const reset=one('SELECT * FROM resets WHERE token=? AND expires>?',digest(clean(data.code)),now());
      check(reset,'Reset code is invalid or expired');
      check(typeof data.password==='string'&&data.password.length>=8&&data.password.length<=128,'Use an 8–128 character password');
      run('UPDATE users SET password=? WHERE id=?',data.passwordHash,reset.user_id);
      run('DELETE FROM resets WHERE user_id=?',reset.user_id);
      run('DELETE FROM sessions WHERE user_id=?',reset.user_id);
      return {ok:true};
    }
    if(route==='/api/logout'&&method==='POST'){
      check(user,'Please sign in',401);
      run('DELETE FROM sessions WHERE token=?',digest(token));res.setHeader('Set-Cookie',cookie('',0));return {ok:true};
    }
    if(route==='/api/profile'&&method==='POST'){
      check(user,'Please sign in',401);
      run('UPDATE users SET profile=? WHERE id=?',encode(profile(data)),user.id);return {ok:true};
    }
    if(route==='/api/orders'&&method==='GET')return all(
      'SELECT o.* FROM orders o LEFT JOIN guest_orders g ON g.order_id=o.id WHERE o.user_id=? OR g.browser_hash=? ORDER BY o.created DESC',
      user?.id??null,guestHash).map(o=>orderData(o,false));
    if(route==='/api/orders'&&method==='POST'){
      const settings=shop(), info=profile(data), mode=data.mode;
      check(settings.bank&&settings.holder&&settings.account,'The shop is setting up bank payments');
      check((mode==='pickup'||mode==='delivery')&&settings[mode],'Choose a fulfillment option');
      check(info.name&&/^[+\d][\d ()-]{5,19}$/.test(info.phone)&&(mode==='pickup'||info.address),'Enter your name, phone, and delivery address when applicable');
      const email=clean(data.email,254);
      check(!email||/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email),'Enter a valid email or leave it blank');
      check(Array.isArray(data.items)&&data.items.length>0&&data.items.length<=100,'Add items to your cart');
      const request=clean(data.request,64);
      check(uuid.test(request),'Invalid checkout request');
      const browserKey=guest||request;
      const identity=user?'user:'+user.id:'guest:'+digest(browserKey);
      const id='IB-'+digest(identity+':'+request).slice(0,12).toUpperCase();
      const existing=one('SELECT * FROM orders WHERE id=?',id);
      const keepGuestCookie=()=>res.setHeader('Set-Cookie','island_guest='+browserKey+'; HttpOnly; SameSite=Lax; Secure; Path=/; Max-Age=31536000');
      if(existing){
        const permitted=user?existing.user_id===user.id:
          one('SELECT 1 FROM guest_orders WHERE order_id=? AND browser_hash=?',id,digest(browserKey));
        check(permitted,'Order unavailable',404);
        if(!user)keepGuestCookie();
        return orderData(existing,false);
      }
      const seen=new Set();
      const items=data.items.map(item=>{
        check(!seen.has(item.id),'Duplicate cart item');seen.add(item.id);
        const p=one(stockSql+' WHERE p.id=? AND p.active=1',item.id);
        const qty=integer(item.qty,1,1000,'Invalid quantity');
        check(p&&p.stock-p.reserved>=qty,'One or more quantities are unavailable. Reduce the quantity or remove the item from your cart and try again.',409);
        check(p.price===item.price,'A price changed. Review your cart and try again.',409);
        return {...p,qty};
      });
      const fee=mode==='delivery'?settings.fee:0;
      const total=items.reduce((sum,p)=>sum+p.price*p.qty,fee);
      const details={...info,email,mode,shopName:settings.name,bank:settings.bank,holder:settings.holder,account:settings.account,instructions:settings.instructions,support:settings.support};
      run('INSERT INTO orders(id,user_id,status,created,deadline,total,fee,details) VALUES(?,?,?,?,?,?,?,?)',id,user?.id??null,pending[0],now(),deadline(settings.minutes),total,fee,encode(details));
      if(!user){
        run('INSERT INTO guest_orders VALUES(?,?)',id,digest(browserKey));
        keepGuestCookie();
      }
      for(const p of items)run('INSERT INTO lines VALUES(?,?,?,?,?)',id,p.id,[p.name,p.variant,p.unit].filter(Boolean).join(' · '),p.qty,p.price);
      event(id,user?.id??null,pending[0]);
      if(user)run('UPDATE users SET profile=? WHERE id=?',encode(info),user.id);
      return orderData(one('SELECT * FROM orders WHERE id=?',id),false);
    }
    if(route.startsWith('/api/slips/')&&method==='GET'){
      const slip=one('SELECT s.*,o.user_id FROM slips s JOIN orders o ON o.id=s.order_id WHERE s.id=?',route.split('/').at(-1));
      check(slip&&(owner||ownsOrder(slip.order_id,slip.user_id)),'Slip unavailable',404);
      res.writeHead(200,{'Content-Type':slip.type,'Content-Disposition':'attachment; filename="payment-slip.'+({'image/png':'png','image/jpeg':'jpg','application/pdf':'pdf'}[slip.type])+'"'});
      const parts=all('SELECT bytes FROM slip_chunks WHERE slip_id=? ORDER BY part',slip.id);
      res.end(Buffer.concat(parts.map(part=>Buffer.from(part.bytes))));return;
    }
    if(match){
      const [,id,action]=match;
      const o=one('SELECT * FROM orders WHERE id=?',id);
      check(o&&(owner||ownsOrder(id,o.user_id)),'Order unavailable',404);
      if(method==='GET'&&!action)return orderData(o,owner);
      check(method==='POST','Method unavailable',405);
      if(action==='slip'){
        check(ownsOrder(id,o.user_id)&&pending.includes(o.status),'This order cannot accept a slip',409);
        const bytes=Buffer.from(String(data.file??''),'base64');
        const type=bytes.subarray(0,8).equals(Buffer.from('89504e470d0a1a0a','hex'))?'image/png':bytes.subarray(0,3).equals(Buffer.from('ffd8ff','hex'))?'image/jpeg':bytes.subarray(0,5).toString()==='%PDF-'?'application/pdf':'';
        check(type&&bytes.length<=8*1024*1024,'Upload a JPG, PNG or PDF up to 8 MB');
        const {lastInsertRowid}=run('INSERT INTO slips(order_id,type,created) VALUES(?,?,?)',id,type,now());
        const chunkSize=256*1024;
        for(let offset=0;offset<bytes.length;offset+=chunkSize){
          const chunk=bytes.subarray(offset,offset+chunkSize);
          run('INSERT INTO slip_chunks VALUES(?,?,?)',lastInsertRowid,offset/chunkSize,chunk.buffer.slice(chunk.byteOffset,chunk.byteOffset+chunk.byteLength));
        }
        setStatus(o,user?.id??null,'Payment Under Review');
      }else{
        check(owner&&action==='action','Owner access required',403);
        ownerAction(o,user.id,data);
      }
      return orderData(one('SELECT * FROM orders WHERE id=?',id),owner);
    }
    check(owner,'Owner access required',403);
    return adminApi(route,method,data,user.id,res);
  }
  function profile(data){return {name:clean(data.name),phone:clean(data.phone,25),address:clean(data.address),directions:clean(data.directions,500)};}
  function setStatus(o,actor,status,note=''){
    run('UPDATE orders SET status=? WHERE id=?',status,o.id);event(o.id,actor,status,note);
  }
  function ownerAction(o,actor,data){
    const note=clean(data.note,1000), id=o.id, action=data.action;
    if(action==='approve'){
      if(o.verified)return;
      check(o.status==='Payment Under Review'||o.status==='Expired','Payment is not ready for review',409);
      const ref=clean(data.reference).toUpperCase();
      check(ref&&data.amount===o.total,'Enter the bank reference and exact credited amount');
      check(!one('SELECT id FROM orders WHERE reference=?',ref),'Bank reference already used',409);
      for(const line of all('SELECT * FROM lines WHERE order_id=?',id)){
        const p=one(stockSql+' WHERE p.id=?',line.product_id);
        check(p.stock-p.reserved+(held.includes(o.status)?line.qty:0)>=line.qty,'Stock is no longer available',409);
        movement(p.id,actor,-line.qty,'Verified sale',id);
      }
      run('UPDATE orders SET reference=?,verified=? WHERE id=?',ref,now(),id);
      setStatus(o,actor,'Processing');
    }else if(action==='reject'){
      check(o.status==='Payment Under Review'&&note,'Enter a correction reason');
      run('UPDATE orders SET deadline=? WHERE id=?',deadline(shop().minutes),id);
      setStatus(o,actor,pending[1],note);
    }else if(action==='dispatch'){
      check(o.status==='Processing','Verify payment before fulfillment',409);
      setStatus(o,actor,parse(o.details).mode==='delivery'?'Out for Delivery':'Ready for Pickup');
    }else if(action==='complete'){
      check(['Out for Delivery','Ready for Pickup'].includes(o.status),'Order is not ready for completion',409);
      setStatus(o,actor,'Completed');
    }else if(action==='cancel'){
      check(!['Completed','Cancelled','Expired'].includes(o.status)&&note,'Enter a cancellation reason');
      setStatus(o,actor,'Cancelled',note);
    }else if(action==='restore'){
      check(o.verified&&['Cancelled','Completed'].includes(o.status)&&!o.restored&&note,'Confirm saleable stock and enter a reason');
      for(const l of all('SELECT * FROM lines WHERE order_id=?',id))movement(l.product_id,actor,l.qty,'Return: '+note,id);
      run('UPDATE orders SET restored=1 WHERE id=?',id);event(id,actor,'Stock restored',note);
    }else if(action==='refund'){
      check((o.verified||['Expired','Cancelled','Payment Under Review','Payment Needs Correction'].includes(o.status))&&note,'Enter the refund reference and reason');
      const amount=integer(data.amount,1,100000000,'Enter the refunded amount');
      check(!o.verified||o.refund+amount<=o.total,'Refund exceeds the verified payment');
      check(!one("SELECT id FROM events WHERE order_id=? AND label='Refund recorded' AND note=?",id,note),'This refund reference is already recorded');
      run('UPDATE orders SET refund=refund+? WHERE id=?',amount,id);event(id,actor,'Refund recorded',note);
    }else check(false,'Unknown action');
  }
  function adminApi(route,method,data,actor,res){
    if(route==='/api/admin'&&method==='GET')return {settings:shop(),products:all(stockSql+' ORDER BY p.name,p.variant'),orders:all('SELECT * FROM orders ORDER BY created DESC').map(o=>orderData(o,true)),movements:all('SELECT m.*,p.name,p.sku FROM movements m JOIN products p ON p.id=m.product_id ORDER BY m.id DESC')};
    if(route==='/api/admin/users'&&method==='GET'){
      return all('SELECT email,role,profile FROM users ORDER BY email').map(({email,role,profile})=>{
        const {name,phone}=parse(profile);
        return {email,role,name:name||'',phone:phone||''};
      });
    }
    if(route==='/api/admin/temu-deals'&&method==='POST'){
      check(Array.isArray(data.rows)&&data.rows.length<=20,'Enter up to 20 deals');
      const rows=data.rows.map(row=>{
        check(row&&typeof row==='object','Invalid product');
        const name=clean(row.name,100),category=clean(row.category,60),description=clean(row.description,240);
        const url=temuLink(row.url);
        check(url!==null,'Use a valid HTTPS Temu affiliate link');
        let image=clean(row.image,2000);
        if(image){let u;try{u=new URL(image);}catch{}check(u&&u.protocol==='https:'&&!u.username&&!u.password,'Use a valid HTTPS image URL');}
        check(!url||(name&&category),'Linked products require a name and category');
        return {name,category,description,url,image};
      });
      const settings=shop();
      settings.temuEnabled=data.enabled===true;
      settings.temuDrafts=rows;
      settings.temuDeals=rows.filter(row=>row.url&&row.name&&row.category);
      run('UPDATE settings SET data=? WHERE id=1',encode(settings));return {ok:true};
    }
    if(route==='/api/admin/settings'&&method==='POST'){
      const settings=shop();for(const key of ['name','island','bank','holder','account','support','instructions','hours'])settings[key]=clean(data[key],500);
      check(settings.name&&settings.island,'Enter the shop and island names');
      settings.delivery=Boolean(data.delivery);settings.pickup=Boolean(data.pickup);
      check(settings.delivery||settings.pickup,'Enable at least one fulfillment option');
      settings.fee=integer(data.fee,0,1000000,'Invalid delivery fee');settings.minutes=integer(data.minutes,1,10080,'Invalid payment window');
      run('UPDATE settings SET data=? WHERE id=1',encode(settings));return {ok:true};
    }
    if(route==='/api/admin/product'&&method==='POST'){
      const fields=['sku','name','category','variant','unit','description','photo'].map(k=>clean(data[k],k==='photo'?2_000_000:1000));
      check(fields[0]&&fields[1]&&fields[2],'Enter SKU, product name and category');
      check(!fields[6]||/^https:\/\/[^\s]+$|^data:image\/(png|jpeg|webp);base64,[a-zA-Z0-9+/=]+$/i.test(fields[6]),'Use an HTTPS image URL or upload a JPG, PNG or WebP image');
      const price=integer(data.price,1,100000000,'Invalid price'), threshold=integer(data.threshold,0,100000,'Invalid low-stock threshold');
      check(!one('SELECT id FROM products WHERE sku=? AND id<>?',fields[0],data.id||0),'This SKU already exists',409);
      const values=[...fields,price,threshold,+Boolean(data.active),+Boolean(data.featured)];
      if(data.id)run('UPDATE products SET sku=?,name=?,category=?,variant=?,unit=?,description=?,photo=?,price=?,threshold=?,active=?,featured=? WHERE id=?',...values,data.id);
      else{
        const {lastInsertRowid}=run('INSERT INTO products(sku,name,category,variant,unit,description,photo,price,threshold,active,featured) VALUES(?,?,?,?,?,?,?,?,?,?,?)',...values);
        const stock=integer(data.stock??0,0,1000000,'Invalid opening stock');
        if(stock)movement(lastInsertRowid,actor,stock,'Opening stock');
      }
      return {ok:true};
    }
    if(route==='/api/admin/stock'&&method==='POST'){
      const p=one(stockSql+' WHERE p.id=?',data.id), reason=clean(data.reason), delta=integer(data.delta,-1000000,1000000,'Invalid quantity');
      check(p&&reason&&delta,'Enter a stock movement and reason');
      check(p.stock+delta>=p.reserved,'Movement would use stock reserved for orders',409);
      movement(p.id,actor,delta,reason);return {ok:true};
    }
    if(route==='/api/admin/reset'&&method==='POST'){
      const user=one("SELECT id FROM users WHERE email=? AND role='customer'",clean(data.email).toLowerCase());
      check(user,'Customer account unavailable',404);
      const code=secret();run('DELETE FROM resets WHERE user_id=?',user.id);
      run('INSERT INTO resets VALUES(?,?,?)',digest(code),user.id,deadline(30));return {code};
    }
    const exports={
      '/api/admin/orders.csv':'SELECT id,status,created,total AS total_laar,fee AS fee_laar,verified,refund AS refund_laar FROM orders ORDER BY created DESC',
      '/api/admin/inventory.csv':stockSql.replace('p.*','p.id,p.sku,p.name,p.variant,p.stock,p.threshold'),
      '/api/admin/movements.csv':'SELECT m.*,p.sku FROM movements m JOIN products p ON p.id=m.product_id ORDER BY m.id DESC'
    };
    if(method==='GET'&&exports[route]){
      res.writeHead(200,{'Content-Type':'text/csv; charset=utf-8','Content-Disposition':'attachment; filename="'+route.split('/').at(-1)+'"'});
      res.end(csv(all(exports[route])));return;
    }
    check(false,'Page unavailable',404);
  }

  let bootstrap;
  async function ensureOwner(){
    if(!env.SHOP_OWNER_EMAIL||!env.SHOP_OWNER_PASSWORD||one("SELECT id FROM users WHERE role='owner' LIMIT 1"))return;
    await (bootstrap??=(async()=>{
      const email=clean(env.SHOP_OWNER_EMAIL,254).toLowerCase();
      if(!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)||env.SHOP_OWNER_PASSWORD.length<12){
        throw Error('Configure a valid owner email and a password of at least 12 characters');
      }
      const password=await hash(env.SHOP_OWNER_PASSWORD);
      transaction(()=>{
        if(one("SELECT id FROM users WHERE role='owner' LIMIT 1"))return;
        const existing=one('SELECT id FROM users WHERE email=?',email);
        if(existing)run("UPDATE users SET password=?,role='owner' WHERE id=?",password,existing.id);
        else run("INSERT INTO users(email,password,role,profile) VALUES(?,?,'owner','{}')",email,password);
        run('DELETE FROM sessions WHERE user_id=(SELECT id FROM users WHERE email=?)',email);
      });
    })().finally(()=>{bootstrap=null;}));
  }

  async function recoverOwner(email,password){
    const recovery=env.SHOP_OWNER_RESET_PASSWORD;
    if(!recovery||recovery.length<12||email!==clean(env.SHOP_OWNER_EMAIL,254).toLowerCase())return;
    const marker=digest(encode([env.SHOP_OWNER_PASSWORD,recovery]));
    if(!timingSafeEqual(Buffer.from(digest(recovery)),Buffer.from(digest(password)))||
        one('SELECT 1 FROM owner_recovery WHERE credential_hash=?',marker))return;
    const owner=one("SELECT id FROM users WHERE email=? AND role='owner'",email);
    if(!owner)return;
    const passwordHash=await hash(password);
    transaction(()=>{
      if(one('SELECT 1 FROM owner_recovery WHERE credential_hash=?',marker))return;
      run("UPDATE users SET password=? WHERE id=? AND role='owner'",passwordHash,owner.id);
      run('DELETE FROM sessions WHERE user_id=?',owner.id);
      run('INSERT INTO owner_recovery VALUES(?,?)',marker,now());
    });
  }

  return async request=>{
    const url=new URL(request.url);
    const route=url.pathname, method=request.method;
    try{
      check(method==='GET'||method==='POST','Method unavailable',405);
      let data={};
      if(method==='POST'){
        check(request.headers.get('content-type')?.startsWith('application/json'),'Expected JSON',415);
        check(request.headers.get('sec-fetch-site')!=='cross-site','Request origin rejected',403);
        const origin=request.headers.get('origin');
        check(!origin||origin===url.origin,'Request origin rejected',403);
        const auth=['/api/login','/api/reset'].includes(route);
        data=await body(request,auth?8192:12_000_000);
        check(data&&typeof data==='object'&&!Array.isArray(data),'Invalid request');
        if(auth){
          const key=digest(request.headers.get('CF-Connecting-IP')||'local');
          transaction(()=>{
            run('DELETE FROM auth_attempts WHERE expires<=?',now());
            const record=one('SELECT count FROM auth_attempts WHERE key=?',key);
            check(!record||record.count<30,'Too many attempts. Try again in 15 minutes.',429);
            run('INSERT INTO auth_attempts VALUES(?,1,?) ON CONFLICT(key) DO UPDATE SET count=count+1',key,deadline(15));
          });
          delete data.verifiedHash;
          delete data.passwordHash;
          check(typeof data.password==='string'&&data.password.length>=8&&data.password.length<=128,'Use an 8–128 character password');
          if(route==='/api/login'){
            const email=clean(data.email,254).toLowerCase();
            if(email===clean(env.SHOP_OWNER_EMAIL,254).toLowerCase())await ensureOwner();
            await recoverOwner(email,data.password);
            const account=one('SELECT password FROM users WHERE email=?',email);
            const candidate=await hash(data.password,account?.password.split(':')[0]||undefined);
            if(account&&timingSafeEqual(Buffer.from(candidate),Buffer.from(account.password)))data.verifiedHash=account.password;
          }else{
            check(env.SHOP_OWNER_EMAIL&&env.SHOP_OWNER_PASSWORD,'The shop is still being set up',503);
            await ensureOwner();
            data.passwordHash=await hash(data.password);
          }
        }
      }
      const token=request.headers.get('cookie')?.match(/(?:^|; )island_session=([a-f0-9]{48})(?:;|$)/)?.[1]||'';
      const user=token?one('SELECT u.* FROM sessions s JOIN users u ON u.id=s.user_id WHERE s.token=? AND s.expires>?',digest(token),now()):null;
      const guest=request.headers.get('cookie')?.match(/(?:^|; )island_guest=([a-f0-9-]+)(?:;|$)/)?.[1]||'';
      transaction(expire);
      const adapter=responseAdapter();
      const result=transaction(()=>api(route,method,data,user,token,uuid.test(guest)?guest:'',adapter));
      if(result===undefined)return adapter.result();
      adapter.setHeader('Content-Type','application/json; charset=utf-8');
      adapter.end(encode(result));
      return adapter.result();
    }catch(error){
      if(!error.status)console.error(error);
      return Response.json({error:error.status?error.message:'Something went wrong. Try again.'},{status:error.status||500,headers});
    }
  };
}

export class Shop extends DurableObject {
  constructor(ctx,env){
    super(ctx,env);
    this.handle=shopApi(ctx.storage,env);
  }
  fetch(request){return this.handle(request);}
}

export default {
  fetch(request,env){
    if(new URL(request.url).pathname.startsWith('/api/')){
      return env.SHOP.get(env.SHOP.idFromName('island-basket-production')).fetch(request);
    }
    return env.ASSETS.fetch(request);
  }
};
