import {
  $, $$, api, toast, icon, hydrateIcons, setIcon, confirmModal, esc, fmtClock, fmtMMSS, fmtEta,
  debounce, ls, setRangeFill, bindSeg, mediaDuration, downloadName, uploadForm,
} from './ui.js';
import { TEMPLATES, getTemplate, slotsOf, renderLayer, renderSubtitle, visibleLength, coverSeconds } from '/shared/templates.js?v=cover-preview';
import { langOf, countUnits, estimateSpeechSeconds, durationFor, normalizeSpeechSpeed, DUR_MAX, SPARE_WARN } from '/shared/speech.js?v=speech-speed';
import { loadLibrary, onLibrary, libItems, libItem, saveToLibrary, deleteFromLibrary, libFile } from './library.js';

const MAX = { images: 9, audios: 3, total: 12 };
const ROLE_OPTS = [['person', '人物 · 主讲'], ['scene', '场景'], ['style', '风格参考']];
const LIB_LABEL = { person: '人物', voice: '声音', scene: '场景' };
const AUDIO_OPTS = [['voice', '参考音色和情绪'], ['dialogue', '直接用对白'], ['bgm', '背景音乐']];
const ACTIVE = new Set(['preparing', 'submitting', 'generating', 'downloading', 'dubbing', 'lipsync', 'analyzing', 'composing', 'cutting']);
const PRE_VIDEO = new Set(['preparing', 'submitting', 'generating', 'downloading']);

let cfg = null;
let onJobChange = () => {};
let onFlowChange = () => {};

const S = {
  assets: [],
  lang: 'zh',
  ratio: '9:16',
  res: '768P',
  autoDur: true,
  speechSpeed: 1,
  h3Audio: false,
  closeUp: true,
  duration: 5,
  promptCustom: false,
  skillsLoaded: false,
  job: null,
  view: 'form',
  overlay: null,
  overlayFrom: '',
  tab: 'cover',
  pv: 'body',
  pollTimer: null,
  tick: null,
  prevStatus: '',
  voices: {},
  // 「口播视频」和「视频加花字」共用这一套进度页 / 编辑器 / 预览
  flow: 'talk', // 'talk' | 'import'
  saved: { talk: null, import: null }, // 切换标签时记住各自打开的任务
  flowTok: 0,
  imp: { file: null, url: '', meta: null, poster: '', templateId: 'A', lang: 'zh', ai: true },
  libTab: 'person',
  saving: new Set(), // 正在存入素材库的素材 id
};

let audioEl = null;
let uid = 0;

/* ================================================================== */
/* 初始化                                                              */
/* ================================================================== */

export function initTalk(config, { onChange, onFlow } = {}) {
  cfg = config;
  onJobChange = onChange || onJobChange;
  onFlowChange = onFlow || onFlowChange;

  // 草稿恢复
  const draft = ls.get('talkDraft', {});
  if (draft.script) $('#script').value = draft.script;
  if (draft.extra) $('#extra').value = draft.extra;
  S.lang = draft.lang || 'zh';
  S.ratio = draft.ratio || '9:16';
  S.res = draft.res || '768P';
  S.style = draft.style || 'walk';
  S.speechSpeed = normalizeSpeechSpeed(draft.speechSpeed);
  S.h3Audio = draft.h3Audio === true;
  S.closeUp = draft.closeUp !== false;

  const setLang = bindSeg($('#langSeg'), (v) => {
    S.lang = v;
    onScript();
  });
  setLang(S.lang, true);
  const setRatio = bindRatio($('#ratioRow'), (v) => {
    S.ratio = v;
    saveDraft();
    refreshPrompt();
    if (!S.job?.video) setScreenRatio(v);
  });
  setRatio(S.ratio);
  const setRes = bindSeg($('#resSeg'), (v) => {
    S.res = v;
    saveDraft();
  });
  setRes(S.res, true);

  $('#script').addEventListener('input', onScript);
  $('#extra').addEventListener('input', () => {
    saveDraft();
    refreshPrompt();
  });

  const speed = $('#speechSpeed');
  speed.value = S.speechSpeed;
  speed.addEventListener('input', () => {
    S.speechSpeed = Number(speed.value);
    onScript();
  });
  const dur = $('#duration');
  dur.addEventListener('input', () => {
    S.autoDur = false;
    $('#autoDur').checked = false;
    S.duration = +dur.value;
    updateDuration();
  });
  $('#autoDur').addEventListener('change', (e) => {
    S.autoDur = e.target.checked;
    onScript();
  });
  const h3Audio = $('#h3Audio');
  const closeUp = $('#closeUp');
  if (h3Audio) {
    h3Audio.checked = S.h3Audio;
    $('#h3AudioHint').hidden = !S.h3Audio;
    h3Audio.addEventListener('change', (e) => {
      S.h3Audio = e.target.checked;
      $('#h3AudioHint').hidden = !S.h3Audio;
      onScript();
    });
  }
  if (closeUp) {
    closeUp.checked = S.closeUp;
    closeUp.addEventListener('change', (e) => {
      S.closeUp = e.target.checked;
      saveDraft();
      refreshPrompt();
    });
  }

  // 上传
  $$('.drop[data-kind]').forEach((drop) => {
    const kind = drop.dataset.kind;
    const input = drop.querySelector('input');
    const role = drop.dataset.role;
    input.addEventListener('change', () => {
      addFiles(kind, [...input.files], role);
      input.value = '';
    });
    drop.addEventListener('dragover', (e) => {
      e.preventDefault();
      drop.classList.add('is-over');
    });
    drop.addEventListener('dragleave', () => drop.classList.remove('is-over'));
    drop.addEventListener('drop', (e) => {
      e.preventDefault();
      drop.classList.remove('is-over');
      addFiles(kind, [...(e.dataTransfer?.files || [])], role);
    });
  });

  // 高级
  $('#advBox').addEventListener('toggle', (e) => {
    if (e.target.open) {
      refreshPrompt(true);
      loadSkills();
    }
  });
  $('#promptBox').addEventListener('input', () => {
    S.promptCustom = true;
    markPromptTag();
  });
  $('#promptReset').addEventListener('click', () => {
    S.promptCustom = false;
    markPromptTag();
    refreshPrompt(true);
  });

  $('#talkSubmit').addEventListener('click', submit);
  initImport();

  // 进度
  $('#progBack').addEventListener('click', () => {
    if (S.job && ACTIVE.has(S.job.status)) toast('任务会在后台继续，可在「我的作品」里随时查看', 'info');
    setView('form');
  });
  $('#progCancel').addEventListener('click', cancelJob);

  // 编辑器
  $('#textTabs').addEventListener('click', (e) => {
    const b = e.target.closest('button[data-tab]');
    if (!b) return;
    S.tab = b.dataset.tab;
    $$('#textTabs button').forEach((x) => x.classList.toggle('is-on', x === b));
    renderSlots();
    setPv(S.tab === 'cover' ? 'cover' : 'body', { skipCover: true });
  });
  const setHoldSeg = bindSeg($('#coverHoldSeg'), (v) => {
    if (!S.overlay) return;
    S.overlay.coverHold = v;
    onCoverHoldChange();
    scheduleSave();
  });
  S.setCoverHold = (v, silent) => {
    setHoldSeg(v, silent);
    if (silent) updateCoverLabels();
  };
  $('#subEnabled').addEventListener('change', (e) => {
    if (!S.overlay) return;
    S.overlay.subtitles.enabled = e.target.checked;
    renderSubs();
    updateOverlay(true);
    scheduleSave();
  });
  $('#subBilingual').addEventListener('change', (e) => {
    if (!S.overlay) return;
    S.overlay.subtitles.bilingual = e.target.checked;
    renderSubs();
    updateOverlay(true);
    scheduleSave();
  });
  $('#addSub').addEventListener('click', addSub);
  $('#reAnalyze').addEventListener('click', reAnalyze);
  $('#composeBtn').addEventListener('click', compose);
  $('#newTalkBtn').addEventListener('click', () => {
    S.job = null;
    stopPolling();
    if (S.flow === 'import') clearImportFile(true);
    setView('form');
    resetPreview();
    onJobChange(null);
  });
  $('#talkStepper').addEventListener('click', (e) => {
    const li = e.target.closest('li.is-done');
    if (li) setView(li.dataset.step);
  });

  // 口播形式
  renderStyles();
  setStyle(S.style);

  // 台词校对
  $('#checkCard').addEventListener('click', onCheckClick);

  initLibraryUI();
  initPlayer();
  onScript();
  setScreenRatio(S.ratio);
  renderAssets();
  loadVoices();
}

/** 各个声音的实测语速 */
async function loadVoices() {
  try {
    const { voices } = await api('/api/voices');
    S.voices = voices || {};
    onScript();
  } catch {}
}

function bindRatio(root, onChange) {
  const set = (v) => {
    root.querySelectorAll('button').forEach((b) => b.classList.toggle('is-on', b.dataset.v === v));
    onChange(v);
  };
  root.addEventListener('click', (e) => {
    const b = e.target.closest('button[data-v]');
    if (b) set(b.dataset.v);
  });
  return set;
}

function saveDraft() {
  ls.set('talkDraft', { script: $('#script').value, extra: $('#extra').value, lang: S.lang, ratio: S.ratio,
    res: S.res, style: S.style, h3Audio: S.h3Audio, closeUp: S.closeUp, speechSpeed: S.speechSpeed });
}

/* ================================================================== */
/* 文案 / 时长                                                  */
/* ================================================================== */

/**
 * 当前用的是哪个声音、有没有实测语速
 * 使用现成对白时，口播时长按已上传音频计算
 */
function dialogueAssets() {
  const dialogue = S.assets.filter((a) => a.mode === 'dialogue');
  if (dialogue.length || !S.h3Audio) return dialogue;
  return S.assets.filter((a) => a.mode === 'voice').slice(0, 1);
}

function voiceInfo() {
  if (S.h3Audio || dialogueAssets().length) return { dialogue: true, key: '' };
  const v = S.assets.find((a) => a.mode === 'voice');
  const key = v ? v.hash || '' : 'default';
  const r = key ? S.voices?.[key]?.[S.lang] : null;
  return { key, custom: !!v, rate: r?.rate || 0, samples: r?.samples || 0 };
}

function speechSeconds(text) {
  const voice = voiceInfo();
  const base = voice.dialogue ? dialogueAssets().reduce((total, a) => total + (a.duration || 0), 0)
    : estimateSpeechSeconds(text, S.lang, voice.rate);
  return base / S.speechSpeed;
}

function onScript() {
  const text = $('#script').value;
  const vi = voiceInfo();
  const sec = speechSeconds(text);
  const word = langOf(S.lang).unit === 'word';
  const n = word ? countUnits(text, S.lang) : [...text.replace(/\s/g, '')].length;
  $('#scriptCount').textContent = `${n} ${word ? '词' : '字'}`;
  const est = $('#scriptEst');
  est.textContent = `${vi.dialogue ? '现成对白' : '预计口播'} ${sec ? sec.toFixed(1) : 0} 秒`;
  if (vi.rate && sec) {
    const who = vi.custom ? '这个声音' : '默认音色';
    est.textContent += `（${who}实测基准 ${vi.rate.toFixed(1)} ${word ? '词' : '字'}/秒）`;
    est.title = `根据最近 ${vi.samples} 条成片的听写结果算出`;
  } else est.title = '';
  const speedText = `${S.speechSpeed.toFixed(1)}×`;
  const speed = $('#speechSpeed');
  $('#speechSpeedVal').value = speedText;
  speed.setAttribute('aria-valuetext', speedText);
  setRangeFill(speed);
  $('#scriptWarn').hidden = sec <= DUR_MAX - 1;
  if (S.autoDur) S.duration = durationFor(sec);
  updateDuration();
  saveDraft();
}

function updateDuration() {
  const r = $('#duration');
  r.value = S.duration;
  setRangeFill(r);
  $('#durVal').textContent = `${S.duration} 秒`;
  const w = $('#durWarn');
  const sec = speechSeconds($('#script').value);
  const spare = S.duration - sec;
  if (!S.autoDur && sec && S.duration < durationFor(sec)) {
    w.hidden = false;
    w.textContent = '所选时长偏短，提交 H3 前会按实际配音加长画面，最多 30 秒';
  } else if (sec && !S.autoDur && spare > SPARE_WARN) {
    w.hidden = false;
    w.textContent = `静音画面预计比配音长 ${spare.toFixed(1)} 秒，对口型前会按配音时长截取画面`;
  } else w.hidden = true;
  refreshPrompt();
}

/* ================================================================== */
/* 口播形式                                                            */
/* ================================================================== */

function styleInfo() {
  return (cfg?.talkStyles || []).find((x) => x.id === S.style) || null;
}
function renderStyles() {
  const row = $('#styleRow');
  const styles = cfg?.talkStyles || [];
  row.innerHTML = styles
    .map((st) => {
      return `<button class="style-card ${st.id === S.style ? 'is-on' : ''}" data-id="${st.id}" type="button">
        <div class="style-media"><video src="${st.preview}" poster="${st.poster}" muted loop playsinline autoplay preload="auto"></video><span class="style-badge">${icon(st.id === 'sit' ? 'chair' : 'walk')}效果示意</span></div>
        <div class="style-info"><span class="style-name"><b></b>${esc(st.name)}</span><span class="style-desc">${esc(st.desc)}</span></div>
      </button>`;
    })
    .join('');
  row.querySelectorAll('.style-card').forEach((b) => b.addEventListener('click', () => setStyle(b.dataset.id)));
}

function setStyle(v) {
  const styles = cfg?.talkStyles || [];
  if (!styles.some((x) => x.id === v)) v = styles[0]?.id || 'walk';
  S.style = v;
  $$('#styleRow .style-card').forEach((b) => b.classList.toggle('is-on', b.dataset.id === v));
  refreshPrompt();
  saveDraft();
}

/* ================================================================== */
/* 素材                                                                */
/* ================================================================== */

function usedCount() {
  return S.assets.filter((a) => a.kind === 'images' || a.kind === 'audios').length;
}

/** lib：从素材库选来的素材，记下 { id, kind }；返回加进来的个数 */
function addFiles(kind, files, role, lib = null) {
  const accept = { images: /^image\//, audios: /^audio\// };
  let added = 0;
  for (const file of files) {
    const okType = accept[kind].test(file.type) || (kind === 'audios' && /\.(m4a|aac|wav|mp3|flac|ogg)$/i.test(file.name));
    if (!okType) {
      toast(`「${file.name}」不是${kind === 'images' ? '图片' : '音频'}文件`, 'err');
      continue;
    }
    const count = S.assets.filter((a) => a.kind === kind).length;
    if (count >= MAX[kind]) {
      toast(kind === 'images' ? '图片最多 9 张' : '声音最多 3 段', 'err');
      break;
    }
    if (usedCount() >= MAX.total) {
      toast('参考素材合计最多 12 个', 'err');
      break;
    }
    const a = {
      id: ++uid,
      kind,
      file,
      url: URL.createObjectURL(file),
      role: kind === 'images' ? role || (S.assets.some((x) => x.kind === 'images' && x.role === 'person') ? 'scene' : 'person') : undefined,
      mode: kind === 'audios' ? 'voice' : undefined,
      duration: 0,
      lib,
    };
    S.assets.push(a);
    added++;
    if (kind !== 'images') {
      mediaDuration(a.url, kind).then(({ duration }) => {
        a.duration = duration;
        onScript();
        renderAssets();
      });
      // 和服务端一样按文件内容认声音，用来查这个声音的实测语速
      hashFile(file).then((h) => {
        a.hash = h;
        onScript();
      });
    }
  }
  if (added) {
    renderAssets();
    renderLib();
    onScript();
  }
  return added;
}

async function hashFile(file) {
  try {
    const buf = await crypto.subtle.digest('SHA-256', await file.arrayBuffer());
    return [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, '0')).join('').slice(0, 16);
  } catch {
    return '';
  }
}

function removeAsset(id) {
  const i = S.assets.findIndex((a) => a.id === id);
  if (i < 0) return;
  URL.revokeObjectURL(S.assets[i].url);
  S.assets.splice(i, 1);
  if (audioEl?.dataset.id === String(id)) stopAudio();
  renderAssets();
  renderLib();
  onScript();
}

/** 图片按顺序对应 H3 的 <Picture n>，音频按顺序交给后期。 */
function ordered() {
  return ['images', 'audios'].flatMap((k) => S.assets.filter((a) => a.kind === k));
}

function assetHTML(a, n) {
  const tag = a.kind === 'images' ? `&lt;Picture ${n}&gt;` : `音频 ${n}`;
  const shortReference = a.mode === 'voice' && a.duration < 2;
  const dur = a.duration ? `<span class="asset-dur ${shortReference ? 'is-warn' : ''}">${a.duration.toFixed(1)}s</span>` : '';
  let media = '';
  let opts = [];
  let val = '';
  if (a.kind === 'images') {
    media = `<div class="asset-media"><img src="${a.url}" alt="" /></div>`;
    opts = ROLE_OPTS;
    val = a.role;
  } else {
    const bars = Array.from({ length: 14 }, (_, i) => `<i style="--h:${28 + Math.round(Math.abs(Math.sin(i * 1.7 + a.id)) * 72)};--i:${i}"></i>`).join('');
    media = `<div class="asset-media is-audio"><div class="wave">${bars}</div>${dur}<button class="asset-play" data-play="${a.id}" aria-label="播放">${icon('play')}</button></div>`;
    opts = AUDIO_OPTS;
    val = a.mode;
  }
  const select = `<select class="asset-role" data-id="${a.id}">${opts.map(([v, t]) => `<option value="${v}" ${v === val ? 'selected' : ''}>${t}</option>`).join('')}</select>`;
  return `<div class="asset" data-id="${a.id}">
    ${media}
    <span class="asset-tag">${tag}</span>
    <button class="asset-x" data-x="${a.id}" aria-label="移除">${icon('x')}</button>
    <div class="asset-meta"><span class="asset-name" title="${esc(a.file.name)}">${esc(a.file.name)}</span>${select}${saveBtnHTML(a)}</div>
  </div>`;
}

/* ---------------- 素材库（人物 / 声音 / 场景） ---------------- */

function initLibraryUI() {
  bindSeg($('#talkLibSeg'), (v) => {
    S.libTab = v;
    renderLib();
  });
  $('#talkLibList').addEventListener('click', onLibClick);
  onLibrary(() => {
    renderLib();
    renderAssets();
  });
  renderLib();
  loadLibrary().catch(() => {});
}

/** 这个素材存进素材库算哪一类；风格参考图、背景音乐不进素材库 */
function libKindOf(a) {
  if (a.kind === 'images') return a.role === 'person' || a.role === 'scene' ? a.role : '';
  return a.mode === 'bgm' ? '' : 'voice';
}
const isSaved = (a) => !!a.lib && a.lib.kind === libKindOf(a) && !!libItem(a.lib.id);

function saveBtnHTML(a) {
  const k = libKindOf(a);
  if (!k) return '';
  if (isSaved(a)) return `<button class="lib-save is-saved" type="button" aria-disabled="true">${icon('check')}<span>已在素材库</span></button>`;
  if (S.saving.has(a.id)) return `<button class="lib-save" type="button" aria-disabled="true">${icon('loader')}<span>保存中…</span></button>`;
  return `<button class="lib-save" type="button" data-save="${a.id}">${icon('bookmark')}<span>存入素材库</span></button>`;
}

async function saveAsset(id) {
  const a = S.assets.find((x) => x.id === id);
  const kind = a && libKindOf(a);
  if (!kind || isSaved(a) || S.saving.has(id)) return;
  S.saving.add(id);
  renderAssets();
  try {
    const { item, existed } = await saveToLibrary(kind, a.file);
    a.lib = { id: item.id, kind };
    toast(existed ? `素材库里已经有这个${LIB_LABEL[kind]}了` : `已存入素材库 · ${LIB_LABEL[kind]}，下次可直接选用`, 'ok');
  } catch (e) {
    toast(e.message, 'err');
  } finally {
    S.saving.delete(id);
    renderAssets();
    renderLib();
  }
}

function renderLib() {
  for (const b of $$('#talkLibSeg button[data-v]')) {
    const n = libItems(b.dataset.v).length;
    b.querySelector('em').textContent = n ? ` ${n}` : '';
  }
  const kind = S.libTab;
  const list = libItems(kind);
  const box = $('#talkLibList');
  if (!list.length) {
    box.innerHTML = `<p class="lib-empty">还没有保存的${LIB_LABEL[kind]}。上传后点素材下方的「存入素材库」，下次直接选用。</p>`;
    return;
  }
  const inUse = new Set(S.assets.filter((a) => a.lib).map((a) => a.lib.id));
  const playing = audioEl?.dataset.lib;
  box.innerHTML = list
    .map((it) => {
      const on = inUse.has(it.id);
      const media =
        kind === 'voice'
          ? `<span class="tlib-media is-audio">${icon('mic')}</span>`
          : `<span class="tlib-media"><img src="${it.url}" alt="" loading="lazy" /></span>`;
      const play =
        kind === 'voice'
          ? `<button class="tlib-play" data-act="play" type="button" aria-label="试听">${icon(playing === it.id ? 'pause' : 'play')}</button>`
          : '';
      return `<div class="tlib-item ${on ? 'is-on' : ''}" data-id="${it.id}">
        <button class="tlib-pick" data-act="pick" type="button" title="${on ? '已加入本次素材，再点一下移除' : '加入本次素材'}">
          ${media}<span class="tlib-check">${icon('check')}</span>
          <span class="tlib-name">${esc(it.name)}</span>
        </button>
        ${play}
        <button class="tlib-x" data-act="del" type="button" aria-label="从素材库删除">${icon('x')}</button>
      </div>`;
    })
    .join('');
}

async function onLibClick(e) {
  const b = e.target.closest('button[data-act]');
  if (!b) return;
  const it = libItem(b.closest('.tlib-item')?.dataset.id);
  if (!it) return;
  const act = b.dataset.act;
  if (act === 'play') return toggleLibPlay(it);
  if (act === 'del') {
    if (!(await confirmModal('从素材库删除', `删除${LIB_LABEL[it.kind]}「${it.name}」？已经加入本次的素材不受影响。`, '删除'))) return;
    if (audioEl?.dataset.lib === it.id) stopAudio();
    try {
      await deleteFromLibrary(it.id);
      toast('已从素材库删除', 'ok');
    } catch (err) {
      toast(err.message, 'err');
    }
    return;
  }
  // 已经加入本次素材：再点一下移除
  const used = S.assets.find((a) => a.lib?.id === it.id);
  if (used) return removeAsset(used.id);
  try {
    const file = await libFile(it);
    if (it.kind === 'voice') addFiles('audios', [file], undefined, { id: it.id, kind: it.kind });
    else addFiles('images', [file], it.kind, { id: it.id, kind: it.kind });
  } catch (err) {
    toast(err.message, 'err');
  }
}

function toggleLibPlay(it) {
  if (audioEl?.dataset.lib === it.id) return stopAudio();
  stopAudio();
  audioEl = new Audio(it.url);
  audioEl.dataset.lib = it.id;
  audioEl.onended = stopAudio;
  audioEl.play().catch(() => stopAudio());
  renderLib();
}

function bindAssetEvents(list) {
  list.querySelectorAll('[data-save]').forEach((b) =>
    b.addEventListener('click', (e) => {
      e.preventDefault();
      saveAsset(+b.dataset.save);
    })
  );
  list.querySelectorAll('[data-x]').forEach((b) =>
    b.addEventListener('click', (e) => {
      e.preventDefault();
      removeAsset(+b.dataset.x);
    })
  );
  list.querySelectorAll('select.asset-role').forEach((sel) =>
    sel.addEventListener('change', () => {
      const a = S.assets.find((x) => x.id === +sel.dataset.id);
      if (!a) return;
      if (a.kind === 'images') {
        a.role = sel.value;
        refreshPrompt();
      } else {
        a.mode = sel.value;
        onScript();
      }
      renderAssets(); // 用途变了，「存入素材库」存到哪一类也跟着变
    })
  );
  list.querySelectorAll('[data-play]').forEach((b) =>
    b.addEventListener('click', (e) => {
      e.preventDefault();
      togglePlay(+b.dataset.play);
    })
  );
}

function renderAssets() {
  const pick = (k) => S.assets.filter((a) => a.kind === k);
  const main = [...pick('images').map((a, i) => assetHTML(a, i + 1)), ...pick('audios').map((a, i) => assetHTML(a, i + 1))];
  const list = $('#assetList');
  list.hidden = !main.length;
  list.innerHTML = main.join('');
  bindAssetEvents(list);

  const total = usedCount();
  const pc = $('#assetCount');
  pc.textContent = `${total} / 12`;
  pc.classList.toggle('is-full', total >= 12);
  $$('.drop[data-kind]').forEach((d) => {
    const k = d.dataset.kind;
    d.classList.toggle('is-full', pick(k).length >= MAX[k] || total >= MAX.total);
  });
}

function stopAudio() {
  if (!audioEl) return;
  const fromLib = audioEl.dataset.lib;
  audioEl.pause();
  $$('.asset.is-playing').forEach((x) => {
    x.classList.remove('is-playing');
    setIcon(x.querySelector('.asset-play'), 'play');
  });
  audioEl = null;
  if (fromLib) renderLib();
}

function togglePlay(id) {
  const a = S.assets.find((x) => x.id === id);
  const card = $(`.asset[data-id="${id}"]`);
  if (!a || !card) return;
  if (audioEl && audioEl.dataset.id === String(id)) return stopAudio();
  stopAudio();
  audioEl = new Audio(a.url);
  audioEl.dataset.id = String(id);
  audioEl.play();
  audioEl.onended = stopAudio;
  card.classList.add('is-playing');
  setIcon(card.querySelector('.asset-play'), 'pause');
}

/* ================================================================== */
/* 提示词 / Skill                                                       */
/* ================================================================== */

function formMeta() {
  const o = ordered();
  return {
    script: $('#script').value.trim(),
    language: S.lang,
    extra: $('#extra').value.trim(),
    ratio: S.ratio,
    imageRoles: JSON.stringify(o.filter((a) => a.kind === 'images').map((a) => a.role)),
    audioModes: JSON.stringify(o.filter((a) => a.kind === 'audios').map((a) => a.mode)),
    style: S.style,
    duration: S.duration,
    speechSpeed: S.speechSpeed,
    autoDuration: String(S.autoDur),
    h3Audio: String(S.h3Audio),
    closeUp: String(S.closeUp),
  };
}

const refreshPrompt = debounce(async (force) => {
  if (S.promptCustom) return;
  if (!$('#advBox').open && !force) return;
  try {
    const { prompt } = await api('/api/talk/prompt', { method: 'POST', json: formMeta() });
    if (!S.promptCustom) $('#promptBox').value = prompt;
  } catch {}
}, 350);

function markPromptTag() {
  const tag = $('#promptTag');
  tag.textContent = S.promptCustom ? '已自定义' : '自动生成';
  tag.classList.toggle('is-custom', S.promptCustom);
  $('#promptReset').hidden = !S.promptCustom;
}

async function loadSkills() {
  if (S.skillsLoaded) return;
  S.skillsLoaded = true;
  const sel = $('#skillSel');
  try {
    const { items } = await api('/api/skills');
    sel.innerHTML =
      '<option value="">不使用</option>' +
      items.map((s) => `<option value="${esc(s.id)}">${s.official ? '官方 · ' : ''}${esc(s.name)}</option>`).join('');
  } catch (e) {
    sel.innerHTML = '<option value="">不使用（Skill 列表加载失败）</option>';
    S.skillsLoaded = false;
  }
}

/* ================================================================== */
/* 提交                                                                */
/* ================================================================== */

async function submit() {
  const meta = formMeta();
  const used = ordered();
  const dialogue = dialogueAssets().length > 0;
  const voice = used.find((a) => a.mode === 'voice');
  if (S.h3Audio && !dialogue) {
    toast('请上传一段录好的对白，供 H3 对口型', 'err');
    return;
  }
  if (!meta.script && !dialogue) {
    toast('请填写口播文案，或上传音频并选择「直接用对白」', 'err');
    $('#script').focus();
    return;
  }
  if (!dialogue && !voice && !cfg?.defaultDubbingVoice) {
    toast('请先上传一段参考音色', 'err');
    return;
  }
  if (!dialogue && voice?.duration > 0 && voice.duration < 2) {
    toast(`参考音色「${voice.file.name}」至少需要 2 秒`, 'err');
    return;
  }
  if (!used.some((a) => a.kind === 'images' && a.role === 'person')) toast('未上传人物照片，将由 AI 生成主讲人形象', 'info');
  const btn = $('#talkSubmit');
  btn.disabled = true;
  btn.classList.add('is-busy');
  setIcon(btn, 'loader');
  try {
    const fd = new FormData();
    for (const [k, v] of Object.entries(meta)) fd.append(k, v);
    fd.append('resolution', S.res);
    fd.append('skillId', $('#skillSel').value);
    fd.append('watermark', String($('#watermark').checked));
    if (S.promptCustom) fd.append('promptOverride', $('#promptBox').value);
    for (const a of ordered()) fd.append(a.kind, a.file, a.file.name);
    const { job } = await api('/api/talk', { method: 'POST', body: fd });
    toast('任务已创建，正在处理素材', 'ok');
    loadJob(job);
  } catch (e) {
    toast(e.message, 'err', 6000);
  } finally {
    btn.disabled = false;
    btn.classList.remove('is-busy');
    setIcon(btn, 'sparkles');
  }
}

/* ================================================================== */
/* 视频加花字：上传已有视频，套花字模板                                  */
/* ================================================================== */

const VIDEO_EXT = /\.(mp4|mov|m4v|webm|mkv|avi|3gp|flv|wmv|mpe?g|ts|mts)$/i;
const IMPORT_MAX_BYTES = 500 * 1024 * 1024;
const importMaxSec = () => cfg?.importMaxSeconds || 120;
const fmtLen = (sec) => (sec % 60 ? `${sec} 秒` : `${sec / 60} 分钟`);
const fmtSize = (b) => `${(b / 1048576).toFixed(b >= 100 * 1048576 ? 0 : 1)} MB`;

const FLOW_TEXT = {
  talk: null, // 初始化时从页面读取
  import: {
    eyebrow: 'Gemini 读视频 · 一键套花字',
    title: '上传做好的视频，一键加上花字',
    lede: '手机拍的、剪辑好的成片都可以。AI 看完视频写好封面大字、标题和字幕，挑一套模板，导出带花字的 MP4。',
    steps: ['上传', '处理', '花字'],
    emptyT: '你的视频会出现在这里',
    emptyD: '选好视频后，可以直接预览每套花字的效果',
    emptyIcon: 'captions',
  },
};

function initImport() {
  FLOW_TEXT.talk = {
    eyebrow: $('#talkEyebrow').textContent,
    title: $('#talkTitle').textContent,
    lede: $('#talkLede').textContent,
    steps: $$('#talkStepper li').map((li) => li.lastChild.nodeValue),
    emptyT: $('#talkEmptyT').textContent,
    emptyD: $('#talkEmptyD').textContent,
    emptyIcon: 'mic',
  };
  const prefs = ls.get('importPrefs', {});
  const hasAI = !!cfg?.keys?.fal;
  S.imp.templateId = getTemplate(prefs.templateId).id;
  S.imp.lang = prefs.lang || 'zh';
  S.imp.ai = hasAI && prefs.ai !== false;

  $('#impLimit').textContent = `MP4 / MOV 等常见格式 · 最长 ${fmtLen(importMaxSec())} · 不超过 500 MB`;
  const drop = $('#impDrop');
  for (const input of [$('#impInput'), $('#impReplace')]) {
    input.addEventListener('change', () => {
      const f = input.files?.[0];
      input.value = '';
      if (f) pickImportFile(f);
    });
  }
  drop.addEventListener('dragover', (e) => {
    e.preventDefault();
    drop.classList.add('is-over');
  });
  drop.addEventListener('dragleave', () => drop.classList.remove('is-over'));
  drop.addEventListener('drop', (e) => {
    e.preventDefault();
    drop.classList.remove('is-over');
    const f = e.dataTransfer?.files?.[0];
    if (f) pickImportFile(f);
  });
  $('#impRemove').addEventListener('click', () => clearImportFile());

  bindSeg($('#impLangSeg'), (v) => {
    S.imp.lang = v;
    saveImportPrefs();
    onImportScript();
  })(S.imp.lang, true);
  const ai = $('#impAI');
  ai.checked = S.imp.ai;
  ai.disabled = !hasAI;
  ai.addEventListener('change', () => {
    S.imp.ai = ai.checked;
    saveImportPrefs();
    renderImportAIHint();
  });
  $('#impScript').addEventListener('input', onImportScript);
  $('#impSubmit').addEventListener('click', submitImport);
  renderImportAIHint();
  renderImportFile();
  renderImportTemplates();
}

function saveImportPrefs() {
  ls.set('importPrefs', { templateId: S.imp.templateId, lang: S.imp.lang, ai: S.imp.ai });
}

function onImportScript() {
  const text = $('#impScript').value;
  const word = langOf(S.imp.lang).unit === 'word';
  const n = word ? countUnits(text, S.imp.lang) : [...text.replace(/\s/g, '')].length;
  $('#impCount').textContent = `${n} ${word ? '词' : '字'}`;
}

function renderImportAIHint() {
  const h = $('#impAIHint');
  const hasAI = !!cfg?.keys?.fal;
  if (!hasAI) h.textContent = '.env 里没有配置 FAL_KEY，AI 暂时用不了：花字需要手动填写；填了下面的文案，会按字数把字幕铺满全片';
  else if (S.imp.ai) h.textContent = 'Gemini 会看画面、听台词；视频里没人说话，也会根据画面写花字';
  else h.textContent = '不用 AI：花字手动填写；填了下面的文案，会按字数把字幕铺满全片，再微调时间';
  h.classList.toggle('is-warn', !hasAI);
}

async function pickImportFile(file) {
  if (!/^video\//.test(file.type) && !VIDEO_EXT.test(file.name)) return toast(`「${file.name}」不是视频文件`, 'err');
  if (file.size > IMPORT_MAX_BYTES) return toast(`这个视频有 ${fmtSize(file.size)}，超过 500 MB 上限`, 'err', 6000);
  clearImportFile(true);
  const url = URL.createObjectURL(file);
  Object.assign(S.imp, { file, url, meta: null, poster: '' });
  S.pv = 'body';
  renderImportFile();
  updatePreviewChrome();

  const meta = await mediaDuration(url, 'video');
  if (S.imp.url !== url) return;
  S.imp.meta = meta;
  const max = importMaxSec();
  if (meta.duration > max + 0.5) toast(`这个视频有 ${fmtClock(meta.duration)}，超过 ${fmtLen(max)} 上限，请先剪短`, 'err', 6000);
  renderImportFile();
  updatePreviewChrome();

  const poster = await grabFrame(url, meta.duration);
  if (S.imp.url !== url) return;
  S.imp.poster = poster;
  renderImportFile();
  renderImportTemplates();
}

/** silent：只清状态，不刷新界面（马上会换成别的视频或别的视图） */
function clearImportFile(silent) {
  if (S.imp.url) {
    if ($('#talkVideo').dataset.src === S.imp.url) clearVideoSrc();
    URL.revokeObjectURL(S.imp.url);
  }
  Object.assign(S.imp, { file: null, url: '', meta: null, poster: '' });
  if (silent) return;
  renderImportFile();
  renderImportTemplates();
  updatePreviewChrome();
}

function renderImportFile() {
  const { file, meta, poster } = S.imp;
  $('#impDrop').hidden = !!file;
  $('#impFile').hidden = !file;
  if (!file) return;
  const name = $('#impName');
  name.textContent = file.name;
  name.title = file.name;
  const bits = [];
  if (meta?.duration > 0) bits.push(fmtClock(meta.duration));
  if (meta?.width) bits.push(`${meta.width}×${meta.height}`);
  bits.push(fmtSize(file.size));
  let note = '';
  if (meta?.duration > importMaxSec() + 0.5) note = `<b class="vfile-warn">超过 ${fmtLen(importMaxSec())} 上限</b>`;
  else if (meta && !(meta.duration > 0)) note = '<b class="vfile-note">浏览器预览不了这个格式，上传后会自动转码</b>';
  $('#impMeta').innerHTML = bits.map((b) => `<span>${esc(b)}</span>`).join('') + note;
  const th = $('#impThumb');
  th.style.backgroundImage = poster ? `url('${poster}')` : '';
  th.classList.toggle('has-img', !!poster);
}

function renderImportTemplates() {
  const grid = $('#impTplGrid');
  grid.innerHTML = TEMPLATES.map((t) =>
    tplCardHTML(t, { cover: t.sample.cover, body: t.sample.body, bg: S.imp.poster, on: t.id === S.imp.templateId })
  ).join('');
  grid.querySelectorAll('.tpl').forEach((b) =>
    b.addEventListener('click', () => {
      S.imp.templateId = b.dataset.id;
      saveImportPrefs();
      grid.querySelectorAll('.tpl').forEach((x) => x.classList.toggle('is-on', x === b));
      if (S.imp.file) setPv(hasCoverPreview(getTemplate(S.imp.templateId)) ? 'cover' : 'body');
    })
  );
}

/** 截一帧做模板缩略图背景 */
function grabFrame(url, duration) {
  return new Promise((resolve) => {
    const v = document.createElement('video');
    v.muted = true;
    v.playsInline = true;
    v.preload = 'auto';
    let done = false;
    const finish = (r) => {
      if (done) return;
      done = true;
      v.removeAttribute('src');
      v.load();
      resolve(r);
    };
    v.onloadeddata = () => (v.currentTime = Math.min(0.5, (duration > 0 ? duration : 2) * 0.1));
    v.onseeked = () => {
      try {
        const w = 360;
        const h = Math.round((v.videoHeight / v.videoWidth) * w) || 640;
        const c = document.createElement('canvas');
        c.width = w;
        c.height = h;
        c.getContext('2d').drawImage(v, 0, 0, w, h);
        finish(c.toDataURL('image/jpeg', 0.8));
      } catch {
        finish('');
      }
    };
    v.onerror = () => finish('');
    setTimeout(() => finish(''), 8000);
    v.src = url;
  });
}

async function submitImport() {
  const { file, meta } = S.imp;
  if (!file) {
    toast('请先选择一个视频', 'err');
    return;
  }
  const max = importMaxSec();
  if (meta?.duration > max + 0.5) {
    toast(`视频超过 ${fmtLen(max)}，请先剪短再上传`, 'err');
    return;
  }
  const btn = $('#impSubmit');
  const label = btn.querySelector('span');
  btn.disabled = true;
  btn.classList.add('is-busy');
  setIcon(btn, 'loader');
  label.textContent = '正在上传 0%';
  try {
    const fd = new FormData();
    fd.append('script', $('#impScript').value.trim());
    fd.append('language', S.imp.lang);
    fd.append('templateId', S.imp.templateId);
    fd.append('analyze', String(S.imp.ai));
    fd.append('video', file, file.name);
    const { job } = await uploadForm('/api/talk/import', fd, (p) => {
      label.textContent = p < 1 ? `正在上传 ${Math.floor(p * 100)}%` : '上传完成，正在导入…';
    });
    toast(S.imp.ai ? '上传完成，AI 马上开始看视频' : '上传完成，正在导入视频', 'ok');
    loadJob(job);
  } catch (e) {
    toast(e.message, 'err', 6000);
  } finally {
    btn.disabled = false;
    btn.classList.remove('is-busy');
    setIcon(btn, 'sparkles');
    label.textContent = '开始加花字';
  }
}

/** 切换「口播视频」/「视频加花字」标签：两边共用编辑器，各自记住打开的任务 */
export function setTalkFlow(flow) {
  flow = flow === 'import' ? 'import' : 'talk';
  if (flow === S.flow) return;
  if (saveTimer) saveOverlay();
  S.saved[S.flow] = S.job?.id || null;
  S.flow = flow;
  const tok = ++S.flowTok;
  stopPolling();
  clearInterval(S.tick);
  Object.assign(S, { job: null, overlay: null, prevStatus: '', overlayFrom: '', pv: 'body' });
  applyFlowChrome();
  setView('form');
  resetPreview();
  const id = S.saved[flow];
  if (id) {
    api(`/api/jobs/${id}`)
      .then(({ job }) => tok === S.flowTok && !S.job && loadJob(job))
      .catch(() => {});
  }
}

function applyFlowChrome() {
  const t = FLOW_TEXT[S.flow];
  $('#talkView').dataset.flow = S.flow;
  $('#talkEyebrow').textContent = t.eyebrow;
  $('#talkTitle').textContent = t.title;
  $('#talkLede').textContent = t.lede;
  $$('#talkStepper li').forEach((li, i) => (li.lastChild.nodeValue = t.steps[i]));
  $('#talkEmptyT').textContent = t.emptyT;
  $('#talkEmptyD').textContent = t.emptyD;
  setIcon($('#talkEmpty .empty-ic'), t.emptyIcon);
}

/* ================================================================== */
/* 任务状态                                                            */
/* ================================================================== */

export async function openTalkJob(id) {
  try {
    const { job } = await api(`/api/jobs/${id}`);
    loadJob(job);
  } catch (e) {
    toast(e.message, 'err');
  }
}

function loadJob(job) {
  if (saveTimer) saveOverlay(); // 先存好上一个任务还没保存的花字
  const flow = job.imported ? 'import' : 'talk';
  if (flow !== S.flow) {
    // 从作品列表等地方打开了另一个标签的任务：直接切过去
    S.saved[S.flow] = S.job?.id || null;
    S.flow = flow;
    S.flowTok++;
    stopPolling();
    applyFlowChrome();
    onFlowChange(flow);
  }
  S.overlayFrom = '';
  S.prevStatus = '';
  S.tab = 'cover';
  S.pv = 'cover';
  $$('#textTabs button').forEach((x) => x.classList.toggle('is-on', x.dataset.tab === 'cover'));
  applyJob(job);
  if (job.video && getTemplate(S.overlay?.templateId).coverFromBody) setPv('cover');
  onJobChange(job);
}

function startPolling() {
  if (S.pollTimer) return;
  S.pollTimer = setInterval(async () => {
    if (!S.job) return stopPolling();
    try {
      const { job } = await api(`/api/jobs/${S.job.id}`);
      if (S.job && job.id === S.job.id) applyJob(job);
    } catch {}
  }, 2500);
}
function stopPolling() {
  clearInterval(S.pollTimer);
  S.pollTimer = null;
}

function applyJob(job) {
  const prev = S.prevStatus;
  const finalAt = S.job?.final?.at;
  S.job = job;
  S.prevStatus = job.status;

  // 花字：首次载入、导入 / AI 识别 / 剪辑完成后采用服务端版本（剪辑会换算字幕时间；不用 AI 的导入会在服务端铺好字幕）
  const fromKey = `${job.id}:${job.status === 'analyzing' ? 'a' : 'r'}`;
  const serverDone = ['downloading', 'analyzing', 'cutting'].includes(prev) && prev !== job.status;
  if (job.overlay && (S.overlayFrom.split(':')[0] !== job.id || serverDone)) {
    S.overlay = structuredClone(job.overlay);
  }
  S.overlayFrom = fromKey;

  if (ACTIVE.has(job.status)) startPolling();
  else stopPolling();

  const hasVideo = !!job.video;
  const view = hasVideo ? 'editor' : 'progress';
  if (S.view !== 'form' || !prev) setView(view);
  else refreshStepper();

  renderProgress();
  if (hasVideo) renderEditor(prev);
  updatePreviewChrome();

  if (prev && prev !== job.status) {
    if (job.status === 'failed') toast(job.error || '任务失败', 'err', 7000);
    if (prev === 'composing' && job.status === 'done') {
      toast('合成完成，可以下载了', 'ok');
      setPv('final');
    }
    if (prev === 'analyzing' && !job.analysisError) {
      const ex = job.check?.extras || [];
      const auto = ex.filter((e) => (job.edit?.cutIds || []).includes(e.id));
      const left = ex.length - auto.length;
      let msg = 'Gemini 已写好花字和字幕';
      if (auto.length) msg += '，结尾多出的话已自动剪掉';
      if (left) msg += `；有 ${left} 处文案以外的话，请在「台词校对」里处理`;
      toast(msg, left ? 'info' : 'ok', left ? 6500 : 3500);
      loadVoices(); // 这条成片可能刚校准了声音的语速
    }
    if (prev === 'composing' && job.composeError) toast(job.composeError, 'err', 7000);
    if (prev === 'cutting') {
      if (job.editError) toast(job.editError, 'err', 7000);
      else toast('剪好了，字幕时间已同步调整', 'ok');
    }
  }
  if (prev && (prev !== job.status || finalAt !== job.final?.at)) onJobChange(job, { keepRoute: true });
}

function setView(v) {
  S.view = v;
  $$('#talkView .stage').forEach((s) => (s.hidden = s.dataset.stage !== v || (!!s.dataset.flow && s.dataset.flow !== S.flow)));
  $('#talkView').dataset.view = v;
  refreshStepper();
  updatePreviewChrome();
  if (v === 'form') window.scrollTo({ top: 0, behavior: 'smooth' });
}

function refreshStepper() {
  const j = S.job;
  const can = { form: true, progress: !!j, editor: !!j?.video };
  const order = ['form', 'progress', 'editor'];
  const cur = order.indexOf(S.view);
  $$('#talkStepper li').forEach((li, i) => {
    li.classList.toggle('is-active', li.dataset.step === S.view);
    li.classList.toggle('is-done', li.dataset.step !== S.view && can[li.dataset.step] && (i < cur || (i > cur && j)));
  });
}

const STAGES = [
  { k: 'prep', t: '处理素材', d: '压缩图片、准备参考音色' },
  { k: 'submit', t: '提交任务', d: '发送到 MiniMax H3' },
  { k: 'moderating', t: '内容审核', d: '平台安全审核' },
  { k: 'queued', t: '排队等待', d: '等待算力' },
  { k: 'running', t: '生成静音画面', d: '提示词优化 → 生成 → 上传' },
  { k: 'download', t: '下载视频', d: '保存到本地' },
  { k: 'lipsync', t: '对口型', d: '用配音校准人物口型' },
  { k: 'analyze', t: 'AI 识别花字', d: 'Gemini 看完视频，写封面、标题与字幕' },
];
const DUBBING_STAGE = { k: 'dubbing', t: '准备配音', d: '按文案合成，或使用上传的对白' };
const VOICE_FIRST_STAGES = STAGES.toSpliced(1, 0, DUBBING_STAGE);
const DUB_AFTER_VIDEO_STAGES = STAGES.toSpliced(STAGES.findIndex((s) => s.k === 'lipsync'), 0, DUBBING_STAGE);
const H3_AUDIO_STAGES = VOICE_FIRST_STAGES.map((s) => ({
  dubbing: { ...s, t: '测量对白', d: '读取上传录音的实际时长' },
  running: { ...s, t: 'H3 生成画面并对口型', d: '按上传对白生成唇部动作' },
  lipsync: { ...s, t: '封装上传对白', d: '将对白和 H3 画面合成' },
}[s.k] || s));
const IMPORT_STAGES = [
  { k: 'download', t: '导入视频', d: '转码并保存' },
  { k: 'analyze', t: 'AI 识别花字', d: 'Gemini 看完视频，写封面、标题与字幕' },
];

function stageIndex(job, stages) {
  const map = { preparing: 'prep', submitting: 'submit', downloading: 'download', dubbing: 'dubbing', lipsync: 'lipsync', analyzing: 'analyze' };
  let k = map[job.status];
  if (job.status === 'generating') {
    const h = job.h3?.status;
    k = h === 'queued' ? 'queued' : h === 'running' ? 'running' : 'moderating';
  }
  if (['ready', 'done', 'composing', 'cutting'].includes(job.status)) return stages.length;
  if (!k) {
    // 失败 / 取消：停在最后到达的阶段
    if (job.video) return stages.length - 1;
    if (job.dubStage) return stages.findIndex((s) => s.k === job.dubStage);
    if (job.taskId) return stages.findIndex((s) => s.k === (job.h3?.status === 'running' ? 'running' : job.h3?.status === 'queued' ? 'queued' : 'moderating'));
    return stages.findIndex((s) => s.k === (job.prompt ? 'submit' : 'prep'));
  }
  return stages.findIndex((s) => s.k === k);
}

function renderProgress() {
  const j = S.job;
  if (!j) return;
  const stages = j.imported ? (j.input?.useAI === false ? IMPORT_STAGES.slice(0, 1) : IMPORT_STAGES)
    : j.input?.h3Audio ? H3_AUDIO_STAGES : j.input?.speechFirst ? VOICE_FIRST_STAGES
    : j.input?.postDub ? DUB_AFTER_VIDEO_STAGES : STAGES.filter((s) => s.k !== 'lipsync');
  const cur = stageIndex(j, stages);
  const failed = j.status === 'failed' || j.status === 'cancelled';
  $('#timeline').innerHTML = stages
    .map((s, i) => {
      let cls = '';
      let ic = 'clock';
      let sub = s.d;
      if (i < cur) {
        cls = 'is-done';
        ic = 'check';
      } else if (i === cur && failed) {
        cls = 'is-fail';
        ic = 'x';
        sub = j.status === 'cancelled' ? '已取消' : '失败';
      } else if (i === cur) {
        cls = 'is-active';
        ic = 'loader';
        if (s.k === 'running' || s.k === 'queued') {
          const eta = fmtEta(j.h3?.eta);
          if (eta) sub = `预计还需 ${eta}`;
        }
      }
      return `<li class="${cls}"><span class="tl-dot">${icon(ic)}</span><div class="tl-body"><span class="tl-title">${s.t}</span><span class="tl-sub">${esc(sub)}</span></div></li>`;
    })
    .join('');

  const titles = {
    preparing: ['正在处理素材', '压缩图片并准备参考音色'],
    submitting: ['正在提交任务', '把素材和提示词发送给 MiniMax H3'],
    generating: ['正在生成视频', j.input?.speechDuration
      ? `${j.input.speechDuration.toFixed(1)} 秒配音，正在生成 ${j.input.duration} 秒画面`
      : j.input?.postDub ? 'MiniMax H3 正在生成静音画面' : 'MiniMax H3 正在生成口播视频'],
    downloading: [j.imported ? '正在导入视频' : '正在下载视频', '马上就好'],
    dubbing: j.input?.h3Audio ? ['正在测量对白', '按录音的实际时长生成画面']
      : ['正在准备配音', j.input?.speechFirst && !j.taskId ? '配音完成后按实际时长生成画面' : '配音完成后会自动对口型'],
    lipsync: j.input?.h3Audio ? ['正在封装上传对白', '将原录音和 H3 画面合成'] : ['正在对口型', '正在让人物口型匹配配音'],
    analyzing: ['AI 正在识别花字', 'Gemini 正在观看视频'],
    failed: j.imported ? ['处理失败', '可以返回重新上传'] : ['生成失败', '可以返回修改后重新提交'],
    cancelled: ['任务已取消', '可以返回修改后重新提交'],
  };
  const [t, d] = titles[j.status] || ['已完成', '视频已就绪'];
  $('#progTitle').textContent = t;
  $('#progSub').textContent = d;
  $('#progMsg').textContent = failed ? '' : j.message || '';
  const err = $('#progError');
  err.hidden = !failed;
  if (failed) err.innerHTML = `<strong>${j.status === 'cancelled' ? '已取消' : '出错了'}</strong>${esc(j.error || j.message || '')}`;
  const w = $('#progWarns');
  w.hidden = !j.warnings?.length;
  w.innerHTML = (j.warnings || []).map((x) => `<li>${esc(x)}</li>`).join('');
  $('#progPromptBox').hidden = !j.prompt;
  $('#progPrompt').textContent = j.prompt || '';
  $('#progCancel').hidden = !(j.status === 'generating' && ['scheduled', 'moderating', 'queued'].includes(j.h3?.status));
  const no = $('.progress-card .card-no');
  no.classList.toggle('live-dot', ACTIVE.has(j.status));
  no.innerHTML = ACTIVE.has(j.status) ? '' : icon(failed ? 'alert' : 'check');
  no.style.color = failed ? 'var(--coral)' : '';

  clearInterval(S.tick);
  const tick = () => ($('#progElapsed').textContent = fmtMMSS(((ACTIVE.has(j.status) ? Date.now() : j.updatedAt) - j.createdAt) / 1000));
  tick();
  if (ACTIVE.has(j.status)) S.tick = setInterval(tick, 1000);
}

async function cancelJob() {
  if (!S.job) return;
  const ok = await confirmModal('取消这个任务？', '只有排队和审核阶段可以取消。', '取消任务');
  if (!ok) return;
  try {
    const { job } = await api(`/api/jobs/${S.job.id}/cancel`, { method: 'POST' });
    applyJob(job);
    toast('已提交取消', 'ok');
  } catch (e) {
    toast(e.message, 'err');
  }
}

/* ================================================================== */
/* 花字编辑器                                                          */
/* ================================================================== */

function texts(tplId = S.overlay?.templateId) {
  if (!S.overlay) return { cover: [], body: [] };
  const all = (S.overlay.texts ||= {});
  const t = (all[tplId] ||= { cover: [], body: [] });
  t.cover ||= [];
  t.body ||= [];
  return t;
}

/** 预览里封面停留的秒数（仅首帧时按 0 处理，正片从头显示） */
function coverEndSec() {
  const local = isLocalPv();
  const tpl = getTemplate(local ? S.imp.templateId : S.overlay?.templateId);
  if (!tpl.cover) return 0;
  const h = local ? tpl.coverHold : S.overlay?.coverHold;
  return !h || h === 'frame' ? 0 : coverSeconds(h);
}

function coverLabel() {
  const h = getTemplate(S.overlay?.templateId).cover ? S.overlay?.coverHold : 'frame';
  return !h || h === 'frame' ? '封面 · 第一帧' : `封面 · 前 ${h} 秒`;
}

function updateCoverLabels() {
  const b = $('#textTabs button[data-tab="cover"]');
  if (b) b.textContent = coverLabel();
  if (S.job?.video && S.view !== 'form' && S.pv === 'cover') $('#pvLabel').textContent = coverLabel();
}

function onCoverHoldChange() {
  updateCoverLabels();
  renderSubs();
  updateOverlay(true);
}

/** 封面层 HTML：bodyOnCover 的模板在封面期间也显示正片标题 */
function coverHTML(tpl, tx) {
  return (tpl.bodyOnCover ? renderLayer(tpl, 'body', tx.body) : '') + renderLayer(tpl, 'cover', tx.cover);
}

function hasCoverPreview(tpl) {
  return !!(tpl.cover || tpl.coverFromBody);
}

function bodyHTML(tpl, lines, sub, bilingual) {
  return renderLayer(tpl, 'body', lines) + renderSubtitle(tpl, sub, { bilingual });
}

function renderEditor(prevStatus) {
  const j = S.job;
  if (!S.overlay) return;
  const analyzing = j.status === 'analyzing';
  const n = $('#analyzeNotice');
  if (analyzing) {
    n.hidden = false;
    n.className = 'notice';
    n.innerHTML = `${icon('loader')} Gemini 正在观看视频，提炼封面大字、标题与字幕…`;
    hydrateIcons(n);
  } else if (j.analysisError) {
    n.hidden = false;
    n.className = 'notice is-error';
    n.textContent = j.analysisError;
  } else if (j.composeError) {
    n.hidden = false;
    n.className = 'notice is-error';
    n.textContent = j.composeError;
  } else n.hidden = true;

  renderCheck();

  const noAI = j.input?.useAI === false && !S.overlay.summary;
  $('#aiSummary').textContent = S.overlay.summary
    ? `AI 理解：${S.overlay.summary}`
    : noAI
      ? '手动填写，或点右边按钮让 Gemini 看完视频来写'
      : 'Gemini 读完视频后自动生成，可随意修改';
  const rb = $('#reAnalyze');
  rb.lastChild.nodeValue = noAI ? 'AI 识别' : 'AI 重新识别';
  rb.disabled = analyzing || ['composing', 'cutting'].includes(j.status);

  const needFull = prevStatus !== j.status || !$('#tplGrid').children.length;
  if (needFull) {
    renderTemplates();
    renderSlots();
    renderSubs();
    S.setCoverHold(S.overlay.coverHold, true);
    $('#subEnabled').checked = !!S.overlay.subtitles.enabled;
    $('#subBilingual').checked = !!S.overlay.subtitles.bilingual;
  }

  const cb = $('#composeBtn');
  const composing = j.status === 'composing';
  cb.disabled = composing || analyzing || j.status === 'cutting';
  cb.classList.toggle('is-busy', composing);
  setIcon(cb, composing ? 'loader' : 'film');
  cb.querySelector('span').textContent = composing ? j.message || '正在合成…' : j.final ? '重新合成' : '合成带花字的视频';
  const dl = $('#downloadBtn');
  dl.hidden = !j.final;
  if (j.final) {
    dl.href = j.final.url;
    dl.download = downloadName(j.imported ? '帧作_花字' : '帧作_口播');
  }
  updateOverlay(true);
}

/** 模板卡片：左封面、右正片 */
function tplCardHTML(t, { cover, body, bg, on, firstSub = t.sample.subtitle, bilingual = t.bilingualDefault }) {
  const style = bg ? `style="background-image:url('${bg}')"` : '';
  const showCover = hasCoverPreview(t);
  const coverFrame = showCover
    ? `<div class="tpl-frame" ${style} data-k="${t.coverHold ? `封面 ${t.coverHold}s` : '封面'}"><div class="fz-stage"><div class="fz-layer">${t.coverFromBody ? bodyHTML(t, body, firstSub, bilingual) : coverHTML(t, { cover, body })}</div></div></div>`
    : '';
  return `<button class="tpl ${on ? 'is-on' : ''}" data-id="${t.id}" type="button">
      <div class="tpl-mini">
        ${coverFrame}
        <div class="tpl-frame${showCover ? '' : ' is-single'}" ${style} data-k="正片"><div class="fz-stage"><div class="fz-layer">${bodyHTML(t, body, t.sample.subtitle, t.bilingualDefault)}</div></div></div>
      </div>
      <div class="tpl-info"><span class="tpl-name"><b></b>${t.name}</span><span class="tpl-desc">${t.tagline}</span></div>
    </button>`;
}

function renderTemplates() {
  const firstSub = currentSub(0);
  const { bilingual } = S.overlay.subtitles;
  $('#tplGrid').innerHTML = TEMPLATES.map((t) => {
    const tx = texts(t.id);
    const cover = tx.cover.some((s) => s.trim()) ? tx.cover : t.sample.cover;
    const body = tx.body.some((s) => s.trim()) ? tx.body : t.sample.body;
    return tplCardHTML(t, { cover, body, bg: S.job?.video?.thumb, on: S.overlay.templateId === t.id, firstSub, bilingual });
  }).join('');
  $$('#tplGrid .tpl').forEach((b) =>
    b.addEventListener('click', () => {
      if (S.overlay.templateId === b.dataset.id) return;
      const prevDefault = getTemplate(S.overlay.templateId).coverHold || 'frame';
      S.overlay.templateId = b.dataset.id;
      const tpl = getTemplate(b.dataset.id);
      const nextDefault = tpl.coverHold || 'frame';
      if (S.overlay.coverHold === prevDefault && nextDefault !== prevDefault) {
        S.overlay.coverHold = nextDefault;
        S.setCoverHold(nextDefault, true);
      }
      if (S.overlay.templateId === 'E') {
        S.overlay.subtitles.bilingual = true;
        $('#subBilingual').checked = true;
      }
      $$('#tplGrid .tpl').forEach((x) => x.classList.toggle('is-on', x === b));
      renderSlots();
      renderSubs();
      if (tpl.coverFromBody) setPv('cover');
      else updatePreviewChrome();
      scheduleSave();
    })
  );
}

const refreshTplMinis = debounce(() => {
  if (S.job?.video && S.overlay && S.view === 'editor') renderTemplates();
}, 400);

function renderSlots() {
  const tpl = getTemplate(S.overlay.templateId);
  $('#textTabs').hidden = !tpl.cover;
  $('#coverHoldField').hidden = !tpl.cover;
  if (!tpl.cover && S.tab !== 'body') {
    S.tab = 'body';
    $$('#textTabs button').forEach((b) => b.classList.toggle('is-on', b.dataset.tab === S.tab));
  }
  const kind = S.tab;
  const slots = slotsOf(tpl, kind);
  const vals = texts()[kind];
  const analyzing = S.job?.status === 'analyzing';
  $('#slotList').innerHTML = slots
    .map((s, i) => {
      const v = vals[i] || '';
      const len = visibleLength(v);
      const sample = tpl.sample[kind]?.[i] || s.hint;
      return `<div class="slot">
        <span class="slot-label"><i class="slot-sw" style="--sw-fill:${s.fill};--sw-stroke:${s.stroke}"></i>${esc(s.label)}</span>
        <div class="slot-input">
          <input class="input" data-i="${i}" value="${esc(v)}" placeholder="${esc(sample)}" ${analyzing ? 'disabled' : ''} />
          <span class="slot-cnt ${len > s.max ? 'is-over' : ''}">${len}/${s.max}</span>
        </div>
      </div>`;
    })
    .join('');
  $$('#slotList input').forEach((inp) =>
    inp.addEventListener('input', () => {
      const i = +inp.dataset.i;
      const t = texts();
      t[kind][i] = inp.value;
      const s = slots[i];
      const len = visibleLength(inp.value);
      const cnt = inp.nextElementSibling;
      cnt.textContent = `${len}/${s.max}`;
      cnt.classList.toggle('is-over', len > s.max);
      if (S.pv !== kind && S.pv !== 'final' && !(tpl.coverFromBody && S.pv === 'cover')) setPv(kind, { skipCover: true });
      updateOverlay(true);
      scheduleSave();
    })
  );
}

function renderSubs() {
  const subs = S.overlay.subtitles;
  const list = $('#subList');
  const bi = !!subs.bilingual;
  const dis = !subs.enabled;
  list.style.opacity = dis ? 0.45 : 1;
  if (!subs.items.length) {
    list.innerHTML = `<div class="subs-empty">${S.job?.status === 'analyzing' ? 'AI 正在听写字幕…' : '还没有字幕，可以手动添加'}</div>`;
    return;
  }
  const cEnd = coverEndSec();
  list.innerHTML = subs.items
    .map(
      (s, i) => `<div class="sub ${cEnd && s.end <= cEnd ? 'is-covered' : ''}" data-i="${i}" ${cEnd && s.end <= cEnd ? 'title="封面期间不显示这条字幕"' : ''}>
      <button class="sub-idx" data-seek="${i}" title="跳到这一句">${String(i + 1).padStart(2, '0')}</button>
      <div class="sub-time">
        <input data-k="start" value="${s.start.toFixed(1)}" inputmode="decimal" aria-label="开始秒" />
        <span>→</span>
        <input data-k="end" value="${s.end.toFixed(1)}" inputmode="decimal" aria-label="结束秒" />
      </div>
      <div class="sub-texts">
        <input class="input" data-k="text" value="${esc(s.text)}" placeholder="字幕" />
        ${bi ? `<input class="input trans" data-k="trans" value="${esc(s.trans || '')}" placeholder="翻译" />` : ''}
      </div>
      <button class="icon-btn sm" data-del="${i}" aria-label="删除">${icon('x')}</button>
    </div>`
    )
    .join('');
  list.querySelectorAll('.sub input').forEach((inp) => {
    const i = +inp.closest('.sub').dataset.i;
    const k = inp.dataset.k;
    inp.addEventListener(k === 'start' || k === 'end' ? 'change' : 'input', () => {
      const s = subs.items[i];
      if (k === 'start' || k === 'end') {
        const v = parseFloat(inp.value);
        if (Number.isFinite(v)) s[k] = Math.max(0, +v.toFixed(2));
        inp.value = s[k].toFixed(1);
      } else s[k] = inp.value;
      updateOverlay(true);
      scheduleSave();
    });
    inp.addEventListener('focus', () => seekTo(subs.items[i].start + 0.05, false));
  });
  list.querySelectorAll('[data-seek]').forEach((b) => b.addEventListener('click', () => seekTo(subs.items[+b.dataset.seek].start + 0.05, true)));
  list.querySelectorAll('[data-del]').forEach((b) =>
    b.addEventListener('click', () => {
      subs.items.splice(+b.dataset.del, 1);
      renderSubs();
      updateOverlay(true);
      scheduleSave();
    })
  );
}

function addSub() {
  if (!S.overlay) return;
  const items = S.overlay.subtitles.items;
  const dur = S.job?.video?.duration || 10;
  const v = $('#talkVideo');
  let start = items.length ? items[items.length - 1].end : 0;
  if (S.pv === 'body' && v.currentTime > 0.1) start = v.currentTime;
  start = Math.min(start, Math.max(0, dur - 0.5));
  items.push({ start: +start.toFixed(1), end: +Math.min(dur, start + 2).toFixed(1), text: '', trans: '' });
  items.sort((a, b) => a.start - b.start);
  renderSubs();
  scheduleSave();
  const idx = items.findIndex((x) => x.start === +start.toFixed(1));
  $(`#subList .sub[data-i="${idx}"] input[data-k="text"]`)?.focus();
}

let saveTimer = null;
function scheduleSave() {
  refreshTplMinis();
  clearTimeout(saveTimer);
  saveTimer = setTimeout(saveOverlay, 700);
}
/** 立即保存（剪辑前先存，免得还没保存的改动被服务端换算后的字幕覆盖） */
async function saveOverlay() {
  clearTimeout(saveTimer);
  saveTimer = null;
  if (!S.job || !S.overlay) return;
  try {
    await api(`/api/jobs/${S.job.id}/overlay`, { method: 'PUT', json: S.overlay });
  } catch {}
}

async function reAnalyze() {
  if (!S.job) return;
  const ok = await confirmModal('让 AI 重新识别？', '会重新观看视频，覆盖当前所有花字和字幕，并重新校对台词（手动剪掉的片段会恢复）。', '重新识别');
  if (!ok) return;
  try {
    const { job } = await api(`/api/jobs/${S.job.id}/analyze`, { method: 'POST' });
    applyJob(job);
  } catch (e) {
    toast(e.message, 'err');
  }
}

async function compose() {
  if (!S.job || !S.overlay) return;
  const t = texts();
  if (![...t.cover, ...t.body].some((s) => s.trim()) && !(S.overlay.subtitles.enabled && S.overlay.subtitles.items.length)) {
    toast('还没有任何花字内容', 'err');
    return;
  }
  try {
    const { job } = await api(`/api/jobs/${S.job.id}/compose`, { method: 'POST', json: S.overlay });
    applyJob(job);
  } catch (e) {
    toast(e.message, 'err');
  }
}

/* ================================================================== */
/* 台词校对                                                            */
/* ================================================================== */

const WHERE = { head: '开头', middle: '中间', tail: '结尾' };
const fmtS = (x) => `${(+x).toFixed(1)}s`;

/** 原片时间 → 剪后（当前预览视频）的时间 */
function toCutTime(t) {
  const keeps = S.job?.edit?.keeps;
  if (!keeps?.length) return t;
  let off = 0;
  for (const [a, b] of keeps) {
    if (t < a) return off;
    if (t <= b) return off + (t - a);
    off += b - a;
  }
  return off;
}

function renderCheck() {
  const card = $('#checkCard');
  const j = S.job;
  const c = j?.check;
  if (!c || !j.video) {
    card.hidden = true;
    return;
  }
  card.hidden = false;
  const cutIds = new Set(j.edit?.cutIds || []);
  const busy = ['analyzing', 'composing', 'cutting'].includes(j.status);
  const extras = c.extras || [];

  let state = 'ok';
  let msg = '';
  if (c.status === 'failed') {
    state = 'warn';
    msg = '这次没能听写成功，字幕时间是按字数估的，请对着视频检查一下（可以点「AI 重新识别」再试）';
  } else if (c.status === 'mismatch') {
    state = 'warn';
    msg = '听写结果和文案差别很大（可能是模型改了词，或听写不准），字幕先按实际听到的内容生成，请人工检查';
  } else {
    const pending = extras.filter((e) => !cutIds.has(e.id));
    const done = extras.length - pending.length;
    if (!extras.length) msg = '台词和文案一致，没有多说的话';
    else if (!pending.length) msg = `文案以外的 ${done} 处话都已剪掉`;
    else {
      state = 'bad';
      msg = `有 ${pending.length} 处文案以外的话${done ? `，另外 ${done} 处已剪掉` : ''}`;
    }
    if (c.missRuns) msg += `；有 ${c.missRuns} 处可能没说出来（灰色划线）`;
  }
  if (j.status === 'cutting') {
    state = 'busy';
    msg = '正在剪辑视频…';
  }
  const ic = { ok: 'check', bad: 'alert', warn: 'info', busy: 'loader' }[state];
  const status = `<div class="ck-status is-${state}">${icon(ic)}<span>${esc(msg)}</span></div>`;
  const err = j.editError ? `<div class="notice is-error">${esc(j.editError)}</div>` : '';

  const diff = (c.diff || [])
    .map((d) => {
      if (d.k === 'extra') {
        const cut = cutIds.has(d.id);
        return `<button class="ck-extra ${cut ? 'is-cut' : ''}" data-seek-extra="${esc(d.id)}" title="${cut ? '已剪掉' : '文案里没有，点击跳到这里'}">${esc(d.text)}</button>`;
      }
      if (d.k === 'miss') return `<s class="ck-miss" title="没听到这几个字">${esc(d.text)}</s>`;
      if (d.k === 'alt') return `<span class="ck-alt" title="听起来像：${esc(d.heard || '')}">${esc(d.text)}</span>`;
      return esc(d.text);
    })
    .join('');

  const list = extras
    .map((e) => {
      const cut = cutIds.has(e.id);
      const label = cut ? (e.where === 'tail' && !j.input?.postDub ? '已自动剪掉' : '已剪掉') : '';
      const btn = cut
        ? `<button class="btn btn-ghost btn-sm" data-uncut="${esc(e.id)}" ${busy ? 'disabled' : ''}>${icon('rotate')}恢复</button>`
        : `<button class="btn btn-danger-ghost btn-sm" data-cut="${esc(e.id)}" ${busy ? 'disabled' : ''}>${icon('scissors')}剪掉</button>`;
      return `<li class="ck-item ${cut ? 'is-cut' : ''}">
        <span class="ck-where is-${e.where}">${WHERE[e.where] || ''}</span>
        <button class="ck-text" data-seek-extra="${esc(e.id)}" title="跳到这里">「${esc(e.text)}」</button>
        <span class="ck-time">${fmtS(e.start)}–${fmtS(e.end)}${label ? ` · ${label}` : ''}</span>
        ${btn}
      </li>`;
    })
    .join('');

  card.querySelector('.ck-body').innerHTML = `${err}${status}
    ${diff ? `<div class="ck-diff">${diff}</div>` : ''}
    ${list ? `<ul class="ck-list">${list}</ul>` : ''}
    <p class="hint">${j.input?.postDub ? '先试听配音核对标记，确认后可以手动剪辑或调整字幕。' : '字幕一律用文案原文，只借用听写出来的时间点。剪掉中间的话会形成跳剪，结尾多出的话会自动剪掉。'}</p>`;
}

function onCheckClick(e) {
  const j = S.job;
  if (!j?.check) return;
  const find = (id) => (j.check.extras || []).find((x) => x.id === id);
  const seek = e.target.closest('[data-seek-extra]');
  if (seek) {
    const ex = find(seek.dataset.seekExtra);
    if (ex) seekTo(Math.max(0, toCutTime(ex.start) - 0.4), true);
    return;
  }
  const cutBtn = e.target.closest('[data-cut]');
  const uncutBtn = e.target.closest('[data-uncut]');
  if (!cutBtn && !uncutBtn) return;
  const ids = new Set(j.edit?.cutIds || []);
  if (cutBtn) ids.add(cutBtn.dataset.cut);
  else ids.delete(uncutBtn.dataset.uncut);
  applyCuts([...ids]);
}

async function applyCuts(ids) {
  if (!S.job) return;
  try {
    $('#talkVideo').pause();
    await saveOverlay();
    const { job } = await api(`/api/jobs/${S.job.id}/cuts`, { method: 'POST', json: { ids } });
    applyJob(job);
  } catch (e) {
    toast(e.message, 'err');
  }
}

/* ================================================================== */
/* 预览                                                                */
/* ================================================================== */

function setScreenRatio(r) {
  const [w, h] = r === 'adaptive' ? [9, 16] : r.split(':').map(Number);
  const sc = $('#talkScreen');
  sc.style.setProperty('--ar', `${w}/${h}`);
  sc.classList.toggle('is-landscape', w > h);
}

function clearVideoSrc() {
  const v = $('#talkVideo');
  v.pause();
  v.removeAttribute('poster');
  v.removeAttribute('src');
  v.load();
  delete v.dataset.src;
}

function resetPreview() {
  clearVideoSrc();
  $('#talkStage').innerHTML = '';
  S.lastOverlay = '';
  setScreenRatio(S.ratio);
  updatePreviewChrome();
}

/** 视频加花字 · 上传页：预览本地视频，叠加所选模板的示例花字 */
function isLocalPv() {
  return S.flow === 'import' && S.view === 'form' && !!S.imp.file;
}

function updateLocalPreview() {
  const has = !!S.imp.file;
  $('#talkBusy').hidden = true;
  $('#talkEmpty').hidden = has;
  $('#pvSeg').hidden = !has;
  $('#talkPlayer').hidden = !has;
  $('#pvSeg button[data-v="final"]').hidden = true;
  if (S.pv === 'final') S.pv = 'body';
  if (has) {
    const m = S.imp.meta;
    if (m?.width) setScreenRatioDims(m.width, m.height);
    else setScreenRatio('9:16');
    const v = $('#talkVideo');
    if (v.dataset.src !== S.imp.url) {
      v.removeAttribute('poster');
      v.dataset.src = S.imp.url;
      v.src = S.imp.url;
    }
    $$('#pvSeg button').forEach((b) => b.classList.toggle('is-on', b.dataset.v === S.pv));
    $('#pvLabel').textContent = `效果示意 · ${getTemplate(S.imp.templateId).name}`;
  } else {
    if ($('#talkVideo').dataset.src) clearVideoSrc();
    setScreenRatio('9:16');
    $('#pvLabel').textContent = '实时预览';
  }
  updateOverlay(true);
}

function updatePreviewChrome() {
  const importForm = S.flow === 'import' && S.view === 'form';
  const tpl = getTemplate(importForm ? S.imp.templateId : S.overlay?.templateId);
  const showCover = hasCoverPreview(tpl);
  $('#pvSeg button[data-v="cover"]').hidden = !showCover;
  if (!showCover && S.pv === 'cover') S.pv = 'body';
  if (importForm) return updateLocalPreview();
  const j = S.job;
  const showJob = j && S.view !== 'form';
  const hasVideo = showJob && !!j.video;
  $('#talkEmpty').hidden = !!showJob;
  const busy = showJob && !hasVideo && ACTIVE.has(j.status);
  $('#talkBusy').hidden = !busy;
  $('#talkBusy').classList.toggle('is-fail', !!(showJob && !hasVideo && !busy));
  if (busy) {
    const t = { preparing: '正在处理素材', submitting: '正在提交任务', generating: '视频生成中', downloading: j.imported ? '正在导入视频' : '正在下载视频', dubbing: '正在准备配音', lipsync: '正在对口型' };
    $('#busyText').textContent = t[j.status] || '处理中';
    const eta = fmtEta(j.h3?.eta);
    $('#busySub').textContent = j.status === 'generating' ? (eta ? `预计还需 ${eta}` : j.message || '通常需要 2~6 分钟') : '请稍候';
  }
  if (showJob && !hasVideo && !busy) {
    $('#talkBusy').hidden = false;
    $('#busyText').textContent = j.status === 'cancelled' ? '任务已取消' : j.imported ? '处理失败' : '生成失败';
    $('#busySub').textContent = j.imported ? '返回后可重新上传' : '返回修改后可重新提交';
  }
  $('#pvSeg').hidden = !hasVideo;
  $('#talkPlayer').hidden = !hasVideo;
  $('#pvSeg button[data-v="final"]').hidden = !j?.final;
  if (hasVideo) {
    setScreenRatioDims(j.video.width, j.video.height);
    const v = $('#talkVideo');
    const final = S.pv === 'final' ? j.final : null;
    const want = final?.url || j.video.url;
    const poster = final?.thumb || '';
    if ((v.getAttribute('poster') || '') !== poster) v.poster = poster;
    if (v.dataset.src !== want) {
      v.dataset.src = want;
      v.src = want;
      v.currentTime = 0;
    }
    if (S.pv === 'final' && !j.final) S.pv = 'body';
    $$('#pvSeg button').forEach((b) => b.classList.toggle('is-on', b.dataset.v === S.pv));
    $('#pvLabel').textContent = S.pv === 'final' ? '成品视频' : S.pv === 'cover' ? coverLabel() : '正片 · 实时预览';
  } else {
    // 没有可看的视频（表单页、生成中）：停掉播放，免得在遮罩后面继续出声
    if ($('#talkVideo').dataset.src) clearVideoSrc();
    $('#pvLabel').textContent = '实时预览';
  }
  updateOverlay(true);
}

function setScreenRatioDims(w, h) {
  if (!w || !h) return;
  const sc = $('#talkScreen');
  sc.style.setProperty('--ar', `${w}/${h}`);
  sc.classList.toggle('is-landscape', w > h);
}

/** skipCover：用户主动切到正片时，跳过封面停留时段，直接看到正片画面 */
function setPv(mode, { skipCover = false } = {}) {
  if (mode === 'final' && !S.job?.final) return;
  S.pv = mode;
  const v = $('#talkVideo');
  if (mode === 'cover') {
    v.pause();
  }
  updatePreviewChrome();
  if (mode === 'cover') {
    v.currentTime = 0;
  }
  const cEnd = coverEndSec();
  if (mode === 'body' && skipCover && cEnd && v.currentTime < cEnd) {
    const d = v.duration || S.job?.video?.duration || 0;
    if (d > cEnd + 0.1) v.currentTime = cEnd + 0.05;
  }
}

function currentSub(t) {
  const subs = S.overlay?.subtitles;
  if (!subs?.enabled) return null;
  return subs.items.find((s) => t >= s.start && t < s.end) || null;
}

function updateOverlay(force) {
  const stage = $('#talkStage');
  const local = isLocalPv();
  if (!local && (!S.job?.video || !S.overlay || S.view === 'form' || S.pv === 'final')) {
    if (stage.innerHTML) stage.innerHTML = '';
    S.lastOverlay = '';
    return;
  }
  const tpl = getTemplate(local ? S.imp.templateId : S.overlay.templateId);
  const tx = local ? tpl.sample : texts();
  const v = $('#talkVideo');
  let html;
  if ((S.pv === 'cover' && !tpl.coverFromBody) || v.currentTime < coverEndSec()) {
    // 封面期间：和成片一致，只显示封面层（字幕不显示）
    html = coverHTML(tpl, tx);
  } else if (local) {
    html = bodyHTML(tpl, tx.body, tpl.sample.subtitle, tpl.bilingualDefault);
  } else {
    const sub = currentSub(S.pv === 'cover' ? 0 : v.currentTime);
    html = bodyHTML(tpl, tx.body, sub, S.overlay.subtitles.bilingual);
    // 字幕列表高亮
    const idx = sub ? S.overlay.subtitles.items.indexOf(sub) : -1;
    if (idx !== S.curSub) {
      S.curSub = idx;
      $$('#subList .sub').forEach((el) => el.classList.toggle('is-current', +el.dataset.i === idx));
    }
  }
  if (force || html !== S.lastOverlay) {
    S.lastOverlay = html;
    stage.innerHTML = `<div class="fz-layer">${html}</div>`;
  }
}

function seekTo(t, play) {
  if (!S.job?.video) return;
  if (S.pv !== 'body') setPv('body');
  const v = $('#talkVideo');
  v.currentTime = t;
  if (play) v.play();
  updateOverlay();
}

function initPlayer() {
  const v = $('#talkVideo');
  const seek = $('#pvSeek');
  const playBtn = $('#pvPlay');
  bindSeg($('#pvSeg'), (m) => setPv(m, { skipCover: true }));

  const sync = () => {
    const d = v.duration || S.job?.video?.duration || 0;
    $('#pvTime').textContent = fmtClock(v.currentTime);
    $('#pvDur').textContent = fmtClock(d);
    if (!S.seeking) {
      seek.value = d ? Math.round((v.currentTime / d) * 1000) : 0;
      setRangeFill(seek);
    }
  };
  const loop = () => {
    if (!v.paused) {
      updateOverlay();
      sync();
      requestAnimationFrame(loop);
    }
  };
  v.addEventListener('play', () => {
    if (S.pv === 'cover') setPv('body');
    setIcon(playBtn, 'pause');
    requestAnimationFrame(loop);
  });
  v.addEventListener('pause', () => {
    setIcon(playBtn, 'play');
    sync();
    updateOverlay();
  });
  v.addEventListener('loadedmetadata', sync);
  v.addEventListener('timeupdate', () => v.paused && (sync(), updateOverlay()));
  v.addEventListener('seeked', () => {
    sync();
    updateOverlay();
  });
  playBtn.addEventListener('click', () => (v.paused ? v.play() : v.pause()));
  seek.addEventListener('input', () => {
    S.seeking = true;
    const d = v.duration || 0;
    v.currentTime = (seek.value / 1000) * d;
    if (S.pv === 'cover') setPv('body');
    setRangeFill(seek);
  });
  seek.addEventListener('change', () => (S.seeking = false));
  $('#pvMute').addEventListener('click', () => {
    v.muted = !v.muted;
    setIcon($('#pvMute'), v.muted ? 'volume-x' : 'volume');
  });
  $('#talkScreen').addEventListener('click', (e) => {
    if (v.dataset.src && !e.target.closest('button')) v.paused ? v.play().catch(() => {}) : v.pause();
  });
}

export function talkCurrentId() {
  return S.job?.id || null;
}
