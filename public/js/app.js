import { $, $$, api, toast, icon, hydrateIcons, confirmModal, esc, relTime } from './ui.js';
import { initTalk, openTalkJob, talkCurrentId, setTalkFlow } from './talk.js';
import { initMotion, openMotionJob, motionCurrentId } from './motion.js';

let mode = 'talk'; // 'talk' 口播视频 | 'caption' 视频加花字 | 'motion' 文字动画
let drawerKind = '';
const MODES = ['talk', 'caption', 'motion'];
const TITLES = { talk: '口播视频 · 帧作', caption: '视频加花字 · 帧作', motion: '文字动画 · 帧作' };
/** 「视频加花字」的任务也是 talk 类，只是 imported */
const modeOfJob = (j) => (j.kind === 'talk' ? (j.imported ? 'caption' : 'talk') : j.kind || mode);
const currentId = () => (mode === 'motion' ? motionCurrentId() : talkCurrentId());

async function main() {
  hydrateIcons();
  let cfg = {};
  try {
    cfg = await api('/api/config');
  } catch (e) {
    toast(e.message, 'err', 8000);
  }
  const onChange = (job) => {
    if (job?.id) history.replaceState(null, '', `#${modeOfJob(job)}/${job.id}`);
    else history.replaceState(null, '', `#${mode}`);
    refreshCount();
  };
  initTalk(cfg, { onChange, onFlow: (flow) => setMode(flow === 'import' ? 'caption' : 'talk') });
  initMotion(cfg, { onChange });
  hydrateIcons();

  // 模式切换
  $$('.mode-btn').forEach((b) => b.addEventListener('click', () => setMode(b.dataset.mode, true)));
  window.addEventListener('resize', moveThumb);

  // 路由
  const route = () => {
    const [h, id] = location.hash.replace(/^#/, '').split('/');
    const m = MODES.includes(h) ? h : 'talk';
    setMode(m);
    if (id && id !== currentId()) (m === 'motion' ? openMotionJob : openTalkJob)(id);
  };
  route();
  window.addEventListener('hashchange', route);
  requestAnimationFrame(moveThumb);
  document.fonts?.ready.then(moveThumb);


  // 作品抽屉
  $('#historyBtn').addEventListener('click', openDrawer);
  $('#drawerClose').addEventListener('click', closeDrawer);
  $('#drawerMask').addEventListener('click', closeDrawer);
  document.addEventListener('keydown', (e) => e.key === 'Escape' && closeDrawer());
  $('#drawerTabs').addEventListener('click', (e) => {
    const b = e.target.closest('button[data-k]');
    if (!b) return;
    drawerKind = b.dataset.k;
    $$('#drawerTabs button').forEach((x) => x.classList.toggle('is-on', x === b));
    renderDrawer();
  });
  refreshCount();

  if (cfg.keys && (!cfg.keys.h3 || !cfg.keys.fal)) toast('.env 里缺少 API Key，请检查 H3_API_KEY / FAL_KEY', 'err', 8000);
}

function setMode(m, user) {
  if (!MODES.includes(m)) m = 'talk';
  mode = m;
  // 口播视频和视频加花字共用一个页面，只是流程不同
  if (m !== 'motion') setTalkFlow(m === 'caption' ? 'import' : 'talk');
  $$('.mode-btn').forEach((b) => {
    const on = b.dataset.mode === m;
    b.classList.toggle('is-active', on);
    b.setAttribute('aria-selected', String(on));
  });
  $('#talkView').hidden = m === 'motion';
  $('#motionView').hidden = m !== 'motion';
  moveThumb();
  if (user) {
    const id = currentId();
    history.replaceState(null, '', `#${m}${id ? `/${id}` : ''}`);
    window.scrollTo({ top: 0 });
  }
  document.title = TITLES[m];
}

function moveThumb() {
  const btn = $(`.mode-btn[data-mode="${mode}"]`);
  const thumb = $('.mode-thumb');
  if (!btn || !thumb) return;
  thumb.style.setProperty('--tw', `${btn.offsetWidth}px`);
  thumb.style.setProperty('--tx', `${btn.offsetLeft - 4}px`);
}

/* ---------------- 作品抽屉 ---------------- */
let jobsCache = [];

async function refreshCount() {
  try {
    const { items } = await api('/api/jobs');
    jobsCache = items;
    const c = $('#historyCount');
    c.hidden = !items.length;
    c.textContent = String(items.length);
    if ($('#drawer').classList.contains('is-open')) renderDrawer();
  } catch {}
}

function openDrawer() {
  $('#drawerMask').hidden = false;
  const d = $('#drawer');
  d.classList.add('is-open');
  d.setAttribute('aria-hidden', 'false');
  refreshCount();
  renderDrawer();
}
function closeDrawer() {
  $('#drawerMask').hidden = true;
  const d = $('#drawer');
  d.classList.remove('is-open');
  d.setAttribute('aria-hidden', 'true');
}

const STATUS = {
  preparing: ['处理素材', 's-run'],
  submitting: ['提交中', 's-run'],
  generating: ['生成中', 's-run'],
  downloading: ['下载中', 's-run'],
  analyzing: ['AI 识别中', 's-run'],
  composing: ['合成中', 's-run'],
  cutting: ['剪辑中', 's-run'],
  rendering: ['渲染中', 's-run'],
  ready: ['待导出', 's-ready'],
  done: ['已完成', 's-ok'],
  failed: ['失败', 's-fail'],
  cancelled: ['已取消', 's-off'],
};

function renderDrawer() {
  const list = $('#drawerList');
  const items = jobsCache.filter((j) => !drawerKind || (j.kind === 'motion' ? 'motion' : j.imported ? 'caption' : 'talk') === drawerKind);
  const cur = currentId();
  if (!items.length) {
    list.innerHTML = `<div class="drawer-empty">${icon('inbox')}<p>还没有作品，去生成第一条吧</p></div>`;
    return;
  }
  list.innerHTML = items
    .map((j) => {
      const [st, cls] = STATUS[j.status] || [j.status, 's-off'];
      const thumb = j.thumb ? `style="background-image:url('${j.thumb}')"` : '';
      const jm = j.kind === 'motion' ? 'motion' : j.imported ? 'caption' : 'talk';
      return `<div class="job ${j.id === cur ? 'is-current' : ''}" data-id="${j.id}" data-mode="${jm}" role="button" tabindex="0">
        <span class="job-thumb" ${thumb}>${j.thumb ? '' : icon({ talk: 'mic', caption: 'captions', motion: 'type' }[jm])}</span>
        <span class="job-main">
          <span class="job-title">${esc(j.title || '未命名')}</span>
          <span class="job-meta"><span class="kind">${j.kind === 'talk' ? (j.imported ? '视频加花字' : '口播') : '文字动画'}</span><span class="status ${cls}">${st}</span><span>${relTime(j.createdAt)}</span></span>
        </span>
        <button class="icon-btn sm job-del" data-del="${j.id}" aria-label="删除">${icon('trash')}</button>
      </div>`;
    })
    .join('');
  list.querySelectorAll('.job').forEach((el) => {
    const open = () => {
      closeDrawer();
      const m = el.dataset.mode;
      setMode(m);
      (m === 'motion' ? openMotionJob : openTalkJob)(el.dataset.id);
    };
    el.addEventListener('click', (e) => !e.target.closest('[data-del]') && open());
    el.addEventListener('keydown', (e) => e.key === 'Enter' && open());
  });
  list.querySelectorAll('[data-del]').forEach((b) =>
    b.addEventListener('click', async (e) => {
      e.stopPropagation();
      const ok = await confirmModal('删除这个作品？', '会同时删除本地保存的视频和素材，无法恢复。', '删除');
      if (!ok) return;
      try {
        await api(`/api/jobs/${b.dataset.del}`, { method: 'DELETE' });
        toast('已删除', 'ok');
        refreshCount();
      } catch (err) {
        toast(err.message, 'err');
      }
    })
  );
}

main();
