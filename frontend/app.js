const STORE_CATEGORIES = ["Hair Accessories","Jewellery & Bangles","Beauty & Nails","Bottles & Tumblers","Gifts & Decor"];

const state = {
  products: [],
  settings: JSON.parse(localStorage.getItem('nimasu_settings') || 'null') || {
    storeName: 'nimasu',
    defaultWhatsapp: '917814955162'
  },
  selectedTrend: 'All',
  selectedCategory: 'All',
  sortBy: 'featured',
  searchQuery: '',
  wishlist: new Set(JSON.parse(localStorage.getItem('nimasu_wishlist') || '[]')),
  activeProduct: null,
  uploadedImageData: ''
};

const els = {
  brandNameText: document.getElementById('brandNameText'),
  searchForm: document.getElementById('searchForm'),
  searchInput: document.getElementById('searchInput'),
  trendTabs: document.getElementById('trendTabs'),
  categoryChips: document.getElementById('categoryChips'),
  sortSelect: document.getElementById('sortSelect'),
  catalogCount: document.getElementById('catalogCount'),
  catalogContainer: document.getElementById('catalogContainer'),
  uploadForm: document.getElementById('uploadForm'),
  prodImageFile: document.getElementById('prodImageFile'),
  imagePreviewBox: document.getElementById('imagePreviewBox'),
  imagePreview: document.getElementById('imagePreview'),
  settingsForm: document.getElementById('settingsForm'),
  toast: document.getElementById('toast')
};

function updateStoreBrand() {
  const name = state.settings.storeName?.trim() || 'NIMASU';
  els.brandNameText.textContent = name;
  els.brandNameText.hidden = name.toLowerCase() === 'nimasu';
  els.brandNameText.closest('a').setAttribute('aria-label', name + ' Home');
}

function notifyBackendOrder(product, qty, note = '', channel = 'WhatsApp Redirect') {
  fetch('/api/orders', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    keepalive: true,
    body: JSON.stringify({
      productId: product.id,
      productTitle: product.title,
      category: product.category,
      quantity: Math.max(product.moq || 1, Number(qty) || 1),
      unitPrice: Number(product.price) || 0,
      note,
      channel
    })
  }).catch(() => {});
}

function formatInr(amount) {
  return new Intl.NumberFormat('en-IN', { style: 'currency', currency: 'INR', maximumFractionDigits: 2 }).format(Number(amount) || 0);
}

function showToast(msg) {
  els.toast.textContent = msg;
  els.toast.hidden = false;
  clearTimeout(showToast._t);
  showToast._t = setTimeout(() => { els.toast.hidden = true; }, 3000);
}

function escapeHtml(str) {
  return String(str || '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

function getWhatsappNumber(product) {
  return String((product && product.whatsapp) || state.settings.defaultWhatsapp || '917814955162').replace(/[^\d]/g, '');
}

function buildWhatsappUrl(product, qty, note = '') {
  const phone = getWhatsappNumber(product);
  const orderQty = Math.max(product.moq || 1, Number(qty) || product.moq || 1);
  const total = orderQty * Number(product.price || 0);
  const stockLine = typeof product.stock === 'number'
    ? `*Stock Available:* ${product.stock}`
    : null;
  const lines = [
    `Hello ${state.settings.storeName || 'NIMASU'}! I want to place an order:`,
    `*Product:* ${product.title}`,
    `*Product ID:* ${product.id}`,
    `*Category:* ${product.category}`,
    `*Unit Price:* ${formatInr(product.price)}`,
    `*Quantity:* ${orderQty} (MOQ: ${product.moq || 1})`,
    `*Estimated Total:* ${formatInr(total)}`
  ];
  if (stockLine) lines.push(stockLine);
  if (note && note.trim()) lines.push(`*Buyer Note:* ${note.trim()}`);
  return `https://wa.me/${phone}?text=${encodeURIComponent(lines.join('\n'))}`;
}

// Stock status helper: null = tracked nahi, 0 = out of stock, number = available
function getStockStatus(product) {
  if (typeof product.stock !== 'number') return null;
  if (product.stock < (product.moq || 1)) return { label: product.stock === 0 ? 'Out of stock' : 'Below minimum quantity', cls: 'stock-out', canOrder: false };
  if (product.stock <= 5) return { label: `Only ${product.stock} left`, cls: 'stock-low', canOrder: true };
  return { label: `In stock (${product.stock})`, cls: 'stock-in', canOrder: true };
}

function openModal(id) {
  const m = document.getElementById(id);
  if (!m) return;
  m.hidden = false;
  m.querySelector('input:not([type=hidden]), button')?.focus();
  if (id === 'uploadModal') document.getElementById('prodTitle').focus();
}

function closeModal(id) {
  const m = document.getElementById(id);
  if (m) m.hidden = true;
}

function getFilteredProducts() {
  const q = state.searchQuery.trim().toLowerCase();
  const list = state.products.filter((p) => {
    const matchTrend = state.selectedTrend === 'All' || p.trend === state.selectedTrend;
    const matchCat = state.selectedCategory === 'All' || p.category === state.selectedCategory;
    const matchQ = !q || p.title.toLowerCase().includes(q) || p.category.toLowerCase().includes(q) || (p.description || '').toLowerCase().includes(q);
    return matchTrend && matchCat && matchQ;
  });
  if (state.sortBy === 'price-asc') return [...list].sort((a, b) => Number(a.price) - Number(b.price));
  if (state.sortBy === 'price-desc') return [...list].sort((a, b) => Number(b.price) - Number(a.price));
  if (state.sortBy === 'moq-asc') return [...list].sort((a, b) => (Number(a.moq) || 1) - (Number(b.moq) || 1));
  return list;
}

function renderCategoryChips() {
  const categories = ['All', ...new Set([...STORE_CATEGORIES, ...state.products.map(product => product.category).filter(Boolean)])];
  els.categoryChips.innerHTML = '';
  document.querySelectorAll('.cat-poster-card').forEach(card => {
    card.setAttribute('aria-pressed', String(card.dataset.storyCat === state.selectedCategory));
  });
  categories.forEach((cat) => {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = `cat-chip ${state.selectedCategory === cat ? 'active' : ''}`;
    btn.textContent = cat;
    btn.setAttribute('aria-pressed', String(state.selectedCategory === cat));
    btn.addEventListener('click', () => {
      state.selectedCategory = cat;
      renderCategoryChips();
      renderCatalog();
    });
    els.categoryChips.appendChild(btn);
  });
}

function createProductCard(product) {
  const card = document.createElement('article');
  card.className = 'product-card';
  const isSaved = state.wishlist.has(product.id);
  const stock = getStockStatus(product);
  const stockBadge = stock ? `<span class="card-stock-pill ${stock.cls}">${stock.label}</span>` : '';
  card.innerHTML = `
    <div class="card-media-wrap">
      <div class="card-media">
        <img src="${escapeHtml(product.image)}" alt="${escapeHtml(product.title)}" loading="lazy" />
        ${product.badge ? `<span class="card-badge">${escapeHtml(product.badge)}</span>` : ''}
        ${stockBadge}
        <button type="button" class="wishlist-btn ${isSaved ? 'saved' : ''}" aria-label="Wishlist">${isSaved ? '♥' : '♡'}</button>
        <button type="button" class="btn-find-similar">✨ Find Similar</button>
      </div>
    </div>
    <div class="card-body">
      <div class="card-meta-top">
        <span class="card-cat-pill">${escapeHtml(product.category)}</span>
      </div>
      <h3 class="card-title">${escapeHtml(product.title)}</h3>
      <div class="card-price-row">
        <div class="card-price-group">
          <span class="card-price">${formatInr(product.price)}</span>
          <span class="card-moq-pill">MOQ ${product.moq || 1}</span>
        </div>
      </div>
      <div class="card-actions">
        <button type="button" class="btn-card-view">Quick View</button>
        <button type="button" class="btn-card-wa" ${stock && !stock.canOrder ? 'disabled' : ''}>${stock && !stock.canOrder ? 'Unavailable' : 'Add to cart'}</button>
      </div>
    </div>`;

  card.querySelector('.card-media img').addEventListener('click', () => openDetailModal(product));
  card.querySelector('.card-title').addEventListener('click', () => openDetailModal(product));
  card.querySelector('.btn-card-view').addEventListener('click', () => openDetailModal(product));
  card.querySelector('.btn-card-wa').addEventListener('click', () => {
    addToCart(product);
  });
  card.querySelector('.btn-find-similar').addEventListener('click', (e) => {
    e.stopPropagation();
    state.selectedCategory = product.category;
    state.selectedTrend = 'All';
    state.searchQuery = '';
    els.searchInput.value = '';
    renderCategoryChips();
    renderCatalog();
    document.getElementById('catalog').scrollIntoView();
    showToast(`Showing similar items in ${product.category}`);
  });
  card.querySelector('.wishlist-btn').addEventListener('click', (e) => {
    e.stopPropagation();
    if (state.wishlist.has(product.id)) state.wishlist.delete(product.id);
    else state.wishlist.add(product.id);
    localStorage.setItem('nimasu_wishlist', JSON.stringify([...state.wishlist]));
    renderCatalog();
  });
  return card;
}

function renderCatalog() {
  const filtered = getFilteredProducts();
  els.catalogCount.textContent = productsReady ? `Showing ${filtered.length} product${filtered.length === 1 ? '' : 's'}` : '';
  els.catalogContainer.innerHTML = '';

  if (filtered.length === 0) {
    const empty = document.createElement('div');
    empty.className = 'empty-state';
    empty.textContent = productsError || (!productsReady ? 'Loading the catalog…'
      : state.selectedCategory === 'All' && state.selectedTrend === 'All' && !state.searchQuery
        ? 'The collection is coming soon.'
        : 'No products match your selection.');
    els.catalogContainer.append(empty);
    return;
  }

  const grouped = new Map();
  filtered.forEach((p) => {
    const k = p.category || 'General';
    if (!grouped.has(k)) grouped.set(k, []);
    grouped.get(k).push(p);
  });

  grouped.forEach((items, categoryName) => {
    const section = document.createElement('section');
    section.className = 'category-section';
    section.innerHTML = `<div class="category-header"><h2>${escapeHtml(categoryName)}</h2><span class="catalog-meta">${items.length} item${items.length === 1 ? '' : 's'}</span></div>`;
    const grid = document.createElement('div');
    grid.className = 'product-grid';
    items.forEach((item, idx) => {
      const c = createProductCard(item);
      c.style.animationDelay = `${Math.min(idx * 55, 330)}ms`;
      grid.appendChild(c);
    });
    section.appendChild(grid);
    els.catalogContainer.appendChild(section);
  });
}

function openDetailModal(product) {
  state.activeProduct = product;
  document.getElementById('detailCategoryBadge').textContent = `${product.category} • ${product.trend || 'B2B'}`;
  document.getElementById('detailImage').src = product.image;
  document.getElementById('detailTitle').textContent = product.title;
  document.getElementById('detailPrice').textContent = formatInr(product.price);
  document.getElementById('detailMoq').textContent = `MOQ: ${product.moq || 1}`;
  const stock = getStockStatus(product);
  const stockEl = document.getElementById('detailStock');
  if (stockEl) {
    stockEl.textContent = stock ? stock.label : '';
    stockEl.className = `detail-stock ${stock ? stock.cls : ''}`;
  }
  const detailWa = document.getElementById('detailWhatsappLink');
  detailWa.classList.toggle('is-disabled', !!(stock && !stock.canOrder));
  document.getElementById('detailDesc').textContent = product.description || 'Quality-checked boutique SKU.';

  const qtyInput = document.getElementById('orderQty');
  const noteInput = document.getElementById('orderNote');
  qtyInput.min = product.moq || 1;
  qtyInput.value = product.moq || 1;
  qtyInput.max = product.stock ?? '';
  const addButton = document.getElementById('detailAddToCart');
  addButton.disabled = Boolean(stock && !stock.canOrder);
  addButton.onclick = () => addToCart(product, qtyInput.valueAsNumber);
  noteInput.value = '';

  const updateOrder = () => {
    const qty = Math.max(product.moq || 1, parseInt(qtyInput.value, 10) || 1);
    document.getElementById('detailEstimatedTotal').textContent = formatInr(qty * Number(product.price || 0));
    document.getElementById('detailWhatsappLink').href = buildWhatsappUrl(product, qty, noteInput.value);
  };
  document.getElementById('detailWhatsappLink').onclick = () => {
    const qty = Math.max(product.moq || 1, parseInt(qtyInput.value, 10) || 1);
    notifyBackendOrder(product, qty, noteInput.value, 'Quick View WhatsApp');
  };
  qtyInput.oninput = updateOrder;
  noteInput.oninput = updateOrder;
  updateOrder();
  openModal('detailModal');
}

function getRfqSummary() {
  const select = document.getElementById('rfqProductSelect');
  const prod = state.products.find((p) => p.id === select.value) || state.products[0];
  const quantity = Math.max(1, parseInt(document.getElementById('rfqQty').value, 10) || 1);
  const unitPrice = Math.max(0, Number(document.getElementById('rfqUnitPrice').value) || 0);
  const shipping = Math.max(0, Number(document.getElementById('rfqShipping').value) || 0);
  const subtotal = quantity * unitPrice;
  const gst = Math.round(subtotal * 0.18 * 100) / 100;
  return {
    productName: prod ? prod.title : 'Custom Sourcing Item',
    quantity,
    unitPrice,
    shipping,
    subtotal,
    gst,
    landedTotal: Math.round((subtotal + gst + shipping) * 100) / 100,
    buyerName: document.getElementById('rfqBuyerName').value.trim(),
    city: document.getElementById('rfqCity').value.trim()
  };
}

function updateRfqCost() {
  const s = getRfqSummary();
  document.getElementById('rfqCostBreakdown').innerHTML =
    `<strong>Landed Cost Estimate:</strong> Subtotal ${formatInr(s.subtotal)} + GST (18%) ${formatInr(s.gst)} + Shipping ${formatInr(s.shipping)} = <strong>${formatInr(s.landedTotal)}</strong>`;
}

function generateListing() {
  const prod = state.products.find((p) => p.id === document.getElementById('listingProductSelect').value) || state.products[0];
  const platform = document.getElementById('listingPlatform').value;
  if (!prod) return;
  const mrp = Math.round(Number(prod.price || 100) * 2.2);
  document.getElementById('listingOutput').value = [
    `[${platform} Optimized Listing]`,
    `SEO Title: ${prod.title} | ${prod.category} | Premium Quality Gift & Daily Use`,
    `Suggested Selling Price: ${formatInr(mrp)} (Wholesale Base: ${formatInr(prod.price)})`,
    '',
    'Bullet Points:',
    `• Category: ${prod.category} (${prod.trend || 'Trending'})`,
    `• ${prod.description || 'Quality-checked boutique SKU.'}`,
    `• Variants: ${prod.variants || 1}+ styles/colors available`,
    '',
    `Keywords: ${prod.title.toLowerCase()}, ${prod.category.toLowerCase()}, nimasu`
  ].join('\n');
}

function bindEvents() {
  els.searchForm.addEventListener('submit', event => {
    event.preventDefault();
    state.searchQuery = els.searchInput.value;
    renderCatalog();
    document.getElementById('catalogHeading').focus({ preventScroll: true });
    document.getElementById('catalog').scrollIntoView();
  });
  els.searchInput.addEventListener('input', () => { state.searchQuery = els.searchInput.value; renderCatalog(); });
  els.sortSelect.addEventListener('change', () => { state.sortBy = els.sortSelect.value; renderCatalog(); });

  els.trendTabs.addEventListener('click', (e) => {
    const tab = e.target.closest('.trend-tab');
    if (!tab) return;
    document.querySelectorAll('.trend-tab').forEach((t) => t.classList.remove('active'));
    tab.classList.add('active');
    state.selectedTrend = tab.dataset.trend;
    renderCatalog();
  });

  document.getElementById('adminAdd').addEventListener('click', () => openModal('uploadModal'));
  document.getElementById('openSettingsBtn').addEventListener('click', () => openModal('settingsModal'));
  document.getElementById('visualSearchBtn').addEventListener('click', () => openModal('visualSearchModal'));
  document.getElementById('cardSmartMatch').addEventListener('click', () => openModal('visualSearchModal'));

  const openWa = () => {
    const phone = getWhatsappNumber(null);
    const msg = `Hello ${state.settings.storeName || 'NIMASU'}! I would like to place a wholesale/boutique order.`;
    window.open(`https://wa.me/${phone}?text=${encodeURIComponent(msg)}`, '_blank', 'noopener,noreferrer');
  };
  document.getElementById('headerWhatsappBtn').addEventListener('click', openWa);
  document.getElementById('footerWaLink').addEventListener('click', (e) => { e.preventDefault(); openWa(); });

  document.querySelectorAll('[data-story-cat], [data-cat-jump]').forEach((el) => {
    el.addEventListener('click', event => {
      event.preventDefault();
      state.selectedCategory = el.dataset.storyCat || el.dataset.catJump;
      state.searchQuery = '';
      els.searchInput.value = '';
      state.selectedTrend = 'All';
      els.trendTabs.querySelectorAll('.trend-tab').forEach(tab => tab.classList.toggle('active', tab.dataset.trend === 'All'));
      renderCategoryChips();
      renderCatalog();
      document.getElementById('catalogHeading').focus({ preventScroll: true });
      document.getElementById('catalog').scrollIntoView();
    });
  });

  document.querySelectorAll('[data-visual-query]').forEach((btn) => {
    btn.addEventListener('click', () => {
      els.searchInput.value = btn.dataset.visualQuery;
      state.searchQuery = btn.dataset.visualQuery;
      closeModal('visualSearchModal');
      renderCatalog();
      document.getElementById('catalog').scrollIntoView();
    });
  });

  document.getElementById('visualSearchFile').addEventListener('change', (e) => {
    const f = e.target.files && e.target.files[0];
    if (!f) return;
    const q = f.name.replace(/\.[^.]+$/, '').replace(/[-_]+/g, ' ');
    els.searchInput.value = q;
    state.searchQuery = q;
    closeModal('visualSearchModal');
    renderCatalog();
    showToast(`Visual match search for "${q}"`);
  });

  els.prodImageFile.addEventListener('change', () => {
    const file = els.prodImageFile.files && els.prodImageFile.files[0];
    if (!file) { state.uploadedImageData = ''; els.imagePreviewBox.hidden = true; return; }
    const reader = new FileReader();
    reader.onload = () => { state.uploadedImageData = reader.result; els.imagePreview.src = reader.result; els.imagePreviewBox.hidden = false; };
    reader.readAsDataURL(file);
  });

  els.uploadForm.addEventListener('submit', async (e) => {
    e.preventDefault();
    const payload = {
      title: document.getElementById('prodTitle').value.trim(),
      category: document.getElementById('prodCategory').value.trim(),
      trend: document.getElementById('prodTrend').value,
      price: Number(document.getElementById('prodPrice').value),
      moq: Math.max(1, parseInt(document.getElementById('prodMoq').value, 10) || 1),
      stock: Math.max(0, parseInt(document.getElementById('prodStock').value, 10) || 0),
      variants: Math.max(1, parseInt(document.getElementById('prodVariants').value, 10) || 1),
      badge: document.getElementById('prodBadge').value,
      whatsapp: document.getElementById('prodWhatsapp').value.replace(/[^\d]/g, ''),
      imageUrl: document.getElementById('prodImageUrl').value.trim(),
      imageData: state.uploadedImageData,
      description: document.getElementById('prodDesc').value.trim()
    };

    const submit = e.submitter || els.uploadForm.querySelector('[type=submit]');
    submit.disabled = true;
    try {
      await adminRequest('/api/products', { method: 'POST', body: JSON.stringify(payload) });
    } catch (error) {
      showToast(error.message);
      return;
    } finally {
      submit.disabled = false;
    }

    state.uploadedImageData = '';
    els.uploadForm.reset();
    els.imagePreviewBox.hidden = true;
    closeModal('uploadModal');
    try {
      await refreshProducts();
      showToast('Product added to the storefront.');
    } catch {
      showToast('Product saved. Refresh to see the updated inventory.');
    }
  });


  els.settingsForm.addEventListener('submit', async (e) => {
    e.preventDefault();
    const payload = {
      storeName: document.getElementById('settingsStoreName').value.trim() || 'nimasu',
      defaultWhatsapp: document.getElementById('settingsWhatsapp').value.replace(/[^\d]/g, ''),
      adminEmail: document.getElementById('settingsAdminEmail').value.trim(),
      smtpPass: document.getElementById('settingsSmtpPass').value.trim()
    };
    const res = await fetch('/api/settings', {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json', Authorization: adminAuthorization },
      body: JSON.stringify(payload)
    });
    const data = await res.json();
    if (!res.ok) { showToast(data.error || 'Settings could not be saved.'); return; }
    if (data.settings) {
      state.settings = { ...state.settings, ...data.settings };
      localStorage.setItem('nimasu_settings', JSON.stringify(state.settings));
      updateStoreBrand();
    }
    document.getElementById('settingsSmtpPass').value = '';
    renderCatalog();
    closeModal('settingsModal');
    showToast('WhatsApp & Email settings saved!');
  });

  document.getElementById('openInquiryBtn').addEventListener('click', () => openModal('inquiryModal'));
  document.getElementById('inquiryForm').addEventListener('submit', async (e) => {
    e.preventDefault();
    const payload = {
      name: document.getElementById('inqName').value.trim(),
      contact: document.getElementById('inqContact').value.trim(),
      subject: document.getElementById('inqSubject').value.trim() || 'Customer Question',
      message: document.getElementById('inqMessage').value.trim()
    };
    const res = await fetch('/api/inquiries', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload)
    });
    const data = await res.json();
    if (!res.ok) {
      showToast(data.error || 'Could not send question.');
      return;
    }
    document.getElementById('inquiryForm').reset();
    closeModal('inquiryModal');
    showToast(data.email && data.email.sent ? 'Question sent & emailed to store!' : 'Question saved! Store owner notified.');
  });

  const openRfq = () => {
    const sel = document.getElementById('rfqProductSelect');
    sel.innerHTML = '';
    state.products.forEach((p) => {
      const o = document.createElement('option');
      o.value = p.id;
      o.textContent = `${p.title} (${formatInr(p.price)} | MOQ ${p.moq || 1})`;
      sel.appendChild(o);
    });
    if (state.products[0]) {
      document.getElementById('rfqUnitPrice').value = state.products[0].price;
      document.getElementById('rfqQty').value = Math.max(state.products[0].moq || 1, 10);
    }
    updateRfqCost();
    openModal('rfqModal');
  };
  document.getElementById('headerRfqBtn').addEventListener('click', openRfq);
  document.getElementById('cardCostEstimator').addEventListener('click', openRfq);
  document.getElementById('rfqProductSelect').addEventListener('change', (e) => {
    const p = state.products.find((x) => x.id === e.target.value);
    if (p) { document.getElementById('rfqUnitPrice').value = p.price; document.getElementById('rfqQty').value = Math.max(p.moq || 1, 10); }
    updateRfqCost();
  });
  ['rfqQty', 'rfqUnitPrice', 'rfqShipping'].forEach((id) => document.getElementById(id).addEventListener('input', updateRfqCost));
  document.getElementById('rfqSendWhatsappBtn').addEventListener('click', () => {
    const s = getRfqSummary();
    const lines = [
      `Hello ${state.settings.storeName || 'NIMASU'}! RFQ & Landed Cost Quote:`,
      `*Product:* ${s.productName}`, `*Qty:* ${s.quantity}`, `*Unit Price:* ${formatInr(s.unitPrice)}`,
      `*GST (18%):* ${formatInr(s.gst)}`, `*Shipping:* ${formatInr(s.shipping)}`, `*Total Landed Cost:* ${formatInr(s.landedTotal)}`
    ];
    window.open(`https://wa.me/${getWhatsappNumber(null)}?text=${encodeURIComponent(lines.join('\n'))}`, '_blank', 'noopener,noreferrer');
  });
  document.getElementById('rfqForm').addEventListener('submit', (e) => {
    e.preventDefault();
    const s = getRfqSummary();
    notifyBackendOrder({ id: 'RFQ', title: s.productName, category: 'Custom Quote', price: s.unitPrice, moq: s.quantity }, s.quantity, `City: ${s.city} | Est Landed: ${formatInr(s.landedTotal)}`, 'RFQ Quote');
    closeModal('rfqModal');
    showToast('Quote saved & store notified!');
  });

  document.getElementById('cardListingGen').addEventListener('click', () => {
    const sel = document.getElementById('listingProductSelect');
    sel.innerHTML = '';
    state.products.forEach((p) => { const o = document.createElement('option'); o.value = p.id; o.textContent = p.title; sel.appendChild(o); });
    generateListing();
    openModal('listingModal');
  });
  document.getElementById('listingProductSelect').addEventListener('change', generateListing);
  document.getElementById('listingPlatform').addEventListener('change', generateListing);
  document.getElementById('copyListingBtn').addEventListener('click', async () => {
    if (navigator.clipboard) await navigator.clipboard.writeText(document.getElementById('listingOutput').value);
    showToast('Listing copied to clipboard!');
  });

  const accountButton = document.getElementById('openAuthBtn');
  const authForm = document.getElementById('authForm');
  const authName = document.getElementById('authName');
  const authIdentifier = document.getElementById('authIdentifier');
  const authPassword = document.getElementById('authPassword');
  const authMode = document.getElementById('authMode');
  const authSubmit = document.getElementById('authSubmit');
  const authStatus = document.getElementById('authStatus');
  let customer = null;
  let registering = false;

  async function accountRequest(route, options) {
    const response = await fetch('/api/account' + route, options);
    const data = await response.json();
    if (!response.ok) throw new Error(data.error || 'Unable to access your account.');
    customer = data.user;
    accountButton.textContent = customer ? `Sign out (${customer.name})` : 'Login';
  }

  localStorage.removeItem('nimasu_user');
  accountRequest('').catch(() => {});
  accountButton.addEventListener('click', async () => {
    if (!customer) return openModal('authModal');
    try {
      await accountRequest('', { method: 'DELETE' });
      showToast('Signed out.');
    } catch (error) {
      showToast(error.message);
    }
  });
  authMode.addEventListener('click', () => {
    registering = !registering;
    document.getElementById('authHeading').textContent = registering ? 'Create your account' : 'Sign in';
    document.getElementById('authNameGroup').hidden = !registering;
    document.getElementById('authLegacyHint').hidden = registering;
    authIdentifier.type = registering ? 'email' : 'text';
    authName.required = registering;
    authPassword.autocomplete = registering ? 'new-password' : 'current-password';
    authMode.textContent = registering ? 'Back to sign in' : 'Create account';
    authSubmit.textContent = registering ? 'Create account' : 'Sign in';
    authStatus.hidden = true;
  });
  authForm.addEventListener('submit', async (e) => {
    e.preventDefault();
    authSubmit.disabled = true;
    authStatus.hidden = true;
    try {
      await accountRequest(registering ? '/register' : '/login', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          name: authName.value.trim(),
          identifier: authIdentifier.value.trim(),
          password: authPassword.value
        })
      });
      authForm.reset();
      closeModal('authModal');
      showToast(`Welcome, ${customer.name}!`);
    } catch (error) {
      authStatus.textContent = error.message;
      authStatus.hidden = false;
    } finally {
      authSubmit.disabled = false;
    }
  });

  document.querySelectorAll('[data-close]').forEach((b) => b.addEventListener('click', () => closeModal(b.dataset.close)));
  document.querySelectorAll('.modal-backdrop').forEach((bd) => bd.addEventListener('click', (e) => { if (e.target === bd) bd.hidden = true; }));
}

updateStoreBrand();
document.getElementById('settingsStoreName').value = state.settings.storeName || 'nimasu';
document.getElementById('settingsWhatsapp').value = state.settings.defaultWhatsapp || '919876543210';

function playStoreOpening() {
  const preference = matchMedia('(prefers-reduced-motion: reduce)');
  if (location.hash || preference.matches) return;

  const replay = new URLSearchParams(location.search).get('intro') === '1';
  const key = 'nimasu_opening_seen';
  try {
    if (sessionStorage.getItem(key) && !replay) return;
    sessionStorage.setItem(key, '1');
  } catch {
    if (!replay) return;
  }

  const opening = document.getElementById('storeOpening');
  const skip = document.getElementById('skipOpening');
  const controller = new AbortController();
  const options = { signal: controller.signal };

  function dismiss() {
    const restoreFocus = document.activeElement === skip;
    opening.hidden = true;
    clearTimeout(fallback);
    controller.abort();
    if (restoreFocus) {
      document.querySelector('.front-hero .front-cta').focus({ preventScroll: true });
    }
  }

  skip.addEventListener('click', dismiss, options);
  document.addEventListener('keydown', event => {
    if (event.key === 'Escape') {
      event.preventDefault();
      dismiss();
    } else if (event.key === 'Tab' && !event.shiftKey && document.activeElement !== skip
      && document.activeElement === document.body) {
      event.preventDefault();
      skip.focus({ preventScroll: true });
    }
  }, options);
  document.addEventListener('focusin', event => {
    if (!opening.contains(event.target)) dismiss();
  }, options);
  preference.addEventListener('change', dismiss, options);
  opening.addEventListener('animationend', event => {
    if (event.target === opening) dismiss();
  }, options);
  const fallback = setTimeout(dismiss, 1500);
  window.addEventListener('pagehide', dismiss, options);
  opening.hidden = false;
}

function setupHeroMotion() {
  const hero = document.querySelector('.front-hero');
  const toggle = hero.querySelector('.hero-motion-toggle');
  const preference = matchMedia('(prefers-reduced-motion: reduce)');

  function refreshMotion() {
    toggle.hidden = preference.matches;
    hero.dataset.motion = preference.matches ? 'off' : 'playing';
    toggle.textContent = 'Pause motion';
  }

  toggle.addEventListener('click', () => {
    const paused = hero.dataset.motion === 'playing';
    hero.dataset.motion = paused ? 'paused' : 'playing';
    toggle.textContent = paused ? 'Resume motion' : 'Pause motion';
  });
  preference.addEventListener('change', refreshMotion);
  refreshMotion();
}

function setupStorefrontReveals() {
  if (matchMedia('(prefers-reduced-motion: reduce)').matches) return;
  const revealTargets = document.querySelectorAll('.cat-poster-card, [data-reveal]');
  if ('IntersectionObserver' in window) {
    const observer = new IntersectionObserver(
      (entries) => {
        entries.forEach(({ target, isIntersecting }) => {
          if (!isIntersecting) return;
          target.classList.add('is-visible');
          observer.unobserve(target);
        });
      },
      { threshold: 0.08, rootMargin: '0px 0px -24px' }
    );

    revealTargets.forEach(el => {
      el.classList.add('reveal-item');
      observer.observe(el);
    });
  }
}

async function syncBackendState() {
  try {
    const [, setRes] = await Promise.all([refreshProducts(), fetch('/api/settings')]);
    const setData = await setRes.json();
    if (setData.settings) {
      state.settings = { ...state.settings, ...setData.settings };
      updateStoreBrand();
      document.getElementById('settingsStoreName').value = state.settings.storeName || 'nimasu';
      document.getElementById('settingsWhatsapp').value = state.settings.defaultWhatsapp || '917814955162';
      document.getElementById('settingsAdminEmail').value = state.settings.adminEmail || '';
    }
  } catch {
    // The product view reports catalog fetch failures.
  }
}

let adminAuthorization = '';
let productsReady = false;
let productsError = '';
const cartKey = 'nimasu_cart';
function loadCart() {
  try {
    return new Map(Object.entries(JSON.parse(localStorage.getItem(cartKey) || '{}'))
      .filter(([, quantity]) => Number.isSafeInteger(quantity) && quantity > 0));
  } catch {
    return new Map();
  }
}
let cart = loadCart();
const page = location.pathname.replace(/\/$/, '') || '/';

function updateCartCount() {
  const count = String([...cart.values()].reduce((sum, quantity) => sum + quantity, 0));
  document.getElementById('storeCartCount').textContent = count;
  document.getElementById('cartCount').textContent = count;
}

function saveCart() {
  localStorage.setItem(cartKey, JSON.stringify(Object.fromEntries(cart)));
  updateCartCount();
}

function addToCart(product, quantity = product.moq || 1) {
  const current = state.products.find(item => item.id === product.id);
  if (!current) return showToast('This product is no longer available.');
  if (!cartQuantityValid(current, quantity)) {
    showToast('Choose a quantity within the available stock and minimum order.');
    return;
  }
  const total = (cart.get(current.id) || 0) + quantity;
  if (!cartQuantityValid(current, total)) {
    showToast('Choose a quantity within the available stock and minimum order.');
    return;
  }
  cart.set(current.id, total);
  saveCart();
  showToast('Added to your cart.');
}

function cartQuantityValid(product, quantity) {
  return Number.isSafeInteger(quantity) && quantity >= (product.moq || 1)
    && (typeof product.stock !== 'number' || quantity <= product.stock);
}

function renderCart() {
  const items = document.getElementById('cartItems');
  const summary = document.getElementById('cartSummary');
  const status = document.getElementById('cartStatus');
  items.replaceChildren();
  summary.hidden = true;
  status.textContent = productsError || (productsReady ? '' : 'Loading your cart…');
  if (!productsReady) return;
  if (!cart.size) {
    status.textContent = 'Your cart is empty.';
    return;
  }

  let subtotal = 0;
  let available = false;
  for (const [id, quantity] of cart) {
    const product = state.products.find(item => item.id === id);
    const valid = product && cartQuantityValid(product, quantity);
    const row = document.createElement('article');
    row.className = 'shop-row cart-row';
    row.innerHTML = '<img alt="" /><div><h2></h2><p></p></div><div class="shop-row-actions"><label>Quantity <input type="number" step="1" /></label><button type="button" class="btn-outline">Remove</button></div>';
    row.querySelector('img').src = product?.image || '/assets/products/default.svg';
    row.querySelector('h2').textContent = product?.title || 'Unavailable product';
    row.querySelector('p').textContent = valid ? formatInr(product.price * quantity) : 'This quantity is unavailable.';
    const input = row.querySelector('input');
    input.value = quantity;
    input.min = product?.moq || 1;
    if (typeof product?.stock === 'number') input.max = product.stock;
    input.disabled = !product || (typeof product.stock === 'number' && product.stock < Number(input.min));
    input.addEventListener('change', () => {
      if (!cartQuantityValid(product, input.valueAsNumber)) {
        input.value = quantity;
        showToast('Choose a quantity within the available stock and minimum order.');
        return;
      }
      cart.set(id, input.valueAsNumber);
      saveCart();
      renderCart();
      items.children[index].querySelector('input').focus();
    });
    const index = items.children.length;
    row.querySelector('button').addEventListener('click', () => {
      cart.delete(id);
      saveCart();
      renderCart();
    });
    if (valid) {
      subtotal += product.price * quantity;
      available = true;
    }
    items.append(row);
  }
  document.getElementById('cartTotal').textContent = formatInr(subtotal);
  summary.hidden = !available;
}

async function adminRequest(url, options = {}) {
  const response = await fetch(url, {
    ...options,
    headers: { Authorization: adminAuthorization, 'Content-Type': 'application/json' }
  });
  const data = await response.json();
  if (!response.ok) throw new Error(data.error || 'Request failed.');
  return data;
}

function renderInventory() {
  const list = document.getElementById('inventoryList');
  list.replaceChildren();
  if (!state.products.length) {
    list.textContent = productsError || (productsReady ? 'No products yet. Add your first product to open the catalog.' : 'Loading inventory…');
    return;
  }
  for (const product of state.products) {
    const row = document.createElement('article');
    row.className = 'shop-row';
    row.innerHTML = '<div><h2></h2><p></p></div><form class="shop-row-actions"><label>Stock <input type="number" min="0" step="1" required /></label><button class="btn-outline">Save stock</button><button type="button" class="btn-danger-outline">Delete</button></form>';
    row.querySelector('h2').textContent = product.title;
    row.querySelector('p').textContent = product.category + ' · ' + formatInr(product.price);
    const stock = row.querySelector('input');
    stock.value = product.stock ?? '';
    stock.placeholder = 'Untracked';
    const update = async (method, body, message) => {
      const buttons = [...row.querySelectorAll('button')];
      buttons.forEach(button => { button.disabled = true; });
      const status = document.getElementById('adminStatus');
      status.textContent = '';
      try {
        await adminRequest('/api/products/' + encodeURIComponent(product.id), { method, body });
        await refreshProducts();
        status.textContent = message;
      } catch (error) {
        status.textContent = error.message;
      } finally {
        buttons.forEach(button => { button.disabled = false; });
      }
    };
    row.querySelector('form').addEventListener('submit', event => {
      event.preventDefault();
      update('PATCH', JSON.stringify({ stock: stock.valueAsNumber }), 'Stock updated.');
    });
    row.querySelector('.btn-danger-outline').addEventListener('click', () => {
      if (confirm('Delete ' + product.title + ' from the storefront?')) {
        update('DELETE', undefined, 'Product deleted.');
      }
    });
    list.append(row);
  }
}

async function refreshProducts() {
  try {
    const response = await fetch('/api/products', { cache: 'no-store' });
    if (!response.ok) throw new Error('The catalog could not load. Refresh the page to try again.');
    const data = await response.json();
    state.products = data.products;
    productsReady = true;
    productsError = '';
  } catch (error) {
    productsError = 'The catalog could not load. Refresh the page to try again.';
    throw error;
  } finally {
    if (page === '/cart') renderCart();
    else if (page === '/admin') renderInventory();
    else {
      renderCategoryChips();
      renderCatalog();
    }
  }
}

bindEvents();
updateCartCount();
if (page === '/cart') {
  document.getElementById('cartPage').hidden = false;
  document.title = 'Your Cart | NIMASU';
  renderCart();
} else if (page === '/admin') {
  document.getElementById('adminPage').hidden = false;
  document.title = 'Store Inventory | NIMASU';
  const login = document.getElementById('ownerLogin');
  const owner = document.getElementById('ownerInventory');
  const status = document.getElementById('adminStatus');
  const tabProducts = document.getElementById('adminTabProducts');
  const tabOrders = document.getElementById('adminTabOrders');
  const tabInquiries = document.getElementById('adminTabInquiries');
  const inventoryList = document.getElementById('inventoryList');
  const ordersList = document.getElementById('ordersList');
  const inquiriesList = document.getElementById('inquiriesList');

  const renderAdminOrders = (orders) => {
    ordersList.replaceChildren();
    if (!orders.length) {
      const empty = document.createElement('p');
      empty.className = 'shop-panel';
      empty.textContent = 'No orders received yet.';
      ordersList.append(empty);
      return;
    }
    for (const order of orders) {
      const row = document.createElement('article');
      row.className = 'shop-row';
      const info = document.createElement('div');
      const title = document.createElement('h2');
      title.textContent = `${order.productTitle} (Qty: ${order.quantity})`;
      const meta = document.createElement('p');
      const when = order.createdAt ? new Date(order.createdAt).toLocaleString('en-IN') : '';
      meta.textContent = `${order.id} · ${formatInr(order.estimatedTotal || 0)} · ${order.buyerName || 'Visitor'}${order.buyerPhone ? ' (' + order.buyerPhone + ')' : ''}${order.note ? ' · ' + order.note : ''}${when ? ' · ' + when : ''}`;
      info.append(title, meta);
      row.append(info);
      ordersList.append(row);
    }
  };

  const renderAdminInquiries = (inquiries) => {
    inquiriesList.replaceChildren();
    if (!inquiries.length) {
      const empty = document.createElement('p');
      empty.className = 'shop-panel';
      empty.textContent = 'No customer inquiries yet.';
      inquiriesList.append(empty);
      return;
    }
    for (const inq of inquiries) {
      const row = document.createElement('article');
      row.className = 'shop-row';
      const info = document.createElement('div');
      const title = document.createElement('h2');
      title.textContent = `${inq.subject || 'Customer Question'} — ${inq.name}`;
      const meta = document.createElement('p');
      const when = inq.createdAt ? new Date(inq.createdAt).toLocaleString('en-IN') : '';
      meta.textContent = `${inq.contact || 'No contact'} · ${inq.message}${when ? ' · ' + when : ''}`;
      info.append(title, meta);
      row.append(info);
      inquiriesList.append(row);
    }
  };

  const showAdminTab = async (tab) => {
    inventoryList.hidden = tab !== 'products';
    ordersList.hidden = tab !== 'orders';
    inquiriesList.hidden = tab !== 'inquiries';
    tabProducts.setAttribute('aria-pressed', String(tab === 'products'));
    tabOrders.setAttribute('aria-pressed', String(tab === 'orders'));
    tabInquiries.setAttribute('aria-pressed', String(tab === 'inquiries'));
    if (!adminAuthorization) return;
    if (tab === 'orders') {
      try {
        const data = await adminRequest('/api/orders');
        renderAdminOrders(data.orders || []);
      } catch (error) {
        status.textContent = error.message;
      }
    } else if (tab === 'inquiries') {
      try {
        const data = await adminRequest('/api/inquiries');
        renderAdminInquiries(data.inquiries || []);
      } catch (error) {
        status.textContent = error.message;
      }
    }
  };

  tabProducts.addEventListener('click', () => showAdminTab('products'));
  tabOrders.addEventListener('click', () => showAdminTab('orders'));
  tabInquiries.addEventListener('click', () => showAdminTab('inquiries'));

  const verification = document.getElementById('ownerVerification');
  const ownerCode = document.getElementById('ownerCode');
  function showAdminVerification(show) {
    verification.hidden = !show;
    ownerCode.required = show;
    ownerCode.value = '';
    if (show) ownerCode.focus();
  }

  login.addEventListener('submit', async event => {
    event.preventDefault();
    const button = login.querySelector('button');
    button.disabled = true;
    status.textContent = '';
    const username = document.getElementById('ownerId').value.trim();
    const password = document.getElementById('ownerPassword').value;
    try {
      const bytes = new TextEncoder().encode(username + ':' + password);
      const credentials = 'Basic ' + btoa(String.fromCharCode(...bytes));
      const response = await fetch('/api/admin', {
        method: 'POST',
        headers: { Authorization: credentials, 'Content-Type': 'application/json' },
        body: JSON.stringify({ code: ownerCode.value.trim() })
      });
      const result = await response.json();
      if (result.codeRequired) {
        status.textContent = result.error;
        showAdminVerification(true);
        return;
      }
      if (!response.ok) throw new Error(result.error || 'Unable to sign in.');
      adminAuthorization = result.token ? 'Bearer ' + result.token : credentials;
      const { settings } = await adminRequest('/api/settings');
      document.getElementById('settingsAdminEmail').value = settings.adminEmail || '';
      login.reset();
      showAdminVerification(false);
      login.hidden = true;
      owner.hidden = false;
      showAdminTab('products');
      document.getElementById('adminAdd').focus();
    } catch (error) {
      adminAuthorization = '';
      status.textContent = error.message;
    } finally {
      button.disabled = false;
    }
  });
  document.getElementById('ownerLogout').addEventListener('click', async () => {
    try {
      if (adminAuthorization.startsWith('Bearer ')) await adminRequest('/api/admin', { method: 'DELETE' });
    } catch (error) {
      status.textContent = error.message;
      return;
    }
    adminAuthorization = '';
    owner.hidden = true;
    login.hidden = false;
    status.textContent = '';
    document.getElementById('ownerId').focus();
  });
} else {
  renderCategoryChips();
  renderCatalog();
  setupStorefrontReveals();
  if (page === '/') {
    playStoreOpening();
    setupHeroMotion();
  }
}
window.addEventListener('storage', event => {
  if (event.key !== cartKey) return;
  cart = loadCart();
  updateCartCount();
  if (page === '/cart') renderCart();
});
window.addEventListener('pageshow', event => {
  if (!event.persisted) return;
  cart = loadCart();
  updateCartCount();
  refreshProducts().catch(() => {});
});
syncBackendState();
