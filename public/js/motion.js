import { $, $$, api, sseRequest, toast, icon, setIcon, esc, confirmModal, debounce, ls, setRangeFill, bindSeg, downloadName } from './ui.js';
import { loadLibrary, onLibrary, libItems, libItem, saveToLibrary, deleteFromLibrary, libFile } from './library.js';

const SAMPLE_TITLE = '视频号 7 个违规点 收藏避坑';
const SAMPLE = `很多账号被处罚，不是大问题，而是栽在这些不起眼的细节上：
1、大量发同质化模板视频，账号会被打上低质标签，推荐持续变少；
2、箭头、圈图引导点击链接，是审核重点，尽量不要做；
3、金融投资类内容管控严格，无资质不要分享行情、荐股；
4、虚构故事、摆拍剧本博流量，一旦核实，直接限流封禁；
5、利诱式互动引导违规，不要承诺送东西换点赞评论；
6、任何位置出现二维码、手机号，都属于站外引流；
7、不要假借平台官方背书来宣传，很容易被判定虚假误导。
我这里有一份完整的视频号风控避坑手册，评论区扣【手册】，我发给你。`;

let cfg = null;
let onJobChange = () => {};

const M = {
  theme: 'sunny',
  ratio: '9:16',
  pace: 'normal',
  autoDur: true,
  duration: 10,
  bgm: null,
  bgmLib: '', // 背景音乐来自 / 已存入音乐库时，对应的素材库 id
  bgmSaving: false,
  autoBgm: null,
  previewSource: null,
  previewAudioBlocked: false,
  job: null,
  busy: false,
  code: '',
  pv: 'live',
  playing: true,
  t: 0,
  seeking: false,
  pollTimer: null,
  editing: false,
};

export function initMotion(config, { onChange } = {}) {
  cfg = config;
  onJobChange = onChange || onJobChange;
  const d = ls.get('motionDraft', {});
  if (d.text) $('#mText').value = d.text;
  if (d.title) $('#mTitle').value = d.title;
  M.theme = d.theme || 'sunny';
  M.ratio = d.ratio || '9:16';
  M.pace = d.pace || 'normal';

  renderThemes();
  bindRatio();
  const setPace = bindSeg($('#paceSeg'), (v) => {
    M.pace = v;
    onText();
  });
  setPace(M.pace, true);

  $('#mText').addEventListener('input', onText);
  $('#mTitle').addEventListener('input', saveDraft);
  $('#mSample').addEventListener('click', () => {
    $('#mTitle').value = SAMPLE_TITLE;
    $('#mText').value = SAMPLE;
    onText();
  });

  const r = $('#mDuration');
  r.addEventListener('input', () => {
    M.autoDur = false;
    $('#mAutoDur').checked = false;
    M.duration = +r.value;
    updateDur();
  });
  $('#mAutoDur').addEventListener('change', (e) => {
    M.autoDur = e.target.checked;
    onText();
  });

  $('#bgmInput').addEventListener('change', (e) => {
    const f = e.target.files?.[0];
    e.target.value = '';
    if (!f) return;
    setBgm(f, '');
  });
  $('#bgmClear').addEventListener('click', (e) => {
    e.preventDefault();
    e.stopPropagation();
    setBgm(null, '');
  });
  $('#bgmSave').addEventListener('click', (e) => {
    e.preventDefault();
    e.stopPropagation();
    saveBgm();
  });
  $('#musicLib').addEventListener('click', onMusicLibClick);
  bindMusicUpload();
  onLibrary(renderBgm);
  loadLibrary().catch(() => {});

  $('#mGenerate').addEventListener('click', generate);
  $('#reviseBtn').addEventListener('click', () => revise($('#reviseInput').value));
  $('#reviseInput').addEventListener('keydown', (e) => e.key === 'Enter' && !e.isComposing && revise($('#reviseInput').value));
  $('#reviseChips').addEventListener('click', (e) => {
    const b = e.target.closest('button');
    if (b) revise(b.textContent);
  });
  $('#codeCopy').addEventListener('click', async () => {
    try {
      await navigator.clipboard.writeText(M.code);
      toast('代码已复制', 'ok');
    } catch {
      toast('复制失败，请手动选择复制', 'err');
    }
  });
  $('#codeEdit').addEventListener('click', () => toggleEdit(true));
  $('#codeCancel').addEventListener('click', () => toggleEdit(false));
  $('#codeApply').addEventListener('click', applyCode);
  $('#mExport').addEventListener('click', exportVideo);

  initPlayer();
  onText();
}

function saveDraft() {
  ls.set('motionDraft', { text: $('#mText').value, title: $('#mTitle').value, theme: M.theme, ratio: M.ratio, pace: M.pace });
}

function renderThemes() {
  const themes = cfg?.motion?.themes || {};
  $('#themeRow').innerHTML = Object.entries(themes)
    .map(
      ([k, t]) => `<button class="theme ${k === M.theme ? 'is-on' : ''}" data-k="${k}">
        <span class="theme-sw" style="background:${t.gradient};--shape:${t.shape.replace(/[\d.]+\)$/, '0.55)')};--title:${t.title}"></span>${t.name}</button>`
    )
    .join('');
  $$('#themeRow .theme').forEach((b) =>
    b.addEventListener('click', () => {
      M.theme = b.dataset.k;
      $$('#themeRow .theme').forEach((x) => x.classList.toggle('is-on', x === b));
      $('#mDemo').dataset.theme = M.theme;
      saveDraft();
    })
  );
  $('#mDemo').dataset.theme = M.theme;
}

function bindRatio() {
  const root = $('#mRatioRow');
  const set = (v) => {
    M.ratio = v;
    root.querySelectorAll('button').forEach((b) => b.classList.toggle('is-on', b.dataset.v === v));
    if (!M.job?.html) setScreen(v);
    saveDraft();
  };
  root.addEventListener('click', (e) => {
    const b = e.target.closest('button[data-v]');
    if (b) set(b.dataset.v);
  });
  set(M.ratio);
}

function setScreen(ratio, size) {
  const s = size || cfg?.motion?.ratios?.[ratio] || { w: 1080, h: 1920 };
  const sc = $('#mScreen');
  sc.style.setProperty('--ar', `${s.w}/${s.h}`);
  sc.parentElement.style.setProperty('--motion-ratio', s.w / s.h);
  sc.classList.toggle('is-landscape', s.w > s.h);
  fitFrame(s.w, s.h);
}

function suggest(text) {
  const chars = [...text.replace(/\s/g, '')].length;
  const paras = text.split(/\n+/).filter((l) => l.trim()).length || 1;
  const gap = cfg?.motion?.pace?.[M.pace] || 0.8;
  const est = 1.2 + paras * gap + Math.ceil(chars / 240) * 1.6 + 1.6;
  return Math.min(60, Math.max(6, Math.round(est)));
}

function onText() {
  const text = $('#mText').value;
  $('#mCount').textContent = `${[...text.replace(/\s/g, '')].length} 字`;
  $('#mParas').textContent = `${text.split(/\n+/).filter((l) => l.trim()).length} 段`;
  if (M.autoDur) M.duration = suggest(text);
  updateDur();
  saveDraft();
}

function updateDur() {
  const r = $('#mDuration');
  r.value = M.duration;
  setRangeFill(r);
  $('#mDurVal').textContent = `${M.duration} 秒`;
}

/* ================================================================== */
/* 背景音乐 · 音乐库                                                     */
/* ================================================================== */

let libAudio = null;

function bindMusicUpload() {
  const library = $('#musicLibrary');
  const button = $('#musicUpload');
  const input = $('#musicUploadInput');
  const label = $('#musicUploadText');
  const idle = label.textContent;

  async function upload(files) {
    if (!files.length || button.disabled) return;
    button.disabled = true;
    setIcon(button, 'loader');
    let added = 0;
    let duplicates = 0;
    const failures = [];
    try {
      label.textContent = `正在准备上传 ${files.length} 首音乐…`;
      await loadLibrary().catch(() => {});
      for (const [index, file] of files.entries()) {
        label.textContent = `正在上传 ${index + 1} / ${files.length} 首音乐…`;
        try {
          const { existed } = await saveToLibrary('music', file);
          if (existed) duplicates++;
          else added++;
        } catch (err) {
          failures.push(`${file.name}：${err.message}`);
        }
      }
    } finally {
      button.disabled = false;
      setIcon(button, 'upload');
      label.textContent = idle;
    }

    const result = [`已存入 ${added} 首`];
    if (duplicates) result.push(`重复 ${duplicates} 首`);
    if (failures.length) result.push(`失败 ${failures.length} 个`);
    const detail = failures.length ? `。${failures.slice(0, 3).join('；')}` : '';
    toast(result.join('，') + detail, failures.length ? 'err' : 'ok', failures.length ? 8000 : 4200);
  }

  button.addEventListener('click', () => input.click());
  input.addEventListener('change', () => {
    const files = [...input.files];
    input.value = '';
    upload(files);
  });
  library.addEventListener('dragover', (event) => {
    if (!event.dataTransfer?.types.includes('Files')) return;
    event.preventDefault();
    event.dataTransfer.dropEffect = button.disabled ? 'none' : 'copy';
    library.classList.toggle('is-over', !button.disabled);
  });
  library.addEventListener('dragleave', (event) => {
    if (!library.contains(event.relatedTarget)) library.classList.remove('is-over');
  });
  library.addEventListener('drop', (event) => {
    event.preventDefault();
    library.classList.remove('is-over');
    upload([...(event.dataTransfer?.files || [])]);
  });
}

function setBgm(file, libId) {
  M.bgm = file;
  M.bgmLib = file ? libId : '';
  renderBgm();
}

function renderBgm() {
  // 音乐库里的那首被删掉了：当前选的音乐还能用，只是不再标「已在音乐库」
  if (M.bgmLib && !libItem(M.bgmLib)) M.bgmLib = '';
  const d = $('#bgmDrop');
  d.classList.toggle('has-file', !!M.bgm);
  $('#bgmText').textContent = M.bgm ? M.bgm.name : '上传一段音乐，循环铺满并在结尾淡出';
  $('#bgmClear').hidden = !M.bgm;
  const save = $('#bgmSave');
  save.hidden = !M.bgm;
  // 按钮在 <label> 里，不用 disabled：禁用的按钮点不到，点击会落到 label 上打开选文件
  save.setAttribute('aria-disabled', String(!!M.bgmLib || M.bgmSaving));
  save.classList.toggle('is-saved', !!M.bgmLib);
  setIcon(save, M.bgmLib ? 'check' : M.bgmSaving ? 'loader' : 'bookmark');
  save.querySelector('span').textContent = M.bgmLib ? '已在音乐库' : M.bgmSaving ? '保存中…' : '存入音乐库';
  renderMusicLib();
  refreshPreviewMusic();
}

function renderMusicLib() {
  const list = libItems('music');
  const box = $('#musicLib');
  if (!list.length) {
    box.innerHTML = '<p class="lib-empty">还没有保存的音乐。</p>';
    return;
  }
  const playing = libAudio?.dataset.id;
  box.innerHTML = list
    .map(
      (it) => `<div class="mlib-item ${it.id === M.bgmLib ? 'is-on' : ''} ${it.id === playing ? 'is-playing' : ''}" data-id="${it.id}">
        <button class="mlib-play" data-act="play" type="button" aria-label="试听">${icon(it.id === playing ? 'pause' : 'play')}</button>
        <button class="mlib-name" data-act="pick" type="button" title="${esc(it.fileName)}">${esc(it.name)}</button>
        <button class="mlib-x" data-act="del" type="button" aria-label="从音乐库删除">${icon('x')}</button>
      </div>`
    )
    .join('');
}

async function saveBgm() {
  if (!M.bgm || M.bgmLib || M.bgmSaving) return;
  const file = M.bgm;
  M.bgmSaving = true;
  renderBgm();
  try {
    const { item, existed } = await saveToLibrary('music', file);
    if (M.bgm === file) M.bgmLib = item.id; // 保存期间换了别的音乐就不标了
    toast(existed ? '音乐库里已经有这首了' : '已存入音乐库，下次可直接选用', 'ok');
  } catch (e) {
    toast(e.message, 'err');
  } finally {
    M.bgmSaving = false;
    renderBgm();
  }
}

function stopLibAudio() {
  if (!libAudio) return;
  libAudio.pause();
  libAudio = null;
  renderMusicLib();
}

async function onMusicLibClick(e) {
  const b = e.target.closest('button[data-act]');
  if (!b) return;
  const it = libItem(b.closest('.mlib-item')?.dataset.id);
  if (!it) return;
  if (b.dataset.act === 'play') {
    if (libAudio?.dataset.id === it.id) return stopLibAudio();
    pauseMotionPlayback();
    libAudio = new Audio(it.url);
    libAudio.dataset.id = it.id;
    libAudio.onended = stopLibAudio;
    libAudio.play().catch(() => stopLibAudio());
    renderMusicLib();
  } else if (b.dataset.act === 'pick') {
    if (M.bgmLib === it.id) return setBgm(null, '');
    try {
      setBgm(await libFile(it), it.id);
    } catch (err) {
      toast(err.message, 'err');
    }
  } else if (b.dataset.act === 'del') {
    if (!(await confirmModal('从音乐库删除', `删除「${it.name}」？已经导出的视频不受影响。`, '删除'))) return;
    if (libAudio?.dataset.id === it.id) stopLibAudio();
    try {
      await deleteFromLibrary(it.id);
      toast('已从音乐库删除', 'ok');
    } catch (err) {
      toast(err.message, 'err');
    }
  }
}

/* ================================================================== */
/* 生成 / 微调（流式）                                                  */
/* ================================================================== */

function setBusy(b, text) {
  M.busy = b;
  const btn = $('#mGenerate');
  btn.disabled = b;
  btn.classList.toggle('is-busy', b);
  setIcon(btn, b ? 'loader' : 'sparkles');
  btn.querySelector('span').textContent = b ? text || 'DeepSeek 正在写代码…' : M.job?.html ? '重新生成' : '生成动画';
  $('#reviseBtn').disabled = b;
  $$('#reviseChips button').forEach((x) => (x.disabled = b));
  $('#mExport').disabled = b || M.job?.status === 'rendering';
  $('#mBusy').hidden = !b;
  if (b) {
    pauseMotionPlayback();
    $('#mDemo').hidden = true;
    $('#mFrame').hidden = true;
    $('#mVideo').hidden = true;
    $('#mPlayer').hidden = true;
  }
}

function resetCode() {
  M.code = '';
  $('#codeOut').textContent = '';
  $('#thinkLine').hidden = true;
}

function setStep(stage, state = 'active') {
  const order = ['writing', 'checking', 'fixing', 'done'];
  const steps = $$('#codeSteps li');
  const idx = order.indexOf(stage);
  steps.forEach((li) => {
    const i = order.indexOf(li.dataset.s);
    li.classList.remove('is-active', 'is-done', 'is-warn');
    if (li.dataset.s === 'fixing' && li.hidden) return;
    if (i < idx) li.classList.add('is-done');
    else if (i === idx) li.classList.add(state === 'done' ? 'is-done' : state === 'warn' ? 'is-warn' : 'is-active');
  });
  const texts = { writing: 'DeepSeek 正在写代码', checking: '正在逐帧检查排版', fixing: '自检发现问题，正在修复', done: '完成' };
  $('#mBusyText').textContent = texts[stage] || '处理中';
  $('#mBusySub').textContent = stage === 'checking' ? '按实际排版分页，确保每一页文字都在画面内' : '代码写完立刻在这里播放';
}

function handleEvent(ev, d) {
  const pre = $('#codePre');
  switch (ev) {
    case 'job':
      M.job = { ...(M.job || {}), id: d.id, size: d.size, input: { ...(M.job?.input || {}), duration: d.duration } };
      setScreen(M.ratio);
      onJobChange(M.job);
      break;
    case 'stage':
      if (d.stage === 'writing' || d.stage === 'fixing') {
        pre.classList.add('is-streaming');
        $('#codeSub').textContent = d.stage === 'fixing' ? '自检发现问题，DeepSeek 正在修复' : 'DeepSeek 正在实时编写';
      } else pre.classList.remove('is-streaming');
      if (d.stage === 'fixing') $('#codeSteps li[data-s="fixing"]').hidden = false;
      if (d.stage === 'checking') $('#codeSub').textContent = '正在按实际排版分页并逐帧检查';
      setStep(d.stage);
      break;
    case 'think':
      if ($('#thinkLine').hidden && !M.code) $('#thinkLine').hidden = false;
      break;
    case 'code':
      $('#thinkLine').hidden = true;
      M.code += d.text;
      $('#codeOut').appendChild(document.createTextNode(d.text));
      if (!M.userScrolled) pre.scrollTop = pre.scrollHeight;
      break;
    case 'issues': {
      const of = d.issues.filter((i) => i.type === 'overflow').length;
      const ol = d.issues.filter((i) => i.type === 'overlap').length;
      const rv = d.issues.some((i) => i.type === 'reveal');
      const msg = [of ? `${of} 处文字超出画面` : '', ol ? `${ol} 处文字重叠` : '', rv ? '段落没有逐段出现' : ''].filter(Boolean).join('、');
      toast(`自检发现：${msg}，正在自动修复`, 'info');
      break;
    }
    case 'reset':
      resetCode();
      break;
    case 'done':
      loadMotion(d.job, { fromStream: true });
      setStep('done', 'done');
      $('#codeSub').textContent = d.job.qa?.length ? `已完成（仍有 ${d.job.qa.length} 处自检问题，可用「微调」继续优化）` : '已完成，排版自检通过';
      toast('动画已生成', 'ok');
      break;
    case 'error':
      $('#thinkLine').hidden = true;
      toast(d.message || '生成失败', 'err', 7000);
      if (d.job) loadMotion(d.job, { fromStream: true });
      else setBusy(false);
      $$('#codeSteps li.is-active').forEach((li) => li.classList.replace('is-active', 'is-warn'));
      $('#codeSub').textContent = `出错了：${d.message || ''}`;
      pre.classList.remove('is-streaming');
      break;
  }
}

async function generate() {
  const text = $('#mText').value.trim();
  if (!text) {
    toast('请先输入文字内容', 'err');
    $('#mText').focus();
    return;
  }
  if (M.job?.html) {
    // 重新生成会创建新的任务
  }
  M.job = null;
  showCodeCard();
  resetCode();
  setStep('writing');
  setBusy(true);
  $('#reviseCard').hidden = true;
  $('#exportBar').hidden = true;
  $('#mPvSeg').hidden = true;
  try {
    await sseRequest(
      '/api/motion/generate',
      { text, title: $('#mTitle').value.trim(), duration: M.duration, ratio: M.ratio, theme: M.theme, pace: M.pace },
      handleEvent
    );
  } catch (e) {
    toast(e.message, 'err');
  } finally {
    if (M.busy) setBusy(false);
  }
}

async function revise(instruction) {
  const ins = String(instruction || '').trim();
  if (!ins || !M.job?.id || M.busy) return;
  $('#reviseInput').value = '';
  showCodeCard();
  resetCode();
  setStep('writing');
  setBusy(true, '正在按要求修改…');
  $('#codeSub').textContent = `正在修改：${ins}`;
  try {
    await sseRequest(`/api/motion/${M.job.id}/revise`, { instruction: ins }, handleEvent);
  } catch (e) {
    toast(e.message, 'err');
  } finally {
    if (M.busy) setBusy(false);
  }
}

function showCodeCard() {
  const c = $('#codeCard');
  c.hidden = false;
  $('#codeSteps li[data-s="fixing"]').hidden = true;
  toggleEdit(false);
  const pre = $('#codePre');
  M.userScrolled = false;
  pre.onscroll = () => {
    M.userScrolled = pre.scrollTop + pre.clientHeight < pre.scrollHeight - 40;
  };
  c.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
}

/* ================================================================== */
/* 载入任务                                                            */
/* ================================================================== */

export async function openMotionJob(id) {
  try {
    const { job } = await api(`/api/jobs/${id}`);
    const inp = job.input || {};
    $('#mText').value = inp.text || '';
    $('#mTitle').value = inp.title || '';
    M.theme = inp.theme || M.theme;
    M.ratio = inp.ratio || M.ratio;
    M.pace = inp.pace || M.pace;
    M.autoDur = false;
    $('#mAutoDur').checked = false;
    M.duration = inp.duration || M.duration;
    renderThemes();
    $$('#mRatioRow button').forEach((b) => b.classList.toggle('is-on', b.dataset.v === M.ratio));
    $$('#paceSeg button').forEach((b) => b.classList.toggle('is-on', b.dataset.v === M.pace));
    onText();
    showCodeCard();
    $('#codeSteps li[data-s="fixing"]').hidden = true;
    setStep('done', 'done');
    $('#codeSub').textContent = job.status === 'failed' ? `生成失败：${job.error || ''}` : '已完成';
    loadMotion(job);
  } catch (e) {
    toast(e.message, 'err');
  }
}

function highlight(code) {
  let s = esc(code);
  s = s.replace(/(&lt;!--[\s\S]*?--&gt;|\/\*[\s\S]*?\*\/)/g, '<span class="t-com">$1</span>');
  s = s.replace(/(&lt;\/?)([a-zA-Z][\w-]*)/g, '$1<span class="t-tag">$2</span>');
  s = s.replace(/(&quot;[^&]*?&quot;)/g, '<span class="t-str">$1</span>');
  return s;
}

function loadMotion(job, { fromStream } = {}) {
  M.job = job;
  onJobChange(job);
  setBusy(false);
  if (!job.html) {
    pauseMotionPlayback();
    setPv('live');
    return;
  }
  M.code = job.html;
  if (!M.editing) $('#codeOut').innerHTML = highlight(job.html);
  $('#codePre').classList.remove('is-streaming');
  $('#codeCopy').hidden = false;
  $('#codeEdit').hidden = false;
  $('#reviseCard').hidden = false;
  $('#exportBar').hidden = false;
  setScreen(job.input?.ratio || M.ratio, job.size);
  const fr = $('#mFrame');
  const src = `/motion-page/${job.id}?v=${job.revision || 0}`;
  if (fr.dataset.src !== src) {
    M.t = 0;
    M.playing = !$('#motionView').hidden;
    M.previewAudioBlocked = false;
    fr.dataset.src = src;
    fr.src = src;
  }
  M.dur = job.input?.duration || 10;
  $('#mDurLabel').textContent = `${M.dur.toFixed(1)}s`;
  renderExport();
  setPv(job.final && !fromStream && M.pv === 'final' ? 'final' : 'live');
  if (job.status === 'rendering') startPolling();
}

function renderExport() {
  const j = M.job;
  if (!j) return;
  const rendering = j.status === 'rendering';
  const btn = $('#mExport');
  btn.disabled = rendering || M.busy;
  btn.classList.toggle('is-busy', rendering);
  setIcon(btn, rendering ? 'loader' : 'film');
  const stale = j.final && j.final.revision !== undefined && j.final.revision !== j.revision;
  btn.querySelector('span').textContent = rendering ? '渲染中…' : j.final ? (stale ? '重新导出（代码已更新）' : '重新导出') : '导出 MP4';
  $('#exportProg').hidden = !rendering;
  const p = Math.round((j.progress || 0) * 100);
  $('#epFill').style.width = `${p}%`;
  $('#epText').textContent = rendering ? `${j.message || '渲染中'} ${p}%` : '';
  const dl = $('#mDownload');
  dl.hidden = !j.final || rendering;
  if (j.final) {
    dl.href = j.final.url;
    dl.download = downloadName('帧作_文字动画');
  }
  $('#mPvSeg').hidden = !j.final;
  if (j.renderError) toast(j.renderError, 'err', 7000);
}

function startPolling() {
  if (M.pollTimer) return;
  M.pollTimer = setInterval(async () => {
    if (!M.job?.id) return stopPolling();
    try {
      const { job } = await api(`/api/jobs/${M.job.id}`);
      const was = M.job.status;
      M.job = job;
      renderExport();
      if (job.status !== 'rendering') {
        stopPolling();
        if (was === 'rendering' && job.status === 'done') {
          toast('MP4 导出完成', 'ok');
          setPv('final');
        }
        onJobChange(job, { keepRoute: true });
      }
    } catch {}
  }, 1000);
}
function stopPolling() {
  clearInterval(M.pollTimer);
  M.pollTimer = null;
}

async function exportVideo() {
  const id = M.job?.id;
  if (!id) return;
  try {
    if (!M.bgm) await loadLibrary();
    if (M.job?.id !== id) return;
    const fd = new FormData();
    if (M.bgm) fd.append('bgm', M.bgm, M.bgm.name);
    else fd.append('bgmId', pickAutomaticMusic()?.id || '');
    const { job } = await api(`/api/motion/${id}/render`, { method: 'POST', body: fd });
    M.job = job;
    onJobChange(job, { keepRoute: true });
    renderExport();
    startPolling();
  } catch (e) {
    toast(e.message, 'err');
  }
}

function toggleEdit(on) {
  M.editing = on;
  $('#codePre').hidden = on;
  $('#codeEditor').hidden = !on;
  $('#codeEditActions').hidden = !on;
  $('#codeEdit').hidden = on || !M.code;
  if (on) {
    $('#codeEditor').value = M.code;
    $('#codeEditor').focus();
  } else if (M.code) $('#codeOut').innerHTML = highlight(M.code);
}

async function applyCode() {
  if (!M.job?.id) return;
  try {
    const { job } = await api(`/api/motion/${M.job.id}/code`, { method: 'PUT', json: { html: $('#codeEditor').value } });
    toggleEdit(false);
    loadMotion(job);
    toast('代码已应用', 'ok');
  } catch (e) {
    toast(e.message, 'err');
  }
}

/* ================================================================== */
/* 预览                                                                */
/* ================================================================== */

function fitFrame(w, h) {
  const fr = $('#mFrame');
  const { width, height } = $('#mScreen').getBoundingClientRect();
  const scale = Math.min(width / w, height / h) || 0.3;
  fr.style.setProperty('--fw', `${w}px`);
  fr.style.setProperty('--fh', `${h}px`);
  fr.style.transform = `translate(-50%, -50%) scale(${scale})`;
  M.size = { w, h };
}

function post(msg) {
  $('#mFrame').contentWindow?.postMessage(msg, '*');
}

function pickAutomaticMusic() {
  const jobId = M.job?.id;
  if (M.autoBgm?.jobId === jobId) {
    const current = libItem(M.autoBgm?.id);
    if (current) return current;
  }
  const tracks = libItems('music');
  const track = tracks[Math.floor(Math.random() * tracks.length)];
  M.autoBgm = { jobId, id: track?.id };
  return track;
}

function refreshPreviewMusic() {
  const automatic = M.job?.html && !M.bgm ? pickAutomaticMusic() : null;
  $('#mBgmHint').textContent = automatic ? `随机配乐 · ${automatic.name}` : M.bgm ? '预览和导出使用指定配乐' : '未指定时，从音乐库随机选一首';
  const source = M.job?.html ? M.bgm || automatic?.url || null : null;
  if (source === M.previewSource) return;

  const audio = $('#mBgmAudio');
  audio.pause();
  if (audio.src.startsWith('blob:')) URL.revokeObjectURL(audio.src);
  M.previewSource = source;
  M.previewAudioBlocked = false;
  if (source) audio.src = source instanceof File ? URL.createObjectURL(source) : source;
  else audio.removeAttribute('src');
  audio.load();
  syncPreviewMusic();
}

function syncPreviewMusic(forceSeek = false) {
  const audio = $('#mBgmAudio');
  if (!M.previewSource) return;
  if (Number.isFinite(audio.duration) && audio.duration > 0) {
    const target = M.t % audio.duration;
    if (forceSeek || Math.abs(audio.currentTime - target) > 0.2) audio.currentTime = target;
  }
  const fadeIn = Math.min(1, M.t / 0.4);
  const fadeOut = Math.max(0, 1 - Math.max(0, M.t - Math.max(0, M.dur - 1.5)) / 1.5);
  audio.volume = fadeIn * fadeOut;
  if (!M.playing || $('#mFrame').hidden || $('#motionView').hidden) {
    audio.pause();
    return;
  }
  if (!audio.paused || M.previewAudioBlocked || audio.error) return;
  const source = M.previewSource;
  audio.play().catch((err) => {
    if (err.name !== 'NotAllowedError' || source !== M.previewSource || !M.playing) return;
    M.previewAudioBlocked = true;
    pauseLivePreview();
    toast('点击预览的播放按钮，即可播放配乐');
  });
}

function updatePreviewButton() {
  const button = $('#mPlay');
  setIcon(button, M.playing ? 'pause' : 'play');
  button.setAttribute('aria-label', M.playing ? '暂停' : '播放');
}

function pauseLivePreview() {
  M.playing = false;
  $('#mBgmAudio').pause();
  post({ cmd: 'pause' });
  updatePreviewButton();
}

export function pauseMotionPlayback() {
  pauseLivePreview();
  $('#mVideo').pause();
  stopLibAudio();
}

function playLivePreview(restart = false) {
  stopLibAudio();
  M.previewAudioBlocked = false;
  M.playing = true;
  if (restart) M.t = 0;
  post({ cmd: restart ? 'restart' : 'play' });
  updatePreviewButton();
  syncPreviewMusic(true);
}

function setPv(mode) {
  M.pv = mode;
  $$('#mPvSeg button').forEach((b) => b.classList.toggle('is-on', b.dataset.v === mode));
  const hasHtml = !!M.job?.html;
  const final = mode === 'final' && M.job?.final;
  $('#mDemo').hidden = hasHtml;
  $('#mFrame').hidden = !hasHtml || final;
  $('#mPlayer').hidden = !hasHtml || final;
  const v = $('#mVideo');
  v.hidden = !final;
  if (final) {
    pauseLivePreview();
    stopLibAudio();
    if (v.dataset.src !== M.job.final.url) {
      v.dataset.src = M.job.final.url;
      v.src = M.job.final.url;
    }
  } else {
    v.pause();
    post({ cmd: M.playing ? 'play' : 'pause' });
  }
  refreshPreviewMusic();
  $('#mPvLabel').textContent = final ? '成品视频' : hasHtml ? '实时预览' : '样式预览';
}

function initPlayer() {
  bindSeg($('#mPvSeg'), (v) => setPv(v));
  window.addEventListener('message', (e) => {
    if (e.source !== $('#mFrame').contentWindow) return;
    const d = e.data || {};
    if (!d.__motion || $('#mFrame').hidden || $('#motionView').hidden) return;
    M.t = d.t;
    M.dur = d.duration;
    M.playing = d.playing && !M.previewAudioBlocked;
    if (d.playing && !M.playing) post({ cmd: 'pause' });
    $('#mTime').textContent = `${d.t.toFixed(1)}s`;
    $('#mDurLabel').textContent = `${d.duration.toFixed(1)}s`;
    if (!M.seeking) {
      const s = $('#mSeek');
      s.value = Math.round((d.t / d.duration) * 1000);
      setRangeFill(s);
    }
    updatePreviewButton();
    syncPreviewMusic();
  });
  $('#mPlay').addEventListener('click', () => M.playing ? pauseLivePreview() : playLivePreview());
  $('#mRestart').addEventListener('click', () => playLivePreview(true));
  $('#mBgmAudio').addEventListener('loadedmetadata', () => syncPreviewMusic(true));
  $('#mBgmAudio').addEventListener('error', () => {
    if (M.previewSource && !$('#motionView').hidden) toast('配乐加载失败，可以换一首再预览', 'err');
  });
  const s = $('#mSeek');
  s.addEventListener('input', () => {
    M.seeking = true;
    setRangeFill(s);
    pauseLivePreview();
    M.t = (s.value / 1000) * (M.dur || 10);
    post({ cmd: 'seek', t: M.t });
    syncPreviewMusic(true);
  });
  s.addEventListener('change', () => (M.seeking = false));
  $('#mFrame').addEventListener('load', () => {
    if (M.size) fitFrame(M.size.w, M.size.h);
  });
  new ResizeObserver(() => M.size && fitFrame(M.size.w, M.size.h)).observe($('#mScreen'));
}

export function motionCurrentId() {
  return M.job?.id || null;
}
