/* motion.js — 动态视觉编排
   1) 每次视图重绘后，给卡片编排入场顺序
   2) 指标数字滚动到目标值
   3) 卡片内跟随鼠标的柔光（CSS 变量 --mx/--my）
   4) 严格尊重 prefers-reduced-motion
*/

const reduceMotion = window.matchMedia('(prefers-reduced-motion: reduce)');
const STAGGER_SELECTOR = [
  '.metric',
  '.creation-section',
  '.overview-grid > section',
  '.project-overview',
  '.creation-gallery',
  '.empty',
  '.connection-row',
  '.recent-row',
  '.capability-link',
  '.asset-item',
].join(',');

const seen = new WeakSet();
let railScheduled = false;

/* ---------- 数字滚动 ---------- */
function countUp(el) {
  if (seen.has(el) || reduceMotion.matches) return;
  const raw = (el.textContent || '').trim();
  if (!/^\d{1,4}$/.test(raw)) return;
  const target = Number(raw);
  if (target <= 0) return;
  seen.add(el);

  const duration = 620;
  const start = performance.now();
  const easeOut = t => 1 - Math.pow(1 - t, 3);

  const tick = now => {
    const progress = Math.min(1, (now - start) / duration);
    el.textContent = String(Math.round(target * easeOut(progress)));
    if (progress < 1) requestAnimationFrame(tick);
    else el.textContent = String(target);
  };
  el.textContent = '0';
  requestAnimationFrame(tick);
}

/* ---------- 入场编排 ---------- */
function choreograph(root) {
  const nodes = root.querySelectorAll(STAGGER_SELECTOR);
  let index = 0;
  nodes.forEach(node => {
    if (seen.has(node)) return;
    seen.add(node);
    node.style.setProperty('--i', String(index % 8));
    node.classList.add('motion-in');
    index += 1;
  });

  root.querySelectorAll('.metric strong, .connection-summary > strong').forEach(countUp);
}

/* ---------- 光标柔光 ---------- */
function bindSpotlight() {
  if (reduceMotion.matches) return;

  document.addEventListener('pointermove', event => {
    if (event.pointerType !== 'mouse') return;

    const card = event.target.closest?.('.metric');
    if (card) {
      const rect = card.getBoundingClientRect();
      card.style.setProperty('--mx', `${((event.clientX - rect.left) / rect.width) * 100}%`);
      card.style.setProperty('--my', `${((event.clientY - rect.top) / rect.height) * 100}%`);
    }

    const rail = event.target.closest?.('.sidebar');
    if (rail && !railScheduled) {
      railScheduled = true;
      const { clientX, clientY } = event;
      requestAnimationFrame(() => {
        railScheduled = false;
        const rect = rail.getBoundingClientRect();
        rail.style.setProperty('--sx', `${((clientX - rect.left) / rect.width) * 100}%`);
        rail.style.setProperty('--sy', `${((clientY - rect.top) / rect.height) * 100}%`);
      });
    }
  }, { passive: true });
}

/* ---------- 监听重绘 ---------- */
function watch() {
  const app = document.getElementById('app');
  if (!app) return;

  let scheduled = false;
  const run = () => {
    scheduled = false;
    choreograph(app);
  };

  const observer = new MutationObserver(() => {
    if (scheduled) return;
    scheduled = true;
    requestAnimationFrame(run);
  });

  observer.observe(app, { childList: true, subtree: true });
  choreograph(app);
}

if (document.readyState === 'loading') {
  document.addEventListener('DOMContentLoaded', () => { bindSpotlight(); watch(); }, { once: true });
} else {
  bindSpotlight();
  watch();
}
