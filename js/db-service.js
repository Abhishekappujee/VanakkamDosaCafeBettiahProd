/**
 * Database Service Layer - Firebase Realtime DB & Robust Local Data Engine
 */

class DBService {
  constructor() {
    this.STORAGE_KEY = 'AG_RESTAURANT_POS_DATA_FIREBASE_V1';
    this.RETENTION_DAYS = 7; // Keep last 7 days of historical records in localStorage (full data stays in memory)
    this.MAX_PERSIST_BYTES = 3.5 * 1024 * 1024; // Safety target below browser ~5MB quota
    this.listeners = {};
    this.isRemoteUpdate = false;
    this._cache = null;
    this._persistTimer = null;
    this._persistDirty = false;
    this._notifyScheduled = false;
    this._notifyAll = false;
    this._pendingNotifyNodes = new Set();
    this._storageQuotaExceeded = false;
    this._quotaWarned = false;

    this.initLocalStorage();
    this.initFirebaseSync();

    // Flush any pending debounced localStorage snapshot before leaving the page
    const flush = () => {
      if (this._persistDirty) this._persistToLocalStorage();
    };
    window.addEventListener('pagehide', flush);
    window.addEventListener('beforeunload', flush);
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'hidden') flush();
    });
  }

  _createEmptyStore() {
    return {
      businessProfile: {},
      landingConfig: {},
      categories: [],
      tables: {},
      products: {},
      inventory: {},
      inventoryMovements: {},
      capital: {},
      expenses: {},
      managers: {},
      diningSessions: {},
      orders: {},
      kots: {},
      invoices: {},
      payments: {},
      customers: {},
      inventoryRequests: {},
      dailyCounters: {}
    };
  }

  _ensureCollections(parsed) {
    const obj = (parsed && typeof parsed === 'object') ? parsed : {};
    if (!obj.businessProfile || typeof obj.businessProfile !== 'object') obj.businessProfile = {};
    if (!obj.landingConfig || typeof obj.landingConfig !== 'object') obj.landingConfig = {};
    if (!obj.tables || typeof obj.tables !== 'object') obj.tables = {};
    if (!obj.diningSessions || typeof obj.diningSessions !== 'object') obj.diningSessions = {};
    if (!obj.customers || typeof obj.customers !== 'object') obj.customers = {};
    if (!obj.products || typeof obj.products !== 'object') obj.products = {};
    if (!Array.isArray(obj.categories)) {
      obj.categories = (obj.categories && typeof obj.categories === 'object') ? Object.values(obj.categories) : [];
    }
    if (!obj.orders || typeof obj.orders !== 'object') obj.orders = {};
    if (!obj.kots || typeof obj.kots !== 'object') obj.kots = {};
    if (!obj.invoices || typeof obj.invoices !== 'object') obj.invoices = {};
    if (!obj.payments || typeof obj.payments !== 'object') obj.payments = {};
    if (!obj.inventory || typeof obj.inventory !== 'object') obj.inventory = {};
    if (!obj.inventoryMovements || typeof obj.inventoryMovements !== 'object') obj.inventoryMovements = {};
    if (!obj.expenses || typeof obj.expenses !== 'object') obj.expenses = {};
    if (!obj.capital || typeof obj.capital !== 'object') obj.capital = {};
    if (!obj.managers || typeof obj.managers !== 'object') obj.managers = {};
    if (!obj.inventoryRequests || typeof obj.inventoryRequests !== 'object') obj.inventoryRequests = {};
    if (!obj.dailyCounters || typeof obj.dailyCounters !== 'object') obj.dailyCounters = {};
    return obj;
  }

  _sanitizeBusinessSnapshot(business) {
    const b = business && typeof business === 'object' ? business : {};
    let logo = typeof b.logo === 'string' ? b.logo.trim() : '';
    // Avoid embedding large base64 data URLs into every invoice snapshot
    if (logo.startsWith('data:') && logo.length > 2048) {
      logo = '';
    }
    return {
      businessName: b.businessName || '',
      logo,
      address: b.address || '',
      gstNumber: b.gstNumber || '',
      gstPercentage: b.gstPercentage !== undefined ? b.gstPercentage : 5,
      phone: b.phone || '',
      invoiceFooter: b.invoiceFooter || ''
    };
  }

  _getPageRole() {
    try {
      const path = decodeURIComponent(window.location.pathname || '').toLowerCase();
      if (/\/admin(\.html)?$/.test(path)) return 'admin';
      if (/\/manager(\.html)?$/.test(path)) return 'manager';
      if (/\/customer(\.html)?$/.test(path)) return 'customer';
      if (path === '' || path === '/' || /\/index(\.html)?$/.test(path) || /landing.*\.html$/.test(path)) {
        return 'landing';
      }
    } catch (e) {}
    return 'all';
  }

  _getNodesToSync() {
    const allNodes = [
      { path: '/businessProfile', key: 'businessProfile', isArray: false },
      { path: '/landingConfig', key: 'landingConfig', isArray: false },
      { path: '/categories', key: 'categories', isArray: true },
      { path: '/tables', key: 'tables', isArray: false },
      { path: '/products', key: 'products', isArray: false },
      { path: '/inventory', key: 'inventory', isArray: false },
      { path: '/inventoryMovements', key: 'inventoryMovements', isArray: false },
      { path: '/capital', key: 'capital', isArray: false },
      { path: '/expenses', key: 'expenses', isArray: false },
      { path: '/managers', key: 'managers', isArray: false },
      { path: '/diningSessions', key: 'diningSessions', isArray: false },
      { path: '/orders', key: 'orders', isArray: false },
      { path: '/kots', key: 'kots', isArray: false },
      { path: '/invoices', key: 'invoices', isArray: false },
      { path: '/payments', key: 'payments', isArray: false },
      { path: '/customers', key: 'customers', isArray: false },
      { path: '/inventoryRequests', key: 'inventoryRequests', isArray: false },
      { path: '/dailyCounters', key: 'dailyCounters', isArray: false }
    ];

    const role = this._getPageRole();
    const roleKeys = {
      landing: new Set(['businessProfile', 'landingConfig', 'managers']),
      customer: new Set([
        'businessProfile', 'categories', 'tables', 'products',
        'diningSessions', 'orders', 'invoices', 'customers'
      ]),
      manager: new Set([
        'businessProfile', 'categories', 'tables', 'products',
        'inventory', 'inventoryMovements', 'managers',
        'diningSessions', 'orders', 'kots', 'invoices',
        'payments', 'customers', 'inventoryRequests', 'dailyCounters'
      ])
    };

    const allowed = roleKeys[role];
    return allowed ? allNodes.filter(n => allowed.has(n.key)) : allNodes;
  }

  initLocalStorage() {
    // Purge obsolete legacy storage keys to free localStorage space
    try {
      localStorage.removeItem('AG_RESTAURANT_POS_DATA_V1');
      localStorage.removeItem('AG_RESTAURANT_POS_DATA');
      localStorage.removeItem('AG_RESTAURANT_DATA');
    } catch (e) {}

    let parsed = null;
    try {
      const raw = localStorage.getItem(this.STORAGE_KEY);
      if (raw) {
        parsed = JSON.parse(raw);
      }
      this._cache = this._ensureCollections(parsed || this._createEmptyStore());
      this._healTables(this._cache, false);

      // Immediately compact oversized existing localStorage cache on load
      if (!raw || raw.length * 2 > this.MAX_PERSIST_BYTES) {
        this._persistToLocalStorage();
      }
    } catch (e) {
      console.warn('LocalStorage read/init fallback to memory:', e);
      this._cache = this._ensureCollections(this._createEmptyStore());
      this._persistToLocalStorage();
    }
  }

  _filterRecentMap(mapObj, cutoffTs, keepFn = null, maxEntries = 0) {
    if (!mapObj || typeof mapObj !== 'object') return {};
    const entries = Object.entries(mapObj);
    const kept = [];
    for (let i = 0; i < entries.length; i++) {
      const [id, rec] = entries[i];
      if (!rec || typeof rec !== 'object') continue;
      const ts = Number(rec.updatedAt || rec.completedAt || rec.createdAt || rec.paidAt || rec.startedAt || rec.lastVisit || 0);
      if ((keepFn && keepFn(rec)) || ts >= cutoffTs) {
        kept.push([id, rec, ts]);
      }
    }
    if (maxEntries > 0 && kept.length > maxEntries) {
      // Prioritize items matched by keepFn, then most recent timestamps
      kept.sort((a, b) => {
        const aKeep = keepFn && keepFn(a[1]) ? 1 : 0;
        const bKeep = keepFn && keepFn(b[1]) ? 1 : 0;
        if (aKeep !== bKeep) return bKeep - aKeep;
        return b[2] - a[2];
      });
      kept.length = maxEntries;
    }
    const out = {};
    for (let i = 0; i < kept.length; i++) {
      out[kept[i][0]] = kept[i][1];
    }
    return out;
  }

  _compactInvoices(invoicesObj, cutoffTs, maxEntries = 0) {
    const filtered = this._filterRecentMap(invoicesObj, cutoffTs, null, maxEntries);
    const out = {};
    Object.entries(filtered).forEach(([id, inv]) => {
      if (inv && inv.businessSnapshot && typeof inv.businessSnapshot.logo === 'string' && inv.businessSnapshot.logo.startsWith('data:') && inv.businessSnapshot.logo.length > 2048) {
        out[id] = {
          ...inv,
          businessSnapshot: this._sanitizeBusinessSnapshot(inv.businessSnapshot)
        };
      } else {
        out[id] = inv;
      }
    });
    return out;
  }

  _buildPersistSnapshot(level = 'normal') {
    const data = this._cache || this._createEmptyStore();
    const role = this._getPageRole();
    const isActiveSession = (s) => s.status === 'ACTIVE' || s.status === 'WAITING_FOR_SETTLEMENT';
    const isOpenOrder = (o) => ['PENDING_MANAGER_APPROVAL', 'PENDING', 'APPROVED', 'SENT_TO_KITCHEN', 'PREPARING', 'READY', 'SERVED'].includes(o.status);
    const isOpenKot = (k) => ['SENT_TO_KITCHEN', 'PREPARING', 'READY'].includes(k.status);

    // Strip huge base64 strings from cached businessProfile only if strictly needed
    const safeProfile = data.businessProfile || {};
    const safeLanding = (role === 'landing' || role === 'admin' || role === 'all') ? (data.landingConfig || {}) : {};

    if (level === 'minimal') {
      return {
        businessProfile: this._sanitizeBusinessSnapshot(safeProfile),
        categories: data.categories || [],
        tables: data.tables || {},
        products: data.products || {},
        managers: data.managers || {},
        dailyCounters: data.dailyCounters || {},
        diningSessions: this._filterRecentMap(data.diningSessions, Infinity, isActiveSession),
        orders: this._filterRecentMap(data.orders, Infinity, isOpenOrder),
        kots: this._filterRecentMap(data.kots, Infinity, isOpenKot)
      };
    }

    const now = new Date();
    const startOfToday = new Date(now.getFullYear(), now.getMonth(), now.getDate(), 0, 0, 0, 0).getTime();
    const cutoff = level === 'today'
      ? startOfToday
      : Date.now() - this.RETENTION_DAYS * 24 * 60 * 60 * 1000;

    const maxHist = level === 'today' ? 150 : 400;

    if (role === 'landing') {
      return {
        businessProfile: safeProfile,
        landingConfig: safeLanding,
        managers: data.managers || {}
      };
    }

    const snapshot = {
      businessProfile: safeProfile,
      categories: data.categories || [],
      tables: data.tables || {},
      products: data.products || {},
      dailyCounters: data.dailyCounters || {},
      diningSessions: this._filterRecentMap(data.diningSessions, cutoff, isActiveSession, maxHist),
      orders: this._filterRecentMap(data.orders, cutoff, isOpenOrder, maxHist),
      invoices: this._compactInvoices(data.invoices, cutoff, maxHist),
      customers: this._filterRecentMap(data.customers, cutoff, null, level === 'today' ? 100 : 300)
    };

    if (role !== 'customer') {
      snapshot.kots = this._filterRecentMap(data.kots, cutoff, isOpenKot, maxHist);
      snapshot.payments = this._filterRecentMap(data.payments, cutoff, null, maxHist);
      snapshot.inventory = data.inventory || {};
      snapshot.inventoryMovements = this._filterRecentMap(data.inventoryMovements, cutoff, null, level === 'today' ? 100 : 250);
      snapshot.inventoryRequests = data.inventoryRequests || {};
      snapshot.managers = data.managers || {};
    }

    if (role === 'admin' || role === 'all') {
      snapshot.landingConfig = safeLanding;
      snapshot.expenses = this._filterRecentMap(data.expenses, cutoff, null, maxHist);
      snapshot.capital = this._filterRecentMap(data.capital, cutoff, null, maxHist);
    }

    return snapshot;
  }

  _schedulePersist() {
    this._persistDirty = true;
    if (this._persistTimer) return;
    this._persistTimer = setTimeout(() => {
      this._persistTimer = null;
      this._persistToLocalStorage();
    }, 150);
  }

  _persistToLocalStorage() {
    if (this._persistTimer) {
      clearTimeout(this._persistTimer);
      this._persistTimer = null;
    }
    this._persistDirty = false;

    const levels = ['normal', 'today', 'minimal'];
    for (let i = 0; i < levels.length; i++) {
      const level = levels[i];
      try {
        const serialized = JSON.stringify(this._buildPersistSnapshot(level));
        // If this snapshot is still over target budget and a tighter level exists, skip straight to tighter level
        if (i < levels.length - 1 && serialized.length * 2 > this.MAX_PERSIST_BYTES) {
          continue;
        }
        localStorage.setItem(this.STORAGE_KEY, serialized);
        this._storageQuotaExceeded = false;
        this._quotaWarned = false;
        return true;
      } catch (err) {
        const isQuota = err && (
          err.name === 'QuotaExceededError' ||
          err.name === 'NS_ERROR_DOM_QUOTA_REACHED' ||
          err.code === 22 ||
          err.code === 1014
        );
        if (!isQuota) {
          console.warn('LocalStorage persist warning:', err);
          return false;
        }
        this._storageQuotaExceeded = true;
        // Clear stale oversized value before retrying a smaller snapshot
        if (i === 0) {
          try { localStorage.removeItem(this.STORAGE_KEY); } catch (e) {}
        }
      }
    }

    if (!this._quotaWarned) {
      this._quotaWarned = true;
      console.warn('LocalStorage quota exceeded — running smoothly from in-memory cache + Firebase RTDB.');
    }
    return false;
  }

  getStorageUsage() {
    const raw = (() => {
      try { return localStorage.getItem(this.STORAGE_KEY) || ''; } catch (e) { return ''; }
    })();
    const memory = Object.entries(this._cache || {}).map(([key, val]) => {
      let bytes = 0;
      try { bytes = JSON.stringify(val).length * 2; } catch (e) {}
      return {
        collection: key,
        count: Array.isArray(val) ? val.length : Object.keys(val || {}).length,
        memoryKB: +(bytes / 1024).toFixed(1)
      };
    }).sort((a, b) => b.memoryKB - a.memoryKB);

    return {
      localStorageMB: +((raw.length * 2) / 1024 / 1024).toFixed(3),
      pageRole: this._getPageRole(),
      quotaDegraded: this._storageQuotaExceeded,
      memoryBreakdown: memory
    };
  }

  _healTables(data, pushToFirebase = false) {
    if (!data || !data.tables || typeof data.tables !== 'object') return false;
    const sessions = data.diningSessions || {};
    let healed = false;
    Object.values(data.tables).forEach(t => {
      if (t && t.status !== 'AVAILABLE') {
        const sess = t.currentSessionId ? sessions[t.currentSessionId] : null;
        if (!sess || sess.status === 'COMPLETED' || sess.status === 'FORCE_FREED' || sess.status === 'CANCELLED') {
          t.status = 'AVAILABLE';
          t.currentSessionId = null;
          healed = true;
          if (pushToFirebase && window.firebaseDB) {
            try {
              window.firebaseDB.ref(`/tables/${t.tableId}`).set(t).catch(() => {});
            } catch (e) {}
          }
        }
      }
    });
    return healed;
  }

  // Returns the next sequential number for 'kot' or 'bill', resetting to 1 each calendar day across the entire cafe.
  _nextDailyCounter(type, targetData = null) {
    const data = targetData || this.getData();
    if (!data.dailyCounters || typeof data.dailyCounters !== 'object') {
      data.dailyCounters = {};
    }

    // Determine today's local date key (YYYY-MM-DD) based on client local calendar midnight
    const now = new Date();
    const year = now.getFullYear();
    const month = String(now.getMonth() + 1).padStart(2, '0');
    const day = String(now.getDate()).padStart(2, '0');
    const todayKey = `${year}-${month}-${day}`;
    const counterKey = `${type}_${todayKey}`;

    // Clean up older keys
    Object.keys(data.dailyCounters).forEach(k => {
      if (!k.endsWith(todayKey)) delete data.dailyCounters[k];
    });

    // Authoritative check against today's existing records to prevent any duplicate/reset bug
    const startOfToday = new Date(year, now.getMonth(), now.getDate(), 0, 0, 0, 0).getTime();
    let maxExisting = 0;

    if (type === 'kot' && data.kots) {
      Object.values(data.kots).forEach(k => {
        if (k && (k.createdAt || 0) >= startOfToday) {
          if (typeof k.kotNumber === 'number' && k.kotNumber > maxExisting) {
            maxExisting = k.kotNumber;
          } else if (k.kotDisplayNumber) {
            const match = String(k.kotDisplayNumber).match(/KOT-(\d+)/i);
            if (match) {
              const num = parseInt(match[1], 10);
              if (num > maxExisting) maxExisting = num;
            }
          }
        }
      });
    } else if (type === 'bill' && data.invoices) {
      Object.values(data.invoices).forEach(inv => {
        if (inv && (inv.createdAt || 0) >= startOfToday) {
          if (typeof inv.billNumber === 'number' && inv.billNumber > maxExisting) {
            maxExisting = inv.billNumber;
          } else if (inv.billDisplayNumber) {
            const match = String(inv.billDisplayNumber).match(/(\d+)$/);
            if (match) {
              const num = parseInt(match[1], 10);
              if (num > maxExisting) maxExisting = num;
            }
          }
        }
      });
    }

    const next = maxExisting + 1;
    data.dailyCounters[counterKey] = next;

    // Avoid redundant full-store save when caller passes its working data object and saves right after
    if (!targetData) {
      this.saveData(data, ['dailyCounters']);
    }

    // Sync counter to Firebase RTDB so all devices stay in sync
    if (window.firebaseDB) {
      try {
        window.firebaseDB.ref(`/dailyCounters/${counterKey}`).set(next).catch(() => {});
      } catch (e) {}
    }

    return next;
  }

  initFirebaseSync() {
    const setupListeners = async () => {
      if (!window.firebaseDB) return;

      if (window.firebaseAuth && !window.firebaseAuth.currentUser) {
        try { await window.firebaseAuth.signInAnonymously(); } catch (e) {}
      }

      // Granular Node Sync Helper scoped to the active page's required collections.
      // Updates the in-memory store immediately and schedules a debounced, quota-safe localStorage persist.
      const syncNode = (nodePath, nodeKey, isArray = false) => {
        window.firebaseDB.ref(nodePath).on('value', (snapshot) => {
          const val = snapshot.val();
          this.isRemoteUpdate = true;
          try {
            const current = this.getData();
            if (isArray) {
              current[nodeKey] = Array.isArray(val) ? val : (val && typeof val === 'object' ? Object.values(val) : []);
            } else {
              current[nodeKey] = (val && typeof val === 'object') ? val : {};
            }

            const changedNodes = [nodeKey];
            if (nodeKey === 'tables' || nodeKey === 'diningSessions') {
              if (this._healTables(current, false) && nodeKey !== 'tables') {
                changedNodes.push('tables');
              }
            }

            this._schedulePersist();
            this.notifyListeners(changedNodes);
          } catch (err) {
            console.warn(`Sync processing error [${nodePath}]:`, err);
          } finally {
            this.isRemoteUpdate = false;
          }
        }, (error) => {
          console.warn(`Firebase RTDB sync listener [${nodePath}] notice:`, error);
        });
      };

      const nodes = this._getNodesToSync();
      nodes.forEach(n => syncNode(n.path, n.key, n.isArray));
    };

    if (window.firebaseDB) {
      setupListeners();
    } else {
      window.addEventListener('load', () => setTimeout(setupListeners, 500));
    }
  }

  getData() {
    if (!this._cache) {
      this._cache = this._ensureCollections(this._createEmptyStore());
    }
    return this._cache;
  }

  saveData(data, changedNodes = null) {
    this._cache = this._ensureCollections(data);
    this._schedulePersist();
    this.notifyListeners(changedNodes);
  }

  subscribe(node, callback) {
    if (!this.listeners[node]) this.listeners[node] = [];
    this.listeners[node].push(callback);
    callback(this.getNodeData(node));
  }

  notifyListeners(changedNodes = null) {
    if (Array.isArray(changedNodes) && changedNodes.length > 0) {
      changedNodes.forEach(n => this._pendingNotifyNodes.add(n));
    } else {
      this._notifyAll = true;
    }

    if (this._notifyScheduled) return;
    this._notifyScheduled = true;
    const trigger = () => {
      this._notifyScheduled = false;
      const notifyAll = this._notifyAll;
      const nodesToNotify = notifyAll
        ? Object.keys(this.listeners)
        : Array.from(this._pendingNotifyNodes);
      this._notifyAll = false;
      this._pendingNotifyNodes.clear();

      const data = this.getData();
      nodesToNotify.forEach(node => {
        const cbs = this.listeners[node];
        if (!cbs || cbs.length === 0) return;
        const nodeData = data[node] || {};
        cbs.forEach(cb => {
          try { cb(nodeData); } catch (e) { console.error("Listener error:", e); }
        });
      });
    };

    if (typeof queueMicrotask === 'function') {
      queueMicrotask(trigger);
    } else {
      setTimeout(trigger, 0);
    }
  }

  getNodeData(node) {
    const data = this.getData();
    return data[node] || {};
  }

  // --- BUSINESS PROFILE ---
  getBusinessProfile() {
    const profile = this.getData().businessProfile;
    if (profile && profile.businessName) return profile;
    return (window.SEED_DATA && window.SEED_DATA.businessProfile) ? window.SEED_DATA.businessProfile : {};
  }

  async updateBusinessProfile(profile) {
    const data = this.getData();
    const updatedProfile = { ...data.businessProfile, ...profile, updatedAt: Date.now() };
    data.businessProfile = updatedProfile;
    this.saveData(data);

    let firebaseSuccess = false;
    if (window.firebaseDB) {
      try {
        if (window.firebaseAuth && !window.firebaseAuth.currentUser) {
          try { await window.firebaseAuth.signInAnonymously(); } catch(e) {}
        }
        await window.firebaseDB.ref('/businessProfile').set(updatedProfile);
        firebaseSuccess = true;
      } catch (err) {
        console.error("Firebase RTDB businessProfile push error:", err);
      }
    }

    this.notifyListeners();
    return { profile: updatedProfile, firebaseSuccess };
  }

  // --- LANDING PAGE CONFIG ---
  getLandingPageConfig() {
    const stored = this.getData().landingConfig;
    if (stored && stored.brandName) return stored;
    return (window.SEED_DATA && window.SEED_DATA.landingConfig) ? window.SEED_DATA.landingConfig : {};
  }

  async saveLandingPageConfig(configData) {
    const data = this.getData();
    const updatedConfig = { ...data.landingConfig, ...configData, updatedAt: Date.now() };
    data.landingConfig = updatedConfig;
    this.saveData(data);

    let firebaseSuccess = false;
    if (window.firebaseDB) {
      try {
        if (window.firebaseAuth && !window.firebaseAuth.currentUser) {
          try { await window.firebaseAuth.signInAnonymously(); } catch(e) {}
        }
        await window.firebaseDB.ref('/landingConfig').set(updatedConfig);
        firebaseSuccess = true;
      } catch (err) {
        console.error("Firebase RTDB landingConfig push error:", err);
      }
    }

    this.notifyListeners();
    return { config: updatedConfig, firebaseSuccess };
  }

  // --- TABLES ---
  getTables() {
    const tablesObj = this.getData().tables || {};
    return Object.values(tablesObj).sort((a,b) => (a.tableNumber || '').localeCompare(b.tableNumber || ''));
  }

  getTable(tableId) {
    return (this.getData().tables || {})[tableId] || null;
  }

  addTable(tableNumber) {
    const data = this.getData();
    const tableId = 'tbl_' + Date.now().toString(36) + Math.random().toString(36).substring(2, 6);
    const newTable = {
      tableId,
      tableNumber,
      status: 'AVAILABLE',
      isActive: true,
      currentSessionId: null
    };
    data.tables[tableId] = newTable;
    this.saveData(data);
    if (window.firebaseDB) {
      window.firebaseDB.ref(`/tables/${tableId}`).set(newTable).catch(e => console.warn(e));
    }
    return newTable;
  }

  updateTable(tableId, updates) {
    const data = this.getData();
    if (data.tables[tableId]) {
      data.tables[tableId] = { ...data.tables[tableId], ...updates };
      this.saveData(data);
      if (window.firebaseDB) {
        window.firebaseDB.ref(`/tables/${tableId}`).set(data.tables[tableId]).catch(e => console.warn(e));
      }
    }
  }

  deleteTable(tableId) {
    const data = this.getData();
    const table = data.tables[tableId];
    if (table && table.status !== 'AVAILABLE') {
      throw new Error("Cannot delete table while it has an active or waiting session.");
    }
    delete data.tables[tableId];
    this.saveData(data);
    if (window.firebaseDB) {
      window.firebaseDB.ref(`/tables/${tableId}`).remove().catch(e => console.warn(e));
    }
  }

  freeTable(tableId) {
    const data = this.getData();
    const table = data.tables[tableId];
    if (table) {
      const sessionId = table.currentSessionId;
      if (sessionId && data.diningSessions[sessionId]) {
        data.diningSessions[sessionId].status = 'COMPLETED';
        data.diningSessions[sessionId].completedAt = Date.now();
      }
      table.status = 'AVAILABLE';
      table.currentSessionId = null;
      this.saveData(data);

      if (window.firebaseDB) {
        try {
          window.firebaseDB.ref(`/tables/${tableId}`).set(table).catch(e => {});
          if (sessionId && data.diningSessions[sessionId]) {
            window.firebaseDB.ref(`/diningSessions/${sessionId}`).set(data.diningSessions[sessionId]).catch(e => {});
          }
        } catch(e) {}
      }

      this.notifyListeners();
    }
  }

  /**
   * Force-free a table by manager override.
   * Marks the active session as FORCE_FREED (not COMPLETED) so the customer app
   * can distinguish between a normal bill settlement and a manager eviction.
   * Cancels any open/pending KOTs for the session, clears the table, and syncs live to Firebase.
   */
  forceFreeTables(tableId) {
    const data = this.getData();
    const table = data.tables[tableId];
    if (!table) return { success: false, message: 'Table not found.' };

    const sessionId = table.currentSessionId;

    if (sessionId && data.diningSessions[sessionId]) {
      const session = data.diningSessions[sessionId];
      session.status = 'FORCE_FREED';
      session.completedAt = Date.now();
      session.forcedFreeAt = Date.now();

      // Cancel any open KOTs for this session so kitchen is not confused
      const orders = Object.values(data.orders || {}).filter(o => o.sessionId === sessionId);
      orders.forEach(order => {
        if (['PENDING', 'APPROVED', 'SENT_TO_KITCHEN', 'PREPARING'].includes(order.status)) {
          data.orders[order.orderId].status = 'CANCELLED';
          data.orders[order.orderId].cancelledAt = Date.now();
          data.orders[order.orderId].cancelReason = 'Table force-freed by manager';
        }
      });
    }

    table.status = 'AVAILABLE';
    table.currentSessionId = null;
    this.saveData(data);

    if (window.firebaseDB) {
      try {
        window.firebaseDB.ref(`/tables/${tableId}`).set(table).catch(e => {});
        if (sessionId && data.diningSessions[sessionId]) {
          window.firebaseDB.ref(`/diningSessions/${sessionId}`).set(data.diningSessions[sessionId]).catch(e => {});
        }
        const sessionOrders = Object.values(data.orders || {}).filter(o => o.sessionId === sessionId);
        sessionOrders.forEach(o => {
          window.firebaseDB.ref(`/orders/${o.orderId}`).set(o).catch(e => {});
        });
      } catch(e) {}
    }

    this.notifyListeners();
    return { success: true, sessionId };
  }

  // --- CUSTOMER & DINING SESSIONS ---
  findActiveCustomerSession(mobileNumber) {
    const sessions = Object.values(this.getData().diningSessions || {});
    return sessions.find(s => s.customerMobile === mobileNumber && (s.status === 'ACTIVE' || s.status === 'WAITING_FOR_SETTLEMENT'));
  }

  createDiningSession(tableId, customerName, customerMobile) {
    const data = this.getData();
    const isWalkinNoTable = !tableId;
    const table = isWalkinNoTable ? null : data.tables[tableId];

    if (!isWalkinNoTable) {
      if (!table || !table.isActive) {
        throw new Error("Table is invalid or inactive.");
      }

      if (table.status !== 'AVAILABLE') {
        throw new Error("This table is currently occupied by another guest.");
      }
    }

    const cleanName = (customerName && customerName.trim()) ? customerName.trim() : "Walk-in Guest";
    const cleanMobile = (customerMobile && customerMobile.trim().length >= 10) 
      ? customerMobile.trim() 
      : ("99999" + Math.floor(10000 + Math.random() * 90000));

    // Only check active duplicate sessions for table-based sessions with real mobile numbers
    if (!isWalkinNoTable && cleanMobile && !cleanMobile.startsWith('99999')) {
      const activeExisting = this.findActiveCustomerSession(cleanMobile);
      if (activeExisting) {
        const SIX_HOURS = 6 * 60 * 60 * 1000;
        const sessionStartTime = activeExisting.startedAt || activeExisting.createdAt || 0;
        const isStale = (Date.now() - sessionStartTime) > SIX_HOURS;

        if (isStale || activeExisting.tableId !== tableId) {
          // Auto-expire stale past session or close previous table session so customer is never locked out
          if (data.diningSessions && data.diningSessions[activeExisting.sessionId]) {
            data.diningSessions[activeExisting.sessionId].status = 'COMPLETED';
            data.diningSessions[activeExisting.sessionId].completedAt = Date.now();
          }
          activeExisting.status = 'COMPLETED';
          activeExisting.completedAt = Date.now();

          if (activeExisting.tableId && data.tables[activeExisting.tableId] && data.tables[activeExisting.tableId].currentSessionId === activeExisting.sessionId) {
            data.tables[activeExisting.tableId].status = 'AVAILABLE';
            data.tables[activeExisting.tableId].currentSessionId = null;
            if (window.firebaseDB) {
              window.firebaseDB.ref(`/tables/${activeExisting.tableId}`).set(data.tables[activeExisting.tableId]).catch(e => {});
            }
          }
          if (window.firebaseDB) {
            window.firebaseDB.ref(`/diningSessions/${activeExisting.sessionId}`).set(data.diningSessions[activeExisting.sessionId] || activeExisting).catch(e => {});
          }
        } else if (activeExisting.tableId === tableId) {
          // Reconnect to active session on the same table
          table.status = 'OCCUPIED';
          table.currentSessionId = activeExisting.sessionId;
          this.saveData(data, ['tables']);
          if (window.firebaseDB) {
            window.firebaseDB.ref(`/tables/${tableId}`).set(table).catch(e => {});
          }
          return activeExisting;
        }
      }
    }

    const customerId = 'cust_' + cleanMobile;
    const sessionId = 'sess_' + Date.now().toString(36) + Math.random().toString(36).substring(2, 6);

    const newSession = {
      sessionId,
      tableId: table ? tableId : null,
      tableNumber: table ? table.tableNumber : 'Walk-in',
      customerId,
      customerName: cleanName,
      customerMobile: cleanMobile,
      status: 'ACTIVE',
      startedAt: Date.now(),
      completedAt: null
    };

    if (!data.customers) data.customers = {};
    if (!data.diningSessions) data.diningSessions = {};
    if (!data.tables) data.tables = {};

    const existingCust = data.customers[customerId] || {};
    const customerRecord = {
      ...existingCust,
      customerId,
      name: cleanName,
      mobile: cleanMobile,
      createdAt: existingCust.createdAt || Date.now(),
      lastVisit: Date.now()
    };
    data.customers[customerId] = customerRecord;

    data.diningSessions[sessionId] = newSession;
    const changedNodes = ['diningSessions', 'customers'];
    if (table && data.tables[tableId]) {
      data.tables[tableId].status = 'OCCUPIED';
      data.tables[tableId].currentSessionId = sessionId;
      changedNodes.push('tables');
    }

    this.saveData(data, changedNodes);

    if (window.firebaseDB) {
      try {
        window.firebaseDB.ref(`/diningSessions/${sessionId}`).set(newSession);
        if (table && data.tables[tableId]) {
          window.firebaseDB.ref(`/tables/${tableId}`).set(data.tables[tableId]);
        }
        window.firebaseDB.ref(`/customers/${customerId}`).set(customerRecord);
      } catch(e) {
        console.warn("Firebase RTDB session push warning:", e);
      }
    }

    return newSession;
  }

  updateSessionCustomer(sessionId, customerName, customerMobile) {
    const data = this.getData();
    if (!data.diningSessions) data.diningSessions = {};
    if (!data.customers) data.customers = {};
    const sess = data.diningSessions[sessionId];
    if (sess) {
      if (customerName && customerName.trim()) sess.customerName = customerName.trim();
      if (customerMobile && customerMobile.trim()) sess.customerMobile = customerMobile.trim();
      
      const custId = sess.customerId;
      if (custId && data.customers[custId]) {
        if (customerName && customerName.trim()) data.customers[custId].name = customerName.trim();
        if (customerMobile && customerMobile.trim()) data.customers[custId].mobile = customerMobile.trim();
      }
      
      this.saveData(data);

      if (window.firebaseDB) {
        try {
          window.firebaseDB.ref(`/diningSessions/${sessionId}`).set(sess);
          if (custId && data.customers[custId]) {
            window.firebaseDB.ref(`/customers/${custId}`).set(data.customers[custId]);
          }
        } catch(e) {}
      }
    }
  }

  getSession(sessionId) {
    return (this.getData().diningSessions || {})[sessionId] || null;
  }

  // --- PRODUCTS ---
  getProducts() {
    return Object.values(this.getData().products || {}).sort((a,b) => a.foodName.localeCompare(b.foodName));
  }

  getCategories() {
    const cats = this.getData().categories;
    if (Array.isArray(cats) && cats.length > 0) return cats;
    return (window.SEED_DATA && window.SEED_DATA.categories) ? window.SEED_DATA.categories : [];
  }

  addCategory(categoryName) {
    const data = this.getData();
    if (!data.categories) data.categories = [];
    if (!data.categories.includes(categoryName)) {
      data.categories.push(categoryName);
      this.saveData(data);
      if (window.firebaseDB) {
        window.firebaseDB.ref('/categories').set(data.categories).catch(e => console.warn(e));
      }
    }
  }

  async saveProduct(prodData) {
    const data = this.getData();
    if (!data.products) data.products = {};
    const productId = prodData.productId || 'prod_' + Date.now().toString(36) + Math.random().toString(36).substring(2, 6);
    const existing = data.products[productId] || {};
    
    // Normalize image URL: trim, remove accidental consecutive slashes in the path while preserving https://
    let cleanImageUrl = (prodData.imageUrl || '').trim();
    if (cleanImageUrl) {
      cleanImageUrl = cleanImageUrl.replace(/([^:])\/\/+/g, '$1/');
    } else {
      cleanImageUrl = 'https://images.unsplash.com/photo-1546069901-ba9599a7e63c?w=500&auto=format&fit=crop&q=80';
    }

    const product = {
      ...existing,
      ...prodData,
      productId,
      imageUrl: cleanImageUrl,
      price: parseFloat(prodData.price || 0),
      inventoryQuantity: parseInt(prodData.inventoryQuantity || 0),
      lowStockThreshold: parseInt(prodData.lowStockThreshold || 5),
      updatedAt: Date.now()
    };

    if (!existing.createdAt) product.createdAt = Date.now();

    data.products[productId] = product;
    this.saveData(data);

    if (window.firebaseDB) {
      try {
        if (window.firebaseAuth && !window.firebaseAuth.currentUser) {
          try { await window.firebaseAuth.signInAnonymously(); } catch(e) {}
        }
        await window.firebaseDB.ref(`/products/${productId}`).set(product);
      } catch (err) {
        console.warn("Firebase RTDB product push warning:", err);
      }
    }

    this.notifyListeners();
    return product;
  }

  async deleteProduct(productId) {
    if (!productId) return;
    const data = this.getData();
    if (data.products && data.products[productId]) {
      delete data.products[productId];
      this.saveData(data);
    }

    if (window.firebaseDB) {
      try {
        await window.firebaseDB.ref(`/products/${productId}`).remove();
      } catch (err) {
        console.warn("Firebase RTDB product remove warning:", err);
      }
    }

    this.notifyListeners();
  }

  toggleProductAvailability(productId) {
    const data = this.getData();
    if (data.products && data.products[productId]) {
      data.products[productId].isAvailable = !data.products[productId].isAvailable;
      data.products[productId].updatedAt = Date.now();
      this.saveData(data);

      if (window.firebaseDB) {
        try {
          window.firebaseDB.ref(`/products/${productId}`).set(data.products[productId]).catch(err => {
            console.warn("Firebase RTDB product availability sync warning:", err);
          });
        } catch(e) {}
      }

      this.notifyListeners();
      return data.products[productId];
    }
    return null;
  }

  setAllProductsAvailability(isAvailable = true) {
    const data = this.getData();
    if (data.products) {
      Object.keys(data.products).forEach(id => {
        data.products[id].isAvailable = isAvailable;
        data.products[id].updatedAt = Date.now();
        if (window.firebaseDB) {
          try {
            window.firebaseDB.ref(`/products/${id}`).set(data.products[id]).catch(e => {});
          } catch(e) {}
        }
      });
      this.saveData(data);
      this.notifyListeners();
    }
  }

  // --- ORDERS ---
  createOrder(sessionId, items) {
    const data = this.getData();
    const session = data.diningSessions[sessionId];

    if (!session || session.status !== 'ACTIVE') {
      throw new Error("Dining session is not active. Cannot place orders.");
    }

    if (!items || items.length === 0) {
      throw new Error("Cart is empty.");
    }

    // Live out-of-stock guard
    items.forEach(item => {
      const prod = data.products ? data.products[item.productId] : null;
      if (prod && prod.isAvailable === false) {
        throw new Error(`"${item.foodName}" is currently out of stock. Please remove it from your cart.`);
      }
    });

    const business = this.getBusinessProfile();
    const orderId = 'ord_' + Date.now().toString(36) + Math.random().toString(36).substring(2, 6);

    let subtotal = 0;
    const formattedItems = items.map(item => {
      const itemSubtotal = item.price * item.quantity;
      subtotal += itemSubtotal;
      return {
        productId: item.productId,
        foodName: item.foodName,
        price: item.price,
        quantity: item.quantity,
        subtotal: itemSubtotal
      };
    });

    const gst = Math.round((subtotal * (business.gstPercentage / 100)) * 100) / 100;
    const total = Math.round((subtotal + gst) * 100) / 100;

    const newOrder = {
      orderId,
      sessionId,
      tableId: session.tableId,
      tableNumber: session.tableNumber,
      customerId: session.customerId,
      customerName: session.customerName,
      items: formattedItems,
      subtotal,
      gst,
      total,
      status: 'PENDING_MANAGER_APPROVAL',
      createdAt: Date.now()
    };

    data.orders[orderId] = newOrder;
    this.saveData(data, ['orders']);

    if (window.firebaseDB) {
      try {
        window.firebaseDB.ref(`/orders/${orderId}`).set(newOrder).catch(e => console.warn(e));
        if (session.tableId && data.tables[session.tableId]) {
          window.firebaseDB.ref(`/tables/${session.tableId}`).set(data.tables[session.tableId]).catch(e => {});
        }
      } catch(e) {}
    }

    return newOrder;
  }

  getOrders(filters = {}) {
    let raw = Object.values(this.getData().orders || {});
    const map = new Map();
    raw.forEach(o => {
      if (!o || !o.orderId) return;
      if (!map.has(o.orderId) || (o.updatedAt || 0) > (map.get(o.orderId).updatedAt || 0)) {
        map.set(o.orderId, o);
      }
    });
    let orders = Array.from(map.values());
    if (filters.sessionId) {
      orders = orders.filter(o => o.sessionId === filters.sessionId);
    }
    if (filters.status) {
      orders = orders.filter(o => o.status === filters.status);
    }
    return orders.sort((a,b) => (b.createdAt || 0) - (a.createdAt || 0));
  }

  approveOrder(orderId, managerName = 'Cafe Manager') {
    const data = this.getData();
    if (!data.orders) data.orders = {};
    if (!data.kots) data.kots = {};
    if (!data.inventory) data.inventory = {};
    if (!data.inventoryMovements) data.inventoryMovements = {};

    const order = data.orders[orderId];
    if (!order) throw new Error("Order not found.");

    order.status = 'APPROVED';
    order.approvedAt = Date.now();
    order.approvedBy = managerName;

    // Create KOT Ticket automatically
    const kotId = 'kot_' + Date.now().toString(36) + Math.random().toString(36).substring(2, 6);
    const kotNumber = this._nextDailyCounter('kot', data); // e.g. 1, 2, 3 — resets daily
    const kotDisplayNumber = `KOT-${String(kotNumber).padStart(3, '0')}`;
    order.kotId = kotId;
    order.kotNumber = kotNumber;
    const newKot = {
      kotId,
      kotNumber,
      kotDisplayNumber,
      orderId: order.orderId,
      sessionId: order.sessionId,
      tableNumber: order.tableNumber,
      customerName: order.customerName,
      items: order.items,
      status: 'SENT_TO_KITCHEN',
      createdAt: Date.now()
    };
    data.kots[kotId] = newKot;

    // Deduct linked inventory stock if applicable
    order.items.forEach(item => {
      const prod = data.products ? data.products[item.productId] : null;
      if (prod && prod.inventoryLinked && prod.inventoryId && data.inventory && data.inventory[prod.inventoryId]) {
        const inv = data.inventory[prod.inventoryId];
        inv.currentQuantity = Math.max(0, inv.currentQuantity - item.quantity);
        
        const movId = 'mov_' + Date.now().toString(36) + Math.random().toString(36).substring(2, 6);
        data.inventoryMovements[movId] = {
          movementId: movId,
          inventoryId: inv.inventoryId,
          type: 'SALE',
          quantity: item.quantity,
          reason: `Auto deduct for Order #${order.orderId.substring(4, 9)}`,
          createdBy: managerName,
          createdAt: Date.now()
        };
      }
    });

    this.saveData(data, ['orders', 'kots', 'dailyCounters', 'inventory', 'inventoryMovements']);

    if (window.firebaseDB) {
      try {
        window.firebaseDB.ref(`/orders/${orderId}`).set(order).catch(e => {});
        window.firebaseDB.ref(`/kots/${kotId}`).set(newKot).catch(e => {});
      } catch(e) {
        console.warn("Firebase RTDB order approval sync warning:", e);
      }
    }

    return order;
  }

  rejectOrder(orderId, reason = 'Item unavailable', managerName = 'Cafe Manager') {
    const data = this.getData();
    const order = data.orders[orderId];
    if (!order) throw new Error("Order not found.");

    order.status = 'REJECTED';
    order.rejectionReason = reason;
    order.rejectedAt = Date.now();
    order.rejectedBy = managerName;

    this.saveData(data);

    if (window.firebaseDB) {
      try {
        window.firebaseDB.ref(`/orders/${orderId}`).set(order).catch(e => {});
      } catch(e) {}
    }

    return order;
  }

  modifyOrderItems(orderOrKotId, updatedItems, managerName = 'Cafe Manager', reason = 'Customer requested change') {
    const data = this.getData();
    if (!data.orders) data.orders = {};
    if (!data.kots) data.kots = {};

    let order = data.orders[orderOrKotId];
    let kot = data.kots[orderOrKotId];

    if (!order && kot) {
      if (kot.orderId && data.orders[kot.orderId]) {
        order = data.orders[kot.orderId];
      } else {
        order = Object.values(data.orders).find(o => o.kotId === kot.kotId);
      }
    }

    if (!kot && order && order.kotId && data.kots[order.kotId]) {
      kot = data.kots[order.kotId];
    }

    if (!order && !kot) {
      throw new Error("Order or Kitchen Ticket not found.");
    }

    if (order && order.status === 'COMPLETED') {
      throw new Error("Cannot modify an order that has already been settled and completed.");
    }
    if (!Array.isArray(updatedItems) || updatedItems.length === 0) {
      throw new Error("Order must contain at least one item.");
    }

    const business = this.getBusinessProfile();
    const oldItems = JSON.parse(JSON.stringify(order.items || []));

    // Calculate new subtotals
    let subtotal = 0;
    const formattedItems = updatedItems.map(item => {
      const price = parseFloat(item.price) || 0;
      const qty = parseInt(item.quantity) || 1;
      const itemSubtotal = Math.round((price * qty) * 100) / 100;
      subtotal += itemSubtotal;
      return {
        productId: item.productId || ('prod_' + Date.now().toString(36)),
        foodName: item.foodName,
        price,
        quantity: qty,
        subtotal: itemSubtotal
      };
    });

    const gst = Math.round((subtotal * (business.gstPercentage / 100)) * 100) / 100;
    const total = Math.round((subtotal + gst) * 100) / 100;

    // Handle inventory adjustments if order was already approved/dispatched
    if (order.status !== 'PENDING_MANAGER_APPROVAL' && data.inventory) {
      // 1. Revert previous deductions
      oldItems.forEach(oldIt => {
        const prod = data.products ? data.products[oldIt.productId] : null;
        if (prod && prod.inventoryLinked && prod.inventoryId && data.inventory[prod.inventoryId]) {
          const inv = data.inventory[prod.inventoryId];
          inv.currentQuantity = (parseFloat(inv.currentQuantity) || 0) + oldIt.quantity;
        }
      });

      // 2. Apply new deductions
      formattedItems.forEach(newIt => {
        const prod = data.products ? data.products[newIt.productId] : null;
        if (prod && prod.inventoryLinked && prod.inventoryId && data.inventory[prod.inventoryId]) {
          const inv = data.inventory[prod.inventoryId];
          inv.currentQuantity = Math.max(0, (parseFloat(inv.currentQuantity) || 0) - newIt.quantity);
          const movId = 'mov_' + Date.now().toString(36) + Math.random().toString(36).substring(2, 6);
          data.inventoryMovements[movId] = {
            movementId: movId,
            inventoryId: inv.inventoryId,
            type: 'SALE_REVISED',
            quantity: newIt.quantity,
            reason: `Item change on Order #${order.orderId.substring(4, 9)}: ${reason}`,
            createdBy: managerName,
            createdAt: Date.now()
          };
        }
      });
    }

    if (order) {
      order.items = formattedItems;
      order.subtotal = subtotal;
      order.gst = gst;
      order.total = total;
      order.lastModifiedAt = Date.now();
      order.lastModifiedBy = managerName;
      order.modificationReason = reason;
    }

    // Synchronize linked KOT if present
    let updatedKot = kot || (order && order.kotId ? data.kots[order.kotId] : null);
    if (updatedKot) {
      updatedKot.items = formattedItems;
      updatedKot.lastModifiedAt = Date.now();
      updatedKot.notes = `Modified: ${reason}`;
    }

    this.saveData(data);

    if (window.firebaseDB) {
      try {
        if (order) {
          window.firebaseDB.ref(`/orders/${order.orderId}`).set(order).catch(e => {});
        }
        if (updatedKot) {
          window.firebaseDB.ref(`/kots/${updatedKot.kotId}`).set(updatedKot).catch(e => {});
        }
        if (data.inventory) {
          window.firebaseDB.ref('/inventory').set(data.inventory).catch(e => {});
        }
      } catch(e) {
        console.warn("Firebase RTDB modifyOrderItems sync warning:", e);
      }
    }

    return { order: order || { tableNumber: updatedKot?.tableNumber || 'Table' }, kot: updatedKot };
  }

  updateOrderStatus(orderId, status) {
    const data = this.getData();
    if (data.orders[orderId]) {
      data.orders[orderId].status = status;
      this.saveData(data);

      if (window.firebaseDB) {
        try {
          window.firebaseDB.ref(`/orders/${orderId}`).set(data.orders[orderId]).catch(e => {});
        } catch(e) {}
      }
    }
  }

  // --- KOT STATUS MANAGEMENT ---
  getKOTs(filters = {}) {
    let raw = Object.values(this.getData().kots || {});
    const map = new Map();
    raw.forEach(k => {
      if (!k || !k.kotId) return;
      if (!map.has(k.kotId) || (k.completedAt || 0) > (map.get(k.kotId).completedAt || 0)) {
        map.set(k.kotId, k);
      }
    });
    let kots = Array.from(map.values());
    if (filters.sessionId) {
      kots = kots.filter(k => k.sessionId === filters.sessionId);
    }
    if (filters.status) {
      kots = kots.filter(k => k.status === filters.status);
    }
    return kots.sort((a,b) => (b.createdAt || 0) - (a.createdAt || 0));
  }

  updateKOTStatus(kotId, status) {
    const data = this.getData();
    if (data.kots[kotId]) {
      data.kots[kotId].status = status;
      if (status === 'COMPLETED') data.kots[kotId].completedAt = Date.now();
      this.saveData(data);

      if (window.firebaseDB) {
        try {
          window.firebaseDB.ref(`/kots/${kotId}`).set(data.kots[kotId]).catch(e => {});
        } catch(e) {}
      }
    }
  }

  cancelKOT(kotId, reason = 'Cancelled by manager', managerName = 'Cafe Manager') {
    const data = this.getData();
    if (!data.kots || !data.kots[kotId]) {
      throw new Error("KOT ticket not found.");
    }
    const kot = data.kots[kotId];
    if (kot.status === 'COMPLETED') {
      throw new Error("Cannot cancel a KOT that has already been completed.");
    }

    kot.status = 'CANCELLED';
    kot.cancelledAt = Date.now();
    kot.cancelledBy = managerName;
    kot.cancellationReason = reason;

    // Update associated order if present
    let affectedOrder = null;
    if (kot.orderId && data.orders && data.orders[kot.orderId]) {
      affectedOrder = data.orders[kot.orderId];
      affectedOrder.status = 'CANCELLED';
      affectedOrder.cancelledAt = Date.now();
      affectedOrder.cancelledBy = managerName;
      affectedOrder.cancellationReason = reason;
    } else {
      // Find matching order by kotId
      affectedOrder = Object.values(data.orders || {}).find(o => o.kotId === kot.kotId);
      if (affectedOrder) {
        affectedOrder.status = 'CANCELLED';
        affectedOrder.cancelledAt = Date.now();
        affectedOrder.cancelledBy = managerName;
        affectedOrder.cancellationReason = reason;
      }
    }

    // Revert inventory deductions if any were deducted for this KOT
    if (data.inventory && Array.isArray(kot.items)) {
      kot.items.forEach(item => {
        const prod = data.products ? data.products[item.productId] : null;
        if (prod && prod.inventoryLinked && prod.inventoryId && data.inventory[prod.inventoryId]) {
          const inv = data.inventory[prod.inventoryId];
          inv.currentQuantity = (parseFloat(inv.currentQuantity) || 0) + item.quantity;

          const movId = 'mov_' + Date.now().toString(36) + Math.random().toString(36).substring(2, 6);
          data.inventoryMovements = data.inventoryMovements || {};
          data.inventoryMovements[movId] = {
            movementId: movId,
            inventoryId: inv.inventoryId,
            type: 'RESTOCK_RETURN',
            quantity: item.quantity,
            reason: `KOT #${kot.kotDisplayNumber || kot.kotId} Cancelled: ${reason}`,
            createdBy: managerName,
            createdAt: Date.now()
          };
        }
      });
    }

    this.saveData(data);

    if (window.firebaseDB) {
      try {
        window.firebaseDB.ref(`/kots/${kotId}`).set(kot).catch(e => {});
        if (affectedOrder) {
          window.firebaseDB.ref(`/orders/${affectedOrder.orderId}`).set(affectedOrder).catch(e => {});
        }
        if (data.inventory) {
          window.firebaseDB.ref('/inventory').set(data.inventory).catch(e => {});
        }
      } catch(e) {
        console.warn("Firebase RTDB cancelKOT sync warning:", e);
      }
    }

    return { kot, order: affectedOrder };
  }

  // --- FINAL SETTLEMENT & INVOICING ---
  requestSettlement(sessionId) {
    const data = this.getData();
    const session = data.diningSessions[sessionId];
    if (!session) throw new Error("Session not found.");

    session.status = 'WAITING_FOR_SETTLEMENT';
    if (session.tableId && data.tables[session.tableId]) {
      data.tables[session.tableId].status = 'WAITING_FOR_SETTLEMENT';
    }

    this.saveData(data);

    if (window.firebaseDB) {
      try {
        window.firebaseDB.ref(`/diningSessions/${sessionId}`).set(session).catch(e => {});
        if (session.tableId && data.tables[session.tableId]) {
          window.firebaseDB.ref(`/tables/${session.tableId}`).set(data.tables[session.tableId]).catch(e => {});
        }
      } catch(e) {}
    }

    return session;
  }

  rejectSettlement(sessionId, reason = 'Rejected by manager', managerName = 'Manager') {
    const data = this.getData();
    const session = (data.diningSessions || {})[sessionId];
    if (!session) throw new Error("Session not found.");
    if (session.status === 'COMPLETED' || session.status === 'FORCE_FREED') {
      throw new Error("This dining session has already been closed.");
    }

    // Revert session back to ACTIVE
    session.status = 'ACTIVE';
    session.settlementRejectedAt = Date.now();
    session.settlementRejectionReason = reason;
    session.settlementRejectedBy = managerName;

    // Ensure table is marked OCCUPIED
    if (data.tables && data.tables[session.tableId]) {
      data.tables[session.tableId].status = 'OCCUPIED';
    }

    this.saveData(data);

    if (window.firebaseDB) {
      try {
        window.firebaseDB.ref(`/diningSessions/${sessionId}`).set(session).catch(e => {});
        if (session.tableId && data.tables && data.tables[session.tableId]) {
          window.firebaseDB.ref(`/tables/${session.tableId}`).set(data.tables[session.tableId]).catch(e => {});
        }
      } catch(e) {}
    }

    return session;
  }

  cancelEntireSettlementSession(sessionId, reason = 'Settlement cancelled by manager', managerName = 'Manager') {
    const data = this.getData();
    const session = (data.diningSessions || {})[sessionId];
    if (!session) throw new Error("Session not found.");

    const tableId = session.tableId;
    const table = tableId && data.tables ? data.tables[tableId] : null;

    // 1. Mark session as CANCELLED (closed completely)
    session.status = 'CANCELLED';
    session.completedAt = Date.now();
    session.cancelledAt = Date.now();
    session.cancelledBy = managerName;
    session.cancelReason = reason;

    // 2. Cancel all associated orders and KOTs for this session
    const affectedOrders = [];
    const affectedKots = [];
    if (data.orders) {
      Object.values(data.orders).forEach(ord => {
        if (ord.sessionId === sessionId) {
          ord.status = 'CANCELLED';
          ord.cancelledAt = Date.now();
          ord.cancelReason = reason;
          affectedOrders.push(ord);
        }
      });
    }

    if (data.kots) {
      Object.values(data.kots).forEach(kot => {
        if (kot.sessionId === sessionId) {
          kot.status = 'CANCELLED';
          kot.cancelledAt = Date.now();
          affectedKots.push(kot);
        }
      });
    }

    // 3. Completely free the table so it becomes AVAILABLE
    if (table) {
      table.status = 'AVAILABLE';
      table.currentSessionId = null;
    }

    this.saveData(data);

    // 4. Sync immediately to Firebase RTDB
    if (window.firebaseDB) {
      try {
        window.firebaseDB.ref(`/diningSessions/${sessionId}`).set(session).catch(e => {});
        if (table) {
          window.firebaseDB.ref(`/tables/${tableId}`).set(table).catch(e => {});
        }
        affectedOrders.forEach(ord => {
          window.firebaseDB.ref(`/orders/${ord.orderId}`).set(ord).catch(e => {});
        });
        affectedKots.forEach(kot => {
          window.firebaseDB.ref(`/kots/${kot.kotId}`).set(kot).catch(e => {});
        });
      } catch(e) {
        console.warn("Firebase RTDB cancelEntireSettlementSession sync warning:", e);
      }
    }

    this.notifyListeners();
    return { success: true, session, table };
  }

  confirmSettlement(sessionId, paymentMode = 'Cash', discount = 0, managerName = 'Manager') {
    const data = this.getData();
    if (!data.diningSessions) data.diningSessions = {};
    if (!data.orders) data.orders = {};
    if (!data.kots) data.kots = {};
    if (!data.invoices) data.invoices = {};
    if (!data.payments) data.payments = {};
    if (!data.tables) data.tables = {};

    const session = data.diningSessions[sessionId];
    if (!session) throw new Error("Session not found.");

    // ACID Guard & Idempotency: Check if an invoice was already generated for this session
    const existingInvoice = Object.values(data.invoices || {}).find(i => i.sessionId === sessionId);
    if (existingInvoice) {
      return existingInvoice;
    }

    if (session.status === 'COMPLETED') {
      throw new Error("This dining session has already been settled and closed.");
    }

    const approvedOrders = Object.values(data.orders || {})
      .filter(o => o.sessionId === sessionId && (o.status === 'APPROVED' || o.status === 'PREPARING' || o.status === 'READY' || o.status === 'SERVED'));

    if (approvedOrders.length === 0) {
      throw new Error("No approved orders found to settle.");
    }

    const business = this.getBusinessProfile();
    let subtotal = 0;

    // Consolidate items: group same food+price to avoid duplicate line entries
    const itemMap = {};
    approvedOrders.forEach(ord => {
      ord.items.forEach(it => {
        subtotal += it.subtotal;
        const key = `${it.productId || it.foodName}_${it.price}`;
        if (!itemMap[key]) {
          itemMap[key] = { ...it, quantity: 0, subtotal: 0 };
        }
        itemMap[key].quantity += it.quantity;
        itemMap[key].subtotal += it.subtotal;
      });
      ord.status = 'COMPLETED';
    });
    const consolidatedItems = Object.values(itemMap);

    const discountVal = parseFloat(discount || 0);
    const taxableAmount = Math.max(0, subtotal - discountVal);
    const gstVal = Math.round((taxableAmount * (business.gstPercentage / 100)) * 100) / 100;
    const grandTotal = Math.round((taxableAmount + gstVal) * 100) / 100;

    // Generate human-readable daily bill number (BILL-001, BILL-002 … resets each day)
    const billNumber = this._nextDailyCounter('bill', data);
    const billDisplayNumber = `${business.invoicePrefix || 'BILL-'}${String(billNumber).padStart(3, '0')}`;
    const invoiceId = 'inv_' + Date.now().toString(36);

    const invoice = {
      invoiceId,
      billNumber,
      billDisplayNumber,
      sessionId,
      customerId: session.customerId,
      customerName: session.customerName,
      customerMobile: session.customerMobile,
      tableNumber: session.tableNumber,
      items: consolidatedItems,
      subtotal,
      discount: discountVal,
      gst: gstVal,
      total: grandTotal,
      paymentStatus: 'PAID',
      paymentMode,
      businessSnapshot: this._sanitizeBusinessSnapshot(business),
      createdAt: Date.now(),
      processedBy: managerName
    };

    data.invoices[invoiceId] = invoice;

    // Record Payment Entry
    const paymentId = 'pay_' + Date.now().toString(36);
    data.payments[paymentId] = {
      paymentId,
      invoiceId,
      sessionId,
      amount: grandTotal,
      paymentMode,
      status: 'PAID',
      paidAt: Date.now(),
      processedBy: managerName
    };

    // Update ALL linked KOT tickets for this session to COMPLETED
    const linkedKots = [];
    Object.values(data.kots || {}).forEach(kot => {
      if (kot.sessionId === sessionId) {
        kot.status = 'COMPLETED';
        kot.completedAt = Date.now();
        linkedKots.push(kot);
      }
    });

    // Release Table
    session.status = 'COMPLETED';
    session.completedAt = Date.now();

    const settlementChangedNodes = ['invoices', 'payments', 'kots', 'orders', 'diningSessions', 'dailyCounters'];
    if (session.tableId && data.tables[session.tableId]) {
      data.tables[session.tableId].status = 'AVAILABLE';
      data.tables[session.tableId].currentSessionId = null;
      settlementChangedNodes.push('tables');
    }

    this.saveData(data, settlementChangedNodes);

    if (window.firebaseDB) {
      try {
        window.firebaseDB.ref(`/invoices/${invoiceId}`).set(invoice);
        window.firebaseDB.ref(`/payments/${paymentId}`).set(data.payments[paymentId]);
        window.firebaseDB.ref(`/diningSessions/${sessionId}`).set(session);
        if (session.tableId && data.tables[session.tableId]) {
          window.firebaseDB.ref(`/tables/${session.tableId}`).set(data.tables[session.tableId]);
        }
        approvedOrders.forEach(ord => {
          window.firebaseDB.ref(`/orders/${ord.orderId}`).set(ord).catch(e => {});
        });
        linkedKots.forEach(kot => {
          window.firebaseDB.ref(`/kots/${kot.kotId}`).set(kot).catch(e => {});
        });
      } catch(e) {
        console.warn("Firebase RTDB settlement sync warning:", e);
      }
    }

    return invoice;
  }

  async cancelSettlement(invoiceId, reason = 'Cancelled by manager', managerName = 'Manager') {
    if (!invoiceId) throw new Error("Invoice ID is required to cancel settlement.");
    const data = this.getData();
    if (!data.invoices || !data.invoices[invoiceId]) {
      throw new Error("Invoice not found.");
    }

    const invoice = data.invoices[invoiceId];
    const sessionId = invoice.sessionId;
    const session = sessionId && data.diningSessions ? data.diningSessions[sessionId] : null;

    // 1. Remove the invoice record
    delete data.invoices[invoiceId];

    // 2. Remove linked payment entries
    const removedPayIds = [];
    if (data.payments && typeof data.payments === 'object') {
      Object.keys(data.payments).forEach(payId => {
        const p = data.payments[payId];
        if (p && (p.invoiceId === invoiceId || (sessionId && p.sessionId === sessionId))) {
          delete data.payments[payId];
          removedPayIds.push(payId);
        }
      });
    }

    // 3. Reopen dining session if it exists and was closed by this settlement
    const affectedOrders = [];
    const affectedKots = [];
    let tableReoccupied = false;

    if (session) {
      session.status = 'ACTIVE';
      session.settlementCancelledAt = Date.now();
      session.settlementCancelledBy = managerName;
      session.settlementCancelReason = reason;
      delete session.completedAt;

      // Reopen table to OCCUPIED with this session attached only if table is AVAILABLE or still tied to this session
      if (session.tableId && data.tables && data.tables[session.tableId]) {
        const tbl = data.tables[session.tableId];
        if (tbl.status === 'AVAILABLE' || tbl.currentSessionId === sessionId || !tbl.currentSessionId) {
          tbl.status = 'OCCUPIED';
          tbl.currentSessionId = sessionId;
          tableReoccupied = true;
        }
      }

      // Revert orders from COMPLETED back to SERVED so they remain billable
      if (data.orders) {
        Object.values(data.orders).forEach(ord => {
          if (ord.sessionId === sessionId && ord.status === 'COMPLETED') {
            ord.status = 'SERVED';
            affectedOrders.push(ord);
          }
        });
      }

      // Revert KOTs for this session back to SENT_TO_KITCHEN
      if (data.kots) {
        Object.values(data.kots).forEach(kot => {
          if (kot.sessionId === sessionId && kot.status === 'COMPLETED') {
            kot.status = 'SENT_TO_KITCHEN';
            delete kot.completedAt;
            affectedKots.push(kot);
          }
        });
      }
    }

    // 4. Recalculate daily bill counter for that day to avoid gaps
    if (!data.dailyCounters || typeof data.dailyCounters !== 'object') {
      data.dailyCounters = {};
    }
    const invDate = new Date(invoice.createdAt || Date.now());
    const year = invDate.getFullYear();
    const month = String(invDate.getMonth() + 1).padStart(2, '0');
    const day = String(invDate.getDate()).padStart(2, '0');
    const todayKey = `${year}-${month}-${day}`;
    const counterKey = `bill_${todayKey}`;

    const startOfThatDay = new Date(year, invDate.getMonth(), invDate.getDate(), 0, 0, 0, 0).getTime();
    const endOfThatDay = startOfThatDay + 86400000;

    let maxRemaining = 0;
    if (data.invoices) {
      Object.values(data.invoices).forEach(inv => {
        const t = inv && inv.createdAt ? (typeof inv.createdAt === 'number' ? inv.createdAt : new Date(inv.createdAt).getTime()) : 0;
        if (t >= startOfThatDay && t < endOfThatDay) {
          if (typeof inv.billNumber === 'number' && inv.billNumber > maxRemaining) {
            maxRemaining = inv.billNumber;
          } else if (inv.billDisplayNumber) {
            const match = String(inv.billDisplayNumber).match(/(\d+)$/);
            if (match) {
              const num = parseInt(match[1], 10);
              if (num > maxRemaining) maxRemaining = num;
            }
          }
        }
      });
    }

    data.dailyCounters[counterKey] = maxRemaining;

    this.saveData(data);

    // 5. Replicate changes to Firebase RTDB
    if (window.firebaseDB) {
      try {
        await window.firebaseDB.ref(`/invoices/${invoiceId}`).remove();
        await window.firebaseDB.ref(`/dailyCounters/${counterKey}`).set(maxRemaining);
        for (const payId of removedPayIds) {
          await window.firebaseDB.ref(`/payments/${payId}`).remove().catch(e => {});
        }
        if (session) {
          await window.firebaseDB.ref(`/diningSessions/${sessionId}`).set(session);
          if (tableReoccupied && data.tables[session.tableId]) {
            await window.firebaseDB.ref(`/tables/${session.tableId}`).set(data.tables[session.tableId]);
          }
          for (const ord of affectedOrders) {
            await window.firebaseDB.ref(`/orders/${ord.orderId}`).set(ord).catch(e => {});
          }
          for (const kot of affectedKots) {
            await window.firebaseDB.ref(`/kots/${kot.kotId}`).set(kot).catch(e => {});
          }
        }
      } catch (err) {
        console.warn("Firebase RTDB cancelSettlement sync warning:", err);
      }
    }

    this.notifyListeners();
    return { success: true, invoice, session };
  }

  getInvoices() {
    const raw = Object.values(this.getData().invoices || {});
    const map = new Map();
    raw.forEach(inv => {
      if (!inv || !inv.invoiceId) return;
      const total = parseFloat(inv.total);
      if (isNaN(total)) return;

      const subtotal = parseFloat(inv.subtotal) || 0;
      const gst = parseFloat(inv.gst) || 0;
      const discount = parseFloat(inv.discount) || 0;

      const normalized = {
        ...inv,
        total: Math.round(total * 100) / 100,
        subtotal: Math.round(subtotal * 100) / 100,
        gst: Math.round(gst * 100) / 100,
        discount: Math.round(discount * 100) / 100,
        createdAt: typeof inv.createdAt === 'number' ? inv.createdAt : (new Date(inv.createdAt).getTime() || Date.now())
      };

      map.set(inv.invoiceId, normalized);
    });
    return Array.from(map.values()).sort((a, b) => (b.createdAt || 0) - (a.createdAt || 0));
  }

  async deleteInvoice(invoiceId) {
    if (!invoiceId) return false;
    const data = this.getData();
    if (!data.invoices || !data.invoices[invoiceId]) return false;

    const invoice = data.invoices[invoiceId];
    delete data.invoices[invoiceId];

    // Remove any payment entries linked to this invoice
    if (data.payments && typeof data.payments === 'object') {
      Object.keys(data.payments).forEach(payId => {
        const p = data.payments[payId];
        if (p && (p.invoiceId === invoiceId || (invoice.sessionId && p.sessionId === invoice.sessionId))) {
          delete data.payments[payId];
          if (window.firebaseDB) {
            try {
              window.firebaseDB.ref(`/payments/${payId}`).remove().catch(e => {});
            } catch (e) {}
          }
        }
      });
    }

    // Recalculate bill daily counter for that day
    if (!data.dailyCounters || typeof data.dailyCounters !== 'object') {
      data.dailyCounters = {};
    }
    const invDate = new Date(invoice.createdAt || Date.now());
    const year = invDate.getFullYear();
    const month = String(invDate.getMonth() + 1).padStart(2, '0');
    const day = String(invDate.getDate()).padStart(2, '0');
    const todayKey = `${year}-${month}-${day}`;
    const counterKey = `bill_${todayKey}`;

    const startOfThatDay = new Date(year, invDate.getMonth(), invDate.getDate(), 0, 0, 0, 0).getTime();
    const endOfThatDay = startOfThatDay + 86400000;

    let maxRemaining = 0;
    if (data.invoices) {
      Object.values(data.invoices).forEach(inv => {
        const t = inv && inv.createdAt ? (typeof inv.createdAt === 'number' ? inv.createdAt : new Date(inv.createdAt).getTime()) : 0;
        if (t >= startOfThatDay && t < endOfThatDay) {
          if (typeof inv.billNumber === 'number' && inv.billNumber > maxRemaining) {
            maxRemaining = inv.billNumber;
          } else if (inv.billDisplayNumber) {
            const match = String(inv.billDisplayNumber).match(/(\d+)$/);
            if (match) {
              const num = parseInt(match[1], 10);
              if (num > maxRemaining) maxRemaining = num;
            }
          }
        }
      });
    }

    data.dailyCounters[counterKey] = maxRemaining;

    this.saveData(data);

    // Sync updated counter and invoice deletion to Firebase RTDB
    if (window.firebaseDB) {
      try {
        await window.firebaseDB.ref(`/invoices/${invoiceId}`).remove();
        await window.firebaseDB.ref(`/dailyCounters/${counterKey}`).set(maxRemaining);
      } catch (err) {
        console.warn("Firebase RTDB invoice delete note:", err);
      }
    }

    this.notifyListeners();
    return true;
  }

  // --- INVENTORY ---
  getInventory() {
    return Object.values(this.getData().inventory || {}).sort((a,b) => a.itemName.localeCompare(b.itemName));
  }

  async saveInventoryItem(itemData) {
    const data = this.getData();
    if (!data.inventory) data.inventory = {};
    const inventoryId = itemData.inventoryId || 'inv_' + Date.now().toString(36);
    const existing = data.inventory[inventoryId] || {};
    const item = {
      ...existing,
      ...itemData,
      inventoryId,
      currentQuantity: parseFloat(itemData.currentQuantity !== undefined ? itemData.currentQuantity : 0),
      minimumQuantity: parseFloat(itemData.minimumQuantity !== undefined ? itemData.minimumQuantity : 5),
      purchasePrice: parseFloat(itemData.purchasePrice !== undefined ? itemData.purchasePrice : 0),
      updatedAt: Date.now()
    };
    data.inventory[inventoryId] = item;
    this.saveData(data);

    if (window.firebaseDB) {
      try {
        if (window.firebaseAuth && !window.firebaseAuth.currentUser) {
          try { await window.firebaseAuth.signInAnonymously(); } catch(e) {}
        }
        await window.firebaseDB.ref(`/inventory/${inventoryId}`).set(item);
      } catch (err) {
        console.warn("Firebase RTDB inventory push note:", err);
      }
    }

    this.notifyListeners();
    return item;
  }

  async deleteInventoryItem(inventoryId) {
    const data = this.getData();
    if (data.inventory && data.inventory[inventoryId]) {
      delete data.inventory[inventoryId];
      this.saveData(data);
    }

    if (window.firebaseDB) {
      try {
        await window.firebaseDB.ref(`/inventory/${inventoryId}`).remove();
      } catch (err) {
        console.warn("Firebase RTDB inventory delete note:", err);
      }
    }

    this.notifyListeners();
  }

  async logStockMovement(inventoryId, type, quantity, reason, user = 'Super Admin') {
    const data = this.getData();
    if (!data.inventory) data.inventory = {};
    if (!data.inventoryMovements) data.inventoryMovements = {};

    const inv = data.inventory[inventoryId];
    if (!inv) throw new Error("Inventory item not found.");

    const qty = parseFloat(quantity || 0);
    if (type === 'PURCHASE' || type === 'RETURN' || type === 'ADJUSTMENT') {
      inv.currentQuantity = Math.round((inv.currentQuantity + qty) * 100) / 100;
    } else {
      inv.currentQuantity = Math.max(0, Math.round((inv.currentQuantity - qty) * 100) / 100);
    }
    inv.updatedAt = Date.now();

    const movementId = 'mov_' + Date.now().toString(36);
    const movement = {
      movementId,
      inventoryId,
      itemName: inv.itemName,
      unit: inv.unit || 'units',
      type,
      quantity: qty,
      reason: reason || 'Stock adjustment',
      createdBy: user || 'Super Admin',
      createdAt: Date.now()
    };
    data.inventoryMovements[movementId] = movement;

    this.saveData(data);

    if (window.firebaseDB) {
      try {
        if (window.firebaseAuth && !window.firebaseAuth.currentUser) {
          try { await window.firebaseAuth.signInAnonymously(); } catch(e) {}
        }
        await window.firebaseDB.ref(`/inventory/${inventoryId}`).set(inv);
        await window.firebaseDB.ref(`/inventoryMovements/${movementId}`).set(movement);
      } catch (err) {
        console.warn("Firebase RTDB stock movement push note:", err);
      }
    }

    this.notifyListeners();
    return movement;
  }

  getInventoryMovements() {
    return Object.values(this.getData().inventoryMovements || {}).sort((a,b) => b.createdAt - a.createdAt);
  }

  // --- EXPENSES & CAPITAL ---
  getExpenses() {
    const raw = Object.values(this.getData().expenses || {});
    const map = new Map();
    raw.forEach(e => {
      if (!e || !e.expenseId) return;
      if (!map.has(e.expenseId)) {
        map.set(e.expenseId, e);
      }
    });
    return Array.from(map.values()).sort((a,b) => {
      const timeA = a.createdAt || (a.date ? new Date(a.date).getTime() : 0);
      const timeB = b.createdAt || (b.date ? new Date(b.date).getTime() : 0);
      return timeB - timeA;
    });
  }

  async addExpense(expData) {
    const data = this.getData();
    if (!data.expenses) data.expenses = {};
    const expenseId = 'exp_' + Date.now().toString(36);
    const expenseTime = expData.date ? new Date(expData.date + 'T00:00:00').getTime() : Date.now();
    const expense = {
      expenseId,
      ...expData,
      amount: parseFloat(expData.amount || 0),
      createdAt: expenseTime
    };
    data.expenses[expenseId] = expense;
    this.saveData(data);

    if (window.firebaseDB) {
      try {
        if (window.firebaseAuth && !window.firebaseAuth.currentUser) {
          try { await window.firebaseAuth.signInAnonymously(); } catch(e) {}
        }
        await window.firebaseDB.ref(`/expenses/${expenseId}`).set(expense);
      } catch (err) {
        console.warn("Firebase RTDB expense push warning:", err);
      }
    }

    this.notifyListeners();
    return expense;
  }

  async deleteExpense(expenseId) {
    const data = this.getData();
    if (data.expenses && data.expenses[expenseId]) {
      delete data.expenses[expenseId];
      this.saveData(data);
    }

    if (window.firebaseDB) {
      try {
        await window.firebaseDB.ref(`/expenses/${expenseId}`).remove();
      } catch (err) {
        console.warn("Firebase RTDB expense remove warning:", err);
      }
    }

    this.notifyListeners();
  }

  getCapital() {
    return Object.values(this.getData().capital || {}).sort((a,b) => new Date(b.date) - new Date(a.date));
  }

  async saveCapital(capData) {
    const data = this.getData();
    if (!data.capital) data.capital = {};
    const capitalId = capData.capitalId || ('cap_' + Date.now().toString(36));
    const existing = data.capital[capitalId] || {};
    const item = {
      ...existing,
      ...capData,
      capitalId,
      amount: parseFloat(capData.amount || 0),
      updatedAt: Date.now()
    };
    if (!item.createdAt) item.createdAt = Date.now();
    data.capital[capitalId] = item;
    this.saveData(data);

    if (window.firebaseDB) {
      try {
        if (window.firebaseAuth && !window.firebaseAuth.currentUser) {
          try { await window.firebaseAuth.signInAnonymously(); } catch(e) {}
        }
        await window.firebaseDB.ref(`/capital/${capitalId}`).set(item);
      } catch (err) {
        console.warn("Firebase RTDB capital push warning:", err);
      }
    }

    this.notifyListeners();
    return item;
  }

  async addCapital(capData) {
    return this.saveCapital(capData);
  }

  async deleteCapital(capitalId) {
    if (!capitalId) return;
    const data = this.getData();
    if (data.capital && data.capital[capitalId]) {
      delete data.capital[capitalId];
      this.saveData(data);
    }

    if (window.firebaseDB) {
      try {
        await window.firebaseDB.ref(`/capital/${capitalId}`).remove();
      } catch (err) {
        console.warn("Firebase RTDB capital remove warning:", err);
      }
    }

    this.notifyListeners();
  }

  // --- MANAGERS ---
  getManagers() {
    return Object.values(this.getData().managers || {});
  }

  saveManager(mgrData) {
    const data = this.getData();
    if (!data.managers) data.managers = {};
    const managerId = mgrData.managerId || 'mgr_' + Date.now().toString(36);
    const mgr = {
      ...data.managers[managerId],
      ...mgrData,
      managerId,
      role: 'cafe_manager',
      isActive: mgrData.isActive !== undefined ? mgrData.isActive : true,
      createdAt: data.managers[managerId]?.createdAt || Date.now()
    };
    data.managers[managerId] = mgr;
    this.saveData(data);
    if (window.firebaseDB) {
      window.firebaseDB.ref(`/managers/${managerId}`).set(mgr).catch(e => console.warn(e));
    }
    return mgr;
  }

  deleteManager(managerId) {
    const data = this.getData();
    if (data.managers && data.managers[managerId]) {
      delete data.managers[managerId];
      this.saveData(data);
    }
    if (window.firebaseDB) {
      window.firebaseDB.ref(`/managers/${managerId}`).remove().catch(e => console.warn(e));
    }
    return true;
  }

  // --- INVENTORY REQUESTS ---
  getInventoryRequests() {
    return Object.values(this.getData().inventoryRequests || {}).sort((a,b) => b.createdAt - a.createdAt);
  }

  createInventoryRequest(reqData) {
    const data = this.getData();
    const requestId = 'req_' + Date.now().toString(36);
    const req = {
      requestId,
      ...reqData,
      requestedQuantity: parseInt(reqData.requestedQuantity || 1),
      status: 'PENDING',
      createdAt: Date.now()
    };
    data.inventoryRequests[requestId] = req;
    this.saveData(data);
    if (window.firebaseDB) {
      window.firebaseDB.ref(`/inventoryRequests/${requestId}`).set(req).catch(e => console.warn(e));
    }
    return req;
  }

  updateInventoryRequestStatus(requestId, status) {
    const data = this.getData();
    if (data.inventoryRequests[requestId]) {
      data.inventoryRequests[requestId].status = status;
      this.saveData(data);
      if (window.firebaseDB) {
        window.firebaseDB.ref(`/inventoryRequests/${requestId}`).set(data.inventoryRequests[requestId]).catch(e => console.warn(e));
      }
    }
  }
}

window.dbService = new DBService();
