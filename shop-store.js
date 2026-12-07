/* 定型シール直送便 ― 共有データ層
 * バックエンドは2モード：
 *  - APIモード：同じオリジンに /api/health が応答する場合（mukoya の Flask サーバー）。
 *    注文・ボックスはサーバー（SQLite）に保存され、別端末からでも届く。
 *  - localStorageモード：APIが無い場合（GitHub Pages 等の静的配信）。
 *    従来どおりこのブラウザ内に保存される。
 * どちらのモードでも各関数は Promise を返し、解決値の形は同じ。
 * キー: sealshop_orders（実注文） / sealshop_samples（見本注文） / sealshop_box（顧客ボックス）
 * 旧キー seal_orders_v1 に残っている実注文は、初回アクセス時に自動で引き継ぐ。
 * 管理PINは sessionStorage（sealshop_admin_pin）に保持し、APIモードの管理系で使う。
 */
(function (global) {
  'use strict';

  var KEY_ORDERS = 'sealshop_orders';
  var KEY_SAMPLES = 'sealshop_samples';
  var KEY_BOX = 'sealshop_box';
  var KEY_LEGACY = 'seal_orders_v1';
  var KEY_PIN = 'sealshop_admin_pin';

  /* 価格表（サンプル価格・税込） ― サーバー側 app.py の価格表と一致させること */
  var CATALOG = {
    'SKU-001': { sku: 'SKU-001', name: '家紋ヌルシール（あずま・金文字）', spec: 'ミニ 24mm × 100枚', price: 2980 },
    'SKU-002': { sku: 'SKU-002', name: '家紋ヌルシール（カラー・あずま）', spec: '標準 40mm × 50枚', price: 2480 },
    'SKU-003': { sku: 'SKU-003', name: '家紋ヌル印影（朱）', spec: '印鑑 丸印 15mm × 1個', price: 980 }
  };
  var MATERIALS = {
    default: { name: 'デフォルト素材', add: 0 },
    outdoor: { name: '屋外用グレードアップ', add: 500 },
    premium: { name: '金文字プレミアム', add: 800 }
  };

  /* 見本注文（初回だけ投入。以後は管理画面での変更も保存される。サーバーには入れない表示専用） */
  var SAMPLE_ORDERS = [
    { id: 'ORD-0003', date: '2026-12-02', cust: 'CUST-0001', sku: 'SKU-001 家紋ヌルシール（あずま・金文字）', rev: 'rev.3', kind: '再発注（紋リビ）', qty: 'ミニ 24mm × 100枚', pay: 'クレジット（事前入金）', amount: 2980, paid: true, status: 'print', sample: true },
    { id: 'ORD-0002', date: '2026-12-02', cust: 'CUST-0001', sku: 'SKU-003 家紋ヌル印影（朱）', rev: 'rev.1', kind: '新規注文', qty: '印鑑 丸印 15mm × 1個', pay: 'クレジット（事前入金）', amount: 980, paid: true, status: 'ship', sample: true },
    { id: 'ORD-0001', date: '2026-12-01', cust: 'CUST-0001', sku: 'SKU-002 家紋ヌルシール（カラー・あずま）', rev: 'rev.1', kind: '新規注文', qty: '標準 40mm × 50枚', pay: '掛け売り（法人）', amount: 2480, paid: false, status: 'new', sample: true }
  ];

  /* 顧客ボックスの初期データ（box.json / box.html の表示と一致させる。localStorageモード用シード） */
  var BOX_SEED = {
    customerId: 'CUST-0001',
    designs: [
      { skuId: 'SKU-001', rev: 3, history: [
        { rev: 3, date: '2026-12-02', memo: '「あずま」を円の中へ' },
        { rev: 2, date: '2026-12-02', memo: '「あずま」を紋の下に' },
        { rev: 1, date: '2026-12-02', memo: '家紋単体で初回登録' }
      ] },
      { skuId: 'SKU-002', rev: 1, history: [
        { rev: 1, date: '2026-12-02', memo: '初回登録（カラー版）' }
      ] },
      { skuId: 'SKU-003', rev: 1, history: [
        { rev: 1, date: '2026-12-02', memo: '初回登録（朱の印影版）' }
      ] }
    ]
  };

  /* ---------- localStorage ユーティリティ ---------- */
  function read(key, fallback) {
    try {
      var v = localStorage.getItem(key);
      return v === null ? fallback : JSON.parse(v);
    } catch (e) { return fallback; }
  }
  function write(key, value) {
    try { localStorage.setItem(key, JSON.stringify(value)); } catch (e) {}
  }
  function today() {
    var n = new Date();
    function p(x) { return String(x).padStart(2, '0'); }
    return { ymd: '' + n.getFullYear() + p(n.getMonth() + 1) + p(n.getDate()),
             iso: n.getFullYear() + '-' + p(n.getMonth() + 1) + '-' + p(n.getDate()) };
  }

  /* ---------- モード判定（/api/health を1回だけ探る） ---------- */
  var modePromise = null;
  function detectMode() {
    if (modePromise) return modePromise;
    modePromise = fetch('/api/health', { headers: { 'Accept': 'application/json' } })
      .then(function (r) {
        if (!r.ok) return 'local';
        return r.json().then(function (j) { return j && j.ok ? 'api' : 'local'; },
                             function () { return 'local'; });
      })
      .catch(function () { return 'local'; });
    return modePromise;
  }
  function ready() { return detectMode(); }

  /* ---------- 管理PIN ---------- */
  function getAdminPin() {
    try { return sessionStorage.getItem(KEY_PIN) || ''; } catch (e) { return ''; }
  }
  function setAdminPin(pin) {
    try {
      if (pin) sessionStorage.setItem(KEY_PIN, pin);
      else sessionStorage.removeItem(KEY_PIN);
    } catch (e) {}
  }

  /* ---------- API 呼び出し ---------- */
  function apiError(status, message) {
    var e = new Error(message || ('API error: ' + status));
    e.status = status;
    return e;
  }
  function apiFetch(path, options) {
    options = options || {};
    options.headers = options.headers || {};
    options.headers['Accept'] = 'application/json';
    if (options.body) options.headers['Content-Type'] = 'application/json';
    var pin = getAdminPin();
    if (pin) options.headers['X-Admin-Pin'] = pin;
    return fetch(path, options).then(function (r) {
      if (!r.ok) throw apiError(r.status, 'API error: ' + r.status);
      return r.json();
    });
  }

  /* ---------- localStorage 実装（従来動作） ---------- */
  var migrated = false;
  function migrateLegacy() {
    if (migrated) return;
    migrated = true;
    var legacy = read(KEY_LEGACY, null);
    if (!legacy || !legacy.length) return;
    var orders = read(KEY_ORDERS, []);
    var ids = {};
    orders.forEach(function (o) { ids[o.id] = true; });
    legacy.forEach(function (o) {
      if (o && o.real && !ids[o.id]) { delete o.real; o.migrated = true; orders.push(o); }
    });
    orders.sort(function (a, b) { return a.id < b.id ? 1 : -1; });
    write(KEY_ORDERS, orders);
    try { localStorage.removeItem(KEY_LEGACY); } catch (e) {}
  }

  function getRealOrdersLocal() { migrateLegacy(); return read(KEY_ORDERS, []); }
  function getSamples() {
    var s = read(KEY_SAMPLES, null);
    if (s === null) { s = JSON.parse(JSON.stringify(SAMPLE_ORDERS)); write(KEY_SAMPLES, s); }
    return s;
  }
  function isSampleId(id) {
    return getSamples().some(function (o) { return o.id === id; });
  }

  function listOrdersLocal() {
    return getRealOrdersLocal().concat(getSamples());
  }

  function addOrderLocal(data) {
    var t = today();
    var orders = getRealOrdersLocal();
    var prefix = 'ORD-' + t.ymd + '-';
    var seq = orders.filter(function (o) { return o.id.indexOf(prefix) === 0; }).length + 1;
    var order = {
      id: prefix + String(seq).padStart(4, '0'),
      date: t.iso,
      cust: data.cust || 'CUST-0001',
      sku: data.sku || '',
      skuId: data.skuId || '',
      rev: data.rev || '',
      kind: data.kind || '新規注文',
      qty: data.qty || '',
      pay: data.pay || '',
      amount: typeof data.amount === 'number' ? data.amount : 0,
      paid: !!data.paid,
      status: data.status || 'new'
    };
    orders.unshift(order);
    write(KEY_ORDERS, orders);
    return order;
  }

  function updateOrderLocal(id, patch) {
    var orders = getRealOrdersLocal();
    for (var i = 0; i < orders.length; i++) {
      if (orders[i].id === id) { Object.assign(orders[i], patch); write(KEY_ORDERS, orders); return orders[i]; }
    }
    var samples = getSamples();
    for (var j = 0; j < samples.length; j++) {
      if (samples[j].id === id) { Object.assign(samples[j], patch); write(KEY_SAMPLES, samples); return samples[j]; }
    }
    return null;
  }

  function getBoxLocal() {
    var box = read(KEY_BOX, null);
    if (box === null) { box = JSON.parse(JSON.stringify(BOX_SEED)); write(KEY_BOX, box); }
    return box;
  }

  function saveBoxRevisionLocal(skuId, memo) {
    var box = getBoxLocal();
    for (var i = 0; i < box.designs.length; i++) {
      if (box.designs[i].skuId === skuId) {
        var d = box.designs[i];
        d.rev = d.rev + 1;
        d.history.unshift({ rev: d.rev, date: today().iso, memo: memo || 'リビジョン追加' });
        write(KEY_BOX, box);
        return d;
      }
    }
    return null;
  }

  /* ---------- 公開API（モードで振り分け・常に Promise を返す） ---------- */
  function listOrders() {
    return detectMode().then(function (mode) {
      if (mode !== 'api') return listOrdersLocal();
      if (!getAdminPin()) throw apiError(401, '管理PINが必要です');
      return apiFetch('/api/orders').then(function (data) {
        return (data.orders || []).concat(getSamples());
      });
    });
  }

  function addOrder(data) {
    return detectMode().then(function (mode) {
      if (mode !== 'api') return addOrderLocal(data);
      return apiFetch('/api/orders', {
        method: 'POST',
        body: JSON.stringify(data)
      }).then(function (res) { return res.order; });
    });
  }

  function updateOrder(id, patch) {
    /* 見本注文はどちらのモードでもローカル保存 */
    if (isSampleId(id)) return Promise.resolve(updateOrderLocal(id, patch));
    return detectMode().then(function (mode) {
      if (mode !== 'api') return updateOrderLocal(id, patch);
      if (!getAdminPin()) throw apiError(401, '管理PINが必要です');
      return apiFetch('/api/orders/' + encodeURIComponent(id) + '/update', {
        method: 'POST',
        body: JSON.stringify(patch)
      }).then(function (res) { return res.order; });
    });
  }

  function getBox() {
    return detectMode().then(function (mode) {
      if (mode !== 'api') return getBoxLocal();
      return apiFetch('/api/box');
    });
  }

  function getDesign(skuId) {
    return getBox().then(function (box) {
      for (var i = 0; i < box.designs.length; i++) {
        if (box.designs[i].skuId === skuId) return box.designs[i];
      }
      return null;
    });
  }

  function saveBoxRevision(skuId, memo) {
    return detectMode().then(function (mode) {
      if (mode !== 'api') return saveBoxRevisionLocal(skuId, memo);
      return apiFetch('/api/box/revision', {
        method: 'POST',
        body: JSON.stringify({ skuId: skuId, memo: memo || '' })
      }).then(function (res) { return res.design; });
    });
  }

  global.ShopStore = {
    CATALOG: CATALOG,
    MATERIALS: MATERIALS,
    ready: ready,
    getAdminPin: getAdminPin,
    setAdminPin: setAdminPin,
    listOrders: listOrders,
    addOrder: addOrder,
    updateOrder: updateOrder,
    getBox: getBox,
    getDesign: getDesign,
    saveBoxRevision: saveBoxRevision
  };
})(window);
