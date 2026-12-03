/**
 * 花字模板（前端预览 + 后端 Puppeteer 合成共用，保证所见即所得）
 *
 * - cover：封面（可选），默认只出现在视频第一帧
 * - body ：正片，除第一帧外全程固定
 * - subtitle：字幕样式（可选）
 *
 * 尺寸单位 u：以 9:16 竖屏宽度的 1% 为基准（横屏时自动按高度折算），
 * 位置 top：画面高度的百分比。
 * 用 *星号* 包住的文字会按模板的高亮样式显示。
 */

const BLACK = '#121212';
const LAO_WANG_TITLE_LINES = [
  { key: 'b1', label: '第 1 行 · 黄色', hint: '话题或观点前半句', max: 10, size: 9.5, fill: '#FADD00', stroke: '#000000', sw: 0.78, weight: 700 },
  { key: 'b2', label: '第 2 行 · 黄色', hint: '同一观点后半句', max: 10, size: 9.5, fill: '#FADD00', stroke: '#000000', sw: 0.78, weight: 700 },
];

export const TEMPLATES = [
  {
    id: 'A',
    name: '暖冬大字',
    tagline: '封面居中双行巨字 · 正片顶部双行标题',
    sample: {
      cover: ['海南康养', '来博鳌过暖冬'],
      body: ['10月份的博鳌旅居', '两个人入住是什么体验?'],
      subtitle: { text: '日常散步遛弯特别舒服', trans: 'Daily walks here feel so relaxing' },
    },
    hl: { fill: '#FF3B4E', stroke: '#FFFFFF' },
    cover: {
      blocks: [
        {
          top: 57.5, anchor: 'center',
          lines: [
            { key: 'c1', label: '第 1 行 · 黄色', hint: '地点 / 主题关键词', max: 6, size: 13.6, fill: '#FFE81F', stroke: BLACK, sw: 0.95, weight: 800 },
            { key: 'c2', label: '第 2 行 · 白色', hint: '核心卖点短句', max: 8, size: 13.6, fill: '#FFFFFF', stroke: BLACK, sw: 0.95, weight: 800 },
          ],
        },
      ],
    },
    body: {
      blocks: [
        {
          top: 8.2, anchor: 'top',
          lines: [
            { key: 'b1', label: '第 1 行 · 白色', hint: '时间 / 场景引子', max: 11, size: 6.4, fill: '#FFFFFF', stroke: BLACK, sw: 0.6, weight: 800 },
            { key: 'b2', label: '第 2 行 · 黄色', hint: '悬念提问句', max: 13, size: 6.6, fill: '#FFE81F', stroke: BLACK, sw: 0.6, weight: 800 },
          ],
        },
      ],
    },
    subtitle: {
      top: 75.4,
      main: { size: 6.0, fill: '#FFFFFF', stroke: BLACK, sw: 0.55, weight: 800 },
      trans: { size: 3.7, fill: '#FFFFFF', stroke: BLACK, sw: 0.4, weight: 700 },
    },
  },
  {
    id: 'B',
    name: '红黄卖点',
    tagline: '红色大标题 + 黄白卖点 · 封面在顶部，正片下移',
    sample: {
      cover: ['海南退休旅居过冬基地', '业主食堂-棋牌麻将-包三餐', '可接送-拎包入住-离海边200米'],
      body: ['海南退休旅居过冬基地', '业主食堂-棋牌麻将-包三餐', '可接送-拎包入住-离海边200米'],
      subtitle: { text: '营养均衡', trans: 'Balanced and nutritious' },
    },
    hl: { fill: '#FFF100', stroke: '#2B1B00' },
    cover: {
      blocks: [
        {
          top: 5.0, anchor: 'top', shadow: true,
          lines: [
            { key: 'c1', label: '主标题 · 红色', hint: '一句话定位 / 主题', max: 11, size: 7.8, fill: '#FF2D55', stroke: '#FFFFFF', sw: 0.62, weight: 900 },
            { key: 'c2', label: '卖点 1 · 黄色', hint: '3 个卖点，用 - 连接', max: 14, size: 5.6, fill: '#FFF100', stroke: '#2B1B00', sw: 0.5, weight: 800 },
            { key: 'c3', label: '卖点 2 · 白色', hint: '3 个卖点，用 - 连接', max: 16, size: 5.6, fill: '#FFFFFF', stroke: '#1A1A1A', sw: 0.5, weight: 800 },
          ],
        },
      ],
    },
    body: {
      blocks: [
        {
          top: 71.2, anchor: 'top', shadow: true,
          lines: [
            { key: 'b1', label: '主标题 · 红色', hint: '一句话定位 / 主题', max: 11, size: 7.8, fill: '#FF2D55', stroke: '#FFFFFF', sw: 0.62, weight: 900 },
            { key: 'b2', label: '卖点 1 · 黄色', hint: '3 个卖点，用 - 连接', max: 14, size: 5.6, fill: '#FFF100', stroke: '#2B1B00', sw: 0.5, weight: 800 },
            { key: 'b3', label: '卖点 2 · 白色', hint: '3 个卖点，用 - 连接', max: 16, size: 5.6, fill: '#FFFFFF', stroke: '#1A1A1A', sw: 0.5, weight: 800 },
          ],
        },
      ],
    },
    subtitle: {
      top: 86.2,
      main: { size: 5.4, fill: '#FFFFFF', stroke: BLACK, sw: 0.5, weight: 800 },
      trans: { size: 3.5, fill: '#FFFFFF', stroke: BLACK, sw: 0.38, weight: 700 },
    },
  },
  {
    id: 'C',
    name: '口播大字报',
    tagline: '发光标签 + 灰条大字封面 · 正片顶部黄字带高亮',
    sample: {
      cover: ['AI视频怎么帮门店获客', '大马餐饮老板都在学', '每天2马币获同城客'],
      body: ['大马餐饮老板都在学', '每天*2马币*获同城客的方法'],
      subtitle: { text: '你们自己拍摄这个效果真的不咋地', trans: 'The effect of your own shooting is really not good.' },
    },
    hl: { fill: '#EE2A3C', stroke: '#FFFFFF' },
    bilingualDefault: true,
    cover: {
      blocks: [
        {
          top: 57.6, anchor: 'center',
          lines: [
            { key: 'c1', label: '发光标签 · 红字', hint: '话题提问 / 钩子', max: 12, size: 7.9, fill: '#F0283C', stroke: '#FFFFFF', sw: 0.7, weight: 900, glow: 'rgba(255,48,72,.85)' },
          ],
        },
        {
          top: 62.6, anchor: 'top', band: 'rgba(92,92,92,.6)',
          lines: [
            { key: 'c2', label: '灰条第 1 行', hint: '人群 / 背书', max: 10, size: 9.2, fill: '#FFFFFF', stroke: 'rgba(16,16,16,.75)', sw: 0.35, weight: 900 },
            { key: 'c3', label: '灰条第 2 行', hint: '利益点（含数字更好）', max: 10, size: 9.2, fill: '#FFFFFF', stroke: 'rgba(16,16,16,.75)', sw: 0.35, weight: 900 },
          ],
        },
      ],
    },
    body: {
      blocks: [
        {
          top: 4.4, anchor: 'top',
          lines: [
            { key: 'b1', label: '第 1 行 · 黄色', hint: '人群 / 背书', max: 11, size: 7.0, fill: '#FFE51A', stroke: BLACK, sw: 0.55, weight: 900 },
            { key: 'b2', label: '第 2 行 · 黄色（可高亮）', hint: '方法 / 利益点，*关键词* 高亮', max: 13, size: 7.1, fill: '#FFE51A', stroke: BLACK, sw: 0.55, weight: 900 },
          ],
        },
      ],
    },
    subtitle: {
      bottom: 15.2,
      main: { size: 5.2, fill: '#FFE51A', stroke: BLACK, sw: 0.54, weight: 800, lh: 1 },
      trans: { size: 4.95, fill: '#FFE51A', stroke: BLACK, sw: 0.44, weight: 700, lh: 1.06 },
    },
  },
  {
    id: 'D',
    name: '金句全屏字',
    tagline: '前 3 秒全屏大字封面 · 顶部银白金句 + 青色大字幕',
    // 封面停留 3 秒；正片标题从第一帧起全程显示（封面期间叠在全屏大字上方）
    coverHold: '3',
    bodyOnCover: true,
    coverNote: '视频前 3 秒全屏显示，4 行连起来读是一段喊话：现象/痛点 → 号召 → 行动 → 承诺；正片标题同时显示在它上方',
    bodyNote: '从第一帧起全程固定在画面顶部、封面期间也显示，两行是一组反差金句',
    sample: {
      cover: ['朋友圈折叠疯了', '请火速转移战场', '需要的进群', '我教你们泥石流日更'],
      body: ['朋友圈已死', '视频号永生'],
      subtitle: { text: '微信朋友圈已死', trans: 'WeChat Moments is dead' },
    },
    hl: { fill: '#FFE51A', stroke: BLACK },
    cover: {
      blocks: [
        {
          top: 50.6, anchor: 'center', lh: 1.45,
          lines: [
            { key: 'c1', label: '全屏第 1 行', hint: '现象 / 痛点', max: 9, size: 9.9, fill: '#FFFFFF', stroke: BLACK, sw: 0.42, weight: 800 },
            { key: 'c2', label: '全屏第 2 行', hint: '号召 / 转折', max: 9, size: 9.9, fill: '#FFFFFF', stroke: BLACK, sw: 0.42, weight: 800 },
            { key: 'c3', label: '全屏第 3 行', hint: '行动指令', max: 9, size: 9.9, fill: '#FFFFFF', stroke: BLACK, sw: 0.42, weight: 800 },
            { key: 'c4', label: '全屏第 4 行', hint: '利益承诺', max: 9, size: 9.9, fill: '#FFFFFF', stroke: BLACK, sw: 0.42, weight: 800 },
          ],
        },
      ],
    },
    body: {
      blocks: [
        {
          top: 3.6, anchor: 'top',
          lines: [
            {
              key: 'b1', label: '主标题 · 银白大字', hint: '反差金句前半句', max: 6, size: 10.8, weight: 900,
              fill: '#F1F1F1', grad: 'linear-gradient(180deg, #FFFFFF 18%, #ECECEC 55%, #B9B9B9 92%)',
              stroke: 'rgba(40,40,40,.45)', sw: 0.18, shadow: [0.35, 0.55, 0.5, 'rgba(0,0,0,.62)'],
            },
            {
              key: 'b2', label: '副标题 · 白字', hint: '反差金句后半句', max: 7, size: 8.1, weight: 500,
              fill: '#FFFFFF', grad: 'linear-gradient(180deg, #FFFFFF 30%, #E4E4E4 90%)',
              stroke: 'rgba(30,30,30,.4)', sw: 0.14, shadow: [0.25, 0.4, 0.4, 'rgba(0,0,0,.6)'],
            },
          ],
        },
      ],
    },
    subtitle: {
      top: 67.2,
      fixedSize: true,
      main: {
        size: 10, weight: 900, skew: -7,
        fill: '#4DE8F5', grad: 'linear-gradient(180deg, #C9FEFF 12%, #6CF0FA 48%, #12C2DE 90%)',
        stroke: '#08202D', sw: 0.78, shadow: [0.2, 0.5, 0.3, 'rgba(0,0,0,.5)'],
      },
      trans: { size: 5, fill: '#FFFFFF', stroke: '#08202D', sw: 0.4, weight: 700 },
    },
  },
  {
    id: 'E',
    name: '老王双语口播',
    tagline: '封面中下部双行黄字 · 正片顶部标题和双语字幕',
    bilingualDefault: true,
    bodyNote: '正片固定在顶部，封面复用这两行标题，两行连起来是一句观点或金句',
    sample: {
      cover: [],
      body: ['当下这个时代做生意', '不要做得低三下四'],
      subtitle: { text: '当下这个利润很微薄的年代', trans: 'In this era of meager profits,' },
    },
    hl: { fill: '#FADD00', stroke: '#000000' },
    coverFromBody: {
      blocks: [{ top: 63.5, anchor: 'center', lh: 1.25, lines: LAO_WANG_TITLE_LINES.map((line) => ({ ...line, size: 10 })) }],
    },
    body: {
      blocks: [
        {
          top: 4.45, anchor: 'top', lh: 1.28,
          lines: LAO_WANG_TITLE_LINES,
        },
      ],
    },
    subtitle: {
      top: 66.3,
      transCenter: 78,
      main: { size: 6.8, fill: '#FFFFFF', stroke: '#000000', sw: 0.6, weight: 500 },
      trans: { size: 6.6, fill: '#FFFFFF', stroke: '#000000', sw: 0.55, weight: 500, lh: 1.08 },
    },
  },
];

/** 封面停留的秒数（'frame' = 只有第一帧） */
export function coverSeconds(hold, fps = 24) {
  return hold === 'frame' || !hold ? 0.9 / (fps || 24) : Number(hold) || 0;
}

export function getTemplate(id) {
  return TEMPLATES.find((t) => t.id === id) || TEMPLATES[0];
}

/** 某个层（cover/body）的所有文字槽位，按顺序展开 */
export function slotsOf(tpl, kind) {
  return tpl[kind]?.blocks.flatMap((b) => b.lines) ?? [];
}

const CJK = /[⺀-鿿豈-﫿＀-￯　-〿\u{20000}-\u{2FFFF}]/u;

/** 估算文字宽度（以 1em 汉字为单位），用于自动缩小字号 */
export function textUnits(s) {
  let u = 0;
  for (const ch of String(s || '').replace(/\*/g, '')) {
    if (CJK.test(ch)) u += 1;
    else if (ch === ' ') u += 0.3;
    else if (/[A-Z0-9MW%]/.test(ch)) u += 0.64;
    else if (/[-.,:;!?'"|/()]/.test(ch)) u += 0.4;
    else u += 0.54;
  }
  return Math.max(u, 1);
}

/** 可见字数（不含高亮星号） */
export function visibleLength(s) {
  return [...String(s || '').replace(/\*/g, '')].length;
}

function esc(s) {
  return String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
}

function markup(s) {
  return esc(s).replace(/\*([^*]+)\*/g, '<span class="hl">$1</span>');
}

function lineHTML(text, st, hl, { maxW = 90, fit = true, wrap = false } = {}) {
  const units = textUnits(text);
  const vars = [
    `--fs:${st.size}`,
    `--units:${units.toFixed(2)}`,
    `--maxw:${maxW}`,
    `--fill:${st.fill}`,
    `--st:${st.stroke}`,
    `--swem:${(st.sw / st.size).toFixed(4)}`,
    `--fw:${st.weight}`,
    `--hlf:${hl.fill}`,
    `--hls:${hl.stroke}`,
  ];
  if (st.lh) vars.push(`--lh:${st.lh}`);
  if (st.glow) vars.push(`--glow:${st.glow}`);
  if (st.grad) vars.push(`--grad:${st.grad}`);
  if (st.skew) vars.push(`--skew:${st.skew}deg`);
  if (st.shadow) {
    const [x, y, b, c] = st.shadow;
    vars.push(`--shx:${x}`, `--shy:${y}`, `--shb:${b}`, `--shc:${c}`);
  }
  const cls = [
    'fz-line',
    fit ? 'fz-fit' : '',
    wrap ? 'fz-wrap' : '',
    st.glow ? 'fz-glow' : st.shadow ? 'fz-shadow' : '',
    st.grad ? 'fz-grad' : '',
    st.skew ? 'fz-skew' : '',
  ]
    .filter(Boolean)
    .join(' ');
  const m = markup(text);
  return `<div class="${cls}" style="${vars.join(';')}"><span class="fz-s" aria-hidden="true">${m}</span><span class="fz-f">${m}</span></div>`;
}

/**
 * 生成某个层的 HTML
 * @param {object} tpl 模板
 * @param {'cover'|'body'} kind
 * @param {string[]} lines 文字（与 slotsOf 顺序一致）
 */
export function renderLayer(tpl, kind, lines = []) {
  const layout = kind === 'cover' ? tpl.coverFromBody || tpl.cover : tpl[kind];
  if (!layout) return '';
  let i = 0;
  return layout.blocks
    .map((b) => {
      const inner = b.lines
        .map((st) => {
          const text = (lines[i++] ?? '').trim();
          return text ? lineHTML(text, st, tpl.hl) : '';
        })
        .join('');
      if (!inner) return '';
      const cls = ['fz-block', b.anchor === 'center' ? 'is-center' : '', b.shadow ? 'has-shadow' : '', b.band ? 'has-band' : '']
        .filter(Boolean)
        .join(' ');
      const style = `top:${b.top}cqh;${b.band ? `--band:${b.band};` : ''}${b.lh ? `--lh:${b.lh};` : ''}`;
      return `<div class="${cls}" style="${style}">${inner}</div>`;
    })
    .join('');
}

/** 生成字幕 HTML */
export function renderSubtitle(tpl, sub, { bilingual = false } = {}) {
  if (!sub || !(sub.text || '').trim()) return '';
  const s = tpl.subtitle;
  const mainLayout = s.fixedSize ? { fit: false, wrap: true, maxW: 92 } : { maxW: 88 };
  const main = lineHTML(sub.text.trim(), s.main, tpl.hl, mainLayout);
  const translation = bilingual ? (sub.trans || '').trim() : '';
  const separate = s.transCenter != null;
  const trans = translation ? lineHTML(translation, s.trans, tpl.hl, { fit: false, wrap: true, maxW: separate ? 88 : 86 }) : '';
  const position = s.bottom == null ? `--sub-top:${s.top}cqh` : `bottom:${s.bottom}cqh`;
  return `<div class="fz-block fz-sub${s.fixedSize ? ' fz-sub-fixed' : ''}" style="${position}">${main}${separate ? '' : trans}</div>` +
    (separate && trans ? `<div class="fz-block fz-sub is-center" style="top:${s.transCenter}cqh">${trans}</div>` : '');
}

/** 给 AI 的模板说明（自动根据模板定义生成，保持一致） */
export function templateSpecForPrompt() {
  return TEMPLATES.map((t) => {
    const fmt = (kind) =>
      slotsOf(t, kind)
        .map((s, idx) => `    ${idx + 1}. ${s.label}：${s.hint}，不超过 ${s.max} 个字`)
        .join('\n');
    const coverNote = t.cover ? (t.coverNote || '只在第一帧出现，要非常抓眼球')
      : t.coverFromBody ? '首帧复用正片标题，这里返回 []' : '留空，返回 []';
    const bodyNote = t.bodyNote || '全程固定在画面上';
    return `模板 ${t.id}「${t.name}」（${t.tagline}）\n  cover 封面（${coverNote}）：\n${fmt('cover')}\n  body 正片标题（${bodyNote}）：\n${fmt('body')}\n  参考示例：cover=${JSON.stringify(t.sample.cover)}，body=${JSON.stringify(t.sample.body)}`;
  }).join('\n\n');
}
