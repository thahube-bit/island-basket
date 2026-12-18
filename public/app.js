const find = selector => document.querySelector(selector);
const escape = value => String(value??'').replace(/[&<>"']/g, char=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[char]));
const money = cents => 'MVR '+(cents/100).toLocaleString('en-MV',{minimumFractionDigits:2,maximumFractionDigits:2});
const date = time => time?new Date(time).toLocaleString('en-GB',{timeZone:'Indian/Maldives',dateStyle:'medium',timeStyle:'short'}):'';
const day = time => new Intl.DateTimeFormat('sv-SE',{timeZone:'Indian/Maldives'}).format(new Date(time));
let shop, admin, order, category='', query='', available=false, tab='Overview', adminQuery='', statusFilter='', from='', to='';
let cart=JSON.parse(localStorage.getItem('island-cart')||'{}');
let checkoutKey=null, toastTimer, featuredOnly=false;
const pending=['Awaiting Payment','Payment Needs Correction'];
const dialogs=find('#dialog');
let excluded=new Set();
let installPrompt;
let installed=matchMedia('(display-mode: standalone)').matches||navigator.standalone===true;
window.addEventListener('beforeinstallprompt',event=>{
  event.preventDefault();
  installPrompt=event;
});
window.addEventListener('appinstalled',()=>{
  installed=true;
  installPrompt=null;
  document.querySelectorAll('[data-do="install"]').forEach(button=>button.remove());
});
if('serviceWorker' in navigator){
  navigator.serviceWorker.register('/sw.js').catch(error=>console.warn('App installation setup failed',error));
}
async function installApp(){
  if(installPrompt){
    const prompt=installPrompt;
    installPrompt=null;
    const result=await prompt.prompt();
    if(result.outcome==='accepted'){
      installed=true;
      document.querySelectorAll('[data-do="install"]').forEach(button=>button.remove());
    }
    return;
  }
  const ios=/iPhone|iPad|iPod/.test(navigator.userAgent)||(navigator.platform==='MacIntel'&&navigator.maxTouchPoints>1);
  const instructions=ios
    ?'In Safari, tap Share, then Add to Home Screen.'
    :'In Chrome, open the ⋮ menu, select Add to Home screen, then tap Install.';
  dialog(`<h2>Install Island Basket</h2><p>${instructions}</p>`);
}
const starterDeals=[["Kitchen","Sink organizer"],["Kitchen","Silicone food covers"],["Kitchen","Spice jar organizer"],["Kitchen","Oil dispenser"],["Kitchen","Dish drying mat"],["Storage","Vacuum storage bags"],["Storage","Foldable clothes storage bag"],["Storage","Space-saving hangers"],["Storage","Drawer dividers"],["Storage","Under-bed organizer"],["Bathroom","Drain hair catcher"],["Bathroom","Adhesive shower shelf"],["Bathroom","Soap holder"],["Bathroom","Toothbrush holder"],["Bathroom","Silicone toilet brush"],["Cleaning","Wall-mounted mop holder"],["Cleaning","Microfiber cleaning cloths"],["Cleaning","Window cleaning squeegee"],["Cleaning","Reusable lint remover"],["Cleaning","Flexible dusting brush"]];
function dealsPage(){
  const deals=shop.settings.temuDeals||[];
  const groups=[...new Set(deals.map(d=>d.category))];
  return heading('Temu Deals','Household finds selected by Island Basket')+
    `<div class="panel deal-disclosure"><strong>Affiliate disclosure</strong><p>Island Basket may earn a commission from qualifying purchases made through these links. You will complete your purchase on Temu, not Island Basket. Check the current price, delivery location, returns and eligibility on Temu.</p></div>`+
    (deals.length?groups.map(group=>`<section class="deal-section"><h2>${escape(group)}</h2><div class="deal-grid">${deals.filter(d=>d.category===group).map(d=>`<article class="panel deal-card">${d.image?`<img src="${escape(d.image)}" alt="${escape(d.name)}" loading="lazy" referrerpolicy="no-referrer">`:''}<h3>${escape(d.name)}</h3>${d.description?`<p>${escape(d.description)}</p>`:''}<a class="primary" href="${escape(d.url)}" target="_blank" rel="sponsored noopener noreferrer">View on Temu ↗</a></article>`).join('')}</div></section>`).join(''):'<div class="panel empty"><p>No affiliate deals are available yet.</p><a class="secondary" href="#shop">Back to shop</a></div>');
}
function ownerDeals(){
  const saved=admin.settings.temuDeals||[];
  const rows=(admin.settings.temuDrafts||starterDeals.map(([category,name])=>({category,name}))).slice();
  while(rows.length<20)rows.push({});
  return `<div class="panel"><p>Join the <a href="https://www.temu.com/affiliate_recruit.html" target="_blank" rel="noopener noreferrer">Temu Affiliate Programme</a>, copy your approved product referral links and paste them below. Only entries with a valid Temu link will appear when publishing is enabled. Add images only when you have permission. Prices and checkout remain on Temu.</p><p>${admin.settings.temuEnabled?saved.length:0} published deals. Unlinked entries are private starter ideas.</p><form data-form="temu-deals">${checkbox('Publish Temu Deals on the storefront','enabled',admin.settings.temuEnabled)}<div class="deal-grid">${rows.map((d,i)=>`<fieldset class="deal-edit"><legend>Product ${i+1}</legend>${field('Name','name'+i,d.name)}${field('Category','category'+i,d.category)}${field('Short description','description'+i,d.description)}${field('Temu affiliate URL','url'+i,d.url,'url')}${field('Approved image URL (optional)','image'+i,d.image,'url')}</fieldset>`).join('')}</div><button class="primary">Save Temu deals</button></form></div>`;
}
const ownerPages={
  overview:['Overview','Owner dashboard'],orders:['Orders','Order management'],
  payments:['Payments','Payment verification'],inventory:['Inventory','Products and stock'],
  reports:['Reports','Reports'],users:['Users','Registered users'],settings:['Settings','Shop settings'],deals:['Temu Deals','Manage Temu deals']
};
function categoryPage(){
  const groups=new Map();
  for(const product of shop.products){
    if(!product.category)continue;
    const group=groups.get(product.category)||[];
    group.push(product);
    groups.set(product.category,group);
  }
  const names=[...groups.keys()].sort((a,b)=>a.localeCompare(b));
  const products=category?groups.get(category)||[]:shop.products;
  const tiles=category?products.map(p=>`<button class="category-tile" data-do="product" data-id="${p.id}"><span class="category-image">${photo(p)}</span>${escape(p.name)}</button>`):
    names.map(name=>{
      const group=groups.get(name);
      const image=group.find(p=>p.photo)||group[0];
      return `<button class="category-tile" data-do="browse-category" data-value="${escape(name)}"><span class="category-image">${photo(image)}</span>${escape(name)}</button>`;
    });
  return heading('Categories')+`<div class="category-page">
    <nav aria-label="Product categories">${['',...names].map(name=>`<button data-do="category-select" data-value="${escape(name)}" aria-pressed="${category===name}">${escape(name||'All categories')}</button>`).join('')}</nav>
    <section><h2>${escape(category||'Shop by category')}</h2>
    ${category?`<button class="secondary category-view" data-do="browse-category" data-value="${escape(category)}">View all ${escape(category)}</button>`:''}
    ${tiles.length?`<div class="category-tiles">${tiles.join('')}</div>`:'<p>Products will appear here when the shop adds them.</p>'}</section>
  </div>`;
}
function customerNav(){
  const page=route();
  const active=page==='deals'?'deals':page==='categories'?'categories':['cart','checkout'].includes(page)?'cart':
    ['you','orders','account','reset'].includes(page)||page.startsWith('order/')||page.startsWith('receipt/')||page==='owner'||page.startsWith('owner/')?'you':'shop';
  return `<nav class="store-dock ${shop.settings.temuDeals?.length?'with-deals':''}" aria-label="Shop navigation">${[
    ['shop','Home','⌂'],['categories','Categories','▦'],...(shop.settings.temuDeals?.length?[['deals','Deals','◇']]:[]),['you','You','◎'],['cart','Cart','◫']
  ].map(([path,label,icon])=>{
    const count=Object.values(cart).reduce((sum,qty)=>sum+qty,0);
    return `<a href="#${path}" ${active===path?'aria-current="page"':''}><span aria-hidden="true">${icon}</span>${label}${path==='cart'&&count?` <b>${count}</b>`:''}</a>`;
  }).join('')}</nav>`;
}
function youPage(orders){
  return heading('You',shop.user?.name||'')+`<div class="panel you-page">
    <a class="you-row" href="#orders"><strong>Your orders</strong><span>View all ›</span></a>
    ${orders.length?orderList(orders.slice(0,1)):'<p>Orders placed in this browser appear here.</p>'}
    ${shop.settings.support?`<div class="you-row"><strong>Shop support</strong><span>${escape(shop.settings.support)}</span></div>`:''}
    ${installed?'':'<button class="you-row" data-do="install">Install app <span>↓</span></button>'}
    <a class="you-row" href="#account">${shop.user?'Account settings':'Staff sign-in'} <span>›</span></a>
  </div>`+(shop.user?.role==='owner'?ownerLinks():'');
}
function ownerLinks(){
  return `<section class="panel you-page owner-links" aria-labelledby="owner-tools-heading">
    <h2 id="owner-tools-heading">Manage your shop</h2>
    ${Object.entries(ownerPages).map(([path,[,label]])=>`<a class="you-row" href="#owner/${path}">${label}<span aria-hidden="true">›</span></a>`).join('')}
  </section>`;
}
function registeredUsers(users){
  return heading('Registered users',`${users.length} ${users.length===1?'account':'accounts'}`)+
    `<div class="panel you-page"><p>Guest shoppers appear in Order management when they place an order.</p>
    ${users.length?`<ul class="registered-users">${users.map(user=>`<li>
      <div><strong>${escape(user.name||user.email)}</strong>${user.name?`<p>${escape(user.email)}</p>`:''}
      ${user.phone?`<p>${escape(user.phone)}</p>`:''}</div>
      <span class="badge">${escape(user.role==='owner'?'Owner':'Customer')}</span>
    </li>`).join('')}</ul>`:'<p>No registered accounts.</p>'}</div>`;
}
const field=(label,name,value='',type='text',extra='')=>`<label>${label}<input name="${name}" type="${type}" value="${escape(value)}" ${extra}></label>`;
const checkbox=(label,name,checked)=>`<label class="check"><input type="checkbox" name="${name}" ${checked?'checked':''}>${label}</label>`;
const badge=status=>`<span class="badge ${['Completed','Processing'].includes(status)?'green':''}">${escape(status)}</span>`;
const photo=p=>/^https:\/\/|^data:image\//i.test(p.photo||'')?`<img src="${escape(p.photo)}" alt="${escape(p.name)}" loading="lazy">`:`<span aria-hidden="true">${escape(p.photo||'🛍️')}</span>`;
function notify(message){clearTimeout(toastTimer);find('#notice').textContent=message;toastTimer=setTimeout(()=>find('#notice').textContent='',4500);}
async function api(path,data){
  const response=await fetch('/api/'+path,data===undefined?{}:{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(data)});
  const result=await response.json();
  if(!response.ok)throw Error(result.error||'Request failed');
  return result;
}
const refresh=async()=>{shop=await api('shop');};
const route=()=>location.hash.slice(1)||'shop';
function go(page){if(route()===page)renderPage();else location.hash=page;}
function persist(){localStorage.setItem('island-cart',JSON.stringify(cart));checkoutKey=null;}
function dialog(content){dialogs.innerHTML='<button class="close" data-do="close" aria-label="Close">×</button>'+content;if(!dialogs.open)dialogs.showModal();}
function heading(title,subtitle=''){return `<div class="page-title"><h1>${escape(title)}</h1>${subtitle?`<p>${escape(subtitle)}</p>`:''}</div>`;}
function header(){
  const count=Object.values(cart).reduce((a,b)=>a+b,0);
  document.body.classList.toggle('catalog-page',route()==='shop');
  document.body.classList.add('customer-shell');
  document.body.classList.toggle('customer-cart',route()==='cart');
  find('#header').innerHTML=`<div class="top"><div class="wrap top-inner"><span>⌖ &nbsp; ${escape(shop.settings.island)}, Maldives</span><span>Prices in MVR</span></div></div>
    <div class="wrap nav"><a href="#shop" class="brand"><img class="brand-icon" src="/brand-icon-192.png" width="38" height="38" alt="">${escape(shop.settings.name)}</a>
    <form id="search" class="search"><input aria-label="Search products" name="query" placeholder="Search products" value="${escape(query)}"><button aria-label="Search">⌕</button></form>
    <nav aria-label="Main navigation">${shop.settings.temuDeals?.length?'<a href="#deals">Temu Deals</a>':''}<a href="#orders">Orders</a><a href="#account">${shop.user?'Account':'Staff sign-in'}</a>${shop.user?.role==='owner'?'<a href="#owner">Owner</a>':''}<a class="cart-link" href="#cart">Cart <b>${count}</b></a></nav></div>`;
  find('#customer-nav').innerHTML=customerNav();
  find('#footer').innerHTML=`<div class="wrap footer-inner"><strong>${escape(shop.settings.name)}</strong><span>${escape(shop.settings.island)} · Maldives</span>${shop.settings.support?`<span>Shop support · ${escape(shop.settings.support)}</span>`:''}</div>`;
}
function productCard(p, highlight=''){
  const specs=[p.variant,p.unit].filter(Boolean).map(escape).join(' · ');
  const stock=p.inStock?'':'Out of stock';
  return `<article class="product catalog-card ${highlight}">
    <button class="product-photo" data-do="product" data-id="${p.id}" aria-label="View ${escape(p.name)}">
      ${photo(p)}${highlight?'<span class="featured">Featured</span>':''}
    </button>
    <div class="product-info">
      <button class="product-name" data-do="product" data-id="${p.id}">${escape(p.name)}</button>
      ${specs?`<p>${specs}</p>`:''}
      <div class="product-bottom"><strong>${money(p.price)}</strong><button class="add" data-do="add" data-id="${p.id}" aria-label="Add ${escape(p.name)} to cart" ${p.inStock?'':'disabled'}>+</button></div>
      ${stock?`<small class="catalog-stock">${stock}</small>`:''}
    </div>
  </article>`;
}
function storefront(){
  const categories=[...new Set(shop.products.map(p=>p.category))].sort();
  const needle=query.trim().toLowerCase();
  const favorites=shop.products.filter(p=>p.featured&&p.inStock);
  const filtered=shop.products.filter(p=>(!category||p.category===category)&&(!available||p.inStock)&&(!featuredOnly||p.featured)&&[p.name,p.description,p.category,p.variant,p.sku].some(s=>String(s||'').toLowerCase().includes(needle)));
  return `<div class="catalog">
    ${shop.settings.temuDeals?.length?`<a href="#deals" class="deal-banner"><strong>Temu household finds</strong><span>Explore affiliate deals ›</span></a>`:''}
    <nav class="category-strip" id="catalog" aria-label="Product categories">${['',...categories].map(c=>`<button class="catalog-tab" aria-pressed="${category===c}" data-do="category" data-value="${escape(c)}">${escape(c||'All')}</button>`).join('')}</nav>
    ${shop.settings.delivery||shop.settings.pickup?`<div class="catalog-services"><span>${shop.settings.delivery&&shop.settings.pickup?'Island delivery or pickup':shop.settings.delivery?'Island delivery':'Shop pickup'}</span><span>Bank transfer</span></div>`:''}
    ${!needle&&!category&&!available&&!featuredOnly&&favorites.length?`<section class="catalog-feature"><h2>Featured products</h2><div class="grid catalog-grid">${favorites.slice(0,2).map(p=>productCard(p,'catalog-highlight')).join('')}</div></section>`:''}
    <section aria-labelledby="catalog-heading">
      <div class="catalog-heading"><h2 id="catalog-heading">${escape(needle?'Search results':category||'Shop products')}</h2><span>${filtered.length} ${filtered.length===1?'item':'items'}</span></div>
      <div class="catalog-filters" aria-label="Product filters">
        <button class="chip ${!available&&!featuredOnly?'selected':''}" aria-pressed="${!available&&!featuredOnly}" data-do="catalog-all">All items</button>
        ${shop.products.some(p=>p.featured)?`<button class="chip ${featuredOnly?'selected':''}" aria-pressed="${featuredOnly}" data-do="catalog-featured">Featured</button>`:''}
        <button class="chip ${available?'selected':''}" aria-pressed="${available}" data-do="available">In stock</button>
      </div>
      ${filtered.length?`<div class="grid catalog-grid">${filtered.map(p=>productCard(p)).join('')}</div>`:`<div class="panel empty">${shop.products.length?'No products match your filters.':'Products will appear here when the shop adds them.'}</div>`}
    </section>
  </div>
`;

}
function product(id){
  const p=shop.products.find(p=>p.id===id);
  const variants=shop.products.filter(item=>item.name===p.name&&item.id!==p.id);
  dialog(`<div class="product-photo detail-photo">${photo(p)}</div><h2>${escape(p.name)}</h2><p>${escape([p.variant,p.unit].filter(Boolean).join(' · '))}</p><p>${escape(p.description)}</p>
    ${variants.length?`<div class="chips">${variants.map(v=>`<button class="chip" data-do="product" data-id="${v.id}">${escape(v.variant||v.unit||v.sku)}</button>`).join('')}</div>`:''}
    <p><strong>${money(p.price)}</strong> · ${p.inStock?'In stock':'Out of stock'}</p><button class="primary" data-do="add" data-id="${id}" ${p.inStock?'':'disabled'}>Add to cart</button>`);
}
function auth(reset=false){
  if(reset){
    const support=shop.settings.support;
    return heading('Sign-in help')+`<div class="panel narrow">
      <h2>Shop owner</h2>
      <p>In Cloudflare, open <strong>Workers &amp; Pages → island-basket → Settings → Runtime variables and secrets</strong>. Add <code>SHOP_OWNER_RESET_PASSWORD</code> as a Production secret with a new password of at least 12 characters, then deploy.</p>
      <p>Sign in with your owner email and the new password. After sign-in succeeds, remove the reset secret.</p>
      <p><a href="https://dash.cloudflare.com/">Open Cloudflare</a> · <a href="#account">Back to sign-in</a></p>
      <p>Shopping and placing orders do not require an account. <a href="#orders">View orders from this browser</a>.</p>
      <details class="spaced"><summary>Reset an older customer account</summary>
        <p>Ask the shop owner to generate a reset code manually.${support?' Contact '+escape(support)+'.':''}</p>
        <form data-form="reset">${field('Reset code','code','','text','required')}${field('New password','password','','password','required minlength="8" maxlength="128" autocomplete="new-password"')}<button class="primary">Reset password</button></form>
      </details>
    </div>`;
  }
  return heading('Staff sign-in')+`<div class="panel narrow">
    <form data-form="auth">${field('Email','email','','email','required autocomplete="email"')}${field('Password','password','','password','required minlength="8" maxlength="128" autocomplete="current-password"')}<button class="primary">Sign in</button></form>
    <p><a href="#reset">Forgot password?</a></p>
  </div>`;
}
function profile(user){return field('Full name','name',user?.name,'text','required')+field('Mobile number','phone',user?.phone,'tel','required')+field('House name or address','address',user?.address)+field('Directions (optional)','directions',user?.directions);}
function account(){return shop.user?heading('Your account')+`<div class="panel narrow"><p>${escape(shop.user.email)}</p><form data-form="profile">${profile(shop.user)}<button class="primary">Save details</button></form><button class="secondary spaced" data-do="logout">Sign out</button></div>`:auth();}
function cartRows(){return Object.entries(cart).map(([id,qty])=>({p:shop.products.find(p=>p.id===Number(id)),id,qty}));}
const selectedRows=()=>cartRows().filter(({id})=>!excluded.has(id));
function basket(){
  const rows=cartRows(), selected=selectedRows();
  if(!rows.length)return heading('Cart')+'<div class="panel empty"><p>Your cart is empty.</p><a class="primary" href="#shop">Browse products</a></div>';
  const total=selected.reduce((sum,{p,qty})=>sum+(p?.price||0)*qty,0);
  const canCheckout=selected.length>0&&selected.every(({p})=>p?.inStock);
  return heading(`Cart (${rows.reduce((total,item)=>total+item.qty,0)})`)+
  `<section class="panel cart-products"><label class="cart-select-all"><input type="checkbox" data-cart-select-all ${selected.length===rows.length?'checked':''}> Select all</label>
    ${rows.map(({id,p,qty})=>`<article class="shopping-row">
      <input type="checkbox" data-cart-select="${id}" aria-label="Select ${escape(p?.name||'unavailable product')}" ${excluded.has(id)?'':'checked'}>
      <span class="shopping-photo">${p?photo(p):''}</span>
      <div class="shopping-info"><strong>${escape(p?.name||'Unavailable product')}</strong>
      ${p?`<p>${escape([p.variant,p.unit].filter(Boolean).join(' · '))}</p><strong class="shopping-price">${money(p.price*qty)}</strong>`:''}
      ${p&&!p.inStock?'<small>Out of stock</small>':''}
      <div class="shopping-controls"><input aria-label="Quantity for ${escape(p?.name||'item')}" type="number" min="1" max="1000" data-quantity="${id}" value="${qty}"><button class="secondary" data-do="remove" data-id="${id}">Remove</button></div></div>
    </article>`).join('')}</section>
    <div class="cart-checkout"><div><small>Subtotal</small><strong>${money(total)}</strong></div>
    ${canCheckout?`<a class="primary" href="#checkout">Checkout (${selected.length})</a>`:`<button class="primary" disabled>Checkout (${selected.length})</button>`}</div>`;
}
function checkout(){
  const rows=selectedRows();
  if(!rows.length)return heading('Checkout')+'<div class="panel empty"><p>Select the items you want to order.</p><a class="primary" href="#cart">Back to cart</a></div>';
  const subtotal=rows.reduce((sum,{p,qty})=>sum+(p?.price||0)*qty,0);
  return heading('Checkout')+`<div class="panel checkout-panel"><a href="#cart">Back to cart</a><h2>Order summary</h2><p>Subtotal <strong>${money(subtotal)}</strong></p><form data-form="checkout"><label>Fulfillment<select name="mode">${shop.settings.pickup?'<option value="pickup">Shop pickup</option>':''}${shop.settings.delivery?'<option value="delivery">Island delivery</option>':''}</select></label>
  ${profile(shop.user)}${field('Email (optional)','email',shop.user?.email,'email')}<p id="checkout-total"></p><button class="primary" ${rows.some(({p})=>!p?.inStock)?'disabled':''}>Place order</button></form></div>`;
}
function checkoutTotal(){
  const total=find('#checkout-total');if(!total)return;
  const isDelivery=find('[name="mode"]').value==='delivery';
  find('[name="address"]').required=isDelivery;
  const delivery=isDelivery?shop.settings.fee:0;
  const subtotal=selectedRows().reduce((sum,{p,qty})=>sum+(p?.price||0)*qty,0);
  total.innerHTML=`Delivery ${money(delivery)}<br><strong>Total ${money(subtotal+delivery)}</strong>`;
}
function orderList(orders){
  return orders.length?orders.map(o=>`<a class="order-row" href="#order/${o.id}"><div><strong>${o.id}</strong><p>${date(o.created)}${o.email?' · '+escape(o.email):''}</p></div><div>${badge(o.status)} <strong>${money(o.total)}</strong></div></a>`).join(''):'<p>No orders to show.</p>';
}
function receiptView(o){
  if(!o.verified)return heading('Receipt pending')+`<div class="panel"><p>Your receipt will appear after the shop verifies the bank transfer.</p><a href="#order/${o.id}">Back to order</a></div>`;
  const receiptNo=o.id.replace(/^IB-/,'IBR-');
  return `<div class="receipt-actions"><a href="#order/${o.id}">‹ Back to order</a><button class="primary" data-do="print-receipt">Print or save PDF</button></div>
  <article class="panel payment-receipt">
    <header class="receipt-heading"><div><p>${escape(o.details.shopName||shop.settings.name)}</p><h1>Payment receipt</h1></div>${badge('Payment verified')}</header>
    <dl><dt>Receipt number</dt><dd>${receiptNo}</dd><dt>Order number</dt><dd>${o.id}</dd>
    <dt>Customer</dt><dd>${escape(o.details.name)}</dd><dt>Verified on</dt><dd>${date(o.verified)} (Maldives time)</dd>
    <dt>Payment method</dt><dd>Bank transfer</dd>${o.reference?`<dt>Bank reference</dt><dd>${escape(o.reference)}</dd>`:''}</dl>
    <table><thead><tr><th scope="col">Item</th><th scope="col">Quantity</th><th scope="col">Amount</th></tr></thead>
    <tbody>${o.lines.map(line=>`<tr><td>${escape(line.name)}</td><td>${line.qty}</td><td>${money(line.price*line.qty)}</td></tr>`).join('')}</tbody>
    <tfoot><tr><th colspan="2" scope="row">Delivery fee</th><td>${money(o.fee)}</td></tr>
    <tr><th colspan="2" scope="row">Amount paid</th><td><strong>${money(o.total)}</strong></td></tr>
    ${o.refund?`<tr><th colspan="2" scope="row">Refund recorded</th><td>${money(o.refund)}</td></tr>`:''}</tfoot></table>
  </article>`;
}
function orderView(o){
  const d=o.details, owner=shop.user?.role==='owner';
  return heading(o.id,date(o.created))+`<div class="split"><section class="panel"><h2>Order details</h2>${badge(o.status)}<ul class="items">${o.lines.map(l=>`<li><span>${l.qty} × ${escape(l.name)}</span><strong>${money(l.price*l.qty)}</strong></li>`).join('')}<li><span>Delivery fee</span><strong>${money(o.fee)}</strong></li><li><span>Total</span><strong>${money(o.total)}</strong></li></ul>
  <p><strong>${d.mode==='delivery'?'Island delivery':'Shop pickup'}</strong> · ${escape(d.name)} · ${escape(d.phone)}</p><p>${escape(d.mode==='delivery'?[d.address,d.directions].filter(Boolean).join(' · '):d.instructions)}</p>
  <h3>Order history</h3><ol class="timeline">${o.events.map(e=>`<li><strong>${escape(e.label)}</strong> · ${date(e.created)}${e.note?`<p>${escape(e.note)}</p>`:''}</li>`).join('')}</ol></section>
  <section class="panel"><h2>Bank transfer</h2><dl><dt>Bank</dt><dd>${escape(d.bank)}</dd><dt>Account holder</dt><dd>${escape(d.holder)}</dd><dt>Account number</dt><dd>${escape(d.account)}</dd><dt>Transfer amount</dt><dd>${money(o.total)}</dd><dt>Payment reference</dt><dd>${o.id}</dd>${pending.includes(o.status)?`<dt>Upload by (Maldives time)</dt><dd>${date(o.deadline)}</dd>`:''}</dl>
  ${o.user_id==null&&!owner?'<p>Open My orders in this browser to return to this order.</p>':''}
  ${d.support?`<p>Payment support · ${escape(d.support)}</p>`:''}${o.refund?`<p>Refund recorded · ${money(o.refund)}</p>`:''}
  ${pending.includes(o.status)&&!owner?`<form data-form="slip"><label>Payment slip (JPG, PNG or PDF, maximum 8 MB)<input name="slip" type="file" accept="image/jpeg,image/png,application/pdf" required></label><button class="primary">Upload slip</button><progress hidden max="100"></progress></form>`:''}
  ${o.verified?`<p><a class="primary" href="#receipt/${o.id}">View payment receipt</a></p>`:''}
  ${o.slips.map(s=>`<p><a href="/api/slips/${s.id}">Download slip · ${date(s.created)}</a></p>`).join('')}
  ${owner?ownerControls(o):''}</section></div>`;
}
function ownerControls(o){
  const button=(label,action)=>`<button class="secondary" data-do="order-action" data-value="${action}">${label}</button>`;
  return `<h3>Manage order</h3><div class="actions">${['Payment Under Review','Expired'].includes(o.status)?button('Verify bank payment','approve'):''}${o.status==='Payment Under Review'?button('Request correction','reject'):''}
  ${o.status==='Processing'?button(o.details.mode==='delivery'?'Send for delivery':'Ready for pickup','dispatch'):''}
  ${['Out for Delivery','Ready for Pickup'].includes(o.status)?button('Complete order','complete'):''}
  ${!['Completed','Cancelled','Expired'].includes(o.status)?button('Cancel order','cancel'):''}
  ${o.verified&&!o.restored&&['Completed','Cancelled'].includes(o.status)?button('Restore saleable stock','restore'):''}
  ${o.verified||['Expired','Cancelled','Payment Under Review','Payment Needs Correction'].includes(o.status)?button('Record refund','refund'):''}</div>`;
}
function ownerView(){
  const products=admin.products, orders=admin.orders;
  const within=time=>time&&(!from||day(time)>=from)&&(!to||day(time)<=to);
  const filtered=orders.filter(o=>(!statusFilter||o.status===statusFilter)&&[o.id,o.email,o.details.name].some(value=>String(value||'').toLowerCase().includes(adminQuery.toLowerCase()))&&within(o.created));
  return heading(tab==='Overview'?'Owner dashboard':tab)+
  ({
    Overview:()=>`<div class="stats">${[['Payment reviews',orders.filter(o=>o.status==='Payment Under Review').length],['To prepare',orders.filter(o=>o.status==='Processing').length],['In fulfillment',orders.filter(o=>['Out for Delivery','Ready for Pickup'].includes(o.status)).length],['Low stock',products.filter(p=>p.active&&p.stock-p.reserved<=p.threshold).length]].map(([label,value])=>`<div class="panel"><small>${label}</small><strong>${value}</strong></div>`).join('')}</div><div class="panel"><h2>Waiting for payment review</h2>${orderList(orders.filter(o=>o.status==='Payment Under Review'))}</div>`,
    Payments:()=>`<div class="panel"><h2>Bank transfers awaiting verification</h2>${orderList(orders.filter(o=>o.status==='Payment Under Review'))}<h3 class="spaced">Payment corrections</h3>${orderList(orders.filter(o=>o.status==='Payment Needs Correction'))}<h3 class="spaced">Expired reservations</h3>${orderList(orders.filter(o=>o.status==='Expired'))}</div>`,
    Orders:()=>`<div class="panel"><form data-form="filter" class="filters">${field('Search orders','query',adminQuery)}${field('From','from',from,'date')}${field('To','to',to,'date')}<label>Status<select name="status"><option value="">All statuses</option>${[...new Set(orders.map(o=>o.status))].map(s=>`<option ${s===statusFilter?'selected':''}>${escape(s)}</option>`).join('')}</select></label><button class="secondary">Filter</button></form>${orderList(filtered)}</div>`,
    Inventory:()=>`<div class="panel"><div class="section-head"><h2>Catalog and stock</h2><button class="primary" data-do="edit-product">Add product</button></div><div class="table-wrap"><table><thead><tr><th>Product / SKU</th><th>Price</th><th>On hand</th><th>Reserved</th><th>Available</th><th>Actions</th></tr></thead><tbody>${products.map(p=>`<tr><td><strong>${escape([p.name,p.variant].filter(Boolean).join(' · '))}</strong><p>${escape(p.sku)}${p.active?'':' · Archived'}</p></td><td>${money(p.price)}</td><td>${p.stock}</td><td>${p.reserved}</td><td>${p.stock-p.reserved} ${p.active&&p.stock-p.reserved<=p.threshold?badge('Low stock'):''}</td><td><div class="actions"><button class="secondary" data-do="edit-product" data-id="${p.id}">Edit</button><button class="secondary" data-do="stock" data-id="${p.id}">Adjust stock</button></div></td></tr>`).join('')}</tbody></table></div></div>`,
    Reports:()=>`<div class="panel"><form data-form="filter" class="filters">${field('From','from',from,'date')}${field('To','to',to,'date')}<button class="secondary">Filter</button></form><div class="stats"><div><small>Verified sales</small><strong>${money(orders.filter(o=>within(o.verified)).reduce((sum,o)=>sum+o.total,0))}</strong></div><div><small>Orders completed</small><strong>${orders.filter(o=>o.events.some(e=>e.label==='Completed'&&within(e.created))).length}</strong></div><div><small>Orders with refunds recorded</small><strong>${orders.filter(o=>o.events.some(e=>e.label==='Refund recorded'&&within(e.created))).length}</strong></div></div><div class="actions">${['orders','inventory','movements'].map(x=>`<a class="secondary" href="/api/admin/${x}.csv">Export ${x} CSV</a>`).join('')}</div><h3>Stock movements</h3><div class="table-wrap"><table><thead><tr><th>Time</th><th>SKU</th><th>Quantity</th><th>Reason</th><th>Order</th></tr></thead><tbody>${admin.movements.filter(m=>within(m.created)).map(m=>`<tr><td>${date(m.created)}</td><td>${escape(m.sku)}</td><td>${m.delta}</td><td>${escape(m.reason)}</td><td>${escape(m.order_id)}</td></tr>`).join('')}</tbody></table></div></div>`,
    'Temu Deals':()=>ownerDeals(),
    Settings:()=>`<div class="split"><section class="panel"><h2>Shop settings</h2><form data-form="settings">${[['Shop name','name'],['Island','island'],['Bank name','bank'],['Account holder','holder'],['Account number','account'],['Support contact','support'],['Pickup instructions','instructions'],['Payment review hours','hours']].map(([label,key])=>field(label,key,admin.settings[key])).join('')}
    ${checkbox('Enable pickup','pickup',admin.settings.pickup)}${checkbox('Enable delivery','delivery',admin.settings.delivery)}${field('Delivery fee (MVR)','fee',admin.settings.fee/100,'number','min="0" step="0.01" required')}${field('Payment window (minutes)','minutes',admin.settings.minutes,'number','min="1" required')}<button class="primary">Save settings</button></form></section>
    <section class="panel"><h2>Reset an older customer account</h2><p>After confirming the customer’s identity, generate a one-time code and send it to them directly. Guest shoppers do not need a code.</p><form data-form="generate-reset">${field('Customer email','email','','email','required')}<button class="secondary">Generate code</button><output id="reset-code"></output></form></section></div>`
  })[tab]();
}
function editProduct(id){
  const p=admin.products.find(p=>p.id===id)||{};
  dialog(`<h2>${id?'Edit product':'Add product'}</h2><form data-form="product" data-id="${id||''}">${field('SKU','sku',p.sku,'text','required')}${field('Product name','name',p.name,'text','required')}${field('Category','category',p.category,'text','required')}
    ${field('Variant','variant',p.variant)}${field('Pack size or unit','unit',p.unit)}${field('Description','description',p.description)}${field('Photo URL','photo',p.photo?.startsWith('https://')?p.photo:'','url')}
    <label>Or upload a product photo<input name="image" type="file" accept="image/jpeg,image/png,image/webp"></label>
    ${field('Price (MVR)','price',p.price?p.price/100:'','number','step="0.01" min="0.01" required')}${field('Low-stock threshold','threshold',p.threshold??3,'number','min="0" required')}
    ${id?'':field('Opening stock','stock',0,'number','min="0" required')}${checkbox('Show in storefront','active',p.active??true)}${checkbox('Featured product','featured',p.featured)}
    <button class="primary">Save product</button></form>`);
}
async function renderPage(){
  const page=route();header();
  let html;
  try{
    if(page==='cart')html=basket();
    else if(page==='checkout')html=checkout();
    else if(page==='categories')html=categoryPage();
    else if(page==='deals')html=dealsPage();
    else if(page==='you')html=youPage(await api('orders'));
    else if(page==='account')html=account();
    else if(page==='reset')html=auth(true);
    else if(page==='orders')html=heading('My orders',shop.user?'':'Orders placed in this browser appear here.')+`<div class="panel">${orderList(await api('orders'))}</div>`;
    else if(page.startsWith('receipt/'))html=receiptView(await api('orders/'+encodeURIComponent(page.split('/')[1])));
    else if(page.startsWith('order/')){order=await api('orders/'+encodeURIComponent(page.split('/')[1]));html=orderView(order);}
    else if((page==='owner'||page.startsWith('owner/'))&&shop.user?.role==='owner'){
      const key=page.split('/')[1];
      tab=Object.hasOwn(ownerPages,key)?ownerPages[key][0]:'Overview';
      if(tab==='Users')html=registeredUsers(await api('admin/users'));
      else{admin=await api('admin');html=ownerView();}
      html='<p class="owner-back"><a href="#you">‹ Back to You</a></p>'+html;
    }
    else html=storefront();
  }catch(error){html=heading('Unable to open this page')+`<p>${escape(error.message)}</p><a href="#shop">Return to the shop</a>`;}
  if(page!==route())return;
  find('#main').innerHTML=html;checkoutTotal();
}
function fileData(file){
  return new Promise((resolve,reject)=>{const reader=new FileReader();reader.onload=()=>resolve(reader.result);reader.onerror=()=>reject(Error('Unable to read file'));reader.readAsDataURL(file);});
}
function uploadSlip(id,file,progress){
  return new Promise((resolve,reject)=>{
    const xhr=new XMLHttpRequest();xhr.open('POST','/api/orders/'+id+'/slip');xhr.setRequestHeader('Content-Type','application/json');xhr.responseType='json';
    xhr.upload.onprogress=e=>{if(e.lengthComputable)progress.value=e.loaded/e.total*100;};
    xhr.onload=()=>xhr.status===200?resolve(xhr.response):reject(Error(xhr.response?.error||'Upload failed'));
    xhr.onerror=()=>reject(Error('Upload interrupted. Try again.'));xhr.send(JSON.stringify({file}));
  });
}
document.addEventListener('click',async e=>{
  const el=e.target.closest('[data-do]');if(!el)return;
  const action=el.dataset.do,id=Number(el.dataset.id),value=el.dataset.value;
  try{
    if(action==='close')dialogs.close();
    if(action==='print-receipt')window.print();
    if(action==='install')await installApp();
    if(action==='browse')find('#catalog')?.scrollIntoView({behavior:'smooth'});
    if(action==='category-select'){category=value;await renderPage();}
    if(action==='browse-category'){category=value;query='';available=false;featuredOnly=false;go('shop');}
    if(action==='category'){category=value;query='';await renderPage();find('.category-strip [aria-pressed=true]')?.scrollIntoView({block:'nearest',inline:'nearest'});}
    if(action==='catalog-all'){available=false;featuredOnly=false;await renderPage();}
    if(action==='catalog-featured'){featuredOnly=!featuredOnly;await renderPage();}
    if(action==='catalog-home'){category='';query='';available=false;featuredOnly=false;await renderPage();window.scrollTo(0,0);}
    if(action==='available'){available=!available;await renderPage();}
    if(action==='product')product(id);
    if(action==='add'){
      const p=shop.products.find(p=>p.id===id);
      if(!p?.inStock)throw Error('This item is out of stock');
      if((cart[id]||0)>=1000)throw Error('Maximum cart quantity reached');
      cart[id]=(cart[id]||0)+1;persist();header();
      notify(p.name+' added to cart');
    }
    if(action==='remove'){excluded.delete(String(id));delete cart[id];persist();await renderPage();}
    if(action==='logout'){await api('logout',{});await refresh();go('shop');}
    if(action==='edit-product')editProduct(id);
    if(action==='stock')dialog(`<h2>Adjust stock</h2><form data-form="stock" data-id="${id}">${field('Quantity change (use a minus sign to remove stock)','delta','','number','required')}<label>Movement type<select name="kind"><option>Supplier delivery</option><option>Physical count correction</option><option>Damaged stock</option><option>In-person sale</option><option>Return</option></select></label>${field('Notes','note')}<button class="primary">Record movement</button></form>`);
    if(action==='order-action'){
      const approval=value==='approve', refund=value==='refund';
      dialog(`<h2>${escape(el.textContent)}</h2><form data-form="order-action" data-action="${value}">${approval?`<p>Match the actual bank credit to ${money(order.total)} before approving.</p>${field('Bank transaction reference','reference','','text','required')}`:''}
      ${approval||refund?field(approval?'Bank credit (MVR)':'Refunded amount (MVR)','amount','','number','step="0.01" min="0.01" required'):''}
      ${['reject','cancel','restore','refund'].includes(value)?field(refund?'Refund reference and reason':'Reason','note','','text','required'):''}<button class="primary">Confirm</button></form>`);
    }
  }catch(error){notify(error.message);}
});
document.addEventListener('change',e=>{
  if(e.target.matches('[name="mode"]'))checkoutTotal();
  if(e.target.matches('[data-cart-select-all]')){
    excluded=new Set(e.target.checked?[]:Object.keys(cart));
    checkoutKey=null;renderPage();
  }
  if(e.target.matches('[data-cart-select]')){
    if(e.target.checked)excluded.delete(e.target.dataset.cartSelect);
    else excluded.add(e.target.dataset.cartSelect);
    checkoutKey=null;renderPage();
  }
  if(e.target.matches('[data-quantity]')){
    const qty=e.target.valueAsNumber;
    if(Number.isInteger(qty)&&qty>=1&&qty<=1000){cart[e.target.dataset.quantity]=qty;persist();}
    renderPage();
  }
});
document.addEventListener('submit',async e=>{
  const form=e.target;if(form.id!=='search'&&!form.dataset.form)return;
  e.preventDefault();
  const button=e.submitter, data=Object.fromEntries(new FormData(form,button));
  if(button)button.disabled=true;
  try{
    switch(form.id==='search'?'search':form.dataset.form){
      case 'search':query=data.query;category='';available=false;featuredOnly=false;go('shop');break;
      case 'auth':await api('login',data);await refresh();go(shop.user?.role==='owner'?'owner/overview':'orders');break;
      case 'reset':await api('reset',data);notify('Password updated');go('account');break;
      case 'profile':await api('profile',data);await refresh();await renderPage();notify('Details saved');break;
      case 'checkout':{
        const items=selectedRows().map(({p,id,qty})=>({id:Number(id),qty,price:p?.price}));
        checkoutKey??=crypto.randomUUID();
        const result=await api('orders',{...data,items,request:checkoutKey});
        for(const {id,qty} of items){
          if(cart[id]>qty)cart[id]-=qty;
          else{delete cart[id];excluded.delete(String(id));}
        }
        persist();await refresh();go('order/'+result.id);break;
      }
      case 'slip':{
        if(data.slip.size>8*1024*1024)throw Error('The file must be 8 MB or smaller');
        const progress=form.querySelector('progress');progress.hidden=false;
        const file=(await fileData(data.slip)).split(',')[1];
        await uploadSlip(order.id,file,progress);await renderPage();notify('Payment slip submitted');break;
      }
      case 'filter':adminQuery=data.query||'';statusFilter=data.status||'';from=data.from;to=data.to;await renderPage();break;
      case 'temu-deals':{
        const rows=Array.from({length:20},(_,i)=>Object.fromEntries(['name','category','description','url','image'].map(k=>[k,data[k+i]||''])));
        await api('admin/temu-deals',{enabled:!!data.enabled,rows});await refresh();await renderPage();notify('Temu deals saved');break;
      }
      case 'settings':await api('admin/settings',{...data,pickup:!!data.pickup,delivery:!!data.delivery,fee:Math.round(Number(data.fee)*100),minutes:Number(data.minutes)});await refresh();await renderPage();notify('Settings saved');break;
      case 'generate-reset':{const {code}=await api('admin/reset',data);find('#reset-code').textContent=code;break;}
      case 'product':{
        const id=Number(form.dataset.id)||null;
        let image=data.photo||admin.products.find(p=>p.id===id)?.photo||'';
        if(data.image.size){if(data.image.size>1_400_000)throw Error('Product image must be under 1.4 MB');image=await fileData(data.image);}
        if(!/^https:\/\/|^data:image\//i.test(image))image='';
        await api('admin/product',{...data,id,photo:image,price:Math.round(Number(data.price)*100),threshold:Number(data.threshold),stock:Number(data.stock||0),active:!!data.active,featured:!!data.featured});
        dialogs.close();await refresh();await renderPage();notify('Product saved');break;
      }
      case 'stock':await api('admin/stock',{id:Number(form.dataset.id),delta:Number(data.delta),reason:[data.kind,data.note].filter(Boolean).join(' · ')});dialogs.close();await refresh();await renderPage();notify('Stock updated');break;
      case 'order-action':await api('orders/'+order.id+'/action',{...data,action:form.dataset.action,amount:Math.round(Number(data.amount)*100)});dialogs.close();await refresh();await renderPage();notify('Order updated');break;
    }
  }catch(error){
    notify(error.message);
    if(form.dataset.form==='checkout'){await refresh();await renderPage();}
    if(form.dataset.form==='slip')form.querySelector('progress').hidden=true;
  }finally{if(button)button.disabled=false;}
});
window.addEventListener('hashchange',()=>{
  from='';to='';
  window.scrollTo(0,0);renderPage();
});
const openingBrand=find('#opening-brand');
const brandShown=new Promise(resolve=>setTimeout(resolve,550));
try{
  await refresh();
  await renderPage();
}catch(error){
  find('#main').textContent=error.message;
}finally{
  await brandShown;
  openingBrand?.remove();
}
