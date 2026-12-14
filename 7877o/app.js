const sb = supabase.createClient(SUPABASE_URL, SUPABASE_PUBLISHABLE);
const $ = s => document.querySelector(s);
const ugx = n => 'UGX ' + Number(n || 0).toLocaleString();
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const STATUSES = ['pending', 'confirmed', 'processing', 'delivered', 'cancelled'];
const CATS = ['Lady Bags', 'Handbags', 'Cases', 'Wallets & More', 'Other'];

const CRUD = {
  products: { title: 'Products', one: 'product', name: 'name', price: 'price', fields: [
    ['name', 'Name', 'text'], ['category', 'Category', 'select', CATS], ['price', 'Price (UGX)', 'number'],
    ['stock', 'Stock quantity', 'number'], ['description', 'Description', 'textarea'], ['active', 'Visible in app', 'bool']] },
  projects: { title: 'Projects', one: 'project', name: 'title', price: 'price_from', fields: [
    ['title', 'Project title', 'text'], ['category', 'Category', 'text'], ['price_from', 'Price from (UGX)', 'number'],
    ['status', 'Status', 'select', ['Open', 'In progress', 'Completed']], ['description', 'Description', 'textarea'], ['active', 'Visible in app', 'bool']] },
  vouchers: { title: 'Vouchers', one: 'voucher', name: 'code', price: 'value', fields: [
    ['code', 'Code', 'text'], ['value', 'Voucher value (UGX)', 'number'], ['expiry_date', 'Expiry date', 'date'], ['usage_limit', 'Usage limit', 'number'], ['active', 'Active', 'bool']] },
};
const PAGES = ['dashboard', 'products', 'projects', 'orders', 'deliveryFees', 'vouchers', 'messages', 'customers', 'feedback', 'activity', 'settings'];
const LABEL = { dashboard: 'Dashboard', products: 'Products', projects: 'Projects', orders: 'Orders', deliveryFees: 'Delivery fees', vouchers: 'Vouchers', messages: 'Messages', customers: 'Customers', feedback: 'Feedback', activity: 'Activity', settings: 'Settings' };

let recovering = location.hash.includes('type=recovery');
let me = null, page = 'dashboard', chatWith = null, pendingOrders = 0, idleTimer, authEpoch = 0, liveChannel = null;

/* ---------- auth ---------- */
const FORMS = ['loginForm', 'mfaForm', 'newPassForm'];
const showForm = id => FORMS.forEach(f => $('#' + f).hidden = f !== id);

sb.auth.onAuthStateChange(ev => {
  if (ev === 'PASSWORD_RECOVERY') { recovering = true; $('#app').hidden = true; $('#login').hidden = false; showForm('newPassForm'); }
  if (ev === 'SIGNED_OUT') { authEpoch++; me = null; if (liveChannel) { sb.removeChannel(liveChannel); liveChannel = null; } clearTimeout(idleTimer); $('#app').hidden = true; $('#login').hidden = false; showForm('loginForm'); }
});

$('#loginForm').addEventListener('submit', async e => {
  e.preventDefault();
  $('#loginErr').textContent = '';
  const { error } = await sb.auth.signInWithPassword({ email: $('#email').value.trim(), password: $('#pass').value });
  if (error) $('#loginErr').textContent = 'Wrong email or password.';
  else boot();
});

$('#forgot').onclick = async () => {
  const email = $('#email').value.trim();
  if (!email) { $('#loginErr').textContent = 'Enter your email first.'; return; }
  await sb.auth.resetPasswordForEmail(email, { redirectTo: location.origin + location.pathname });
  $('#loginErr').textContent = 'If that email belongs to an admin, a reset link is on its way.';
};

$('#newPassForm').addEventListener('submit', async e => {
  e.preventDefault();
  const { error } = await sb.auth.updateUser({ password: $('#np').value });
  if (error) $('#npErr').textContent = error.message;
  else { await sb.auth.signOut(); location.href = location.pathname; }
});

$('#mfaForm').addEventListener('submit', async e => {
  e.preventDefault();
  const { data: f, error: factorError } = await sb.auth.mfa.listFactors();
  const factor = f?.totp?.find(x => x.status === 'verified');
  if (factorError || !factor) { $('#mfaErr').textContent = 'Unable to load your authenticator. Try again.'; return; }
  const { error } = await sb.auth.mfa.challengeAndVerify({ factorId: factor.id, code: $('#mfaCode').value.trim() });
  if (error) $('#mfaErr').textContent = 'That code did not work. Try again.';
  else boot();
});

$('#logout').onclick = async () => { await sb.auth.signOut(); location.reload(); };

function resetIdle() { clearTimeout(idleTimer); idleTimer = setTimeout(async () => { await sb.auth.signOut(); location.reload(); }, 30 * 60 * 1000); }
['click', 'keydown', 'mousemove', 'touchstart'].forEach(ev => document.addEventListener(ev, () => { if (me) resetIdle(); }));

async function boot() {
  if (recovering || me) return;
  const bootEpoch = authEpoch;
  const { data: { session } } = await sb.auth.getSession();
  if (!session) { showForm('loginForm'); return; }
  const { data: aal, error: aalError } = await sb.auth.mfa.getAuthenticatorAssuranceLevel();
  if (aalError || !aal) { $('#loginErr').textContent = 'Unable to verify sign-in security. Please try again.'; showForm('loginForm'); return; }
  if (aal.nextLevel === 'aal2' && aal.currentLevel !== 'aal2') { $('#login').hidden = false; showForm('mfaForm'); return; }
  const { data: verified, error: userError } = await sb.auth.getUser();
  if (userError || !verified?.user || verified.user.id !== session.user.id) {
    await sb.auth.signOut(); showForm('loginForm'); $('#loginErr').textContent = 'Unable to verify your session. Please sign in again.'; return;
  }
  const { data: prof, error: profileError } = await sb.from('profiles').select('role').eq('id', verified.user.id).maybeSingle();
  if (profileError || prof?.role !== 'admin') {
    await sb.auth.signOut();
    showForm('loginForm');
    $('#loginErr').textContent = profileError ? 'Unable to verify admin access.' : 'This account is not an admin.';
    return;
  }
  if (bootEpoch !== authEpoch || recovering || me) return;
  me = verified.user;
  resetIdle();
  $('#login').hidden = true;
  $('#app').hidden = false;
  buildNav();
  go('dashboard');
  liveChannel = sb.channel('live').on('postgres_changes', { event: '*', schema: 'public' }, onChange).subscribe();
}

function buildNav() {
  $('#nav').innerHTML = PAGES.map(p => `<button data-p="${p}">${LABEL[p]}${p === 'orders' && pendingOrders ? `<span class="dot">${pendingOrders}</span>` : ''}</button>`).join('');
  $('#nav').querySelectorAll('button').forEach(b => { b.onclick = () => go(b.dataset.p); b.classList.toggle('on', b.dataset.p === page); });
}

async function countPending() {
  const { count } = await sb.from('orders').select('id', { count: 'exact', head: true }).eq('status', 'pending');
  pendingOrders = count || 0;
  buildNav();
}

function onChange(p) {
  if (p.table === 'orders') countPending();
  if (p.table === 'messages' && page === 'messages') return refreshChat();
  const map = { products: 'products', projects: 'projects', orders: 'orders', feedback: 'feedback' };
  if (map[p.table] === page || (page === 'dashboard')) go(page, true);
}

async function go(p, silent) {
  page = p;
  chatWith = p === 'messages' ? chatWith : null;
  buildNav();
  if (!silent) countPending();
  $('#title').textContent = LABEL[p];
  $('#actions').innerHTML = '';
  if (!me) return;
  const host = $('#view');
  const v = document.createElement('div');
  host.replaceChildren(v);
  if (p === 'deliveryFees') {
    if (!window.GraphensDeliveryFeeAdmin?.mount) { v.textContent = 'Delivery fee screen could not be loaded.'; return; }
    try { window.GraphensDeliveryFeeAdmin.mount({ container: v, client: sb }); }
    catch (e) { v.textContent = 'Delivery fee screen could not be opened: ' + (e.message || String(e)); }
    return;
  }
  if (p === 'dashboard') return dashboard(v);
  if (CRUD[p]) return crud(v, p);
  if (p === 'orders') return orders(v);
  if (p === 'messages') return messages(v);
  if (p === 'customers') return customers(v);
  if (p === 'feedback') return feedback(v);
  if (p === 'activity') return activity(v);
  if (p === 'settings') return settings(v);
}

/* ---------- dashboard ---------- */
async function dashboard(v) {
  v.innerHTML = '<div class="dash-loading"><span class="spinner"></span> Loading your business overview…</div>';
  const [ordersResult, productsResult, projectsResult, feedbackResult] = await Promise.all([
    sb.from('orders').select('*').order('created_at', { ascending: false }).limit(250),
    sb.from('products').select('id,name,price,stock,active'),
    sb.from('projects').select('id'),
    sb.from('feedback').select('rating')
  ]);

  const failures = [ordersResult, productsResult, projectsResult, feedbackResult].filter(x => x.error);
  const orders = ordersResult.data || [];
  const products = productsResult.data || [];
  const projects = projectsResult.data || [];
  const feedbackRows = feedbackResult.data || [];
  const delivered = orders.filter(x => String(x.status || '').toLowerCase() === 'delivered');
  const revenue = delivered.reduce((sum, x) => sum + Number(x.total || 0), 0);
  const pending = orders.filter(x => String(x.status || '').toLowerCase() === 'pending').length;
  const processing = orders.filter(x => ['confirmed','processing'].includes(String(x.status || '').toLowerCase())).length;
  const lowStock = products.filter(x => x.stock !== null && x.stock !== undefined && Number(x.stock) <= 5 && x.active !== false)
    .sort((a,b) => Number(a.stock) - Number(b.stock));
  const averageRating = feedbackRows.length
    ? (feedbackRows.reduce((sum, x) => sum + Number(x.rating || 0), 0) / feedbackRows.length).toFixed(1)
    : '—';
  const money = n => ugx(n);
  const date = value => {
    if (!value) return '—';
    const parsed = new Date(value);
    return Number.isNaN(parsed.getTime()) ? '—' : parsed.toLocaleDateString(undefined, { day:'numeric', month:'short', year:'numeric' });
  };
  const orderRef = row => row.order_number || row.reference || (row.id ? String(row.id).slice(0,8).toUpperCase() : '—');
  const customer = row => row.customer_name || row.full_name || row.name || row.email || 'Customer';
  const metrics = [
    {label:'Pending orders',value:pending,detail:'Awaiting confirmation',icon:'◷',tone:'amber'},
    {label:'In progress',value:processing,detail:'Confirmed or processing',icon:'↗',tone:'blue'},
    {label:'Delivered revenue',value:money(revenue),detail:'From delivered orders',icon:'UGX',tone:'green'},
    {label:'Total orders',value:orders.length,detail:'Orders currently recorded',icon:'▤',tone:'brown'},
    {label:'Active products',value:products.filter(x=>x.active!==false).length,detail:'In your catalogue',icon:'◇',tone:'purple'},
    {label:'Customer rating',value:averageRating,detail:feedbackRows.length+' feedback responses',icon:'★',tone:'gold'}
  ];
  const recent = orders.slice(0,7);
  const statusClass = status => 'status-pill status-' + String(status || 'pending').toLowerCase().replace(/[^a-z]/g,'');
  v.innerHTML = `
    <section class="welcome-panel">
      <div><span class="eyebrow">GRAPHEN BUSINESS CENTRE</span><h3>Your business at a glance</h3><p>Monitor orders, sales and stock from one place.</p></div>
      <div class="welcome-mark" aria-hidden="true">G<span>.</span></div>
    </section>
    ${failures.length ? '<div class="dash-warning" role="status">Some dashboard information could not be loaded. Check the relevant Supabase table permissions and try refreshing.</div>' : ''}
    <section class="metric-grid" aria-label="Business metrics">
      ${metrics.map(m => `<article class="metric-card"><div class="metric-top"><span>${esc(m.label)}</span><span class="metric-icon ${m.tone}">${esc(m.icon)}</span></div><strong>${esc(m.value)}</strong><small>${esc(m.detail)}</small></article>`).join('')}
    </section>
    <section class="dashboard-columns">
      <article class="panel orders-panel">
        <div class="panel-heading"><div><span class="eyebrow">LATEST ACTIVITY</span><h3>Recent orders</h3></div><button class="text-action" data-dashboard-page="orders">View all orders →</button></div>
        ${recent.length ? `<div class="table-wrap"><table class="dash-table"><thead><tr><th>Order</th><th>Customer</th><th>Date</th><th>Total</th><th>Status</th></tr></thead><tbody>
          ${recent.map(row => `<tr><td class="order-ref">#${esc(orderRef(row))}</td><td>${esc(customer(row))}</td><td>${esc(date(row.created_at))}</td><td class="amount">${esc(money(row.total))}</td><td><span class="${statusClass(row.status)}">${esc(row.status || 'pending')}</span></td></tr>`).join('')}
        </tbody></table></div>` : '<div class="empty-state"><span>▤</span><b>No orders yet</b><p>New customer orders will appear here.</p></div>'}
      </article>
      <article class="panel stock-panel">
        <div class="panel-heading"><div><span class="eyebrow">INVENTORY HEALTH</span><h3>Stock watch</h3></div><button class="text-action" data-dashboard-page="products">Manage products →</button></div>
        ${lowStock.length ? `<div class="stock-list">${lowStock.slice(0,6).map(item => `<div class="stock-item"><div class="stock-avatar">${esc((item.name || 'P').slice(0,1).toUpperCase())}</div><div class="stock-name"><b>${esc(item.name || 'Unnamed product')}</b><small>${esc(money(item.price))}</small></div><span class="stock-count">${Number(item.stock)} left</span></div>`).join('')}</div>` : '<div class="empty-state compact"><span>✓</span><b>Stock looks healthy</b><p>No active products are at or below 5 units.</p></div>'}
      </article>
    </section>
    <section class="dashboard-footer">
      <div><span class="eyebrow">CATALOGUE</span><b>${products.length} products</b><small>Manage pricing, visibility and quantities</small></div>
      <div><span class="eyebrow">CUSTOM PROJECTS</span><b>${projects.length} projects</b><small>Review custom bag work and requests</small></div>
      <div><span class="eyebrow">INVENTORY ALERT</span><b>${lowStock.length} low-stock items</b><small>Restock before products run out</small></div>
    </section>`;
  v.querySelectorAll('[data-dashboard-page]').forEach(button => {
    button.addEventListener('click', () => go(button.dataset.dashboardPage));
  });
}

/* ---------- products + projects ---------- */
