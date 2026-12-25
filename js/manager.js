/**
 * Cafe Manager / POS Operational Dashboard Controller
 */

class ManagerPOSApp {
  constructor() {
    this.selectedTableId = null;
    this.posCart = [];
    this.activeCategory = 'ALL';
    this.activeView = 'pos'; // 'pos', 'tables', 'orders', 'kot', 'settlement', 'invoices', 'inventory'
    this.invoiceFilter = 'all'; // Default to total / all time
    this.invoiceCustomFrom = null;
    this.invoiceCustomTo = null;

    this.init();
  }

  init() {
    // 1. Guard check
    if (!window.authService.enforceRoleGuard('cafe_manager')) return;

    const user = window.authService.getCurrentUser();
    const nameDisplay = document.getElementById('manager-name-display');
    if (nameDisplay) nameDisplay.textContent = user ? user.name : 'Cafe Manager';

    // 2. Realtime Listeners
    window.dbService.subscribe('tables', () => this.refreshData());
    window.dbService.subscribe('orders', () => this.refreshData());
    window.dbService.subscribe('diningSessions', () => this.refreshData());
    window.dbService.subscribe('kots', () => this.refreshData());
    window.dbService.subscribe('invoices', () => this.refreshData());
    window.dbService.subscribe('products', () => this.refreshData());

    this.switchView('pos');
  }

  refreshData() {
    this.updateNotificationBadges();
    if (this.activeView === 'pos') this.renderPOSView();
    if (this.activeView === 'tables') this.renderTablesView();
    if (this.activeView === 'orders') this.renderOrdersView();
    if (this.activeView === 'kot') this.renderKOTView();
    if (this.activeView === 'settlement') this.renderSettlementView();
    if (this.activeView === 'invoices') this.renderInvoicesView();
    if (this.activeView === 'inventory') this.renderInventoryView();
    if (this.activeView === 'menu-toggle') this.renderMenuToggleView();
  }

  updateNotificationBadges() {
    const orders = window.dbService.getOrders({ status: 'PENDING_MANAGER_APPROVAL' });
    const pendingOrderBadge = document.getElementById('badge-pending-orders');
    if (pendingOrderBadge) {
      pendingOrderBadge.textContent = orders.length;
      pendingOrderBadge.style.display = orders.length > 0 ? 'inline-flex' : 'none';
    }

    // Today's Earnings badge in navbar
    const allInvs = window.dbService.getInvoices();
    const startOfDay = new Date();
    startOfDay.setHours(0, 0, 0, 0);
    const todayInvs = allInvs.filter(inv => (inv.createdAt || 0) >= startOfDay.getTime());
    const todayEarnings = todayInvs.reduce((sum, inv) => sum + (parseFloat(inv.total) || 0), 0);
    const navEarnEl = document.getElementById('mgr-nav-today-earning');
    if (navEarnEl) navEarnEl.textContent = window.formatCurrency(todayEarnings);

    // Pending settlements: only count sessions that have placed orders with a positive balance
    const settleableSessions = Object.values(window.dbService.getData().diningSessions || {})
      .filter(s => s.status === 'WAITING_FOR_SETTLEMENT' || s.status === 'ACTIVE')
      .filter(s => {
        const ords = window.dbService.getOrders({ sessionId: s.sessionId })
          .filter(o => o.status === 'APPROVED' || o.status === 'PREPARING' || o.status === 'READY' || o.status === 'SERVED' || o.status === 'COMPLETED');
        const subtot = ords.reduce((sum, ord) => sum + (ord.subtotal || 0), 0);
        return subtot > 0;
      });
    const pendingSettlementBadge = document.getElementById('badge-pending-settlements');
    if (pendingSettlementBadge) {
      pendingSettlementBadge.textContent = settleableSessions.length;
      pendingSettlementBadge.style.display = settleableSessions.length > 0 ? 'inline-flex' : 'none';
    }

    const products = window.dbService.getProducts();
    const unavailableCount = products.filter(p => !p.isAvailable).length;
    const unavailBadge = document.getElementById('badge-unavailable-count');
    if (unavailBadge) {
      unavailBadge.textContent = unavailableCount;
      unavailBadge.style.display = unavailableCount > 0 ? 'inline-flex' : 'none';
    }
  }

  switchView(viewName) {
    this.activeView = viewName;
    document.querySelectorAll('.sidebar-link').forEach(el => el.classList.remove('active'));
    
    const link = document.getElementById(`side-${viewName}`);
    if (link) link.classList.add('active');

    document.querySelectorAll('.manager-view-panel').forEach(p => p.style.display = 'none');
    const target = document.getElementById(`panel-${viewName}`);
    if (target) target.style.display = 'block';

    this.refreshData();
  }

  // --- POS QUICK ORDERING ---
  renderPOSView() {
    const tables = window.dbService.getTables();
    const tableSelect = document.getElementById('pos-table-select');
    if (tableSelect) {
      tableSelect.innerHTML = `<option value="">🚶 Walk-in / No Table</option>` + 
        tables.map(t => `<option value="${t.tableId}" ${t.tableId === this.selectedTableId ? 'selected' : ''}>${t.tableNumber} (${t.status})</option>`).join('');
    }

    this.renderPOSCatalog();
    this.renderPOSPanel();
  }

  onPOSTableSelect(tableId) {
    this.selectedTableId = tableId;
    this.posCart = [];

    const nameInput = document.getElementById('pos-customer-name');
    const mobileInput = document.getElementById('pos-customer-mobile');

    if (tableId) {
      const table = window.dbService.getTable(tableId);
      if (table && table.currentSessionId) {
        const session = window.dbService.getSession(table.currentSessionId);
        if (session) {
          if (nameInput) nameInput.value = session.customerName || '';
          if (mobileInput) mobileInput.value = session.customerMobile || '';
        }
      } else {
        if (nameInput) nameInput.value = '';
        if (mobileInput) mobileInput.value = '';
      }
    } else {
      if (nameInput) nameInput.value = '';
      if (mobileInput) mobileInput.value = '';
    }

    this.renderPOSCatalog();
    this.renderPOSPanel();
  }

  onPOSCustomerDetailsChange() {
    if (!this.selectedTableId) return;
    const table = window.dbService.getTable(this.selectedTableId);
    if (table && table.currentSessionId) {
      const name = document.getElementById('pos-customer-name')?.value || '';
      const mobile = document.getElementById('pos-customer-mobile')?.value || '';
      if (name || mobile) {
        window.dbService.updateSessionCustomer(table.currentSessionId, name, mobile);
      }
    }
  }

  renderPOSCatalog() {
    const categories = ['ALL', ...window.dbService.getCategories()];
    const catContainer = document.getElementById('pos-category-container');
    if (catContainer) {
      catContainer.innerHTML = categories.map(cat => `
        <button class="category-pill ${this.activeCategory === cat ? 'active' : ''}" onclick="managerApp.filterPOSCategory('${cat}')">
          ${cat}
        </button>
      `).join('');
    }

    const products = window.dbService.getProducts();
    const filtered = this.activeCategory === 'ALL' ? products : products.filter(p => p.category === this.activeCategory);
    const container = document.getElementById('pos-products-grid');
    if (!container) return;

    if (filtered.length === 0) {
      container.innerHTML = `<div class="text-center text-muted" style="grid-column: 1/-1; padding: 3rem;">No food menu items available in catalog. Super Admin can add products in the menu management panel.</div>`;
      return;
    }

    container.innerHTML = filtered.map(prod => {
      const cartItem = this.posCart.find(c => c.productId === prod.productId);
      const qty = cartItem ? cartItem.quantity : 0;

      return `
        <div class="food-card ${!prod.isAvailable ? 'disabled' : ''}">
          <div class="food-card-img-wrapper" onclick="${prod.isAvailable ? `managerApp.updatePOSQty('${prod.productId}', 1)` : ''}" style="cursor: pointer;">
            <img src="${prod.imageUrl}" class="food-card-img" onerror="this.src='https://images.unsplash.com/photo-1546069901-ba9599a7e63c?w=500&auto=format&fit=crop&q=80'">
            <span class="badge badge-info food-card-badge">${prod.category}</span>
            ${!prod.isAvailable ? `<div class="food-card-unavailable-overlay" style="pointer-events: none;">OUT OF STOCK</div>` : ''}
          </div>
          <div class="food-card-body" style="z-index: 10;">
            <div class="flex justify-between items-center" style="margin-bottom: 0.35rem; gap: 0.35rem;">
              <div class="food-card-title" style="flex: 1; overflow: hidden; text-overflow: ellipsis;">${prod.foodName}</div>
              <label onclick="event.stopPropagation();" style="display: inline-flex; align-items: center; gap: 0.3rem; cursor: pointer; padding: 0.2rem 0.5rem; border-radius: var(--radius-full); background: ${prod.isAvailable ? 'rgba(16, 185, 129, 0.15)' : 'rgba(239, 68, 68, 0.2)'}; border: 1px solid ${prod.isAvailable ? 'rgba(16, 185, 129, 0.4)' : 'rgba(239, 68, 68, 0.5)'}; flex-shrink: 0;" title="Check to make Available for QR customers, Uncheck to mark Out of Stock">
                <input type="checkbox" ${prod.isAvailable ? 'checked' : ''} onchange="managerApp.toggleProductAvailability('${prod.productId}')" style="accent-color: #10b981; width: 15px; height: 15px; cursor: pointer;">
                <span style="font-size: 0.725rem; font-weight: 800; color: ${prod.isAvailable ? '#34d399' : '#f87171'};">
                  ${prod.isAvailable ? 'Available' : 'Out of Stock'}
                </span>
              </label>
            </div>
            <div class="food-card-footer">
              <div class="food-card-price">${window.formatCurrency(prod.price)}</div>
              ${!prod.isAvailable ? `
                <span class="text-xs text-danger font-bold">Hidden from Customer</span>
              ` : `
                <div class="qty-control">
                  <button class="qty-btn" onclick="managerApp.updatePOSQty('${prod.productId}', -1)">-</button>
                  <span class="qty-val">${qty}</span>
                  <button class="qty-btn" onclick="managerApp.updatePOSQty('${prod.productId}', 1)">+</button>
                </div>
              `}
            </div>
          </div>
        </div>
      `;
    }).join('');
  }

  filterPOSCategory(category) {
    this.activeCategory = category;
    this.renderPOSCatalog();
  }

  updatePOSQty(productId, delta) {
    const prod = window.dbService.getProducts().find(p => p.productId === productId);
    if (!prod || !prod.isAvailable) return;

    let existing = this.posCart.find(c => c.productId === productId);
    if (existing) {
      existing.quantity += delta;
      if (existing.quantity <= 0) {
        this.posCart = this.posCart.filter(c => c.productId !== productId);
      }
    } else if (delta > 0) {
      this.posCart.push({
        productId: prod.productId,
        foodName: prod.foodName,
        price: prod.price,
        imageUrl: prod.imageUrl,
        quantity: 1
      });
    }

    this.renderPOSCatalog();
    this.renderPOSPanel();
  }

  renderPOSPanel() {
    const container = document.getElementById('pos-cart-items');
    const panelTitle = document.getElementById('pos-panel-title');
    const statusBadge = document.getElementById('pos-table-status-badge');
    const submitKotBtn = document.getElementById('pos-submit-kot-btn');
    const settleBtn = document.getElementById('pos-settle-btn');
    const freeBtn = document.getElementById('pos-free-btn');
    if (!container) return;

    const table = this.selectedTableId ? window.dbService.getTable(this.selectedTableId) : null;
    const session = (table && table.currentSessionId) ? window.dbService.getSession(table.currentSessionId) : null;
    const existingOrders = session ? window.dbService.getOrders({ sessionId: session.sessionId }).filter(o => o.status === 'APPROVED' || o.status === 'COMPLETED') : [];

    if (panelTitle) panelTitle.textContent = table ? `${table.tableNumber} Order & Bill` : "Walk-in Order & Bill";
    if (statusBadge) {
      statusBadge.textContent = table ? table.status : 'Walk-in';
      statusBadge.className = table && table.status === 'AVAILABLE' ? 'badge badge-success' : (table ? 'badge badge-warning' : 'badge badge-info');
    }

    if (submitKotBtn) submitKotBtn.disabled = (this.posCart.length === 0);
    if (settleBtn) settleBtn.disabled = (!session || existingOrders.length === 0);
    if (freeBtn) freeBtn.disabled = !table;

    let html = '';

    // SECTION A: New Draft Items for This Order
    if (this.posCart.length > 0) {
      html += `
        <div style="font-weight: 800; font-size: 0.75rem; text-transform: uppercase; color: var(--accent-primary); letter-spacing: 0.05em; padding: 0.4rem 0; border-bottom: 1px solid var(--border-color);">
          ⚡ New Items to Send to Kitchen KOT:
        </div>
      `;
      html += this.posCart.map(it => `
        <div class="cart-item-row" style="background: rgba(99, 102, 241, 0.08); padding: 0.5rem 0.75rem; border-radius: var(--radius-sm); margin: 0.4rem 0;">
          <div>
            <div class="font-semibold text-sm">${it.foodName}</div>
            <div class="text-xs text-muted">${window.formatCurrency(it.price)} × ${it.quantity}</div>
          </div>
          <div class="flex items-center gap-2">
            <div class="font-bold text-accent">${window.formatCurrency(it.price * it.quantity)}</div>
            <button class="btn btn-danger btn-sm" onclick="managerApp.updatePOSQty('${it.productId}', -${it.quantity})" style="padding: 0.15rem 0.4rem; font-size: 0.7rem;">✕</button>
          </div>
        </div>
      `).join('');
    }

    // SECTION B: Previously Punched Active Table Items (with Change/Replace Dish option)
    let runningItems = [];
    existingOrders.forEach(o => {
      o.items.forEach(it => {
        let ex = runningItems.find(x => x.foodName === it.foodName && x.price === it.price);
        if (ex) {
          ex.quantity += it.quantity;
          ex.subtotal += (it.price * it.quantity);
        } else {
          runningItems.push({ foodName: it.foodName, price: it.price, quantity: it.quantity, subtotal: it.price * it.quantity, orderId: o.orderId });
        }
      });
    });

    if (runningItems.length > 0) {
      const activeOrderId = existingOrders[0]?.orderId;
      html += `
        <div style="display: flex; justify-content: space-between; align-items: center; padding: 0.5rem 0 0.25rem 0; border-bottom: 1px solid var(--border-color); margin-top: 0.75rem;">
          <span style="font-weight: 800; font-size: 0.75rem; text-transform: uppercase; color: #34d399; letter-spacing: 0.05em;">
            ✅ Already Sent to Kitchen (Running Bill):
          </span>
          ${activeOrderId ? `
            <button class="btn btn-warning btn-sm" onclick="managerApp.openChangeOrderModal('${activeOrderId}')" style="padding: 0.2rem 0.5rem; font-size: 0.7rem; font-weight: 700;">
              ✏️ Change / Replace Dishes
            </button>
          ` : ''}
        </div>
      `;
      html += runningItems.map(it => `
        <div class="cart-item-row" style="padding: 0.4rem 0; border-bottom: 1px dashed var(--border-color); opacity: 0.85;">
          <div>
            <div class="font-bold text-sm">${it.foodName}</div>
            <div class="text-xs text-muted">${window.formatCurrency(it.price)} × ${it.quantity}</div>
          </div>
          <div class="flex items-center gap-2">
            <div class="font-extrabold text-success">${window.formatCurrency(it.subtotal)}</div>
            ${it.orderId ? `
              <button class="btn btn-secondary btn-sm" onclick="managerApp.openChangeOrderModal('${it.orderId}')" title="Change or replace this dish" style="padding: 0.15rem 0.4rem; font-size: 0.68rem;">
                ✏️
              </button>
            ` : ''}
          </div>
        </div>
      `).join('');
    }

    if (this.posCart.length === 0 && runningItems.length === 0) {
      if (!this.selectedTableId) {
        html = `
          <div class="text-center text-muted" style="padding: 2.5rem 1rem;">
            <div style="font-size: 2rem; margin-bottom: 0.5rem;">🚶</div>
            <div class="font-semibold text-sm">Walk-in / No Table Selected</div>
            <div class="text-xs text-secondary" style="margin-top: 0.25rem;">Click '+' on food cards to build a walk-in order, or choose a table above.</div>
          </div>
        `;
      } else {
        html = `
          <div class="text-center text-muted" style="padding: 2.5rem 1rem;">
            <div style="font-size: 2rem; margin-bottom: 0.5rem;">🛒</div>
            <div class="font-semibold text-sm">Cart is empty for ${table ? table.tableNumber : 'Table'}</div>
            <div class="text-xs text-secondary" style="margin-top: 0.25rem;">Click '+' on food cards to select items for this order.</div>
          </div>
        `;
      }
    }

    container.innerHTML = html;

    // Calculate Total (Draft Items + Active Running Items)
    const draftSubtotal = this.posCart.reduce((sum, item) => sum + (item.price * item.quantity), 0);
    const runningSubtotal = runningItems.reduce((sum, item) => sum + item.subtotal, 0);
    const subtotal = draftSubtotal + runningSubtotal;

    const business = window.dbService.getBusinessProfile();
    const gst = Math.round((subtotal * (business.gstPercentage / 100)) * 100) / 100;
    const total = Math.round((subtotal + gst) * 100) / 100;

    const subEl = document.getElementById('pos-subtotal'); if (subEl) subEl.textContent = window.formatCurrency(subtotal);
    const gstEl = document.getElementById('pos-gst'); if (gstEl) gstEl.textContent = window.formatCurrency(gst);
    const totEl = document.getElementById('pos-total'); if (totEl) totEl.textContent = window.formatCurrency(total);
  }

  submitFullPOSCheckout() {
    const table = this.selectedTableId ? window.dbService.getTable(this.selectedTableId) : null;
    const sessionExists = table && table.currentSessionId;

    if (this.posCart.length === 0 && !sessionExists) {
      window.showToast("Please select items using '+' buttons on menu cards first!", "warning");
      return;
    }

    const nameInput = document.getElementById('pos-customer-name')?.value || '';
    const mobileInput = document.getElementById('pos-customer-mobile')?.value || '';
    const paymentMode = document.getElementById('pos-payment-mode')?.value || 'Cash';

    try {
      let session = null;

      if (!table) {
        // Walk-in / Takeaway order without assigning a table
        session = window.dbService.createDiningSession(null, nameInput, mobileInput);
      } else if (table.status === 'AVAILABLE') {
        session = window.dbService.createDiningSession(this.selectedTableId, nameInput, mobileInput);
      } else {
        session = window.dbService.getSession(table.currentSessionId);
        if (session && (nameInput || mobileInput)) {
          window.dbService.updateSessionCustomer(session.sessionId, nameInput, mobileInput);
          session = window.dbService.getSession(table.currentSessionId);
        }
      }

      let newKotId = null;

      // 1. Create order & approve to KOT if draft items exist
      if (this.posCart.length > 0) {
        const order = window.dbService.createOrder(session.sessionId, this.posCart);
        const approved = window.dbService.approveOrder(order.orderId, "POS Manager");
        newKotId = approved.kotId;
      }

      // 2. Collect session KOT IDs for printing
      const kots = window.dbService.getKOTs({ sessionId: session.sessionId });
      const sessionKotIds = kots.map(k => k.kotId);
      if (newKotId && !sessionKotIds.includes(newKotId)) {
        sessionKotIds.push(newKotId);
      }

      // 3. Confirm Settlement & Generate Invoice
      const invoice = window.dbService.confirmSettlement(session.sessionId, paymentMode, 0, "Cafe Manager");

      window.showToast(`⚡ Order, KOT & Final Invoice #${invoice.billDisplayNumber || invoice.invoiceId} completed for ${session.customerName} (${session.tableNumber})!`, "success", 4000);

      // 4. Print BOTH KOT Tickets and Final Invoice Thermal Bill
      if (sessionKotIds.length > 0) {
        this.printCombinedKOTAndInvoice(sessionKotIds, invoice.invoiceId);
      } else {
        this.printFinalInvoice(invoice.invoiceId);
      }

      // 5. Clear draft (and walk-in guest inputs)
      this.posCart = [];
      if (!table) {
        const nameEl = document.getElementById('pos-customer-name'); if (nameEl) nameEl.value = '';
        const mobileEl = document.getElementById('pos-customer-mobile'); if (mobileEl) mobileEl.value = '';
      }
      this.refreshData();
    } catch(err) {
      window.showToast(err.message, "danger");
    }
  }

  submitPOSOrderOnly() {
    if (this.posCart.length === 0) {
      window.showToast("Please select items using '+' buttons on menu cards first!", "warning");
      return;
    }

    const nameInput = document.getElementById('pos-customer-name')?.value || '';
    const mobileInput = document.getElementById('pos-customer-mobile')?.value || '';

    try {
      const table = this.selectedTableId ? window.dbService.getTable(this.selectedTableId) : null;
      let session = null;

      if (!table) {
        // Walk-in / Takeaway KOT without assigning a table
        session = window.dbService.createDiningSession(null, nameInput, mobileInput);
      } else if (table.status === 'AVAILABLE') {
        session = window.dbService.createDiningSession(this.selectedTableId, nameInput, mobileInput);
      } else {
        session = window.dbService.getSession(table.currentSessionId);
        if (session && (nameInput || mobileInput)) {
          window.dbService.updateSessionCustomer(session.sessionId, nameInput, mobileInput);
          session = window.dbService.getSession(table.currentSessionId);
        }
      }

      const order = window.dbService.createOrder(session.sessionId, this.posCart);
      const approved = window.dbService.approveOrder(order.orderId, "POS Manager");

      const statusNote = table ? 'Table remains occupied.' : 'No table assigned.';
      window.showToast(`👨‍🍳 Kitchen KOT dispatched for ${session.customerName} (${session.tableNumber})! ${statusNote}`, "success", 3500);

      this.posCart = [];
      if (!table) {
        const nameEl = document.getElementById('pos-customer-name'); if (nameEl) nameEl.value = '';
        const mobileEl = document.getElementById('pos-customer-mobile'); if (mobileEl) mobileEl.value = '';
      }

      // Auto open KOT print ticket modal for kitchen print
      if (approved.kotId) {
        this.printKOT(approved.kotId);
      }

      this.refreshData();
    } catch(err) {
      window.showToast(err.message, "danger");
    }
  }

  freeSelectedTable() {
    if (!this.selectedTableId) {
      window.showToast("Please select a table first!", "warning");
      return;
    }
    this.freeTablePrompt(this.selectedTableId);
  }

  freeTablePrompt(tableId) {
    const table = window.dbService.getTable(tableId);
    if (!table) return;

    // Check if there is an active session on this table
    const session = table.currentSessionId
      ? window.dbService.getSession(table.currentSessionId)
      : null;

    let confirmMessage;
    if (session && (session.status === 'ACTIVE' || session.status === 'WAITING_FOR_SETTLEMENT')) {
      const guestName = session.customerName || 'Walk-in Guest';
      const guestMobile = session.customerMobile && !session.customerMobile.startsWith('99999')
        ? ` (${session.customerMobile})`
        : '';
      confirmMessage =
        `⚠️ FORCE FREE: ${table.tableNumber}\n\n` +
        `A customer is currently active on this table:\n` +
        `  👤 ${guestName}${guestMobile}\n\n` +
        `The customer will be immediately logged out and any pending KOTs will be cancelled.\n\n` +
        `Are you sure you want to force-free this table?`;
    } else {
      confirmMessage = `Are you sure you want to vacate & free ${table.tableNumber}?`;
    }

    if (!confirm(confirmMessage)) return;

    if (session && (session.status === 'ACTIVE' || session.status === 'WAITING_FOR_SETTLEMENT')) {
      // Force-free: marks session FORCE_FREED, cancels open KOTs
      window.dbService.forceFreeTables(tableId);
      window.showToast(`${table.tableNumber} force-freed — customer has been logged out.`, 'warning', 5000);
    } else {
      // No live session, just reset table status
      window.dbService.freeTable(tableId);
      window.showToast(`${table.tableNumber} is now Available!`, 'success');
    }

    if (this.selectedTableId === tableId) this.posCart = [];
    this.refreshData();
  }

  openCurrentTableSettlement() {
    if (!this.selectedTableId) {
      window.showToast("Please select a table first!", "warning");
      return;
    }
    const table = window.dbService.getTable(this.selectedTableId);
    if (!table || !table.currentSessionId) {
      window.showToast("No active session found for this table!", "warning");
      return;
    }
    this.openSettlementModal(table.currentSessionId);
  }

  // --- VISUAL TABLE MANAGEMENT ---
  renderTablesView() {
    const tables = window.dbService.getTables();
    const container = document.getElementById('tables-grid-container');
    if (!container) return;

    const counts = {
      total: tables.length,
      available: tables.filter(t => t.status === 'AVAILABLE').length,
      occupied: tables.filter(t => t.status === 'OCCUPIED').length,
      waiting: tables.filter(t => t.status === 'WAITING_FOR_SETTLEMENT').length
    };

    const totTbl = document.getElementById('kpi-total-tables'); if (totTbl) totTbl.textContent = counts.total;
    const availTbl = document.getElementById('kpi-avail-tables'); if (availTbl) availTbl.textContent = counts.available;
    const occTbl = document.getElementById('kpi-occ-tables'); if (occTbl) occTbl.textContent = counts.occupied;
    const waitTbl = document.getElementById('kpi-wait-tables'); if (waitTbl) waitTbl.textContent = counts.waiting;

    container.innerHTML = tables.map(t => {
      let statusClass = 'available';
      let badge = '<span class="badge badge-success">Available</span>';
      if (t.status === 'OCCUPIED') { statusClass = 'occupied'; badge = '<span class="badge badge-danger">Occupied</span>'; }
      if (t.status === 'WAITING_FOR_SETTLEMENT') { statusClass = 'waiting'; badge = '<span class="badge badge-warning">Settlement Requested</span>'; }

      let walkinBtn = t.status === 'AVAILABLE' 
        ? `<button class="btn btn-primary btn-sm" onclick="managerApp.openWalkinBookModal('${t.tableId}')">🛎️ Book Walk-in</button>`
        : `<button class="btn btn-danger btn-sm" onclick="managerApp.freeTablePrompt('${t.tableId}')">🔓 Force Free</button>`;

      return `
        <div class="table-card ${statusClass}">
          <div class="table-number">${t.tableNumber}</div>
          ${badge}
          <div class="flex gap-2" style="margin-top: 0.5rem; flex-wrap: wrap; justify-content: center;">
            ${walkinBtn}
            <button class="btn btn-secondary btn-sm" onclick="managerApp.showTableQRModal('${t.tableId}')">📱 QR Code</button>
            <button class="btn btn-danger btn-sm" onclick="managerApp.deleteTable('${t.tableId}')">🗑️</button>
          </div>
        </div>
      `;
    }).join('');
  }

  openWalkinBookModal(tableId) {
    const table = window.dbService.getTable(tableId);
    if (!table) return;

    document.getElementById('walkin-table-id').value = tableId;
    document.getElementById('walkin-table-name').value = table.tableNumber;
    document.getElementById('walkin-guest-name').value = '';
    document.getElementById('walkin-guest-mobile').value = '';

    const modal = document.getElementById('walkin-book-modal');
    if (modal) modal.classList.add('active');
  }

  confirmWalkinBooking() {
    const tableId = document.getElementById('walkin-table-id').value;
    const name = document.getElementById('walkin-guest-name').value;
    const mobile = document.getElementById('walkin-guest-mobile').value;

    if (!name || !name.trim()) {
      window.showToast("Please enter customer name!", "warning");
      return;
    }

    if (!mobile || mobile.trim().length < 10) {
      window.showToast("Please enter a valid 10-digit mobile number!", "warning");
      return;
    }

    try {
      const session = window.dbService.createDiningSession(tableId, name, mobile);
      document.getElementById('walkin-book-modal').classList.remove('active');
      window.showToast(`✅ Table booked for ${session.customerName} (${session.tableNumber})!`, "success");

      // Switch to POS view with this table pre-selected
      this.selectedTableId = tableId;
      this.switchView('pos');
    } catch(err) {
      window.showToast(err.message, "danger");
    }
  }

  showAddTableModal() {
    const name = prompt("Enter new Table Name/Number (e.g. Table 09):");
    if (name && name.trim()) {
      window.dbService.addTable(name.trim());
      window.showToast("New table added!", "success");
      this.renderTablesView();
    }
  }

  deleteTable(tableId) {
    if (!confirm("Are you sure you want to remove this table?")) return;
    try {
      window.dbService.deleteTable(tableId);
      window.showToast("Table deleted", "info");
      this.renderTablesView();
    } catch(err) {
      window.showToast(err.message, "danger");
    }
  }

  showTableQRModal(tableId) {
    const table = window.dbService.getTable(tableId);
    if (!table) return;

    const qrUrl = `${window.location.origin}/customer.html?table=${table.tableId}`;
    
    const nameEl = document.getElementById('qr-modal-table-name'); if (nameEl) nameEl.textContent = table.tableNumber;
    const urlEl = document.getElementById('qr-modal-url'); if (urlEl) urlEl.textContent = qrUrl;

    const container = document.getElementById('qr-canvas-container');
    if (container) {
      container.innerHTML = '';
      new QRCode(container, {
        text: qrUrl,
        width: 200,
        height: 200,
        colorDark: "#0f172a",
        colorLight: "#ffffff",
        correctLevel: QRCode.CorrectLevel.H
      });
    }

    const modal = document.getElementById('qr-modal'); if (modal) modal.classList.add('active');
  }

  // --- KITCHEN ORDER APPROVAL QUEUE ---
  renderOrdersView() {
    const pendingOrders = window.dbService.getOrders({ status: 'PENDING_MANAGER_APPROVAL' });
    const container = document.getElementById('pending-orders-container');
    if (!container) return;

    if (pendingOrders.length === 0) {
      container.innerHTML = `<div class="text-center text-muted" style="padding: 3rem;">No pending order approval requests.</div>`;
      return;
    }

    container.innerHTML = pendingOrders.map(ord => `
      <div class="glass-card" style="padding: 1.25rem; margin-bottom: 1rem;">
        <div class="flex justify-between items-center" style="border-bottom: 1px solid var(--border-color); padding-bottom: 0.5rem; margin-bottom: 0.75rem;">
          <div>
            <span class="font-bold text-lg">${ord.tableNumber}</span>
            <span class="text-sm text-secondary" style="margin-left: 0.5rem;">Guest: ${ord.customerName}</span>
          </div>
          <span class="text-xs text-muted">${window.formatDateTime(ord.createdAt)}</span>
        </div>

        <div style="display: flex; flex-direction: column; gap: 0.35rem; margin-bottom: 1rem;">
          ${ord.items.map(it => `
            <div class="flex justify-between text-sm">
              <span>${it.quantity} × ${it.foodName}</span>
              <span class="font-semibold">${window.formatCurrency(it.subtotal)}</span>
            </div>
          `).join('')}
        </div>

        <div class="flex justify-between items-center" style="border-top: 1px solid var(--border-color); padding-top: 0.75rem;">
          <div class="font-bold">Total: <span class="text-accent">${window.formatCurrency(ord.total)}</span></div>
          <div class="flex gap-2">
            <button class="btn btn-warning btn-sm" onclick="managerApp.openChangeOrderModal('${ord.orderId}')" title="Change or replace dishes before approving">✏️ Change Dishes</button>
            <button class="btn btn-danger btn-sm" onclick="managerApp.rejectOrder('${ord.orderId}')">Reject</button>
            <button class="btn btn-success btn-sm" onclick="managerApp.approveOrder('${ord.orderId}')">Approve & Send to Kitchen</button>
          </div>
        </div>
      </div>
    `).join('');
  }

  approveOrder(orderId) {
    try {
      const approved = window.dbService.approveOrder(orderId, "Cafe Manager");
      window.showToast(`Order #${approved.orderId.substring(4, 9)} approved & KOT generated!`, "success");
      if (approved.kotId) {
        this.printKOT(approved.kotId);
      }
      this.refreshData();
    } catch(err) {
      window.showToast(err.message, "danger");
    }
  }

  rejectOrder(orderId) {
    const reason = prompt("Enter rejection reason (optional):", "Item out of stock");
    if (reason !== null) {
      window.dbService.rejectOrder(orderId, reason, "Cafe Manager");
      window.showToast("Order rejected.", "info");
      this.refreshData();
    }
  }

  // --- KITCHEN ORDER TICKETS (TWO-COLUMN: IN-PROGRESS VS COMPLETED) ---
  renderKOTView() {
    const kots = Object.values(window.dbService.getData().kots || {}).sort((a,b) => b.createdAt - a.createdAt);

    const inProgressKOTs = kots.filter(k => k.status !== 'COMPLETED' && k.status !== 'CANCELLED');
    const completedKOTs = kots.filter(k => k.status === 'COMPLETED');

    const inProgBadge = document.getElementById('kot-inprogress-count'); if (inProgBadge) inProgBadge.textContent = inProgressKOTs.length;
    const compBadge = document.getElementById('kot-completed-count'); if (compBadge) compBadge.textContent = completedKOTs.length;

    // 1. Render In-Progress KOTs Column
    const inProgContainer = document.getElementById('kot-inprogress-container');
    if (inProgContainer) {
      if (inProgressKOTs.length === 0) {
        inProgContainer.innerHTML = `<div class="text-center text-muted text-sm" style="padding: 2rem;">No in-progress kitchen tickets.</div>`;
      } else {
        inProgContainer.innerHTML = inProgressKOTs.map(kot => {
          let statusBadge = '<span class="badge badge-warning">Sent to Kitchen</span>';
          if (kot.status === 'PREPARING') statusBadge = '<span class="badge badge-warning">Cooking...</span>';
          if (kot.status === 'READY') statusBadge = '<span class="badge badge-success">Food Ready</span>';
          const kotLabel = kot.kotDisplayNumber || ('#' + kot.kotId.substring(4, 9).toUpperCase());

          return `
            <div class="glass-card" style="padding: 1rem; margin-bottom: 0.875rem;">
              <div class="flex justify-between items-center" style="border-bottom: 1px dashed var(--border-color); padding-bottom: 0.5rem; margin-bottom: 0.5rem;">
                <div>
                  <span class="font-bold text-base">${kot.tableNumber}</span>
                  <span class="text-xs text-muted" style="margin-left: 0.5rem;">${kotLabel}</span>
                </div>
                ${statusBadge}
              </div>

              <div style="display: flex; flex-direction: column; gap: 0.25rem; margin-bottom: 0.75rem;">
                ${kot.items.map(it => `
                  <div class="flex justify-between text-sm font-semibold">
                    <span>${it.quantity} × ${it.foodName}</span>
                  </div>
                `).join('')}
              </div>

              <div class="flex justify-between items-center" style="border-top: 1px solid var(--border-color); padding-top: 0.5rem; flex-wrap: wrap; gap: 0.5rem;">
                <div class="flex gap-1">
                  <button class="btn btn-secondary btn-sm" onclick="managerApp.printKOT('${kot.kotId}')">🖨️ ${kotLabel}</button>
                  <button class="btn btn-warning btn-sm" onclick="managerApp.openChangeOrderModal('${kot.kotId}')" title="Customer requested to change or replace dishes">✏️ Change</button>
                  <button class="btn btn-danger btn-sm" onclick="managerApp.cancelKOTPrompt('${kot.kotId}', '${(kot.kotDisplayNumber || kot.kotId).replace(/'/g, "\\'")}', '${(kot.tableNumber || '').replace(/'/g, "\\'")}')" title="Cancel this Kitchen Ticket">✕ Cancel</button>
                </div>
                <div class="flex gap-1">
                  ${kot.status === 'SENT_TO_KITCHEN' ? `<button class="btn btn-warning btn-sm" onclick="managerApp.updateKOTStatus('${kot.kotId}', 'PREPARING')">Preparing</button>` : ''}
                  ${kot.status === 'PREPARING' ? `<button class="btn btn-success btn-sm" onclick="managerApp.updateKOTStatus('${kot.kotId}', 'READY')">Ready</button>` : ''}
                  <button class="btn btn-primary btn-sm" onclick="managerApp.updateKOTStatus('${kot.kotId}', 'COMPLETED')">Complete</button>
                </div>
              </div>
            </div>
          `;
        }).join('');
      }
    }

    // 2. Render Completed KOTs Column
    const compContainer = document.getElementById('kot-completed-container');
    if (compContainer) {
      if (completedKOTs.length === 0) {
        compContainer.innerHTML = `<div class="text-center text-muted text-sm" style="padding: 2rem;">No completed tickets yet.</div>`;
      } else {
        compContainer.innerHTML = completedKOTs.map(kot => {
          const kotLabel = kot.kotDisplayNumber || ('#' + kot.kotId.substring(4, 9).toUpperCase());
          return `
            <div class="glass-card" style="padding: 1rem; margin-bottom: 0.875rem; opacity: 0.85;">
              <div class="flex justify-between items-center" style="border-bottom: 1px dashed var(--border-color); padding-bottom: 0.5rem; margin-bottom: 0.5rem;">
                <div>
                  <span class="font-bold text-base">${kot.tableNumber}</span>
                  <span class="text-xs text-muted" style="margin-left: 0.5rem;">${kotLabel}</span>
                </div>
                <span class="badge badge-success">COMPLETED</span>
              </div>

              <div style="display: flex; flex-direction: column; gap: 0.25rem; margin-bottom: 0.5rem;">
                ${kot.items.map(it => `
                  <div class="flex justify-between text-xs text-secondary">
                    <span>${it.quantity} × ${it.foodName}</span>
                  </div>
                `).join('')}
              </div>

              <div class="flex justify-between items-center text-xs text-muted">
                <span>Time: ${window.formatDateTime(kot.completedAt || kot.createdAt)}</span>
                <button class="btn btn-secondary btn-sm" onclick="managerApp.printKOT('${kot.kotId}')">🖨️ ${kotLabel}</button>
              </div>
            </div>
          `;
        }).join('');
      }
    }
  }

  cancelKOTPrompt(kotId, kotLabel = 'KOT', tableNumber = '') {
    const confirmCancel = confirm(
      `⚠️ CANCEL KITCHEN TICKET: ${kotLabel}${tableNumber ? ` (${tableNumber})` : ''}\n\n` +
      `• This will cancel the kitchen ticket immediately.\n` +
      `• The items on this ticket will be removed from the table's running bill.\n` +
      `• Any deducted inventory will be automatically restored.\n\n` +
      `Proceed with cancelling this KOT?`
    );

    if (!confirmCancel) return;

    const reason = prompt("Enter reason for cancelling this KOT (optional):", "Customer changed mind / Order cancelled");
    if (reason === null) return; // user pressed cancel on prompt

    const activeManager = window.authService?.getCurrentUser()?.name || 'Cafe Manager';

    try {
      window.dbService.cancelKOT(kotId, (reason.trim() || 'Cancelled by manager'), activeManager);
      window.showToast(`🚫 Kitchen ticket ${kotLabel} cancelled. Running bill and inventory updated.`, "warning", 5000);
      this.refreshData();
    } catch(err) {
      window.showToast("Failed to cancel KOT: " + err.message, "danger");
    }
  }

  updateKOTStatus(kotId, status) {
    window.dbService.updateKOTStatus(kotId, status);
    window.showToast(`KOT status updated to ${status}`, "info");
    this.refreshData();
  }

  printKOT(kotId) {
    const kot = (window.dbService.getData().kots || {})[kotId];
    if (!kot) return;

    const modal = document.getElementById('kot-print-modal');
    const container = document.getElementById('kot-print-area');

    if (container) {
      const kotLabel = kot.kotDisplayNumber || kot.kotId;
      const business = window.dbService.getBusinessProfile();
      container.innerHTML = `
        <div class="receipt-paper printable-area">
          <div class="receipt-header">
            ${business.logo ? `<div class="receipt-logo-wrapper"><img src="${business.logo}" class="receipt-logo" onerror="this.style.display='none'"></div>` : ''}
            <div class="receipt-title">KITCHEN ORDER TICKET</div>
            <div style="font-weight: 800; font-size: 1.1rem; margin-top: 4px;">${kot.tableNumber}</div>
            <div style="font-weight: 900; font-size: 0.9rem; color: #1e293b; margin-top: 2px;">${kotLabel}</div>
            <div class="receipt-subtext">Guest: ${kot.customerName} | Time: ${window.formatDateTime(kot.createdAt)}</div>
          </div>

          <div class="receipt-divider"></div>

          <table class="receipt-table">
            <thead>
              <tr>
                <th style="text-align: left; width: 75%;">ITEM NAME</th>
                <th style="text-align: center; width: 25%;">QTY</th>
              </tr>
            </thead>
            <tbody>
              ${kot.items.map(it => `
                <tr>
                  <td style="text-align: left; font-weight: 700; font-size: 14px;">${it.foodName}</td>
                  <td style="text-align: center; font-weight: 800; font-size: 16px;">${it.quantity}</td>
                </tr>
              `).join('')}
            </tbody>
          </table>

          <div class="receipt-divider"></div>
          <div class="receipt-footer" style="font-weight: 800; font-size: 12px;">*** SENT TO KITCHEN ***</div>
        </div>
      `;
    }

    if (modal) modal.classList.add('active');
  }

  // --- FINAL SETTLEMENT & INVOICING ---
  renderSettlementView() {
    const rawSessions = Object.values(window.dbService.getData().diningSessions || {})
      .filter(s => s.status === 'WAITING_FOR_SETTLEMENT' || s.status === 'ACTIVE');

    // ONLY show sessions that have placed orders with an active balance > 0
    const sessions = rawSessions.filter(sess => {
      const orders = window.dbService.getOrders({ sessionId: sess.sessionId })
        .filter(o => o.status === 'APPROVED' || o.status === 'PREPARING' || o.status === 'READY' || o.status === 'SERVED' || o.status === 'COMPLETED');
      const subtotal = orders.reduce((sum, ord) => sum + (ord.subtotal || 0), 0);
      return subtotal > 0;
    });

    const container = document.getElementById('settlements-container');
    if (!container) return;

    if (sessions.length === 0) {
      container.innerHTML = `
        <div class="glass-card text-center text-muted" style="padding: 3rem;">
          <div style="font-size: 2.5rem; margin-bottom: 0.5rem;">💳</div>
          <h3 class="font-bold text-lg" style="margin-bottom: 0.25rem;">No Active Settlements Pending</h3>
          <p class="text-xs text-secondary">Only tables with placed orders and an active balance appear here for settlement.</p>
        </div>
      `;
      return;
    }

    container.innerHTML = sessions.map(sess => {
      const orders = window.dbService.getOrders({ sessionId: sess.sessionId })
        .filter(o => o.status === 'APPROVED' || o.status === 'PREPARING' || o.status === 'READY' || o.status === 'SERVED' || o.status === 'COMPLETED');
      const subtotal = orders.reduce((sum, ord) => sum + ord.subtotal, 0);
      const business = window.dbService.getBusinessProfile();
      const gst = Math.round((subtotal * (business.gstPercentage / 100)) * 100) / 100;
      const total = Math.round((subtotal + gst) * 100) / 100;
      const isWaiting = sess.status === 'WAITING_FOR_SETTLEMENT';

      return `
        <div class="glass-card" style="padding: 1.25rem; margin-bottom: 1rem;">
          <div class="flex justify-between items-center" style="border-bottom: 1px solid var(--border-color); padding-bottom: 0.5rem; margin-bottom: 0.75rem;">
            <div>
              <span class="font-bold text-lg">${sess.tableNumber}</span>
              <span class="text-sm text-secondary" style="margin-left: 0.5rem;">${sess.customerName} (${sess.customerMobile})</span>
            </div>
            <span class="badge ${isWaiting ? 'badge-warning' : 'badge-info'}">
              ${isWaiting ? '⏳ Bill Requested' : 'Active Dining (Orders Placed)'}
            </span>
          </div>

          <div class="flex justify-between items-center" style="flex-wrap: wrap; gap: 0.75rem;">
            <div>
              <div class="text-xs text-muted">Billable Orders Total</div>
              <div class="font-bold text-accent text-lg">${window.formatCurrency(total)}</div>
            </div>
            <div class="flex items-center gap-2" style="flex-wrap: wrap;">
              <button class="btn btn-danger btn-sm" onclick="managerApp.cancelPendingSettlement('${sess.sessionId}', '${sess.tableNumber}')" title="Cancel or Reject Settlement Request">
                ✕ Cancel Settlement
              </button>
              <button class="btn btn-secondary btn-sm" onclick="managerApp.printPreSettlementBill('${sess.sessionId}')">
                🖨️ Print Bill
              </button>
              <button class="btn btn-success btn-sm" onclick="managerApp.openSettlementModal('${sess.sessionId}')">
                💳 Confirm Final Settlement
              </button>
            </div>
          </div>
        </div>
      `;
    }).join('');

    // Also render Section B: Today's Settled Bills with direct Cancel Settlement option
    const settledContainer = document.getElementById('settled-invoices-summary-container');
    if (settledContainer) {
      const startOfDay = new Date();
      startOfDay.setHours(0, 0, 0, 0);
      const todayInvoices = window.dbService.getInvoices().filter(inv => (inv.createdAt || 0) >= startOfDay.getTime());

      if (todayInvoices.length === 0) {
        settledContainer.innerHTML = `
          <div class="glass-card text-center text-muted" style="padding: 1.5rem;">
            <p class="text-xs text-secondary">No completed settlements yet today.</p>
          </div>
        `;
      } else {
        settledContainer.innerHTML = `
          <div class="glass-card" style="padding: 0.75rem;">
            <table class="w-full text-center data-table" style="border-collapse: collapse;">
              <thead>
                <tr style="border-bottom: 1px solid var(--border-color); color: var(--text-secondary); font-size: 0.8rem;">
                  <th style="padding: 0.5rem;">Bill #</th>
                  <th>Time</th>
                  <th>Guest / Mobile</th>
                  <th>Table</th>
                  <th>Grand Total</th>
                  <th>Mode</th>
                  <th style="min-width: 200px;">Actions</th>
                </tr>
              </thead>
              <tbody>
                ${todayInvoices.map(inv => `
                  <tr style="border-bottom: 1px solid var(--border-color); font-size: 0.85rem;">
                    <td class="font-bold" style="padding: 0.6rem;">${inv.billDisplayNumber || inv.invoiceId}</td>
                    <td>${window.formatDateTime(inv.createdAt)}</td>
                    <td>${inv.customerName} (${inv.customerMobile})</td>
                    <td><span class="badge badge-info">${inv.tableNumber}</span></td>
                    <td class="font-bold text-accent">${window.formatCurrency(inv.total)}</td>
                    <td>${inv.paymentMode}</td>
                    <td>
                      <div class="flex gap-1 justify-center items-center">
                        <button class="btn btn-secondary btn-sm" onclick="managerApp.printFinalInvoice('${inv.invoiceId}')" title="Reprint Bill">
                          🖨️ Bill
                        </button>
                        <button class="btn btn-danger btn-sm" onclick="managerApp.cancelFinalSettlement('${inv.invoiceId}', '${(inv.billDisplayNumber || inv.invoiceId).replace(/'/g, "\\'")}', '${(inv.tableNumber || '').replace(/'/g, "\\'")}')" title="Cancel Settlement">
                          ✕ Cancel Settlement
                        </button>
                      </div>
                    </td>
                  </tr>
                `).join('')}
              </tbody>
            </table>
          </div>
        `;
      }
    }
  }

  openSettlementModal(sessionId) {
    const session = window.dbService.getSession(sessionId);
    if (!session) return;

    const orders = window.dbService.getOrders({ sessionId }).filter(o => o.status === 'APPROVED' || o.status === 'COMPLETED');
    const business = window.dbService.getBusinessProfile();

    let subtotal = 0;
    orders.forEach(o => subtotal += o.subtotal);

    // GUARD: Block settlement if there is no balance to collect
    if (subtotal <= 0) {
      window.showToast('⚠️ Cannot settle: No approved orders with a positive balance found for this session.', 'warning', 5000);
      return;
    }

    const gst = Math.round((subtotal * (business.gstPercentage / 100)) * 100) / 100;

    const sessIdInput = document.getElementById('settle-session-id'); if (sessIdInput) sessIdInput.value = sessionId;
    const tblNameEl = document.getElementById('settle-table-name'); if (tblNameEl) tblNameEl.textContent = session.tableNumber;
    
    const custNameInput = document.getElementById('settle-customer-name-input'); if (custNameInput) custNameInput.value = session.customerName || '';
    const custMobileInput = document.getElementById('settle-customer-mobile-input'); if (custMobileInput) custMobileInput.value = session.customerMobile || '';

    const subEl = document.getElementById('settle-subtotal'); if (subEl) subEl.textContent = window.formatCurrency(subtotal);
    const gstEl = document.getElementById('settle-gst'); if (gstEl) gstEl.textContent = window.formatCurrency(gst);
    const discInput = document.getElementById('settle-discount-input'); if (discInput) discInput.value = 0;
    
    this.recalculateSettlementTotal();

    const modal = document.getElementById('settlement-modal'); if (modal) modal.classList.add('active');
  }

  cancelPendingSettlement(sessionId, tableNumber = 'Table') {
    const session = window.dbService.getSession(sessionId);
    if (!session) { window.showToast('Session not found', 'danger'); return; }

    const confirmMsg =
      `⚠️ CANCEL FINAL SETTLEMENT COMPLETELY\n\n` +
      `Are you sure you want to completely cancel the settlement for ${tableNumber} (${session.customerName})?\n\n` +
      `This will:\n` +
      `• Cancel the entire settlement and all pending orders/KOTs for this session\n` +
      `• Completely close this dining session\n` +
      `• Release ${tableNumber} back to AVAILABLE for new guests\n\n` +
      `Do you want to completely cancel this settlement?`;

    if (!confirm(confirmMsg)) return;

    const reason = prompt('Enter cancellation reason:', 'Cancelled by manager');
    if (reason === null) return; // User cancelled prompt

    try {
      const activeManager = window.authService?.getCurrentUser()?.name || 'Cafe Manager';
      window.dbService.cancelEntireSettlementSession(sessionId, reason.trim() || 'Settlement cancelled by manager', activeManager);
      window.showToast(`✅ Final settlement completely cancelled for ${tableNumber}. Table is now Available!`, 'success', 5000);
      
      const settleModal = document.getElementById('settlement-modal');
      if (settleModal) settleModal.classList.remove('active');

      this.refreshData();
    } catch(err) {
      window.showToast(err.message, 'danger');
    }
  }

  rejectSettlementRequest(sessionId) {
    this.cancelPendingSettlement(sessionId);
  }

  recalculateSettlementTotal() {
    const sessIdInput = document.getElementById('settle-session-id');
    if (!sessIdInput) return;
    const sessionId = sessIdInput.value;
    const orders = window.dbService.getOrders({ sessionId }).filter(o => o.status === 'APPROVED' || o.status === 'COMPLETED');
    const business = window.dbService.getBusinessProfile();

    let subtotal = 0;
    orders.forEach(o => subtotal += o.subtotal);

    const discInput = document.getElementById('settle-discount-input');
    const discount = parseFloat(discInput ? discInput.value || 0 : 0);
    const taxable = Math.max(0, subtotal - discount);
    const gst = Math.round((taxable * (business.gstPercentage / 100)) * 100) / 100;
    const grandTotal = Math.round((taxable + gst) * 100) / 100;

    const grandEl = document.getElementById('settle-grand-total');
    if (grandEl) grandEl.textContent = window.formatCurrency(grandTotal);
  }

  confirmFinalSettlement() {
    const sessionId = document.getElementById('settle-session-id').value;
    const paymentMode = document.getElementById('settle-payment-mode').value;
    const discount = parseFloat(document.getElementById('settle-discount-input').value || 0);

    const custName = document.getElementById('settle-customer-name-input')?.value || '';
    const custMobile = document.getElementById('settle-customer-mobile-input')?.value || '';

    try {
      if (custName || custMobile) {
        window.dbService.updateSessionCustomer(sessionId, custName, custMobile);
      }

      const kots = window.dbService.getKOTs({ sessionId });
      const kotIds = kots.map(k => k.kotId);

      const invoice = window.dbService.confirmSettlement(sessionId, paymentMode, discount, "Cafe Manager");
      document.getElementById('settlement-modal').classList.remove('active');
      window.showToast(`Final Settlement Completed! Invoice #${invoice.invoiceId}`, "success", 4000);
      
      if (kotIds.length > 0) {
        this.printCombinedKOTAndInvoice(kotIds, invoice.invoiceId);
      } else {
        this.printFinalInvoice(invoice.invoiceId);
      }

      this.refreshData();
    } catch(err) {
      window.showToast(err.message, "danger");
    }
  }

  printPreSettlementBillFromModal() {
    const sessIdInput = document.getElementById('settle-session-id');
    if (!sessIdInput || !sessIdInput.value) {
      window.showToast("No active settlement session selected", "warning");
      return;
    }
    const sessionId = sessIdInput.value;
    const discount = parseFloat(document.getElementById('settle-discount-input')?.value || 0);
    const custName = document.getElementById('settle-customer-name-input')?.value || '';
    const custMobile = document.getElementById('settle-customer-mobile-input')?.value || '';

    if (custName || custMobile) {
      try {
        window.dbService.updateSessionCustomer(sessionId, custName, custMobile);
      } catch (e) {
        console.warn("Could not update session customer before printing bill:", e);
      }
    }

    const settleModal = document.getElementById('settlement-modal');
    if (settleModal) settleModal.classList.remove('active');

    this.printPreSettlementBill(sessionId, discount);
  }

  printPreSettlementBill(sessionId, customDiscount = 0) {
    const session = window.dbService.getSession(sessionId);
    if (!session) {
      window.showToast("Dining session not found", "danger");
      return;
    }

    const orders = window.dbService.getOrders({ sessionId }).filter(o => o.status === 'APPROVED' || o.status === 'COMPLETED');
    if (orders.length === 0) {
      window.showToast("No approved orders found to print bill.", "warning");
      return;
    }

    const business = window.dbService.getBusinessProfile();

    // Consolidate line items by food identifier and rate
    const itemMap = {};
    orders.forEach(ord => {
      (ord.items || []).forEach(it => {
        const key = `${it.foodId || it.foodName}_${it.price}`;
        if (!itemMap[key]) {
          itemMap[key] = {
            foodName: it.foodName,
            price: it.price,
            quantity: 0,
            subtotal: 0
          };
        }
        itemMap[key].quantity += it.quantity;
        itemMap[key].subtotal += it.subtotal;
      });
    });

    const items = Object.values(itemMap);
    const subtotal = items.reduce((sum, it) => sum + it.subtotal, 0);
    const discount = Math.max(0, parseFloat(customDiscount) || 0);
    const taxable = Math.max(0, subtotal - discount);
    const gst = Math.round((taxable * (business.gstPercentage / 100)) * 100) / 100;
    const grandTotal = Math.round((taxable + gst) * 100) / 100;

    const invoiceRef = business.invoicePrefix + session.sessionId.replace('sess_', '').toUpperCase();

    const modal = document.getElementById('invoice-print-modal');
    const container = document.getElementById('invoice-print-area');
    const headerTitle = modal ? modal.querySelector('.modal-header h3') : null;
    const modalFooter = modal ? modal.querySelector('.modal-footer') : null;

    if (headerTitle) {
      headerTitle.textContent = 'Final Tax Invoice / Bill';
    }

    if (modalFooter) {
      modalFooter.innerHTML = `
        <button class="btn btn-secondary" onclick="document.getElementById('invoice-print-modal').classList.remove('active')">✕ Close</button>
        <button class="btn btn-primary" onclick="window.print()">🖨️ Print Bill Now</button>
        <button class="btn btn-success" onclick="document.getElementById('invoice-print-modal').classList.remove('active'); managerApp.openSettlementModal('${sessionId}')">💳 Proceed to Settlement</button>
      `;
    }

    if (container) {
      container.innerHTML = `
        <div class="receipt-paper printable-area">
          <div class="receipt-header">
            ${business.logo ? `
              <div class="receipt-logo-wrapper">
                <img src="${business.logo}" class="receipt-logo" onerror="this.style.display='none'">
              </div>
            ` : ''}
            <div class="receipt-title">${business.businessName}</div>
            <div class="receipt-subtext">${business.address}</div>
            <div class="receipt-subtext">GSTIN: <strong>${business.gstNumber}</strong></div>
            <div class="receipt-subtext">Ph: ${business.phone}</div>
          </div>

          <div class="receipt-divider"></div>

          <div class="receipt-meta-grid">
            <div class="receipt-meta-row"><span>BILL #:</span><strong>${invoiceRef}</strong></div>
            <div class="receipt-meta-row"><span>DATE & TIME:</span><strong>${window.formatDateTime(Date.now())}</strong></div>
            <div class="receipt-meta-row"><span>TABLE NUMBER:</span><strong>${session.tableNumber}</strong></div>
            <div class="receipt-meta-row"><span>GUEST NAME:</span><strong>${session.customerName || 'Walk-in'}${session.customerMobile ? ` (${session.customerMobile})` : ''}</strong></div>
          </div>

          <div class="receipt-divider"></div>

          <table class="receipt-table">
            <thead>
              <tr>
                <th style="text-align: left; width: 45%;">ITEM</th>
                <th style="text-align: center; width: 15%;">QTY</th>
                <th style="text-align: center; width: 20%;">RATE</th>
                <th style="text-align: right; width: 20%;">AMOUNT</th>
              </tr>
            </thead>
            <tbody>
              ${items.map(it => `
                <tr>
                  <td style="text-align: left; font-weight: 600;">${it.foodName}</td>
                  <td style="text-align: center; font-weight: 700;">${it.quantity}</td>
                  <td style="text-align: center;">${window.formatCurrency(it.price)}</td>
                  <td style="text-align: right; font-weight: 700;">${window.formatCurrency(it.subtotal)}</td>
                </tr>
              `).join('')}
            </tbody>
          </table>

          <div class="receipt-divider"></div>

          <div class="receipt-totals-container">
            <div class="receipt-total-row"><span>Subtotal Amount:</span><span>${window.formatCurrency(subtotal)}</span></div>
            ${discount > 0 ? `<div class="receipt-total-row" style="color: #dc2626;"><span>Discount Applied:</span><span>-${window.formatCurrency(discount)}</span></div>` : ''}
            <div class="receipt-total-row"><span>GST (${business.gstPercentage}%):</span><span>${window.formatCurrency(gst)}</span></div>
            
            <div class="receipt-grand-total">
              <span>GRAND TOTAL</span>
              <span>${window.formatCurrency(grandTotal)}</span>
            </div>
          </div>

          <div class="receipt-divider"></div>

          <div class="receipt-footer">
            <div style="font-size: 11px; font-style: italic;">${business.invoiceFooter || 'Thank you for dining with us! Please visit again.'}</div>
          </div>
        </div>
      `;
    }

    if (modal) modal.classList.add('active');
  }

  // --- MANAGER BILLED INVOICES VIEW & REPRINT ---
  renderInvoicesView() {
    const invoices = window.dbService.getInvoices();
    const searchInput = document.getElementById('manager-invoice-search');
    const query = searchInput ? (searchInput.value || '').trim().toLowerCase() : '';

    const startOfDay = new Date();
    startOfDay.setHours(0, 0, 0, 0);

    const todayInvoices = invoices.filter(inv => (inv.createdAt || 0) >= startOfDay.getTime());

    let filtered = todayInvoices;
    if (query) {
      filtered = todayInvoices.filter(inv =>
        (inv.billDisplayNumber && inv.billDisplayNumber.toLowerCase().includes(query)) ||
        (inv.invoiceId && inv.invoiceId.toLowerCase().includes(query)) ||
        (inv.customerName && inv.customerName.toLowerCase().includes(query)) ||
        (inv.customerMobile && inv.customerMobile.includes(query)) ||
        (inv.tableNumber && inv.tableNumber.toLowerCase().includes(query))
      );
    }

    const todayTotal = todayInvoices.reduce((sum, inv) => sum + (parseFloat(inv.total) || 0), 0);

    const todayEarnEl = document.getElementById('mgr-today-earnings-val');
    const todayBillsEl = document.getElementById('mgr-today-bills-count');
    const navEarnEl = document.getElementById('mgr-nav-today-earning');

    if (todayEarnEl) todayEarnEl.textContent = window.formatCurrency(todayTotal);
    if (todayBillsEl) todayBillsEl.textContent = `${todayInvoices.length} Bills Today`;
    if (navEarnEl) navEarnEl.textContent = window.formatCurrency(todayTotal);

    const container = document.getElementById('manager-invoices-table');
    if (!container) return;

    if (filtered.length === 0) {
      container.innerHTML = `<tr><td colspan="7" class="text-center text-muted" style="padding: 2.5rem;">No customer invoices generated today.</td></tr>`;
      return;
    }

    container.innerHTML = filtered.map(inv => `
      <tr style="border-bottom: 1px solid var(--border-color);">
        <td class="font-bold" style="padding: 0.75rem;">${inv.billDisplayNumber || inv.invoiceId}</td>
        <td>${window.formatDateTime(inv.createdAt)}</td>
        <td>${inv.customerName} (${inv.customerMobile})</td>
        <td>${inv.tableNumber}</td>
        <td class="font-bold text-accent">${window.formatCurrency(inv.total)}</td>
        <td><span class="badge badge-info">${inv.paymentMode}</span></td>
        <td>
          <div class="flex gap-1 justify-center items-center">
            <button class="btn btn-primary btn-sm" onclick="managerApp.printFinalInvoice('${inv.invoiceId}')" title="Reprint Bill">
              🖨️ Reprint Bill
            </button>
            <button class="btn btn-danger btn-sm" onclick="managerApp.cancelFinalSettlement('${inv.invoiceId}', '${(inv.billDisplayNumber || inv.invoiceId).replace(/'/g, "\\'")}', '${(inv.tableNumber || '').replace(/'/g, "\\'")}')" title="Cancel Final Payment Settlement">
              ✕ Cancel Settlement
            </button>
          </div>
        </td>
      </tr>
    `).join('');
  }

  async cancelFinalSettlement(invoiceId, billNumber, tableNumber) {
    if (!invoiceId) return;

    const confirmCancel = window.confirm(
      `⚠️ CANCEL FINAL PAYMENT SETTLEMENT\n\n` +
      `Are you sure you want to cancel the settlement for ${billNumber} (${tableNumber || 'Table'})?\n\n` +
      `What will happen:\n` +
      `• The invoice and payment record will be removed from the database.\n` +
      `• Today's total revenue, shift collection, and counter will be recalculated.\n` +
      `• If the table is free, its dining session will be REOPENED as ACTIVE so you can adjust items or re-settle.\n\n` +
      `Proceed with cancellation?`
    );

    if (!confirmCancel) return;

    const reason = prompt("Enter reason for cancelling this settlement:", "Settlement adjustment / Payment mode correction");
    if (reason === null) return; // user cancelled

    try {
      const activeManager = window.authService?.getCurrentUser()?.name || 'Cafe Manager';
      const result = await window.dbService.cancelSettlement(invoiceId, reason.trim() || 'Cancelled by manager', activeManager);

      if (result && result.success) {
        window.showToast(`Settlement ${billNumber} cancelled. ${tableNumber ? `${tableNumber} session has been reopened.` : ''}`, "success", 5000);
        
        // Close print modal if open
        const printModal = document.getElementById('invoice-print-modal');
        if (printModal) printModal.classList.remove('active');

        this.refreshData();
      } else {
        window.showToast("Could not cancel settlement.", "danger");
      }
    } catch (err) {
      console.error("Cancel settlement error:", err);
      window.showToast("Failed to cancel settlement: " + err.message, "danger");
    }
  }

  printCombinedKOTAndInvoice(kotIdsInput, invoiceId) {
    const invoice = window.dbService.getInvoices().find(i => i.invoiceId === invoiceId);
    if (!invoice) return;

    let kotIds = Array.isArray(kotIdsInput) ? kotIdsInput : [kotIdsInput];
    const allKots = window.dbService.getData().kots || {};
    const kots = kotIds.map(id => allKots[id]).filter(Boolean);

    const modal = document.getElementById('invoice-print-modal');
    const container = document.getElementById('invoice-print-area');
    const headerTitle = modal ? modal.querySelector('.modal-header h3') : null;
    const modalFooter = modal ? modal.querySelector('.modal-footer') : null;

    if (headerTitle) {
      headerTitle.textContent = 'Order Thermal Receipts (KOT + Tax Invoice)';
    }

    let kotsHtml = kots.map(kot => {
      const kotLabel = kot.kotDisplayNumber || ('KOT-' + String(kot.kotNumber || 1).padStart(3, '0'));
      return `
      <div class="receipt-paper printable-area" style="margin-bottom: 24px; border-bottom: 2px dashed #000; padding-bottom: 16px;">
        <div class="receipt-header">
          <div class="receipt-title">KITCHEN ORDER TICKET</div>
          <div style="font-weight: 800; font-size: 1.0rem; margin-top: 4px;">${kot.tableNumber}</div>
          <div class="receipt-subtext">KOT #: <strong>${kotLabel}</strong></div>
          <div class="receipt-subtext">Guest: ${kot.customerName} | Time: ${window.formatDateTime(kot.createdAt)}</div>
        </div>

        <div class="receipt-divider"></div>

        <table class="receipt-table">
          <thead>
            <tr>
              <th style="text-align: left; width: 75%;">ITEM NAME</th>
              <th style="text-align: center; width: 25%;">QTY</th>
            </tr>
          </thead>
          <tbody>
            ${kot.items.map(it => `
              <tr>
                <td style="text-align: left; font-weight: 700; font-size: 11px;">${it.foodName}</td>
                <td style="text-align: center; font-weight: 800; font-size: 13px;">${it.quantity}</td>
              </tr>
            `).join('')}
          </tbody>
        </table>

        <div class="receipt-divider"></div>
        <div class="receipt-footer" style="font-weight: 800; font-size: 10px;">*** SENT TO KITCHEN ***</div>
      </div>
      <div style="page-break-before: always; break-before: page; margin-top: 16px;"></div>
    `;
    }).join('');

    const invoiceHtml = `
      <div class="receipt-paper printable-area">
        <div class="receipt-header">
          ${invoice.businessSnapshot.logo ? `
            <div class="receipt-logo-wrapper">
              <img src="${invoice.businessSnapshot.logo}" class="receipt-logo" onerror="this.style.display='none'">
            </div>
          ` : ''}
          <div class="receipt-title">${invoice.businessSnapshot.businessName}</div>
          <div class="receipt-subtext">${invoice.businessSnapshot.address}</div>
          <div class="receipt-subtext">GSTIN: <strong>${invoice.businessSnapshot.gstNumber}</strong></div>
          <div class="receipt-subtext">Ph: ${invoice.businessSnapshot.phone}</div>
        </div>

        <div class="receipt-divider"></div>

        <div class="receipt-meta-grid">
          <div class="receipt-meta-row"><span>BILL #:</span><strong>${invoice.billDisplayNumber || invoice.invoiceId}</strong></div>
          <div class="receipt-meta-row"><span>DATE & TIME:</span><strong>${window.formatDateTime(invoice.createdAt)}</strong></div>
          <div class="receipt-meta-row"><span>TABLE NUMBER:</span><strong>${invoice.tableNumber}</strong></div>
          <div class="receipt-meta-row"><span>GUEST NAME:</span><strong>${invoice.customerName} (${invoice.customerMobile})</strong></div>
        </div>

        <div class="receipt-divider"></div>

        <table class="receipt-table">
          <thead>
            <tr>
              <th style="text-align: left; width: 45%;">ITEM</th>
              <th style="text-align: center; width: 15%;">QTY</th>
              <th style="text-align: center; width: 20%;">RATE</th>
              <th style="text-align: right; width: 20%;">AMOUNT</th>
            </tr>
          </thead>
          <tbody>
            ${invoice.items.map(it => `
              <tr>
                <td style="text-align: left; font-weight: 600;">${it.foodName}</td>
                <td style="text-align: center; font-weight: 700;">${it.quantity}</td>
                <td style="text-align: center;">${window.formatCurrency(it.price)}</td>
                <td style="text-align: right; font-weight: 700;">${window.formatCurrency(it.subtotal)}</td>
              </tr>
            `).join('')}
          </tbody>
        </table>

        <div class="receipt-divider"></div>

        <div class="receipt-totals-container">
          <div class="receipt-total-row"><span>Subtotal Amount:</span><span>${window.formatCurrency(invoice.subtotal)}</span></div>
          ${invoice.discount > 0 ? `<div class="receipt-total-row" style="color: #dc2626;"><span>Discount Applied:</span><span>-${window.formatCurrency(invoice.discount)}</span></div>` : ''}
          <div class="receipt-total-row"><span>GST (${invoice.businessSnapshot.gstPercentage}%):</span><span>${window.formatCurrency(invoice.gst)}</span></div>
          
          <div class="receipt-grand-total">
            <span>GRAND TOTAL</span>
            <span>${window.formatCurrency(invoice.total)}</span>
          </div>
        </div>

        <div class="receipt-divider"></div>

        <div class="receipt-footer">
          <div style="font-weight: 700; margin-bottom: 4px;">Payment Mode: ${invoice.paymentMode.toUpperCase()} (${invoice.paymentStatus})</div>
          <div style="font-size: 11px; font-style: italic;">${invoice.businessSnapshot.invoiceFooter}</div>
        </div>
      </div>
    `;

    if (container) {
      container.innerHTML = kotsHtml + invoiceHtml;
    }

    const firstKotId = kots.length > 0 ? kots[0].kotId : '';

    if (modalFooter) {
      modalFooter.innerHTML = `
        <button class="btn btn-secondary btn-sm" onclick="document.getElementById('invoice-print-modal').classList.remove('active')">✕ Close</button>
        ${firstKotId ? `<button class="btn btn-secondary btn-sm" onclick="managerApp.printKOT('${firstKotId}')">👨‍🍳 KOT Only</button>` : ''}
        <button class="btn btn-secondary btn-sm" onclick="managerApp.printFinalInvoice('${invoiceId}')">🧾 Bill Only</button>
        <button class="btn btn-danger btn-sm" onclick="managerApp.cancelFinalSettlement('${invoiceId}', '${(invoice.billDisplayNumber || invoice.invoiceId).replace(/'/g, "\\'")}', '${(invoice.tableNumber || '').replace(/'/g, "\\'")}')">✕ Cancel Settlement</button>
        <button class="btn btn-primary" onclick="window.print()">🖨️ Print BOTH (KOT + Bill)</button>
      `;
    }

    if (modal) modal.classList.add('active');
  }

  printFinalInvoice(invoiceId) {
    const invoice = window.dbService.getInvoices().find(i => i.invoiceId === invoiceId);
    if (!invoice) return;

    const modal = document.getElementById('invoice-print-modal');
    const container = document.getElementById('invoice-print-area');
    const headerTitle = modal ? modal.querySelector('.modal-header h3') : null;
    const modalFooter = modal ? modal.querySelector('.modal-footer') : null;

    if (headerTitle) {
      headerTitle.textContent = 'Final Tax Invoice';
    }

    if (modalFooter) {
      modalFooter.innerHTML = `
        <button class="btn btn-secondary" onclick="document.getElementById('invoice-print-modal').classList.remove('active')">✕ Close</button>
        <button class="btn btn-danger btn-sm" onclick="managerApp.cancelFinalSettlement('${invoiceId}', '${(invoice.billDisplayNumber || invoice.invoiceId).replace(/'/g, "\\'")}', '${(invoice.tableNumber || '').replace(/'/g, "\\'")}')">✕ Cancel Settlement</button>
        <button class="btn btn-primary" onclick="window.print()">🖨️ Print Final Tax Invoice</button>
      `;
    }

    if (container) {
      container.innerHTML = `
        <div class="receipt-paper printable-area">
          <div class="receipt-header">
            ${invoice.businessSnapshot.logo ? `
              <div class="receipt-logo-wrapper">
                <img src="${invoice.businessSnapshot.logo}" class="receipt-logo" onerror="this.style.display='none'">
              </div>
            ` : ''}
            <div class="receipt-title">${invoice.businessSnapshot.businessName}</div>
            <div class="receipt-subtext">${invoice.businessSnapshot.address}</div>
            <div class="receipt-subtext">GSTIN: <strong>${invoice.businessSnapshot.gstNumber}</strong></div>
            <div class="receipt-subtext">Ph: ${invoice.businessSnapshot.phone}</div>
          </div>

          <div class="receipt-divider"></div>

          <div class="receipt-meta-grid">
            <div class="receipt-meta-row"><span>BILL #:</span><strong>${invoice.billDisplayNumber || invoice.invoiceId}</strong></div>
            <div class="receipt-meta-row"><span>DATE & TIME:</span><strong>${window.formatDateTime(invoice.createdAt)}</strong></div>
            <div class="receipt-meta-row"><span>TABLE NUMBER:</span><strong>${invoice.tableNumber}</strong></div>
            <div class="receipt-meta-row"><span>GUEST NAME:</span><strong>${invoice.customerName} (${invoice.customerMobile})</strong></div>
          </div>

          <div class="receipt-divider"></div>

          <table class="receipt-table">
            <thead>
              <tr>
                <th style="text-align: left; width: 45%;">ITEM</th>
                <th style="text-align: center; width: 15%;">QTY</th>
                <th style="text-align: center; width: 20%;">RATE</th>
                <th style="text-align: right; width: 20%;">AMOUNT</th>
              </tr>
            </thead>
            <tbody>
              ${invoice.items.map(it => `
                <tr>
                  <td style="text-align: left; font-weight: 600;">${it.foodName}</td>
                  <td style="text-align: center; font-weight: 700;">${it.quantity}</td>
                  <td style="text-align: center;">${window.formatCurrency(it.price)}</td>
                  <td style="text-align: right; font-weight: 700;">${window.formatCurrency(it.subtotal)}</td>
                </tr>
              `).join('')}
            </tbody>
          </table>

          <div class="receipt-divider"></div>

          <div class="receipt-totals-container">
            <div class="receipt-total-row"><span>Subtotal Amount:</span><span>${window.formatCurrency(invoice.subtotal)}</span></div>
            ${invoice.discount > 0 ? `<div class="receipt-total-row" style="color: #dc2626;"><span>Discount Applied:</span><span>-${window.formatCurrency(invoice.discount)}</span></div>` : ''}
            <div class="receipt-total-row"><span>GST (${invoice.businessSnapshot.gstPercentage}%):</span><span>${window.formatCurrency(invoice.gst)}</span></div>
            
            <div class="receipt-grand-total">
              <span>GRAND TOTAL</span>
              <span>${window.formatCurrency(invoice.total)}</span>
            </div>
          </div>

          <div class="receipt-divider"></div>

          <div class="receipt-footer">
            <div style="font-weight: 700; margin-bottom: 4px;">Payment Mode: ${invoice.paymentMode.toUpperCase()} (${invoice.paymentStatus})</div>
            <div style="font-size: 11px; font-style: italic;">${invoice.businessSnapshot.invoiceFooter}</div>
          </div>
        </div>
      `;
    }

    if (modal) modal.classList.add('active');
  }

  // --- INVENTORY VIEW & REQUEST ---
  renderInventoryView() {
    const items = window.dbService.getInventory();
    const container = document.getElementById('pos-inventory-table');
    if (!container) return;

    container.innerHTML = items.map(inv => `
      <tr style="border-bottom: 1px solid var(--border-color);">
        <td style="padding: 0.75rem;">${inv.itemName}</td>
        <td>${inv.category}</td>
        <td class="${inv.currentQuantity <= inv.minimumQuantity ? 'text-danger font-bold' : ''}">
          ${inv.currentQuantity} ${inv.unit}
        </td>
        <td>${inv.minimumQuantity} ${inv.unit}</td>
        <td>
          <button class="btn btn-secondary btn-sm" onclick="managerApp.submitInventoryRequest('${inv.itemName}')">
            📩 Request Stock
          </button>
        </td>
      </tr>
    `).join('');
  }

  submitInventoryRequest(itemName) {
    const qty = prompt(`Enter requested quantity for ${itemName}:`, "10");
    const reason = prompt("Enter request reason:", "Low kitchen stock for upcoming shift");

    if (qty && reason) {
      window.dbService.createInventoryRequest({
        item: itemName,
        requestedQuantity: qty,
        reason,
        requestedBy: "Cafe Manager"
      });
      window.showToast("Stock request sent to Super Admin!", "success");
    }
  }

  // --- MENU ITEM AVAILABILITY CONTROL ---
  renderMenuToggleView() {
    const products = window.dbService.getProducts();
    const categories = ['ALL', ...window.dbService.getCategories()];

    const totalCount = products.length;
    const outOfStockProducts = products.filter(p => p.isAvailable === false);
    const outOfStockCount = outOfStockProducts.length;
    const inStockCount = products.filter(p => p.isAvailable !== false).length;

    // 1. Dedicated Out of Stock Alert Shelf
    const shelf = document.getElementById('menu-toggle-out-of-stock-shelf');
    if (shelf) {
      if (outOfStockCount > 0) {
        shelf.style.display = 'block';
        shelf.innerHTML = `
          <div class="glass-card" style="padding: 1.1rem 1.25rem; border: 1.5px solid rgba(239, 68, 68, 0.5); background: rgba(239, 68, 68, 0.08); border-radius: var(--radius-md);">
            <div class="flex justify-between items-center flex-wrap gap-2" style="margin-bottom: 0.75rem;">
              <div class="flex items-center gap-2">
                <span class="badge badge-danger" style="font-size: 0.825rem; font-weight: 800; padding: 0.25rem 0.65rem;">
                  ⚠️ OUT OF STOCK ITEMS (${outOfStockCount})
                </span>
                <span class="text-xs text-secondary">These dishes are currently unavailable and hidden from customer QR code ordering</span>
              </div>
              <button class="btn btn-success btn-sm" onclick="managerApp.markAllAvailable()">
                🟢 Make All Items Available
              </button>
            </div>
            <div class="flex flex-wrap gap-2">
              ${outOfStockProducts.map(p => `
                <div style="display: flex; align-items: center; gap: 0.6rem; background: var(--bg-surface); padding: 0.4rem 0.75rem; border-radius: var(--radius-sm); border: 1px solid rgba(239, 68, 68, 0.35);">
                  <img src="${p.imageUrl}" style="width: 32px; height: 32px; border-radius: 4px; object-fit: cover;" onerror="this.src='https://images.unsplash.com/photo-1546069901-ba9599a7e63c?w=500&auto=format&fit=crop&q=80'">
                  <div>
                    <div class="font-bold text-sm text-danger" style="line-height: 1.2;">${p.foodName}</div>
                    <div class="text-xs text-muted">${window.formatCurrency(p.price)}</div>
                  </div>
                  <button class="btn btn-success btn-sm" style="padding: 0.2rem 0.6rem; font-size: 0.725rem; font-weight: 700; margin-left: 0.25rem;" onclick="managerApp.toggleProductAvailability('${p.productId}')">
                    ✅ Put In Stock
                  </button>
                </div>
              `).join('')}
            </div>
          </div>
        `;
      } else {
        shelf.style.display = 'block';
        shelf.innerHTML = `
          <div class="glass-card" style="padding: 0.75rem 1.25rem; border: 1px solid rgba(16, 185, 129, 0.35); background: rgba(16, 185, 129, 0.05); border-radius: var(--radius-md);">
            <div class="flex items-center justify-between flex-wrap gap-2">
              <div class="flex items-center gap-2">
                <span class="badge badge-success">🟢 ALL DISHES IN STOCK</span>
                <span class="text-xs text-secondary">All ${totalCount} food items are currently live & available for customer ordering.</span>
              </div>
            </div>
          </div>
        `;
      }
    }

    const catSelect = document.getElementById('menu-toggle-cat-filter');
    if (catSelect && catSelect.options.length <= 1) {
      catSelect.innerHTML = categories.map(cat => `<option value="${cat}">${cat === 'ALL' ? 'All Categories' : cat}</option>`).join('');
    }

    const searchQuery = (document.getElementById('menu-toggle-search')?.value || '').toLowerCase().trim();
    const selectedCat = document.getElementById('menu-toggle-cat-filter')?.value || 'ALL';
    const selectedStatus = document.getElementById('menu-toggle-status-filter')?.value || 'ALL';

    // 2. Quick Status Filter Pills
    const pillsContainer = document.getElementById('menu-toggle-quick-pills');
    if (pillsContainer) {
      pillsContainer.innerHTML = `
        <button type="button" class="btn btn-sm ${selectedStatus === 'ALL' ? 'btn-primary' : 'btn-secondary'}" onclick="managerApp.setMenuToggleFilter('ALL')" style="font-size: 0.775rem;">
          🍱 All Menu Items (${totalCount})
        </button>
        <button type="button" class="btn btn-sm ${selectedStatus === 'UNAVAILABLE' ? 'btn-danger' : 'btn-secondary'}" onclick="managerApp.setMenuToggleFilter('UNAVAILABLE')" style="font-size: 0.775rem;">
          🔴 Out of Stock (${outOfStockCount})
        </button>
        <button type="button" class="btn btn-sm ${selectedStatus === 'AVAILABLE' ? 'btn-success' : 'btn-secondary'}" onclick="managerApp.setMenuToggleFilter('AVAILABLE')" style="font-size: 0.775rem;">
          🟢 In Stock / Available (${inStockCount})
        </button>
      `;
    }

    const filtered = products.filter(p => {
      const matchSearch = p.foodName.toLowerCase().includes(searchQuery) || p.category.toLowerCase().includes(searchQuery);
      const matchCat = selectedCat === 'ALL' || p.category === selectedCat;
      const isAvailable = p.isAvailable !== false;
      const matchStatus = selectedStatus === 'ALL' || 
        (selectedStatus === 'AVAILABLE' && isAvailable) || 
        (selectedStatus === 'UNAVAILABLE' && !isAvailable);
      return matchSearch && matchCat && matchStatus;
    });

    const grid = document.getElementById('menu-toggle-grid');
    if (!grid) return;

    if (filtered.length === 0) {
      grid.innerHTML = `<div class="text-center text-muted" style="grid-column: 1/-1; padding: 3rem;">No food items match your filter criteria.</div>`;
      return;
    }

    grid.innerHTML = filtered.map(prod => {
      const isOutOfStock = (prod.isAvailable === false);

      return `
        <div class="food-card ${isOutOfStock ? 'disabled' : ''}" style="${isOutOfStock ? 'border: 2px solid #ef4444; box-shadow: 0 0 10px rgba(239, 68, 68, 0.2);' : ''}">
          <div class="food-card-img-wrapper">
            <img src="${prod.imageUrl}" class="food-card-img" onerror="this.src='https://images.unsplash.com/photo-1546069901-ba9599a7e63c?w=500&auto=format&fit=crop&q=80'">
            <span class="badge ${isOutOfStock ? 'badge-danger' : 'badge-info'} food-card-badge">${prod.category}</span>
            ${isOutOfStock ? `<div class="food-card-unavailable-overlay" style="pointer-events: none;">OUT OF STOCK</div>` : ''}
          </div>
          <div class="food-card-body" style="z-index: 10;">
            <div class="flex justify-between items-center" style="margin-bottom: 0.35rem; gap: 0.35rem;">
              <div class="food-card-title ${isOutOfStock ? 'text-danger font-bold' : ''}" style="flex: 1; overflow: hidden; text-overflow: ellipsis;">
                ${prod.foodName}
              </div>
              <label onclick="event.stopPropagation();" style="display: inline-flex; align-items: center; gap: 0.3rem; cursor: pointer; padding: 0.22rem 0.55rem; border-radius: var(--radius-full); background: ${!isOutOfStock ? 'rgba(16, 185, 129, 0.15)' : 'rgba(239, 68, 68, 0.25)'}; border: 1px solid ${!isOutOfStock ? 'rgba(16, 185, 129, 0.5)' : 'rgba(239, 68, 68, 0.65)'}; flex-shrink: 0;" title="Check to make Available for QR customers, Uncheck to mark Out of Stock">
                <input type="checkbox" ${!isOutOfStock ? 'checked' : ''} onchange="managerApp.toggleProductAvailability('${prod.productId}')" style="accent-color: #10b981; width: 16px; height: 16px; cursor: pointer;">
                <span style="font-size: 0.725rem; font-weight: 800; color: ${!isOutOfStock ? '#34d399' : '#f87171'};">
                  ${!isOutOfStock ? 'In Stock' : 'Out of Stock'}
                </span>
              </label>
            </div>
            <div class="food-card-footer">
              <div class="food-card-price">${window.formatCurrency(prod.price)}</div>
              <span class="text-xs ${!isOutOfStock ? 'text-success' : 'text-danger'} font-bold">
                ${!isOutOfStock ? '🟢 Available to Customers' : '🔴 Hidden from Customers'}
              </span>
            </div>
          </div>
        </div>
      `;
    }).join('');
  }

  setMenuToggleFilter(status) {
    const statusSelect = document.getElementById('menu-toggle-status-filter');
    if (statusSelect) statusSelect.value = status;
    this.renderMenuToggleView();
  }

  toggleProductAvailability(productId) {
    const updated = window.dbService.toggleProductAvailability(productId);
    if (updated) {
      const isNowAvailable = updated.isAvailable !== false;
      const statusText = isNowAvailable ? "Available to Customers" : "Out of Stock (Hidden)";
      window.showToast(`${updated.foodName} is now ${statusText}`, isNowAvailable ? "success" : "warning");
      this.refreshData();
    }
  }

  markAllAvailable() {
    if (confirm("Re-enable all menu items as Available for customers?")) {
      window.dbService.setAllProductsAvailability(true);
      window.showToast("All menu items marked as Available!", "success");
      this.refreshData();
    }
  }

  // --- CHANGE / REPLACE DISHES FEATURE ---
  openChangeOrderModal(identifier) {
    const data = window.dbService.getData();
    let order = null;
    let kot = null;

    if (data.orders && data.orders[identifier]) {
      order = data.orders[identifier];
      if (order.kotId && data.kots && data.kots[order.kotId]) {
        kot = data.kots[order.kotId];
      }
    } else if (data.kots && data.kots[identifier]) {
      kot = data.kots[identifier];
      if (kot.orderId && data.orders && data.orders[kot.orderId]) {
        order = data.orders[kot.orderId];
      } else {
        // Find order by sessionId or create fallback
        const matchingOrder = Object.values(data.orders || {}).find(o => o.kotId === kot.kotId || (kot.sessionId && o.sessionId === kot.sessionId));
        if (matchingOrder) order = matchingOrder;
      }
    } else {
      // Search in orders by kotId
      order = Object.values(data.orders || {}).find(o => o.kotId === identifier);
      if (data.kots && data.kots[identifier]) kot = data.kots[identifier];
    }

    if (!order && !kot) {
      window.showToast("Could not locate order or KOT ticket details.", "warning");
      return;
    }

    if (order && order.status === 'COMPLETED') {
      window.showToast("This order has already been settled and completed.", "warning");
      return;
    }

    // Target the orderId for modification; if standalone KOT, target kot.orderId or kot.kotId
    const targetOrderId = order ? order.orderId : (kot.orderId || kot.kotId);
    this.currentEditingOrderId = targetOrderId;
    this.currentEditingKotId = kot ? kot.kotId : (order?.kotId || null);

    const sourceItems = (order && order.items && order.items.length > 0) ? order.items : (kot ? kot.items : []);
    this.currentEditingItems = (sourceItems || []).map(it => ({
      productId: it.productId,
      foodName: it.foodName,
      price: parseFloat(it.price) || 0,
      quantity: parseInt(it.quantity) || 1
    }));

    const modal = document.getElementById('change-order-modal');
    const orderIdInput = document.getElementById('change-order-id');
    const subtitle = document.getElementById('change-order-subtitle');
    const reasonInput = document.getElementById('change-order-reason');
    const selectEl = document.getElementById('change-order-product-select');

    if (orderIdInput) orderIdInput.value = targetOrderId;
    const tableLabel = (order ? order.tableNumber : (kot ? kot.tableNumber : 'Table'));
    const guestLabel = (order ? order.customerName : (kot ? kot.customerName : 'Guest'));
    const kotBadge = kot ? (kot.kotDisplayNumber || kot.kotId) : '';

    if (subtitle) {
      subtitle.textContent = `Table: ${tableLabel} ${kotBadge ? `| ${kotBadge}` : ''} (${guestLabel})`;
    }
    if (reasonInput) reasonInput.value = "Customer requested dish change";

    // Populate products dropdown
    if (selectEl) {
      const allProducts = window.dbService.getProducts();
      selectEl.innerHTML = `<option value="">-- Choose item from menu --</option>` +
        allProducts.map(p => `<option value="${p.productId}" data-name="${p.foodName}" data-price="${p.price}">
          ${p.foodName} (${window.formatCurrency(p.price)})
        </option>`).join('');
    }

    this.renderChangeOrderItemsList();
    if (modal) modal.classList.add('active');
  }

  renderChangeOrderItemsList() {
    const container = document.getElementById('change-order-items-list');
    const countEl = document.getElementById('change-order-item-count');
    const totalEl = document.getElementById('change-order-revised-total');
    if (!container) return;

    if (!this.currentEditingItems || this.currentEditingItems.length === 0) {
      container.innerHTML = `<div class="text-center text-muted text-xs" style="padding: 1rem;">No items in this order. Select a dish below to add.</div>`;
      if (countEl) countEl.textContent = "0 items";
      if (totalEl) totalEl.textContent = "₹0.00";
      return;
    }

    const business = window.dbService.getBusinessProfile();
    let subtotal = 0;

    container.innerHTML = this.currentEditingItems.map((item, idx) => {
      const lineTotal = item.price * item.quantity;
      subtotal += lineTotal;
      return `
        <div class="cart-item-row" style="background: rgba(255, 255, 255, 0.04); padding: 0.5rem 0.75rem; border-radius: var(--radius-sm); border: 1px solid var(--border-color); display: flex; justify-content: space-between; align-items: center;">
          <div style="flex: 1;">
            <div class="font-bold text-sm">${item.foodName}</div>
            <div class="text-xs text-muted">${window.formatCurrency(item.price)} each</div>
          </div>
          <div class="flex items-center gap-2">
            <div class="flex items-center gap-1">
              <button type="button" class="btn btn-secondary btn-sm" onclick="managerApp.updateChangeOrderItemQty(${idx}, -1)" style="padding: 0.15rem 0.45rem; font-size: 0.75rem;">-</button>
              <span style="font-weight: 800; font-size: 0.85rem; min-width: 20px; text-align: center;">${item.quantity}</span>
              <button type="button" class="btn btn-secondary btn-sm" onclick="managerApp.updateChangeOrderItemQty(${idx}, 1)" style="padding: 0.15rem 0.45rem; font-size: 0.75rem;">+</button>
            </div>
            <div class="font-extrabold text-accent text-sm" style="min-width: 70px; text-align: right;">
              ${window.formatCurrency(lineTotal)}
            </div>
            <button type="button" class="btn btn-danger btn-sm" onclick="managerApp.removeChangeOrderItem(${idx})" title="Remove / Replace dish" style="padding: 0.15rem 0.45rem; font-size: 0.75rem;">✕</button>
          </div>
        </div>
      `;
    }).join('');

    const gst = Math.round((subtotal * (business.gstPercentage / 100)) * 100) / 100;
    const total = Math.round((subtotal + gst) * 100) / 100;

    if (countEl) countEl.textContent = `${this.currentEditingItems.length} dishes`;
    if (totalEl) totalEl.textContent = window.formatCurrency(total);
  }

  updateChangeOrderItemQty(index, delta) {
    if (!this.currentEditingItems || !this.currentEditingItems[index]) return;
    this.currentEditingItems[index].quantity += delta;
    if (this.currentEditingItems[index].quantity <= 0) {
      this.currentEditingItems.splice(index, 1);
    }
    this.renderChangeOrderItemsList();
  }

  removeChangeOrderItem(index) {
    if (!this.currentEditingItems || !this.currentEditingItems[index]) return;
    const name = this.currentEditingItems[index].foodName;
    this.currentEditingItems.splice(index, 1);
    window.showToast(`Removed "${name}". You can pick another dish below to replace it.`, "info", 3000);
    this.renderChangeOrderItemsList();
  }

  addItemToChangeModal() {
    const selectEl = document.getElementById('change-order-product-select');
    const qtyEl = document.getElementById('change-order-add-qty');
    if (!selectEl || !selectEl.value) {
      window.showToast("Please choose a dish from the menu dropdown first!", "warning");
      return;
    }

    const selectedOption = selectEl.options[selectEl.selectedIndex];
    const productId = selectEl.value;
    const foodName = selectedOption.getAttribute('data-name');
    const price = parseFloat(selectedOption.getAttribute('data-price')) || 0;
    const qty = parseInt(qtyEl?.value || 1) || 1;

    if (!this.currentEditingItems) this.currentEditingItems = [];

    const existing = this.currentEditingItems.find(it => it.productId === productId);
    if (existing) {
      existing.quantity += qty;
    } else {
      this.currentEditingItems.push({
        productId,
        foodName,
        price,
        quantity: qty
      });
    }

    window.showToast(`Added ${qty} × ${foodName}`, "success");
    selectEl.value = "";
    if (qtyEl) qtyEl.value = "1";
    this.renderChangeOrderItemsList();
  }

  saveOrderChanges() {
    if (!this.currentEditingOrderId) return;
    if (!this.currentEditingItems || this.currentEditingItems.length === 0) {
      window.showToast("Order must contain at least one dish! If customer wants to cancel all dishes, please reject the order.", "warning", 5000);
      return;
    }

    const reason = document.getElementById('change-order-reason')?.value || 'Customer requested dish change';
    const activeManager = window.authService?.getCurrentUser()?.name || 'Cafe Manager';

    try {
      const result = window.dbService.modifyOrderItems(this.currentEditingOrderId, this.currentEditingItems, activeManager, reason);

      window.showToast(`✅ Dishes updated successfully for ${result.order.tableNumber}! Kitchen KOT updated.`, "success", 4500);

      const modal = document.getElementById('change-order-modal');
      if (modal) modal.classList.remove('active');

      this.currentEditingOrderId = null;
      this.currentEditingItems = [];

      this.refreshData();
    } catch(err) {
      window.showToast("Failed to update dishes: " + err.message, "danger");
    }
  }
}

document.addEventListener('DOMContentLoaded', () => {
  window.managerApp = new ManagerPOSApp();
});
