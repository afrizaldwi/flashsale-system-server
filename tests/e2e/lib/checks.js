'use strict';

const { execFileSync } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');

const REPO_ROOT = path.resolve(__dirname, '..', '..', '..');
const CONTRAST_SCRIPT =
  '/home/alose/.gemini/config/plugins/antislop/skills/antislop-human/contrast-check.py';

const contrastCache = new Map();

function runPsql(sql, repoRoot = REPO_ROOT) {
  const args = [
    '-h',
    process.env.PGHOST || '127.0.0.1',
    '-p',
    String(process.env.POSTGRES_PORT || '5434'),
    '-U',
    process.env.POSTGRES_USER || 'postgres',
    '-d',
    process.env.POSTGRES_DB || 'flashsale_db',
    '-v',
    'ON_ERROR_STOP=1',
    '-t',
    '-A',
    '-F',
    '|',
    '-c',
    sql,
  ];
  try {
    return execFileSync('psql', args, {
      cwd: repoRoot,
      env: { ...process.env, PGPASSWORD: process.env.POSTGRES_PASSWORD || 'postgres' },
      encoding: 'utf8',
      timeout: 8000,
    }).trim();
  } catch (hostErr) {
    try {
      return execFileSync(
        'docker',
        [
          'exec',
          '-i',
          'flashsale-postgres',
          'psql',
          '-U',
          process.env.POSTGRES_USER || 'postgres',
          '-d',
          process.env.POSTGRES_DB || 'flashsale_db',
          '-v',
          'ON_ERROR_STOP=1',
          '-t',
          '-A',
          '-F',
          '|',
        ],
        {
          cwd: repoRoot,
          input: sql,
          encoding: 'utf8',
          timeout: 8000,
        }
      ).trim();
    } catch {
      throw hostErr;
    }
  }
}

function runAuditSql(repoRoot = REPO_ROOT) {
  const q1 = runPsql('SELECT id, sku, stock FROM products WHERE stock < 0;', repoRoot);
  const q2 = runPsql(
    'SELECT idempotency_key, COUNT(*) AS duplicate_count FROM orders GROUP BY idempotency_key HAVING COUNT(*) > 1;',
    repoRoot
  );
  const q3 = runPsql(
    `SELECT p.id, p.sku, p.initial_stock, p.stock AS remaining_stock,
      COALESCE(SUM(o.quantity) FILTER (WHERE o.status IN ('PENDING_PAYMENT', 'CONFIRMED')), 0) AS active_reserved_or_sold,
      (p.stock + COALESCE(SUM(o.quantity) FILTER (WHERE o.status IN ('PENDING_PAYMENT', 'CONFIRMED')), 0)) AS reconciled_total,
      (p.initial_stock = p.stock + COALESCE(SUM(o.quantity) FILTER (WHERE o.status IN ('PENDING_PAYMENT', 'CONFIRMED')), 0)) AS is_balanced
     FROM products p
     LEFT JOIN orders o ON o.product_id = p.id
     GROUP BY p.id, p.sku, p.initial_stock, p.stock
     ORDER BY p.id;`,
    repoRoot
  );

  const negativeStockRows = q1 ? q1.split('\n').filter(Boolean) : [];
  const duplicateIdemRows = q2 ? q2.split('\n').filter(Boolean) : [];
  const productBalances = (q3 ? q3.split('\n').filter(Boolean) : []).map((line) => {
    const [id, sku, initialStock, remainingStock, activeQty, reconciledTotal, isBalanced] = line.split('|');
    return {
      id: Number(id),
      sku,
      initialStock: Number(initialStock),
      remainingStock: Number(remainingStock),
      activeQty: Number(activeQty),
      reconciledTotal: Number(reconciledTotal),
      isBalanced: isBalanced === 't' || isBalanced === 'true',
    };
  });

  const allBalanced =
    negativeStockRows.length === 0 &&
    duplicateIdemRows.length === 0 &&
    productBalances.length > 0 &&
    productBalances.every((row) => row.isBalanced);

  return {
    negativeStockRows,
    duplicateIdemRows,
    productBalances,
    allBalanced,
  };
}

function runRedisCmd(...args) {
  const redisAuthEnv = process.env.REDIS_PASSWORD ? ['-e', 'REDISCLI_AUTH'] : [];
  return execFileSync(
    'docker',
    ['exec', ...redisAuthEnv, 'flashsale-redis', 'redis-cli', ...args],
    {
      encoding: 'utf8',
      env: { ...process.env, REDISCLI_AUTH: process.env.REDIS_PASSWORD || "" },
      timeout: 6000,
    }
  ).trim();
}

function runContrastCheck(fgHex, bgHex) {
  const key = `${fgHex.toUpperCase()}|${bgHex.toUpperCase()}`;
  if (contrastCache.has(key)) {
    return contrastCache.get(key);
  }
  let stdout = '';
  try {
    stdout = execFileSync('python3', [CONTRAST_SCRIPT, fgHex, bgHex], {
      encoding: 'utf8',
      timeout: 5000,
    });
  } catch (err) {
    // contrast-check.py exits 1 when ratio < 4.5 even if large text (>= 3.0) passes.
    if (err && typeof err.stdout === 'string' && err.stdout.includes('ratio:')) {
      stdout = err.stdout;
    } else {
      throw err;
    }
  }
  const ratioMatch = stdout.match(/ratio:\s*([\d.]+):1/i);
  const normalMatch = stdout.match(/normal text \(4\.5:1\):\s*(PASS|FAIL)/i);
  const largeMatch = stdout.match(/large text\s*\(3\.0:1\):\s*(PASS|FAIL)/i);
  const result = {
    fgHex,
    bgHex,
    ratio: ratioMatch ? Number(ratioMatch[1]) : 0,
    normalPass: normalMatch ? normalMatch[1].toUpperCase() === 'PASS' : false,
    largePass: largeMatch ? largeMatch[1].toUpperCase() === 'PASS' : false,
  };
  contrastCache.set(key, result);
  return result;
}

async function auditPageContrast(session) {
  const extracted = await session.evaluate(() => {
    function parseRgba(str) {
      if (!str || str === 'transparent') {
        return { r: 0, g: 0, b: 0, a: 0 };
      }
      const m = str.match(/rgba?\(\s*([\d.]+)[,\s]+([\d.]+)[,\s]+([\d.]+)(?:[,/\s]+([\d.]+))?\s*\)/i);
      if (m) {
        return {
          r: Number(m[1]),
          g: Number(m[2]),
          b: Number(m[3]),
          a: m[4] === undefined ? 1 : Number(m[4]),
        };
      }
      const hex = str.match(/^#([0-9a-f]{3}|[0-9a-f]{6})$/i);
      if (hex) {
        const h = hex[1].length === 3 ? hex[1].replace(/./g, (c) => c + c) : hex[1];
        return {
          r: parseInt(h.slice(0, 2), 16),
          g: parseInt(h.slice(2, 4), 16),
          b: parseInt(h.slice(4, 6), 16),
          a: 1,
        };
      }
      return null;
    }

    function blendOver(fg, bg) {
      const a = fg.a + bg.a * (1 - fg.a);
      if (a <= 0) {
        return { r: 255, g: 255, b: 255, a: 1 };
      }
      return {
        r: (fg.r * fg.a + bg.r * bg.a * (1 - fg.a)) / a,
        g: (fg.g * fg.a + bg.g * bg.a * (1 - fg.a)) / a,
        b: (fg.b * fg.a + bg.b * bg.a * (1 - fg.a)) / a,
        a,
      };
    }

    function toHex(c) {
      const clamp = (n) => Math.max(0, Math.min(255, Math.round(n))).toString(16).padStart(2, '0');
      return `#${clamp(c.r)}${clamp(c.g)}${clamp(c.b)}`;
    }

    function extractGradientColors(bgImage) {
      if (!bgImage || bgImage === 'none' || !bgImage.includes('gradient')) {
        return [];
      }
      const matches = bgImage.match(/rgba?\([^)]+\)|#[0-9a-f]{3,6}/gi) || [];
      return matches.map(parseRgba).filter((c) => c && c.a > 0.05);
    }

    function resolveBackgroundCandidates(el) {
      const layers = [];
      let cur = el;
      while (cur && cur.nodeType === 1) {
        const st = getComputedStyle(cur);
        const gradStops = extractGradientColors(st.backgroundImage);
        const bgCol = parseRgba(st.backgroundColor);
        if (gradStops.length > 0) {
          layers.push({ type: 'gradient', stops: gradStops });
        } else if (bgCol && bgCol.a > 0.01) {
          layers.push({ type: 'solid', color: bgCol });
          if (bgCol.a >= 0.99) {
            break;
          }
        }
        cur = cur.parentElement;
      }
      const base = { r: 255, g: 255, b: 255, a: 1 };
      let resolvedList = [base];
      for (let i = layers.length - 1; i >= 0; i -= 1) {
        const layer = layers[i];
        if (layer.type === 'solid') {
          resolvedList = resolvedList.map((bg) => blendOver(layer.color, bg));
        } else {
          const next = [];
          for (const bg of resolvedList) {
            for (const stop of layer.stops) {
              next.push(blendOver(stop, bg));
            }
          }
          resolvedList = next.slice(0, 6);
        }
      }
      const unique = new Set(resolvedList.map(toHex));
      return [...unique];
    }

    function isVisible(el) {
      const st = getComputedStyle(el);
      if (st.display === 'none' || st.visibility === 'hidden' || Number(st.opacity) === 0) {
        return false;
      }
      if (el.classList.contains('sr-only') || el.classList.contains('skip-link')) {
        return false;
      }
      const rect = el.getBoundingClientRect();
      if (rect.width <= 1 || rect.height <= 1) {
        return false;
      }
      if (rect.bottom <= 0 || rect.right <= 0) {
        return false;
      }
      return true;
    }

    const targets = [];
    const textWalker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
    const seenEls = new Set();
    let node;
    while ((node = textWalker.nextNode())) {
      const text = node.nodeValue ? node.nodeValue.trim() : '';
      if (!text) {
        continue;
      }
      const el = node.parentElement;
      if (!el || seenEls.has(el) || !isVisible(el)) {
        continue;
      }
      if (el.closest('svg, script, style, noscript')) {
        continue;
      }
      seenEls.add(el);
      const st = getComputedStyle(el);
      const fg = parseRgba(st.color);
      if (!fg || fg.a < 0.1) {
        continue;
      }
      const fontSize = parseFloat(st.fontSize) || 16;
      const fontWeight = parseInt(st.fontWeight, 10) || 400;
      const isLarge = fontSize >= 18 || (fontWeight >= 700 && fontSize >= 18.67);
      const bgs = resolveBackgroundCandidates(el);
      const fgFinal = fg.a < 0.99 ? blendOver(fg, parseRgba(bgs[0]) || { r: 255, g: 255, b: 255, a: 1 }) : fg;
      targets.push({
        selector:
          el.tagName.toLowerCase() +
          (el.id ? `#${el.id}` : '') +
          (typeof el.className === 'string' && el.className.trim()
            ? `.${el.className.trim().split(/\s+/).slice(0, 2).join('.')}`
            : ''),
        text: text.slice(0, 48),
        fgHex: toHex(fgFinal),
        bgHexes: bgs,
        isLarge,
        isNonText: false,
      });
    }

    // Check progress bar fills and input borders for WCAG 1.4.11 non-text contrast (>= 3.0:1).
    document.querySelectorAll('.progress-fill, input:not([type="hidden"]), select, textarea').forEach((el) => {
      if (!isVisible(el)) {
        return;
      }
      const st = getComputedStyle(el);
      const isInput = el.matches('input, select, textarea');
      const fg = parseRgba(isInput ? st.borderTopColor : st.backgroundColor);
      if (!fg || fg.a < 0.2) {
        return;
      }
      const bgs = resolveBackgroundCandidates(el.parentElement || document.body);
      targets.push({
        selector: `${el.tagName.toLowerCase()}.${(el.className || '').toString().trim().split(/\s+/)[0] || 'control'}`,
        text: isInput ? '[input border]' : '[progress fill]',
        fgHex: toHex(fg),
        bgHexes: bgs,
        isLarge: true,
        isNonText: true,
      });
    });

    return targets;
  });

  const failures = [];
  let checkedPairs = 0;
  for (const item of extracted) {
    for (const bgHex of item.bgHexes) {
      checkedPairs += 1;
      const res = runContrastCheck(item.fgHex, bgHex);
      const ok = item.isLarge || item.isNonText ? res.largePass : res.normalPass;
      if (!ok) {
        failures.push({
          selector: item.selector,
          text: item.text,
          fgHex: item.fgHex,
          bgHex,
          ratio: res.ratio,
          required: item.isLarge || item.isNonText ? 3.0 : 4.5,
        });
      }
    }
  }
  return { checkedPairs, totalElements: extracted.length, failures };
}

async function checkResponsiveOverflow(session, expectedWidth) {
  return session.evaluate((expW) => {
    const innerWidth = window.innerWidth;
    const clientWidth = document.documentElement.clientWidth;
    const scrollWidth = document.documentElement.scrollWidth;
    const offenders = [];

    function insideScrollableWrapper(el) {
      let cur = el.parentElement;
      while (cur && cur !== document.body) {
        const ox = getComputedStyle(cur).overflowX;
        if (ox === 'auto' || ox === 'scroll' || ox === 'hidden') {
          const r = cur.getBoundingClientRect();
          if (r.right <= expW + 2 && r.left >= -2) {
            return true;
          }
        }
        cur = cur.parentElement;
      }
      return false;
    }

    function insideOffscreenFixedDrawer(el) {
      let cur = el;
      while (cur && cur !== document.body) {
        const st = getComputedStyle(cur);
        if (st.position === 'fixed') {
          const r = cur.getBoundingClientRect();
          if (r.left >= expW - 1 || r.right <= 1) {
            return true;
          }
        }
        cur = cur.parentElement;
      }
      return false;
    }

    document.querySelectorAll('body *').forEach((el) => {
      const st = getComputedStyle(el);
      if (st.display === 'none' || st.visibility === 'hidden') {
        return;
      }
      const rect = el.getBoundingClientRect();
      if (rect.width <= 0 || rect.height <= 0) {
        return;
      }
      if (rect.right > expW + 2 || rect.left < -2) {
        if (insideOffscreenFixedDrawer(el) || insideScrollableWrapper(el)) {
          return;
        }
        offenders.push({
          tag: el.tagName.toLowerCase(),
          id: el.id || '',
          className: typeof el.className === 'string' ? el.className.trim().slice(0, 50) : '',
          left: Math.round(rect.left),
          right: Math.round(rect.right),
        });
      }
    });
    return {
      expectedWidth: expW,
      innerWidth,
      clientWidth,
      scrollWidth,
      ok:
        innerWidth === expW &&
        scrollWidth <= expW &&
        scrollWidth <= clientWidth &&
        offenders.length === 0,
      offenders: offenders.slice(0, 10),
    };
  }, expectedWidth);
}

async function checkTapTargets(session, minSize = 44) {
  return session.evaluate((minPx) => {
    const selector =
      'button:not(:disabled), a[href]:not(.skip-link), input:not([type="hidden"]), select, [role="button"], [role="tab"]';
    const failures = [];
    let inspected = 0;
    document.querySelectorAll(selector).forEach((el) => {
      if (el.closest('p, .site-footer, footer')) {
        return;
      }
      const st = getComputedStyle(el);
      if (st.display === 'none' || st.visibility === 'hidden') {
        return;
      }
      const rect = el.getBoundingClientRect();
      if (rect.width <= 0 || rect.height <= 0) {
        return;
      }
      inspected += 1;
      if (rect.width < minPx - 0.5 || rect.height < minPx - 0.5) {
        failures.push({
          tag: el.tagName.toLowerCase(),
          id: el.id || '',
          text: (el.innerText || el.getAttribute('aria-label') || '').trim().slice(0, 35),
          width: Math.round(rect.width),
          height: Math.round(rect.height),
        });
      }
    });
    return { inspected, ok: failures.length === 0, failures: failures.slice(0, 12) };
  }, minSize);
}

async function checkFontsAndTabularNums(session) {
  return session.evaluate(async () => {
    await document.fonts.ready;
    const loadedFamilies = [...document.fonts]
      .filter((f) => f.status === 'loaded')
      .map((f) => f.family.replace(/['"]/g, ''));
    const h1 = document.querySelector('h1, .hero-title');
    const h1Font = h1 ? getComputedStyle(h1).fontFamily : '';
    const bodyFont = getComputedStyle(document.body).fontFamily;
    const numericEls = [...document.querySelectorAll('.cd-num, .price-now, .card-price, [data-tabular]')];
    const tabularOk =
      numericEls.length === 0 ||
      numericEls.some((el) => getComputedStyle(el).fontVariantNumeric.includes('tabular-nums'));
    const hasPoppins = loadedFamilies.some((f) => /poppins/i.test(f)) || /poppins/i.test(h1Font);
    const hasInter = loadedFamilies.some((f) => /inter/i.test(f)) || /inter/i.test(bodyFont);
    return {
      fontsStatus: document.fonts.status,
      loadedFamilies: [...new Set(loadedFamilies)],
      h1Font,
      bodyFont,
      hasPoppins,
      hasInter,
      tabularOk,
      ok: hasPoppins && hasInter && tabularOk,
    };
  });
}

async function checkA11yAndMediaDom(session) {
  return session.evaluate(() => {
    const pointerFailures = [];
    document.querySelectorAll('button:not(:disabled), a[href], select, [role="button"], [role="tab"]').forEach((el) => {
      const st = getComputedStyle(el);
      const rect = el.getBoundingClientRect();
      if (st.display === 'none' || st.visibility === 'hidden' || rect.width <= 0 || rect.height <= 0) {
        return;
      }
      if (st.cursor !== 'pointer') {
        pointerFailures.push(el.tagName.toLowerCase() + (el.id ? `#${el.id}` : ''));
      }
    });

    const clickableDivs = [];
    document.querySelectorAll('div[onclick], span[onclick]').forEach((el) => {
      if (!el.hasAttribute('role') || !el.hasAttribute('tabindex')) {
        clickableDivs.push(el.tagName.toLowerCase() + (el.id ? `#${el.id}` : ''));
      }
    });

    const unlabeledInputs = [];
    document.querySelectorAll('input:not([type="hidden"]), select, textarea').forEach((el) => {
      const st = getComputedStyle(el);
      const rect = el.getBoundingClientRect();
      if (st.display === 'none' || st.visibility === 'hidden' || rect.width <= 0 || rect.height <= 0) {
        return;
      }
      const hasFor = el.id && document.querySelector(`label[for="${CSS.escape(el.id)}"]`);
      const hasWrap = Boolean(el.closest('label'));
      const hasAria = Boolean(el.getAttribute('aria-label') || el.getAttribute('aria-labelledby'));
      if (!hasFor && !hasWrap && !hasAria) {
        unlabeledInputs.push(el.tagName.toLowerCase() + (el.id ? `#${el.id}` : ''));
      }
    });

    const brokenImages = [];
    document.querySelectorAll('img').forEach((img) => {
      const st = getComputedStyle(img);
      if (st.display === 'none' || st.visibility === 'hidden') {
        return;
      }
      const hasAlt = img.hasAttribute('alt');
      const hasDims =
        (img.hasAttribute('width') && img.hasAttribute('height')) ||
        st.aspectRatio !== 'auto';
      if (!hasAlt || !hasDims || !img.complete || img.naturalWidth === 0) {
        brokenImages.push({
          src: img.getAttribute('src'),
          hasAlt,
          hasDims,
          complete: img.complete,
          naturalWidth: img.naturalWidth,
        });
      }
    });

    const bodyText = document.body.innerText || '';
    const emDashCount = (bodyText.match(/\u2014/g) || []).length;

    return {
      pointerFailures: pointerFailures.slice(0, 10),
      clickableDivs,
      unlabeledInputs,
      brokenImages,
      emDashCount,
      ok:
        pointerFailures.length === 0 &&
        clickableDivs.length === 0 &&
        unlabeledInputs.length === 0 &&
        brokenImages.length === 0 &&
        emDashCount === 0,
    };
  });
}

const ASC_ACRONYM_WHITELIST = new Set([
  'ACID', 'API', 'HTTP', 'HTTPS', 'UUID', 'CDN', 'CORS', 'WCAG', 'DLQ', 'TTL', 'DRP',
  'RPO', 'RTO', 'JSON', 'HTML', 'CSS', 'DOM', 'XSS', 'SQL', 'CLI', 'E2E', 'KEYS', 'ARGV',
  'MGET', 'INCRBY', 'DECRBY', 'SET', 'DEL', 'COMMIT', 'ROLLBACK', 'BEGIN', 'SELECT',
  'UPDATE', 'INSERT', 'VALUES', 'FROM', 'WHERE', 'GROUP', 'HAVING', 'ORDER', 'LEFT',
  'JOIN', 'COUNT', 'COALESCE', 'FILTER', 'NULL', 'NOT', 'CHECK', 'UNIQUE', 'DEFAULT',
  'PRIMARY', 'KEY', 'SERIAL', 'BIGSERIAL', 'INT', 'VARCHAR', 'TEXT', 'NUMERIC', 'TIMESTAMPTZ',
  'NOW', 'INTERVAL', 'EXTENSION', 'EXISTS', 'CREATE', 'TABLE', 'INDEX', 'CONFLICT',
  'NOTHING', 'PENDING_PAYMENT', 'CONFIRMED', 'EXPIRED', 'FAILED', 'QUEUED', 'SOLD_OUT',
  'TEDUH', 'KILAT10', 'RUMAH35', 'TEDUHGRATIS', 'QRIS', 'OTP', 'PDF', 'URL', 'UTC', 'ISO',
  'WIB', 'AUTO_CONFIRM_ORDER', 'SYNC_INTERVAL_MS', 'NODE_ENV', 'POSIX', 'SQLSTATE',
  'AMQP', 'NGINX', 'MINIO', 'REDIS', 'POSTGRES', 'POSTGRESQL', 'PGPASSWORD', 'LOCKED',
  'SKIP', 'SETVAL', 'GET', 'POST', 'HEAD', 'OPTIONS', 'DELETE', 'PUT', 'PATCH', 'MAX',
  'MIN', 'AVG', 'P95', 'P90', 'RPS', 'SLA', 'SHA', 'SPDX', 'MIT', 'EOF', 'ASC', 'DESC',
  'ARIA', 'UI', 'UX', 'DNS', 'TCP', 'IP', 'CPU', 'RAM', 'PID', 'SIGKILL', 'SIGTERM',
  'SIGINT', 'CDP', 'SKU', 'ANC', 'QRIS15', 'LUNAS', 'HABIS', 'STOK', 'HARGA', 'NORMAL',
  'KEDALUWARSA', 'PDP', 'CTA', 'SVG', 'WEBP', 'PNG', 'HEX', 'RGB', 'RGBA', 'HSL',
  'IDEMPOTENCY', 'USER_LIMIT_EXCEEDED', 'DUPLICATE_REQUEST', 'RECONCILING_PAUSE',
  'ORDER_EXPIRED', 'INVALID_ORDER_STATE', 'ORDER_NOT_FOUND', 'PRODUCT_NOT_FOUND',
  'SALE_ENDED', 'SALE_NOT_STARTED', 'SERVICE_UNAVAILABLE', 'DATABASE_UNAVAILABLE',
  'REDIS_UNAVAILABLE', 'BROKER_UNAVAILABLE', 'INVALID_IDEMPOTENCY_KEY', 'INVALID_USER_ID',
  'INVALID_PAYLOAD', 'ECONNREFUSED', 'ETIMEDOUT', 'ADMIN_SHUTDOWN', 'LOCALHOST',
  'FOR', 'AND', 'THE', 'INTO', 'SETEX', 'EX', 'EXISTS', 'TYPE', 'ID', 'DB', 'LB',
  'HMAC', 'JWT', 'BEARER', 'AUTH', 'TOKEN', 'SUB', 'IAT', 'EXP', 'ROLE', 'NUL',
  'IDOR', 'CSP', 'HSTS', 'CSRF', 'OOM', 'TOC', 'UMASK', 'CHMOD', 'REPEATABLE',
  'READ', 'ISOLATION', 'LEVEL', 'SCAN', 'UNLINK', 'UNAUTHORIZED', 'FORBIDDEN',
]);

const REASONING_WORDS_RE =
  /\b(because|since|why|prevent|avoid|ensure|guard|fail-fast|atomic|race|deadlock|acid|timeout|ttl|workaround|invariant|fallback|contract|wcag|cors|when|unless|otherwise|must|never|only|instead|r-\d+|keep|stay|drop|skip|protect|serialize|reclaim|recover|backoff|idempoten|compensat|orphan|recreate|token bucket|rate limit)\b/i;

function isWordBoundary(ch) {
  return !ch || !/[A-Za-z0-9_$]/.test(ch);
}

function tokenizeJs(text, lineOffset = 0) {
  const comments = [];
  let i = 0;
  let line = 1 + lineOffset;
  let state = 'code';
  let quote = '';
  let templateDepth = 0;
  let lastSignificant = '';

  const pushComment = (kind, raw, startLine, endLine, colIndent, isInline) => {
    comments.push({
      kind,
      raw,
      isJSDoc: kind === 'block' && raw.startsWith('/**'),
      startLine,
      endLine,
      indent: colIndent,
      isInline: Boolean(isInline),
    });
  };

  let lineStartIdx = 0;
  while (i < text.length) {
    const ch = text[i];
    const next = text[i + 1];

    if (state === 'code') {
      if (ch === '\n') {
        line += 1;
        lineStartIdx = i + 1;
        i += 1;
        continue;
      }
      if (ch === "'" || ch === '"') {
        state = 'string';
        quote = ch;
        lastSignificant = ch;
        i += 1;
        continue;
      }
      if (ch === '`') {
        state = 'template';
        lastSignificant = '`';
        i += 1;
        continue;
      }
      if (ch === '/' && next === '/') {
        const startLine = line;
        const prefix = text.slice(lineStartIdx, i);
        const colIndent = prefix.match(/^\s*/)[0].length;
        const isInline = prefix.trim().length > 0;
        const start = i;
        i += 2;
        while (i < text.length && text[i] !== '\n') {
          i += 1;
        }
        pushComment('line', text.slice(start, i), startLine, startLine, colIndent, isInline);
        continue;
      }
      if (ch === '/' && next === '*') {
        const startLine = line;
        const prefix = text.slice(lineStartIdx, i);
        const colIndent = prefix.match(/^\s*/)[0].length;
        const isInline = prefix.trim().length > 0;
        const start = i;
        i += 2;
        while (i < text.length && !(text[i] === '*' && text[i + 1] === '/')) {
          if (text[i] === '\n') {
            line += 1;
            lineStartIdx = i + 1;
          }
          i += 1;
        }
        i = Math.min(text.length, i + 2);
        pushComment('block', text.slice(start, i), startLine, line, colIndent, isInline);
        continue;
      }
      if (ch === '/' && /[=(:,[!&|?;{}\n]/.test(lastSignificant || '\n')) {
        state = 'regex';
        i += 1;
        continue;
      }
      if (ch === '}' && templateDepth > 0) {
        templateDepth -= 1;
        state = 'template';
        i += 1;
        continue;
      }
      if (!/\s/.test(ch)) {
        lastSignificant = ch;
      }
      i += 1;
    } else if (state === 'string') {
      if (ch === '\\') {
        i += 2;
        continue;
      }
      if (ch === '\n') {
        line += 1;
        lineStartIdx = i + 1;
      }
      if (ch === quote) {
        state = 'code';
      }
      i += 1;
    } else if (state === 'template') {
      if (ch === '\\') {
        i += 2;
        continue;
      }
      if (ch === '\n') {
        line += 1;
        lineStartIdx = i + 1;
      }
      if (ch === '$' && next === '{') {
        templateDepth += 1;
        state = 'code';
        i += 2;
        continue;
      }
      if (ch === '`') {
        state = 'code';
      }
      i += 1;
    } else if (state === 'regex') {
      if (ch === '\\') {
        i += 2;
        continue;
      }
      if (ch === '[') {
        i += 1;
        while (i < text.length && text[i] !== ']' && text[i] !== '\n') {
          if (text[i] === '\\') {
            i += 2;
          } else {
            i += 1;
          }
        }
      } else if (ch === '/' || ch === '\n') {
        if (ch === '\n') {
          line += 1;
          lineStartIdx = i + 1;
        }
        state = 'code';
        lastSignificant = '/';
      }
      i += 1;
    }
  }
  return comments;
}

function tokenizeCss(text, lineOffset = 0) {
  const comments = [];
  let i = 0;
  let line = 1 + lineOffset;
  let lineStartIdx = 0;
  let quote = null;

  while (i < text.length) {
    const ch = text[i];
    const next = text[i + 1];
    if (quote) {
      if (ch === '\\') {
        i += 2;
        continue;
      }
      if (ch === '\n') {
        line += 1;
        lineStartIdx = i + 1;
      }
      if (ch === quote) {
        quote = null;
      }
      i += 1;
      continue;
    }
    if (ch === "'" || ch === '"') {
      quote = ch;
      i += 1;
      continue;
    }
    if (ch === '/' && next === '*') {
      const startLine = line;
      const colIndent = text.slice(lineStartIdx, i).match(/^\s*/)[0].length;
      const start = i;
      i += 2;
      while (i < text.length && !(text[i] === '*' && text[i + 1] === '/')) {
        if (text[i] === '\n') {
          line += 1;
          lineStartIdx = i + 1;
        }
        i += 1;
      }
      i = Math.min(text.length, i + 2);
      comments.push({
        kind: 'block',
        raw: text.slice(start, i),
        isJSDoc: false,
        startLine,
        endLine: line,
        indent: colIndent,
      });
      continue;
    }
    if (ch === '\n') {
      line += 1;
      lineStartIdx = i + 1;
    }
    i += 1;
  }
  return comments;
}

function tokenizeHtml(text) {
  const comments = [];
  const commentRe = /<!--([\s\S]*?)-->/g;
  let match;
  while ((match = commentRe.exec(text)) !== null) {
    const before = text.slice(0, match.index);
    const startLine = before.split('\n').length;
    const endLine = startLine + match[0].split('\n').length - 1;
    const indent = before.slice(before.lastIndexOf('\n') + 1).match(/^\s*/)[0].length;
    comments.push({
      kind: 'block',
      raw: match[0],
      isJSDoc: false,
      startLine,
      endLine,
      indent,
    });
  }

  const scriptRe = /<script(?![^>]*\bsrc=)[^>]*>([\s\S]*?)<\/script>/gi;
  while ((match = scriptRe.exec(text)) !== null) {
    const lineOffset = text.slice(0, match.index).split('\n').length - 1;
    comments.push(...tokenizeJs(match[1], lineOffset));
  }

  const styleRe = /<style[^>]*>([\s\S]*?)<\/style>/gi;
  while ((match = styleRe.exec(text)) !== null) {
    const lineOffset = text.slice(0, match.index).split('\n').length - 1;
    comments.push(...tokenizeCss(match[1], lineOffset));
  }

  return comments;
}

function tokenizeLua(text) {
  const comments = [];
  let i = 0;
  let line = 1;
  let lineStartIdx = 0;
  let quote = null;

  while (i < text.length) {
    const ch = text[i];
    if (quote) {
      if (ch === '\\') {
        i += 2;
        continue;
      }
      if (ch === '\n') {
        line += 1;
        lineStartIdx = i + 1;
      }
      if (ch === quote) {
        quote = null;
      }
      i += 1;
      continue;
    }
    if (ch === "'" || ch === '"') {
      quote = ch;
      i += 1;
      continue;
    }
    if (ch === '-' && text[i + 1] === '-') {
      const longMatch = text.slice(i + 2).match(/^\[(=*)\[/);
      const startLine = line;
      const prefix = text.slice(lineStartIdx, i);
      const colIndent = prefix.match(/^\s*/)[0].length;
      const isInline = prefix.trim().length > 0;
      const start = i;
      if (longMatch) {
        const eq = longMatch[1];
        const closeToken = `]${eq}]`;
        i += 2 + longMatch[0].length;
        const closeIdx = text.indexOf(closeToken, i);
        const endIdx = closeIdx === -1 ? text.length : closeIdx + closeToken.length;
        const chunk = text.slice(i, endIdx);
        line += (chunk.match(/\n/g) || []).length;
        i = endIdx;
        comments.push({
          kind: 'block',
          raw: text.slice(start, i),
          isJSDoc: false,
          startLine,
          endLine: line,
          indent: colIndent,
          isInline,
        });
      } else {
        i += 2;
        while (i < text.length && text[i] !== '\n') {
          i += 1;
        }
        comments.push({
          kind: 'line',
          raw: text.slice(start, i),
          isJSDoc: false,
          startLine,
          endLine: startLine,
          indent: colIndent,
          isInline,
        });
      }
      continue;
    }
    if (ch === '\n') {
      line += 1;
      lineStartIdx = i + 1;
    }
    i += 1;
  }
  return comments;
}

function tokenizeHashLang(text, allowDoubleQuoteEscape = true) {
  const comments = [];
  let i = 0;
  let line = 1;
  let lineStartIdx = 0;
  let quote = null;

  if (text.startsWith('#!')) {
    const nl = text.indexOf('\n');
    i = nl === -1 ? text.length : nl + 1;
    line = 2;
    lineStartIdx = i;
  }

  while (i < text.length) {
    const ch = text[i];
    if (quote === "'") {
      if (ch === '\n') {
        line += 1;
        lineStartIdx = i + 1;
      }
      if (ch === "'") {
        quote = null;
      }
      i += 1;
      continue;
    }
    if (quote === '"') {
      if (allowDoubleQuoteEscape && ch === '\\') {
        i += 2;
        continue;
      }
      if (ch === '\n') {
        line += 1;
        lineStartIdx = i + 1;
      }
      if (ch === '"') {
        quote = null;
      }
      i += 1;
      continue;
    }
    if (ch === "'" || ch === '"') {
      quote = ch;
      i += 1;
      continue;
    }
    if (ch === '$' && text[i + 1] === '{') {
      // Skip ${#var} length expansions in shell scripts.
      i += 2;
      while (i < text.length && text[i] !== '}' && text[i] !== '\n') {
        i += 1;
      }
      i += 1;
      continue;
    }
    if (ch === '#' && (i === lineStartIdx || /\s/.test(text[i - 1]))) {
      const startLine = line;
      const prefix = text.slice(lineStartIdx, i);
      const colIndent = prefix.match(/^\s*/)[0].length;
      const isInline = prefix.trim().length > 0;
      const start = i;
      i += 1;
      while (i < text.length && text[i] !== '\n') {
        i += 1;
      }
      comments.push({
        kind: 'line',
        raw: text.slice(start, i),
        isJSDoc: false,
        startLine,
        endLine: startLine,
        indent: colIndent,
        isInline,
      });
      continue;
    }
    if (ch === '\n') {
      line += 1;
      lineStartIdx = i + 1;
    }
    i += 1;
  }
  return comments;
}

function tokenizeSql(text) {
  const comments = [];
  let i = 0;
  let line = 1;
  let lineStartIdx = 0;
  let inSingleQuote = false;

  while (i < text.length) {
    const ch = text[i];
    const next = text[i + 1];
    if (inSingleQuote) {
      if (ch === "'" && next === "'") {
        i += 2;
        continue;
      }
      if (ch === '\n') {
        line += 1;
        lineStartIdx = i + 1;
      }
      if (ch === "'") {
        inSingleQuote = false;
      }
      i += 1;
      continue;
    }
    if (ch === "'") {
      inSingleQuote = true;
      i += 1;
      continue;
    }
    if (ch === '-' && next === '-') {
      const startLine = line;
      const prefix = text.slice(lineStartIdx, i);
      const colIndent = prefix.match(/^\s*/)[0].length;
      const isInline = prefix.trim().length > 0;
      const start = i;
      i += 2;
      while (i < text.length && text[i] !== '\n') {
        i += 1;
      }
      comments.push({
        kind: 'line',
        raw: text.slice(start, i),
        isJSDoc: false,
        startLine,
        endLine: startLine,
        indent: colIndent,
        isInline,
      });
      continue;
    }
    if (ch === '/' && next === '*') {
      const startLine = line;
      const colIndent = text.slice(lineStartIdx, i).match(/^\s*/)[0].length;
      const start = i;
      i += 2;
      while (i < text.length && !(text[i] === '*' && text[i + 1] === '/')) {
        if (text[i] === '\n') {
          line += 1;
          lineStartIdx = i + 1;
        }
        i += 1;
      }
      i = Math.min(text.length, i + 2);
      comments.push({
        kind: 'block',
        raw: text.slice(start, i),
        isJSDoc: false,
        startLine,
        endLine: line,
        indent: colIndent,
      });
      continue;
    }
    if (ch === '\n') {
      line += 1;
      lineStartIdx = i + 1;
    }
    i += 1;
  }
  return comments;
}

function tokenizeComments(ext, text) {
  switch (ext) {
    case '.js':
      return tokenizeJs(text);
    case '.css':
      return tokenizeCss(text);
    case '.html':
      return tokenizeHtml(text);
    case '.lua':
      return tokenizeLua(text);
    case '.sh':
      return tokenizeHashLang(text, true);
    case '.conf':
      return tokenizeHashLang(text, true);
    case '.sql':
      return tokenizeSql(text);
    default:
      return [];
  }
}

function stripCommentDelimiters(raw, kind) {
  if (kind === 'line') {
    return [raw.replace(/^(?:\/\/|--|#)\s?/, '')];
  }
  let inner = raw;
  if (inner.startsWith('/**')) {
    inner = inner.slice(3);
  } else if (inner.startsWith('/*')) {
    inner = inner.slice(2);
  } else if (inner.startsWith('<!--')) {
    inner = inner.slice(4);
  } else if (/^--\[=*\[/.test(inner)) {
    inner = inner.replace(/^--\[=*\[/, '');
  }
  if (inner.endsWith('*/')) {
    inner = inner.slice(0, -2);
  } else if (inner.endsWith('-->')) {
    inner = inner.slice(0, -3);
  } else if (/\]=*\]$/.test(inner)) {
    inner = inner.replace(/\]=*\]$/, '');
  }
  return inner.split('\n').map((l) => l.replace(/^\s*\*\s?/, '').trimEnd());
}

function groupCommentTokens(filePath, tokens, sourceLines) {
  const blocks = [];
  for (const tok of tokens) {
    const lines = stripCommentDelimiters(tok.raw, tok.kind);
    const prev = blocks[blocks.length - 1];
    if (
      tok.kind === 'line' &&
      !tok.isInline &&
      prev &&
      prev.kind === 'line' &&
      !prev.isInline &&
      prev.endLine + 1 === tok.startLine &&
      prev.indent === tok.indent
    ) {
      prev.endLine = tok.endLine;
      prev.lines.push(...lines);
      prev.adjacentCodeLine = (sourceLines[prev.endLine] || '').trim();
    } else {
      blocks.push({
        file: filePath,
        kind: tok.kind,
        isJSDoc: tok.isJSDoc,
        isInline: Boolean(tok.isInline),
        startLine: tok.startLine,
        endLine: tok.endLine,
        indent: tok.indent,
        lines,
        adjacentCodeLine: (sourceLines[tok.endLine] || '').trim(),
      });
    }
  }
  return blocks;
}

function isShoutingLine(trimmed) {
  if (!trimmed || trimmed.length < 6) {
    return false;
  }
  const withoutUrls = trimmed.replace(/https?:\/\/\S+/g, '').replace(/[A-Z0-9_]+\(\)/g, '');
  const tokens = withoutUrls.match(/[A-Za-z][A-Za-z0-9_]*/g) || [];
  const uppercaseWords = tokens.filter(
    (w) => w.length >= 3 && w === w.toUpperCase() && !ASC_ACRONYM_WHITELIST.has(w)
  );
  if (uppercaseWords.length >= 2) {
    return true;
  }
  const nonWhitelisted = tokens.filter((w) => !ASC_ACRONYM_WHITELIST.has(w.toUpperCase()));
  const letters = nonWhitelisted.join('');
  if (nonWhitelisted.length >= 2 && letters.length >= 10) {
    const upperCount = (letters.match(/[A-Z]/g) || []).length;
    if (upperCount / letters.length >= 0.7) {
      return true;
    }
  }
  return false;
}

function isSignatureEchoJsDoc(block) {
  if (!block.isJSDoc) {
    return false;
  }
  const text = block.lines.join('\n');
  if (REASONING_WORDS_RE.test(text) || /throws|error|code|status|-1|-2|-3|-4/i.test(text)) {
    return false;
  }
  const fnMatch = block.adjacentCodeLine.match(
    /(?:async\s+)?function\s+([a-zA-Z0-9_$]+)\s*\(([^)]*)\)|([a-zA-Z0-9_$]+)\s*=\s*(?:async\s*)?\(([^)]*)\)/
  );
  if (!fnMatch) {
    return false;
  }
  const fnName = (fnMatch[1] || fnMatch[3] || '').toLowerCase();
  const paramStr = fnMatch[2] || fnMatch[4] || '';
  const paramNames = paramStr
    .split(',')
    .map((p) => p.trim().split(/[=\s:]/)[0].toLowerCase())
    .filter(Boolean);

  const paramLines = block.lines.filter((l) => /^\s*@param\b/i.test(l));
  const returnLines = block.lines.filter((l) => /^\s*@returns?\b/i.test(l));
  if (paramLines.length === 0 && returnLines.length === 0) {
    return false;
  }

  const allEcho = [...paramLines, ...returnLines].every((line) => {
    const cleaned = line
      .replace(/^\s*@param\s+(?:\{[^}]*\}\s*)?([a-zA-Z0-9_$]+)?/i, '')
      .replace(/^\s*@returns?\s+(?:\{[^}]*\}\s*)?/i, '')
      .trim()
      .replace(/^(?:the|a|an)\s+/i, '')
      .replace(/[^a-zA-Z0-9_\s]/g, ' ')
      .trim()
      .toLowerCase();
    if (!cleaned) {
      return true;
    }
    const words = cleaned.split(/\s+/).filter((w) => w.length > 2);
    return words.every(
      (w) => fnName.includes(w) || paramNames.some((p) => p.includes(w) || w.includes(p))
    );
  });
  return allEcho;
}

function analyzeCommentBlocks(filePath, ext, text) {
  const tokens = tokenizeComments(ext, text);
  const sourceLines = text.split('\n');
  const blocks = groupCommentTokens(filePath, tokens, sourceLines);
  const violations = [];

  for (const block of blocks) {
    const nonEmptyLines = block.lines.map((l) => l.trim()).filter(Boolean);

    for (let idx = 0; idx < block.lines.length; idx += 1) {
      const lineText = block.lines[idx];
      const trimmed = lineText.trim();
      const lineNo = block.startLine + idx;
      if (!trimmed) {
        continue;
      }

      if (/(?:={4,}|-{4,}|~{4,}|_{4,}|\*{4,}|#{4,}|[┌┐└┘│─═║╔╗╚╝]{3,})/.test(trimmed)) {
        violations.push({ file: filePath, line: lineNo, rule: 'ASC-01', text: trimmed });
      }
      if (isShoutingLine(trimmed)) {
        violations.push({ file: filePath, line: lineNo, rule: 'ASC-02', text: trimmed });
      }
      if (/^(?:step\s*\d+\s*[:.\-)]|\d+\s*\.(?!\d)\s+[A-Za-z]|\d+\s*\)\s+[A-Za-z]|(?:first|second|third|next|then|finally|lastly)\s*[:,]\s+)/i.test(trimmed)) {
        violations.push({ file: filePath, line: lineNo, rule: 'ASC-03', text: trimmed });
      }
      if (/^(?:main logic|core logic|business logic|helper functions?|utility functions?|entry point|error handling|dom references|variables|constants|imports|exports|routes|endpoints|styles|initialization|setup|configuration|note:\s*this is important\.?|important:\s*please read\.?)$/i.test(trimmed)) {
        violations.push({ file: filePath, line: lineNo, rule: 'ASC-04', text: trimmed });
      }
      if (/^(?:TODO|FIXME|NOTE)\s*[:\-]?\s*(?:improve this|fix this|optimize|refactor|clean ?up|add more validation|handle errors?|future improvements?|additional optimization.*|todo)\s*\.?$/i.test(trimmed)) {
        violations.push({ file: filePath, line: lineNo, rule: 'ASC-05', text: trimmed });
      }
      if (/[\u{1F300}-\u{1FAFF}\u{2600}-\u{27BF}]|[✅🚀🔒🔥✨💡⚠️🎉📦🛠️👉📌]/u.test(trimmed)) {
        violations.push({ file: filePath, line: lineNo, rule: 'ASC-06', text: trimmed });
      }
      if (/^(?:end\s+(?:of\s+)?(?:if|else|for|while|switch|try|catch|function|method|class|module|file|block|loop|section|component|modal|header|footer|styles?)|end\s+[a-zA-Z0-9_$-]{2,})$/i.test(trimmed)) {
        violations.push({ file: filePath, line: lineNo, rule: 'ASC-07', text: trimmed });
      }
      if (/^(?:this\s+(?:function|method|helper|script|endpoint|handler|component|module)\s+(?:is\s+responsible\s+for|will\s+handle|handles|performs|executes|checks\s+whether)|in\s+order\s+to\s+ensure\s+that|responsible\s+for\s+(?:validating|handling|managing|processing))/i.test(trimmed)) {
        violations.push({ file: filePath, line: lineNo, rule: 'ASC-11', text: trimmed });
      }
    }

    if (nonEmptyLines.length === 1 && !block.isJSDoc) {
      const single = nonEmptyLines[0];
      if (!REASONING_WORDS_RE.test(single)) {
        const directRestate = /^(?:initialize|declare|define|create|set|get|return|increment|decrement|loop\s+(?:over|through)|import|export)\s+(?:the\s+)?(?:variable|constant|function|class|array|object|counter|result|state|value)\b/i.test(
          single
        );
        let declEcho = false;
        const declMatch = block.adjacentCodeLine.match(
          /^(?:export\s+)?(?:async\s+)?(?:function|class|const|let|var)\s+([a-zA-Z0-9_$]+)/
        );
        if (declMatch) {
          const idParts = declMatch[1]
            .replace(/([a-z])([A-Z])/g, '$1 $2')
            .toLowerCase()
            .split(/[^a-z0-9]+/)
            .filter(Boolean);
          const stop = new Set(['the', 'a', 'an', 'of', 'for', 'to', 'and', 'in', 'with', 'from']);
          const words = single
            .toLowerCase()
            .split(/[^a-z0-9]+/)
            .filter((w) => w.length > 1 && !stop.has(w));
          if (words.length >= 2 && words.every((w) => idParts.some((p) => p.includes(w) || w.includes(p)))) {
            declEcho = true;
          }
        }
        if (directRestate || declEcho) {
          violations.push({ file: filePath, line: block.startLine, rule: 'ASC-08', text: single });
        }
      }
    }

    if (isSignatureEchoJsDoc(block)) {
      violations.push({
        file: filePath,
        line: block.startLine,
        rule: 'ASC-09',
        text: nonEmptyLines[0] || '/** JSDoc */',
      });
    }

    if (!block.isJSDoc && nonEmptyLines.length > 2) {
      const joined = nonEmptyLines.join('\n');
      const isLicense = /copyright|license|spdx-license-identifier/i.test(joined);
      const isLuaContract = ext === '.lua' && /\b(?:KEYS|ARGV)\[\d+\]/.test(joined);
      if (!isLicense && !isLuaContract) {
        violations.push({
          file: filePath,
          line: block.startLine,
          rule: 'ASC-10',
          text: `${nonEmptyLines.length}-line comment block`,
        });
      }
    }
  }

  return violations;
}

const VALID_EXTENSIONS = new Set(['.js', '.css', '.html', '.lua', '.sh', '.sql', '.conf']);

function collectFilesRecursive(dirPath, out = []) {
  if (!fs.existsSync(dirPath)) {
    return out;
  }
  const entries = fs.readdirSync(dirPath, { withFileTypes: true });
  for (const entry of entries) {
    if (
      entry.name === 'node_modules' ||
      entry.name === 'backups' ||
      entry.name === 'teduh' ||
      entry.name === '.git'
    ) {
      continue;
    }
    const full = path.join(dirPath, entry.name);
    if (entry.isDirectory()) {
      if (full.endsWith(path.join('tests', 'e2e', 'fixtures'))) {
        continue;
      }
      collectFilesRecursive(full, out);
    } else if (VALID_EXTENSIONS.has(path.extname(entry.name))) {
      out.push(full);
    }
  }
  return out;
}

function scanAntislopCode(repoRoot = REPO_ROOT, { includeE2E = true } = {}) {
  const files = [
    ...collectFilesRecursive(path.join(repoRoot, 'backend', 'src')),
    ...collectFilesRecursive(path.join(repoRoot, 'database')),
    ...collectFilesRecursive(path.join(repoRoot, 'frontend')),
    ...collectFilesRecursive(path.join(repoRoot, 'nginx')),
    ...collectFilesRecursive(path.join(repoRoot, 'scripts')),
  ];
  for (const f of ['stress-test.js', 'cdn-stress-test.js']) {
    const p = path.join(repoRoot, 'tests', f);
    if (fs.existsSync(p)) {
      files.push(p);
    }
  }
  if (includeE2E) {
    collectFilesRecursive(path.join(repoRoot, 'tests', 'e2e'), files);
  }

  const violations = [];
  for (const filePath of files) {
    const text = fs.readFileSync(filePath, 'utf8');
    const rel = path.relative(repoRoot, filePath);
    const ext = path.extname(filePath);
    violations.push(...analyzeCommentBlocks(rel, ext, text));
  }

  return {
    scannedCount: files.length,
    violations,
  };
}

module.exports = {
  REPO_ROOT,
  CONTRAST_SCRIPT,
  runPsql,
  runAuditSql,
  runRedisCmd,
  runContrastCheck,
  auditPageContrast,
  checkResponsiveOverflow,
  checkTapTargets,
  checkFontsAndTabularNums,
  checkA11yAndMediaDom,
  tokenizeComments,
  analyzeCommentBlocks,
  scanAntislopCode,
};
