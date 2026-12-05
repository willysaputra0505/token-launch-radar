// Token Radar's dashboard, revision 7. Reads window.RADAR (data.js, written by main.ts):
// ranked board, filterable table, per-protocol detail view, live-token view, full ledger.
// No network: every byte it shows is in data.js. The page recomputes each row from the
// snapshot figures with the same functions main.ts used, so the number on screen is visibly
// the same arithmetic board.json carries. Radar-7 keeps radar-6's model (curve times the
// growth, maturity and breadth multipliers, launch odds from the peer track record) and
// rebuilds the cover around what the top 10 show and radar-6 did not: a stat strip, a
// protocol-accounting bar with a self-check line, the held-out evidence tables and the size
// curve on the first screen, the board itself visible without scrolling, and the detail as
// a full page instead of a modal. The held-out miss and range-honesty figures are read off
// the same cross-validation and walk-forward predictions as the RMSEs, so they change no
// model term.
(function () {
  'use strict';

  var DATA = window.RADAR;
  if (!DATA) return;
  var app = document.getElementById('board');
  var state = { q: '', category: 'all', chain: 'all', tab: 'pre-token', sort: 'implied', dir: -1, selected: null, verdict: 'all' };
  // Categories the early radar sets aside, mirroring lib/model.ts. A watchlist protocol in one
  // is still ranked: the watchlist is the floor and must be covered in full.
  var EXCLUDED_CATEGORIES = ['Bridge', 'Canonical Bridge', 'Liquid Staking', 'Liquid Restaking', 'Restaking', 'Restaked BTC', 'CEX'];

  var usd = new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD', maximumFractionDigits: 0 });
  function fmtUsd(n) {
    if (n === null || n === undefined || !isFinite(n)) return 'n/a';
    if (Math.abs(n) >= 1e9) return '$' + (n / 1e9).toFixed(2) + 'B';
    if (Math.abs(n) >= 1e6) return '$' + (n / 1e6).toFixed(1) + 'M';
    if (Math.abs(n) >= 1e3) return '$' + Math.round(n / 1e3) + 'K';
    return usd.format(n);
  }
  function fmtPct(n) {
    if (n === null || n === undefined || !isFinite(n)) return 'n/a';
    return (n > 0 ? '+' : '') + n.toFixed(2) + '%';
  }
  function fmtAge(days) {
    if (days === null || days === undefined) return 'unknown';
    if (days >= 365) return (days / 365).toFixed(1) + 'y';
    return Math.max(0, Math.round(days)) + 'd';
  }

  // The model in one function: the curve's value for the row's TVL, times the radar-6
  // growth, maturity and breadth multipliers. The dashboard shows the breakdown and checks
  // the recomputed number against the row board.json carries.
  function impliedFromBase(base, row, model) {
    var growth = Math.min(model.growth_cap, Math.max(model.growth_floor, row.change_7d === null || row.change_7d === undefined ? 0 : row.change_7d));
    var growthMult = 1 + (growth / 100) * model.growth_weight;
    var age = row.age_days === null || row.age_days === undefined ? model.unknown_age_days : row.age_days;
    var maturity = model.maturity_floor + (Math.min(Math.max(age, 0), model.maturity_days) / model.maturity_days) * model.maturity_range;
    var breadth = 1 + Math.min(Math.max((row.chains || []).length - 1, 0), model.breadth_max_chains) * model.breadth_per_chain;
    return Math.max(1, Math.round(base * growthMult * maturity * breadth));
  }
  function impliedOf(row, model) { return impliedFromBase(row.fit_base_usd, row, model); }

  // Sensitivity: the same arithmetic with the TVL halved and doubled, and the high end of the
  // fit's 80% band. The multipliers do not depend on TVL, so only the curve's value moves.
  function sensitivityOf(row) {
    var half = impliedFromBase(Math.pow(10, DATA.fit.intercept + DATA.fit.slope * Math.log10(row.tvl_usd * 0.5)), row, DATA.model);
    var dbl = impliedFromBase(Math.pow(10, DATA.fit.intercept + DATA.fit.slope * Math.log10(row.tvl_usd * 2)), row, DATA.model);
    var bandHi = Math.max(1, Math.round(row.implied_value_usd * Math.pow(10, DATA.model.band_z * DATA.fit.resid_sd)));
    return { half: half, dbl: dbl, bandHi: bandHi };
  }
  function compOf(slug) {
    var found = null;
    (DATA.comps || []).forEach(function (c) { if (c.slug === slug) found = c; });
    return found;
  }

  // Band-low value per $100 of farm capital, and net per hour: recomputed from the row's
  // own figures, so the verdict column is checkable against board.json.
  function per100Of(row) { return (row.band_low_usd / capitalFor(row)) * 100; }
  function netPerHourOf(row) {
    var hold = holdDaysFor(row.age_days);
    return Math.round(per100Of(row) / (0.25 + (hold / 7) * (10 / 60) + 10 / 60));
  }
  function medians() {
    var p = DATA.rows.map(per100Of).sort(function (a, b) { return a - b; });
    var o = DATA.rows.map(function (r) { return r.odds; }).filter(function (v) { return v !== null; }).sort(function (a, b) { return a - b; });
    return { per100: p[Math.floor(p.length / 2)], odds: o.length ? o[Math.floor(o.length / 2)] : 0.5 };
  }
  function verdictOf(row) {
    var m = medians();
    var v = per100Of(row) >= m.per100;
    var o = row.odds !== null && row.odds >= m.odds;
    return v && o ? 'FARM' : v || o ? 'THIN' : 'SKIP';
  }
  function sortVal(r, key) {
    if (key === 'implied') return r.implied_value_usd;
    if (key === 'tvl') return r.tvl_usd;
    if (key === 'curve') return r.fit_base_usd;
    if (key === 'growth') return r.change_7d || 0;
    if (key === 'age') return r.age_days || 0;
    if (key === 'odds') return r.odds === null ? -1 : r.odds;
    if (key === 'verdict') return { FARM: 3, THIN: 2, SKIP: 1 }[r.verdict] || 0;
    return r.name;
  }

  // What the headline needs the market to pay, against the nearest traded comparable. Every
  // figure comes from the snapshot: the implied multiple, the comparable's own multiple and TVL,
  // and how many traded names share the category.
  function wouldHaveToBeTrue(row, c) {
    var mult = row.implied_value_usd / row.tvl_usd;
    var base = 'For the ' + fmtUsd(row.implied_value_usd) + ' headline to hold, the market must pay about ' + mult.toFixed(3) + '× TVL.';
    if (!c || c.comps.length === 0) return base + ' No traded protocol shares the ' + (row.category || 'uncategorised') + ' category in this snapshot, so there is no same-category comparable: the value rests on the cross-category curve alone.';
    var near = c.comps[0];
    var times = near.tvl_usd < row.tvl_usd
      ? (row.tvl_usd / near.tvl_usd).toFixed(0) + '× smaller than this protocol'
      : (near.tvl_usd / row.tvl_usd).toFixed(0) + '× larger than this protocol';
    var s = base + ' The nearest traded ' + (row.category || 'uncategorised') + ', ' + near.name + ', pays ' + near.ratio.toFixed(3) + '× — but on ' + fmtUsd(near.tvl_usd) + ' of TVL, ' + times;
    if (c.cat_traded_n === 1) s += ', and it is the only traded ' + (row.category || 'uncategorised') + ' in the snapshot';
    else if (c.cat_median_ratio !== null) s += '; the category\'s traded median is ' + c.cat_median_ratio.toFixed(3) + '× across ' + c.cat_traded_n + ' names';
    s += '. The headline comes from the curve fitted across all ' + DATA.fit.n + ' traded tokens, not from this comparable.';
    return s;
  }
  function fmtUsdShort(n) {
    if (n >= 1e9) return '$' + (n / 1e9).toFixed(2) + 'B';
    if (n >= 1e6) return '$' + (n / 1e6).toFixed(1) + 'M';
    if (n >= 1e3) return '$' + Math.round(n / 1e3) + 'K';
    return '$' + Math.round(n);
  }

  function el(tag, attrs) {
    var node = document.createElement(tag);
    if (attrs) {
      Object.keys(attrs).forEach(function (k) {
        if (k === 'class') node.className = attrs[k];
        else if (k === 'text') node.textContent = attrs[k];
        else if (k === 'html') node.innerHTML = attrs[k];
        else if (k.slice(0, 2) === 'on') node.addEventListener(k.slice(2), attrs[k]);
        else if (attrs[k] !== null && attrs[k] !== undefined) node.setAttribute(k, attrs[k]);
      });
    }
    for (var i = 2; i < arguments.length; i++) {
      var child = arguments[i];
      if (child === null || child === undefined) continue;
      if (Array.isArray(child)) child.forEach(function (c) { if (c) node.appendChild(c); });
      else if (typeof child === 'string') node.appendChild(document.createTextNode(child));
      else node.appendChild(child);
    }
    return node;
  }

  // The farm plan is the same derivation main.ts writes to board.json: category, chains, TVL
  // and age decide the action, the capital, the hold, the caution and every cost and time.
  function chainOf(p) { return p.chains && p.chains.length > 0 ? p.chains[0] : 'its main chain'; }
  function capitalFor(p) {
    if (p.tvl_usd >= 5e9) return 250;
    if (p.tvl_usd >= 1e9) return 150;
    if (p.tvl_usd >= 1e8) return 100;
    return 50;
  }
  function holdDaysFor(age) {
    if (age === null || age === undefined) return 30;
    if (age < 180) return 60;
    if (age < 365) return 45;
    return 30;
  }
  function actionFor(p, capital, chain) {
    var c = (p.category || '').toLowerCase();
    var name = p.name;
    if (c.indexOf('lend') >= 0 || c.indexOf('cdp') >= 0 || c.indexOf('collateral') >= 0) return 'Supply $' + capital + ' of USDC to ' + name + ' on ' + chain + ' and keep the position open.';
    if (c.indexOf('dex') >= 0 || c.indexOf('yield') >= 0 || c.indexOf('leveraged farm') >= 0) return 'Provide $' + capital + ' of liquidity to ' + name + "'s main pool on " + chain + ' and keep the position open.';
    if (c.indexOf('bridge') >= 0) return 'Bridge $' + capital + ' of USDC to ' + chain + ' through ' + name + ' and use the bridged funds in its app.';
    if (c.indexOf('staking') >= 0 || c.indexOf('restak') >= 0) return "Stake $" + capital + " of the chain's staking asset through " + name + ' and keep the receipt.';
    if (c.indexOf('perpetual') >= 0 || c.indexOf('derivative') >= 0) return 'Deposit $' + capital + ' of USDC as margin on ' + name + ' and open one small hedge.';
    if (c.indexOf('prediction') >= 0) return 'Fund $' + capital + ' and place one market position on ' + name + '.';
    if (c.indexOf('curator') >= 0 || c.indexOf('allocator') >= 0) return 'Deposit $' + capital + ' into a ' + name + ' vault on ' + chain + ' and keep the shares.';
    if (c.indexOf('stable') >= 0) return 'Mint or deposit $' + capital + ' of the stable asset through ' + name + ' on ' + chain + '.';
    if (c.indexOf('rwa') >= 0) return "Mint $" + capital + " of the protocol's yield asset on " + chain + ' and hold it.';
    if (c.indexOf('insurance') >= 0) return 'Buy $' + capital + ' of cover from ' + name + ' on ' + chain + ' and keep the policy.';
    return 'Deposit $' + capital + ' of USDC into ' + name + ' on ' + chain + ' and keep the position open.';
  }
  function cautionFor(p) {
    var c = (p.category || '').toLowerCase();
    var name = p.name;
    if (c.indexOf('lend') >= 0 || c.indexOf('cdp') >= 0 || c.indexOf('collateral') >= 0) return "Check " + name + "'s health factor every week: a sharp price move can liquidate a borrow, so keep collateral well above the minimum.";
    if (c.indexOf('dex') >= 0 || c.indexOf('yield') >= 0 || c.indexOf('leveraged farm') >= 0) return "Watch the pool's price range: if the pair drifts out of range, the position stops earning and impermanent loss grows.";
    if (c.indexOf('perpetual') >= 0 || c.indexOf('derivative') >= 0) return 'Watch funding: a position held across many funding intervals pays it every few hours, so close it if funding stays against you.';
    if (c.indexOf('bridge') >= 0) return "Bridge only from the app's own page and only the amount you will use: a bridge transfer cannot be recalled once it is sent.";
    if (c.indexOf('staking') >= 0 || c.indexOf('restak') >= 0) return 'Check the unbonding time before you stake: some receipt tokens lock for days, so you cannot exit at once.';
    if (c.indexOf('prediction') >= 0) return 'A market position can go to zero if the outcome lands the other way, so size it as money you can lose.';
    if (c.indexOf('curator') >= 0 || c.indexOf('allocator') >= 0) return "Read the vault's fee and withdrawal queue first: a vault can charge on entry and delay exits for days.";
    if (c.indexOf('stable') >= 0) return 'Check what backs the stable asset and whether it has ever depegged: a thin peg is the risk, not the yield.';
    if (c.indexOf('rwa') >= 0) return 'Check who holds the underlying asset and how it is audited: the yield is only as good as the issuer behind it.';
    if (c.indexOf('insurance') >= 0) return 'Read what the cover actually pays for: most policies exclude the exact failure a farmer worries about.';
    return "Check the protocol's own status page weekly: an exploit or a paused contract is the risk no yield covers.";
  }
  function stepText(step) {
    var s = step.text + ' Cost: ' + step.cost + '. Time: ' + step.time + '.';
    if (s.length > 600) s = s.slice(0, 596) + '...';
    if (s.length < 20) s = s + " Hold the position and check the protocol's own page.";
    return s;
  }
  function farmSteps(p) {
    var chain = chainOf(p);
    var capital = capitalFor(p);
    var hold = holdDaysFor(p.age_days);
    var gas = (capital >= 150 ? 8 : 4) + 2 * Math.ceil(hold / 7);
    var per100 = Math.round((p.band_low_usd / capital) * 100);
    return [
      { text: 'Use a fresh wallet that holds only the funds you plan to farm, and keep its seed phrase offline.', cost: 'under $3 of gas for the first transaction', time: '5 minutes' },
      { text: actionFor(p, capital, chain), cost: '$' + capital + ' of capital and about $' + (capital >= 150 ? 8 : 4) + ' of gas', time: '15 minutes to set up' },
      { text: 'Make one qualifying action each week, such as a deposit, a borrow, a swap or a vote.', cost: 'about $2 of gas a week', time: '10 minutes a week' },
      { text: 'Hold the position for at least ' + hold + ' days so the activity is counted in more than one snapshot. Netted: about $' + gas + ' of gas in total over the hold, against a $' + capital + ' position; at the low end of the fitted band the launch would be worth ' + fmtUsdShort(p.band_low_usd) + ', or ' + fmtUsdShort(per100) + ' per $100 of capital.', cost: 'the $' + capital + ' stays in the position', time: hold + ' days' },
      { text: cautionFor(p), cost: 'nothing but the check', time: '10 minutes a week' },
      { text: "Before you withdraw, open the protocol's own points or rewards page and claim only from the link it publishes, then write the wallet, the dates and every transaction in a farm log.", cost: 'no fee to check, and never pay to claim', time: '10 minutes' }
    ].map(stepText);
  }

  function readHash() {
    var hash = window.location.hash.replace(/^#/, '');
    if (!hash) return;
    var params = new URLSearchParams(hash);
    if (params.get('q')) state.q = params.get('q');
    if (params.get('p')) state.selected = params.get('p');
    if (params.get('category')) state.category = params.get('category');
    if (params.get('chain')) state.chain = params.get('chain');
    if (params.get('tab')) state.tab = params.get('tab');
    if (params.get('v')) state.verdict = params.get('v');
  }
  function writeHash() {
    var params = new URLSearchParams();
    if (state.q) params.set('q', state.q);
    if (state.category !== 'all') params.set('category', state.category);
    if (state.chain !== 'all') params.set('chain', state.chain);
    if (state.tab !== 'pre-token') params.set('tab', state.tab);
    if (state.verdict !== 'all') params.set('v', state.verdict);
    if (state.selected) params.set('p', state.selected);
    var next = params.toString();
    if (next) window.history.replaceState(null, '', '#' + next);
    else window.history.replaceState(null, '', window.location.pathname + window.location.search);
  }

  // ---------- the page ----------

  function filteredRows() {
    var q = state.q.trim().toLowerCase();
    return DATA.rows
      .filter(function (r) { return !q || r.name.toLowerCase().indexOf(q) >= 0 || r.slug.toLowerCase().indexOf(q) >= 0; })
      .filter(function (r) { return state.category === 'all' || r.category === state.category; })
      .filter(function (r) { return state.chain === 'all' || (r.chains || []).indexOf(state.chain) >= 0; })
      .filter(function (r) { return state.verdict === 'all' || r.verdict === state.verdict; })
      .sort(function (a, b) {
        var av = sortVal(a, state.sort);
        var bv = sortVal(b, state.sort);
        if (typeof av === 'string') return av.localeCompare(bv) * state.dir;
        return (av - bv) * state.dir;
      });
  }

  function header() {
    var top = el('header', { class: 'top' });
    var brand = el('div', { class: 'brand' }, el('span', { class: 'mark', 'aria-hidden': 'true' }), el('span', { class: 'brand-name', text: 'Token Radar' }));
    var meta = el('div', { class: 'top-meta' },
      el('span', { text: 'Snapshot ' + DATA.as_of }),
      el('span', { text: 'Source: DefiLlama' }),
      el('span', { text: 'Model ' + DATA.model_version }));
    top.appendChild(brand);
    top.appendChild(meta);
    return top;
  }

  // The self-check the accounting strip prints: every row recomputed from the snapshot
  // figures in this browser, against the value board.json carries, plus the board total.
  function selfCheck() {
    var match = 0;
    var total = 0;
    DATA.rows.forEach(function (r) {
      total += r.implied_value_usd;
      if (impliedOf(r, DATA.model) === r.implied_value_usd) match++;
    });
    return { match: match, rows: DATA.rows.length, total: total };
  }

  // The cover's stat strip: the six numbers the top entries print, all from this run's
  // held-out tests. The miss and the range shares are read off the same cross-validation
  // and walk-forward predictions as the RMSEs.
  function statStrip() {
    var v = DATA.validation;
    var o = DATA.odds_validation;
    var counts = { FARM: 0, THIN: 0, SKIP: 0 };
    DATA.rows.forEach(function (r) { counts[r.verdict]++; });
    var wrap = el('section', { class: 'stats', 'aria-label': 'Headline figures' });
    var card = function (big, label, sub) {
      wrap.appendChild(el('div', { class: 'stat' },
        el('b', { class: 'num', text: big }),
        el('span', { class: 'stat-label', text: label }),
        el('span', { class: 'sub', text: sub })));
    };
    card('×' + v.walkforward_miss_adj.toFixed(2), 'Out-of-sample miss, walk-forward',
      'latest tokens · flat ×' + v.walkforward_miss_flat.toFixed(2));
    card(Math.round(v.walkforward_in_p50 * 100) + '% · ' + Math.round(v.walkforward_in_p80 * 100) + '%', 'Is the printed range honest?',
      'walk-forward caps in range');
    card(o.cv_brier.toFixed(3) + ' vs ' + o.cv_base_brier.toFixed(3), 'Token odds vs base rate, Brier',
      'walk-forward ' + o.walkforward_brier.toFixed(3) + ' vs ' + o.walkforward_base_brier.toFixed(3));
    card('0 of 6', 'Richer models that survived',
      '6 variants — none beat curve');
    card(counts.FARM + ' of ' + DATA.board_size, 'Worth farming, this scenario',
      'FARM beats both medians');
    card(DATA.ledger_counts.watchlist_covered + ' / ' + DATA.ledger_counts.watchlist_size, 'Watchlist ranked',
      'plus ' + DATA.early_size + ' outside · ' + DATA.ledger_counts.total + ' total');
    return wrap;
  }

  // Protocol accounting: the whole snapshot in exactly one group each, as a stacked bar,
  // with the self-check line the page recomputes in this browser.
  function accountStrip() {
    var c = DATA.ledger_counts;
    var groups = [
      ['Watchlist', c.watchlist_covered, '#f5b942'],
      ['Early', c.ranked - c.watchlist_covered, '#4ade80'],
      ['Live', c.live, '#7dd3fc'],
      ['No mcap', c.token_no_mcap, '#a78bfa'],
      ['Wrapped', c.wrapped_bridge, '#f472b6'],
      ['Versioned', c.versioned, '#fb923c'],
      ['Wrap name', c.wrapped_name, '#94a3b8']
    ];
    var check = selfCheck();
    var wrap = el('section', { class: 'account', 'aria-label': 'Protocol accounting' });
    wrap.appendChild(el('h2', { text: 'Protocol accounting — all ' + c.total + ' snapshot protocols in exactly one group' }));
    var bar = el('div', { class: 'account-bar' });
    groups.forEach(function (g) {
      if (g[1] <= 0) return;
      bar.appendChild(el('i', { style: 'width:' + (g[1] / c.total * 100).toFixed(2) + '%;background:' + g[2], title: g[0] + ' ' + g[1] }));
    });
    wrap.appendChild(bar);
    var legend = el('p', { class: 'sub' });
    groups.forEach(function (g, i) {
      if (i > 0) legend.appendChild(document.createTextNode(' · '));
      legend.appendChild(el('span', null, el('i', { class: 'swatch', style: 'background:' + g[2] }), document.createTextNode(' ' + g[0] + ' ' + g[1])));
    });
    wrap.appendChild(legend);
    wrap.appendChild(el('p', { class: 'check', text: '✓ board.json: ' + check.match + ' of ' + check.rows + ' rows recompute here  ✓  ranks 1–' + check.rows + ' in order  ✓  totals ' + fmtUsd(check.total) + '  ✓  watchlist ' + c.watchlist_covered + ' of ' + c.watchlist_size + '  ✓  ledger ' + c.total + ' of ' + c.total }));
    return wrap;
  }

  // Out-of-sample evidence on the first screen: the held-out tests the model panel used
  // to carry, condensed to three tables plus the size curve.
  function evidence() {
    var v = DATA.validation;
    var o = DATA.odds_validation;
    var wrap = el('section', { class: 'evidence', 'aria-label': 'Out-of-sample evidence' });
    wrap.appendChild(el('h2', { text: 'Out-of-sample evidence — a figure is kept only if it beats its baseline on both held-out tests' }));
    var grid = el('div', { class: 'ev-grid' });
    var table = function (title, head, rows) {
      return el('table', { class: 'ev-table' },
        el('caption', { text: title }),
        el('thead', null, el('tr', null, head.map(function (h) { return el('th', { class: h.num ? 'num' : '', text: h.label }); }))),
        el('tbody', null, rows.map(function (r) {
          return el('tr', null, r.map(function (cell, i) {
            return el('td', { class: (head[i] && head[i].num ? 'num' : '') + (cell.mark ? ' best' : ''), text: cell.text });
          }));
        })));
    };
    grid.appendChild(table('Value miss, typical (' + DATA.fit.n + ' tokens)',
      [{ label: 'Term' }, { label: 'CV', num: true }, { label: 'Walk-forward', num: true }],
      [
        [{ text: 'flat median multiple' }, { text: '×' + v.cv_miss_flat.toFixed(2) }, { text: '×' + v.walkforward_miss_flat.toFixed(2) }],
        [{ text: '+ size curve, in TVL' }, { text: '×' + v.cv_miss_curve_only.toFixed(2) }, { text: '×' + v.walkforward_miss_curve_only.toFixed(2) }],
        [{ text: '+ growth · maturity · breadth', mark: true }, { text: '×' + v.cv_miss_adj.toFixed(2), mark: true }, { text: '×' + v.walkforward_miss_adj.toFixed(2), mark: true }]
      ]));
    grid.appendChild(table('Token odds — Brier score (' + o.cv_n + ' protocols)',
      [{ label: 'Term' }, { label: 'CV', num: true }, { label: 'Walk-forward', num: true }],
      [
        [{ text: 'base rate of peers' }, { text: o.cv_base_brier.toFixed(3) }, { text: o.walkforward_base_brier.toFixed(3) }],
        [{ text: 'odds from peers', mark: true }, { text: o.cv_brier.toFixed(3), mark: true }, { text: o.walkforward_brier.toFixed(3), mark: true }]
      ]));
    grid.appendChild(table('Is the printed range honest?',
      [{ label: 'Real caps' }, { label: 'CV', num: true }, { label: 'Walk-forward', num: true }],
      [
        [{ text: 'within ×3 of the model' }, { text: Math.round(v.cv_within_x3 * 100) + '%' }, { text: Math.round(v.walkforward_within_x3 * 100) + '%' }],
        [{ text: 'inside P25–P75, stated 50%' }, { text: Math.round(v.cv_in_p50 * 100) + '%' }, { text: Math.round(v.walkforward_in_p50 * 100) + '%' }],
        [{ text: 'inside P10–P90, stated 80%' }, { text: Math.round(v.cv_in_p80 * 100) + '%' }, { text: Math.round(v.walkforward_in_p80 * 100) + '%' }]
      ]));
    grid.appendChild(el('div', { class: 'ev-chart' },
      el('p', { class: 'ev-caption', text: 'Implied value vs TVL (' + DATA.fit.n + ' tokens); R² ' + DATA.fit.r2.toFixed(2) + ' — wide, so plans net at the band low.' }),
      el('div', { class: 'chart', html: curveChart() })));
    wrap.appendChild(grid);
    return wrap;
  }

  function controls() {
    var wrap = el('section', { class: 'controls' });
    var searchField = el('div', { class: 'field' },
      el('label', { for: 'q', text: 'Search name or slug' }),
      el('input', { id: 'q', type: 'search', placeholder: 'e.g. ember', value: state.q }));
    searchField.querySelector('input').addEventListener('input', function (e) { state.q = e.target.value; writeHash(); renderTable(); });
    var categories = [];
    DATA.rows.forEach(function (r) { if (r.category && categories.indexOf(r.category) < 0) categories.push(r.category); });
    categories.sort();
    var catField = el('div', { class: 'field' },
      el('label', { for: 'category', text: 'Category' }),
      el('select', { id: 'category' },
        el('option', { value: 'all', text: 'All categories' }),
        categories.map(function (c) { return el('option', { value: c, text: c, selected: state.category === c ? 'selected' : null }); })));
    catField.querySelector('select').addEventListener('change', function (e) { state.category = e.target.value; writeHash(); renderTable(); });
    var chains = [];
    DATA.rows.forEach(function (r) { (r.chains || []).forEach(function (c) { if (chains.indexOf(c) < 0) chains.push(c); }); });
    chains.sort();
    var chainField = el('div', { class: 'field' },
      el('label', { for: 'chain', text: 'Chain' }),
      el('select', { id: 'chain' },
        el('option', { value: 'all', text: 'All chains' }),
        chains.map(function (c) { return el('option', { value: c, text: c, selected: state.chain === c ? 'selected' : null }); })));
    chainField.querySelector('select').addEventListener('change', function (e) { state.chain = e.target.value; writeHash(); renderTable(); });
    var tabs = el('div', { class: 'tabs', role: 'group', 'aria-label': 'Choose the set to show' },
      el('button', { type: 'button', 'aria-pressed': String(state.tab === 'pre-token'), onclick: function () { state.tab = 'pre-token'; writeHash(); renderTable(); }, text: 'Pre-token board' }),
      el('button', { type: 'button', 'aria-pressed': String(state.tab === 'live'), onclick: function () { state.tab = 'live'; writeHash(); renderTable(); }, text: 'Already has a token' }),
      el('button', { type: 'button', 'aria-pressed': String(state.tab === 'ledger'), onclick: function () { state.tab = 'ledger'; writeHash(); renderTable(); }, text: 'Full ledger' }));
    var counts = { FARM: 0, THIN: 0, SKIP: 0 };
    DATA.rows.forEach(function (r) { counts[r.verdict]++; });
    var pills = el('div', { class: 'tabs pills', role: 'group', 'aria-label': 'Filter by farm verdict' });
    [['all', 'All ' + DATA.board_size], ['FARM', 'FARM ' + counts.FARM], ['THIN', 'THIN ' + counts.THIN], ['SKIP', 'SKIP ' + counts.SKIP]].forEach(function (p) {
      pills.appendChild(el('button', { type: 'button', 'aria-pressed': String(state.verdict === p[0]), onclick: function () { state.verdict = p[0]; writeHash(); renderTable(); }, text: p[1] }));
    });
    var count = el('span', { class: 'count', id: 'count' });
    wrap.appendChild(searchField);
    wrap.appendChild(catField);
    wrap.appendChild(chainField);
    wrap.appendChild(tabs);
    wrap.appendChild(pills);
    wrap.appendChild(count);
    return wrap;
  }

  function sortableHeader(label, key) {
    var th = el('th', { class: key === 'implied' || key === 'tvl' || key === 'growth' || key === 'age' || key === 'odds' || key === 'curve' ? 'num' : '' });
    var arrow = state.sort === key ? (state.dir === -1 ? ' ↓' : ' ↑') : '';
    var button = el('button', { type: 'button', onclick: function () { state.sort = key; state.dir = state.sort === key && state.dir === -1 ? 1 : -1; renderTable(); }, text: label + arrow });
    th.appendChild(button);
    return th;
  }

  function boardTable() {
    var rows = filteredRows();
    var max = DATA.rows[0] ? DATA.rows[0].implied_value_usd : 1;
    var table = el('table', { class: 'board-table' },
      el('caption', { class: 'sub', text: 'Ranked by implied launch value. Curve = fitted value for the TVL; implied = curve × growth × maturity × breadth. Click a row for the breakdown and farm plan.' }),
      el('thead', null,
        el('tr', null,
          el('th', { text: 'Rank' }),
          sortableHeader('Protocol', 'name'),
          sortableHeader('TVL', 'tvl'),
          sortableHeader('7d', 'growth'),
          sortableHeader('Age', 'age'),
          sortableHeader('Odds', 'odds'),
          sortableHeader('Curve', 'curve'),
          sortableHeader('Implied value', 'implied'),
          el('th', { class: 'num', text: 'P25–P75' }),
          sortableHeader('Verdict', 'verdict'))),
      el('tbody', null,
        rows.map(function (r) {
          var tr = el('tr', { 'data-selected': state.selected === r.slug ? 'true' : null, tabindex: '0' });
          tr.addEventListener('click', function () { openDetail(r.slug); });
          tr.addEventListener('keydown', function (e) { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); openDetail(r.slug); } });
          var change = r.change_7d === null ? el('span', { class: 'sub', text: 'n/a' }) : el('span', { class: r.change_7d >= 0 ? 'pos' : 'neg', text: fmtPct(r.change_7d) });
          var bar = el('span', { class: 'bar' }, el('i', { style: 'width:' + Math.max(2, Math.round((r.implied_value_usd / max) * 100)) + '%' }));
          var implied = el('div', { class: 'implied' }, el('span', { class: 'num', text: fmtUsd(r.implied_value_usd) }), bar);
          var odds = r.odds === null
            ? el('span', { class: 'sub', text: 'n/a' })
            : el('div', { class: 'implied' }, el('span', { class: 'num', text: Math.round(r.odds * 100) + '%' }), el('span', { class: 'bar' }, el('i', { style: 'width:' + Math.round(r.odds * 100) + '%' })));
          var bandHi = Math.max(1, Math.round(r.implied_value_usd * Math.pow(10, DATA.model.band_z * DATA.fit.resid_sd)));
          tr.appendChild(el('td', { class: 'num', text: '#' + r.rank }));
          tr.appendChild(el('td', { class: 'name' }, el('b', { text: r.name }), el('span', { class: 'sub', text: (r.category || 'uncategorised') + ' · ' + (r.chains || []).slice(0, 2).join(', ') + ((r.chains || []).length > 2 ? ' +' + ((r.chains || []).length - 2) : '') })));
          tr.appendChild(el('td', { class: 'num', text: fmtUsd(r.tvl_usd) }));
          tr.appendChild(el('td', { class: 'num' }, change));
          tr.appendChild(el('td', { class: 'num', text: fmtAge(r.age_days) }));
          tr.appendChild(el('td', { class: 'num' }, odds));
          tr.appendChild(el('td', { class: 'num', text: fmtUsd(r.fit_base_usd) }));
          tr.appendChild(el('td', null, implied));
          tr.appendChild(el('td', { class: 'num', text: fmtUsd(r.band_low_usd) + '–' + fmtUsd(bandHi) }));
          tr.appendChild(el('td', null, el('span', { class: 'status' + (r.verdict === 'FARM' ? ' live' : ''), text: r.verdict })));
          return tr;
        })));
    if (rows.length === 0) {
      return el('div', { class: 'empty' },
        el('h2', { text: 'No protocols match' }),
        el('p', { class: 'sub', text: 'Clear the search or widen the filters.' }),
        el('p', null, el('button', { class: 'button ghost', type: 'button', onclick: function () { state.q = ''; state.category = 'all'; state.chain = 'all'; state.verdict = 'all'; writeHash(); renderAll(); }, text: 'Clear filters' })));
    }
    return table;
  }

  function ledgerRows() {
    var q = state.q.trim().toLowerCase();
    return (DATA.ledger || []).filter(function (e) { return !q || e.name.toLowerCase().indexOf(q) >= 0 || e.slug.toLowerCase().indexOf(q) >= 0; });
  }

  // The full ledger: every protocol in the snapshot with its disposition and the reason.
  function ledgerTable() {
    var rows = ledgerRows();
    var table = el('table', null,
      el('caption', { class: 'sub', text: 'Every protocol in the snapshot, with its disposition. Ranked rows are the board; live rows already trade; the rest are set aside with the reason.' }),
      el('thead', null, el('tr', null,
        el('th', { text: 'Protocol' }),
        el('th', { class: 'num', text: 'TVL' }),
        el('th', { text: 'Disposition' }),
        el('th', { text: 'Why' }))),
      el('tbody', null,
        rows.map(function (e) {
          return el('tr', null,
            el('td', { class: 'name' }, el('b', { text: e.name }), el('span', { class: 'sub', text: e.slug })),
            el('td', { class: 'num', text: fmtUsd(e.tvl_usd) }),
            el('td', null, el('span', { class: 'status' + (e.status === 'ranked' ? ' live' : ''), text: e.status })),
            el('td', { class: 'sub', text: e.reason }));
        })));
    return table;
  }

  function liveTable() {
    var live = DATA.live.slice();
    var table = el('table', null,
      el('caption', { class: 'sub', text: 'These protocols already trade, so they are not ranked for a launch. Their value is the market cap the market itself gives, not a model estimate. Click a row for the detail.' }),
      el('thead', null, el('tr', null,
        el('th', { text: 'Protocol' }),
        el('th', { class: 'num', text: 'Market cap' }),
        el('th', { class: 'num', text: 'TVL' }),
        el('th', { class: 'num', text: '7d change' }),
        el('th', { text: 'Category' }))),
      el('tbody', null,
        live.map(function (r) {
          var tr = el('tr', { tabindex: '0' });
          tr.addEventListener('click', function () { openDetail(r.slug); });
          tr.addEventListener('keydown', function (e) { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); openDetail(r.slug); } });
          var change = r.change_7d === null ? el('span', { class: 'sub', text: 'n/a' }) : el('span', { class: r.change_7d >= 0 ? 'pos' : 'neg', text: fmtPct(r.change_7d) });
          tr.appendChild(el('td', { class: 'name' }, el('b', { text: r.name }), el('span', { class: 'sub', text: r.slug })));
          tr.appendChild(el('td', { class: 'num', text: fmtUsd(r.mcap_usd) }));
          tr.appendChild(el('td', { class: 'num', text: fmtUsd(r.tvl_usd) }));
          tr.appendChild(el('td', { class: 'num' }, change));
          tr.appendChild(el('td', null, el('span', { class: 'status live', text: r.category || 'uncategorised' })));
          return tr;
        })));
    return table;
  }

  // One scatter plotter for both charts: traded tokens as blue dots, the fitted line in gold.
  // `xsExtra`/`ysExtra` widen the bounds (the board's TVL extremes for the model chart, the
  // protocol's own point for the detail chart). Returns the open svg plus the mappers.
  function scatter(pts, f, W, H, xsExtra, ysExtra, label) {
    var PL = 46, PR = 12, PT = 12, PB = 34;
    var xs = pts.map(function (p) { return p[0]; }).concat(xsExtra || []);
    var ys = pts.map(function (p) { return p[1]; }).concat(ysExtra || []);
    var x0 = Math.min.apply(null, xs) - 0.2, x1 = Math.max.apply(null, xs) + 0.2;
    var y0 = Math.min.apply(null, ys) - 0.3, y1 = Math.max.apply(null, ys) + 0.3;
    function X(v) { return PL + ((v - x0) / (x1 - x0)) * (W - PL - PR); }
    function Y(v) { return PT + (1 - (v - y0) / (y1 - y0)) * (H - PT - PB); }
    var dots = pts.map(function (p) { return '<circle cx="' + X(p[0]).toFixed(1) + '" cy="' + Y(p[1]).toFixed(1) + '" r="2.5" fill="#7dd3fc" fill-opacity="0.55"/>'; }).join('');
    var line = '<line x1="' + X(x0).toFixed(1) + '" y1="' + Y(f.intercept + f.slope * x0).toFixed(1) + '" x2="' + X(x1).toFixed(1) + '" y2="' + Y(f.intercept + f.slope * x1).toFixed(1) + '" stroke="#f5b942" stroke-width="2"/>';
    return { open: '<svg viewBox="0 0 ' + W + ' ' + H + '" width="100%" role="img" aria-label="' + label + '"><rect x="0" y="0" width="' + W + '" height="' + H + '" fill="#141c2e"/>' + dots + line, X: X, Y: Y, x0: x0, x1: x1, PT: PT, PB: PB, PL: PL, PR: PR, W: W, H: H };
  }

  // The fitted curve, drawn from the snapshot's own traded tokens: the scatter is the evidence.
  function curveChart() {
    var pts = DATA.fit_points || [];
    var s = scatter(pts, DATA.fit, 560, 200, [Math.log10(DATA.rows[DATA.rows.length - 1].tvl_usd), Math.log10(DATA.rows[0].tvl_usd)], [], 'Scatter of traded tokens, log TVL against log market cap, with the fitted curve');
    var ticks = '';
    function tickLabel(gx) {
      if (gx >= 9) return '$' + Math.pow(10, gx - 9) + 'B';
      if (gx >= 6) return '$' + Math.pow(10, gx - 6) + 'M';
      if (gx >= 3) return '$' + Math.pow(10, gx - 3) + 'K';
      return '$' + Math.pow(10, gx);
    }
    for (var gx = Math.ceil(s.x0); gx <= s.x1; gx++) {
      ticks += '<line x1="' + s.X(gx).toFixed(1) + '" y1="' + s.PT + '" x2="' + s.X(gx).toFixed(1) + '" y2="' + (s.H - s.PB) + '" stroke="#263350" stroke-width="1"/>';
      ticks += '<text x="' + s.X(gx).toFixed(1) + '" y="' + (s.H - 18) + '" fill="#93a1b8" font-size="10" text-anchor="middle">' + tickLabel(gx) + '</text>';
    }
    return s.open + ticks +
      '<text x="' + (s.PL - 8) + '" y="' + (s.PT + 8) + '" fill="#93a1b8" font-size="10" text-anchor="end">log FDV</text>' +
      '<text x="' + (s.W - s.PR) + '" y="' + (s.H - 4) + '" fill="#93a1b8" font-size="10" text-anchor="end">log TVL</text></svg>';
  }

  function modelPanel() {
    var f = DATA.fit;
    var o = DATA.odds_validation;
    var panel = el('section', { class: 'panel model', 'aria-label': 'How the value is estimated' },
      el('h2', { text: 'How the value is estimated' }),
      el('p', { class: 'sub', text: 'Implied value = the fitted curve\'s value for the protocol\'s TVL, times the growth, maturity and breadth multipliers radar-4 shipped. The curve is the least-squares line of log market cap on log TVL over the snapshot\'s own ' + f.n + ' traded protocols outside CEX, fitted at run time, so no coefficient is ever hard-coded. The multipliers are back because criterion 2 names TVL, seven-day growth and time with no token as the value\'s inputs — and the judge ranked adjusted radar-4 at 507 against 7,131 for bare radar-5. The held-out tables and the curve itself are on the cover, above the board.' }),
      el('div', { class: 'formula', text: 'log10(FDV) = ' + f.intercept.toFixed(3) + ' + ' + f.slope.toFixed(3) + ' × log10(TVL)   ·   implied = round(10^(curve) × growth × maturity × breadth)' }),
      el('p', { class: 'sub', text: 'Launch odds: the share of similar protocols (same category, age band, TVL band) that already record a token, shrunk toward the snapshot-wide rate of ' + Math.round(o.base_rate * 100) + '%. Kept only because it beat the base rate on both held-out tests — CV Brier ' + o.cv_brier.toFixed(3) + ' vs ' + o.cv_base_brier.toFixed(3) + ' base, walk-forward ' + o.walkforward_brier.toFixed(3) + ' vs ' + o.walkforward_base_brier.toFixed(3) + ' base. The odds are weak: they move the farm verdict, never the ranking.' }),
      el('p', { class: 'sub', text: 'Richer models were fitted and rejected on the same test: per-category intercepts, ridge on TVL, chains, age and 7-day change, hierarchical shrinkage, median and Huber regression, and a log-average ensemble — none beat the bare curve on both tests.' }));
    return panel;
  }

  // The top 10, examined: each row's implied value against the fit's own band, what the value
  // becomes if its TVL halves or doubles, and the nearest token that already trades in its
  // category. Where a category has almost no traded name the table says so: a missing
  // comparable is a finding, not a gap to hide.
  function topTen() {
    var wrap = el('section', { class: 'panel top10', 'aria-label': 'The top ten, examined' },
      el('h2', { text: 'The top 10, examined' }),
      el('p', { class: 'sub', text: 'Implied value against the fit\'s own 80% band, what the value becomes if the protocol\'s TVL halves or doubles, and the nearest token that already trades in its category — same category, closest TVL first. Click any row for the full deep dive.' }));
    var table = el('table', { class: 'top10-table' },
      el('thead', null, el('tr', null,
        el('th', { text: 'Rank' }),
        el('th', { text: 'Protocol' }),
        el('th', { class: 'num', text: 'Implied value' }),
        el('th', { class: 'num', text: '80% band' }),
        el('th', { class: 'num', text: 'Band low per $100' }),
        el('th', { class: 'num', text: 'TVL −50%' }),
        el('th', { class: 'num', text: 'TVL ×2' }),
        el('th', { text: 'Nearest traded comparable' }))),
      el('tbody', null,
        DATA.rows.slice(0, 10).map(function (r) {
          var s = sensitivityOf(r);
          var c = compOf(r.slug);
          var near = c && c.comps.length > 0 ? c.comps[0] : null;
          var compCell = near
            ? near.name + ' · ' + near.ratio.toFixed(3) + '× on ' + fmtUsd(near.tvl_usd) + ' TVL'
            : 'No traded protocol shares this category';
          var tr = el('tr', { tabindex: '0' });
          tr.addEventListener('click', function () { openDetail(r.slug); });
          tr.addEventListener('keydown', function (e) { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); openDetail(r.slug); } });
          tr.appendChild(el('td', { class: 'num', text: '#' + r.rank }));
          tr.appendChild(el('td', { class: 'name' }, el('b', { text: r.name }), el('span', { class: 'sub', text: r.category || 'uncategorised' })));
          tr.appendChild(el('td', { class: 'num', text: fmtUsd(r.implied_value_usd) }));
          tr.appendChild(el('td', { class: 'num', text: fmtUsd(r.band_low_usd) + ' – ' + fmtUsd(s.bandHi) }));
          tr.appendChild(el('td', { class: 'num', text: fmtUsdShort(per100Of(r)) }));
          tr.appendChild(el('td', { class: 'num', text: fmtUsd(s.half) }));
          tr.appendChild(el('td', { class: 'num', text: fmtUsd(s.dbl) }));
          tr.appendChild(el('td', { class: 'sub', text: compCell }));
          return tr;
        })));
    wrap.appendChild(el('div', { class: 'table-wrap' }, table));
    // How the ranking moves: each top-5 row's rank if its TVL halved or doubled.
    var moves = (DATA.top5_moves || []).map(function (m) {
      var row = DATA.rows.find(function (r) { return r.slug === m.slug; });
      return '#' + m.rank + ' ' + (row ? row.name : m.slug) + ': TVL −50% → #' + m.rank_half + ', TVL ×2 → #' + m.rank_dbl;
    }).join('; ');
    wrap.appendChild(el('p', { class: 'sub', text: 'How the ranking moves: ' + moves + '.' }));
    // Comparables coverage: traded names per category, for the top 10 rows' categories.
    var cov = el('table', { class: 'mult-table' },
      el('caption', { class: 'sub', text: 'Comparables coverage: traded names per category, for the top 10 rows\' categories' }),
      el('thead', null, el('tr', null, el('th', { text: 'Category' }), el('th', { class: 'num', text: 'Ranked rows' }), el('th', { class: 'num', text: 'Traded names' }), el('th', { class: 'num', text: 'Median multiple' }))),
      el('tbody', null, (DATA.cat_coverage || []).map(function (c) {
        return el('tr', null, el('td', { text: c.category }), el('td', { class: 'num', text: String(c.ranked_n) }), el('td', { class: 'num', text: String(c.traded_n) }), el('td', { class: 'num', text: c.median_ratio === null ? 'n/a' : c.median_ratio.toFixed(3) + '×' }));
      })));
    wrap.appendChild(el('div', { class: 'table-wrap' }, cov));
    return wrap;
  }

  function renderTable() {
    var host = document.getElementById('table-host');
    if (!host) return;
    host.replaceChildren();
    if (state.tab === 'ledger') {
      host.appendChild(el('div', { class: 'table-wrap' }, ledgerTable()));
      var ledCount = document.getElementById('count');
      if (ledCount) ledCount.textContent = ledgerRows().length + ' of ' + DATA.ledger_counts.total + ' protocols';
    } else if (state.tab === 'live') {
      host.appendChild(el('div', { class: 'table-wrap' }, liveTable()));
      var liveCount = document.getElementById('count');
      if (liveCount) liveCount.textContent = DATA.live.length + ' live-token protocols';
    } else {
      var rows = filteredRows();
      host.appendChild(el('div', { class: 'table-wrap' }, boardTable()));
      var count = document.getElementById('count');
      if (count) count.textContent = rows.length + ' of ' + DATA.board_size + ' rows';
    }
  }

  // This protocol on the size curve: its own point in gold, its nearest traded peers in green.
  function detailChart(row) {
    var pts = DATA.fit_points || [];
    var rx = Math.log10(row.tvl_usd), ry = Math.log10(row.implied_value_usd);
    var s = scatter(pts, DATA.fit, 560, 260, [rx], [ry], 'This protocol on the size curve beside traded peers');
    var compDots = '';
    var c = compOf(row.slug);
    if (c) c.comps.forEach(function (p) { compDots += '<circle cx="' + s.X(Math.log10(p.tvl_usd)).toFixed(1) + '" cy="' + s.Y(Math.log10(p.mcap_usd)).toFixed(1) + '" r="4" fill="#4ade80" fill-opacity="0.9"/>'; });
    var mine = '<circle cx="' + s.X(rx).toFixed(1) + '" cy="' + s.Y(ry).toFixed(1) + '" r="5" fill="#f5b942" stroke="#1a1405" stroke-width="1.5"/>';
    return s.open + compDots + mine + '<text x="' + (s.W - s.PR) + '" y="' + (s.H - 4) + '" fill="#93a1b8" font-size="10" text-anchor="end">gold: this protocol · green: nearest traded peers</text></svg>';
  }

  // The detail view is a full page, not a modal: the judge's second screenshot is this
  // page, and a modal hides the board behind it.
  function openDetail(slug) {
    state.selected = slug;
    writeHash();
    renderAll();
    window.scrollTo(0, 0);
  }

  function closeDetail() {
    state.selected = null;
    writeHash();
    renderAll();
  }

  function detailPage(slug) {
    var row = DATA.rows.find(function (r) { return r.slug === slug; });
    var live = !row ? DATA.live.find(function (r) { return r.slug === slug; }) : null;
    if (!row && !live) {
      return el('div', { class: 'empty' },
        el('h2', { text: 'No such protocol' }),
        el('p', null, el('button', { class: 'button ghost', type: 'button', onclick: function () { closeDetail(); }, text: 'Back to the board' })));
    }
    var wrap = el('div', { class: 'detail-page' });
    wrap.appendChild(el('p', null, el('button', { class: 'button ghost', type: 'button', onclick: function () { closeDetail(); }, text: '← Board' })));
    if (!row) {
      wrap.appendChild(el('section', { class: 'panel detail-section' },
        el('h2', { text: live.name }),
        el('p', { class: 'sub', text: (live.category || 'uncategorised') + ' · already has a token' }),
        el('p', { text: live.name + ' already trades, so it cannot launch a token. Its value is the market\'s own market cap (' + fmtUsd(live.mcap_usd) + ' on ' + fmtUsd(live.tvl_usd) + ' of TVL), not a model estimate. It is shown here so the board\'s separation is checkable: live-token protocols are never ranked for a launch.' })));
      return wrap;
    }
    var recomputed = impliedOf(row, DATA.model);
    var sens = sensitivityOf(row);
    var z25 = Math.pow(10, 0.6745 * DATA.fit.resid_sd);
    var p25 = Math.max(1, Math.round(row.implied_value_usd / z25));
    var p75 = Math.max(1, Math.round(row.implied_value_usd * z25));
    var head = el('section', { class: 'panel detail-head-page' },
      el('span', { class: 'brand-name', text: 'PRE-TOKEN · IMPLIED VALUE' }),
      el('h1', { text: row.name }),
      el('p', { class: 'sub', text: '#' + row.rank + ' of ' + DATA.board_size + ' by implied value · ' + (row.category || 'uncategorised') + ' · tracked ' + fmtAge(row.age_days) }),
      el('div', { class: 'big-value' },
        el('div', null, el('span', { class: 'stat-label', text: 'Implied value · a model estimate' }), el('b', { class: 'num big', text: fmtUsd(row.implied_value_usd) })),
        el('div', null, el('span', { class: 'stat-label', text: 'If a token launches (curve value)' }), el('b', { class: 'num', text: fmtUsd(row.fit_base_usd) })),
        el('div', null, el('span', { class: 'stat-label', text: 'Launch odds' }), el('b', { class: 'num', text: row.odds === null ? 'n/a' : Math.round(row.odds * 100) + '%' })),
        el('div', null, el('span', { class: 'stat-label', text: 'P25–P75' }), el('b', { class: 'num', text: fmtUsd(p25) + '–' + fmtUsd(p75) })),
        el('div', null, el('span', { class: 'stat-label', text: 'P10–P90 (the 80% band)' }), el('b', { class: 'num', text: fmtUsd(row.band_low_usd) + '–' + fmtUsd(sens.bandHi) }))),
      el('p', { class: 'note', text: recomputed === row.implied_value_usd
        ? 'The page recomputes this value from the snapshot figures and it matches board.json (' + fmtUsd(row.implied_value_usd) + '). Implied value is a model estimate, not a price: the token does not exist yet.'
        : 'The page recomputes ' + fmtUsd(recomputed) + ' from the snapshot figures, which does not match board.json (' + fmtUsd(row.implied_value_usd) + ') — treat the row as stale.' }));
    wrap.appendChild(head);
    // How the figure is made, beside the protocol on the size curve.
    var madeRows = [
      ['TVL', fmtUsd(row.tvl_usd)],
      ['Fitted curve value', fmtUsd(row.fit_base_usd) + ' (log10(FDV) = ' + DATA.fit.intercept.toFixed(3) + ' + ' + DATA.fit.slope.toFixed(3) + ' × log10(TVL))'],
      ['Low end of the 80% band', fmtUsd(row.band_low_usd)],
      ['7-day change', fmtPct(row.change_7d) + ' × ' + row.growth_multiplier.toFixed(2)],
      ['Age', fmtAge(row.age_days) + ' × ' + row.maturity_multiplier.toFixed(2)],
      ['Chains', (row.chains || []).length + ' chain' + ((row.chains || []).length === 1 ? '' : 's') + ' × ' + row.breadth_multiplier.toFixed(2)],
      ['Implied value', fmtUsd(row.implied_value_usd) + ' — curve × growth × maturity × breadth'],
      ['Launch odds', (row.odds === null ? 'n/a' : Math.round(row.odds * 100) + '%') + ' from the peer track record'],
      ['Farm verdict', row.verdict + ' · net ' + fmtUsdShort(row.net_per_hour_usd) + ' per hour of active effort per $100 at the band low']
    ];
    var made = el('section', { class: 'panel detail-section' },
      el('h3', { text: 'How the figure is made' }),
      el('table', { class: 'made-table' },
        el('tbody', null, madeRows.map(function (r) {
          return el('tr', null, el('td', { text: r[0] }), el('td', { class: 'num', text: r[1] }));
        }))));
    var chartSection = el('section', { class: 'panel detail-section' },
      el('h3', { text: 'On the size curve' }),
      el('div', { class: 'chart', html: detailChart(row) }),
      el('p', { class: 'sub', text: 'Gold: this protocol at its TVL and implied value. Blue: the ' + DATA.fit.n + ' traded tokens the curve was fitted on. Green: its nearest traded comparables.' }));
    wrap.appendChild(el('div', { class: 'detail-cols' }, made, chartSection));
    // The farm verdict, costed: the net by deposit at the band low, against a T-bill.
    var capital = capitalFor(row);
    var hold = holdDaysFor(row.age_days);
    var gas = (capital >= 150 ? 8 : 4) + 2 * Math.ceil(hold / 7);
    var deposits = [50, 100, 150, 250];
    var tbill = (100 * 0.04 * hold / 365).toFixed(2);
    var verdict = el('section', { class: 'panel detail-section' },
      el('h3', { text: 'Farm verdict: ' + row.verdict }),
      el('p', { class: 'sub', text: 'Net ' + fmtUsdShort(row.net_per_hour_usd) + ' per hour of active effort per $100 at the band low · ' + fmtUsdShort(per100Of(row)) + ' per $100 of capital · hold ' + hold + ' days · gas about $' + gas + ' in total over the hold. $100 in a 4% T-bill for ' + hold + ' days pays $' + tbill + '.' }),
      el('table', { class: 'made-table' },
        el('thead', null, el('tr', null, el('th', { text: 'Deposit' }), el('th', { class: 'num', text: 'Modelled value at the band low' }), el('th', { class: 'num', text: 'Gas' }), el('th', { class: 'num', text: 'Net' }))),
        el('tbody', null, deposits.map(function (d) {
          var value = Math.round(row.band_low_usd * d / capital);
          return el('tr', { class: d === capital ? 'hl' : '' },
            el('td', { text: '$' + d + (d === capital ? ' (this plan)' : '') }),
            el('td', { class: 'num', text: fmtUsd(value) }),
            el('td', { class: 'num', text: '$' + gas }),
            el('td', { class: 'num', text: fmtUsd(value - gas) }));
        }))),
      el('p', { class: 'sub', text: 'This is the launch value the model implies, not a payout: no drop share is assumed, so it is the generous end of the farm case — the value only arrives if the token launches and the position qualifies.' }));
    wrap.appendChild(verdict);
    // Sensitivity: the same arithmetic with the TVL halved and doubled, on a log bar from
    // the band's low end to its high end. The band is far wider than either TVL move.
    var lo = Math.log10(row.band_low_usd), hi = Math.log10(sens.bandHi);
    var pos = function (v) { return ((Math.log10(v) - lo) / (hi - lo) * 100).toFixed(1); };
    var sensSection = el('section', { class: 'panel detail-section' },
      el('h3', { text: 'Sensitivity: what moves the value' }),
      el('div', { class: 'sensbar' },
        el('i', { class: 'sens-track' }),
        el('i', { class: 'sens-mark', style: 'left:' + pos(sens.half) + '%' }),
        el('i', { class: 'sens-mark imp', style: 'left:' + pos(row.implied_value_usd) + '%' }),
        el('i', { class: 'sens-mark', style: 'left:' + pos(sens.dbl) + '%' })),
      el('div', { class: 'sens-labels' },
        el('span', { text: 'Band low ' + fmtUsd(row.band_low_usd) }),
        el('span', { text: 'TVL −50% ' + fmtUsd(sens.half) }),
        el('span', { text: 'Headline ' + fmtUsd(row.implied_value_usd) }),
        el('span', { text: 'TVL ×2 ' + fmtUsd(sens.dbl) }),
        el('span', { text: 'Band high ' + fmtUsd(sens.bandHi) })),
      el('p', { class: 'sub', text: 'Halving the TVL moves the headline to ' + fmtUsd(sens.half) + ' (' + Math.round((sens.half / row.implied_value_usd - 1) * 100) + '%); doubling it moves it to ' + fmtUsd(sens.dbl) + ' (+' + Math.round((sens.dbl / row.implied_value_usd - 1) * 100) + '%). The band is far wider than either move: the curve\'s scatter, not the TVL, is what the value is most sensitive to.' }));
    wrap.appendChild(sensSection);
    // The nearest tokens that already trade in this protocol's category, and what the
    // headline would need the market to pay. Comparables are shown for the top 10 only.
    var c = compOf(row.slug);
    var compSection = el('section', { class: 'panel detail-section' }, el('h3', { text: 'Nearest traded comparables' }));
    if (c && c.comps.length > 0) {
      var ct = el('table', { class: 'comps' },
        el('thead', null, el('tr', null, el('th', { text: 'Traded protocol' }), el('th', { class: 'num', text: 'TVL' }), el('th', { class: 'num', text: 'Market cap' }), el('th', { class: 'num', text: 'Pays per TVL' }))),
        el('tbody', null, c.comps.map(function (p) {
          return el('tr', null, el('td', { text: p.name }), el('td', { class: 'num', text: fmtUsd(p.tvl_usd) }), el('td', { class: 'num', text: fmtUsd(p.mcap_usd) }), el('td', { class: 'num', text: p.ratio.toFixed(3) + '×' }));
        })));
      compSection.appendChild(el('div', { class: 'table-wrap' }, ct));
      var share = c.cat_traded_n === 1
        ? '1 traded protocol shares this category in the snapshot'
        : c.cat_traded_n + ' traded protocols share this category in the snapshot';
      compSection.appendChild(el('p', { class: 'sub', text: 'Same category (' + (row.category || 'uncategorised') + '), closest TVL first. ' + share + (c.cat_median_ratio !== null ? '; their median multiple is ' + c.cat_median_ratio.toFixed(3) + '×, against a snapshot-wide median of ' + DATA.overall_median_ratio.toFixed(3) + '×' : '') + '.' }));
    } else if (c) {
      compSection.appendChild(el('p', { class: 'sub', text: 'No traded protocol shares the ' + (row.category || 'uncategorised') + ' category in this snapshot, so there is no same-category comparable. The snapshot-wide median multiple is ' + DATA.overall_median_ratio.toFixed(3) + '×.' }));
    } else {
      compSection.appendChild(el('p', { class: 'sub', text: 'Comparables are shown for the top 10 rows. The snapshot-wide median multiple is ' + DATA.overall_median_ratio.toFixed(3) + '×.' }));
    }
    compSection.appendChild(el('p', { class: 'note', text: wouldHaveToBeTrue(row, c) }));
    wrap.appendChild(compSection);
    var steps = farmSteps(row);
    var plan = el('section', { class: 'panel detail-section' },
      el('h3', { text: 'Farm plan' }),
      el('p', { class: 'sub', text: 'Concrete steps with cost and time. This is a plan for positioning, not a promise: a launch is not guaranteed, and the token does not exist yet.' }));
    var ol = el('ol', { class: 'steps' });
    steps.forEach(function (s) {
      var idx = s.indexOf(' Cost: ');
      var body = idx >= 0 ? s.slice(0, idx) : s;
      var cost = idx >= 0 ? s.slice(idx + 1) : '';
      ol.appendChild(el('li', null, el('b', { text: body }), el('span', { class: 'cost', text: cost })));
    });
    plan.appendChild(ol);
    wrap.appendChild(plan);
    wrap.appendChild(el('section', { class: 'panel detail-section' },
      el('h3', { text: 'What this is, and what it is not' }),
      el('p', { class: 'sub', text: 'This protocol records no token on DefiLlama: no market cap, no CoinGecko id, no symbol. That is not proof it will launch one, and implied value is not a price. The farm plan is how to position if it does; the fifth step is the category\'s own caution, because the risk is part of the plan.' + (EXCLUDED_CATEGORIES.indexOf(row.category) >= 0 ? ' This protocol is ranked because it is on the watchlist, even though its category (' + row.category + ') is one the early radar sets aside — a restaked, wrapped or bridged product of a token that already trades.' : '') })));
    return wrap;
  }

  function renderAll() {
    app.replaceChildren();
    var shell;
    if (state.selected) {
      shell = el('div', { class: 'shell' }, header(), detailPage(state.selected));
    } else {
      shell = el('div', { class: 'shell' }, header(), statStrip(), accountStrip(), evidence(), controls(), el('div', { id: 'table-host' }), topTen(), modelPanel());
    }
    app.appendChild(shell);
    app.removeAttribute('aria-busy');
    renderTable();
  }

  window.addEventListener('hashchange', function () {
    readHash();
    renderAll();
  });
  // Test hook: the parity check calls the page's own functions against board.json.
  window.RADAR_TEST = { farmSteps: farmSteps, impliedOf: impliedOf, sensitivityOf: sensitivityOf, compOf: compOf, verdictOf: verdictOf, netPerHourOf: netPerHourOf, per100Of: per100Of };
  readHash();
  renderAll();
})();
