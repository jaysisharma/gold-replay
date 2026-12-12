/* Practice accounts shared by the chart page (/), the terminal (/terminal.html) and the
   review page (/review.html). Loaded as a plain script: window.GRAccounts. */
(() => {
  'use strict';

  // Gold: 1 lot = 100 oz, so $1 move = $100 per lot. Margin = lots x 100 x price / leverage.
  const CONTRACT = 100;

  // Account types. Leverage is for XAUUSD (metals). Prop-firm 2-step style numbers as
  // commonly reported for FundingPips 2-Step (metals 1:30, 5% daily / 10% max loss,
  // 8% then 5% target, 3 trading days minimum). Check your own firm's current rules: every
  // number can be changed per account in the terminal.
  const TYPES = {
    '2step-p1': { label: '2-Step · Phase 1', lev: 30, target: 8, daily: 5, max: 10, minDays: 3 },
    '2step-p2': { label: '2-Step · Phase 2', lev: 30, target: 5, daily: 5, max: 10, minDays: 3 },
    '2step-funded': { label: '2-Step · Funded', lev: 30, target: 0, daily: 5, max: 10, minDays: 0 },
    custom: { label: 'Custom (no rules)', lev: 100, target: 0, daily: 0, max: 0, minDays: 0 },
  };
  const SIZES = [5000, 10000, 25000, 50000, 100000];

  function newAccount({ type = '2step-p1', start = 5000, lev, name, cursorTime = null, commission = 0 } = {}) {
    const t = TYPES[type] || TYPES.custom;
    return {
      id: 'a' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6),
      name: name || `${t.label} · $${Number(start).toLocaleString('en-US')}`,
      type, start: Number(start), lev: Number(lev || t.lev), commission: Number(commission) || 0,
      target: t.target, daily: t.daily, max: t.max, minDays: t.minDays,
      cursorTime, createdAt: Date.now(), status: 'active', statusNote: '',
    };
  }

  // The first time: one account, made from the old "Account start" setting if there was one.
  function ensure(accounts, legacyStart) {
    if (accounts && Array.isArray(accounts.list) && accounts.list.length) {
      if (!accounts.list.some((a) => a.id === accounts.active)) accounts.active = accounts.list[0].id;
      return { accounts, created: false };
    }
    const a = newAccount({ start: legacyStart || 5000 });
    a.id = 'main';
    return { accounts: { active: a.id, list: [a] }, created: true };
  }

  const active = (accounts) => (accounts && accounts.list.find((a) => a.id === accounts.active)) || (accounts && accounts.list[0]) || null;
  // Trades saved before accounts existed belong to the first account ("main").
  const acctOf = (t) => t.acct || 'main';
  const tradesOf = (trades, acct) => trades.filter((t) => acctOf(t) === acct.id);
  const isClosed = (t) => t.exit != null && t.status !== 'pending' && t.status !== 'cancelled';
  const balanceOf = (acct, trades) => acct.start + tradesOf(trades, acct).reduce((s, t) => s + (isClosed(t) && t.pnlUsd != null ? t.pnlUsd : 0), 0);
  const marginFor = (lots, price, lev) => (lots * CONTRACT * price) / (lev || 1);

  async function save(accounts) {
    const r = await fetch('/api/accounts', { method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify(accounts) });
    if (!r.ok) throw new Error(String(r.status));
    return (await r.json()).rev;
  }

  window.GRAccounts = { CONTRACT, TYPES, SIZES, newAccount, ensure, active, acctOf, tradesOf, isClosed, balanceOf, marginFor, save };
})();
