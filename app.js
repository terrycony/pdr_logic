(function () {
  const _memStore = {};
  function safeGet(key, fallback) {
    try {
      const val = window.localStorage.getItem(key);
      return val !== null ? val : fallback;
    } catch (e) {
      return Object.prototype.hasOwnProperty.call(_memStore, key) ? _memStore[key] : fallback;
    }
  }
  function safeSet(key, val) {
    try {
      window.localStorage.setItem(key, val);
    } catch (e) {
      _memStore[key] = String(val);
    }
  }

  let CATEGORIES = ['Усі теми'];
  let PRINCIPLES = [];
  let QUESTIONS = [];
  let SIGNS = [];

  const state = {
    loading: true,
    loadError: '',
    tab: 'adaptive', // 'adaptive' | 'base' | 'signs' | 'exam' | 'sync'
    progress: JSON.parse(safeGet('pdr_v2_progress', '{}')),
    signMastery: JSON.parse(safeGet('pdr_v2_sign_mastery', '{}')),

    // Adaptive quiz state
    currentQ: null,
    selectedIdx: null,
    isAnswered: false,
    activeExplainTab: 'all', // 'all' | 'logic' | 'algo' | 'trap'
    schemaSolutionOpen: false,

    // Base filters
    search: '',
    category: 'Усі теми',
    onlyWeak: false,
    openBaseSchemas: {},
    openOfficialQuote: {},

    // Signs tab state
    signsMode: 'catalog', // 'catalog' | 'blitz'
    signGroup: 'Усі групи',
    signSearch: '',
    selectedTwinModal: null,
    blitzCurrentSign: null,
    blitzOptions: [],
    blitzAnsweredIdx: null,

    // Exam MVS
    examActive: false,
    examFinished: false,
    examQuestions: [],
    examStep: 0,
    examScore: 0,
    examErrors: 0,
    examTimeLeft: 1200,
    examReviewLog: [],
    examTimerId: null,

    // Sync & External JSON Pack config
    sbUrl: safeGet('pdr_sb_url', ''),
    sbKey: safeGet('pdr_sb_key', ''),
    syncCode: safeGet('pdr_sync_code', 'my-pdr-2026'),
    externalJsonUrl: safeGet('pdr_ext_json_url', ''),
    syncStatusMsg: '',
    baseVersion: '2.0.0'
  };

  function escapeHtml(str) {
    return String(str || '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }

  function mergeDataset(baseObj, extraObj) {
    const pMap = new Map();
    const qMap = new Map();
    const sMap = new Map();

    (baseObj.principles || []).forEach((p) => pMap.set(p.id, p));
    (extraObj && extraObj.principles ? extraObj.principles : []).forEach((p) => pMap.set(p.id, p));

    (baseObj.questions || []).forEach((q) => qMap.set(q.id, q));
    (extraObj && extraObj.questions ? extraObj.questions : []).forEach((q) => qMap.set(q.id, q));

    (baseObj.signs || []).forEach((s) => sMap.set(s.code, s));
    (extraObj && extraObj.signs ? extraObj.signs : []).forEach((s) => sMap.set(s.code, s));

    PRINCIPLES = Array.from(pMap.values());
    QUESTIONS = Array.from(qMap.values());
    SIGNS = Array.from(sMap.values());

    const catSet = new Set(baseObj.categories || ['Усі теми']);
    PRINCIPLES.forEach((p) => { if (p.category) catSet.add(p.category); });
    CATEGORIES = Array.from(catSet);
    state.baseVersion = baseObj.version || '2.0.0';
  }

  async function initData() {
    try {
      const res = await fetch('./data/pdr-base.json?t=' + Date.now());
      if (!res.ok) throw new Error('Не вдалося завантажити ./data/pdr-base.json');
      const baseData = await res.json();

      const savedExtra = JSON.parse(safeGet('pdr_v2_extra_pack', 'null'));
      mergeDataset(baseData, savedExtra);

      // If user configured an external JSON URL (e.g. raw GitHub file), fetch latest silently
      if (state.externalJsonUrl && state.externalJsonUrl.startsWith('http')) {
        try {
          const extRes = await fetch(state.externalJsonUrl + (state.externalJsonUrl.includes('?') ? '&' : '?') + 't=' + Date.now());
          if (extRes.ok) {
            const extJson = await extRes.json();
            safeSet('pdr_v2_extra_pack', JSON.stringify(extJson));
            mergeDataset(baseData, extJson);
          }
        } catch (e) {
          console.warn('External JSON fetch skipped:', e);
        }
      }

      state.currentQ = QUESTIONS[0] || null;
      state.loading = false;
      render();

      if (isCloudReady()) {
        syncFromSupabase();
      }
    } catch (err) {
      state.loading = false;
      state.loadError = err.message || 'Помилка завантаження бази даних';
      render();
    }
  }

  function getMastery(pId) {
    return state.progress[pId] ? state.progress[pId].mastery_score : 0;
  }

  function getOverallMastery() {
    if (!PRINCIPLES.length) return 0;
    const total = PRINCIPLES.reduce((acc, p) => acc + getMastery(p.id), 0);
    return Math.round(total / PRINCIPLES.length);
  }

  function isCloudReady() {
    return Boolean(state.sbUrl && state.sbKey && state.sbUrl.startsWith('http') && state.syncCode);
  }

  async function syncFromSupabase() {
    if (!isCloudReady()) return;
    try {
      const url = `${state.sbUrl.replace(/\/$/, '')}/rest/v1/user_pdr_progress?sync_code=eq.${encodeURIComponent(state.syncCode)}&select=principle_id,mastery_score,attempts_count,errors_count`;
      const res = await fetch(url, {
        headers: { 'apikey': state.sbKey, 'Authorization': `Bearer ${state.sbKey}` }
      });
      if (!res.ok) throw new Error('Помилка відповіді Supabase');
      const rows = await res.json();
      rows.forEach((r) => {
        state.progress[r.principle_id] = {
          mastery_score: r.mastery_score,
          attempts_count: r.attempts_count,
          errors_count: r.errors_count
        };
      });
      safeSet('pdr_v2_progress', JSON.stringify(state.progress));
      state.syncStatusMsg = `Хмару синхронізовано (${rows.length} принципів) ✅`;
      render();
    } catch (err) {
      state.syncStatusMsg = 'Помилка з’єднання з Supabase (перевір URL/Key)';
      render();
    }
  }

  async function pushPrincipleToSupabase(pId, entry) {
    if (!isCloudReady()) return;
    try {
      const url = `${state.sbUrl.replace(/\/$/, '')}/rest/v1/user_pdr_progress?on_conflict=sync_code,principle_id`;
      await fetch(url, {
        method: 'POST',
        headers: {
          'apikey': state.sbKey,
          'Authorization': `Bearer ${state.sbKey}`,
          'Content-Type': 'application/json',
          'Prefer': 'resolution=merge-duplicates'
        },
        body: JSON.stringify({
          sync_code: state.syncCode,
          principle_id: pId,
          mastery_score: entry.mastery_score,
          attempts_count: entry.attempts_count,
          errors_count: entry.errors_count,
          last_practiced_at: new Date().toISOString()
        })
      });
    } catch (e) {}
  }

  function pickNextAdaptiveQuestion() {
    if (!QUESTIONS.length) return;
    const sorted = [...PRINCIPLES].sort((a, b) => getMastery(a.id) - getMastery(b.id));
    const weakIds = sorted.slice(0, 5).map((p) => p.id);
    let pool = QUESTIONS.filter((q) => weakIds.includes(q.principleId) && (!state.currentQ || q.id !== state.currentQ.id));
    if (!pool.length) {
      pool = QUESTIONS.filter((q) => !state.currentQ || q.id !== state.currentQ.id);
    }
    state.currentQ = pool[Math.floor(Math.random() * pool.length)] || QUESTIONS[0];
    state.selectedIdx = null;
    state.isAnswered = false;
    state.schemaSolutionOpen = false;
    render();
    window.scrollTo({ top: 0, behavior: 'smooth' });
  }

  // Vector SVG renderer for Ukrainian Road Signs!
  function renderSignSvg(sign, sizePx = 76) {
    if (!sign) return '';
    let inner = '';
    const sym = sign.symbol;

    if (sym === 'turn_right') {
      inner = `<path d="M40 68 L40 50 Q40 42 48 42 L62 42" fill="none" stroke="#0f172a" stroke-width="6" stroke-linecap="round"/><polygon points="60,35 70,42 60,49" fill="#0f172a"/>`;
    } else if (sym === 'cross_x') {
      inner = `<path d="M38 42 L62 66 M62 42 L38 66" stroke="#0f172a" stroke-width="6" stroke-linecap="round"/>`;
    } else if (sym === 'STOP') {
      inner = `<text x="50" y="56" text-anchor="middle" fill="#ffffff" font-size="22" font-weight="900" font-family="sans-serif">STOP</text>`;
    } else if (sym === 'arrows_yield') {
      inner = `<path d="M38 66 L38 38" stroke="#dc2626" stroke-width="6" stroke-linecap="round"/><polygon points="31,42 38,30 45,42" fill="#dc2626"/>
               <path d="M62 34 L62 62" stroke="#0f172a" stroke-width="6" stroke-linecap="round"/><polygon points="55,58 62,70 69,58" fill="#0f172a"/>`;
    } else if (sym === 'arrows_priority') {
      inner = `<path d="M38 34 L38 62" stroke="#dc2626" stroke-width="5" stroke-linecap="round"/><polygon points="32,58 38,68 44,58" fill="#dc2626"/>
               <path d="M62 66 L62 38" stroke="#ffffff" stroke-width="7" stroke-linecap="round"/><polygon points="54,42 62,29 70,42" fill="#ffffff"/>`;
    } else if (sym === 'brick') {
      inner = `<rect x="22" y="42" width="56" height="16" rx="3" fill="#ffffff"/>`;
    } else if (sym === 'overtake') {
      inner = `<rect x="28" y="38" width="16" height="26" rx="4" fill="#dc2626"/><rect x="56" y="38" width="16" height="26" rx="4" fill="#0f172a"/>`;
    } else if (sym === '50') {
      inner = `<text x="50" y="60" text-anchor="middle" fill="#0f172a" font-size="30" font-weight="900" font-family="sans-serif">50</text>`;
    } else if (sym === '50_white') {
      inner = `<text x="50" y="60" text-anchor="middle" fill="#ffffff" font-size="30" font-weight="900" font-family="sans-serif">50</text>`;
    } else if (sym === 'cross_x_red') {
      inner = `<path d="M28 28 L72 72 M72 28 L28 72" stroke="#dc2626" stroke-width="8"/>`;
    } else if (sym === 'slash_red') {
      inner = `<path d="M28 28 L72 72" stroke="#dc2626" stroke-width="8"/>`;
    } else if (sym === 'arrow_up' || sym === 'arrow_up_rect') {
      inner = `<path d="M50 74 L50 32" stroke="#ffffff" stroke-width="8" stroke-linecap="round"/><polygon points="37,38 50,22 63,38" fill="#ffffff"/>`;
    } else if (sym === 'round_arrows') {
      inner = `<circle cx="50" cy="50" r="22" fill="none" stroke="#ffffff" stroke-width="6" stroke-dasharray="32 14"/>`;
    } else if (sym === 'living_zone') {
      inner = `<polygon points="24,48 42,32 60,48" fill="#ffffff"/><rect x="30" y="48" width="24" height="22" fill="#ffffff"/>
               <circle cx="68" cy="42" r="5" fill="#ffffff"/><line x1="68" y1="48" x2="68" y2="68" stroke="#ffffff" stroke-width="4"/>`;
    }

    let baseSvg = '';
    if (sign.shape === 'triangle_red') {
      baseSvg = `<polygon points="50,10 92,84 8,84" fill="#ffffff" stroke="#dc2626" stroke-width="9" stroke-linejoin="round"/>${inner}`;
    } else if (sign.shape === 'inverted_triangle') {
      baseSvg = `<polygon points="8,16 92,16 50,90" fill="#ffffff" stroke="#dc2626" stroke-width="9" stroke-linejoin="round"/>`;
    } else if (sign.shape === 'octagon_red') {
      baseSvg = `<polygon points="32,8 68,8 92,32 92,68 68,92 32,92 8,68 8,32" fill="#dc2626" stroke="#ffffff" stroke-width="4"/>${inner}`;
    } else if (sign.shape === 'diamond_yellow') {
      baseSvg = `<polygon points="50,6 94,50 50,94 6,50" fill="#ffffff" stroke="#0f172a" stroke-width="2"/><polygon points="50,17 83,50 50,83 17,50" fill="#facc15"/>`;
    } else if (sign.shape === 'circle_red') {
      baseSvg = `<circle cx="50" cy="50" r="41" fill="#ffffff" stroke="#dc2626" stroke-width="9"/>${inner}`;
    } else if (sign.shape === 'circle_red_solid') {
      baseSvg = `<circle cx="50" cy="50" r="43" fill="#dc2626" stroke="#ffffff" stroke-width="3"/>${inner}`;
    } else if (sign.shape === 'circle_blue_red') {
      baseSvg = `<circle cx="50" cy="50" r="41" fill="#2563eb" stroke="#dc2626" stroke-width="9"/>${inner}`;
    } else if (sign.shape === 'circle_blue') {
      baseSvg = `<circle cx="50" cy="50" r="43" fill="#2563eb" stroke="#ffffff" stroke-width="3"/>${inner}`;
    } else if (sign.shape === 'square_blue' || sign.shape === 'rect_blue') {
      baseSvg = `<rect x="10" y="10" width="80" height="80" rx="10" fill="#2563eb" stroke="#ffffff" stroke-width="3"/>${inner}`;
    }

    return `<svg viewBox="0 0 100 100" style="width:${sizePx}px;height:${sizePx}px;" class="shrink-0 mx-auto drop-shadow">${baseSvg}</svg>`;
  }

  // Interactive Intersection Schemas
  function renderSchemaHtml(type, showSol, toggleActionAttr) {
    if (!type) return '';
    let svgBody = '';

    if (type === 'tram_equal') {
      svgBody = `
        <svg viewBox="0 0 320 185" class="w-full max-w-sm mx-auto h-40 bg-slate-800 rounded-xl">
          <rect x="120" y="0" width="80" height="185" fill="#334155" />
          <rect x="0" y="58" width="320" height="70" fill="#334155" />
          <line x1="0" y1="85" x2="320" y2="85" stroke="#64748b" stroke-width="2" />
          <line x1="0" y1="101" x2="320" y2="101" stroke="#64748b" stroke-width="2" />
          <g transform="translate(38, 79)">
            <rect width="58" height="28" rx="6" fill="#ef4444" stroke="#fca5a5" stroke-width="2" />
            <text x="29" y="18" text-anchor="middle" fill="white" font-size="10" font-weight="bold">ТРАМВАЙ</text>
          </g>
          <g transform="translate(166, 136)">
            <rect width="26" height="40" rx="6" fill="#3b82f6" stroke="#93c5fd" stroke-width="2" />
            <text x="13" y="24" text-anchor="middle" fill="white" font-size="9" font-weight="bold">ВИ</text>
          </g>
          ${showSol ? `
            <line x1="102" y1="93" x2="220" y2="93" stroke="#10b981" stroke-width="4" />
            <circle cx="112" cy="93" r="12" fill="#10b981" />
            <text x="112" y="97" text-anchor="middle" fill="#020617" font-size="12" font-weight="bold">1</text>
            <circle cx="179" cy="122" r="12" fill="#f59e0b" />
            <text x="179" y="126" text-anchor="middle" fill="#020617" font-size="12" font-weight="bold">2</text>
          ` : ''}
        </svg>`;
    } else if (type === 'main_road_turn') {
      svgBody = `
        <svg viewBox="0 0 320 185" class="w-full max-w-sm mx-auto h-40 bg-slate-800 rounded-xl">
          <rect x="120" y="0" width="80" height="185" fill="#334155" />
          <rect x="0" y="58" width="320" height="70" fill="#334155" />
          <path d="M 160 0 L 160 78 Q 160 93 145 93 L 0 93" fill="none" stroke="#facc15" stroke-width="6" />
          <g transform="translate(128, 12)">
            <rect width="26" height="38" rx="6" fill="#eab308" />
            <text x="13" y="23" text-anchor="middle" fill="#020617" font-size="10" font-weight="bold">А</text>
          </g>
          <g transform="translate(166, 136)">
            <rect width="26" height="38" rx="6" fill="#3b82f6" />
            <text x="13" y="23" text-anchor="middle" fill="white" font-size="9" font-weight="bold">ВИ</text>
          </g>
          ${showSol ? `
            <circle cx="141" cy="62" r="12" fill="#10b981" />
            <text x="141" y="66" text-anchor="middle" fill="#020617" font-size="12" font-weight="bold">1</text>
            <circle cx="179" cy="122" r="12" fill="#f59e0b" />
            <text x="179" y="126" text-anchor="middle" fill="#020617" font-size="12" font-weight="bold">2</text>
          ` : ''}
        </svg>`;
    } else if (type === 'roundabout') {
      svgBody = `
        <svg viewBox="0 0 320 185" class="w-full max-w-sm mx-auto h-40 bg-slate-800 rounded-xl">
          <rect x="135" y="112" width="50" height="73" fill="#334155" />
          <circle cx="160" cy="80" r="52" fill="none" stroke="#334155" stroke-width="34" />
          <circle cx="160" cy="80" r="34" fill="#1e293b" stroke="#64748b" stroke-width="2" />
          <g transform="translate(96, 66)">
            <rect width="26" height="32" rx="5" fill="#10b981" />
            <text x="13" y="19" text-anchor="middle" fill="#020617" font-size="8" font-weight="bold">КОЛО</text>
          </g>
          <g transform="translate(148, 142)">
            <rect width="24" height="34" rx="5" fill="#3b82f6" />
            <text x="12" y="21" text-anchor="middle" fill="white" font-size="9" font-weight="bold">ВИ</text>
          </g>
          ${showSol ? `
            <text x="46" y="86" fill="#34d399" font-size="11" font-weight="bold">1-й (Головна)</text>
            <text x="180" y="162" fill="#fbbf24" font-size="11" font-weight="bold">2-й (Дає дорогу)</text>
          ` : ''}
        </svg>`;
    } else if (type === 'regulator') {
      svgBody = `
        <div class="grid grid-cols-2 gap-2 text-xs">
          <div class="bg-slate-800 p-2.5 rounded-xl border border-slate-700">
            <div class="font-bold text-emerald-400 mb-0.5">👈 Палка вліво</div>
            <div class="text-slate-300">Авто: у БУДЬ-ЯКОМУ напрямку. Трамвай: тільки ліворуч.</div>
          </div>
          <div class="bg-slate-800 p-2.5 rounded-xl border border-slate-700">
            <div class="font-bold text-amber-400 mb-0.5">🫵 Палка в рот</div>
            <div class="text-slate-300">Поворот ТІЛЬКИ праворуч (і авто, і трамвай).</div>
          </div>
          <div class="bg-slate-800 p-2.5 rounded-xl border border-slate-700">
            <div class="font-bold text-blue-400 mb-0.5">🧍 Боком (руки вниз)</div>
            <div class="text-slate-300">Авто: прямо і праворуч. Трамвай: тільки прямо.</div>
          </div>
          <div class="bg-slate-800 p-2.5 rounded-xl border border-rose-500/30">
            <div class="font-bold text-rose-400 mb-0.5">🛑 Груди / Спина</div>
            <div class="text-slate-300">Стіна! Рух усіх ТЗ заборонено.</div>
          </div>
        </div>`;
    } else if (type === 'pedestrian_10m') {
      svgBody = `
        <svg viewBox="0 0 320 130" class="w-full max-w-sm mx-auto h-32 bg-slate-800 rounded-xl">
          <rect x="0" y="30" width="320" height="74" fill="#334155" />
          <rect x="145" y="36" width="30" height="8" fill="#f8fafc" />
          <rect x="145" y="50" width="30" height="8" fill="#f8fafc" />
          <rect x="145" y="64" width="30" height="8" fill="#f8fafc" />
          <rect x="145" y="78" width="30" height="8" fill="#f8fafc" />
          <rect x="145" y="92" width="30" height="8" fill="#f8fafc" />
          <rect x="75" y="30" width="70" height="74" fill="#ef4444" fill-opacity="0.28" />
          <rect x="175" y="30" width="70" height="74" fill="#ef4444" fill-opacity="0.28" />
          <text x="110" y="21" text-anchor="middle" fill="#fca5a5" font-size="10" font-weight="bold">← 10 м →</text>
          <text x="210" y="21" text-anchor="middle" fill="#fca5a5" font-size="10" font-weight="bold">← 10 м →</text>
          ${showSol ? `
            <rect x="20" y="80" width="46" height="20" rx="4" fill="#10b981" />
            <text x="43" y="93" text-anchor="middle" fill="#020617" font-size="9" font-weight="bold">МОЖНА</text>
            <rect x="254" y="80" width="46" height="20" rx="4" fill="#10b981" />
            <text x="277" y="93" text-anchor="middle" fill="#020617" font-size="9" font-weight="bold">МОЖНА</text>
          ` : ''}
        </svg>`;
    } else if (type === 'blue_city_sign') {
      svgBody = `
        <div class="grid grid-cols-2 gap-3 text-center">
          <div class="bg-white text-slate-950 p-3 rounded-xl border-4 border-slate-900">
            <div class="font-black text-sm">БРОВАРИ</div>
            <div class="text-xs font-bold text-rose-600 mt-1">Макс. 50 км/год</div>
          </div>
          <div class="bg-blue-600 text-white p-3 rounded-xl border-4 border-white">
            <div class="font-black text-sm">БРОВАРИ</div>
            <div class="text-xs font-bold text-amber-300 mt-1">Макс. 90 (110) км/год</div>
          </div>
        </div>`;
    } else if (type === 'overtaking_crossroad') {
      svgBody = `
        <div class="text-center p-2.5 bg-rose-950/50 border border-rose-500/40 rounded-xl text-xs text-rose-200 font-semibold">
          🚫 На будь-якому перехресті обгін заборонено (навіть по головній дорозі!)
        </div>`;
    }

    const showToggleBtn = ['tram_equal', 'main_road_turn', 'roundabout', 'pedestrian_10m'].includes(type);
    return `
      <div class="my-3 bg-slate-950/80 rounded-2xl p-3 border border-slate-800">
        <div class="flex items-center justify-between mb-2">
          <span class="text-[11px] font-bold uppercase tracking-wider text-blue-400">👁 Інтерактивна схема</span>
          ${showToggleBtn ? `
            <button type="button" ${toggleActionAttr} class="text-xs px-3 py-1 rounded-full font-semibold transition ${showSol ? 'bg-emerald-500 text-slate-950' : 'bg-blue-600 text-white'}">
              ${showSol ? 'Сховати розбір' : 'Показати траєкторію'}
            </button>
          ` : ''}
        </div>
        ${svgBody}
      </div>`;
  }

  // 3-Layer Explanation Block Renderer (Used in Quiz Answer & Knowledge Base!)
  function renderThreeLayerExplanation(p, extraWhyCorrect) {
    return `
      <div class="space-y-2.5">
        ${extraWhyCorrect ? `
          <div class="bg-emerald-950/40 border border-emerald-500/30 rounded-xl p-3.5">
            <div class="text-[11px] font-bold uppercase tracking-wider text-emerald-400 mb-1">✅ Розбір саме цього білета</div>
            <p class="text-xs text-emerald-100 leading-relaxed">${escapeHtml(extraWhyCorrect)}</p>
          </div>
        ` : ''}

        <div class="bg-blue-950/40 border border-blue-500/30 rounded-xl p-3.5">
          <div class="text-[11px] font-bold uppercase tracking-wider text-blue-400 mb-1">🧠 1. Логіка та сенс правила (${escapeHtml(p.pdrRef)})</div>
          <p class="text-xs sm:text-sm text-slate-200 leading-relaxed">${escapeHtml(p.logicWhy)}</p>
        </div>

        <div class="bg-indigo-950/40 border border-indigo-500/30 rounded-xl p-3.5">
          <div class="text-[11px] font-bold uppercase tracking-wider text-indigo-300 mb-1">🚗 2. Алгоритм водія за кермом</div>
          <p class="text-xs sm:text-sm text-slate-200 whitespace-pre-line leading-relaxed">${escapeHtml(p.driverAlgo)}</p>
        </div>

        <div class="bg-amber-950/35 border border-amber-500/30 rounded-xl p-3.5">
          <div class="text-[11px] font-bold uppercase tracking-wider text-amber-400 mb-1">⚠️ 3. Типова пастка МВС</div>
          <p class="text-xs text-amber-100/95 leading-relaxed">${escapeHtml(p.trapMvs)}</p>
        </div>
      </div>`;
  }

  // Sign Blitz Mini-Game Setup
  function startSignBlitz() {
    if (SIGNS.length < 4) return;
    const target = SIGNS[Math.floor(Math.random() * SIGNS.length)];
    const others = SIGNS.filter((s) => s.code !== target.code).sort(() => Math.random() - 0.5).slice(0, 3);
    const opts = [target, ...others].sort(() => Math.random() - 0.5);
    state.blitzCurrentSign = target;
    state.blitzOptions = opts;
    state.blitzAnsweredIdx = null;
  }

  function formatTime(sec) {
    const m = Math.floor(sec / 60);
    const s = sec % 60;
    return `${m}:${s < 10 ? '0' : ''}${s}`;
  }

  function startExam() {
    if (state.examTimerId) clearInterval(state.examTimerId);
    const shuffled = [...QUESTIONS].sort(() => Math.random() - 0.5);
    state.examQuestions = shuffled.slice(0, 20);
    state.examStep = 0;
    state.examScore = 0;
    state.examErrors = 0;
    state.examTimeLeft = 1200;
    state.examReviewLog = [];
    state.examActive = true;
    state.examFinished = false;

    state.examTimerId = setInterval(() => {
      state.examTimeLeft -= 1;
      if (state.examTimeLeft <= 0) {
        finishExam();
      } else {
        const timerEl = document.getElementById('exam-timer-val');
        if (timerEl) timerEl.textContent = formatTime(state.examTimeLeft);
      }
    }, 1000);
    render();
  }

  function finishExam() {
    if (state.examTimerId) clearInterval(state.examTimerId);
    state.examActive = false;
    state.examFinished = true;
    render();
  }

  function render() {
    const app = document.getElementById('app');

    if (state.loading) {
      app.innerHTML = `<div class="min-h-screen flex items-center justify-center text-slate-400 text-sm">Завантаження бази ПДР України...</div>`;
      return;
    }

    if (state.loadError) {
      app.innerHTML = `
        <div class="max-w-md mx-auto p-6 mt-10 bg-rose-950/40 border border-rose-500/40 rounded-2xl text-sm text-rose-200 space-y-2">
          <div class="font-bold text-base">Помилка завантаження бази</div>
          <p>${escapeHtml(state.loadError)}</p>
          <p class="text-xs text-slate-400">Переконайся, що у репозиторії поруч із index.html є папка <code>data/pdr-base.json</code>.</p>
        </div>`;
      return;
    }

    const overall = getOverallMastery();

    const headerHtml = `
      <header class="sticky top-0 z-30 bg-slate-900/95 backdrop-blur-md border-b border-slate-800 px-4 py-3">
        <div class="max-w-2xl mx-auto flex items-center justify-between">
          <div class="flex items-center gap-2.5">
            <div class="w-9 h-9 rounded-xl bg-blue-600 flex items-center justify-center font-black text-amber-300 text-lg shadow-lg shadow-blue-600/20">◆</div>
            <div>
              <h1 class="font-bold text-base leading-tight text-white">ПДР Логіка <span class="text-[10px] font-semibold px-1.5 py-0.5 bg-slate-800 text-blue-400 rounded">v${escapeHtml(state.baseVersion)}</span></h1>
              <div class="text-[11px] ${isCloudReady() ? 'text-emerald-400' : 'text-slate-400'}">
                ${isCloudReady() ? '☁️ Хмара Supabase' : `📚 ${QUESTIONS.length} пит. • ${SIGNS.length} знаків`}
              </div>
            </div>
          </div>

          <div class="flex items-center gap-2.5 bg-slate-800/90 px-3 py-1.5 rounded-xl border border-slate-700">
            <div class="text-right">
              <div class="text-[10px] uppercase tracking-wider text-slate-400">Розуміння</div>
              <div class="text-sm font-bold text-blue-400">${overall}%</div>
            </div>
            <div class="w-9 h-9">
              <svg class="w-9 h-9 -rotate-90" viewBox="0 0 36 36">
                <circle cx="18" cy="18" r="15" fill="none" stroke="#1e293b" stroke-width="3.8" />
                <circle cx="18" cy="18" r="15" fill="none" stroke="#3b82f6" stroke-width="3.8" stroke-dasharray="${overall}, 100" stroke-linecap="round" />
              </svg>
            </div>
          </div>
        </div>
      </header>`;

    let mainHtml = '';

    // TAB 1: ADAPTIVE TRAINER
    if (state.tab === 'adaptive' && state.currentQ) {
      const q = state.currentQ;
      const p = PRINCIPLES.find((item) => item.id === q.principleId) || PRINCIPLES[0];
      const pScore = getMastery(p.id);

      const optionsHtml = q.options.map((opt, idx) => {
        let cls = 'bg-slate-800/80 border-slate-700 hover:border-blue-500 text-slate-100';
        let badge = '';
        if (state.isAnswered) {
          if (idx === q.correctIndex) {
            cls = 'bg-emerald-950/80 border-emerald-500 text-emerald-200 font-medium';
            badge = '<span class="text-emerald-400 font-bold shrink-0">✓</span>';
          } else if (idx === state.selectedIdx) {
            cls = 'bg-rose-950/80 border-rose-500 text-rose-200';
            badge = '<span class="text-rose-400 font-bold shrink-0">✕</span>';
          } else {
            cls = 'bg-slate-900/40 border-slate-800/60 text-slate-500';
          }
        }
        return `
          <button type="button" data-action="answer-adaptive" data-idx="${idx}" ${state.isAnswered ? 'disabled' : ''}
            class="w-full text-left p-4 rounded-xl border transition flex items-start justify-between gap-3 active:scale-[0.99] ${cls}">
            <span class="text-sm leading-relaxed">${escapeHtml(opt)}</span>
            ${badge}
          </button>`;
      }).join('');

      mainHtml = `
        <div class="bg-slate-900 border border-slate-800 rounded-2xl p-5 shadow-xl">
          <div class="flex items-center justify-between gap-2 mb-3">
            <span class="text-[11px] font-bold uppercase tracking-wider px-2.5 py-1 rounded-lg bg-blue-500/15 text-blue-400 border border-blue-500/20">
              ${escapeHtml(p.category)}
            </span>
            <span class="text-xs text-slate-400">Принцип: <strong class="text-white">${pScore}%</strong></span>
          </div>

          <h2 class="text-base md:text-lg font-semibold leading-snug text-white mb-3">${escapeHtml(q.text)}</h2>

          ${renderSchemaHtml(q.schemaType || p.schemaType, state.schemaSolutionOpen, 'data-action="toggle-quiz-schema"')}

          <div class="space-y-2.5 mt-3">${optionsHtml}</div>

          ${state.isAnswered ? `
            <div class="mt-5 pt-5 border-t border-slate-800 space-y-4">
              ${renderThreeLayerExplanation(p, q.whyCorrect)}
              <button type="button" data-action="next-adaptive"
                class="w-full py-3.5 bg-blue-600 hover:bg-blue-500 active:bg-blue-700 text-white font-semibold rounded-xl shadow-lg shadow-blue-600/25 transition">
                Наступне адаптивне питання →
              </button>
            </div>
          ` : ''}
        </div>`;
    }

    // TAB 2: INTERACTIVE KNOWLEDGE BASE (3-LAYER EXPLANATIONS)
    else if (state.tab === 'base') {
      const qLower = state.search.toLowerCase();
      const filtered = PRINCIPLES.filter((p) => {
        const catOk = state.category === 'Усі теми' || p.category === state.category;
        const weakOk = !state.onlyWeak || getMastery(p.id) < 60;
        const searchOk = !qLower ||
          p.title.toLowerCase().includes(qLower) ||
          p.logicWhy.toLowerCase().includes(qLower) ||
          p.driverAlgo.toLowerCase().includes(qLower) ||
          p.pdrRef.toLowerCase().includes(qLower);
        return catOk && weakOk && searchOk;
      });

      const catsHtml = CATEGORIES.map((c) => `
        <button type="button" data-action="set-cat" data-cat="${escapeHtml(c)}"
          class="shrink-0 px-3 py-1.5 rounded-lg text-xs font-medium border transition ${state.category === c ? 'bg-blue-600 border-blue-500 text-white' : 'bg-slate-800 border-slate-700 text-slate-400'}">
          ${escapeHtml(c)}
        </button>`).join('');

      const cardsHtml = filtered.map((p) => {
        const sc = getMastery(p.id);
        const colorCls = sc >= 70 ? 'text-emerald-400' : sc >= 40 ? 'text-amber-400' : 'text-rose-400';
        const isSolOpen = Boolean(state.openBaseSchemas[p.id]);
        const isQuoteOpen = Boolean(state.openOfficialQuote[p.id]);
        return `
          <div class="bg-slate-900 border border-slate-800 rounded-2xl p-5 space-y-3">
            <div class="flex items-center justify-between gap-2">
              <span class="text-xs font-bold px-2.5 py-1 rounded-md bg-slate-800 text-blue-400">${escapeHtml(p.pdrRef)}</span>
              <div class="flex items-center gap-2">
                <span class="text-xs font-bold ${colorCls}">${sc}%</span>
                <button type="button" data-action="drill-principle" data-pid="${escapeHtml(p.id)}"
                  class="text-xs px-2.5 py-1 rounded-lg bg-blue-600 text-white font-semibold hover:bg-blue-500 transition">
                  Тренувати →
                </button>
              </div>
            </div>
            <h3 class="text-base font-bold text-white">${escapeHtml(p.title)}</h3>
            ${renderSchemaHtml(p.schemaType, isSolOpen, `data-action="toggle-base-schema" data-pid="${escapeHtml(p.id)}"`)}
            ${renderThreeLayerExplanation(p, '')}
            <div>
              <button type="button" data-action="toggle-quote" data-pid="${escapeHtml(p.id)}"
                class="text-xs text-slate-400 hover:text-slate-200 underline">
                ${isQuoteOpen ? 'Сховати юридичний текст ПДР' : 'Показати точну цитату з ПДР України'}
              </button>
              ${isQuoteOpen ? `<p class="mt-2 p-3 rounded-xl bg-slate-950 text-xs text-slate-400 leading-relaxed">«${escapeHtml(p.officialText)}»</p>` : ''}
            </div>
          </div>`;
      }).join('');

      mainHtml = `
        <div class="space-y-4">
          <div class="bg-slate-900 border border-slate-800 rounded-2xl p-4 space-y-3">
            <input id="base-search-input" type="text" value="${escapeHtml(state.search)}"
              placeholder="Пошук по принципах, пунктах ПДР (напр. 16.12, європротокол, 70 км)..."
              class="w-full bg-slate-800 border border-slate-700 rounded-xl px-4 py-2.5 text-sm text-white placeholder:text-slate-400 focus:outline-none focus:border-blue-500" />
            <div class="flex gap-2 overflow-x-auto pb-1">
              <button type="button" data-action="toggle-weak"
                class="shrink-0 px-3 py-1.5 rounded-lg text-xs font-semibold border transition ${state.onlyWeak ? 'bg-rose-600 border-rose-500 text-white' : 'bg-slate-800 border-slate-700 text-slate-300'}">
                🎯 Слабкі місця (&lt;60%)
              </button>
              ${catsHtml}
            </div>
          </div>
          ${cardsHtml || '<div class="text-center text-slate-400 py-8 text-sm">Нічого не знайдено.</div>'}
        </div>`;
    }

    // TAB 3: ROAD SIGNS (VISUAL CATALOG + TWIN COMPARISON + BLITZ TRAINER)
    else if (state.tab === 'signs') {
      const signGroups = ['Усі групи', 'Попереджувальні', 'Пріоритету', 'Заборонні', 'Наказові', 'Інформаційно-вказівні'];

      let signsContent = '';
      if (state.signsMode === 'catalog') {
        const sLower = state.signSearch.toLowerCase();
        const filteredSigns = SIGNS.filter((s) => {
          const gOk = state.signGroup === 'Усі групи' || s.group === state.signGroup;
          const tOk = !sLower || s.code.includes(sLower) || s.name.toLowerCase().includes(sLower) || s.meaning.toLowerCase().includes(sLower);
          return gOk && tOk;
        });

        const groupsBar = signGroups.map((g) => `
          <button type="button" data-action="set-sign-group" data-group="${escapeHtml(g)}"
            class="shrink-0 px-3 py-1.5 rounded-lg text-xs font-medium border transition ${state.signGroup === g ? 'bg-blue-600 border-blue-500 text-white' : 'bg-slate-800 border-slate-700 text-slate-400'}">
            ${escapeHtml(g)}
          </button>`).join('');

        const signCards = filteredSigns.map((s) => {
          const twinSign = s.twinCode ? SIGNS.find((x) => x.code === s.twinCode) : null;
          return `
            <div class="bg-slate-900 border border-slate-800 rounded-2xl p-4 space-y-3">
              <div class="flex items-start gap-4">
                <div class="w-20 pt-1 text-center shrink-0">
                  ${renderSignSvg(s, 72)}
                  <div class="mt-1.5 text-xs font-black text-blue-400">Знак ${escapeHtml(s.code)}</div>
                </div>
                <div class="flex-1 space-y-1.5">
                  <span class="text-[10px] font-bold uppercase tracking-wider px-2 py-0.5 rounded bg-slate-800 text-slate-400">${escapeHtml(s.group)}</span>
                  <h3 class="text-base font-bold text-white leading-snug">${escapeHtml(s.name)}</h3>
                  <p class="text-xs text-slate-300 leading-relaxed">${escapeHtml(s.meaning)}</p>
                </div>
              </div>

              <div class="bg-indigo-950/35 border border-indigo-500/25 rounded-xl p-3 text-xs text-indigo-100 leading-relaxed">
                🚗 <strong>Що робити водієві:</strong> ${escapeHtml(s.driverAction)}
              </div>

              ${twinSign ? `
                <div class="bg-amber-950/30 border border-amber-500/30 rounded-xl p-3 flex items-center gap-3">
                  <div class="shrink-0">${renderSignSvg(twinSign, 44)}</div>
                  <div class="text-xs text-amber-100/95 leading-relaxed">
                    <div class="font-bold text-amber-400">👯 Не плутай зі знаком ${escapeHtml(twinSign.code)} «${escapeHtml(twinSign.name)}»:</div>
                    <div>${escapeHtml(s.twinDiff)}</div>
                  </div>
                </div>
              ` : ''}
            </div>`;
        }).join('');

        signsContent = `
          <div class="bg-slate-900 border border-slate-800 rounded-2xl p-4 space-y-3">
            <input id="sign-search-input" type="text" value="${escapeHtml(state.signSearch)}"
              placeholder="Пошук знака за номером або назвою (напр. 3.21, цеглина, стоп)..."
              class="w-full bg-slate-800 border border-slate-700 rounded-xl px-4 py-2.5 text-sm text-white placeholder:text-slate-400 focus:outline-none focus:border-blue-500" />
            <div class="flex gap-2 overflow-x-auto pb-1">${groupsBar}</div>
          </div>
          <div class="space-y-3">${signCards}</div>`;
      } else {
        if (!state.blitzCurrentSign) startSignBlitz();
        const bs = state.blitzCurrentSign;
        const blitzOptsHtml = state.blitzOptions.map((optSign, idx) => {
          let cls = 'bg-slate-800 border-slate-700 hover:border-blue-500 text-slate-100';
          if (state.blitzAnsweredIdx !== null) {
            if (optSign.code === bs.code) {
              cls = 'bg-emerald-950/80 border-emerald-500 text-emerald-200 font-semibold';
            } else if (idx === state.blitzAnsweredIdx) {
              cls = 'bg-rose-950/80 border-rose-500 text-rose-200';
            } else {
              cls = 'bg-slate-900/40 border-slate-800 text-slate-500';
            }
          }
          return `
            <button type="button" data-action="answer-blitz" data-idx="${idx}" ${state.blitzAnsweredIdx !== null ? 'disabled' : ''}
              class="w-full text-left p-3.5 rounded-xl border text-sm transition ${cls}">
              <span class="font-bold text-blue-400 mr-1.5">${escapeHtml(optSign.code)}</span> ${escapeHtml(optSign.name)}
            </button>`;
        }).join('');

        signsContent = `
          <div class="bg-slate-900 border border-slate-800 rounded-2xl p-5 text-center space-y-4">
            <div class="text-xs font-bold uppercase tracking-wider text-blue-400">⚡ Бліц-тренажер знаків</div>
            <div class="py-2">${renderSignSvg(bs, 110)}</div>
            <div class="text-sm text-slate-400">Що означає цей дорожній знак?</div>
            <div class="space-y-2.5 text-left">${blitzOptsHtml}</div>
            ${state.blitzAnsweredIdx !== null ? `
              <div class="text-left bg-blue-950/40 border border-blue-500/30 rounded-xl p-3.5 text-xs text-slate-200 leading-relaxed">
                <strong>Дія водія:</strong> ${escapeHtml(bs.driverAction)}
              </div>
              <button type="button" data-action="next-blitz"
                class="w-full py-3 bg-blue-600 hover:bg-blue-500 text-white font-semibold rounded-xl transition">
                Наступний знак →
              </button>
            ` : ''}
          </div>`;
      }

      mainHtml = `
        <div class="space-y-4">
          <div class="grid grid-cols-2 gap-2 bg-slate-900 p-1.5 rounded-2xl border border-slate-800">
            <button type="button" data-action="signs-mode" data-mode="catalog"
              class="py-2 rounded-xl text-xs font-bold transition ${state.signsMode === 'catalog' ? 'bg-blue-600 text-white' : 'text-slate-400'}">
              🚦 Довідник + Близнюки
            </button>
            <button type="button" data-action="signs-mode" data-mode="blitz"
              class="py-2 rounded-xl text-xs font-bold transition ${state.signsMode === 'blitz' ? 'bg-blue-600 text-white' : 'text-slate-400'}">
              ⚡ Бліц по знаках
            </button>
          </div>
          ${signsContent}
        </div>`;
    }

    // TAB 4: EXAM SIMULATOR
    else if (state.tab === 'exam') {
      if (!state.examActive && !state.examFinished) {
        mainHtml = `
          <div class="bg-slate-900 border border-slate-800 rounded-2xl p-6 text-center space-y-4">
            <div class="w-16 h-16 bg-blue-600/20 text-blue-400 rounded-2xl flex items-center justify-center mx-auto text-3xl">🏆</div>
            <h2 class="text-xl font-bold text-white">Симуляція іспиту ГСЦ МВС</h2>
            <p class="text-sm text-slate-400 max-w-md mx-auto leading-relaxed">
              Офіційний регламент: <strong>20 унікальних питань</strong> із бази (${QUESTIONS.length} доступно), <strong>20 хвилин</strong>, максимум <strong>2 помилки</strong>. На 3-й помилці іспит достроково завершується.
            </p>
            <button type="button" data-action="start-exam"
              class="px-6 py-3.5 bg-blue-600 hover:bg-blue-500 text-white font-semibold rounded-xl shadow-lg shadow-blue-600/25 transition">
              Розпочати іспит (20 питань) →
            </button>
          </div>`;
      } else if (state.examActive) {
        const eq = state.examQuestions[state.examStep];
        const opts = eq.options.map((o, idx) => `
          <button type="button" data-action="answer-exam" data-idx="${idx}"
            class="w-full text-left p-4 rounded-xl bg-slate-800 hover:bg-slate-700 border border-slate-700 text-sm text-slate-100 transition active:scale-[0.99]">
            ${escapeHtml(o)}
          </button>`).join('');

        mainHtml = `
          <div class="bg-slate-900 border border-slate-800 rounded-2xl p-5 space-y-5">
            <div class="flex items-center justify-between pb-3 border-b border-slate-800 text-xs font-bold">
              <span class="text-slate-400">Питання ${state.examStep + 1} / ${state.examQuestions.length}</span>
              <span class="text-rose-400">Помилок: ${state.examErrors} / 2</span>
              <span class="text-blue-400">⏱ <span id="exam-timer-val">${formatTime(state.examTimeLeft)}</span></span>
            </div>
            <h3 class="text-base font-semibold text-white leading-relaxed">${escapeHtml(eq.text)}</h3>
            <div class="space-y-2.5">${opts}</div>
          </div>`;
      } else {
        const passed = state.examErrors <= 2 && state.examScore >= 18;
        const mistakesHtml = state.examReviewLog.filter((item) => !item.isCorrect).map((m) => `
          <div class="text-left bg-rose-950/30 border border-rose-500/30 rounded-xl p-3.5 space-y-1.5">
            <div class="text-xs font-bold text-rose-300">❌ ${escapeHtml(m.question.text)}</div>
            <div class="text-xs text-slate-400">Твоя відповідь: ${escapeHtml(m.chosenText)}</div>
            <div class="text-xs text-emerald-300 font-medium">Правильно: ${escapeHtml(m.correctText)}</div>
            <div class="text-xs text-blue-200 pt-1 border-t border-rose-500/20">💡 Логіка: ${escapeHtml(m.principleRule)}</div>
          </div>`).join('');

        mainHtml = `
          <div class="bg-slate-900 border border-slate-800 rounded-2xl p-6 text-center space-y-4">
            <div class="w-16 h-16 rounded-2xl flex items-center justify-center mx-auto text-3xl ${passed ? 'bg-emerald-500/20 text-emerald-400' : 'bg-rose-500/20 text-rose-400'}">
              ${passed ? '✅' : '❌'}
            </div>
            <h2 class="text-2xl font-bold text-white">${passed ? 'Іспит СКЛАДЕНО!' : 'Іспит НЕ складено'}</h2>
            <p class="text-sm text-slate-400">
              Правильних: <strong class="text-white">${state.examScore} з 20</strong> • Помилок: <strong class="text-rose-400">${state.examErrors}</strong>
            </p>
            ${mistakesHtml ? `<div class="space-y-2.5 pt-2">${mistakesHtml}</div>` : ''}
            <button type="button" data-action="start-exam"
              class="px-6 py-3 bg-blue-600 hover:bg-blue-500 text-white font-semibold rounded-xl transition">
              Спробувати новий білет →
            </button>
          </div>`;
      }
    }

    // TAB 5: SYNC & MODULAR JSON DATABASE UPDATES
    else if (state.tab === 'sync') {
      mainHtml = `
        <div class="space-y-4">
          <div class="bg-slate-900 border border-slate-800 rounded-2xl p-5 space-y-3">
            <h2 class="text-base font-bold text-white">📦 Оновлення бази питань без перевстановлення</h2>
            <p class="text-xs text-slate-400 leading-relaxed">
              Зараз завантажено: <strong>${PRINCIPLES.length} принципів</strong>, <strong>${QUESTIONS.length} питань</strong>, <strong>${SIGNS.length} знаків</strong>.
              Ти можеш оновлювати базу окремим <code>.json</code> файлом у два способи:
            </p>

            <div class="space-y-2 pt-1">
              <label class="text-[11px] font-semibold text-slate-300">1) Пряме посилання на JSON-файл (наприклад, Raw URL із твого GitHub):</label>
              <input id="inp-ext-json-url" type="text" value="${escapeHtml(state.externalJsonUrl)}"
                placeholder="https://raw.githubusercontent.com/user/repo/main/data/extra.json"
                class="w-full bg-slate-800 border border-slate-700 rounded-xl px-3.5 py-2 text-xs text-white" />
              <button type="button" data-action="fetch-ext-json"
                class="w-full py-2.5 bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-bold rounded-xl transition">
                Завантажити / оновити базу з посилання
              </button>
            </div>

            <div class="pt-2 border-t border-slate-800 space-y-2">
              <label class="text-[11px] font-semibold text-slate-300">2) Або обери локальний .json файл з пам’яті iPhone:</label>
              <input id="json-import-file" type="file" accept=".json"
                class="block w-full text-xs text-slate-300 file:mr-3 file:py-2 file:px-3 file:rounded-lg file:border-0 file:text-xs file:font-semibold file:bg-slate-800 file:text-blue-400" />
            </div>
          </div>

          <div class="bg-slate-900 border border-slate-800 rounded-2xl p-5 space-y-3">
            <div>
              <h2 class="text-base font-bold text-white">☁️ Синхронізація прогресу (Supabase)</h2>
              <p class="text-xs text-slate-400 mt-0.5">Спільний прогрес між iPhone та ПК по персональному коду.</p>
            </div>

            <div class="space-y-2.5">
              <div>
                <label class="text-[11px] font-semibold text-slate-400">Персональний код синхронізації:</label>
                <input id="inp-sync-code" type="text" value="${escapeHtml(state.syncCode)}"
                  class="w-full mt-1 bg-slate-800 border border-slate-700 rounded-xl px-3.5 py-2 text-sm text-white" />
              </div>
              <div>
                <label class="text-[11px] font-semibold text-slate-400">Supabase Project URL:</label>
                <input id="inp-sb-url" type="text" value="${escapeHtml(state.sbUrl)}" placeholder="https://xxxx.supabase.co"
                  class="w-full mt-1 bg-slate-800 border border-slate-700 rounded-xl px-3.5 py-2 text-sm text-white" />
              </div>
              <div>
                <label class="text-[11px] font-semibold text-slate-400">Supabase Anon Public Key:</label>
                <input id="inp-sb-key" type="password" value="${escapeHtml(state.sbKey)}" placeholder="eyJhbGciOi..."
                  class="w-full mt-1 bg-slate-800 border border-slate-700 rounded-xl px-3.5 py-2 text-sm text-white" />
              </div>
              <button type="button" data-action="save-sync"
                class="w-full py-2.5 bg-blue-600 hover:bg-blue-500 text-white text-sm font-semibold rounded-xl transition">
                Зберегти налаштування хмари
              </button>
              ${state.syncStatusMsg ? `<div class="text-xs text-amber-300 font-medium">${escapeHtml(state.syncStatusMsg)}</div>` : ''}
            </div>
          </div>
        </div>`;
    }

    // 5-Tab Bottom Navigation Bar for iPhone thumb reach
    const navHtml = `
      <nav class="fixed bottom-0 inset-x-0 z-40 bg-slate-900/95 backdrop-blur-lg border-t border-slate-800" style="padding-bottom: env(safe-area-inset-bottom);">
        <div class="max-w-2xl mx-auto grid grid-cols-5 py-2">
          <button type="button" data-action="tab" data-tab="adaptive" class="flex flex-col items-center gap-0.5 py-1 text-[10px] font-semibold ${state.tab === 'adaptive' ? 'text-blue-400' : 'text-slate-400'}">
            <span class="text-base">🧠</span><span>Тренажер</span>
          </button>
          <button type="button" data-action="tab" data-tab="base" class="flex flex-col items-center gap-0.5 py-1 text-[10px] font-semibold ${state.tab === 'base' ? 'text-blue-400' : 'text-slate-400'}">
            <span class="text-base">📖</span><span>База ПДР</span>
          </button>
          <button type="button" data-action="tab" data-tab="signs" class="flex flex-col items-center gap-0.5 py-1 text-[10px] font-semibold ${state.tab === 'signs' ? 'text-blue-400' : 'text-slate-400'}">
            <span class="text-base">🚦</span><span>Знаки</span>
          </button>
          <button type="button" data-action="tab" data-tab="exam" class="flex flex-col items-center gap-0.5 py-1 text-[10px] font-semibold ${state.tab === 'exam' ? 'text-blue-400' : 'text-slate-400'}">
            <span class="text-base">⏱</span><span>Іспит</span>
          </button>
          <button type="button" data-action="tab" data-tab="sync" class="flex flex-col items-center gap-0.5 py-1 text-[10px] font-semibold ${state.tab === 'sync' ? 'text-blue-400' : 'text-slate-400'}">
            <span class="text-base">📦</span><span>База/Sync</span>
          </button>
        </div>
      </nav>`;

    app.innerHTML = `${headerHtml}<main class="max-w-2xl mx-auto px-4 pt-4 pb-28">${mainHtml}</main>${navHtml}`;

    // Bind live search inputs
    const searchInp = document.getElementById('base-search-input');
    if (searchInp) {
      searchInp.addEventListener('input', (e) => {
        const pos = e.target.selectionStart;
        state.search = e.target.value;
        render();
        const next = document.getElementById('base-search-input');
        if (next) { next.focus(); next.setSelectionRange(pos, pos); }
      });
    }

    const signSearchInp = document.getElementById('sign-search-input');
    if (signSearchInp) {
      signSearchInp.addEventListener('input', (e) => {
        const pos = e.target.selectionStart;
        state.signSearch = e.target.value;
        render();
        const next = document.getElementById('sign-search-input');
        if (next) { next.focus(); next.setSelectionRange(pos, pos); }
      });
    }

    const fileInp = document.getElementById('json-import-file');
    if (fileInp) {
      fileInp.addEventListener('change', (e) => {
        const file = e.target.files && e.target.files[0];
        if (!file) return;
        const reader = new FileReader();
        reader.onload = async () => {
          try {
            const parsed = JSON.parse(reader.result);
            const prevExtra = JSON.parse(safeGet('pdr_v2_extra_pack', '{"principles":[],"questions":[],"signs":[]}'));
            const combinedExtra = {
              principles: [...(prevExtra.principles || []), ...(parsed.principles || [])],
              questions: [...(prevExtra.questions || []), ...(parsed.questions || [])],
              signs: [...(prevExtra.signs || []), ...(parsed.signs || [])]
            };
            safeSet('pdr_v2_extra_pack', JSON.stringify(combinedExtra));
            const baseRes = await fetch('./data/pdr-base.json');
            const baseJson = await baseRes.json();
            mergeDataset(baseJson, combinedExtra);
            state.syncStatusMsg = `Файл імпортовано! У базі тепер ${QUESTIONS.length} питань та ${SIGNS.length} знаків ✅`;
            render();
          } catch (err) {
            state.syncStatusMsg = 'Помилка формату JSON-файлу.';
            render();
          }
        };
        reader.readAsText(file);
      });
    }
  }

  document.addEventListener('click', async (e) => {
    const btn = e.target.closest('[data-action]');
    if (!btn) return;
    const action = btn.getAttribute('data-action');

    if (action === 'tab') {
      state.tab = btn.getAttribute('data-tab');
      render();
      window.scrollTo({ top: 0 });
    } else if (action === 'toggle-quiz-schema') {
      state.schemaSolutionOpen = !state.schemaSolutionOpen;
      render();
    } else if (action === 'toggle-base-schema') {
      const pid = btn.getAttribute('data-pid');
      state.openBaseSchemas[pid] = !state.openBaseSchemas[pid];
      render();
    } else if (action === 'toggle-quote') {
      const pid = btn.getAttribute('data-pid');
      state.openOfficialQuote[pid] = !state.openOfficialQuote[pid];
      render();
    } else if (action === 'drill-principle') {
      const pid = btn.getAttribute('data-pid');
      const found = QUESTIONS.find((q) => q.principleId === pid);
      if (found) {
        state.currentQ = found;
        state.selectedIdx = null;
        state.isAnswered = false;
        state.schemaSolutionOpen = false;
        state.tab = 'adaptive';
        render();
        window.scrollTo({ top: 0 });
      }
    } else if (action === 'answer-adaptive') {
      if (state.isAnswered) return;
      const idx = Number(btn.getAttribute('data-idx'));
      state.selectedIdx = idx;
      state.isAnswered = true;

      const isOk = idx === state.currentQ.correctIndex;
      const pid = state.currentQ.principleId;
      const prev = state.progress[pid] || { mastery_score: 0, attempts_count: 0, errors_count: 0 };
      const updated = {
        mastery_score: isOk ? Math.min(100, prev.mastery_score + 35) : Math.max(0, prev.mastery_score - 20),
        attempts_count: prev.attempts_count + 1,
        errors_count: prev.errors_count + (isOk ? 0 : 1)
      };
      state.progress[pid] = updated;
      safeSet('pdr_v2_progress', JSON.stringify(state.progress));
      pushPrincipleToSupabase(pid, updated);
      render();
    } else if (action === 'next-adaptive') {
      pickNextAdaptiveQuestion();
    } else if (action === 'set-cat') {
      state.category = btn.getAttribute('data-cat');
      render();
    } else if (action === 'toggle-weak') {
      state.onlyWeak = !state.onlyWeak;
      render();
    } else if (action === 'signs-mode') {
      state.signsMode = btn.getAttribute('data-mode');
      if (state.signsMode === 'blitz' && !state.blitzCurrentSign) startSignBlitz();
      render();
    } else if (action === 'set-sign-group') {
      state.signGroup = btn.getAttribute('data-group');
      render();
    } else if (action === 'answer-blitz') {
      if (state.blitzAnsweredIdx !== null) return;
      state.blitzAnsweredIdx = Number(btn.getAttribute('data-idx'));
      render();
    } else if (action === 'next-blitz') {
      startSignBlitz();
      render();
    } else if (action === 'start-exam') {
      startExam();
    } else if (action === 'answer-exam') {
      const idx = Number(btn.getAttribute('data-idx'));
      const eq = state.examQuestions[state.examStep];
      const isOk = idx === eq.correctIndex;
      const p = PRINCIPLES.find((x) => x.id === eq.principleId);

      state.examReviewLog.push({
        question: eq,
        isCorrect: isOk,
        chosenText: eq.options[idx],
        correctText: eq.options[eq.correctIndex],
        principleRule: p ? p.logicWhy : ''
      });

      if (isOk) state.examScore += 1;
      else state.examErrors += 1;

      if (state.examErrors > 2 || state.examStep + 1 >= state.examQuestions.length) {
        finishExam();
      } else {
        state.examStep += 1;
        render();
      }
    } else if (action === 'fetch-ext-json') {
      const urlEl = document.getElementById('inp-ext-json-url');
      const urlVal = urlEl ? urlEl.value.trim() : '';
      if (!urlVal.startsWith('http')) {
        state.syncStatusMsg = 'Вкажи коректне посилання, що починається з https://';
        render();
        return;
      }
      state.externalJsonUrl = urlVal;
      safeSet('pdr_ext_json_url', urlVal);
      state.syncStatusMsg = 'Завантаження JSON-бази...';
      render();
      try {
        const res = await fetch(urlVal + (urlVal.includes('?') ? '&' : '?') + 't=' + Date.now());
        if (!res.ok) throw new Error('HTTP ' + res.status);
        const extJson = await res.json();
        safeSet('pdr_v2_extra_pack', JSON.stringify(extJson));
        const baseRes = await fetch('./data/pdr-base.json');
        const baseJson = await baseRes.json();
        mergeDataset(baseJson, extJson);
        state.syncStatusMsg = `Базу оновлено! Зараз ${QUESTIONS.length} питань та ${SIGNS.length} знаків ✅`;
      } catch (err) {
        state.syncStatusMsg = 'Не вдалося завантажити JSON за посиланням: ' + err.message;
      }
      render();
    } else if (action === 'save-sync') {
      const codeEl = document.getElementById('inp-sync-code');
      const urlEl = document.getElementById('inp-sb-url');
      const keyEl = document.getElementById('inp-sb-key');

      state.syncCode = (codeEl ? codeEl.value.trim() : '') || 'my-pdr-2026';
      state.sbUrl = urlEl ? urlEl.value.trim() : '';
      state.sbKey = keyEl ? keyEl.value.trim() : '';

      safeSet('pdr_sync_code', state.syncCode);
      safeSet('pdr_sb_url', state.sbUrl);
      safeSet('pdr_sb_key', state.sbKey);

      if (isCloudReady()) {
        state.syncStatusMsg = 'Синхронізація з Supabase...';
        render();
        syncFromSupabase();
      } else {
        state.syncStatusMsg = 'Код збережено локально.';
        render();
      }
    }
  });

  if ('serviceWorker' in navigator) {
    window.addEventListener('load', () => {
      navigator.serviceWorker.register('./sw.js').catch(() => {});
    });
  }

  initData();
})();
