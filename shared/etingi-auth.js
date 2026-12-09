/*! Etingi Games shared widget v2.0.1 (guest play only + All Games back button + credit footer) — https://www.etingi.com/shared/etingi-auth.js
 * Classic script (no bundler). Exposes window.EtingiAuth. See WIDGET.md.
 *
 * v2.0 (Dec 8 2026, A.D: "Take away all signups for etingi.com" / "Remove all sign-in too, guest play only"):
 * everyone is a guest. There is no sign-in / sign-up / account UI and no Supabase client is loaded.
 * The EtingiAuth API is kept as a guest-only no-op so games that call it keep working,
 * and the "← All Games" back pill from v1.4 is unchanged.
 *
 * v2.0.1 (Dec 8 2026):
 * - Phones: the back pill is an arrow-only 44px circle so it no longer covers game titles (Tic-Tac-Toe on iPhone).
 * - Chess during a game: on phones the pill moves below the full-width top HUD bar and the hero dialogue bubble.
 * - Game pages get a small "Created by AD Walker Builds" credit line (opt out: data-etingi-footer="off").
 *   It is skipped when the page already shows that credit (e.g. the Chess menu footer, Run N Rumble's title screen). */
(function () {
  'use strict';
  var SCRIPT = document.currentScript;
  var BASE = SCRIPT ? SCRIPT.src.replace(/[^/]*$/, '') : '/shared/';
  var CFG = Object.assign({ hubUrl: (/(^|\.)etingi\.com$/.test(location.hostname) ? location.origin + '/' : 'https://www.etingi.com/') },
    window.ETINGI_CONFIG || {});

  function css() {
    if (document.getElementById('etingi-auth-css')) return;
    var l = document.createElement('link'); l.id = 'etingi-auth-css'; l.rel = 'stylesheet'; l.href = BASE + 'etingi-auth.css';
    document.head.appendChild(l);
  }
  function el(target) { return typeof target === 'string' ? document.querySelector(target) : target; }

  // ---- guest-only auth API (no-ops) ----
  var listeners = [];
  function isGuest() { return true; }
  function init() { return Promise.resolve(null); }
  function onChange(f) {
    if (typeof f !== 'function') return function () {};
    listeners.push(f);
    try { f(null); } catch (e) { console.error(e); }
    return function () { listeners = listeners.filter(function (x) { return x !== f; }); };
  }
  function promptSave() { return Promise.resolve(null); }          // no "sign in to save" bar
  function mountMenu(target) { var e = el(target); if (e) e.innerHTML = ''; }  // no sign-in button / user menu
  function render(target) { var e = el(target); if (e) e.innerHTML = ''; }    // no inline login form
  function requireLogin() { return Promise.reject(new Error('Sign-in is turned off on Etingi Games (guest play only).')); }
  function signOut() { return Promise.resolve(); }
  function betaEmails() { return false; }
  function setBetaEmails() { return Promise.resolve(false); }
  function noop() {}
  function toast(t) {
    css(); var d = document.createElement('div'); d.className = 'ea-toast'; d.textContent = t;
    document.body.appendChild(d); setTimeout(function () { d.remove(); }, 3500);
  }
  function errText(e) { return (e && e.message) || String(e || ''); }

  // ---- "← All Games" back button (v1.4): auto on game pages, opt-out / reposition per game ----
  var backEl = null;
  function gamesUrl() { return (CFG.hubUrl || 'https://www.etingi.com/').replace(/\/?$/, '/') + 'games.html'; }
  function isHubPage() {
    var p = (location.pathname || '/').replace(/\/+$/, '') || '/';
    var base = p.split('/').pop() || '';
    if (p === '/' || p === '') return true;
    if (/^(index|games|account|profile)(\.html)?$/i.test(base) && p.split('/').filter(Boolean).length <= 1) return true;
    // local hub preview: /site/index.html etc.
    if (/\/(index|games|account|profile)(\.html)?$/i.test(p) && !/\/(chess|run-n-rumble|tictactoe|games)\//i.test(p)) {
      var segs = p.split('/').filter(Boolean);
      if (segs.length <= 2) return true;
    }
    return false;
  }
  function backAttr() {
    var s = SCRIPT && SCRIPT.getAttribute && SCRIPT.getAttribute('data-etingi-back');
    if (s == null || s === '') {
      try { s = document.documentElement.getAttribute('data-etingi-back') || document.body && document.body.getAttribute('data-etingi-back'); } catch (e) { s = null; }
    }
    return s == null ? '' : String(s).trim();
  }
  function removeBack() { if (backEl && backEl.parentNode) backEl.parentNode.removeChild(backEl); backEl = null; }
  function buildBack(href) {
    css();
    var a = document.createElement('a');
    a.className = 'ea-back';
    a.href = href || gamesUrl();
    a.setAttribute('aria-label', 'Back to all games');
    a.innerHTML = '<span class="ea-back-arrow" aria-hidden="true">←</span><span class="ea-back-label">All Games</span>';
    return a;
  }
  function placeFixed(el) {
    el.classList.add('ea-back-fixed');
    // Run N Rumble: the HUD (hearts/stars, rescued friends) sits top-left during play, so the pill sits just under it.
    if (/\/run-n-rumble(\/|$)/i.test(location.pathname)) el.classList.add('ea-back-rnr');
    // Chess HUD topbar spans the top on phones; nudge slightly so the pill sits in the safe corner.
    if (/\/chess(\/|$)/i.test(location.pathname)) el.classList.add('ea-back-chess');
    document.body.appendChild(el);
  }
  function mountBack(target) {
    css();
    if (target === false || target === null || target === 'off' || target === 'false' || target === '0') {
      removeBack(); return null;
    }
    removeBack();
    var href = gamesUrl();
    if (target === undefined || target === true || target === 'auto') {
      backEl = buildBack(href);
      placeFixed(backEl);
      return backEl;
    }
    var el = typeof target === 'string' ? document.querySelector(target) : target;
    if (!el) return null;
    // If they pass a container, put the link inside it (unfixed).
    if (el.tagName && el.tagName.toLowerCase() === 'a' && el.classList.contains('ea-back')) {
      backEl = el; return backEl;
    }
    backEl = buildBack(href);
    backEl.classList.remove('ea-back-fixed', 'ea-back-tr', 'ea-back-rnr', 'ea-back-chess');
    el.appendChild(backEl);
    return backEl;
  }
  function autoBack() {
    var attr = backAttr().toLowerCase();
    if (attr === 'off' || attr === 'false' || attr === '0' || attr === 'no') return;
    if (isHubPage()) return;
    if (attr && attr !== 'on' && attr !== 'auto' && attr !== 'true' && attr !== 'yes') {
      // treat as selector
      if (document.querySelector(attr)) return mountBack(attr);
    }
    mountBack('auto');
  }
  // mount after DOM is ready so body exists and data-etingi-back on <body> is readable
  function scheduleAutoBack() {
    var go = function () { try { autoBack(); } catch (e) { console.error(e); } };
    if (document.body) go();
    else if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', go);
    else setTimeout(go, 0);
  }
  scheduleAutoBack();

  // ---- v2.0.1: Chess during a game — drop the pill below the full-width top HUD bar on phones ----
  function isVisible(node) {
    if (!node) return false;
    var cs = getComputedStyle(node);
    return cs.display !== 'none' && cs.visibility !== 'hidden';
  }
  function syncChessPill() {
    if (!backEl || !backEl.classList.contains('ea-back-chess')) return;
    var hud = document.getElementById('hud'), topbar = document.getElementById('topbar');
    backEl.classList.toggle('ea-back-below-hud', !!(hud && topbar && isVisible(hud) && isVisible(topbar)));
  }
  function watchChessHud() {
    if (!backEl || !backEl.classList.contains('ea-back-chess')) return;
    syncChessPill();
    if (!window.MutationObserver) return;
    var mo = new MutationObserver(syncChessPill);
    ['hud', 'menu'].forEach(function (id) {
      var n = document.getElementById(id);
      if (n) mo.observe(n, { attributes: true, attributeFilter: ['class', 'style', 'hidden'] });
    });
  }

  // ---- v2.0.1: "Created by AD Walker Builds" credit on game pages ----
  var CREDIT_TEXT = 'Created by AD Walker Builds';
  var CREDIT_RE = /created\s*by\s*a\.?\s*d\.?\s*walker\s*builds/i;
  function attrOf(name) {
    var v = SCRIPT && SCRIPT.getAttribute && SCRIPT.getAttribute(name);
    if (v == null || v === '') {
      try { v = document.documentElement.getAttribute(name) || (document.body && document.body.getAttribute(name)); } catch (e) { v = null; }
    }
    return v == null ? '' : String(v).trim().toLowerCase();
  }
  function isOff(v) { return v === 'off' || v === 'false' || v === '0' || v === 'no'; }
  // True when the page already shows the credit in its own markup (hidden menus count too, so it never doubles up).
  function pageHasCredit() {
    var nodes = document.body.querySelectorAll('footer, small, p, div, span');
    for (var i = 0; i < nodes.length; i++) {
      var n = nodes[i];
      if (n.classList.contains('ea-credit') || n.children.length > 2) continue;
      if (CREDIT_RE.test(n.textContent || '')) return true;
    }
    return false;
  }
  // Games that paint the credit on their canvas title screen (Run N Rumble) — a DOM footer would double it or cover play.
  function gameDrawsOwnCredit() { return /\/run-n-rumble(\/|$)/i.test(location.pathname); }
  // Chess: its menu (#menu) is the title screen and scrolls; put the credit at the end of it so play stays clear.
  function creditHost() {
    if (/\/chess(\/|$)/i.test(location.pathname)) { var m = document.getElementById('menu'); if (m) return m; }
    return document.body;
  }
  function mountCredit() {
    if (isOff(attrOf('data-etingi-footer')) || isHubPage()) return null;
    if (document.querySelector('.ea-credit') || pageHasCredit() || gameDrawsOwnCredit()) return null;
    css();
    var f = document.createElement('footer');
    f.className = 'ea-credit';
    f.textContent = CREDIT_TEXT;
    creditHost().appendChild(f);
    return f;
  }
  function scheduleCredit() {
    var go = function () { try { mountCredit(); watchChessHud(); } catch (e) { console.error(e); } };
    if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', go);
    else go();
  }
  scheduleCredit();

  var api = {
    version: '2.0.1', guestOnly: true,
    isGuest: isGuest, init: init, get ready() { return init(); },
    onChange: onChange, onAuthChange: onChange,
    promptSave: promptSave, mountMenu: mountMenu, render: render,
    requireLogin: requireLogin, signOut: signOut,
    getBetaEmails: betaEmails, setBetaEmails: setBetaEmails,
    open: noop, close: noop, toast: toast, errText: errText,
    get client() { return null; }, get user() { return null; }, get profile() { return null; },
    reloadProfile: function () { return Promise.resolve(null); },
    resetUrl: function () { return gamesUrl(); }, get recovery() { return false; }, get recoveryDone() { return true; },
    linkType: null, linkError: '',
    get usesSharedCookie() { return false; }, config: CFG,
    mountBack: mountBack, gamesUrl: gamesUrl
  };
  window.EtingiAuth = api;
})();
